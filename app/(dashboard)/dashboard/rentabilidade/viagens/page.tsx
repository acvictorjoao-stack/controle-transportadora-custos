import {redirect} from 'next/navigation';

import {ROUTES} from '@/constants/routes/paths';
import {TripProfitabilityPageView} from '@/features/dre/components/trip-profitability-page-view';
import {getOperationalDreFilterOptions, getOperationalDreTripProfitability} from '@/features/dre/loaders';
import {summarizeTripProfitability} from '@/features/dre/services/operational-dre-trip-profitability';
import type {TripProfitabilityPageViewProps} from '@/features/dre/components/trip-profitability-page-view';
import {EMPTY_OPERATIONAL_DRE_FILTER_OPTIONS} from '@/features/dre/utils/empty-state';
import {parseOperationalDreFilters} from '@/features/dre/utils/list-url';
import {currentMonthFilters} from '@/features/organization/dashboard/utils/period';
import {TripFinancingNote} from '@/features/vehicle-financing/components/trip-financing-note';
import {buildTripFinancingColumns} from '@/features/vehicle-financing/model/trip-financing-columns';
import {getTripFinancingCosts} from '@/features/vehicle-financing/queries/financing-cost-queries';
import {getFinancingReadContext} from '@/features/vehicle-financing/server/integration';
import {todayCivilDate} from '@/lib/formatting/date';
import {
  assertCompanyPermission,
  getCurrentCompanyId,
  getServerSupabaseClient,
} from '@/lib/auth/company';

interface TripProfitabilityPageProps {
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

export default async function TripProfitabilityPage({searchParams}: TripProfitabilityPageProps) {
  const supabase = await getServerSupabaseClient();
  const companyId = await getCurrentCompanyId(supabase);

  if (!companyId) {
    redirect(ROUTES.login);
  }

  // Mesma regra das outras telas de rentabilidade: despesas exigem financeiro:read.
  const canRead = await assertCompanyPermission(supabase, companyId, 'financeiro:read');
  if (!canRead) {
    redirect(ROUTES.dashboard);
  }

  const parsed = parseOperationalDreFilters(await searchParams);
  const fallback = currentMonthFilters();
  const filters = {
    ...parsed,
    dateFrom: parsed.dateFrom ?? fallback.dateFrom,
    dateTo: parsed.dateTo ?? fallback.dateTo,
  };

  let props: TripProfitabilityPageViewProps = {
    rows: [],
    summary: summarizeTripProfitability([]),
    costs: {totalOperatingCosts: 0, allocatedOperatingCosts: 0, unattributableOperatingCosts: 0},
    filterOptions: EMPTY_OPERATIONAL_DRE_FILTER_OPTIONS,
    initialFilters: filters,
    error: null,
  };

  try {
    const [data, filterOptions] = await Promise.all([
      getOperationalDreTripProfitability(supabase, companyId, filters),
      getOperationalDreFilterOptions(supabase, companyId).catch(() => EMPTY_OPERATIONAL_DRE_FILTER_OPTIONS),
    ]);
    props = {
      ...props,
      rows: data.rows,
      summary: data.summary,
      costs: data.dre.costs,
      filterOptions,
    };
  } catch (err) {
    props.error = err instanceof Error ? err.message : 'Erro ao carregar a rentabilidade por viagem.';
  }

  // Financiamentos (etapa 6): colunas ao lado das atuais, só com o módulo
  // habilitado e financiamentos:read. Os valores atuais não são recalculados.
  const financing = props.error ? null : await getFinancingReadContext(supabase, companyId);
  if (financing?.canRead && !filters.costCenterId && filters.dateFrom && filters.dateTo && props.rows.length > 0) {
    let byTrip: Map<string, number> | null = null;
    try {
      byTrip = await getTripFinancingCosts(
        supabase,
        companyId,
        {
          dateFrom: filters.dateFrom,
          dateTo: filters.dateTo,
          branchId: filters.branchId,
          customerId: filters.customerId,
          routeId: filters.routeId,
          vehicleId: filters.vehicleId,
          driverId: filters.driverId,
        },
        todayCivilDate(),
      );
    } catch {
      byTrip = null;
    }
    if (byTrip === null) {
      props = {...props, supplementaryNote: <TripFinancingNote failed />};
    } else if (byTrip.size > 0) {
      props = {
        ...props,
        supplementaryColumns: buildTripFinancingColumns(props.rows, byTrip),
        supplementaryNote: <TripFinancingNote />,
      };
    }
  }

  return <TripProfitabilityPageView {...props} />;
}
