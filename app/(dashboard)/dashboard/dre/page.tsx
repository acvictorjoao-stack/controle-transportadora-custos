import {Suspense} from 'react';
import {redirect} from 'next/navigation';

import {PageTemplate} from '@/components/layout/page-template';
import {OperationalDreView} from '@/features/dre/components';
import {
  getOperationalDreBundle,
  getOperationalDreFilterOptions,
} from '@/features/dre/loaders';
import type {
  OperationalDreByRouteData,
  OperationalDreData,
  OperationalDreFilterOptions,
  OperationalDreFilters,
} from '@/features/dre/types';
import {
  EMPTY_OPERATIONAL_DRE,
  EMPTY_OPERATIONAL_DRE_BY_ROUTE,
  EMPTY_OPERATIONAL_DRE_FILTER_OPTIONS,
} from '@/features/dre/utils/empty-state';
import {parseOperationalDreFilters} from '@/features/dre/utils/list-url';
import {
  assertCompanyPermission,
  getCurrentCompanyId,
  getServerSupabaseClient,
} from '@/lib/auth/company';
import {ROUTES} from '@/constants/routes/paths';
import {
  DreFinancingPanel,
  DreFinancingResultLines,
  type DreFinancingState,
} from '@/features/vehicle-financing/components/dre-financing';
import {buildDreFinancingExport} from '@/features/vehicle-financing/model/report-export';
import {getDreFinancing} from '@/features/vehicle-financing/queries/financing-dre-queries';
import type {AnalyticsExportSupplement} from '@/features/analytics-nav/types';
import {getFinancingReadContext} from '@/features/vehicle-financing/server/integration';
import {todayCivilDate} from '@/lib/formatting/date';

interface DashboardDrePageProps {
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

async function DreViewWithFilters({
  companyId,
  dreFilters,
  dreData,
  dreByRoute,
  dreError,
  resultSupplement,
  afterSummary,
  exportSupplement,
}: {
  companyId: string;
  dreFilters: OperationalDreFilters;
  dreData: OperationalDreData;
  dreByRoute: OperationalDreByRouteData;
  dreError: string | null;
  resultSupplement: React.ReactNode;
  afterSummary: React.ReactNode;
  exportSupplement: AnalyticsExportSupplement | null;
}) {
  const supabase = await getServerSupabaseClient();
  let dreFilterOptions: OperationalDreFilterOptions =
    EMPTY_OPERATIONAL_DRE_FILTER_OPTIONS;

  try {
    dreFilterOptions = await getOperationalDreFilterOptions(supabase, companyId);
  } catch {
    // Mantém opções vazias; a DRE principal já carregou.
  }

  return (
    <OperationalDreView
      data={dreData}
      byRoute={dreByRoute}
      filterOptions={dreFilterOptions}
      initialFilters={dreFilters}
      error={dreError}
      resultSupplement={resultSupplement}
      afterSummary={afterSummary}
      exportSupplement={exportSupplement}
    />
  );
}

export default async function DashboardDrePage({
  searchParams,
}: DashboardDrePageProps) {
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
  const dreFilters = parseOperationalDreFilters(params);

  let dreData: OperationalDreData = {
    ...EMPTY_OPERATIONAL_DRE,
    filters: dreFilters,
  };
  let dreByRoute: OperationalDreByRouteData = {
    ...EMPTY_OPERATIONAL_DRE_BY_ROUTE,
    filters: dreFilters,
  };
  let dreError: string | null = null;

  try {
    const bundle = await getOperationalDreBundle(supabase, companyId, dreFilters);
    dreData = bundle.dre;
    dreByRoute = bundle.byRoute;
  } catch (err) {
    dreError =
      err instanceof Error ? err.message : 'Erro ao carregar a DRE Operacional.';
  }

  // Financiamentos (etapa 7): linhas abaixo do Lucro Operacional, só com o
  // módulo habilitado, financiamentos:read e contratos. O DRE acima não é
  // recalculado; sem isso, a tela fica exatamente como hoje.
  let financingState: DreFinancingState = {kind: 'none'};
  const financing = dreError ? null : await getFinancingReadContext(supabase, companyId);
  if (financing?.canRead) {
    try {
      financingState = await getDreFinancing(supabase, companyId, dreFilters, todayCivilDate());
    } catch {
      financingState = {kind: 'error'};
    }
  }
  const resultSupplement =
    financingState.kind === 'none' ? null : (
      <DreFinancingResultLines
        state={financingState}
        operatingProfit={dreData.costsOnlyMode ? null : (dreData.result.operatingProfit ?? null)}
      />
    );
  const afterSummary = financingState.kind === 'ok' ? <DreFinancingPanel state={financingState} /> : null;
  // Etapa 8: as mesmas linhas e informações na exportação Excel/PDF.
  const exportSupplement = buildDreFinancingExport(
    financingState,
    dreData.costsOnlyMode ? null : (dreData.result.operatingProfit ?? null),
  );

  return (
    <PageTemplate
      title="DRE Operacional"
      description="Receitas, custos, indicadores e análise por rota."
      breadcrumbItems={[
        {label: 'Dashboard', href: ROUTES.dashboard},
        {label: 'DRE'},
      ]}
    >
      <Suspense
        fallback={
          <OperationalDreView
            data={dreData}
            byRoute={dreByRoute}
            filterOptions={EMPTY_OPERATIONAL_DRE_FILTER_OPTIONS}
            initialFilters={dreFilters}
            error={dreError}
            resultSupplement={resultSupplement}
            afterSummary={afterSummary}
            exportSupplement={exportSupplement}
          />
        }
      >
        <DreViewWithFilters
          companyId={companyId}
          dreFilters={dreFilters}
          dreData={dreData}
          dreByRoute={dreByRoute}
          dreError={dreError}
          resultSupplement={resultSupplement}
          afterSummary={afterSummary}
          exportSupplement={exportSupplement}
        />
      </Suspense>
    </PageTemplate>
  );
}
