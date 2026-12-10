export interface OperationalDreFilters {
  /** Unidade operacional (filial) — query `empresa` / `filial`. */
  branchId?: string;
  customerId?: string;
  routeId?: string;
  vehicleId?: string;
  /** Motorista — query `motorista`; restringe viagens e despesas do escopo. */
  driverId?: string;
  costCenterId?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface OperationalDreFilterOptions {
  branches: {id: string; name: string; code: string}[];
  customers: {id: string; name: string}[];
  routes: {id: string; name: string; code: string | null}[];
  vehicles: {id: string; label: string}[];
  drivers: {id: string; name: string}[];
  costCenters: {id: string; name: string; code: string}[];
}

export interface OperationalDreRevenues {
  freightRevenue: number;
  totalRevenue: number;
}

export interface OperationalDreCosts {
  /** Despesas da aba "Despesas" da viagem (origem trip_expense, Fase 1). */
  tripExpenses: number;
  fuel: number;
  maintenance: number;
  tires: number;
  financial: number;
  accountsPayable: number;
  other: number;
  totalOperatingCosts: number;
  /**
   * Parcela do total que possui vínculo direto com viagem ou rateio por KM
   * (Audit #12). Ranking de rentabilidade usa apenas este valor.
   */
  allocatedOperatingCosts: number;
  /**
   * Parcela sem vínculo operacional atribuível (ex.: folha sem veículo/viagem).
   * Audit #12 — explícito; não entra no ranking.
   */
  unattributableOperatingCosts: number;
}

export interface OperationalDreResult {
  /**
   * Null quando não há P&L comparável (sem receita ou modo só custos /
   * filtro de centro de custo — Audit #6).
   */
  operatingProfit: number | null;
  /** Null quando não há receita no período (sem base para margem). */
  operatingMarginPercent: number | null;
}

export interface OperationalDreIndicators {
  revenuePerKm: number | null;
  costPerKm: number | null;
  profitPerKm: number | null;
  revenuePerTrip: number | null;
  costPerTrip: number | null;
  profitPerTrip: number | null;
  tripCount: number;
  totalKm: number;
  customersServed: number;
  routesUsed: number;
  vehiclesUsed: number;
  /**
   * Fase 2.2.4 — de onde veio o KM das viagens (qualidade do custo/KM e do
   * rateio). Ausente quando as viagens não trazem a origem (fixtures antigas).
   */
  kmQuality?: OperationalDreKmQuality;
}

export interface OperationalDreKmQuality {
  odometer: number;
  planned: number;
  none: number;
}

export type OperationalDreAnalyticalCategory =
  | 'receita'
  | 'despesas_viagem'
  | 'combustivel'
  | 'manutencao'
  | 'pneus'
  | 'financeiro'
  | 'contas_operacionais'
  | 'outros'
  | 'lucro';

export interface OperationalDreAnalyticalRow {
  category: OperationalDreAnalyticalCategory;
  label: string;
  value: number;
  percentOfRevenue: number | null;
}

export interface OperationalDreData {
  revenues: OperationalDreRevenues;
  costs: OperationalDreCosts;
  result: OperationalDreResult;
  indicators: OperationalDreIndicators;
  analyticalTable: OperationalDreAnalyticalRow[];
  /** Custos agregados por centro organizacional (OPERACIONAL, RH, …). */
  costCenterBreakdown: OperationalDreCostCenterBreakdown;
  /**
   * True quando `costCenterId` está ativo: receita/frete e lucro/margem
   * não são atribuíveis (Audit #6 — modo só custos).
   */
  costsOnlyMode: boolean;
  filters: OperationalDreFilters;
}

/** Linha bruta de viagem concluída usada pelo calculator (sem I/O). */
export interface OperationalDreTripRow {
  id: string;
  branchId: string | null;
  customerId: string | null;
  routeId: string | null;
  vehicleId: string | null;
  driverId: string | null;
  contractedFreightValue: number | null;
  actualFreightValue: number | null;
  /**
   * KM real (odômetro final − inicial; `resolveTripOperationalDistanceKm`).
   * 0 quando a viagem não tem leitura válida — o KM planejado NÃO entra.
   */
  distanceKm: number;
  /** Situação do KM: real (odômetro), só planejado ou nenhum. Ausente em fixtures antigas. */
  distanceSource?: 'odometer' | 'planned' | 'none';
  /** KM planejado da rota, só como referência (nunca entra em custo/KM nem rateio). */
  plannedDistanceKm?: number | null;
}

/** Linha bruta de despesa financeira usada pelo calculator (sem I/O). */
export interface OperationalDreExpenseRow {
  id: string;
  amount: number;
  branchId: string | null;
  customerId: string | null;
  tripId: string | null;
  vehicleId: string | null;
  /** Vínculo direto no ledger (ex.: combustível); folha permanece null. */
  driverId: string | null;
  sourceModule: string | null;
  categorySlug: string | null;
  fuelRecordId: string | null;
  maintenanceRecordId: string | null;
  tireId: string | null;
  costCenterId: string | null;
  costCenterCode: string | null;
  costCenterName: string | null;
}

export interface OperationalDreCostCenterRow {
  costCenterId: string | null;
  code: string;
  name: string;
  value: number;
  percent: number | null;
}

export interface OperationalDreCostCenterBreakdown {
  byCode: Record<string, number>;
  ranking: OperationalDreCostCenterRow[];
  total: number;
}

export type OperationalDreCostBucket =
  | 'tripExpenses'
  | 'fuel'
  | 'maintenance'
  | 'tires'
  | 'financial'
  | 'accountsPayable'
  | 'other';

/**
 * Dimensão agrupadora da análise expansível.
 * Novos agrupamentos (cliente, veículo, …) reutilizam o mesmo contrato.
 */
export type OperationalDreGroupDimension =
  | 'route'
  | 'customer'
  | 'vehicle'
  | 'driver'
  | 'cost_center';

/** Métricas de uma viagem dentro de um grupo analítico. */
export interface OperationalDreTripMetrics {
  id: string;
  date: string | null;
  tripNumber: string;
  vehicleLabel: string | null;
  driverLabel: string | null;
  customerLabel: string | null;
  distanceKm: number;
  revenue: number;
  cost: number;
  /** Null no modo só custos (centro de custo — Audit #6). */
  profit: number | null;
  marginPercent: number | null;
}

/**
 * Grupo analítico genérico (rota, cliente, veículo, …).
 * `trips` inicia vazio no load agregado e é preenchido no lazy load.
 */
export interface OperationalDreDimensionGroup {
  dimensionKey: string;
  dimensionType: OperationalDreGroupDimension;
  label: string;
  tripCount: number;
  totalRevenue: number;
  totalCost: number;
  /** Null no modo só custos (centro de custo — Audit #6). */
  totalProfit: number | null;
  marginPercent: number | null;
  totalKm: number;
  costPerKm: number | null;
  revenuePerKm: number | null;
  trips: OperationalDreTripMetrics[];
}

/** Alias tipado do agrupamento por rota (RC 26.9). */
export interface OperationalDreRouteGroup extends OperationalDreDimensionGroup {
  dimensionType: 'route';
  route: {
    id: string | null;
    label: string;
  };
}

export interface OperationalDreByRouteData {
  groups: OperationalDreRouteGroup[];
  filters: OperationalDreFilters;
}

/** Alias tipado do agrupamento por cliente (RC 27.4). */
export interface OperationalDreCustomerGroup extends OperationalDreDimensionGroup {
  dimensionType: 'customer';
  customer: {
    id: string | null;
    label: string;
  };
}

export interface OperationalDreByCustomerData {
  groups: OperationalDreCustomerGroup[];
  filters: OperationalDreFilters;
}

/** Alias tipado do agrupamento por veículo (RC 27.4.1). */
export interface OperationalDreVehicleGroup extends OperationalDreDimensionGroup {
  dimensionType: 'vehicle';
  vehicle: {
    id: string | null;
    label: string;
  };
}

export interface OperationalDreByVehicleData {
  groups: OperationalDreVehicleGroup[];
  filters: OperationalDreFilters;
}

/** Alias tipado do agrupamento por motorista. */
export interface OperationalDreDriverGroup extends OperationalDreDimensionGroup {
  dimensionType: 'driver';
  driver: {
    id: string | null;
    label: string;
  };
}

export interface OperationalDreByDriverData {
  groups: OperationalDreDriverGroup[];
  filters: OperationalDreFilters;
}

/** Linha enriquecida para detalhe de viagem (lazy load). */
export interface OperationalDreTripDetailRow extends OperationalDreTripRow {
  tripNumber: string;
  completedAt: string | null;
  vehicleLabel: string | null;
  driverLabel: string | null;
  customerLabel: string | null;
  routeLabel: string | null;
}
