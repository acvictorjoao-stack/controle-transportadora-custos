import {describe, expect, it} from 'vitest';

import {
  computeContractBalance,
  computePaidTotals,
  describeInstallment,
  findCompositionDivergences,
  hasValidPayment,
} from '../services/balance';
import {
  allocatePayment,
  type AllocationContract,
  type AllocationInstallment,
  type PaymentAllocationInput,
} from '../services/payment-allocation';
import {buildContractSchedule, buildPriceSchedule} from '../services/schedule';
import type {PaymentRecord, ScheduleInstallment} from '../types';

const contract = (over: Partial<AllocationContract> = {}): AllocationContract => ({
  status: 'active',
  deleted: false,
  allowsPartialPayment: false,
  paymentAllocationRule: 'legal_default',
  ...over,
});

const installment = (over: Partial<AllocationInstallment> = {}): AllocationInstallment => ({
  status: 'pending',
  compositionSource: 'computed_price',
  totalCents: 102_007,
  principalCents: 99_007,
  interestCents: 3_000,
  chargesCents: 0,
  paidTotalCents: 0,
  appliedInterestCents: 0,
  appliedPrincipalCents: 0,
  appliedChargesCents: 0,
  ...over,
});

const pay = (over: Partial<PaymentAllocationInput>): PaymentAllocationInput => ({
  installment: installment(),
  contract: contract(),
  paymentDate: '2026-01-10',
  amountCents: 102_007,
  ...over,
});

const ok = (input: PaymentAllocationInput) => {
  const result = allocatePayment(input);
  if (!result.ok) throw new Error(`esperava sucesso: ${result.code}`);
  return result.allocation;
};
const errorCode = (input: PaymentAllocationInput) => {
  const result = allocatePayment(input);
  return result.ok ? 'OK' : result.code;
};

describe('aplicação de pagamento (espelho da RPC register_vehicle_financing_payment)', () => {
  it('regra legal: juros vencidos antes do capital, atraso à parte (caso 5.3 do SQL)', () => {
    expect(ok(pay({amountCents: 103_007, lateChargesCents: 1_000}))).toMatchObject({
      source: 'legal_default',
      appliedInterestCents: 3_000,
      appliedPrincipalCents: 99_007,
      unappliedCents: 0,
      lateChargesCents: 1_000,
      remainingCents: 0,
    });
  });

  it('parcial recusado quando o contrato não permite; acima do saldo sempre recusado', () => {
    expect(errorCode(pay({amountCents: 50_000}))).toBe('PARTIAL_NOT_ALLOWED');
    expect(errorCode(pay({amountCents: 150_000}))).toBe('OVERPAYMENT');
  });

  it('parcial permitido: R$ 2.000 = R$ 1.800 aos juros e R$ 200 ao capital (caso 5.18)', () => {
    const input = pay({
      installment: installment({totalCents: 352_500, principalCents: 172_500, interestCents: 180_000, compositionSource: 'informed'}),
      contract: contract({allowsPartialPayment: true}),
      amountCents: 200_000,
    });
    expect(ok(input)).toMatchObject({appliedInterestCents: 180_000, appliedPrincipalCents: 20_000, remainingCents: 152_500});
  });

  it('discriminação do credor prevalece e não pode exceder o aberto', () => {
    const inst = installment({
      totalCents: 352_500,
      principalCents: 172_500,
      interestCents: 180_000,
      compositionSource: 'informed',
      paidTotalCents: 200_000,
      appliedInterestCents: 180_000,
      appliedPrincipalCents: 20_000,
    });
    expect(ok(pay({installment: inst, amountCents: 152_500, creditorAllocation: {principalCents: 152_500}}))).toMatchObject({
      source: 'creditor_statement',
      appliedPrincipalCents: 152_500,
      appliedInterestCents: 0,
    });
    expect(errorCode(pay({installment: inst, amountCents: 152_500, creditorAllocation: {interestCents: 1}}))).toBe(
      'CREDITOR_ALLOCATION_EXCEEDS_OPEN',
    );
    expect(errorCode(pay({installment: inst, amountCents: 152_500, creditorAllocation: {principalCents: 152_501}}))).toBe(
      'INVALID_CREDITOR_ALLOCATION',
    );
  });

  it('encargos sem discriminação não têm prioridade: ficam não aplicados (caso 5.17)', () => {
    const inst = installment({totalCents: 100_000, principalCents: 85_000, interestCents: 10_000, chargesCents: 5_000, compositionSource: 'informed'});
    expect(ok(pay({installment: inst, amountCents: 100_000}))).toMatchObject({
      appliedInterestCents: 10_000,
      appliedPrincipalCents: 85_000,
      appliedChargesCents: 0,
      unappliedCents: 5_000,
    });
  });

  it('composição desconhecida: nada vai a juros ou principal; discriminação exige composição antes', () => {
    const inst = installment({compositionSource: 'unknown', principalCents: null, interestCents: null, totalCents: 300_000});
    expect(ok(pay({installment: inst, amountCents: 300_000}))).toMatchObject({
      source: 'unknown_composition',
      appliedInterestCents: 0,
      appliedPrincipalCents: 0,
      unappliedCents: 300_000,
    });
    expect(errorCode(pay({installment: inst, amountCents: 300_000, creditorAllocation: {interestCents: 100}}))).toBe(
      'COMPOSITION_REQUIRED',
    );
  });

  it('cláusula contratual: sem a aplicação informada é recusado; com ela, aceito (casos 5.25/5.26)', () => {
    const inst = installment({totalCents: 100_000, principalCents: 90_000, interestCents: 5_000, chargesCents: 5_000, compositionSource: 'informed'});
    const c = contract({paymentAllocationRule: 'contract_clause'});
    expect(errorCode(pay({installment: inst, contract: c, amountCents: 100_000}))).toBe('CONTRACT_CLAUSE_REQUIRES_ALLOCATION');
    expect(
      ok(pay({installment: inst, contract: c, amountCents: 100_000, creditorAllocation: {chargesCents: 5_000, interestCents: 5_000, principalCents: 90_000}})),
    ).toMatchObject({source: 'creditor_statement', appliedChargesCents: 5_000, unappliedCents: 0});
  });

  it('valida cancelamento, data e encargos de atraso como a RPC', () => {
    expect(errorCode(pay({installment: installment({status: 'cancelled'})}))).toBe('CANCELLED');
    expect(errorCode(pay({contract: contract({status: 'cancelled'})}))).toBe('CANCELLED');
    expect(errorCode(pay({contract: contract({deleted: true})}))).toBe('CANCELLED');
    expect(errorCode(pay({paymentDate: null}))).toBe('INVALID_PAYMENT');
    expect(errorCode(pay({amountCents: 0}))).toBe('INVALID_PAYMENT');
    expect(errorCode(pay({amountCents: 1_000, lateChargesCents: 2_000}))).toBe('INVALID_PAYMENT');
  });
});

describe('totais pagos, status e saldo (espelho do trigger e das views)', () => {
  const p = (over: Partial<PaymentRecord>): PaymentRecord => ({
    id: 'p1',
    installmentId: 'i1',
    kind: 'payment',
    reversesPaymentId: null,
    paymentDate: '2026-01-12',
    amountCents: 103_007,
    lateChargesCents: 1_000,
    appliedInterestCents: 3_000,
    appliedPrincipalCents: 99_007,
    appliedChargesCents: 0,
    unappliedCents: 0,
    ...over,
  });
  const inst = {id: 'i1', status: 'pending' as const, totalCents: 102_007};

  it('pagamento soma (sem o atraso) e estorno subtrai, devolvendo a pendente', () => {
    const payment = p({});
    expect(computePaidTotals(inst, [payment])).toMatchObject({paidTotalCents: 102_007, appliedPrincipalCents: 99_007, status: 'paid'});
    const reversal = p({id: 'r1', kind: 'reversal', reversesPaymentId: 'p1', paymentDate: '2026-11-30'});
    expect(computePaidTotals(inst, [payment, reversal])).toMatchObject({paidTotalCents: 0, appliedPrincipalCents: 0, status: 'pending'});
    expect(hasValidPayment('i1', [payment])).toBe(true);
    expect(hasValidPayment('i1', [payment, reversal])).toBe(false);
    expect(computePaidTotals({...inst, status: 'cancelled'}, [])).toMatchObject({status: 'cancelled'});
  });

  it('vencida é derivada da data, sem rotina agendada', () => {
    expect(describeInstallment({status: 'pending', totalCents: 1_000, paidTotalCents: 0, dueDate: '2026-02-10'}, '2026-03-02')).toEqual({
      openCents: 1_000,
      isOverdue: true,
      daysOverdue: 20,
    });
    expect(describeInstallment({status: 'paid', totalCents: 1_000, paidTotalCents: 1_000, dueDate: '2026-02-10'}, '2026-03-02')).toEqual({
      openCents: 0,
      isOverdue: false,
      daysOverdue: 0,
    });
    expect(describeInstallment({status: 'cancelled', totalCents: 1_000, paidTotalCents: 0, dueDate: '2026-02-10'}, '2026-03-02').openCents).toBe(0);
  });

  it('saldo devedor só com composição conhecida; senão, saldo nominal a vencer (decisão 6)', () => {
    const known = computeContractBalance(
      300_000,
      [
        {status: 'paid', compositionSource: 'computed_price', appliedPrincipalCents: 99_007, totalCents: 102_007, paidTotalCents: 102_007, dueDate: '2026-01-10'},
        {status: 'pending', compositionSource: 'computed_price', appliedPrincipalCents: 0, totalCents: 102_007, paidTotalCents: 0, dueDate: '2026-02-10'},
      ],
      '2026-03-01',
    );
    expect(known).toEqual({
      compositionKnown: true,
      principalPaidCents: 99_007,
      outstandingPrincipalCents: 200_993,
      remainingNominalCents: 102_007,
      overdueCount: 1,
      overdueCents: 102_007,
    });
    const unknown = computeContractBalance(
      500_000,
      [{status: 'pending', compositionSource: 'unknown', appliedPrincipalCents: 0, totalCents: 300_000, paidTotalCents: 0, dueDate: '2027-01-15'}],
      '2026-03-01',
    );
    expect(unknown.outstandingPrincipalCents).toBeNull();
    expect(unknown.remainingNominalCents).toBe(300_000);
  });

  it('aponta divergência de composição sem corrigir', () => {
    expect(
      findCompositionDivergences([
        {number: 1, compositionSource: 'informed', principalCents: 900, interestCents: 100, chargesCents: 0, totalCents: 1_000},
        {number: 2, compositionSource: 'informed', principalCents: 900, interestCents: 100, chargesCents: 0, totalCents: 999},
        {number: 3, compositionSource: 'unknown', principalCents: null, interestCents: 5, chargesCents: 0, totalCents: 1_000},
      ]).map((d) => d.number),
    ).toEqual([2, 3]);
  });
});

describe('pagamento sobre o cronograma Price calculado (parcela fixa)', () => {
  const schedule = buildPriceSchedule({
    financedCents: 12_000_000,
    rate: 0.015,
    ratePeriod: 'monthly',
    installmentCount: 48,
    firstDueDate: '2026-01-10',
  });
  const asInstallment = (r: ScheduleInstallment): AllocationInstallment => ({
    status: 'pending',
    compositionSource: r.compositionSource,
    totalCents: r.totalCents,
    principalCents: r.principalCents,
    interestCents: r.interestCents,
    chargesCents: r.chargesCents,
    paidTotalCents: 0,
    appliedInterestCents: 0,
    appliedPrincipalCents: 0,
    appliedChargesCents: 0,
  });
  const last = asInstallment(schedule[47]!);

  it('o valor exato do carnê (R$ 3.525,00) quita a última parcela, sem ser tratado como parcial', () => {
    expect(ok(pay({installment: last, amountCents: 352_500, paymentDate: '2029-12-10'}))).toMatchObject({
      source: 'legal_default',
      appliedInterestCents: 5_208,
      appliedPrincipalCents: 347_292,
      unappliedCents: 0,
      remainingCents: 0,
    });
  });

  it('cada uma das 48 parcelas aceita exatamente R$ 3.525,00 e nada a mais', () => {
    for (const r of schedule) {
      expect(errorCode(pay({installment: asInstallment(r), amountCents: 352_500}))).toBe('OK');
      expect(errorCode(pay({installment: asInstallment(r), amountCents: 352_501}))).toBe('OVERPAYMENT');
    }
  });

  it('parcial permitido na última parcela: juros primeiro, saldo restante só de principal', () => {
    const first = ok(pay({installment: last, contract: contract({allowsPartialPayment: true}), amountCents: 100_000}));
    expect(first).toMatchObject({appliedInterestCents: 5_208, appliedPrincipalCents: 94_792, remainingCents: 252_500});
    const after: AllocationInstallment = {
      ...last,
      status: 'partially_paid',
      paidTotalCents: 100_000,
      appliedInterestCents: 5_208,
      appliedPrincipalCents: 94_792,
    };
    expect(ok(pay({installment: after, contract: contract({allowsPartialPayment: true}), amountCents: 252_500}))).toMatchObject({
      appliedInterestCents: 0,
      appliedPrincipalCents: 252_500,
      remainingCents: 0,
    });
  });

  it('composição do credor diferente da simulação: cadastrada como informada, o pagamento segue o credor', () => {
    const informed = buildContractSchedule({
      amortizationSystem: 'price',
      financedCents: 300_000,
      installmentCents: 102_007,
      installmentCount: 3,
      firstDueDate: '2026-01-10',
      rate: 0.01,
      ratePeriod: 'monthly',
      creditorSchedule: [
        {number: 1, dueDate: '2026-01-10', principalCents: 99_000, interestCents: 3_007, totalCents: 102_007},
        {number: 2, dueDate: '2026-02-10', principalCents: 100_000, interestCents: 2_007, totalCents: 102_007},
        {number: 3, dueDate: '2026-03-10', principalCents: 101_000, interestCents: 1_007, totalCents: 102_007},
      ],
    });
    const inst = asInstallment(informed[0]!);
    expect(inst.compositionSource).toBe('informed');
    expect(ok(pay({installment: inst, amountCents: 102_007, creditorAllocation: {interestCents: 3_007, principalCents: 99_000}}))).toMatchObject({
      source: 'creditor_statement',
      appliedInterestCents: 3_007,
      appliedPrincipalCents: 99_000,
    });
  });
});
