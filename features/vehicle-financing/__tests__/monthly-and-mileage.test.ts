import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';

import {describe, expect, it} from 'vitest';

import {
  allocateFinancingCostByMonthlyMileage,
  type AllocationTrip,
  costPerKmCents,
  costsFromVehicleFigures,
  totalsByTrip,
} from '../services/mileage-allocation';
import {computeMonthlyFigures, splitFiguresByVehicle} from '../services/monthly-figures';
import type {FinancingSummary, InstallmentState, PaymentRecord} from '../types';

const fin = (id: string, over: Partial<FinancingSummary> = {}): FinancingSummary => ({
  id,
  status: 'active',
  deletedAt: null,
  financedAmountCents: 0,
  ...over,
});

const inst = (over: Partial<InstallmentState>): InstallmentState => ({
  id: 'i1',
  financingId: 'F',
  number: 1,
  dueDate: '2026-01-10',
  principalCents: 172_500,
  interestCents: 180_000,
  chargesCents: 0,
  totalCents: 352_500,
  compositionSource: 'computed_price',
  status: 'pending',
  paidTotalCents: 0,
  appliedInterestCents: 0,
  appliedPrincipalCents: 0,
  appliedChargesCents: 0,
  ...over,
});

const payment = (over: Partial<PaymentRecord>): PaymentRecord => ({
  id: 'p1',
  installmentId: 'i1',
  kind: 'payment',
  reversesPaymentId: null,
  paymentDate: '2026-01-10',
  amountCents: 352_500,
  lateChargesCents: 0,
  appliedInterestCents: 180_000,
  appliedPrincipalCents: 172_500,
  appliedChargesCents: 0,
  unappliedCents: 0,
  ...over,
});

const trip = (tripId: string, vehicleId: string, completedAt: string, km: number, over: Partial<AllocationTrip> = {}): AllocationTrip => ({
  tripId,
  vehicleId,
  tripStatus: 'completed',
  completedAt,
  deletedAt: null,
  initialOdometerKm: 10_000,
  finalOdometerKm: 10_000 + km,
  plannedDistanceKm: null,
  ...over,
});

describe('os três números do mês', () => {
  it('caixa, custo financeiro e amortização ficam separados (exemplo do planejamento)', () => {
    const [jan] = computeMonthlyFigures({
      financings: [fin('F')],
      installments: [inst({})],
      payments: [payment({})],
    });
    expect(jan).toMatchObject({
      month: '2026-01-01',
      cashOutCents: 352_500,
      financialCostCents: 180_000,
      amortizationCents: 172_500,
      installmentTotalCents: 352_500,
      unknownCompositionCents: 0,
    });
  });

  it('atraso é custo no mês do pagamento; estorno anula no mesmo mês, mas sai do caixa na data do estorno', () => {
    const figures = computeMonthlyFigures({
      financings: [fin('F')],
      installments: [inst({})],
      payments: [
        payment({amountCents: 353_500, lateChargesCents: 1_000, paymentDate: '2026-01-12'}),
        payment({id: 'r1', kind: 'reversal', reversesPaymentId: 'p1', amountCents: 353_500, lateChargesCents: 1_000, paymentDate: '2026-03-05'}),
      ],
    });
    const jan = figures.find((f) => f.month === '2026-01-01')!;
    const mar = figures.find((f) => f.month === '2026-03-01')!;
    expect(jan.lateChargesCents).toBe(0);
    expect(jan.cashOutCents).toBe(353_500);
    expect(mar.cashOutCents).toBe(-353_500);
    expect(mar.lateChargesCents).toBe(0);
  });

  it('composição desconhecida não vira custo; canceladas e contratos excluídos ficam fora', () => {
    const figures = computeMonthlyFigures({
      financings: [fin('F'), fin('X', {status: 'cancelled'}), fin('D', {deletedAt: '2026-05-01T00:00:00Z'})],
      installments: [
        inst({id: 'u1', compositionSource: 'unknown', principalCents: null, interestCents: null, totalCents: 300_000}),
        inst({id: 'c1', number: 2, dueDate: '2026-02-10', status: 'cancelled'}),
        inst({id: 'x1', financingId: 'X'}),
        inst({id: 'd1', financingId: 'D'}),
      ],
      payments: [],
    });
    expect(figures).toHaveLength(1);
    expect(figures[0]).toMatchObject({financingId: 'F', financialCostCents: 0, amortizationCents: 0, unknownCompositionCents: 300_000});
  });
});

describe('divisão entre veículos no fim do mês', () => {
  const figures = computeMonthlyFigures({
    financings: [fin('M')],
    installments: [
      inst({id: 'm1', financingId: 'M', principalCents: 85_000, interestCents: 10_000, chargesCents: 5_000, totalCents: 100_000, compositionSource: 'informed'}),
    ],
    payments: [],
  });

  it('60/40: custo 90,00 e 60,00; amortização 510,00 e 340,00 (casos 6.1/6.2 do SQL)', () => {
    const split = splitFiguresByVehicle(figures, [
      {financingId: 'M', vehicleId: 'v1', sharePercent: 60, startDate: '2026-01-01', endDate: null},
      {financingId: 'M', vehicleId: 'v2', sharePercent: 40, startDate: '2026-01-01', endDate: null},
    ]);
    expect(split.map((s) => [s.vehicleId, s.financialCostCents, s.amortizationCents])).toEqual([
      ['v1', 9_000, 51_000],
      ['v2', 6_000, 34_000],
    ]);
  });

  it('vale o vínculo vigente no último dia do mês; sem vínculo, vehicleId nulo', () => {
    const links = [
      {financingId: 'M', vehicleId: 'v1', sharePercent: 100, startDate: '2025-12-01', endDate: '2026-01-15'},
      {financingId: 'M', vehicleId: 'v2', sharePercent: 100, startDate: '2026-01-16', endDate: null},
    ];
    expect(splitFiguresByVehicle(figures, links).map((s) => s.vehicleId)).toEqual(['v2']);
    expect(splitFiguresByVehicle(figures, []).map((s) => [s.vehicleId, s.financialCostCents])).toEqual([[null, 15_000]]);
  });

  it('percentuais quebrados somam exatamente o total', () => {
    const odd = computeMonthlyFigures({
      financings: [fin('O')],
      installments: [inst({id: 'o1', financingId: 'O', principalCents: 0, interestCents: 10_001, totalCents: 10_001, compositionSource: 'informed'})],
      payments: [],
    });
    const split = splitFiguresByVehicle(odd, [
      {financingId: 'O', vehicleId: 'a', sharePercent: 33.3333, startDate: '2026-01-01', endDate: null},
      {financingId: 'O', vehicleId: 'b', sharePercent: 33.3333, startDate: '2026-01-01', endDate: null},
      {financingId: 'O', vehicleId: 'c', sharePercent: 33.3334, startDate: '2026-01-01', endDate: null},
    ]);
    expect(split.reduce((s, v) => s + v.financialCostCents, 0)).toBe(10_001);
  });
});

describe('rateio mensal por km', () => {
  const base = [{financingId: 'F', vehicleId: 'v1', month: '2026-01-01', amountCents: 180_000, installments: [{installmentId: 'i1', number: 1}]}];
  const janTrips = [
    trip('A', 'v1', '2026-01-08T15:00:00Z', 800),
    trip('B', 'v1', '2026-01-18T15:00:00Z', 2_200),
    trip('C', 'v1', '2026-01-28T15:00:00Z', 3_000),
  ];

  it('exemplo do planejamento: R$ 1.800 em 6.000 km = R$ 240 / 660 / 900, R$ 0,30 por km', () => {
    const result = allocateFinancingCostByMonthlyMileage({basis: 'financial_cost', costs: base, trips: janTrips});
    expect(result.allocations.map((a) => [a.tripId, a.amountCents, a.tripKm, a.monthKm])).toEqual([
      ['A', 24_000, 800, 6_000],
      ['B', 66_000, 2_200, 6_000],
      ['C', 90_000, 3_000, 6_000],
    ]);
    expect(costPerKmCents(180_000, 6_000)).toBe(30);
    expect(result.allocatedCents).toBe(180_000);
    expect(result.allocations[0]!.installments).toEqual([{installmentId: 'i1', number: 1}]);
  });

  it('custo de caixa de referência (parcela inteira) segue o mesmo caminho: 470 / 1.292,50 / 1.762,50', () => {
    const result = allocateFinancingCostByMonthlyMileage({
      basis: 'cash_reference',
      costs: [{...base[0]!, amountCents: 352_500}],
      trips: janTrips,
    });
    expect(result.allocations.map((a) => a.amountCents)).toEqual([47_000, 129_250, 176_250]);
    expect(result.basis).toBe('cash_reference');
  });

  it('cada mês usa só o próprio km; viagem conta no mês de conclusão (fuso de negócio)', () => {
    const result = allocateFinancingCostByMonthlyMileage({
      basis: 'financial_cost',
      costs: [
        {financingId: 'F', vehicleId: 'v1', month: '2026-01-01', amountCents: 10_000, installments: []},
        {financingId: 'F', vehicleId: 'v1', month: '2026-02-01', amountCents: 20_000, installments: []},
      ],
      trips: [
        trip('J', 'v1', '2026-01-20T12:00:00Z', 100),
        // 01/02 01:00 UTC = 31/01 22:00 em São Paulo: conta em janeiro.
        trip('K', 'v1', '2026-02-01T01:00:00Z', 300),
        trip('L', 'v1', '2026-02-10T12:00:00Z', 1_000),
      ],
    });
    const byTrip = totalsByTrip(result.allocations);
    expect(byTrip.get('J')).toBe(2_500);
    expect(byTrip.get('K')).toBe(7_500);
    expect(byTrip.get('L')).toBe(20_000);
  });

  it('sem km no mês ou sem veículo: não rateado, e a soma se conserva', () => {
    const result = allocateFinancingCostByMonthlyMileage({
      basis: 'financial_cost',
      costs: [
        {financingId: 'F', vehicleId: 'v9', month: '2026-01-01', amountCents: 5_000, installments: []},
        {financingId: 'F', vehicleId: null, month: '2026-01-01', amountCents: 1_000, installments: []},
        ...base,
      ],
      trips: janTrips,
    });
    expect(result.unallocated.map((u) => [u.vehicleId, u.reason, u.amountCents])).toEqual([
      ['v9', 'NO_MILEAGE', 5_000],
      [null, 'NO_VEHICLE', 1_000],
    ]);
    expect(result.allocatedCents + result.unallocatedCents).toBe(186_000);
  });

  it('ignora viagens não concluídas, excluídas ou sem km real; km planejado fica fora do rateio (só informado)', () => {
    const result = allocateFinancingCostByMonthlyMileage({
      basis: 'financial_cost',
      costs: [{financingId: 'F', vehicleId: 'v1', month: '2026-03-01', amountCents: 100, installments: []}],
      trips: [
        trip('P1', 'v1', '2026-03-05T12:00:00Z', 100),
        trip('P2', 'v1', '2026-03-06T12:00:00Z', 0, {initialOdometerKm: null, finalOdometerKm: null, plannedDistanceKm: 100}),
        trip('P3', 'v1', '2026-03-07T12:00:00Z', 100, {tripStatus: 'in_progress'}),
        trip('P4', 'v1', '2026-03-08T12:00:00Z', 100, {deletedAt: '2026-03-09T00:00:00Z'}),
        trip('P5', 'v1', '2026-03-09T12:00:00Z', 0, {plannedDistanceKm: null}),
      ],
    });
    expect(result.allocations.map((a) => [a.tripId, a.amountCents, a.distanceSource])).toEqual([
      ['P1', 100, 'odometer'],
    ]);
    expect(result.mileage).toEqual([{vehicleId: 'v1', month: '2026-03-01', totalKm: 100, odometerKm: 100, plannedKm: 100, tripCount: 1}]);
  });

  it('mês só com viagem sem odômetro: custo não rateado, km planejado só informado', () => {
    const result = allocateFinancingCostByMonthlyMileage({
      basis: 'financial_cost',
      costs: [{financingId: 'F', vehicleId: 'v1', month: '2026-03-01', amountCents: 100, installments: []}],
      trips: [trip('P2', 'v1', '2026-03-06T12:00:00Z', 0, {initialOdometerKm: null, finalOdometerKm: null, plannedDistanceKm: 980})],
    });
    expect(result.allocations).toEqual([]);
    expect(result.unallocated.map((u) => [u.vehicleId, u.reason, u.amountCents])).toEqual([['v1', 'NO_MILEAGE', 100]]);
    expect(result.mileage).toEqual([{vehicleId: 'v1', month: '2026-03-01', totalKm: 0, odometerKm: 0, plannedKm: 980, tripCount: 0}]);
  });

  it('centavos pelo maior resto: 3 viagens iguais dividem R$ 1,00 em 34 + 33 + 33', () => {
    const result = allocateFinancingCostByMonthlyMileage({
      basis: 'financial_cost',
      costs: [{financingId: 'F', vehicleId: 'v1', month: '2026-04-01', amountCents: 100, installments: []}],
      trips: ['X', 'Y', 'Z'].map((id, k) => trip(id, 'v1', `2026-04-1${k}T12:00:00Z`, 10)),
    });
    expect(result.allocations.map((a) => a.amountCents)).toEqual([34, 33, 33]);
  });

  it('viagem corrigida muda o rateio no próximo cálculo (nada gravado para duplicar)', () => {
    const before = allocateFinancingCostByMonthlyMileage({basis: 'financial_cost', costs: base, trips: janTrips});
    const fixed = [janTrips[0]!, janTrips[1]!, {...janTrips[2]!, finalOdometerKm: 10_000 + 1_000}];
    const after = allocateFinancingCostByMonthlyMileage({basis: 'financial_cost', costs: base, trips: fixed});
    expect(totalsByTrip(before.allocations).get('C')).toBe(90_000);
    expect(totalsByTrip(after.allocations).get('C')).toBe(45_000);
    expect(after.allocatedCents).toBe(180_000);
  });

  it('do contrato à viagem: números por veículo alimentam o rateio de custo e o de caixa', () => {
    const vehicleFigures = splitFiguresByVehicle(
      computeMonthlyFigures({financings: [fin('F')], installments: [inst({})], payments: []}),
      [{financingId: 'F', vehicleId: 'v1', sharePercent: 100, startDate: '2026-01-01', endDate: null}],
    );
    const cost = allocateFinancingCostByMonthlyMileage({basis: 'financial_cost', costs: costsFromVehicleFigures(vehicleFigures, 'financial_cost'), trips: janTrips});
    const cash = allocateFinancingCostByMonthlyMileage({basis: 'cash_reference', costs: costsFromVehicleFigures(vehicleFigures, 'cash_reference'), trips: janTrips});
    expect(cost.allocatedCents).toBe(180_000);
    expect(cash.allocatedCents).toBe(352_500);
  });
});

describe('escopo da etapa 3', () => {
  it('o motor não faz I/O nem toca banco, lançamentos ou o rateio operacional atual', () => {
    // O motor é services/, utils/, types.ts e index.ts. Desde a etapa 4 a
    // interface (actions, queries, server, components, model) mora na mesma
    // feature, em pastas próprias, e não é exportada pelo index do motor.
    const root = join(process.cwd(), 'features/vehicle-financing');
    const files: string[] = [join(root, 'types.ts'), join(root, 'index.ts')];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
          if (name !== '__tests__') walk(full);
        } else if (name.endsWith('.ts')) {
          files.push(full);
        }
      }
    };
    walk(join(root, 'services'));
    walk(join(root, 'utils'));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      // Só o código conta: os comentários citam de propósito o que NÃO é tocado.
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(code, file).not.toMatch(/supabase|createClient|financial_entries|\bfetch\(|allocate-operational-costs-by-mileage|from 'react'/);
    }
  });
});
