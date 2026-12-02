import {describe, expect, it} from 'vitest';

import {buildContractDraft, type ContractDraftInput, sumSharePercent, toCreatePayload} from '../model/contract-draft';
import {computePricePaymentCents} from '../services/schedule';

const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';

const base = (over: Partial<ContractDraftInput> = {}): ContractDraftInput => ({
  title: 'Caminhão 1',
  creditorName: 'Banco X',
  supplierId: null,
  contractNumber: '123',
  contractDate: '2025-12-15',
  firstDueDate: '2026-01-10',
  financedCents: 12_000_000,
  downPaymentCents: 0,
  installmentCount: 48,
  installmentCents: 352_500,
  amortizationSystem: 'price',
  monthlyRatePercent: 1.5,
  chargesPerInstallmentCents: 0,
  allowsPartialPayment: false,
  paymentAllocationRule: 'legal_default',
  allocationClauseText: null,
  notes: null,
  vehicles: [{vehicleId: V1, sharePercent: 100}],
  ...over,
});

const ok = (input: ContractDraftInput) => {
  const draft = buildContractDraft(input);
  if (!draft.ok) throw new Error(draft.error);
  return draft;
};

describe('cadastro do contrato pelo motor da etapa 3', () => {
  it('exemplo do planejamento: Price 48 × R$ 3.525,00 com taxa digitada em percentual', () => {
    const draft = ok(base());
    expect(draft.monthlyRate).toBe(0.015);
    expect(draft.schedule).toHaveLength(48);
    expect(draft.schedule.every((r) => r.totalCents === 352_500 && r.compositionSource === 'computed_price')).toBe(true);
    expect(draft.installmentAmountCents).toBe(352_500);
    expect(draft.compositionUnknown).toBe(false);
  });

  it('o valor do carnê prevalece (até R$ 0,01 do cálculo arredondado para cima)', () => {
    const calc = computePricePaymentCents({financedCents: 99_999, rate: 0.03, ratePeriod: 'monthly', installmentCount: 7});
    expect(calc).toBe(16_051);
    const draft = ok(base({financedCents: 99_999, installmentCount: 7, monthlyRatePercent: 3, installmentCents: 16_050}));
    expect(draft.schedule.every((r) => r.totalCents === 16_050)).toBe(true);
  });

  it('carnê diferente do cálculo em mais de R$ 0,01: recusa e orienta a informar a composição do credor', () => {
    const draft = buildContractDraft(base({installmentCents: 352_600}));
    expect(draft.ok).toBe(false);
    expect(!draft.ok && draft.error).toMatch(/difere do cálculo.*composição/);
  });

  it('SAC: parcela gravada é a 1ª; encargos fixos ficam separados dos juros', () => {
    const draft = ok(
      base({amortizationSystem: 'sac', installmentCents: null, financedCents: 300_000, installmentCount: 3, monthlyRatePercent: 1, chargesPerInstallmentCents: 1_500}),
    );
    expect(draft.schedule.map((r) => [r.principalCents, r.interestCents, r.chargesCents, r.totalCents])).toEqual([
      [100_000, 3_000, 1_500, 104_500],
      [100_000, 2_000, 1_500, 103_500],
      [100_000, 1_000, 1_500, 102_500],
    ]);
    expect(draft.installmentAmountCents).toBe(104_500);
  });

  it('sem taxa mensal (Outro / Não informado): só o total, juros e principal nulos, sem estimativa', () => {
    for (const system of ['other', 'unknown'] as const) {
      const draft = ok(base({amortizationSystem: system, monthlyRatePercent: 2, chargesPerInstallmentCents: 999}));
      expect(draft.monthlyRate).toBeNull();
      expect(draft.compositionUnknown).toBe(true);
      expect(draft.schedule.every((r) => r.principalCents === null && r.interestCents === null && r.chargesCents === 0)).toBe(true);
    }
  });

  it('Price/SAC sem taxa, taxa com mais de 4 casas no percentual ou 100% ou mais: recusa', () => {
    expect(buildContractDraft(base({monthlyRatePercent: null})).ok).toBe(false);
    expect(buildContractDraft(base({monthlyRatePercent: 1.23456})).ok).toBe(false);
    expect(buildContractDraft(base({monthlyRatePercent: 100})).ok).toBe(false);
  });

  it('veículos: percentuais somam 100, sem repetição, até 4 casas', () => {
    expect(sumSharePercent([{vehicleId: V1, sharePercent: 33.3333}, {vehicleId: V2, sharePercent: 66.6667}])).toBe(100);
    expect(ok(base({vehicles: [{vehicleId: V1, sharePercent: 60}, {vehicleId: V2, sharePercent: 40}]})).ok).toBe(true);
    expect(buildContractDraft(base({vehicles: [{vehicleId: V1, sharePercent: 60}, {vehicleId: V2, sharePercent: 30}]})).ok).toBe(false);
    expect(buildContractDraft(base({vehicles: [{vehicleId: V1, sharePercent: 50}, {vehicleId: V1, sharePercent: 50}]})).ok).toBe(false);
    expect(buildContractDraft(base({vehicles: [{vehicleId: V1, sharePercent: 50.00001}, {vehicleId: V2, sharePercent: 49.99999}]})).ok).toBe(false);
    expect(buildContractDraft(base({vehicles: []})).ok).toBe(false);
  });

  it('prévia do formulário: só o que muda o cronograma é exigido; o salvamento confere tudo', () => {
    const incomplete = base({title: '', creditorName: '', vehicles: []});
    expect(buildContractDraft(incomplete).ok).toBe(false);
    const preview = buildContractDraft(incomplete, {scheduleOnly: true});
    expect(preview.ok && preview.schedule).toHaveLength(48);
    expect(buildContractDraft(base({installmentCents: 352_600}), {scheduleOnly: true}).ok).toBe(false);
  });

  it('valida datas, prazo, limites e cláusula contratual', () => {
    expect(buildContractDraft(base({firstDueDate: '2025-12-01'})).ok).toBe(false);
    expect(buildContractDraft(base({installmentCount: 361})).ok).toBe(false);
    expect(buildContractDraft(base({financedCents: 0})).ok).toBe(false);
    expect(buildContractDraft(base({financedCents: 100_000_000_000_000})).ok).toBe(false);
    expect(buildContractDraft(base({paymentAllocationRule: 'contract_clause', allocationClauseText: '  '})).ok).toBe(false);
  });

  it('payload da RPC: valores em reais vindos do cronograma do motor; taxa decimal só com período mensal', () => {
    const input = base({vehicles: [{vehicleId: V1, sharePercent: 60}, {vehicleId: V2, sharePercent: 40}], contractNumber: '  '});
    const draft = ok(input);
    const payload = toCreatePayload(input, draft, {companyId: 'c', creationRequestId: 'req-123456'});
    expect(payload.financing).toMatchObject({
      company_id: 'c',
      creation_request_id: 'req-123456',
      financed_amount: 120_000,
      installment_amount: 3_525,
      interest_rate: 0.015,
      rate_period: 'monthly',
      amortization_system: 'price',
      vehicle_split_mode: 'percent',
      contract_number: null,
      allocation_clause_text: null,
    });
    expect(payload.vehicles).toEqual([
      {vehicle_id: V1, share_percent: 60, start_date: '2025-12-15'},
      {vehicle_id: V2, share_percent: 40, start_date: '2025-12-15'},
    ]);
    expect(payload.installments).toHaveLength(48);
    expect(payload.installments[0]).toEqual({
      number: 1,
      due_date: '2026-01-10',
      principal_amount: 1_725,
      interest_amount: 1_800,
      charges_amount: 0,
      total_amount: 3_525,
      composition_source: 'computed_price',
    });
    const unknown = toCreatePayload(base({amortizationSystem: 'unknown'}), ok(base({amortizationSystem: 'unknown'})), {
      companyId: 'c',
      creationRequestId: 'req-123456',
    });
    expect(unknown.financing).toMatchObject({interest_rate: null, rate_period: null, vehicle_split_mode: 'single'});
    expect(unknown.installments[0]).toMatchObject({principal_amount: null, interest_amount: null, composition_source: 'unknown'});
  });
});
