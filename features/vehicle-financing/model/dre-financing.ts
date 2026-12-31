/**
 * Etapa 7: linhas do financiamento no DRE e indicadores do Dashboard
 * (planejamento, seções 6–7 e 8–9). Funções puras sobre o que o motor da
 * etapa 3 já calculou. O Lucro Operacional não é recalculado: as linhas novas
 * ficam abaixo dele.
 *
 * Regras de período, as mesmas das rentabilidades (etapa 6):
 * - parte rateada: viagens concluídas no período que passam nos filtros;
 * - não rateado (mês sem km ou sem veículo vigente) e amortização: só de
 *   meses inteiros no período e sem filtro de cliente, rota ou motorista.
 *
 * Juros e encargos × encargos de atraso: o rateio do custo financeiro inteiro
 * (o da etapa 6) e um rateio só dos encargos de atraso usam o mesmo km. A
 * linha "Juros e encargos" é a diferença, para o total bater exatamente com
 * a etapa 6. Amortização e pagamentos nunca entram no resultado.
 */

import type {Cents} from '../utils/cents';
import {distributeByLargestRemainder} from '../utils/cents';
import {competenceMonth, daysBetween, lastDayOfMonth} from '../utils/civil-month';
import type {VehicleMonthlyFigures} from '../services/monthly-figures';
import type {MileageAllocationResult} from '../services/mileage-allocation';
import type {FinancingContract, FinancingInstallmentView, FinancingPaymentView} from './view-types';
import {
  type CostTrip,
  fullMonthsInPeriod,
  hasTripDimensionFilter,
  monthsTouchingPeriod,
  type ProfitabilityFilters,
  tripMatchesFilters,
} from './vehicle-cost';

type Allocation = Pick<MileageAllocationResult, 'allocations' | 'unallocated'>;

export interface LedgerLink {
  financingId: string;
  vehicleId: string;
  sharePercent: number;
  startDate: string;
  endDate: string | null;
}

export interface FinancingLedgerInput {
  contracts: readonly Pick<FinancingContract, 'id' | 'status' | 'financedCents' | 'installmentCents'>[];
  installments: readonly FinancingInstallmentView[];
  payments: readonly FinancingPaymentView[];
  links: readonly LedgerLink[];
}

function hasVehicleScope(filters: Pick<ProfitabilityFilters, 'vehicleId' | 'branchId'>): boolean {
  return Boolean(filters.vehicleId || filters.branchId);
}

function vehicleInScope(
  vehicleId: string | null,
  filters: Pick<ProfitabilityFilters, 'vehicleId' | 'branchId'>,
  branchOf: ReadonlyMap<string, string | null>,
): boolean {
  if (!vehicleId) return !hasVehicleScope(filters);
  if (filters.vehicleId && vehicleId !== filters.vehicleId) return false;
  if (filters.branchId && branchOf.get(vehicleId) !== filters.branchId) return false;
  return true;
}

/**
 * Total de um rateio no período e nos filtros: partes das viagens filtradas
 * + não rateado de meses inteiros (sem filtro de cliente, rota ou motorista).
 * O não rateado sem veículo vigente só entra sem filtro de filial ou veículo.
 */
export function sumAllocationInPeriod(
  filters: ProfitabilityFilters,
  trips: readonly CostTrip[],
  allocation: Allocation,
  branchOf: ReadonlyMap<string, string | null>,
): Cents {
  const tripIds = new Set(trips.filter((t) => tripMatchesFilters(t, filters)).map((t) => t.tripId));
  let total = 0;
  for (const a of allocation.allocations) if (tripIds.has(a.tripId)) total += a.amountCents;
  if (!hasTripDimensionFilter(filters)) {
    const fullMonths = fullMonthsInPeriod(filters.dateFrom, filters.dateTo);
    for (const u of allocation.unallocated) {
      if (fullMonths.has(u.month) && vehicleInScope(u.vehicleId, filters, branchOf)) total += u.amountCents;
    }
  }
  return total;
}

/** Fração (0–1) do contrato que pertence ao escopo de filial/veículo, pelos vínculos vigentes na data. */
export function contractShareInScope(
  financingId: string,
  links: readonly LedgerLink[],
  date: string,
  filters: Pick<ProfitabilityFilters, 'vehicleId' | 'branchId'>,
  branchOf: ReadonlyMap<string, string | null>,
): number {
  if (!hasVehicleScope(filters)) return 1;
  const active = links.filter(
    (l) => l.financingId === financingId && l.startDate <= date && (l.endDate === null || l.endDate >= date),
  );
  const share = active
    .filter((l) => vehicleInScope(l.vehicleId, filters, branchOf))
    .reduce((sum, l) => sum + l.sharePercent, 0);
  return Math.min(1, share / 100);
}

/** Parte (em centavos) de um valor do contrato no escopo, pelo maior resto entre os vínculos. */
function scopedCents(
  cents: Cents,
  financingId: string,
  links: readonly LedgerLink[],
  date: string,
  filters: Pick<ProfitabilityFilters, 'vehicleId' | 'branchId'>,
  branchOf: ReadonlyMap<string, string | null>,
): Cents | null {
  if (!hasVehicleScope(filters)) return cents;
  const active = links
    .filter((l) => l.financingId === financingId && l.startDate <= date && (l.endDate === null || l.endDate >= date))
    .sort((a, b) => a.vehicleId.localeCompare(b.vehicleId));
  if (active.length === 0) return null;
  const parts = distributeByLargestRemainder(cents, active.map((l) => l.sharePercent));
  let total = 0;
  let any = false;
  active.forEach((l, k) => {
    if (vehicleInScope(l.vehicleId, filters, branchOf)) {
      total += parts[k]!;
      any = true;
    }
  });
  return any ? total : null;
}

export interface DreFinancingFigures {
  /** (−) Juros e encargos de financiamentos (competência: mês da parcela). */
  interestAndChargesCents: Cents;
  /** (−) Encargos de atraso (mês do pagamento). */
  lateChargesCents: Cents;
  /** Soma das duas linhas: é o que sai do Lucro Operacional. */
  financialCostCents: Cents;
  /** Fora do resultado: amortização PROGRAMADA — principal das parcelas com vencimento nos meses inteiros. */
  amortizationCents: Cents;
  /** Fora do resultado: amortização PAGA — principal aplicado pelos pagamentos dos meses inteiros, menos estornos. */
  paidAmortizationCents: Cents;
  /**
   * Fora do resultado: pagamentos no período (caixa), menos estornos. Null com
   * filtros de filial, veículo, cliente, rota ou motorista: o caixa é do contrato.
   */
  paymentsCents: Cents | null;
  /** Parcelas sem composição com vencimento no período: custo não calculado (decisão 2). */
  unknownComposition: {count: number; cents: Cents};
  /** O não rateado entrou (sem filtro de cliente, rota ou motorista). */
  includesUnallocated: boolean;
  /** O período corta algum mês: o não rateado e a amortização desse mês ficaram de fora. */
  partialMonths: boolean;
}

/** Linhas e informações do financiamento no DRE, no período e nos filtros. */
export function buildDreFinancing(input: {
  filters: ProfitabilityFilters;
  trips: readonly CostTrip[];
  /** Rateio do custo financeiro inteiro (juros + encargos + atraso), o da etapa 6. */
  financial: Allocation;
  /** Rateio só dos encargos de atraso, sobre o mesmo km. */
  late: Allocation;
  figures: readonly VehicleMonthlyFigures[];
  ledger: FinancingLedgerInput;
  vehicleBranches: ReadonlyMap<string, string | null>;
}): DreFinancingFigures {
  const {filters, ledger, vehicleBranches} = input;
  const financialCost = sumAllocationInPeriod(filters, input.trips, input.financial, vehicleBranches);
  const late = sumAllocationInPeriod(filters, input.trips, input.late, vehicleBranches);

  const tripFilter = hasTripDimensionFilter(filters);
  const fullMonths = fullMonthsInPeriod(filters.dateFrom, filters.dateTo);
  const partialMonths = monthsTouchingPeriod(filters.dateFrom, filters.dateTo).some((m) => !fullMonths.has(m));

  let amortization = 0;
  let paidAmortization = 0;
  if (!tripFilter) {
    for (const f of input.figures) {
      if (fullMonths.has(f.month) && vehicleInScope(f.vehicleId, filters, vehicleBranches)) {
        amortization += f.amortizationCents;
        paidAmortization += f.paidPrincipalCents;
      }
    }
  }

  let payments: Cents | null = null;
  if (!tripFilter && !hasVehicleScope(filters)) {
    payments = 0;
    for (const p of ledger.payments) {
      if (p.paymentDate < filters.dateFrom || p.paymentDate > filters.dateTo) continue;
      payments += p.kind === 'payment' ? p.amountCents : -p.amountCents;
    }
  }

  const statusById = new Map(ledger.contracts.map((c) => [c.id, c.status]));
  let unknownCount = 0;
  let unknownCents = 0;
  for (const i of ledger.installments) {
    const status = statusById.get(i.financingId);
    if (!status || status === 'cancelled' || i.status === 'cancelled' || i.compositionSource !== 'unknown') continue;
    if (i.dueDate < filters.dateFrom || i.dueDate > filters.dateTo) continue;
    const cents = scopedCents(i.totalCents, i.financingId, ledger.links, lastDayOfMonth(competenceMonth(i.dueDate)), filters, vehicleBranches);
    if (cents === null) continue;
    unknownCount += 1;
    unknownCents += cents;
  }

  return {
    interestAndChargesCents: financialCost - late,
    lateChargesCents: late,
    financialCostCents: financialCost,
    amortizationCents: amortization,
    paidAmortizationCents: paidAmortization,
    paymentsCents: payments,
    unknownComposition: {count: unknownCount, cents: unknownCents},
    includesUnallocated: !tripFilter,
    partialMonths,
  };
}

/** Lucro Operacional (em reais, como o DRE) menos o custo financeiro. Null no modo só custos. */
export function resultAfterFinancingCents(operatingProfit: number | null, financialCostCents: Cents): Cents | null {
  if (operatingProfit === null || !Number.isFinite(operatingProfit)) return null;
  return Math.round(operatingProfit * 100) - financialCostCents;
}

function addDays(civilDate: string, days: number): string {
  const [y, m, d] = civilDate.split('-').map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d! + days));
  return date.toISOString().slice(0, 10);
}

export interface DashboardFinancingPosition {
  activeContracts: number;
  financedVehicles: number;
  /** Soma das parcelas vigentes (mês corrente, ou a próxima) dos contratos ativos. */
  monthlyInstallmentsCents: Cents;
  /** Saldo devedor dos contratos com composição conhecida. */
  outstandingPrincipalCents: Cents;
  /** Saldo de parcelas a vencer dos contratos sem composição (decisão 6). */
  remainingNominalUnknownCents: Cents;
  /** Parcelas vencidas em aberto; `oldestDueDate` = vencimento da mais antiga (null sem vencidas). */
  overdue: {count: number; cents: Cents; oldestDueDate: string | null};
  upcoming30: {count: number; cents: Cents};
}

/**
 * Posição atual (não muda com o período): respeita só filial e veículo, pelos
 * vínculos vigentes hoje. Valores de contratos com vários veículos entram
 * pela participação dos veículos do filtro.
 */
export function buildDashboardFinancingPosition(input: {
  ledger: FinancingLedgerInput;
  balances: ReadonlyMap<string, {outstandingPrincipalCents: Cents | null; remainingNominalCents: Cents}>;
  filters: Pick<ProfitabilityFilters, 'vehicleId' | 'branchId'>;
  vehicleBranches: ReadonlyMap<string, string | null>;
  today: string;
}): DashboardFinancingPosition {
  const {ledger, filters, vehicleBranches, today} = input;
  const scoped = (cents: Cents, financingId: string) => scopedCents(cents, financingId, ledger.links, today, filters, vehicleBranches);

  // Parcela vigente: a do mês corrente; sem ela, a próxima a vencer (no SAC o
  // valor muda a cada mês, então o valor contratado não serve).
  const currentMonth = competenceMonth(today);
  const currentInstallment = (financingId: string): Cents => {
    const own = ledger.installments
      .filter((i) => i.financingId === financingId && i.status !== 'cancelled')
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.number - b.number);
    const inMonth = own.find((i) => competenceMonth(i.dueDate) === currentMonth);
    return (inMonth ?? own.find((i) => i.dueDate > today))?.totalCents ?? 0;
  };

  let activeContracts = 0;
  let monthly = 0;
  let outstanding = 0;
  let remainingUnknown = 0;
  const vehicles = new Set<string>();
  for (const c of ledger.contracts) {
    if (c.status === 'cancelled') continue;
    const balance = input.balances.get(c.id);
    if (c.status === 'active') {
      const installment = scoped(currentInstallment(c.id), c.id);
      if (installment !== null) {
        activeContracts += 1;
        monthly += installment;
        for (const l of ledger.links) {
          if (l.financingId !== c.id || l.startDate > today || (l.endDate !== null && l.endDate < today)) continue;
          if (vehicleInScope(l.vehicleId, filters, vehicleBranches)) vehicles.add(l.vehicleId);
        }
      }
    }
    if (!balance) continue;
    if (balance.outstandingPrincipalCents !== null) {
      outstanding += scoped(balance.outstandingPrincipalCents, c.id) ?? 0;
    } else {
      remainingUnknown += scoped(balance.remainingNominalCents, c.id) ?? 0;
    }
  }

  const statusById = new Map(ledger.contracts.map((c) => [c.id, c.status]));
  const limit = addDays(today, 30);
  const overdue: DashboardFinancingPosition['overdue'] = {count: 0, cents: 0, oldestDueDate: null};
  const upcoming30 = {count: 0, cents: 0};
  for (const i of ledger.installments) {
    const status = statusById.get(i.financingId);
    if (!status || status === 'cancelled') continue;
    if (i.status !== 'pending' && i.status !== 'partially_paid') continue;
    const open = i.totalCents - i.paidTotalCents;
    if (open <= 0) continue;
    const bucket = i.dueDate < today ? overdue : i.dueDate <= limit ? upcoming30 : null;
    if (!bucket) continue;
    const cents = scoped(open, i.financingId);
    if (cents === null || cents === 0) continue;
    bucket.count += 1;
    bucket.cents += cents;
    if (bucket === overdue && (overdue.oldestDueDate === null || i.dueDate < overdue.oldestDueDate)) {
      overdue.oldestDueDate = i.dueDate;
    }
  }

  return {
    activeContracts,
    financedVehicles: vehicles.size,
    monthlyInstallmentsCents: monthly,
    outstandingPrincipalCents: outstanding,
    remainingNominalUnknownCents: remainingUnknown,
    overdue,
    upcoming30,
  };
}

export interface DashboardFinancingPeriod {
  interestAndChargesCents: Cents;
  lateChargesCents: Cents;
  financialCostCents: Cents;
  /** Amortização programada (fora do resultado). */
  amortizationCents: Cents;
  /** Amortização paga (fora do resultado). */
  paidAmortizationCents: Cents;
  /** Custo financeiro ÷ km do período (centavos por km); null sem km. */
  financialCostPerKmCents: number | null;
  /** Custo financeiro ÷ (custos operacionais + custo financeiro), em %. */
  fleetCostSharePercent: number | null;
  partialMonths: boolean;
  includesUnallocated: boolean;
  /** Parcelas sem composição no período: juros não calculados (aviso no Resultado após juros). */
  unknownComposition: DreFinancingFigures['unknownComposition'];
}

export function buildDashboardFinancingPeriod(
  dre: DreFinancingFigures,
  operational: {totalCosts: number; totalKm: number},
): DashboardFinancingPeriod {
  const costsCents = Math.round(operational.totalCosts * 100);
  const denominator = costsCents + dre.financialCostCents;
  return {
    interestAndChargesCents: dre.interestAndChargesCents,
    lateChargesCents: dre.lateChargesCents,
    financialCostCents: dre.financialCostCents,
    amortizationCents: dre.amortizationCents,
    paidAmortizationCents: dre.paidAmortizationCents,
    financialCostPerKmCents: operational.totalKm > 0 ? dre.financialCostCents / operational.totalKm : null,
    fleetCostSharePercent: denominator > 0 ? (dre.financialCostCents / denominator) * 100 : null,
    partialMonths: dre.partialMonths,
    includesUnallocated: dre.includesUnallocated,
    unknownComposition: dre.unknownComposition,
  };
}

/**
 * Atraso (em dias corridos) a partir do qual o alerta de parcela vencida é
 * Crítico. Até esse limite ele é de Atenção: a parcela pode ter sido paga e
 * ainda não registrada, ou estar em negociação com o credor.
 */
export const OVERDUE_FINANCING_CRITICAL_AFTER_DAYS = 30;

/**
 * Severidade das vencidas pela mais antiga: até 30 dias de atraso, Atenção
 * ('warning'); acima disso, ou sem a data da mais antiga (ou de hoje), Crítico.
 * A mesma regra vale para o alerta e para o card do Dashboard.
 */
export function overdueFinancingSeverity(oldestDueDate: string | null | undefined, today?: string): 'warning' | 'critical' {
  const oldestDays = oldestDueDate && today ? daysBetween(oldestDueDate, today) : null;
  return oldestDays !== null && oldestDays <= OVERDUE_FINANCING_CRITICAL_AFTER_DAYS ? 'warning' : 'critical';
}

/**
 * Alerta "parcela de financiamento vencida", no formato dos Alertas Inteligentes.
 * Severidade pela parcela vencida mais antiga: até 30 dias de atraso, Atenção;
 * acima disso, Crítico. Sem a data da mais antiga (ou de hoje), Crítico.
 * `today` deve ser a data civil de São Paulo (todayCivilDate), a mesma usada
 * para classificar as parcelas como vencidas.
 */
export function buildOverdueFinancingAlert(
  overdue: {count: number; cents: Cents; oldestDueDate?: string | null},
  formatMoney: (cents: Cents) => string,
  href: string,
  today?: string,
): {id: string; title: string; description: string; variant: 'warning' | 'destructive'; target: {kind: 'path'; href: string}} | null {
  if (overdue.count <= 0) return null;
  const plural = overdue.count === 1 ? '' : 's';
  const oldestDays = overdue.oldestDueDate && today ? daysBetween(overdue.oldestDueDate, today) : null;
  const variant = overdueFinancingSeverity(overdue.oldestDueDate, today) === 'warning' ? 'warning' : 'destructive';
  const age =
    oldestDays !== null && overdue.oldestDueDate
      ? ` A mais antiga venceu em ${formatCivilDate(overdue.oldestDueDate)} (${oldestDays} dia${oldestDays === 1 ? '' : 's'} de atraso).`
      : '';
  return {
    id: 'financiamento-parcelas-vencidas',
    title: `${overdue.count} parcela${plural} de financiamento vencida${plural}`,
    description: `${formatMoney(overdue.cents)} em aberto.${age} Registre o pagamento ou confira com o credor.`,
    variant,
    target: {kind: 'path', href},
  };
}

function formatCivilDate(civilDate: string): string {
  const [y, m, d] = civilDate.split('-');
  return `${d}/${m}/${y}`;
}
