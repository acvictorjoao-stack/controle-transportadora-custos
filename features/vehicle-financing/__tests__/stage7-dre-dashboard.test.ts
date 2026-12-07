// Etapa 7: linhas do financiamento no DRE, card e alerta do Dashboard.
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';

import {describe, expect, it} from 'vitest';

import {
  buildDashboardFinancingPeriod,
  buildDashboardFinancingPosition,
  buildDreFinancing,
  buildOverdueFinancingAlert,
  type FinancingLedgerInput,
  resultAfterFinancingCents,
} from '../model/dre-financing';
import type {FinancingInstallmentView, FinancingPaymentView} from '../model/view-types';
import {buildProfitabilityFinancing, type CostTrip, type ProfitabilityFilters} from '../model/vehicle-cost';
import {getDashboardFinancing, getDreFinancing} from '../queries/financing-dre-queries';
import {computeContractBalance} from '../services/balance';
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
const LATE = 5_000; // R$ 50,00 de multa e mora pagos em janeiro

function installmentView(state: InstallmentState): FinancingInstallmentView {
  return {...state, notes: null, cancelledAt: null, openCents: state.totalCents - state.paidTotalCents, isOverdue: false, daysOverdue: 0, hasValidPayment: state.paidTotalCents > 0};
}

function trip(tripId: string, vehicleId: string, completedDate: string, km: number, meta: Partial<CostTrip> = {}) {
  const raw: AllocationTrip = {
    tripId,
    vehicleId,
    tripStatus: 'completed',
    completedAt: `${completedDate}T15:00:00Z`,
    deletedAt: null,
    initialOdometerKm: 1000,
    finalOdometerKm: 1000 + km,
    plannedDistanceKm: null,
  };
  const cost: CostTrip = {tripId, tripNumber: tripId, vehicleId, branchId: null, customerId: null, routeId: null, driverId: null, completedDate, ...meta};
  return {raw, cost};
}

/**
 * Contrato Price R$ 60 mil, 1,49% a.m., 12x a partir de 10/01/2026, 60/40
 * entre V1 (filial b1) e V2 (filial b2). A parcela 1 foi paga em 12/01 com
 * R$ 50,00 de encargos de atraso. V2 não roda em fevereiro.
 */
function scenario() {
  const schedule = buildPriceSchedule({financedCents: 6_000_000, rate: 0.0149, ratePeriod: 'monthly', installmentCount: 12, firstDueDate: '2026-01-10'});
  const states: InstallmentState[] = schedule.map((r) => ({
    id: `i${r.number}`,
    financingId: 'F',
    number: r.number,
    dueDate: r.dueDate,
    principalCents: r.principalCents,
    interestCents: r.interestCents,
    chargesCents: 0,
    totalCents: r.totalCents,
    compositionSource: r.compositionSource,
    status: r.number === 1 ? 'paid' : 'pending',
    paidTotalCents: r.number === 1 ? r.totalCents : 0,
    appliedInterestCents: r.number === 1 ? r.interestCents! : 0,
    appliedPrincipalCents: r.number === 1 ? r.principalCents! : 0,
    appliedChargesCents: 0,
  }));
  const payment = {
    id: 'p1',
    installmentId: 'i1',
    kind: 'payment',
    reversesPaymentId: null,
    paymentDate: '2026-01-12',
    amountCents: schedule[0]!.totalCents + LATE,
    lateChargesCents: LATE,
    appliedInterestCents: schedule[0]!.interestCents!,
    appliedPrincipalCents: schedule[0]!.principalCents!,
    appliedChargesCents: 0,
    unappliedCents: 0,
    installmentNumber: 1,
    allocationSource: 'legal_default',
    paymentMethod: null,
    receiptPath: null,
    reason: null,
    notes: null,
    createdAt: '2026-01-12T12:00:00Z',
    reversed: false,
  } as unknown as FinancingPaymentView;
  const links = [
    {financingId: 'F', vehicleId: V1, sharePercent: 60, startDate: '2025-12-01', endDate: null},
    {financingId: 'F', vehicleId: V2, sharePercent: 40, startDate: '2025-12-01', endDate: null},
  ];
  const ledger: FinancingLedgerInput = {
    contracts: [{id: 'F', status: 'active', financedCents: 6_000_000, installmentCents: schedule[0]!.totalCents}],
    installments: states.map(installmentView),
    payments: [payment],
    links,
  };
  const monthly = computeMonthlyFigures({
    financings: [{id: 'F', status: 'active', deletedAt: null, financedAmountCents: 6_000_000}],
    installments: states,
    payments: [payment],
  });
  const figures = splitFiguresByVehicle(monthly, links);
  const trips = [
    trip('t1', V1, '2026-01-15', 300, {customerId: 'c1', branchId: 'b1'}),
    trip('t2', V1, '2026-01-28', 100, {customerId: 'c2', branchId: 'b1'}),
    trip('t3', V1, '2026-02-10', 250, {customerId: 'c1', branchId: 'b1'}),
    trip('t4', V2, '2026-01-20', 500, {customerId: 'c1', branchId: 'b2'}),
  ];
  const raw = trips.map((t) => t.raw);
  const financial = allocateFinancingCostByMonthlyMileage({basis: 'financial_cost', costs: costsFromVehicleFigures(figures, 'financial_cost'), trips: raw});
  const cash = allocateFinancingCostByMonthlyMileage({basis: 'cash_reference', costs: costsFromVehicleFigures(figures, 'cash_reference'), trips: raw});
  const late = allocateFinancingCostByMonthlyMileage({
    basis: 'financial_cost',
    costs: costsFromVehicleFigures(figures, 'financial_cost').map((e, k) => ({...e, amountCents: figures[k]!.lateChargesCents})),
    trips: raw,
  });
  const branches = new Map<string, string | null>([[V1, 'b1'], [V2, 'b2']]);
  return {schedule, states, ledger, figures, trips: trips.map((t) => t.cost), financial, cash, late, branches};
}

const dre = (s: ReturnType<typeof scenario>, filters: ProfitabilityFilters) =>
  buildDreFinancing({filters, trips: s.trips, financial: s.financial, late: s.late, figures: s.figures, ledger: s.ledger, vehicleBranches: s.branches});

/** Total da etapa 6 (rentabilidade por veículo) nos mesmos filtros: o DRE tem de bater com ele. */
function stage6Total(s: ReturnType<typeof scenario>, filters: ProfitabilityFilters) {
  const r = buildProfitabilityFinancing({filters, trips: s.trips, financial: s.financial, cash: s.cash, figures: s.figures, vehicleBranches: s.branches});
  return [...r.byVehicle.values()].reduce((sum, v) => sum + v.financialCostCents, 0) + r.noVehicleCents;
}

const jan: ProfitabilityFilters = {dateFrom: '2026-01-01', dateTo: '2026-01-31'};

describe('DRE: linhas abaixo do Lucro Operacional', () => {
  it('mês inteiro sem filtros: juros e encargos, encargos de atraso separados e resultado após custos financeiros', () => {
    const s = scenario();
    const d = dre(s, jan);
    expect(d.interestAndChargesCents).toBe(s.schedule[0]!.interestCents);
    expect(d.lateChargesCents).toBe(LATE);
    expect(d.financialCostCents).toBe(d.interestAndChargesCents + d.lateChargesCents);
    // O Lucro Operacional não muda: o resultado é ele menos o custo financeiro.
    expect(resultAfterFinancingCents(10_000, d.financialCostCents)).toBe(1_000_000 - d.financialCostCents);
  });

  it('amortização e pagamentos ficam fora do resultado e nunca se misturam com a despesa financeira', () => {
    const s = scenario();
    const d = dre(s, jan);
    expect(d.amortizationCents).toBe(s.schedule[0]!.principalCents);
    expect(d.paymentsCents).toBe(s.schedule[0]!.totalCents + LATE);
    // A parcela inteira (juros + principal) nunca vira custo: só os juros e o atraso.
    expect(d.financialCostCents).toBeLessThan(d.paymentsCents!);
    expect(d.financialCostCents + d.amortizationCents).toBe(d.paymentsCents);
  });

  it('o total bate com a rentabilidade por veículo da etapa 6 em todos os filtros', () => {
    const s = scenario();
    for (const filters of [
      jan,
      {...jan, customerId: 'c1'},
      {...jan, vehicleId: V2},
      {...jan, branchId: 'b1'},
      {dateFrom: '2026-01-15', dateTo: '2026-02-20'},
      {dateFrom: '2026-01-01', dateTo: '2026-03-31'},
    ]) {
      expect(dre(s, filters).financialCostCents, JSON.stringify(filters)).toBe(stage6Total(s, filters));
    }
  });

  it('filtro de cliente: só a parte rateada às viagens filtradas; sem amortização e sem caixa', () => {
    const s = scenario();
    const d = dre(s, {...jan, customerId: 'c1'});
    const expected = s.financial.allocations.filter((a) => a.tripId === 't1' || a.tripId === 't4').reduce((sum, a) => sum + a.amountCents, 0);
    expect(d.financialCostCents).toBe(expected);
    expect(d.includesUnallocated).toBe(false);
    expect(d.amortizationCents).toBe(0);
    expect(d.paymentsCents).toBeNull();
  });

  it('período que corta o mês: o não rateado e a amortização do mês parcial ficam de fora', () => {
    const s = scenario();
    // Fevereiro: V2 não roda, a parte dele fica não rateada — e fevereiro está cortado.
    const d = dre(s, {dateFrom: '2026-01-15', dateTo: '2026-02-20'});
    const allocated = s.financial.allocations.reduce((sum, a) => sum + a.amountCents, 0);
    expect(s.financial.unallocated.some((u) => u.month === '2026-02-01' && u.vehicleId === V2)).toBe(true);
    expect(d.financialCostCents).toBe(allocated);
    expect(d.amortizationCents).toBe(0);
    expect(d.partialMonths).toBe(true);
  });

  it('filtro de veículo: custo e amortização do veículo; o caixa (do contrato) não aparece', () => {
    const s = scenario();
    const d = dre(s, {...jan, vehicleId: V1});
    const v1Jan = s.figures.find((f) => f.vehicleId === V1 && f.month === '2026-01-01')!;
    expect(d.financialCostCents).toBe(v1Jan.financialCostCents);
    expect(d.amortizationCents).toBe(v1Jan.amortizationCents);
    expect(d.paymentsCents).toBeNull();
  });

  it('modo só custos: sem Lucro Operacional, o resultado após custos financeiros fica vazio', () => {
    expect(resultAfterFinancingCents(null, 12_345)).toBeNull();
    expect(resultAfterFinancingCents(-100.5, 50)).toBe(-10_100);
  });
});

describe('DRE: aviso de composição desconhecida (nenhum juro estimado)', () => {
  const unknownLedger = (status: 'pending' | 'cancelled' = 'pending'): FinancingLedgerInput => ({
    contracts: [{id: 'U', status: 'active', financedCents: 100_000, installmentCents: 100_000}],
    installments: [
      installmentView({
        id: 'u1',
        financingId: 'U',
        number: 1,
        dueDate: '2026-01-20',
        principalCents: null,
        interestCents: null,
        chargesCents: 0,
        totalCents: 100_001,
        compositionSource: 'unknown',
        status,
        paidTotalCents: 0,
        appliedInterestCents: 0,
        appliedPrincipalCents: 0,
        appliedChargesCents: 0,
      }),
    ],
    payments: [],
    links: [
      {financingId: 'U', vehicleId: V1, sharePercent: 60, startDate: '2025-12-01', endDate: null},
      {financingId: 'U', vehicleId: V2, sharePercent: 40, startDate: '2025-12-01', endDate: null},
    ],
  });
  const run = (ledger: FinancingLedgerInput, filters: ProfitabilityFilters) =>
    buildDreFinancing({
      filters,
      trips: [],
      financial: {allocations: [], unallocated: []},
      late: {allocations: [], unallocated: []},
      figures: [],
      ledger,
      vehicleBranches: new Map([[V1, 'b1'], [V2, 'b2']]),
    });

  it('conta e soma as parcelas sem composição do período, sem gerar custo', () => {
    const d = run(unknownLedger(), jan);
    expect(d.unknownComposition).toEqual({count: 1, cents: 100_001});
    expect(d.financialCostCents).toBe(0);
  });

  it('com filtro de veículo ou filial, entra a participação do veículo (centavos pelo maior resto)', () => {
    expect(run(unknownLedger(), {...jan, vehicleId: V2}).unknownComposition).toEqual({count: 1, cents: 40_000});
    expect(run(unknownLedger(), {...jan, branchId: 'b1'}).unknownComposition).toEqual({count: 1, cents: 60_001});
  });

  it('parcela cancelada ou fora do período não gera aviso', () => {
    expect(run(unknownLedger('cancelled'), jan).unknownComposition.count).toBe(0);
    expect(run(unknownLedger(), {dateFrom: '2026-02-01', dateTo: '2026-02-28'}).unknownComposition.count).toBe(0);
  });
});

describe('Dashboard: card Financiamentos', () => {
  const TODAY = '2026-03-15';
  const position = (s: ReturnType<typeof scenario>, filters: Pick<ProfitabilityFilters, 'vehicleId' | 'branchId'> = {}) =>
    buildDashboardFinancingPosition({
      ledger: s.ledger,
      balances: new Map([['F', computeContractBalance(6_000_000, s.states, TODAY)]]),
      filters,
      vehicleBranches: s.branches,
      today: TODAY,
    });

  it('posição atual: contratos, veículos, parcelas vigentes, saldo, vencidas e próximos 30 dias', () => {
    const s = scenario();
    const p = position(s);
    const i = (n: number) => s.schedule[n - 1]!.totalCents;
    expect(p.activeContracts).toBe(1);
    expect(p.financedVehicles).toBe(2);
    expect(p.monthlyInstallmentsCents).toBe(i(1));
    expect(p.outstandingPrincipalCents).toBe(6_000_000 - s.schedule[0]!.principalCents!);
    expect(p.remainingNominalUnknownCents).toBe(0);
    expect(p.overdue).toEqual({count: 2, cents: i(2) + i(3), oldestDueDate: s.schedule[1]!.dueDate});
    expect(p.upcoming30).toEqual({count: 1, cents: i(4)});
  });

  it('parcela vigente é a do mês corrente (SAC muda todo mês); sem ela, a próxima a vencer', () => {
    const s = scenario();
    const states = s.ledger.installments.map((i) => (i.number === 3 ? {...i, totalCents: 777_777} : i));
    const ledger = {...s.ledger, contracts: [{...s.ledger.contracts[0]!, installmentCents: 1}], installments: states};
    const at = (today: string) =>
      buildDashboardFinancingPosition({ledger, balances: new Map(), filters: {}, vehicleBranches: s.branches, today}).monthlyInstallmentsCents;
    expect(at('2026-03-15')).toBe(777_777);
    // Depois da última parcela não há parcela vigente.
    expect(at('2027-06-15')).toBe(0);
    // Mês sem parcela (antes da primeira): a próxima a vencer.
    expect(at('2025-12-20')).toBe(s.schedule[0]!.totalCents);
  });

  it('filtro de veículo: valores pela participação do veículo; filial sem veículo não mostra nada', () => {
    const s = scenario();
    const v1 = position(s, {vehicleId: V1});
    const v2 = position(s, {vehicleId: V2});
    const all = position(s);
    expect(v1.financedVehicles).toBe(1);
    expect(v1.monthlyInstallmentsCents + v2.monthlyInstallmentsCents).toBe(all.monthlyInstallmentsCents);
    expect(v1.overdue.cents + v2.overdue.cents).toBe(all.overdue.cents);
    expect(v1.overdue.count).toBe(2);
    expect(position(s, {branchId: 'b-sem-veiculo'})).toMatchObject({activeContracts: 0, financedVehicles: 0, overdue: {count: 0, cents: 0}});
  });

  it('no período: custo financeiro por km e participação no custo da frota', () => {
    const s = scenario();
    const d = dre(s, jan);
    const period = buildDashboardFinancingPeriod(d, {totalCosts: 9_000, totalKm: 900});
    expect(period.financialCostPerKmCents).toBeCloseTo(d.financialCostCents / 900, 10);
    expect(period.fleetCostSharePercent).toBeCloseTo((d.financialCostCents / (900_000 + d.financialCostCents)) * 100, 10);
    expect(period.amortizationCents).toBe(d.amortizationCents);
    expect(buildDashboardFinancingPeriod(d, {totalCosts: 0, totalKm: 0}).financialCostPerKmCents).toBeNull();
  });

  it('alerta "parcela de financiamento vencida" sem data de referência é Crítico e só aparece com parcela vencida', () => {
    const money = (c: number) => `R$ ${(c / 100).toFixed(2)}`;
    expect(buildOverdueFinancingAlert({count: 0, cents: 0}, money, '/x')).toBeNull();
    const alert = buildOverdueFinancingAlert({count: 2, cents: 12_345}, money, '/financeiro/financiamentos/parcelas?aba=vencidas');
    expect(alert).toMatchObject({
      id: 'financiamento-parcelas-vencidas',
      variant: 'destructive',
      title: '2 parcelas de financiamento vencidas',
      target: {kind: 'path', href: '/financeiro/financiamentos/parcelas?aba=vencidas'},
    });
    expect(alert!.description).toContain('R$ 123.45');
  });
});

/** Supabase falso: devolve as linhas da tabela e registra os filtros de empresa. */
function fakeSupabase(tables: Record<string, unknown[]>) {
  const reads: {table: string; company: unknown}[] = [];
  const from = (table: string) => {
    const entry = {table, company: undefined as unknown};
    reads.push(entry);
    const builder: Record<string, unknown> = {};
    for (const op of ['select', 'is', 'in', 'order', 'range', 'limit', 'gte', 'lt']) builder[op] = () => builder;
    builder.eq = (column: string, value: unknown) => {
      if (column === 'company_id') entry.company = value;
      return builder;
    };
    builder.then = (resolve: (v: unknown) => unknown) => Promise.resolve({data: tables[table] ?? [], error: null}).then(resolve);
    return builder;
  };
  return {client: {from} as never, reads};
}

const CONTRACT_ROW = {
  id: 'F',
  title: 'Volvo',
  creditor_name: 'Banco',
  supplier_id: null,
  contract_number: null,
  contract_date: '2025-12-01',
  first_due_date: '2026-01-10',
  expected_end_date: '2026-12-10',
  financed_amount: '60000.00',
  down_payment: '0',
  installment_count: 12,
  installment_amount: '5500.00',
  interest_rate: '0.0149',
  rate_period: 'monthly',
  amortization_system: 'price',
  allows_partial_payment: false,
  payment_allocation_rule: 'legal_default',
  allocation_clause_text: null,
  vehicle_split_mode: 'single',
  status: 'active',
  notes: null,
  created_at: '2025-12-01T00:00:00Z',
};

describe('consultas: sem contratos nada muda; toda leitura é da empresa atual', () => {
  const COMPANY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  it('empresa sem contratos: DRE e Dashboard ficam como hoje', async () => {
    const fake = fakeSupabase({});
    expect(await getDreFinancing(fake.client, COMPANY, jan, '2026-03-15')).toEqual({kind: 'none'});
    expect(await getDashboardFinancing(fake.client, COMPANY, jan, {totalCosts: 0, totalKm: 0}, '2026-03-15')).toEqual({kind: 'none'});
    expect(fake.reads.length).toBeGreaterThan(0);
    for (const read of fake.reads) expect(read.company, read.table).toBe(COMPANY);
  });

  it('com contratos: centro de custo e período aberto não mostram valores', async () => {
    const tables = {vehicle_financings: [CONTRACT_ROW]};
    expect(await getDreFinancing(fakeSupabase(tables).client, COMPANY, {...jan, costCenterId: 'cc'}, '2026-03-15')).toEqual({kind: 'cost-center'});
    expect(await getDreFinancing(fakeSupabase(tables).client, COMPANY, {}, '2026-03-15')).toEqual({kind: 'no-period'});
    expect(await getDreFinancing(fakeSupabase(tables).client, COMPANY, {dateFrom: '2026-02-01', dateTo: '2026-01-01'}, '2026-03-15')).toEqual({
      kind: 'no-period',
    });
    const dash = await getDashboardFinancing(fakeSupabase(tables).client, COMPANY, {...jan, costCenterId: 'cc'}, {totalCosts: 0, totalKm: 0}, '2026-03-15');
    expect(dash).toMatchObject({kind: 'ok', period: null, costCenterFilter: true});
  });
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== '__tests__') walk(full, out);
    } else if (/\.(ts|tsx)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

describe('preservação: DRE e Dashboard atuais', () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

  it('o cálculo do DRE e do Lucro Operacional não conhece o financiamento', () => {
    for (const dir of ['features/dre', 'features/organization/dashboard']) {
      for (const file of walk(join(process.cwd(), dir))) {
        expect(read(file.slice(process.cwd().length + 1)), file).not.toMatch(/vehicle-financing|vehicle_financing|financiamentos/);
      }
    }
  });

  it('os encaixes da tela do DRE são opcionais e genéricos (sem eles, a tela é a mesma)', () => {
    const view = read('features/dre/components/operational-dre-view.tsx');
    expect(view).toMatch(/resultSupplement = null/);
    expect(view).toMatch(/afterSummary = null/);
  });

  it('DRE e Dashboard só montam as integrações com o módulo habilitado e financiamentos:read', () => {
    for (const path of ['app/(dashboard)/dashboard/dre/page.tsx', 'app/(dashboard)/dashboard/page.tsx']) {
      const code = read(path);
      expect(code, path).toMatch(/getFinancingReadContext\(supabase, companyId\)/);
      expect(code, path).toMatch(/\.canRead/);
    }
  });
});
