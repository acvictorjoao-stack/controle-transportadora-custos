import type {SupabaseClient} from '@supabase/supabase-js';

import {
  VOIDED_TRIP_ALIAS,
  VOIDED_TRIP_FILTER,
  VOIDED_TRIP_JOIN,
} from '@/features/financial/queries/voided-trip';
import {mapDatabaseError} from '@/features/master/companies/utils/database-error';
import {
  resolveTripDistanceSource,
  resolveTripOperationalDistanceKm,
  resolveTripPlannedDistanceKm,
} from '@/features/trips/utils/trip-distance';
import {formatPlate} from '@/features/vehicles/utils/vehicle-format';
import {resolveOperationalDreExpenseDimensionFilter} from '@/features/dre/services/operational-dre-expense-scope';
import {fetchAllPagedRows, type PagedFetchResult} from '@/lib/supabase/fetch-all-pages';

import type {
  OperationalDreExpenseRow,
  OperationalDreFilters,
  OperationalDreTripDetailRow,
  OperationalDreTripRow,
} from '../types';
import {buildCompletedAtPeriodBounds} from '../utils/completed-at-period-bounds';
import {formatOperationalDreRouteLabel} from '../utils/route-label';

const DRE_TRIP_COLUMNS = `
  id, branch_id, customer_id, route_id, vehicle_id, driver_id,
  contracted_freight_value, actual_freight_value,
  initial_odometer_km, final_odometer_km, planned_distance_km
`;

const DRE_TRIP_DETAIL_COLUMNS = `
  id, branch_id, customer_id, route_id, vehicle_id, driver_id,
  trip_number, completed_at, client_name,
  contracted_freight_value, actual_freight_value,
  initial_odometer_km, final_odometer_km, planned_distance_km,
  vehicles:vehicle_id (plate),
  drivers:driver_id (name),
  customers:customer_id (legal_name, trade_name),
  routes:route_id (id, name, origin, destination)
`;

/**
 * Sem embed em `cost_centers`: o join PostgREST falha com
 * "permission denied for table cost_centers" quando o papel não tem SELECT
 * na tabela relacionada (GRANT/RLS). Nomes/códigos são hidratados depois
 * via query user-scoped que respeita RLS (`financeiro:read`).
 */
const DRE_EXPENSE_COLUMNS = `
  id, amount, branch_id, customer_id, trip_id, vehicle_id, driver_id, source_module,
  fuel_record_id, maintenance_record_id, tire_id, cost_center_id,
  financial_categories:category_id (slug)
`;

function asNumber(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : 0;
}

function firstRelation<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  if (Array.isArray(value)) return value[0] ?? null;
  return value;
}

type TripRawRow = {
  id: string;
  branch_id: string | null;
  customer_id: string | null;
  route_id: string | null;
  vehicle_id: string | null;
  driver_id: string | null;
  contracted_freight_value: number | null;
  actual_freight_value: number | null;
  initial_odometer_km: number | null;
  final_odometer_km: number | null;
  planned_distance_km: number | null;
};

type TripDetailRawRow = TripRawRow & {
  trip_number: string;
  completed_at: string | null;
  client_name: string | null;
  vehicles: {plate: string} | {plate: string}[] | null;
  drivers: {name: string} | {name: string}[] | null;
  customers:
    | {legal_name: string; trade_name: string | null}
    | {legal_name: string; trade_name: string | null}[]
    | null;
  routes:
    | {id: string; name: string; origin: string; destination: string}
    | {id: string; name: string; origin: string; destination: string}[]
    | null;
};

type ExpenseRawRow = {
  id: string;
  amount: number;
  branch_id: string | null;
  customer_id: string | null;
  trip_id: string | null;
  vehicle_id: string | null;
  driver_id: string | null;
  source_module: string | null;
  fuel_record_id: string | null;
  maintenance_record_id: string | null;
  tire_id: string | null;
  cost_center_id: string | null;
  financial_categories:
    | {slug: string | null}
    | {slug: string | null}[]
    | null;
};

type CostCenterLookup = {
  id: string;
  code: string;
  name: string;
};

function mapCategorySlug(
  value: ExpenseRawRow['financial_categories'],
): string | null {
  if (!value) return null;
  if (Array.isArray(value)) return value[0]?.slug ?? null;
  return value.slug ?? null;
}

function mapExpenseRow(
  row: ExpenseRawRow,
  costCentersById: Map<string, CostCenterLookup> = new Map(),
): OperationalDreExpenseRow {
  const costCenter = row.cost_center_id
    ? costCentersById.get(row.cost_center_id)
    : undefined;
  return {
    id: row.id,
    amount: asNumber(row.amount),
    branchId: row.branch_id,
    customerId: row.customer_id,
    tripId: row.trip_id,
    vehicleId: row.vehicle_id,
    driverId: row.driver_id,
    sourceModule: row.source_module,
    categorySlug: mapCategorySlug(row.financial_categories),
    fuelRecordId: row.fuel_record_id,
    maintenanceRecordId: row.maintenance_record_id,
    tireId: row.tire_id,
    costCenterId: row.cost_center_id,
    costCenterCode: costCenter?.code ?? null,
    costCenterName: costCenter?.name ?? null,
  };
}

/**
 * Hidrata código/nome dos centros via SELECT user-scoped (RLS).
 * Falha silenciosa: despesas seguem com id; labels vazios se sem permissão.
 */
async function loadCostCentersById(
  supabase: SupabaseClient,
  companyId: string,
  costCenterIds: string[],
): Promise<Map<string, CostCenterLookup>> {
  const uniqueIds = Array.from(new Set(costCenterIds.filter(Boolean)));
  const byId = new Map<string, CostCenterLookup>();
  if (uniqueIds.length === 0) return byId;

  const {data, error} = await supabase
    .from('cost_centers')
    .select('id, code, name')
    .eq('company_id', companyId)
    .in('id', uniqueIds)
    .is('deleted_at', null);

  if (error || !data) return byId;

  for (const row of data) {
    byId.set(row.id as string, {
      id: row.id as string,
      code: row.code as string,
      name: row.name as string,
    });
  }
  return byId;
}

async function mapExpenseRowsWithCostCenters(
  supabase: SupabaseClient,
  companyId: string,
  rows: ExpenseRawRow[],
): Promise<OperationalDreExpenseRow[]> {
  const costCentersById = await loadCostCentersById(
    supabase,
    companyId,
    rows
      .map((row) => row.cost_center_id)
      .filter((id): id is string => Boolean(id)),
  );
  return rows.map((row) => mapExpenseRow(row, costCentersById));
}

export interface FetchOperationalDreTripsOptions {
  /** Quando true, restringe a viagens sem `route_id` (grupo "Sem rota"). */
  unassignedRouteOnly?: boolean;
  /** Quando true, restringe a viagens sem `customer_id` (grupo "Sem cliente"). */
  unassignedCustomerOnly?: boolean;
  /** Quando true, restringe a viagens sem `vehicle_id` (grupo "Sem veículo"). */
  unassignedVehicleOnly?: boolean;
  /** Quando true, restringe a viagens sem `driver_id` (grupo "Sem motorista"). */
  unassignedDriverOnly?: boolean;
}

function mapTripRow(row: TripRawRow): OperationalDreTripRow {
  return {
    id: row.id,
    branchId: row.branch_id,
    customerId: row.customer_id,
    routeId: row.route_id,
    vehicleId: row.vehicle_id,
    driverId: row.driver_id,
    contractedFreightValue:
      row.contracted_freight_value !== null
        ? asNumber(row.contracted_freight_value)
        : null,
    actualFreightValue:
      row.actual_freight_value !== null ? asNumber(row.actual_freight_value) : null,
    distanceKm: resolveTripOperationalDistanceKm({
      initialOdometerKm: row.initial_odometer_km,
      finalOdometerKm: row.final_odometer_km,
      plannedDistanceKm: row.planned_distance_km,
    }),
    distanceSource: resolveTripDistanceSource({
      initialOdometerKm: row.initial_odometer_km,
      finalOdometerKm: row.final_odometer_km,
      plannedDistanceKm: row.planned_distance_km,
    }),
    plannedDistanceKm: resolveTripPlannedDistanceKm(row.planned_distance_km),
  };
}

function applyTripFilters<T extends {
  eq: (column: string, value: string) => T;
  is: (column: string, value: null) => T;
  gte: (column: string, value: string) => T;
  lt: (column: string, value: string) => T;
}>(
  query: T,
  filters: OperationalDreFilters,
  options: FetchOperationalDreTripsOptions = {},
): T {
  let next = query;
  if (filters.branchId) next = next.eq('branch_id', filters.branchId);
  if (options.unassignedCustomerOnly) {
    next = next.is('customer_id', null);
  } else if (filters.customerId) {
    next = next.eq('customer_id', filters.customerId);
  }
  if (options.unassignedRouteOnly) {
    next = next.is('route_id', null);
  } else if (filters.routeId) {
    next = next.eq('route_id', filters.routeId);
  }
  if (options.unassignedVehicleOnly) {
    next = next.is('vehicle_id', null);
  } else if (filters.vehicleId) {
    next = next.eq('vehicle_id', filters.vehicleId);
  }
  if (options.unassignedDriverOnly) {
    next = next.is('driver_id', null);
  } else if (filters.driverId) {
    next = next.eq('driver_id', filters.driverId);
  }
  // Audit #15 — datas civis no fuso de negócio → bounds UTC semiabertos [start, end).
  const completedAtBounds = buildCompletedAtPeriodBounds(filters);
  if (completedAtBounds.gte) {
    next = next.gte('completed_at', completedAtBounds.gte);
  }
  if (completedAtBounds.lt) {
    next = next.lt('completed_at', completedAtBounds.lt);
  }
  return next;
}

function postgrestError(error: {message: string; code?: string}): Error {
  return new Error(mapDatabaseError(error));
}

/**
 * Viagens concluídas no escopo dos filtros — mesma fonte (`trips`) e a mesma
 * regra de frete (`getTripFreightValue` no calculator). Select enxuto para
 * agregação (padrão do dashboard operacional).
 *
 * Paginação completa: evita truncamento silencioso PostgREST (max_rows=1000).
 */
export async function fetchOperationalDreTrips(
  supabase: SupabaseClient,
  companyId: string,
  filters: OperationalDreFilters = {},
  options: FetchOperationalDreTripsOptions = {},
): Promise<OperationalDreTripRow[]> {
  const rows = await fetchAllPagedRows<TripRawRow>(
    async (from, to) => {
      let query = supabase
        .from('trips')
        .select(DRE_TRIP_COLUMNS, {count: 'exact'})
        .eq('company_id', companyId)
        .eq('trip_status', 'completed')
        .is('deleted_at', null);

      query = applyTripFilters(query, filters, options);
      return query.order('id', {ascending: true}).range(from, to);
    },
    {mapError: postgrestError},
  );

  return rows.map(mapTripRow);
}

/**
 * Rótulos de rota em uma única query (evita N+1) para o agrupamento agregado.
 */
export async function fetchOperationalDreRouteLabels(
  supabase: SupabaseClient,
  companyId: string,
  routeIds: string[],
): Promise<Map<string, string>> {
  const uniqueIds = Array.from(new Set(routeIds.filter(Boolean)));
  const labels = new Map<string, string>();
  if (uniqueIds.length === 0) return labels;

  const {data, error} = await supabase
    .from('routes')
    .select('id, name, origin, destination')
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .in('id', uniqueIds);

  if (error) {
    throw new Error(mapDatabaseError(error));
  }

  for (const row of data ?? []) {
    labels.set(
      row.id,
      formatOperationalDreRouteLabel({
        origin: row.origin,
        destination: row.destination,
        name: row.name,
      }),
    );
  }

  return labels;
}

/**
 * Rótulos de veículo (placa formatada) em uma única query.
 */
export async function fetchOperationalDreVehicleLabels(
  supabase: SupabaseClient,
  companyId: string,
  vehicleIds: string[],
): Promise<Map<string, string>> {
  const uniqueIds = Array.from(new Set(vehicleIds.filter(Boolean)));
  const labels = new Map<string, string>();
  if (uniqueIds.length === 0) return labels;

  const {data, error} = await supabase
    .from('vehicles')
    .select('id, plate')
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .in('id', uniqueIds);

  if (error) {
    throw new Error(mapDatabaseError(error));
  }

  for (const row of data ?? []) {
    labels.set(row.id, formatPlate(row.plate));
  }

  return labels;
}

/**
 * Rótulos de motorista em uma única query.
 */
export async function fetchOperationalDreDriverLabels(
  supabase: SupabaseClient,
  companyId: string,
  driverIds: string[],
): Promise<Map<string, string>> {
  const uniqueIds = Array.from(new Set(driverIds.filter(Boolean)));
  const labels = new Map<string, string>();
  if (uniqueIds.length === 0) return labels;

  const {data, error} = await supabase
    .from('drivers')
    .select('id, name')
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .in('id', uniqueIds);

  if (error) {
    throw new Error(mapDatabaseError(error));
  }

  for (const row of data ?? []) {
    labels.set(row.id, row.name);
  }

  return labels;
}

/**
 * Detalhe de viagens para expansão lazy — reutiliza filtros/fonte da DRE com
 * joins de veículo, motorista, cliente e rota.
 *
 * Paginação completa: evita truncamento silencioso PostgREST (max_rows=1000).
 */
export async function fetchOperationalDreTripDetails(
  supabase: SupabaseClient,
  companyId: string,
  filters: OperationalDreFilters = {},
  options: FetchOperationalDreTripsOptions = {},
): Promise<OperationalDreTripDetailRow[]> {
  const rows = await fetchAllPagedRows<TripDetailRawRow>(
    async (from, to) => {
      let query = supabase
        .from('trips')
        .select(DRE_TRIP_DETAIL_COLUMNS, {count: 'exact'})
        .eq('company_id', companyId)
        .eq('trip_status', 'completed')
        .is('deleted_at', null)
        .order('completed_at', {ascending: true})
        .order('id', {ascending: true});

      query = applyTripFilters(query, filters, options);
      return query.range(from, to);
    },
    {mapError: postgrestError},
  );

  return rows.map((row) => {
    const vehicle = firstRelation(row.vehicles);
    const driver = firstRelation(row.drivers);
    const customer = firstRelation(row.customers);
    const route = firstRelation(row.routes);
    const customerLabel =
      customer?.trade_name?.trim() ||
      customer?.legal_name?.trim() ||
      row.client_name?.trim() ||
      null;

    return {
      ...mapTripRow(row),
      tripNumber: row.trip_number,
      completedAt: row.completed_at,
      driverId: row.driver_id,
      vehicleLabel: vehicle?.plate ?? null,
      driverLabel: driver?.name ?? null,
      customerLabel,
      routeLabel: route
        ? formatOperationalDreRouteLabel({
            origin: route.origin,
            destination: route.destination,
            name: route.name,
          })
        : null,
    };
  });
}

export interface FetchOperationalDreExpensesOptions {
  filters?: OperationalDreFilters;
  /** Viagens já filtradas (T) — competência `completed_at` + dimensões. */
  tripIds?: string[];
}

/**
 * Custos de viagens canceladas ou excluídas, pela data do lançamento. Voltam sem
 * `tripId`: seguem as mesmas regras do custo sem viagem (filtros e rateio).
 */
async function fetchVoidedTripExpenses(
  supabase: SupabaseClient,
  companyId: string,
  filters: OperationalDreFilters,
  vehicleIds?: string[],
): Promise<ExpenseRawRow[]> {
  // Como no custo sem viagem: com filtro de rota não há como provar o vínculo.
  if (filters.routeId) return [];

  const rows = await fetchAllPagedRows<ExpenseRawRow>(
    async (from, to) => {
      let query = supabase
        .from('financial_entries')
        .select(`${DRE_EXPENSE_COLUMNS}, ${VOIDED_TRIP_JOIN}`, {count: 'exact'})
        .eq('company_id', companyId)
        .eq('entry_type', 'expense')
        .is('deleted_at', null)
        .not('entry_status', 'in', '(cancelled,reversed)')
        .or(VOIDED_TRIP_FILTER, {referencedTable: VOIDED_TRIP_ALIAS});

      if (filters.branchId) query = query.eq('branch_id', filters.branchId);
      if (filters.costCenterId) {
        query = query.eq('cost_center_id', filters.costCenterId);
      }
      if (filters.driverId) query = query.eq('driver_id', filters.driverId);
      if (filters.vehicleId) query = query.eq('vehicle_id', filters.vehicleId);
      if (filters.customerId) query = query.eq('customer_id', filters.customerId);
      if (vehicleIds) query = query.in('vehicle_id', vehicleIds);
      if (filters.dateFrom) query = query.gte('entry_date', filters.dateFrom);
      if (filters.dateTo) query = query.lte('entry_date', filters.dateTo);

      return (await query
        .order('id', {ascending: true})
        .range(from, to)) as unknown as PagedFetchResult<ExpenseRawRow>;
    },
    {mapError: postgrestError},
  );

  return rows.map((row) => ({...row, trip_id: null}));
}

/**
 * Despesas operacionais em `financial_entries` — mesma fonte de
 * combustível/manutenção/pneus (`get_financial_stats`) e contas a pagar.
 *
 * Escopo: `resolveOperationalDreExpenseDimensionFilter`
 * = (trip_id ∈ T) OR (trip_id IS NULL AND predicados AND entry_date),
 * mais os custos de viagens canceladas ou excluídas, tratados como sem viagem.
 *
 * Audit #7 — competência: vinculados seguem T (`completed_at`); órfãos usam
 * `entry_date` só no braço do OR (não na query base).
 *
 * Paginação completa: evita truncamento silencioso PostgREST (max_rows=1000).
 */
export async function fetchOperationalDreExpenses(
  supabase: SupabaseClient,
  companyId: string,
  options: FetchOperationalDreExpensesOptions = {},
): Promise<OperationalDreExpenseRow[]> {
  const filters = options.filters ?? {};
  const tripIds = options.tripIds ?? [];
  const dimensionScope = resolveOperationalDreExpenseDimensionFilter(
    filters,
    tripIds,
  );

  if (dimensionScope.shouldReturnEmpty) {
    return [];
  }

  const rows = await fetchAllPagedRows<ExpenseRawRow>(
    async (from, to) => {
      let query = supabase
        .from('financial_entries')
        .select(DRE_EXPENSE_COLUMNS, {count: 'exact'})
        .eq('company_id', companyId)
        .eq('entry_type', 'expense')
        .is('deleted_at', null)
        .not('entry_status', 'in', '(cancelled,reversed)');

      if (filters.branchId) query = query.eq('branch_id', filters.branchId);
      if (filters.costCenterId) {
        query = query.eq('cost_center_id', filters.costCenterId);
      }

      if (dimensionScope.orFilter) {
        query = query.or(dimensionScope.orFilter);
      }

      return query.order('id', {ascending: true}).range(from, to);
    },
    {mapError: postgrestError},
  );
  const voidedRows = await fetchVoidedTripExpenses(supabase, companyId, filters);

  return mapExpenseRowsWithCostCenters(supabase, companyId, [...rows, ...voidedRows]);
}

/**
 * Viagens concluídas dos veículos no período — base de KM para rateio.
 * Independente do filtro de rota/cliente (denominador do veículo).
 *
 * Paginação completa: evita truncamento silencioso PostgREST (max_rows=1000).
 */
export async function fetchOperationalDreTripsForVehicles(
  supabase: SupabaseClient,
  companyId: string,
  vehicleIds: string[],
  filters: Pick<OperationalDreFilters, 'dateFrom' | 'dateTo' | 'branchId'> = {},
): Promise<OperationalDreTripRow[]> {
  const uniqueIds = Array.from(new Set(vehicleIds.filter(Boolean)));
  if (uniqueIds.length === 0) return [];

  const rows = await fetchAllPagedRows<TripRawRow>(
    async (from, to) => {
      let query = supabase
        .from('trips')
        .select(DRE_TRIP_COLUMNS, {count: 'exact'})
        .eq('company_id', companyId)
        .eq('trip_status', 'completed')
        .is('deleted_at', null)
        .in('vehicle_id', uniqueIds);

      if (filters.branchId) query = query.eq('branch_id', filters.branchId);
      // Audit #15 — mesma conversão civil→UTC de applyTripFilters.
      const completedAtBounds = buildCompletedAtPeriodBounds(filters);
      if (completedAtBounds.gte) {
        query = query.gte('completed_at', completedAtBounds.gte);
      }
      if (completedAtBounds.lt) {
        query = query.lt('completed_at', completedAtBounds.lt);
      }

      return query.order('id', {ascending: true}).range(from, to);
    },
    {mapError: postgrestError},
  );

  return rows.map(mapTripRow);
}

/**
 * Despesas sem `trip_id` vinculadas aos veículos — candidatas ao rateio por KM.
 * Audit #7: órfãs usam competência por `entry_date` (não `completed_at`).
 * Inclui os custos de viagens canceladas ou excluídas desses veículos.
 *
 * Paginação completa: evita truncamento silencioso PostgREST (max_rows=1000).
 */
export async function fetchOperationalDreUnlinkedVehicleExpenses(
  supabase: SupabaseClient,
  companyId: string,
  vehicleIds: string[],
  filters: OperationalDreFilters = {},
): Promise<OperationalDreExpenseRow[]> {
  const uniqueIds = Array.from(new Set(vehicleIds.filter(Boolean)));
  if (uniqueIds.length === 0) return [];

  const rows = await fetchAllPagedRows<ExpenseRawRow>(
    async (from, to) => {
      let query = supabase
        .from('financial_entries')
        .select(DRE_EXPENSE_COLUMNS, {count: 'exact'})
        .eq('company_id', companyId)
        .eq('entry_type', 'expense')
        .is('trip_id', null)
        .is('deleted_at', null)
        .not('entry_status', 'in', '(cancelled,reversed)')
        .in('vehicle_id', uniqueIds);

      if (filters.branchId) query = query.eq('branch_id', filters.branchId);
      if (filters.costCenterId) {
        query = query.eq('cost_center_id', filters.costCenterId);
      }
      if (filters.dateFrom) query = query.gte('entry_date', filters.dateFrom);
      if (filters.dateTo) query = query.lte('entry_date', filters.dateTo);

      return query.order('id', {ascending: true}).range(from, to);
    },
    {mapError: postgrestError},
  );

  // A rota e o cliente não restringem esta base (é o denominador do veículo).
  const voidedRows = await fetchVoidedTripExpenses(
    supabase,
    companyId,
    {
      branchId: filters.branchId,
      costCenterId: filters.costCenterId,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
    },
    uniqueIds,
  );

  return mapExpenseRowsWithCostCenters(supabase, companyId, [...rows, ...voidedRows]);
}
