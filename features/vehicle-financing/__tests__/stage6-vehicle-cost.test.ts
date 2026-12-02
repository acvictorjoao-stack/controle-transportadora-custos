// Etapa 6: custo do financiamento por veículo e por viagem.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

import {describe, expect, it} from 'vitest';

import {
  buildProfitabilityFinancing,
  buildVehicleCostMonths,
  type CostTrip,
  fullMonthsInPeriod,
  mergeVehicleProfitability,
  monthsTouchingPeriod,
  type ProfitabilityFilters,
} from '../model/vehicle-cost';
import {buildTripFinancingColumns} from '../model/trip-financing-columns';
import {
  allocateFinancingCostByMonthlyMileage,
  type AllocationTrip,
  costsFromVehicleFigures,
} from '../services/mileage-allocation';
import {computeMonthlyFigures, splitFiguresByVehicle} from '../services/monthly-figures';
import {buildPriceSchedule} from '../services/schedule';
import type {InstallmentState} from '../types';

const V1 = 'v1';
const V2 = 'v2';

/** Contrato Price R$ 60 mil, 1,49% a.m., 12x, 60/40 entre dois veículos. */
function scenario() {
  const schedule = buildPriceSchedule({financedCents: 6_000_000, rate: 0.0149, ratePeriod: 'monthly', installmentCount: 12, firstDueDate: '2026-01-10'});
  const installments: InstallmentState[] = schedule.map((r) => ({
    id: `i${r.number}`,
    financingId: 'F',
    number: r.number,
    dueDate: r.dueDate,
    principalCents: r.principalCents,
    interestCents: r.interestCents,
    chargesCents: 0,
    totalCents: r.totalCents,
    compositionSource: r.compositionSource,
    status: 'pending',
    paidTotalCents: 0,
    appliedInterestCents: 0,
    appliedPrincipalCents: 0,
    appliedChargesCents: 0,
  }));
  const monthly = computeMonthlyFigures({
    financings: [{id: 'F', status: 'active', deletedAt: null, financedAmountCents: 6_000_000}],
    installments,
    payments: [],
  });
  const figures = splitFiguresByVehicle(monthly, [
    {financingId: 'F', vehicleId: V1, sharePercent: 60, startDate: '2025-12-01', endDate: null},
    {financingId: 'F', vehicleId: V2, sharePercent: 40, startDate: '2025-12-01', endDate: null},
  ]);
  // V1 roda em janeiro (2 viagens) e fevereiro (1); V2 só em janeiro.
  const raw: (AllocationTrip & {meta: Omit<CostTrip, 'tripId' | 'vehicleId'>})[] = [
    trip('t1', V1, '2026-01-15T15:00:00Z', 300, {customerId: 'c1', branchId: 'b1', completedDate: '2026-01-15'}),
    trip('t2', V1, '2026-01-28T15:00:00Z', 100, {customerId: 'c2', branchId: 'b1', completedDate: '2026-01-28'}),
    trip('t3', V1, '2026-02-10T15:00:00Z', 250, {customerId: 'c1', branchId: 'b1', completedDate: '2026-02-10'}),
    trip('t4', V2, '2026-01-20T15:00:00Z', 500, {customerId: 'c1', branchId: 'b2', completedDate: '2026-01-20'}),
  ];
  const trips: CostTrip[] = raw.map((t) => ({tripId: t.tripId, vehicleId: t.vehicleId, ...t.meta}));
  const financial = allocateFinancingCostByMonthlyMileage({basis: 'financial_cost', costs: costsFromVehicleFigures(figures, 'financial_cost'), trips: raw});
  const cash = allocateFinancingCostByMonthlyMileage({basis: 'cash_reference', costs: costsFromVehicleFigures(figures, 'cash_reference'), trips: raw});
  return {schedule, figures, trips, financial, cash, branches: new Map<string, string | null>([[V1, 'b1'], [V2, 'b2']])};
}

function trip(
  tripId: string,
  vehicleId: string,
  completedAt: string,
  km: number,
  meta: Partial<CostTrip> & {completedDate: string},
): AllocationTrip & {meta: Omit<CostTrip, 'tripId' | 'vehicleId'>} {
  return {
    tripId,
    vehicleId,
    tripStatus: 'completed',
    completedAt,
    deletedAt: null,
    initialOdometerKm: 1000,
    finalOdometerKm: 1000 + km,
    plannedDistanceKm: null,
    meta: {tripNumber: tripId.toUpperCase(), branchId: null, customerId: null, routeId: null, driverId: null, ...meta},
  };
}

const jan = (over: Partial<ProfitabilityFilters> = {}): ProfitabilityFilters => ({dateFrom: '2026-01-01', dateTo: '2026-01-31', ...over});

describe('períodos', () => {
  it('meses inteiros e meses que tocam o período', () => {
    expect([...fullMonthsInPeriod('2026-01-01', '2026-03-31')]).toEqual(['2026-01-01', '2026-02-01', '2026-03-01']);
    expect([...fullMonthsInPeriod('2026-01-15', '2026-03-10')]).toEqual(['2026-02-01']);
    expect([...fullMonthsInPeriod('2026-02-01', '2026-02-28')]).toEqual(['2026-02-01']);
    expect(monthsTouchingPeriod('2025-12-20', '2026-02-05')).toEqual(['2025-12-01', '2026-01-01', '2026-02-01']);
    expect(monthsTouchingPeriod('2026-03-01', '2026-02-01')).toEqual([]);
  });
});

describe('rateio: os centavos se conservam (motor da etapa 3)', () => {
  it('rateado + não rateado = custo financeiro de cada veículo e mês', () => {
    const s = scenario();
    const rows = buildVehicleCostMonths({figures: s.figures, financial: s.financial, months: new Set(monthsTouchingPeriod('2026-01-01', '2026-12-31'))});
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.allocatedCents + r.unallocatedCents).toBe(r.financialCostCents);
    const jan1 = rows.find((r) => r.vehicleId === V1 && r.month === '2026-01-01')!;
    expect(jan1).toMatchObject({km: 400, tripCount: 2, unallocatedCents: 0});
    expect(jan1.financialCostPerKmCents).toBeCloseTo(jan1.financialCostCents / 400, 10);
    const mar1 = rows.find((r) => r.vehicleId === V1 && r.month === '2026-03-01')!;
    expect(mar1).toMatchObject({km: 0, allocatedCents: 0, unallocatedReason: 'NO_MILEAGE'});
    expect(mar1.unallocatedCents).toBe(mar1.financialCostCents);
    // Soma de V1 + V2 no mês = juros do contrato no mês (60/40 pelo maior resto).
    const janTotal = rows.filter((r) => r.month === '2026-01-01').reduce((sum, r) => sum + r.financialCostCents, 0);
    expect(janTotal).toBe(s.schedule[0]!.interestCents);
  });
});

describe('rentabilidade por veículo: colunas novas', () => {
  it('mês inteiro sem filtro de viagem: rateado + não rateado; amortização informada', () => {
    const s = scenario();
    const result = buildProfitabilityFinancing({filters: jan(), trips: s.trips, financial: s.financial, cash: s.cash, figures: s.figures, vehicleBranches: s.branches});
    const v1 = result.byVehicle.get(V1)!;
    const janFig = s.figures.find((f) => f.vehicleId === V1 && f.month === '2026-01-01')!;
    expect(v1.financialCostCents).toBe(janFig.financialCostCents);
    expect(v1.amortizationCents).toBe(janFig.amortizationCents);
    expect(result).toMatchObject({includesUnallocated: true, partialMonths: false});
  });

  it('filtro de cliente: só a parte rateada às viagens filtradas, sem não rateado nem amortização', () => {
    const s = scenario();
    const result = buildProfitabilityFinancing({
      filters: jan({customerId: 'c1'}),
      trips: s.trips,
      financial: s.financial,
      cash: s.cash,
      figures: s.figures,
      vehicleBranches: s.branches,
    });
    const t1 = s.financial.allocations.find((a) => a.tripId === 't1' && a.month === '2026-01-01')!;
    expect(result.byVehicle.get(V1)).toMatchObject({allocatedCents: t1.amountCents, unallocatedCents: 0, amortizationCents: 0});
    expect(result.includesUnallocated).toBe(false);
  });

  it('período que corta o mês: não rateado do mês parcial fica de fora (sem antecipar)', () => {
    const s = scenario();
    // 01/03 a 15/03: V1 não roda em março; o custo de março não entra (mês parcial).
    const result = buildProfitabilityFinancing({
      filters: {dateFrom: '2026-03-01', dateTo: '2026-03-15'},
      trips: s.trips,
      financial: s.financial,
      cash: s.cash,
      figures: s.figures,
      vehicleBranches: s.branches,
    });
    expect(result.partialMonths).toBe(true);
    expect(result.byVehicle.get(V1)).toBeUndefined();
  });

  it('filtro de filial e de veículo restringem também o não rateado', () => {
    const s = scenario();
    const q1 = {dateFrom: '2026-03-01', dateTo: '2026-03-31'};
    const all = buildProfitabilityFinancing({filters: q1, trips: s.trips, financial: s.financial, cash: s.cash, figures: s.figures, vehicleBranches: s.branches});
    expect([...all.byVehicle.keys()].sort()).toEqual([V1, V2]);
    const b2 = buildProfitabilityFinancing({filters: {...q1, branchId: 'b2'}, trips: s.trips, financial: s.financial, cash: s.cash, figures: s.figures, vehicleBranches: s.branches});
    expect([...b2.byVehicle.keys()]).toEqual([V2]);
    const only1 = buildProfitabilityFinancing({filters: {...q1, vehicleId: V1}, trips: s.trips, financial: s.financial, cash: s.cash, figures: s.figures, vehicleBranches: s.branches});
    expect([...only1.byVehicle.keys()]).toEqual([V1]);
  });

  it('as linhas atuais não mudam: só colunas ao lado; veículo sem viagem com custo aparece com receita zero', () => {
    const s = scenario();
    const financing = buildProfitabilityFinancing({filters: jan(), trips: s.trips, financial: s.financial, cash: s.cash, figures: s.figures, vehicleBranches: s.branches});
    const base = [{vehicleId: V1, label: 'ABC1D23', revenue: 10_000, totalCost: 6_000, operationalProfit: 4_000, totalKm: 400}];
    const rows = mergeVehicleProfitability(base, financing, new Map([[V2, 'XYZ9K87']]));
    const v1 = rows.find((r) => r.vehicleId === V1)!;
    const cost = financing.byVehicle.get(V1)!.financialCostCents;
    expect(v1).toMatchObject({revenueCents: 1_000_000, operationalProfitCents: 400_000, financialCostCents: cost});
    expect(v1.resultAfterFinancingCents).toBe(400_000 - cost);
    expect(v1.marginAfterFinancingPercent).toBeCloseTo(((400_000 - cost) / 1_000_000) * 100, 10);
    expect(v1.totalCostPerKmCents).toBeCloseTo((600_000 + cost) / 400, 10);
    expect(base[0]).toEqual({vehicleId: V1, label: 'ABC1D23', revenue: 10_000, totalCost: 6_000, operationalProfit: 4_000, totalKm: 400});
    expect(rows.find((r) => r.vehicleId === V2)).toMatchObject({label: 'XYZ9K87', revenueCents: 0});
  });

  it('modo só custos (lucro nulo): resultado e margem ficam nulos', () => {
    const s = scenario();
    const financing = buildProfitabilityFinancing({filters: jan(), trips: s.trips, financial: s.financial, cash: s.cash, figures: s.figures, vehicleBranches: s.branches});
    const rows = mergeVehicleProfitability([{vehicleId: V1, label: 'A', revenue: 0, totalCost: 100, operationalProfit: null, totalKm: 400}], financing, new Map());
    expect(rows[0]).toMatchObject({resultAfterFinancingCents: null, marginAfterFinancingPercent: null});
  });

  it('sem contratos: nenhuma linha (a tela atual fica igual)', () => {
    const empty = buildProfitabilityFinancing({
      filters: jan(),
      trips: [],
      financial: {allocations: [], unallocated: []},
      cash: {allocations: [], unallocated: []},
      figures: [],
      vehicleBranches: new Map(),
    });
    expect(mergeVehicleProfitability([{vehicleId: V1, label: 'A', revenue: 1, totalCost: 1, operationalProfit: 0, totalKm: 1}], empty, new Map())).toEqual([]);
  });
});

describe('rentabilidade por viagem: colunas novas', () => {
  it('custo financeiro da viagem e resultado após ele; o resultado atual não muda', () => {
    const rows = [
      {id: 't1', allocatedResult: 1_000.5},
      {id: 't9', allocatedResult: 200},
      {id: 'tx', allocatedResult: null},
    ];
    const before = JSON.stringify(rows);
    const [cost, result] = buildTripFinancingColumns(rows, new Map([['t1', 12_345], ['tx', 100]]));
    expect(cost!.values).toEqual({t1: 123.45, t9: 0, tx: 1});
    expect(result!.values).toEqual({t1: 877.05, t9: 200, tx: null});
    expect(JSON.stringify(rows)).toBe(before);
  });
});

describe('preservação das telas existentes', () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

  it('loaders e serviços do DRE e das rentabilidades não foram tocados para o financiamento', () => {
    for (const path of [
      'features/dre/loaders/vehicle-profitability-dashboard-loader.ts',
      'features/dre/services/operational-dre-trip-profitability.ts',
      'features/dre/services/operational-dre-calculator.ts',
    ]) {
      expect(read(path)).not.toMatch(/financ(ing|iamento)/i);
    }
  });

  it('os encaixes nas telas atuais são opcionais e genéricos', () => {
    const vehicleView = read('features/dre/components/vehicle-profitability-page-view.tsx');
    expect(vehicleView).toMatch(/extraContent\?: React\.ReactNode/);
    const tripView = read('features/dre/components/trip-profitability-page-view.tsx');
    expect(tripView).toMatch(/supplementaryColumns = \[\]/);
    const vehicleDetail = read('features/vehicles/components/vehicle-detail-view.tsx');
    expect(vehicleDetail).toMatch(/extraTabs = NO_EXTRA_TABS/);
    for (const code of [vehicleView, tripView, vehicleDetail]) expect(code).not.toMatch(/vehicle-financing|financiamentos/);
  });

  it('as páginas só montam as integrações com o módulo habilitado e financiamentos:read', () => {
    for (const path of [
      'app/(dashboard)/dashboard/rentabilidade/veiculos/page.tsx',
      'app/(dashboard)/dashboard/rentabilidade/viagens/page.tsx',
      'app/(dashboard)/veiculos/[id]/page.tsx',
    ]) {
      expect(read(path), path).toMatch(/getFinancingReadContext\(supabase, companyId\)/);
      expect(read(path), path).toMatch(/financing(\?)?\.canRead/);
    }
  });
});
