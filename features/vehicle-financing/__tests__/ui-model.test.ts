import {describe, expect, it} from 'vitest';

import {VEHICLE_FINANCING_NAV_MODULE_MARKER} from '../constants';
import {centsToInput, formatMonthLabel, maskBrlInput, parseBrlToCents, parseDecimalInput} from '../model/format';
import {mapHistoryRow, mapInstallmentRow, mapPaymentRow, reversedPaymentIds, type InstallmentRow, type PaymentRow} from '../model/mappers';
import {sumMonthTotals, totalsByMonth, totalsByMonthOfYear} from '../model/monthly-totals';
import {canCancelInstallment, canReceivePayment, canSetComposition, previewPayment} from '../model/payment-preview';
import {buildReceiptPath, isReceiptPathFor} from '../model/receipt-path';
import {mapFinancingRpcError} from '../model/rpc-errors';
import type {FinancingInstallmentView} from '../model/view-types';
import {computeMonthlyFigures} from '../services/monthly-figures';

const COMPANY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const INST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const installmentRow = (over: Partial<InstallmentRow> = {}): InstallmentRow => ({
  id: INST,
  financing_id: 'f1',
  number: 1,
  due_date: '2026-01-10',
  principal_amount: '990.07',
  interest_amount: 30,
  charges_amount: '0',
  total_amount: '1020.07',
  composition_source: 'computed_price',
  status: 'pending',
  paid_total: 0,
  applied_interest_total: 0,
  applied_principal_total: 0,
  applied_charges_total: 0,
  cancelled_at: null,
  notes: null,
  ...over,
});

const paymentRow = (over: Partial<PaymentRow> = {}): PaymentRow => ({
  id: 'p1',
  installment_id: INST,
  kind: 'payment',
  reverses_payment_id: null,
  payment_date: '2026-01-10',
  amount: '1020.07',
  late_charges_amount: 0,
  applied_interest: 30,
  applied_principal: '990.07',
  applied_charges: 0,
  unapplied_amount: 0,
  allocation_source: 'legal_default',
  payment_method: 'pix',
  receipt_path: null,
  reason: null,
  notes: null,
  created_at: '2026-01-10T12:00:00Z',
  ...over,
});

describe('mapeamento das linhas do banco', () => {
  it('numeric em reais (texto ou número) vira centavos inteiros; atraso pela data de negócio', () => {
    const view = mapInstallmentRow(installmentRow(), '2026-01-12');
    expect(view).toMatchObject({principalCents: 99_007, interestCents: 3_000, totalCents: 102_007, openCents: 102_007, isOverdue: true, daysOverdue: 2});
    expect(mapInstallmentRow(installmentRow(), '2026-01-10').isOverdue).toBe(false);
    const unknown = mapInstallmentRow(installmentRow({composition_source: 'unknown', principal_amount: null, interest_amount: null}), '2026-01-01');
    expect(unknown).toMatchObject({principalCents: null, interestCents: null});
  });

  it('pagamento estornado não conta como pagamento válido', () => {
    const rows = [paymentRow(), paymentRow({id: 'r1', kind: 'reversal', reverses_payment_id: 'p1'})];
    const reversed = reversedPaymentIds(rows);
    const payments = rows.map((r) => mapPaymentRow(r, reversed, 1));
    expect(payments[0]!.reversed).toBe(true);
    expect(mapInstallmentRow(installmentRow(), '2026-01-01', payments).hasValidPayment).toBe(false);
    expect(mapInstallmentRow(installmentRow(), '2026-01-01', [payments[0]!]).hasValidPayment).toBe(true);
  });

  it('histórico: campos alterados só na alteração, sem colunas técnicas', () => {
    const update = mapHistoryRow({id: 'h', entity: 'financing', entity_id: 'x', action: 'update', changes: {title: {}, updated_by: {}}, created_at: 't'});
    expect(update.changedFields).toEqual(['title']);
    expect(mapHistoryRow({id: 'h', entity: 'payment', entity_id: 'x', action: 'insert', changes: {amount: 1}, created_at: 't'}).changedFields).toEqual([]);
  });
});

describe('prévia do pagamento (mesmo motor da RPC)', () => {
  const inst = (over: Partial<FinancingInstallmentView> = {}): FinancingInstallmentView => ({
    ...mapInstallmentRow(installmentRow(), '2026-01-01'),
    ...over,
  });
  const contract = {financingStatus: 'active' as const, allowsPartialPayment: false, paymentAllocationRule: 'legal_default' as const};

  it('regra legal: juros antes do capital; encargos sem prioridade presumida', () => {
    const p = previewPayment({installment: inst(), contract, paymentDate: '2026-01-10', amountCents: 102_007, lateChargesCents: 0, creditorAllocation: null});
    expect(p.ok && p.allocation).toMatchObject({source: 'legal_default', appliedInterestCents: 3_000, appliedPrincipalCents: 99_007, remainingCents: 0});
    expect(p.ok && p.settlesInstallment).toBe(true);
  });

  it('parcial só se o contrato permitir; valor a maior recusado', () => {
    const partial = previewPayment({installment: inst(), contract, paymentDate: '2026-01-10', amountCents: 50_000, lateChargesCents: 0, creditorAllocation: null});
    expect(partial).toEqual({ok: false, message: expect.stringMatching(/não permite pagamento parcial/)});
    const allowed = previewPayment({
      installment: inst(),
      contract: {...contract, allowsPartialPayment: true},
      paymentDate: '2026-01-10',
      amountCents: 50_000,
      lateChargesCents: 0,
      creditorAllocation: null,
    });
    expect(allowed.ok && allowed.allocation).toMatchObject({appliedInterestCents: 3_000, appliedPrincipalCents: 47_000, remainingCents: 52_007});
    const over = previewPayment({installment: inst(), contract, paymentDate: '2026-01-10', amountCents: 102_008, lateChargesCents: 0, creditorAllocation: null});
    expect(over.ok).toBe(false);
  });

  it('atraso discriminado fica fora da parcela; cláusula contratual exige a discriminação', () => {
    const late = previewPayment({installment: inst(), contract, paymentDate: '2026-02-01', amountCents: 103_007, lateChargesCents: 1_000, creditorAllocation: null});
    expect(late.ok && late.allocation).toMatchObject({lateChargesCents: 1_000, remainingCents: 0});
    const clause = {...contract, paymentAllocationRule: 'contract_clause' as const};
    expect(previewPayment({installment: inst(), contract: clause, paymentDate: '2026-01-10', amountCents: 102_007, lateChargesCents: 0, creditorAllocation: null}).ok).toBe(false);
    const credited = previewPayment({
      installment: inst(),
      contract: clause,
      paymentDate: '2026-01-10',
      amountCents: 102_007,
      lateChargesCents: 0,
      creditorAllocation: {interestCents: 3_000, principalCents: 99_007, chargesCents: 0},
    });
    expect(credited.ok && credited.allocation.source).toBe('creditor_statement');
  });

  it('composição desconhecida: nada vai a juros ou principal (decisão 2)', () => {
    const unknown = inst({compositionSource: 'unknown', principalCents: null, interestCents: null});
    const p = previewPayment({installment: unknown, contract, paymentDate: '2026-01-10', amountCents: 102_007, lateChargesCents: 0, creditorAllocation: null});
    expect(p.ok && p.allocation).toMatchObject({source: 'unknown_composition', appliedInterestCents: 0, appliedPrincipalCents: 0, unappliedCents: 102_007});
  });

  it('ações disponíveis conforme status e pagamentos válidos', () => {
    expect(canReceivePayment(inst(), contract)).toBe(true);
    expect(canReceivePayment(inst({status: 'paid'}), contract)).toBe(false);
    expect(canReceivePayment(inst(), {financingStatus: 'cancelled'})).toBe(false);
    expect(canSetComposition(inst({hasValidPayment: true}))).toBe(false);
    expect(canCancelInstallment(inst({status: 'cancelled'}))).toBe(false);
    expect(canCancelInstallment(inst())).toBe(true);
  });
});

describe('comprovante, erros e formatação', () => {
  it('comprovante só da empresa atual e da parcela paga, no formato exigido pelas policies', () => {
    const path = buildReceiptPath(COMPANY, INST, 'Recibo Final.PDF', 1_700_000_000_000);
    expect(path).toBe(`${COMPANY}/${INST}/vehicle-financing-receipt-1700000000000.pdf`);
    expect(isReceiptPathFor(path, COMPANY, INST)).toBe(true);
    expect(isReceiptPathFor(path, INST, INST)).toBe(false);
    expect(isReceiptPathFor(`${COMPANY}/${INST}/../x.pdf`, COMPANY, INST)).toBe(false);
    expect(isReceiptPathFor(`${COMPANY}/outra/vehicle-financing-receipt-1.pdf`, COMPANY, INST)).toBe(false);
  });

  it('erros das RPCs: mensagens da 115 passam; detalhes técnicos não', () => {
    expect(mapFinancingRpcError({code: '22023', message: 'O contrato não permite pagamento parcial; saldo da parcela: 10.00'}, 'x')).toMatch(/não permite/);
    expect(mapFinancingRpcError({code: '23505', message: 'duplicate key value violates unique constraint "idx_vehicle_financings_contract_number"'}, 'x')).toMatch(/mesmo credor/);
    expect(mapFinancingRpcError({code: 'XX000', message: 'internal stack trace'}, 'fallback')).toBe('fallback');
    expect(mapFinancingRpcError({code: '42501', message: 'permission denied for table vehicle_financings'}, 'x')).toMatch(/permissão/);
  });

  it('valores digitados em pt-BR viram centavos exatos', () => {
    expect(parseBrlToCents('1.234,56')).toBe(123_456);
    expect(parseBrlToCents('R$ 3.525,00')).toBe(352_500);
    expect(parseBrlToCents('0,1')).toBe(10);
    expect(parseBrlToCents('')).toBeNull();
    expect(parseBrlToCents('12,345')).toBeNaN();
    expect(maskBrlInput('352500')).toBe('3.525,00');
    expect(centsToInput(99_007)).toBe('990,07');
    expect(parseDecimalInput('1,49')).toBe(1.49);
    expect(parseDecimalInput('1.5%')).toBe(1.5);
    expect(parseDecimalInput('abc')).toBeNaN();
    expect(formatMonthLabel('2026-03-01')).toBe('mar/2026');
  });

  it('marcador do módulo é o mesmo que o menu exige', async () => {
    const {MODULE_GATED_PERMISSION_PREFIXES} = await import('@/lib/navigation/has-permission');
    expect(MODULE_GATED_PERMISSION_PREFIXES['financiamentos:']).toBe(VEHICLE_FINANCING_NAV_MODULE_MARKER);
  });
});

describe('totais mensais (somam só o que o motor calculou)', () => {
  it('ano completo com zeros e total; contrato mês a mês', () => {
    const installments = [mapInstallmentRow(installmentRow(), '2026-01-01'), mapInstallmentRow(installmentRow({id: 'i2', number: 2, due_date: '2026-02-10', principal_amount: 999.97, interest_amount: 20.1}), '2026-01-01')];
    const figures = computeMonthlyFigures({
      financings: [{id: 'f1', status: 'active', deletedAt: null, financedAmountCents: 300_000}],
      installments,
      payments: [],
    });
    const year = totalsByMonthOfYear(figures, 2026);
    expect(year).toHaveLength(12);
    expect(year[0]).toMatchObject({month: '2026-01-01', interestCents: 3_000, amortizationCents: 99_007, financialCostCents: 3_000});
    expect(year[1]).toMatchObject({interestCents: 2_010, amortizationCents: 99_997});
    expect(year[2]!.installmentTotalCents).toBe(0);
    expect(sumMonthTotals(year, '2026')).toMatchObject({interestCents: 5_010, amortizationCents: 199_004});
    expect(totalsByMonth(figures).map((m) => m.month)).toEqual(['2026-01-01', '2026-02-01']);
  });
});
