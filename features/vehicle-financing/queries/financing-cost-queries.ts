/**
 * Leituras da etapa 6: custo do financiamento por veículo e por viagem.
 * Tudo passa pela RLS do usuário (módulo habilitado + financiamentos:read) e
 * pelo motor da etapa 3; nada é gravado. As rentabilidades atuais não são
 * recalculadas aqui: só recebem colunas ao lado.
 */

import type {SupabaseClient} from '@supabase/supabase-js';

import {buildCompletedAtPeriodBounds} from '@/features/dre/utils/completed-at-period-bounds';
import {toCivilDate} from '@/lib/formatting/date';

import {
  buildProfitabilityFinancing,
  buildVehicleCostMonths,
  type CostTrip,
  financingCostByTrip,
  mergeVehicleProfitability,
  monthsTouchingPeriod,
  type ProfitabilityBase,
  type ProfitabilityFilters,
  tripMatchesFilters,
  type VehicleCostMonthRow,
  type VehicleProfitabilityFinancingRow,
} from '../model/vehicle-cost';
import type {FinancingContract} from '../model/view-types';
import {computeContractBalance, type ContractBalance} from '../services/balance';
import {
  allocateFinancingCostByMonthlyMileage,
  type AllocationTrip,
  costsFromVehicleFigures,
  type MileageAllocationResult,
  type TripAllocation,
  type UnallocatedAmount,
} from '../services/mileage-allocation';
import {computeMonthlyFigures, splitFiguresByVehicle, type VehicleMonthlyFigures} from '../services/monthly-figures';
import type {Cents} from '../utils/cents';
import {lastDayOfMonth} from '../utils/civil-month';
import {type FinancingLedger, loadFinancingLedger} from './financing-queries';
import {failFinancingRead} from './read-failure';

const PAGE = 1000;

interface TripRow {
  id: string;
  trip_number: string | null;
  vehicle_id: string | null;
  branch_id: string | null;
  customer_id: string | null;
  route_id: string | null;
  driver_id: string | null;
  trip_status: string;
  completed_at: string | null;
  deleted_at: string | null;
  initial_odometer_km: number | string | null;
  final_odometer_km: number | string | null;
  planned_distance_km: number | string | null;
}

interface VehicleRow {
  id: string;
  plate: string | null;
  model: string | null;
  branch_id: string | null;
}

async function readTrips(supabase: SupabaseClient, companyId: string, dateFrom: string, dateTo: string): Promise<TripRow[]> {
  const bounds = buildCompletedAtPeriodBounds({dateFrom, dateTo});
  const rows: TripRow[] = [];
  for (let from = 0; ; from += PAGE) {
    let query = supabase
      .from('trips')
      .select(
        'id, trip_number, vehicle_id, branch_id, customer_id, route_id, driver_id, trip_status, completed_at, deleted_at, initial_odometer_km, final_odometer_km, planned_distance_km',
      )
      .eq('company_id', companyId)
      .eq('trip_status', 'completed')
      .is('deleted_at', null);
    if (bounds.gte) query = query.gte('completed_at', bounds.gte);
    if (bounds.lt) query = query.lt('completed_at', bounds.lt);
    const {data, error} = await query.order('completed_at').order('id').range(from, from + PAGE - 1);
    if (error) failFinancingRead('Erro ao carregar viagens', error);
    rows.push(...((data ?? []) as TripRow[]));
    if (!data || data.length < PAGE) return rows;
  }
}

async function readVehicles(supabase: SupabaseClient, companyId: string, ids: readonly string[]): Promise<VehicleRow[]> {
  if (ids.length === 0) return [];
  const rows: VehicleRow[] = [];
  for (let k = 0; k < ids.length; k += 100) {
    const {data, error} = await supabase
      .from('vehicles')
      .select('id, plate, model, branch_id')
      .eq('company_id', companyId)
      .in('id', ids.slice(k, k + 100));
    if (error) failFinancingRead('Erro ao carregar veículos', error);
    rows.push(...((data ?? []) as VehicleRow[]));
  }
  return rows;
}

export interface FinancingCostData {
  ledger: FinancingLedger;
  figures: VehicleMonthlyFigures[];
  trips: CostTrip[];
  financial: MileageAllocationResult;
  cash: MileageAllocationResult;
  /** Só os encargos de atraso, sobre o mesmo km (etapa 7: linha própria no DRE). */
  late: MileageAllocationResult;
  vehicles: Map<string, VehicleRow>;
  months: string[];
}

/**
 * Motor da etapa 3 sobre os meses que tocam o período: números mensais por
 * veículo (fim do mês) e rateio por km de cada mês com o próprio km.
 */
export async function loadFinancingCostData(
  supabase: SupabaseClient,
  companyId: string,
  dateFrom: string,
  dateTo: string,
  today: string,
): Promise<FinancingCostData> {
  const months = monthsTouchingPeriod(dateFrom, dateTo);
  const monthSet = new Set(months);
  const first = months[0] ?? dateFrom;
  const last = months.length ? lastDayOfMonth(months[months.length - 1]!) : dateTo;

  const [ledger, tripRows] = await Promise.all([
    loadFinancingLedger(supabase, companyId, today),
    readTrips(supabase, companyId, first, last),
  ]);

  const monthly = computeMonthlyFigures({
    financings: ledger.contracts.map((c) => ({id: c.id, status: c.status, deletedAt: null, financedAmountCents: c.financedCents})),
    installments: ledger.installments,
    payments: ledger.payments,
  }).filter((f) => monthSet.has(f.month));
  const figures = splitFiguresByVehicle(
    monthly,
    ledger.links.map((l) => ({
      financingId: l.financingId,
      vehicleId: l.vehicleId,
      sharePercent: l.sharePercent,
      startDate: l.startDate,
      endDate: l.endDate,
    })),
  );

  const allocationTrips: AllocationTrip[] = tripRows.map((t) => ({
    tripId: t.id,
    vehicleId: t.vehicle_id,
    tripStatus: t.trip_status,
    completedAt: t.completed_at,
    deletedAt: t.deleted_at,
    initialOdometerKm: t.initial_odometer_km,
    finalOdometerKm: t.final_odometer_km,
    plannedDistanceKm: t.planned_distance_km,
  }));
  const financial = allocateFinancingCostByMonthlyMileage({
    basis: 'financial_cost',
    costs: costsFromVehicleFigures(figures, 'financial_cost'),
    trips: allocationTrips,
  });
  const cash = allocateFinancingCostByMonthlyMileage({
    basis: 'cash_reference',
    costs: costsFromVehicleFigures(figures, 'cash_reference'),
    trips: allocationTrips,
  });

  const late = allocateFinancingCostByMonthlyMileage({
    basis: 'financial_cost',
    costs: costsFromVehicleFigures(figures, 'financial_cost').map((entry, k) => ({...entry, amountCents: figures[k]!.lateChargesCents})),
    trips: allocationTrips,
  });

  const vehicleIds = new Set<string>();
  for (const l of ledger.links) vehicleIds.add(l.vehicleId);
  const vehicleRows = await readVehicles(supabase, companyId, [...vehicleIds]);

  return {
    ledger,
    figures,
    trips: tripRows.map((t) => ({
      tripId: t.id,
      tripNumber: t.trip_number,
      vehicleId: t.vehicle_id,
      branchId: t.branch_id,
      customerId: t.customer_id,
      routeId: t.route_id,
      driverId: t.driver_id,
      completedDate: toCivilDate(t.completed_at),
    })),
    financial,
    cash,
    late,
    vehicles: new Map(vehicleRows.map((v) => [v.id, v])),
    months,
  };
}

function vehicleLabel(v: VehicleRow | undefined, fallback: string | null): string {
  if (!v) return fallback ?? '—';
  return [v.plate, v.model].filter(Boolean).join(' — ') || fallback || '—';
}

// ---------------------------------------------------------------------------
// Tela D — Custo por Veículo
// ---------------------------------------------------------------------------

export interface VehicleCostTrailRow {
  key: string;
  month: string;
  kind: 'allocated' | 'unallocated';
  tripId: string | null;
  tripNumber: string | null;
  completedDate: string | null;
  tripKm: number | null;
  monthKm: number | null;
  distanceSource: string | null;
  amountCents: Cents;
  financingId: string;
  financingTitle: string;
  installmentNumbers: number[];
}

export interface VehicleCostReport {
  year: number;
  vehicleId: string | null;
  vehicles: {id: string; label: string}[];
  rows: (VehicleCostMonthRow & {label: string})[];
  /** Custo de meses sem veículo vigente (não atribuível). */
  noVehicleCents: Cents;
  trail: VehicleCostTrailRow[];
  /** Algum km do ano veio do km planejado (sem odômetro). */
  usesPlannedKm: boolean;
}

export async function getVehicleCostReport(
  supabase: SupabaseClient,
  companyId: string,
  options: {year: number; vehicleId: string | null},
  today: string,
): Promise<VehicleCostReport> {
  const dateFrom = `${options.year}-01-01`;
  const dateTo = `${options.year}-12-31`;
  const data = await loadFinancingCostData(supabase, companyId, dateFrom, dateTo, today);
  const months = new Set(data.months);
  const plates = new Map(data.ledger.links.map((l) => [l.vehicleId, l.plate]));
  const titles = new Map<string, FinancingContract>(data.ledger.contracts.map((c) => [c.id, c]));

  const all = buildVehicleCostMonths({figures: data.figures, financial: data.financial, months});
  const vehicleIds = [...new Set(all.map((r) => r.vehicleId))];
  const vehicles = vehicleIds
    .map((id) => ({id, label: vehicleLabel(data.vehicles.get(id), plates.get(id) ?? null)}))
    .sort((a, b) => a.label.localeCompare(b.label));
  const selected = options.vehicleId && vehicleIds.includes(options.vehicleId) ? options.vehicleId : null;
  const rows = all
    .filter((r) => !selected || r.vehicleId === selected)
    .map((r) => ({...r, label: vehicleLabel(data.vehicles.get(r.vehicleId), plates.get(r.vehicleId) ?? null)}));

  const numbers = new Map(data.ledger.installments.map((i) => [i.id, i.number]));
  const trips = new Map(data.trips.map((t) => [t.tripId, t]));
  const trail: VehicleCostTrailRow[] = [];
  if (selected) {
    const describe = (x: TripAllocation | UnallocatedAmount) => ({
      financingId: x.financingId,
      financingTitle: titles.get(x.financingId)?.title ?? '—',
      installmentNumbers: x.installments.map((i) => numbers.get(i.installmentId) ?? i.number).sort((a, b) => a - b),
    });
    data.financial.allocations
      .filter((a) => a.vehicleId === selected && months.has(a.month))
      .forEach((a, k) => {
        const trip = trips.get(a.tripId);
        trail.push({
          key: `a${k}`,
          month: a.month,
          kind: 'allocated',
          tripId: a.tripId,
          tripNumber: trip?.tripNumber ?? null,
          completedDate: trip?.completedDate ?? null,
          tripKm: a.tripKm,
          monthKm: a.monthKm,
          distanceSource: a.distanceSource,
          amountCents: a.amountCents,
          ...describe(a),
        });
      });
    data.financial.unallocated
      .filter((u) => u.vehicleId === selected && months.has(u.month))
      .forEach((u, k) => {
        trail.push({
          key: `u${k}`,
          month: u.month,
          kind: 'unallocated',
          tripId: null,
          tripNumber: null,
          completedDate: null,
          tripKm: null,
          monthKm: 0,
          distanceSource: null,
          amountCents: u.amountCents,
          ...describe(u),
        });
      });
    trail.sort((a, b) => a.month.localeCompare(b.month) || (a.completedDate ?? '').localeCompare(b.completedDate ?? '') || a.key.localeCompare(b.key));
  }

  return {
    year: options.year,
    vehicleId: selected,
    vehicles,
    rows,
    noVehicleCents: data.financial.unallocated.filter((u) => !u.vehicleId && months.has(u.month)).reduce((s, u) => s + u.amountCents, 0),
    trail,
    usesPlannedKm: rows.some((r) => r.plannedKm > 0),
  };
}

// ---------------------------------------------------------------------------
// Rentabilidade por veículo e por viagem (colunas novas, ao lado das atuais)
// ---------------------------------------------------------------------------

export interface ProfitabilityFinancingColumns {
  rows: VehicleProfitabilityFinancingRow[];
  totals: {
    financialCostCents: Cents;
    allocatedCents: Cents;
    unallocatedCents: Cents;
    amortizationCents: Cents;
    paidAmortizationCents: Cents;
    noVehicleCents: Cents;
  };
  includesUnallocated: boolean;
  partialMonths: boolean;
}

export async function getVehicleProfitabilityFinancing(
  supabase: SupabaseClient,
  companyId: string,
  filters: ProfitabilityFilters,
  base: readonly ProfitabilityBase[],
  today: string,
): Promise<ProfitabilityFinancingColumns> {
  const data = await loadFinancingCostData(supabase, companyId, filters.dateFrom, filters.dateTo, today);
  const branches = new Map([...data.vehicles.values()].map((v) => [v.id, v.branch_id]));
  const result = buildProfitabilityFinancing({
    filters,
    trips: data.trips,
    financial: data.financial,
    cash: data.cash,
    figures: data.figures,
    vehicleBranches: branches,
  });
  const plates = new Map(data.ledger.links.map((l) => [l.vehicleId, l.plate]));
  const labels = new Map([...result.byVehicle.keys()].map((id) => [id, vehicleLabel(data.vehicles.get(id), plates.get(id) ?? null)]));
  const rows = mergeVehicleProfitability(base, result, labels);
  return {
    rows,
    totals: {
      financialCostCents: rows.reduce((s, r) => s + r.financialCostCents, 0),
      allocatedCents: rows.reduce((s, r) => s + r.allocatedCents, 0),
      unallocatedCents: rows.reduce((s, r) => s + r.unallocatedCents, 0),
      amortizationCents: rows.reduce((s, r) => s + r.amortizationCents, 0),
      paidAmortizationCents: rows.reduce((s, r) => s + r.paidAmortizationCents, 0),
      noVehicleCents: result.noVehicleCents,
    },
    includesUnallocated: result.includesUnallocated,
    partialMonths: result.partialMonths,
  };
}

/** Custo financeiro rateado a cada viagem do período (em centavos). */
export async function getTripFinancingCosts(
  supabase: SupabaseClient,
  companyId: string,
  filters: ProfitabilityFilters,
  today: string,
): Promise<Map<string, Cents>> {
  const data = await loadFinancingCostData(supabase, companyId, filters.dateFrom, filters.dateTo, today);
  const tripIds = new Set(data.trips.filter((t) => tripMatchesFilters(t, filters)).map((t) => t.tripId));
  return financingCostByTrip(data.financial.allocations, tripIds);
}

// ---------------------------------------------------------------------------
// Detalhe do veículo e exclusão
// ---------------------------------------------------------------------------

export interface VehicleFinancingContractRow {
  financingId: string;
  title: string;
  creditorName: string;
  status: FinancingContract['status'];
  sharePercent: number | null;
  linkStart: string;
  linkEnd: string | null;
  balance: ContractBalance;
}

export interface VehicleFinancingSummary {
  contracts: VehicleFinancingContractRow[];
  /** Custo financeiro do veículo no ano corrente (mês de competência). */
  yearFinancialCostCents: Cents;
  /** Amortização programada no ano (parcelas com vencimento no ano). */
  yearAmortizationCents: Cents;
  /** Amortização paga no ano (principal aplicado, menos estornos). */
  yearPaidAmortizationCents: Cents;
  year: number;
}

export async function getVehicleFinancingSummary(
  supabase: SupabaseClient,
  companyId: string,
  vehicleId: string,
  today: string,
): Promise<VehicleFinancingSummary> {
  const ledger = await loadFinancingLedger(supabase, companyId, today);
  const year = Number(today.slice(0, 4));
  const byContract = new Map(ledger.contracts.map((c) => [c.id, c]));
  const contracts: VehicleFinancingContractRow[] = [];
  for (const link of ledger.links.filter((l) => l.vehicleId === vehicleId)) {
    const contract = byContract.get(link.financingId);
    if (!contract) continue;
    const active = link.startDate <= today && (link.endDate === null || link.endDate >= today);
    contracts.push({
      financingId: contract.id,
      title: contract.title,
      creditorName: contract.creditorName,
      status: contract.status,
      sharePercent: active ? link.sharePercent : null,
      linkStart: link.startDate,
      linkEnd: link.endDate,
      balance: computeContractBalance(
        contract.financedCents,
        ledger.installments.filter((i) => i.financingId === contract.id),
        today,
      ),
    });
  }
  const monthly = computeMonthlyFigures({
    financings: ledger.contracts.map((c) => ({id: c.id, status: c.status, deletedAt: null, financedAmountCents: c.financedCents})),
    installments: ledger.installments,
    payments: ledger.payments,
  }).filter((f) => f.month.startsWith(`${year}-`));
  const figures = splitFiguresByVehicle(
    monthly,
    ledger.links.map((l) => ({financingId: l.financingId, vehicleId: l.vehicleId, sharePercent: l.sharePercent, startDate: l.startDate, endDate: l.endDate})),
  ).filter((f) => f.vehicleId === vehicleId);
  return {
    contracts: contracts.sort((a, b) => b.linkStart.localeCompare(a.linkStart)),
    yearFinancialCostCents: figures.reduce((s, f) => s + f.financialCostCents, 0),
    yearAmortizationCents: figures.reduce((s, f) => s + f.amortizationCents, 0),
    yearPaidAmortizationCents: figures.reduce((s, f) => s + f.paidPrincipalCents, 0),
    year,
  };
}
