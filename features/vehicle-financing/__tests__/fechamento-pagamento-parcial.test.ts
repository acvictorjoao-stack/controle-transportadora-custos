// Fechamento do módulo: revisão do pagamento parcial (pendência da homologação,
// sem registrar pagamentos). Usa a parcela 2 do contrato de homologação (Price,
// R$ 14.943,67 com R$ 25,00 de encargos) pelo mesmo motor da prévia e da RPC.
import {describe, expect, it} from 'vitest';

import {openComposition, previewPayment, suggestCreditorAllocation} from '../model/payment-preview';
import type {FinancingInstallmentView} from '../model/view-types';
import {computeContractBalance, computePaidTotals} from '../services/balance';
import {computeMonthlyFigures} from '../services/monthly-figures';
import {allocatePayment, type AllocationContract} from '../services/payment-allocation';
import {buildPriceSchedule} from '../services/schedule';
import type {PaymentRecord} from '../types';

const SCHEDULE = buildPriceSchedule({
  financedCents: 52_000_000,
  rate: 0.0139,
  ratePeriod: 'monthly',
  installmentCount: 48,
  firstDueDate: '2026-06-20',
  chargesPerInstallmentCents: 2_500,
  contractedPaymentCents: 1_491_867,
});
const I2 = SCHEDULE[1]!;
const TOTAL = I2.totalCents;
const INTEREST = I2.interestCents!;
const PRINCIPAL = I2.principalCents!;

const NO_PARTIAL: AllocationContract = {status: 'active', deleted: false, allowsPartialPayment: false, paymentAllocationRule: 'legal_default'};
const PARTIAL: AllocationContract = {...NO_PARTIAL, allowsPartialPayment: true};

type State = {paidTotalCents: number; appliedInterestCents: number; appliedPrincipalCents: number; appliedChargesCents: number; status: FinancingInstallmentView['status']};
const FRESH: State = {paidTotalCents: 0, appliedInterestCents: 0, appliedPrincipalCents: 0, appliedChargesCents: 0, status: 'pending'};

function inst(state: State = FRESH) {
  return {
    id: 'i2',
    financingId: 'F',
    number: 2,
    dueDate: I2.dueDate,
    principalCents: PRINCIPAL,
    interestCents: INTEREST,
    chargesCents: I2.chargesCents,
    totalCents: TOTAL,
    compositionSource: I2.compositionSource,
    ...state,
  };
}

function alloc(contract: AllocationContract, state: State, amountCents: number, extra: {lateChargesCents?: number; creditorAllocation?: {interestCents?: number; principalCents?: number; chargesCents?: number}} = {}) {
  return allocatePayment({installment: inst(state), contract, paymentDate: '2026-07-25', amountCents, ...extra});
}

function record(id: string, date: string, amountCents: number, a: {appliedInterestCents: number; appliedPrincipalCents: number; appliedChargesCents: number; unappliedCents: number; lateChargesCents: number}): PaymentRecord {
  return {id, installmentId: 'i2', kind: 'payment', reversesPaymentId: null, paymentDate: date, amountCents, ...a};
}

describe('contrato da homologação (parcial NÃO permitido)', () => {
  it('composição da parcela 2 confere com o total', () => {
    expect(INTEREST + PRINCIPAL + I2.chargesCents).toBe(TOTAL);
    expect(TOTAL).toBe(1_494_367);
  });

  it('qualquer valor abaixo do saldo é recusado, inclusive 1 centavo a menos', () => {
    for (const amount of [1, 1_000_000, TOTAL - 2_500, TOTAL - 1]) {
      const r = alloc(NO_PARTIAL, FRESH, amount);
      expect(r.ok ? 'OK' : r.code).toBe('PARTIAL_NOT_ALLOWED');
    }
  });

  it('valor exato quita; com multa/mora informada o líquido é que conta', () => {
    expect(alloc(NO_PARTIAL, FRESH, TOTAL)).toMatchObject({ok: true, allocation: {remainingCents: 0}});
    expect(alloc(NO_PARTIAL, FRESH, TOTAL + 5_000, {lateChargesCents: 5_000})).toMatchObject({ok: true, allocation: {lateChargesCents: 5_000, remainingCents: 0}});
    // Atraso no valor pago, mas não informado como atraso: passa do saldo.
    const over = alloc(NO_PARTIAL, FRESH, TOTAL + 5_000);
    expect(over.ok ? 'OK' : over.code).toBe('OVERPAYMENT');
  });

  it('a prévia do formulário mostra a mensagem de recusa (o botão Confirmar fica desabilitado)', () => {
    const view = {...inst(), notes: null, cancelledAt: null, openCents: TOTAL, isOverdue: true, daysOverdue: 140, hasValidPayment: false} as FinancingInstallmentView;
    const p = previewPayment({
      installment: view,
      contract: {financingStatus: 'active', allowsPartialPayment: false, paymentAllocationRule: 'legal_default'},
      paymentDate: '2026-12-07',
      amountCents: 1_000_000,
      lateChargesCents: 0,
      creditorAllocation: null,
    });
    expect(p).toEqual({ok: false, message: 'O contrato não permite pagamento parcial: pague o saldo inteiro da parcela.'});
  });
});

describe('contrato que permite parcial: sequência de dois pagamentos', () => {
  const r1 = alloc(PARTIAL, FRESH, 1_000_000);
  if (!r1.ok) throw new Error(r1.code);
  const p1 = record('p1', '2026-07-25', 1_000_000, r1.allocation);
  const after1 = computePaidTotals(inst(), [p1]);

  it('1º parcial (R$ 10.000,00): juros primeiro, o resto ao principal; parcela fica parcialmente paga', () => {
    expect(r1.allocation).toMatchObject({source: 'legal_default', appliedInterestCents: INTEREST, appliedPrincipalCents: 1_000_000 - INTEREST, appliedChargesCents: 0, unappliedCents: 0, remainingCents: TOTAL - 1_000_000});
    expect(after1).toMatchObject({status: 'partially_paid', paidTotalCents: 1_000_000});
  });

  it('2º pagamento sem discriminação: quita, mas os encargos ficam sem aplicação definida', () => {
    const r2 = alloc(PARTIAL, after1, TOTAL - 1_000_000);
    expect(r2).toMatchObject({ok: true, allocation: {appliedInterestCents: 0, appliedPrincipalCents: PRINCIPAL - (1_000_000 - INTEREST), appliedChargesCents: 0, unappliedCents: 2_500, remainingCents: 0}});
  });

  it('2º pagamento com a composição em aberto sugerida: aplica os encargos, nada sem aplicação', () => {
    const open = openComposition({...inst(after1), compositionSource: I2.compositionSource});
    expect(open).toEqual({interestCents: 0, principalCents: PRINCIPAL - (1_000_000 - INTEREST), chargesCents: 2_500});
    const r2 = alloc(PARTIAL, after1, TOTAL - 1_000_000, {creditorAllocation: suggestCreditorAllocation(open!, TOTAL - 1_000_000)});
    expect(r2).toMatchObject({ok: true, allocation: {source: 'creditor_statement', appliedChargesCents: 2_500, unappliedCents: 0, remainingCents: 0}});
    if (!r2.ok) return;
    const p2 = record('p2', '2026-08-10', TOTAL - 1_000_000, r2.allocation);
    const final = computePaidTotals(inst(), [p1, p2]);
    expect(final).toEqual({status: 'paid', paidTotalCents: TOTAL, appliedInterestCents: INTEREST, appliedPrincipalCents: PRINCIPAL, appliedChargesCents: 2_500});
  });

  it('saldo devedor e vencidas depois do 1º parcial', () => {
    const balance = computeContractBalance(52_000_000, [{...inst(after1), ...after1}], '2026-08-01');
    expect(balance).toMatchObject({outstandingPrincipalCents: 52_000_000 - (1_000_000 - INTEREST), overdueCount: 1, overdueCents: TOTAL - 1_000_000});
  });

  it('amortização paga por mês: cada parcial no mês do seu pagamento', () => {
    const r2 = alloc(PARTIAL, after1, TOTAL - 1_000_000);
    if (!r2.ok) throw new Error(r2.code);
    const p2 = record('p2', '2026-08-10', TOTAL - 1_000_000, r2.allocation);
    const monthly = computeMonthlyFigures({
      financings: [{id: 'F', status: 'active', deletedAt: null, financedAmountCents: 52_000_000}],
      installments: [{...inst(), status: 'paid', paidTotalCents: TOTAL}],
      payments: [p1, p2],
    });
    const by = new Map(monthly.map((m) => [m.month, m]));
    expect(by.get('2026-07-01')).toMatchObject({paidPrincipalCents: 1_000_000 - INTEREST, cashOutCents: 1_000_000, amortizationCents: PRINCIPAL});
    expect(by.get('2026-08-01')).toMatchObject({paidPrincipalCents: PRINCIPAL - (1_000_000 - INTEREST), cashOutCents: TOTAL - 1_000_000, amortizationCents: 0});
  });

  it('estorno do 1º parcial: a parcela volta a pendente e o principal aplicado zera', () => {
    const reversal: PaymentRecord = {...p1, id: 'r1', kind: 'reversal', reversesPaymentId: 'p1', paymentDate: '2026-07-30'};
    expect(computePaidTotals(inst(), [p1, reversal])).toEqual({status: 'pending', paidTotalCents: 0, appliedInterestCents: 0, appliedPrincipalCents: 0, appliedChargesCents: 0});
  });

  it('parcial acima do saldo restante é recusado', () => {
    const r = alloc(PARTIAL, after1, TOTAL - 1_000_000 + 1);
    expect(r.ok ? 'OK' : r.code).toBe('OVERPAYMENT');
  });
});
