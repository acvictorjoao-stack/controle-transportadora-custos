import type {SupabaseClient} from '@supabase/supabase-js';

import {getOperationalDreBundle} from '@/features/dre/loaders';
import type {
  OperationalDreData,
  OperationalDreFilters,
  OperationalDreRouteGroup,
} from '@/features/dre/types';
import {listRoutesWithoutLeadTime} from '@/features/cadastro-quality/queries';
import type {CadastroQualityRouteItem} from '@/features/cadastro-quality/types';
import {getFinancialDashboardData} from '@/features/financial-dashboard/queries';
import type {FinancialDashboardData} from '@/features/financial-dashboard/types';
import {countOverdueMaintenanceSchedules} from '@/features/maintenance/queries';
import type {MaintenanceStats} from '@/features/maintenance/types';

import {buildOperationalAlerts, type OperationalAlertItem} from '../utils/alerts';
import {
  currentMonthFilters,
  previousPeriodFilters,
} from '../utils/period';
import {
  buildTopCustomers,
  buildTopRoutes,
  type TopCustomerRankingItem,
  type TopRouteRankingItem,
} from '../utils/rankings';

/**
 * Escopo semântico dos cards AP/AR no Dashboard Executivo.
 * Valores vêm do cash-flow company-wide (estoque em aberto), sem filtros
 * operacionais e sem folha — distinto do P&L/DRE do período.
 */
export const EXECUTIVE_OPEN_BALANCE_META = {
  scope: 'company',
  period: 'open_balance',
  includesPayroll: false,
} as const;

export type ExecutiveOpenBalanceMeta = typeof EXECUTIVE_OPEN_BALANCE_META;

/**
 * Audit #22 — manutenção vencida (estado atual) no escopo dimensional do
 * dashboard: company + filial/veículo/motorista; independe do período.
 */
export type ExecutiveMaintenanceAlertData = Pick<MaintenanceStats, 'overdueSchedules'>;

export interface ExecutiveDashboardKpis {
  totalRevenue: number;
  totalCosts: number;
  operatingProfit: number | null;
  operatingMarginPercent: number | null;
  totalKm: number;
  completedTrips: number;
  /** Espelhados de `dre.indicators` — só apresentação; fórmulas permanecem na DRE. */
  costPerKm: number | null;
  revenuePerKm: number | null;
  profitPerKm: number | null;
  revenuePerTrip: number | null;
  accountsPayable: number;
  accountsReceivable: number;
  /** Metadados dos saldos AP/AR (não afetam os valores numéricos). */
  openBalances: ExecutiveOpenBalanceMeta;
  /** Audit #6 — P&L de frete não atribuível com filtro de centro. */
  costsOnlyMode: boolean;
}

export interface ExecutiveDashboardCoreData {
  period: OperationalDreFilters;
  kpis: ExecutiveDashboardKpis;
  topRoutes: TopRouteRankingItem[];
  topCustomers: TopCustomerRankingItem[];
  dre: OperationalDreData;
  byRoute: {groups: OperationalDreRouteGroup[]; filters: OperationalDreFilters};
  financial: FinancialDashboardData;
  maintenance: ExecutiveMaintenanceAlertData;
}

export interface ExecutiveDashboardSecondaryData {
  alerts: OperationalAlertItem[];
  routesWithoutLeadTime: CadastroQualityRouteItem[];
}

export interface ExecutiveDashboardData
  extends ExecutiveDashboardCoreData,
    ExecutiveDashboardSecondaryData {}

/** Monta KPIs executivos: DRE filtrada + AP/AR company-wide (estoque aberto). */
export function buildExecutiveDashboardKpis(
  dre: OperationalDreData,
  financial: FinancialDashboardData,
): ExecutiveDashboardKpis {
  return {
    totalRevenue: dre.revenues.totalRevenue,
    totalCosts: dre.costs.totalOperatingCosts,
    operatingProfit: dre.result.operatingProfit,
    operatingMarginPercent: dre.result.operatingMarginPercent,
    totalKm: dre.indicators.totalKm,
    completedTrips: dre.indicators.tripCount,
    costPerKm: dre.indicators.costPerKm,
    revenuePerKm: dre.indicators.revenuePerKm,
    profitPerKm: dre.indicators.profitPerKm,
    revenuePerTrip: dre.indicators.revenuePerTrip,
    accountsPayable: financial.contasAPagar.total,
    accountsReceivable: financial.contasAReceber.total,
    openBalances: EXECUTIVE_OPEN_BALANCE_META,
    costsOnlyMode: dre.costsOnlyMode,
  };
}

/**
 * Caminho crítico: DRE do período/filtros + financeiro company-wide +
 * manutenção vencida no escopo dimensional dos filtros.
 */
export async function getExecutiveDashboardCore(
  supabase: SupabaseClient,
  companyId: string,
  filters: OperationalDreFilters = currentMonthFilters(),
): Promise<ExecutiveDashboardCoreData> {
  const period = {
    ...filters,
    dateFrom: filters.dateFrom ?? currentMonthFilters().dateFrom,
    dateTo: filters.dateTo ?? currentMonthFilters().dateTo,
  };

  const [bundle, financial, overdueSchedules] = await Promise.all([
    getOperationalDreBundle(supabase, companyId, period),
    getFinancialDashboardData(supabase, companyId),
    countOverdueMaintenanceSchedules(supabase, companyId, period),
  ]);

  return {
    period,
    kpis: buildExecutiveDashboardKpis(bundle.dre, financial),
    topRoutes: buildTopRoutes(bundle.byRoute.groups),
    topCustomers: buildTopCustomers(bundle.byCustomer),
    dre: bundle.dre,
    byRoute: bundle.byRoute,
    financial,
    maintenance: {overdueSchedules},
  };
}

/**
 * Dados secundários: período anterior (alertas comparativos) + qualidade de cadastro.
 */
export async function getExecutiveDashboardSecondary(
  supabase: SupabaseClient,
  companyId: string,
  core: ExecutiveDashboardCoreData,
): Promise<ExecutiveDashboardSecondaryData> {
  const previous = previousPeriodFilters(core.period);

  const [previousBundle, routesWithoutLeadTime] = await Promise.all([
    getOperationalDreBundle(supabase, companyId, previous),
    listRoutesWithoutLeadTime(supabase, companyId).catch(() => []),
  ]);

  const previousCustomers = buildTopCustomers(previousBundle.byCustomer);

  const alerts = buildOperationalAlerts({
    financial: core.financial,
    maintenance: core.maintenance,
    currentRoutes: core.byRoute.groups,
    topCustomers: core.topCustomers,
    previousCustomers,
    routesWithoutLeadTimeCount: routesWithoutLeadTime.length,
  });

  return {
    alerts,
    routesWithoutLeadTime,
  };
}

/**
 * Composição executiva completa — reutiliza loaders DRE / Financial / Maintenance.
 */
export async function getExecutiveDashboardData(
  supabase: SupabaseClient,
  companyId: string,
  filters: OperationalDreFilters = currentMonthFilters(),
): Promise<ExecutiveDashboardData> {
  const core = await getExecutiveDashboardCore(supabase, companyId, filters);
  const secondary = await getExecutiveDashboardSecondary(
    supabase,
    companyId,
    core,
  );
  return {...core, ...secondary};
}

export type {TopCustomerRankingItem, TopRouteRankingItem, OperationalAlertItem};
