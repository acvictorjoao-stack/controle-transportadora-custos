import {describe, expect, it} from 'vitest';

import {buildDashboardResultAfterInterest} from '../model/dashboard-result';
import {
  buildDashboardFinancingPeriod,
  type DashboardFinancingPosition,
  type DreFinancingFigures,
  resultAfterFinancingCents,
} from '../model/dre-financing';
import {buildDashboardFinancingExport, buildDreFinancingExport} from '../model/report-export';
import type {DashboardFinancingResult} from '../queries/financing-dre-queries';

const FIGURES: DreFinancingFigures = {
  interestAndChargesCents: 4_100_000,
  lateChargesCents: 88_446,
  financialCostCents: 4_188_446,
  amortizationCents: 4_777_756,
  paidAmortizationCents: 769_067,
  paymentsCents: 1_494_367,
  unknownComposition: {count: 0, cents: 0},
  includesUnallocated: true,
  partialMonths: false,
};
const POSITION: DashboardFinancingPosition = {
  activeContracts: 1,
  financedVehicles: 1,
  monthlyInstallmentsCents: 1_494_367,
  outstandingPrincipalCents: 51_230_933,
  remainingNominalUnknownCents: 0,
  overdue: {count: 0, cents: 0, oldestDueDate: null},
  upcoming30: {count: 0, cents: 0},
};
const ok = (figures: Partial<DreFinancingFigures> = {}, costCenterFilter = false): DashboardFinancingResult => ({
  kind: 'ok',
  position: POSITION,
  period: costCenterFilter
    ? null
    : buildDashboardFinancingPeriod({...FIGURES, ...figures}, {totalCosts: 126_002.7, totalKm: 7_805}),
  costCenterFilter,
});
const build = (data: DashboardFinancingResult | null, operatingProfit: number | null = 18_107.3, failed = false) =>
  buildDashboardResultAfterInterest({data, failed, operatingProfit});
const plain = (text: string) => text.replace(/\u00a0/g, ' ');

describe('Resultado após juros', () => {
  it('é o Lucro Operacional menos juros, encargos e atraso, uma vez só; amortização fica fora', () => {
    const out = build(ok())!;
    expect(out.valueCents).toBe(1_810_730 - 4_188_446);
    expect(plain(out.subtitle)).toBe(
      'lucro operacional − R$ 41.884,46 de juros e encargos (R$ 884,46 por atraso)',
    );
    expect(out.notes).toEqual([]);
    expect(build(ok({amortizationCents: 999_999_999, paidAmortizationCents: 999_999_999}))!.valueCents).toBe(out.valueCents);
  });

  it('é o mesmo número da DRE, na tela e na exportação', () => {
    const out = build(ok())!;
    expect(out.valueCents).toBe(resultAfterFinancingCents(18_107.3, FIGURES.financialCostCents));
    const dre = buildDreFinancingExport({kind: 'ok', figures: FIGURES}, 18_107.3)!;
    const dash = buildDashboardFinancingExport(ok(), false, out)!;
    const dreResult = dre.kpis!.find((kpi) => kpi.label === '= Resultado após custos financeiros')!;
    expect(dash.kpis).toHaveLength(1);
    expect(dash.kpis![0]!.label).toMatch(/^Resultado após juros \(/);
    expect(dash.kpis![0]!.value).toBe(dreResult.value);
  });

  it('valores grandes, negativos e zerados', () => {
    expect(build(ok(), 98_765_432.1)!.valueCents).toBe(9_876_543_210 - 4_188_446);
    expect(build(ok(), -50_000)!.valueCents).toBe(-5_000_000 - 4_188_446);
    expect(build(ok(), 0)!.valueCents).toBe(-4_188_446);
    const zero = build(ok({interestAndChargesCents: 0, lateChargesCents: 0, financialCostCents: 0}))!;
    expect(zero).toEqual({valueCents: 1_810_730, chargesCents: 0, subtitle: 'sem juros de financiamentos no período', notes: []});
  });

  it('avisa o que ficou de fora: composição, filtro e mês incompleto', () => {
    expect(plain(build(ok({unknownComposition: {count: 1, cents: 150_000}}))!.notes[0]!)).toBe(
      'Faltam os juros de 1 parcela (R$ 1.500,00) sem composição informada.',
    );
    expect(build(ok({includesUnallocated: false, partialMonths: true}))!.notes).toEqual([
      'Com este filtro, entra só a parte dos juros rateada às viagens.',
    ]);
    expect(build(ok({partialMonths: true}))!.notes).toHaveLength(1);
  });

  it('sem como calcular mostra o motivo, nunca o lucro sem juros', () => {
    expect(build(null, 18_107.3, true)).toMatchObject({valueCents: null});
    expect(build(ok({}, true), null)).toMatchObject({valueCents: null, subtitle: 'não se aplica com filtro de centro de custo'});
    expect(build(ok(), null)).toMatchObject({valueCents: null});
  });

  it('período sem dados: "—" como no Lucro Operacional; com juros, o valor aparece', () => {
    const empty = {failed: false, operatingProfit: 0, hasOperationalData: false};
    const none = {interestAndChargesCents: 0, lateChargesCents: 0, financialCostCents: 0};
    expect(buildDashboardResultAfterInterest({...empty, data: ok(none)})).toMatchObject({valueCents: null});
    expect(buildDashboardResultAfterInterest({...empty, data: ok()})).toMatchObject({valueCents: -4_188_446});
  });

  it('sem contratos ou sem acesso: sem card e sem linha na exportação', () => {
    expect(build(null)).toBeNull();
    expect(build({kind: 'none'})).toBeNull();
    expect(buildDashboardFinancingExport({kind: 'none'}, false, null)).toBeNull();
    expect(buildDashboardFinancingExport(null, false, null)).toBeNull();
    // Sem o resultado informado, a exportação é a de antes.
    expect(buildDashboardFinancingExport(ok(), false)!.kpis).toBeUndefined();
  });
});
