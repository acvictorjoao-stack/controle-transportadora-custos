import {redirect} from 'next/navigation';

import {VehicleProfitabilityPageView} from '@/features/dre/components/vehicle-profitability-page-view';
import type {VehicleBarChartPoint} from '@/features/dre/components/vehicle-profitability-dashboard';
import type {PeriodChartPoint} from '@/features/dre/components/revenue-cost-profit-chart';
import {getVehicleProfitabilityDashboardData} from '@/features/dre/loaders/vehicle-profitability-dashboard-loader';
import type {
  OperationalDreByVehicleData,
  OperationalDreCustomerGroup,
  OperationalDreData,
  OperationalDreDriverGroup,
  OperationalDreFilterOptions,
  OperationalDreRouteGroup,
} from '@/features/dre/types';
import {
  EMPTY_OPERATIONAL_DRE,
  EMPTY_OPERATIONAL_DRE_BY_VEHICLE,
  EMPTY_OPERATIONAL_DRE_FILTER_OPTIONS,
} from '@/features/dre/utils/empty-state';
import {parseOperationalDreFilters} from '@/features/dre/utils/list-url';
import type {PeriodDelta} from '@/features/dre/utils/period-comparison';
import type {
  VehicleHighlightItem,
  VehicleRankingRow,
} from '@/features/organization/dashboard/utils/rankings';
import {
  assertCompanyPermission,
  getCurrentCompanyId,
  getServerSupabaseClient,
} from '@/lib/auth/company';
import {ROUTES} from '@/constants/routes/paths';
import {FinancingProfitabilityPanel} from '@/features/vehicle-financing/components/financing-profitability-panel';
import {
  getVehicleProfitabilityFinancing,
  type ProfitabilityFinancingColumns,
} from '@/features/vehicle-financing/queries/financing-cost-queries';
import {
  buildProfitabilityFinancingExport,
  type ProfitabilityFinancingExportState,
} from '@/features/vehicle-financing/model/report-export';
import {getFinancingReadContext} from '@/features/vehicle-financing/server/integration';
import {todayCivilDate} from '@/lib/formatting/date';

interface VehicleProfitabilityPageProps {
  searchParams: Promise<{
    empresa?: string;
    filial?: string;
    cliente?: string;
    rota?: string;
    veiculo?: string;
    motorista?: string;
    centro?: string;
    de?: string;
    ate?: string;
    periodo?: string;
  }>;
}

const EMPTY_HIGHLIGHTS: {
  highestRevenue: VehicleHighlightItem | null;
  highestProfit: VehicleHighlightItem | null;
  highestCost: VehicleHighlightItem | null;
  lowestProfitability: VehicleHighlightItem | null;
} = {
  highestRevenue: null,
  highestProfit: null,
  highestCost: null,
  lowestProfitability: null,
};

export default async function VehicleProfitabilityPage({
  searchParams,
}: VehicleProfitabilityPageProps) {
  const supabase = await getServerSupabaseClient();
  const companyId = await getCurrentCompanyId(supabase);

  if (!companyId) {
    redirect(ROUTES.login);
  }

  const canRead = await assertCompanyPermission(
    supabase,
    companyId,
    'financeiro:read',
  );
  if (!canRead) {
    redirect(ROUTES.dashboard);
  }

  const params = await searchParams;
  const filters = parseOperationalDreFilters(params);

  let dre: OperationalDreData = {...EMPTY_OPERATIONAL_DRE, filters};
  let byVehicle: OperationalDreByVehicleData = {
    ...EMPTY_OPERATIONAL_DRE_BY_VEHICLE,
    filters,
  };
  let byCustomerGroups: OperationalDreCustomerGroup[] = [];
  let byRouteGroups: OperationalDreRouteGroup[] = [];
  let byDriverGroups: OperationalDreDriverGroup[] = [];
  let filterOptions: OperationalDreFilterOptions =
    EMPTY_OPERATIONAL_DRE_FILTER_OPTIONS;
  let chartPoints: PeriodChartPoint[] = [];
  let revenueByVehiclePoints: VehicleBarChartPoint[] = [];
  let costByVehiclePoints: VehicleBarChartPoint[] = [];
  let profitByVehiclePoints: VehicleBarChartPoint[] = [];
  let rankingRows: VehicleRankingRow[] = [];
  let highlights = EMPTY_HIGHLIGHTS;
  let comparisons: Array<[string, PeriodDelta]> = [];
  let error: string | null = null;
  let period = filters;

  try {
    const data = await getVehicleProfitabilityDashboardData(
      supabase,
      companyId,
      filters,
    );
    dre = data.dre;
    byVehicle = data.byVehicle;
    byCustomerGroups = data.byCustomerGroups;
    byRouteGroups = data.byRouteGroups;
    byDriverGroups = data.byDriverGroups;
    filterOptions = data.filterOptions;
    chartPoints = data.chartPoints;
    revenueByVehiclePoints = data.revenueByVehiclePoints;
    costByVehiclePoints = data.costByVehiclePoints;
    profitByVehiclePoints = data.profitByVehiclePoints;
    rankingRows = data.rankingRows;
    highlights = data.highlights;
    comparisons = data.comparisons;
    period = data.period;
  } catch (err) {
    error =
      err instanceof Error
        ? err.message
        : 'Erro ao carregar a rentabilidade por veículo.';
  }

  // Financiamentos (etapa 6): colunas novas, só com o módulo habilitado e
  // financiamentos:read. Os valores acima não são recalculados.
  let financingPanel: React.ReactNode = null;
  let financingExport: ProfitabilityFinancingExportState | null = null;
  const financing = error ? null : await getFinancingReadContext(supabase, companyId);
  if (financing?.canRead && period.dateFrom && period.dateTo) {
    if (period.costCenterId) {
      financingPanel = <FinancingProfitabilityPanel key="financing-panel" data={null} costCenterFilter />;
      financingExport = {kind: 'cost-center'};
    } else {
      let columns: ProfitabilityFinancingColumns | null = null;
      try {
        columns = await getVehicleProfitabilityFinancing(
          supabase,
          companyId,
          {
            dateFrom: period.dateFrom,
            dateTo: period.dateTo,
            branchId: period.branchId,
            customerId: period.customerId,
            routeId: period.routeId,
            vehicleId: period.vehicleId,
            driverId: period.driverId,
          },
          byVehicle.groups
            .filter((g) => g.vehicle.id)
            .map((g) => ({
              vehicleId: g.vehicle.id!,
              label: g.vehicle.label,
              revenue: g.totalRevenue,
              totalCost: g.totalCost,
              operationalProfit: g.totalProfit,
              totalKm: g.totalKm,
            })),
          todayCivilDate(),
        );
      } catch {
        columns = null;
      }
      // key: o painel vem do servidor e chega ao lado do dashboard como filho de lista (aviso do React).
      financingPanel = columns ? (
        <FinancingProfitabilityPanel key="financing-panel" data={columns} />
      ) : (
        <FinancingProfitabilityPanel
          key="financing-panel"
          data={null}
          error="Não foi possível carregar o custo dos financiamentos. Os valores da análise acima não foram afetados."
        />
      );
      financingExport = columns ? {kind: 'ok', data: columns} : {kind: 'error'};
    }
  }

  return (
    <VehicleProfitabilityPageView
      dre={dre}
      byVehicle={byVehicle}
      byCustomerGroups={byCustomerGroups}
      byRouteGroups={byRouteGroups}
      byDriverGroups={byDriverGroups}
      filterOptions={filterOptions}
      initialFilters={period}
      chartPoints={chartPoints}
      revenueByVehiclePoints={revenueByVehiclePoints}
      costByVehiclePoints={costByVehiclePoints}
      profitByVehiclePoints={profitByVehiclePoints}
      rankingRows={rankingRows}
      highlights={highlights}
      comparisons={comparisons}
      error={error}
      extraContent={financingPanel}
      exportSupplement={buildProfitabilityFinancingExport(financingExport)}
    />
  );
}
