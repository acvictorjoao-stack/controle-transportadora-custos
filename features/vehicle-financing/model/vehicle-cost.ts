/**
 * Custo do financiamento por veículo e por viagem (etapa 6, planejamento
 * seções 5 e 8–9). Funções puras: só organizam o que o motor da etapa 3
 * calculou (computeMonthlyFigures → splitFiguresByVehicle →
 * allocateFinancingCostByMonthlyMileage). Nada é estimado aqui.
 *
 * Regras de período (rentabilidades):
 * - Parte rateada: soma das partes das viagens concluídas no período (e que
 *   passam nos filtros). Cada parte já veio do próprio mês da viagem.
 * - Não rateado (mês sem km ou sem veículo vigente): só entra quando o mês
 *   inteiro está no período e não há filtro de cliente, rota ou motorista
 *   (planejamento, seção 6–7). Período que corta um mês ao meio leva desse mês
 *   só a parte rateada às viagens do período — sem duplicar nem antecipar.
 * - Amortização: fora do resultado; informada para meses inteiros no período.
 */

import {lastDayOfMonth} from '../utils/civil-month';
import type {Cents} from '../utils/cents';
import type {VehicleMonthlyFigures} from '../services/monthly-figures';
import type {
  MileageAllocationResult,
  TripAllocation,
  UnallocatedAmount,
  VehicleMonthMileage,
} from '../services/mileage-allocation';

/** Viagem concluída com os atributos usados pelos filtros da rentabilidade. */
export interface CostTrip {
  tripId: string;
  tripNumber: string | null;
  vehicleId: string | null;
  branchId: string | null;
  customerId: string | null;
  routeId: string | null;
  driverId: string | null;
  /** Data civil (fuso de negócio) da conclusão. */
  completedDate: string | null;
}

export interface ProfitabilityFilters {
  dateFrom: string;
  dateTo: string;
  branchId?: string;
  customerId?: string;
  routeId?: string;
  vehicleId?: string;
  driverId?: string;
  costCenterId?: string;
}

/** Meses (YYYY-MM-01) inteiramente contidos em [dateFrom, dateTo]. */
export function fullMonthsInPeriod(dateFrom: string, dateTo: string): Set<string> {
  const months = new Set<string>();
  if (!dateFrom || !dateTo || dateFrom > dateTo) return months;
  let year = Number(dateFrom.slice(0, 4));
  let month = Number(dateFrom.slice(5, 7));
  for (let guard = 0; guard < 1200; guard++) {
    const first = `${year}-${String(month).padStart(2, '0')}-01`;
    if (first > dateTo) break;
    if (first >= dateFrom && lastDayOfMonth(first) <= dateTo) months.add(first);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

/** Meses (YYYY-MM-01) que tocam o período. */
export function monthsTouchingPeriod(dateFrom: string, dateTo: string): string[] {
  const months: string[] = [];
  if (!dateFrom || !dateTo || dateFrom > dateTo) return months;
  let year = Number(dateFrom.slice(0, 4));
  let month = Number(dateFrom.slice(5, 7));
  const last = `${dateTo.slice(0, 7)}-01`;
  for (let guard = 0; guard < 1200; guard++) {
    const first = `${year}-${String(month).padStart(2, '0')}-01`;
    if (first > last) break;
    months.push(first);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

/** Filtros que restringem viagens: com eles o não rateado não entra. */
export function hasTripDimensionFilter(filters: ProfitabilityFilters): boolean {
  return Boolean(filters.customerId || filters.routeId || filters.driverId);
}

export function tripMatchesFilters(trip: CostTrip, filters: ProfitabilityFilters): boolean {
  if (!trip.completedDate || trip.completedDate < filters.dateFrom || trip.completedDate > filters.dateTo) return false;
  if (filters.branchId && trip.branchId !== filters.branchId) return false;
  if (filters.customerId && trip.customerId !== filters.customerId) return false;
  if (filters.routeId && trip.routeId !== filters.routeId) return false;
  if (filters.driverId && trip.driverId !== filters.driverId) return false;
  if (filters.vehicleId && trip.vehicleId !== filters.vehicleId) return false;
  return true;
}

/** Custo financeiro rateado a cada viagem (todas as linhas de rateio dela). */
export function financingCostByTrip(
  allocations: readonly TripAllocation[],
  tripIds?: ReadonlySet<string>,
): Map<string, Cents> {
  const totals = new Map<string, Cents>();
  for (const a of allocations) {
    if (tripIds && !tripIds.has(a.tripId)) continue;
    totals.set(a.tripId, (totals.get(a.tripId) ?? 0) + a.amountCents);
  }
  return totals;
}

export interface VehicleFinancingTotals {
  vehicleId: string;
  allocatedCents: Cents;
  unallocatedCents: Cents;
  /** rateado + não rateado (custo financeiro do veículo no período). */
  financialCostCents: Cents;
  /** Mesma regra, sobre a parcela inteira: só referência de caixa (decisão 3). */
  cashReferenceCents: Cents;
  /** Amortização PROGRAMADA: principal das parcelas com vencimento nos meses inteiros do período. */
  amortizationCents: Cents;
  /** Amortização PAGA: principal aplicado pelos pagamentos dos meses inteiros do período, menos estornos. */
  paidAmortizationCents: Cents;
  /** Há meses parciais no período: o não rateado deles ficou de fora. */
  partialMonths: boolean;
}

export interface ProfitabilityFinancingResult {
  byVehicle: Map<string, VehicleFinancingTotals>;
  /** Custo de meses sem veículo vigente (não atribuível a nenhum veículo). */
  noVehicleCents: Cents;
  includesUnallocated: boolean;
  partialMonths: boolean;
}

function vehicleAllowed(vehicleId: string | null, filters: ProfitabilityFilters, branchOf: ReadonlyMap<string, string | null>): boolean {
  if (!vehicleId) return false;
  if (filters.vehicleId && vehicleId !== filters.vehicleId) return false;
  if (filters.branchId && branchOf.get(vehicleId) !== filters.branchId) return false;
  return true;
}

/**
 * Colunas de financiamento das rentabilidades, por veículo, no período e nos
 * filtros da tela. `financial` e `cash` são os rateios do motor sobre o custo
 * financeiro e sobre a parcela inteira.
 */
export function buildProfitabilityFinancing(input: {
  filters: ProfitabilityFilters;
  trips: readonly CostTrip[];
  financial: Pick<MileageAllocationResult, 'allocations' | 'unallocated'>;
  cash: Pick<MileageAllocationResult, 'allocations' | 'unallocated'>;
  figures: readonly VehicleMonthlyFigures[];
  /** branch_id de cada veículo (filtro de filial). */
  vehicleBranches: ReadonlyMap<string, string | null>;
}): ProfitabilityFinancingResult {
  const {filters} = input;
  const fullMonths = fullMonthsInPeriod(filters.dateFrom, filters.dateTo);
  const touching = monthsTouchingPeriod(filters.dateFrom, filters.dateTo);
  const partialMonths = touching.some((m) => !fullMonths.has(m));
  const includeUnallocated = !hasTripDimensionFilter(filters);
  const tripIds = new Set(input.trips.filter((t) => tripMatchesFilters(t, filters)).map((t) => t.tripId));

  const byVehicle = new Map<string, VehicleFinancingTotals>();
  const get = (vehicleId: string) => {
    let row = byVehicle.get(vehicleId);
    if (!row) {
      row = {
        vehicleId,
        allocatedCents: 0,
        unallocatedCents: 0,
        financialCostCents: 0,
        cashReferenceCents: 0,
        amortizationCents: 0,
        paidAmortizationCents: 0,
        partialMonths,
      };
      byVehicle.set(vehicleId, row);
    }
    return row;
  };

  for (const a of input.financial.allocations) {
    if (!tripIds.has(a.tripId)) continue;
    get(a.vehicleId).allocatedCents += a.amountCents;
  }
  for (const a of input.cash.allocations) {
    if (!tripIds.has(a.tripId)) continue;
    get(a.vehicleId).cashReferenceCents += a.amountCents;
  }

  let noVehicleCents = 0;
  if (includeUnallocated) {
    const take = (u: UnallocatedAmount) => fullMonths.has(u.month);
    for (const u of input.financial.unallocated) {
      if (!take(u)) continue;
      if (!u.vehicleId) {
        if (!filters.vehicleId && !filters.branchId) noVehicleCents += u.amountCents;
        continue;
      }
      if (!vehicleAllowed(u.vehicleId, filters, input.vehicleBranches)) continue;
      get(u.vehicleId).unallocatedCents += u.amountCents;
    }
    for (const u of input.cash.unallocated) {
      if (!take(u) || !vehicleAllowed(u.vehicleId, filters, input.vehicleBranches)) continue;
      get(u.vehicleId!).cashReferenceCents += u.amountCents;
    }
    for (const f of input.figures) {
      if (!fullMonths.has(f.month) || !vehicleAllowed(f.vehicleId, filters, input.vehicleBranches)) continue;
      if (f.amortizationCents !== 0) get(f.vehicleId!).amortizationCents += f.amortizationCents;
      if (f.paidPrincipalCents !== 0) get(f.vehicleId!).paidAmortizationCents += f.paidPrincipalCents;
    }
  }

  for (const row of byVehicle.values()) row.financialCostCents = row.allocatedCents + row.unallocatedCents;
  return {byVehicle, noVehicleCents, includesUnallocated: includeUnallocated, partialMonths};
}

export interface ProfitabilityBase {
  vehicleId: string;
  label: string;
  /** Valores da rentabilidade atual, em reais (como o DRE). */
  revenue: number;
  totalCost: number;
  /** Null no modo só custos. */
  operationalProfit: number | null;
  totalKm: number;
}

export interface VehicleProfitabilityFinancingRow {
  vehicleId: string;
  label: string;
  revenueCents: Cents;
  operationalProfitCents: Cents | null;
  financialCostCents: Cents;
  allocatedCents: Cents;
  unallocatedCents: Cents;
  resultAfterFinancingCents: Cents | null;
  marginAfterFinancingPercent: number | null;
  /** (custos operacionais + custo financeiro) ÷ km, em centavos por km. */
  totalCostPerKmCents: number | null;
  /** Amortização programada (parcelas com vencimento no período), paga ou não. */
  amortizationCents: Cents;
  /** Amortização efetivamente paga no período (principal aplicado, menos estornos). */
  paidAmortizationCents: Cents;
  /** Indicador de referência: parcela programada inteira ÷ km (decisão 3). Não é caixa; nunca somado ao resultado. */
  cashReferencePerKmCents: number | null;
}

const toCentsRounded = (reais: number) => Math.round(reais * 100);

/**
 * Junta as linhas atuais da rentabilidade (inalteradas) com o custo financeiro.
 * Veículos sem viagem no período mas com custo financeiro (não rateado) também
 * aparecem, com receita zero.
 */
export function mergeVehicleProfitability(
  base: readonly ProfitabilityBase[],
  financing: ProfitabilityFinancingResult,
  labels: ReadonlyMap<string, string>,
): VehicleProfitabilityFinancingRow[] {
  const rows: VehicleProfitabilityFinancingRow[] = [];
  const seen = new Set<string>();
  const build = (b: ProfitabilityBase): VehicleProfitabilityFinancingRow => {
    const f = financing.byVehicle.get(b.vehicleId);
    const financialCost = f?.financialCostCents ?? 0;
    const revenueCents = toCentsRounded(b.revenue);
    const profitCents = b.operationalProfit === null ? null : toCentsRounded(b.operationalProfit);
    const result = profitCents === null ? null : profitCents - financialCost;
    return {
      vehicleId: b.vehicleId,
      label: b.label,
      revenueCents,
      operationalProfitCents: profitCents,
      financialCostCents: financialCost,
      allocatedCents: f?.allocatedCents ?? 0,
      unallocatedCents: f?.unallocatedCents ?? 0,
      resultAfterFinancingCents: result,
      marginAfterFinancingPercent: result !== null && revenueCents > 0 ? (result / revenueCents) * 100 : null,
      totalCostPerKmCents: b.totalKm > 0 ? (toCentsRounded(b.totalCost) + financialCost) / b.totalKm : null,
      amortizationCents: f?.amortizationCents ?? 0,
      paidAmortizationCents: f?.paidAmortizationCents ?? 0,
      cashReferencePerKmCents: f && b.totalKm > 0 ? f.cashReferenceCents / b.totalKm : null,
    };
  };
  for (const b of base) {
    seen.add(b.vehicleId);
    rows.push(build(b));
  }
  for (const [vehicleId, f] of financing.byVehicle) {
    if (seen.has(vehicleId) || f.financialCostCents === 0) continue;
    rows.push(
      build({vehicleId, label: labels.get(vehicleId) ?? '—', revenue: 0, totalCost: 0, operationalProfit: 0, totalKm: 0}),
    );
  }
  return rows.filter((r) => r.financialCostCents !== 0 || r.amortizationCents !== 0 || r.paidAmortizationCents !== 0);
}

export interface VehicleCostMonthRow {
  vehicleId: string;
  month: string;
  interestCents: Cents;
  chargesCents: Cents;
  lateChargesCents: Cents;
  financialCostCents: Cents;
  /** Amortização programada (competência). */
  amortizationCents: Cents;
  /** Amortização paga no mês (data do pagamento, menos estornos). */
  paidAmortizationCents: Cents;
  installmentTotalCents: Cents;
  unknownCompositionCents: Cents;
  km: number;
  odometerKm: number;
  plannedKm: number;
  tripCount: number;
  financialCostPerKmCents: number | null;
  allocatedCents: Cents;
  unallocatedCents: Cents;
  unallocatedReason: 'NO_MILEAGE' | null;
  cashReferencePerKmCents: number | null;
}

/** Tela D: uma linha por veículo e mês, com km e rateio (mesmo motor). */
export function buildVehicleCostMonths(input: {
  figures: readonly VehicleMonthlyFigures[];
  financial: Pick<MileageAllocationResult, 'allocations' | 'unallocated' | 'mileage'>;
  months: ReadonlySet<string>;
}): VehicleCostMonthRow[] {
  const key = (vehicleId: string, month: string) => `${vehicleId}|${month}`;
  const mileage = new Map<string, VehicleMonthMileage>(input.financial.mileage.map((m) => [key(m.vehicleId, m.month), m]));
  const allocated = new Map<string, Cents>();
  for (const a of input.financial.allocations) allocated.set(key(a.vehicleId, a.month), (allocated.get(key(a.vehicleId, a.month)) ?? 0) + a.amountCents);
  const unallocated = new Map<string, Cents>();
  for (const u of input.financial.unallocated) {
    if (!u.vehicleId) continue;
    unallocated.set(key(u.vehicleId, u.month), (unallocated.get(key(u.vehicleId, u.month)) ?? 0) + u.amountCents);
  }

  const rows = new Map<string, VehicleCostMonthRow>();
  for (const f of input.figures) {
    if (!f.vehicleId || !input.months.has(f.month)) continue;
    const k = key(f.vehicleId, f.month);
    const row =
      rows.get(k) ??
      ({
        vehicleId: f.vehicleId,
        month: f.month,
        interestCents: 0,
        chargesCents: 0,
        lateChargesCents: 0,
        financialCostCents: 0,
        amortizationCents: 0,
        paidAmortizationCents: 0,
        installmentTotalCents: 0,
        unknownCompositionCents: 0,
        km: 0,
        odometerKm: 0,
        plannedKm: 0,
        tripCount: 0,
        financialCostPerKmCents: null,
        allocatedCents: 0,
        unallocatedCents: 0,
        unallocatedReason: null,
        cashReferencePerKmCents: null,
      } satisfies VehicleCostMonthRow);
    row.interestCents += f.interestCents;
    row.chargesCents += f.chargesCents;
    row.lateChargesCents += f.lateChargesCents;
    row.financialCostCents += f.financialCostCents;
    row.amortizationCents += f.amortizationCents;
    row.paidAmortizationCents += f.paidPrincipalCents;
    row.installmentTotalCents += f.installmentTotalCents;
    row.unknownCompositionCents += f.unknownCompositionCents;
    rows.set(k, row);
  }
  for (const [k, row] of rows) {
    const m = mileage.get(k);
    row.km = m?.totalKm ?? 0;
    row.odometerKm = m?.odometerKm ?? 0;
    row.plannedKm = m?.plannedKm ?? 0;
    row.tripCount = m?.tripCount ?? 0;
    row.allocatedCents = allocated.get(k) ?? 0;
    row.unallocatedCents = unallocated.get(k) ?? 0;
    row.unallocatedReason = row.unallocatedCents !== 0 ? 'NO_MILEAGE' : null;
    row.financialCostPerKmCents = row.km > 0 ? row.financialCostCents / row.km : null;
    row.cashReferencePerKmCents = row.km > 0 ? row.installmentTotalCents / row.km : null;
  }
  return [...rows.values()].sort((a, b) => a.vehicleId.localeCompare(b.vehicleId) || a.month.localeCompare(b.month));
}
