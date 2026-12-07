// Fechamento do módulo: amortização PROGRAMADA × amortização PAGA.
// Cenário igual ao da homologação em produção (07/12/2026): Price R$ 520 mil,
// 1,39% a.m., 48× R$ 14.943,67 (R$ 25,00 de encargos), 1º vencimento em
// 20/06/2026, só a parcela 1 paga (principal R$ 7.690,67).
import {describe, expect, it} from 'vitest';

import {buildDreFinancing} from '../model/dre-financing';
import {totalsByMonthOfYear} from '../model/monthly-totals';
import {buildProfitabilityFinancing, buildVehicleCostMonths, mergeVehicleProfitability} from '../model/vehicle-cost';
import {allocateFinancingCostByMonthlyMileage, costsFromVehicleFigures} from '../services/mileage-allocation';
import {computeMonthlyFigures, splitFiguresByVehicle} from '../services/monthly-figures';
import {buildPriceSchedule} from '../services/schedule';
import type {FinancingVehicleLink, InstallmentState, PaymentRecord} from '../types';

const F = 'F';
const V1 = 'v1';
const V2 = 'v2';
const YEAR = {dateFrom: '2026-01-01', dateTo: '2026-12-31'};

function installmentsOfContractA(): InstallmentState[] {
  const schedule = buildPriceSchedule({
    financedCents: 52_000_000,
    rate: 0.0139,
    ratePeriod: 'monthly',
    installmentCount: 48,
    firstDueDate: '2026-06-20',
    chargesPerInstallmentCents: 2_500,
    contractedPaymentCents: 1_491_867,
  });
  return schedule.map((r) => ({
    id: `i${r.number}`,
    financingId: F,
    number: r.number,
    dueDate: r.dueDate,
    principalCents: r.principalCents,
    interestCents: r.interestCents,
    chargesCents: r.chargesCents,
    totalCents: r.totalCents,
    compositionSource: r.compositionSource,
    status: 'pending',
    paidTotalCents: 0,
    appliedInterestCents: 0,
    appliedPrincipalCents: 0,
    appliedChargesCents: 0,
  }));
}

const PAYMENT_1: PaymentRecord = {
  id: 'p1',
  installmentId: 'i1',
  kind: 'payment',
  reversesPaymentId: null,
  paymentDate: '2026-06-20',
  amountCents: 1_494_367,
  lateChargesCents: 0,
  appliedInterestCents: 722_800,
  appliedPrincipalCents: 769_067,
  appliedChargesCents: 2_500,
  unappliedCents: 0,
};

function figuresFor(payments: PaymentRecord[], links: FinancingVehicleLink[]) {
  const monthly = computeMonthlyFigures({
    financings: [{id: F, status: 'active', deletedAt: null, financedAmountCents: 52_000_000}],
    installments: installmentsOfContractA(),
    payments,
  });
  return {monthly, figures: splitFiguresByVehicle(monthly, links)};
}

const ONE_VEHICLE: FinancingVehicleLink[] = [{financingId: F, vehicleId: V1, sharePercent: 100, startDate: '2026-05-20', endDate: null}];

function profitability(payments: PaymentRecord[], links: FinancingVehicleLink[] = ONE_VEHICLE) {
  const {figures} = figuresFor(payments, links);
  const financial = allocateFinancingCostByMonthlyMileage({basis: 'financial_cost', costs: costsFromVehicleFigures(figures, 'financial_cost'), trips: []});
  const cash = allocateFinancingCostByMonthlyMileage({basis: 'cash_reference', costs: costsFromVehicleFigures(figures, 'cash_reference'), trips: []});
  const result = buildProfitabilityFinancing({filters: YEAR, trips: [], financial, cash, figures, vehicleBranches: new Map()});
  return {figures, financial, cash, result};
}

describe('amortização programada × paga (Rentabilidade por Veículo)', () => {
  it('cenário da homologação: programada R$ 56.132,34 (parcelas 1–7) e paga R$ 7.690,67 (só a parcela 1)', () => {
    const {result} = profitability([PAYMENT_1]);
    const v1 = result.byVehicle.get(V1)!;
    expect(v1.amortizationCents).toBe(5_613_234);
    expect(v1.paidAmortizationCents).toBe(769_067);
    // O custo financeiro (DRE) não muda com a correção.
    expect(v1.financialCostCents).toBe(4_847_335);
  });

  it('a linha da tela traz as duas colunas, separadas', () => {
    const {result} = profitability([PAYMENT_1]);
    const rows = mergeVehicleProfitability(
      [{vehicleId: V1, label: 'HML1A01', revenue: 32_330, totalCost: 5_547, operationalProfit: 26_783, totalKm: 1_460}],
      result,
      new Map(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({amortizationCents: 5_613_234, paidAmortizationCents: 769_067, resultAfterFinancingCents: 2_678_300 - 4_847_335});
  });

  it('sem pagamento: paga = 0, programada inalterada', () => {
    const {result} = profitability([]);
    expect(result.byVehicle.get(V1)).toMatchObject({amortizationCents: 5_613_234, paidAmortizationCents: 0});
  });

  it('estorno: sai no mês do estorno; no ano o líquido volta a zero', () => {
    const reversal: PaymentRecord = {...PAYMENT_1, id: 'r1', kind: 'reversal', reversesPaymentId: 'p1', paymentDate: '2026-08-05'};
    const {figures, result} = profitability([PAYMENT_1, reversal]);
    expect(result.byVehicle.get(V1)!.paidAmortizationCents).toBe(0);
    const byMonth = new Map(figures.map((f) => [f.month, f.paidPrincipalCents]));
    expect(byMonth.get('2026-06-01')).toBe(769_067);
    expect(byMonth.get('2026-08-01')).toBe(-769_067);
  });

  it('dois veículos (60/40): a paga é dividida pelo maior resto e soma exatamente o principal pago', () => {
    const links: FinancingVehicleLink[] = [
      {financingId: F, vehicleId: V1, sharePercent: 60, startDate: '2026-05-20', endDate: null},
      {financingId: F, vehicleId: V2, sharePercent: 40, startDate: '2026-05-20', endDate: null},
    ];
    const {result} = profitability([PAYMENT_1], links);
    const a = result.byVehicle.get(V1)!.paidAmortizationCents;
    const b = result.byVehicle.get(V2)!.paidAmortizationCents;
    expect(a + b).toBe(769_067);
    expect(a).toBe(461_440);
    expect(b).toBe(307_627);
  });

  it('filtro de cliente/rota/motorista: nem programada nem paga entram (são do veículo, não da viagem)', () => {
    const {figures, financial, cash} = profitability([PAYMENT_1]);
    const result = buildProfitabilityFinancing({filters: {...YEAR, customerId: 'c1'}, trips: [], financial, cash, figures, vehicleBranches: new Map()});
    expect(result.byVehicle.get(V1)).toBeUndefined();
  });
});

describe('amortização paga nas demais telas', () => {
  it('Custo por veículo (mês a mês): paga só em jun/2026', () => {
    const {figures, financial} = profitability([PAYMENT_1]);
    const months = new Set(['2026-06-01', '2026-07-01', '2026-12-01']);
    const rows = buildVehicleCostMonths({figures, financial, months});
    const by = new Map(rows.map((r) => [r.month, r]));
    expect(by.get('2026-06-01')).toMatchObject({amortizationCents: 769_067, paidAmortizationCents: 769_067});
    expect(by.get('2026-07-01')).toMatchObject({amortizationCents: 779_757, paidAmortizationCents: 0});
    expect(by.get('2026-12-01')!.paidAmortizationCents).toBe(0);
  });

  it('DRE (fora do resultado): paga R$ 7.690,67 e programada R$ 56.132,34 em jun–dez; custo financeiro igual', () => {
    const {figures, financial} = profitability([PAYMENT_1]);
    const late = allocateFinancingCostByMonthlyMileage({
      basis: 'financial_cost',
      costs: costsFromVehicleFigures(figures, 'financial_cost').map((c, k) => ({...c, amountCents: figures[k]!.lateChargesCents})),
      trips: [],
    });
    const dre = buildDreFinancing({
      filters: {dateFrom: '2026-06-01', dateTo: '2026-12-31'},
      trips: [],
      financial,
      late,
      figures,
      ledger: {contracts: [], installments: [], payments: [PAYMENT_1], links: []} as never,
      vehicleBranches: new Map(),
    });
    expect(dre.financialCostCents).toBe(4_847_335);
    expect(dre.amortizationCents).toBe(5_613_234);
    expect(dre.paidAmortizationCents).toBe(769_067);
    expect(dre.paymentsCents).toBe(1_494_367);
  });

  it('aba Custos mensais do contrato: totais do ano com programada e paga', () => {
    const {monthly} = figuresFor([PAYMENT_1], ONE_VEHICLE);
    const months = totalsByMonthOfYear(monthly, 2026);
    const total = months.reduce((s, m) => ({programada: s.programada + m.amortizationCents, paga: s.paga + m.paidPrincipalCents}), {programada: 0, paga: 0});
    expect(total).toEqual({programada: 5_613_234, paga: 769_067});
  });
});
