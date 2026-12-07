import {Suspense} from 'react';
import {redirect} from 'next/navigation';

import {PageTemplate} from '@/components/layout/page-template';
import {Section} from '@/components/layout/section';
import {Skeleton} from '@/components/ui/skeleton';
import {ROUTES} from '@/constants/routes/paths';
import {AnalyticsExportToolbar} from '@/features/analytics-nav/components/analytics-export-toolbar';
import {RoutesWithoutLeadTimeAlert} from '@/features/cadastro-quality/components';
import {OperationalDreFiltersBar} from '@/features/dre/components';
import {OperationalDreCostsOnlyBanner} from '@/features/dre/components/operational-dre-costs-only-banner';
import {
  getOperationalDreFilterOptions,
} from '@/features/dre/loaders';
import type {OperationalDreFilterOptions} from '@/features/dre/types';
import {EMPTY_OPERATIONAL_DRE_FILTER_OPTIONS} from '@/features/dre/utils/empty-state';
import {ExecutiveKpiGrid} from '@/features/organization/dashboard/components/executive-kpi-grid';
import {ExecutivePeriodSnapshot} from '@/features/organization/dashboard/components/executive-period-snapshot';
import {ExecutiveTopHighlight} from '@/features/organization/dashboard/components/executive-top-highlight';
import {OperationalAlertsCard} from '@/features/organization/dashboard/components/operational-alerts-card';
import {QuickAccessCards} from '@/features/organization/dashboard/components/quick-access-cards';
import {TopCustomersCard} from '@/features/organization/dashboard/components/top-customers-card';
import {TopRoutesCard} from '@/features/organization/dashboard/components/top-routes-card';
import {
  getExecutiveDashboardCore,
  getExecutiveDashboardSecondary,
  type ExecutiveDashboardCoreData,
} from '@/features/organization/dashboard/loaders/executive-dashboard-loader';
import {
  buildExecutiveDashboardExportPayload,
  executiveDashboardExportFilenameBase,
} from '@/features/organization/dashboard/utils/export-payload';
import {
  formatEntityFilterSummary,
  formatPeriodRangeLabel,
  resolveExecutiveDashboardFilters,
  type ExecutiveDashboardSearchParams,
} from '@/features/organization/dashboard/utils/period';
import {hasExecutiveOperationalData} from '@/features/organization/dashboard/utils/executive-kpi-display';
import {getCurrentCompanyProfile, needsOnboarding} from '@/features/organization/companies/queries';
import {listBranches} from '@/features/organization/branches/queries';
import {OnboardingWizard} from '@/features/organization/onboarding/components';
import {
  getCurrentCompanyId,
  getServerSupabaseClient,
} from '@/lib/auth/company';
import type {SupabaseClient} from '@supabase/supabase-js';
import {DashboardFinancingCard} from '@/features/vehicle-financing/components/dashboard-financing-card';
import {buildOverdueFinancingAlert} from '@/features/vehicle-financing/model/dre-financing';
import {formatCents} from '@/features/vehicle-financing/model/format';
import {
  buildDashboardFinancingExport,
  EXECUTIVE_ACCOUNTS_PAYABLE_TITLE_WITHOUT_FINANCING,
} from '@/features/vehicle-financing/model/report-export';
import {
  getDashboardFinancing,
  type DashboardFinancingResult,
} from '@/features/vehicle-financing/queries/financing-dre-queries';
import {getFinancingReadContext} from '@/features/vehicle-financing/server/integration';
import {todayCivilDate} from '@/lib/formatting/date';

interface DashboardPageProps {
  searchParams: Promise<ExecutiveDashboardSearchParams>;
}

function RankingsSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <Skeleton className="h-64 rounded-xl" />
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}

function AlertsSkeleton() {
  return <Skeleton className="h-40 w-full rounded-xl" />;
}

type DashboardFinancingLoad = {data: DashboardFinancingResult | null; failed: boolean};

const NO_DASHBOARD_FINANCING: DashboardFinancingLoad = {data: null, failed: false};

/**
 * Financiamentos (etapa 7): card e alerta só com o módulo habilitado,
 * financiamentos:read e contratos. Os indicadores atuais não mudam.
 * Etapa 8: a mesma leitura alimenta o card e a exportação (uma vez só).
 */
async function loadDashboardFinancing(
  supabase: SupabaseClient,
  companyId: string,
  core: ExecutiveDashboardCoreData,
): Promise<DashboardFinancingLoad> {
  try {
    const data = await getDashboardFinancing(
      supabase,
      companyId,
      core.period,
      {totalCosts: core.kpis.totalCosts, totalKm: core.kpis.totalKm},
      todayCivilDate(),
    );
    return {data, failed: false};
  } catch {
    return {data: null, failed: true};
  }
}

async function ExecutiveSecondaryPanels({
  companyId,
  core,
  financingLoad,
}: {
  companyId: string;
  core: ExecutiveDashboardCoreData;
  financingLoad: Promise<DashboardFinancingLoad>;
}) {
  const supabase = await getServerSupabaseClient();
  const [secondary, financing] = await Promise.all([
    getExecutiveDashboardSecondary(supabase, companyId, core),
    financingLoad,
  ]);
  const today = todayCivilDate();
  const financingAlert =
    financing.data?.kind === 'ok'
      ? buildOverdueFinancingAlert(
          financing.data.position.overdue,
          formatCents,
          `${ROUTES.financiamentosParcelas}?aba=vencidas`,
          today,
        )
      : null;
  const alerts = financingAlert ? [financingAlert, ...secondary.alerts] : secondary.alerts;

  return (
    <>
      <RoutesWithoutLeadTimeAlert
        routes={secondary.routesWithoutLeadTime}
        compact
      />
      <OperationalAlertsCard alerts={alerts} filters={core.period} />
      <DashboardFinancingCard data={financing.data} failed={financing.failed} today={today} />
    </>
  );
}

/**
 * Exportação com financiamento (etapa 8): espera a mesma leitura do card, para
 * que o arquivo nunca saia sem os financiamentos de quem tem acesso a eles.
 */
async function DashboardExportWithFinancing({
  core,
  filterOptions,
  financingLoad,
}: {
  core: ExecutiveDashboardCoreData;
  filterOptions: OperationalDreFilterOptions;
  financingLoad: Promise<DashboardFinancingLoad>;
}) {
  const financing = await financingLoad;
  return (
    <AnalyticsExportToolbar
      className="border-0 bg-transparent p-0"
      filters={core.period}
      basePath={ROUTES.dashboard}
      filenameBase={executiveDashboardExportFilenameBase(core.period)}
      payload={buildExecutiveDashboardExportPayload({
        core,
        filterOptions,
        supplement: buildDashboardFinancingExport(financing.data, financing.failed),
        accountsPayableTitle: EXECUTIVE_ACCOUNTS_PAYABLE_TITLE_WITHOUT_FINANCING,
      })}
    />
  );
}

export default async function DashboardPage({searchParams}: DashboardPageProps) {
  const supabase = await getServerSupabaseClient();
  const companyId = await getCurrentCompanyId(supabase);

  if (!companyId) {
    redirect(ROUTES.login);
  }

  const params = await searchParams;
  const filters = resolveExecutiveDashboardFilters(params);
  const periodLabel = formatPeriodRangeLabel(filters);

  const [company, core, filterOptions, financingContext] = await Promise.all([
    getCurrentCompanyProfile(supabase, companyId),
    getExecutiveDashboardCore(supabase, companyId, filters),
    getOperationalDreFilterOptions(supabase, companyId).catch(
      (): OperationalDreFilterOptions => EMPTY_OPERATIONAL_DRE_FILTER_OPTIONS,
    ),
    getFinancingReadContext(supabase, companyId),
  ]);
  // Sem módulo habilitado ou sem financiamentos:read: nada é lido e a
  // exportação é a de sempre, sem espera.
  const financingLoad = financingContext.canRead
    ? loadDashboardFinancing(supabase, companyId, core)
    : Promise.resolve(NO_DASHBOARD_FINANCING);
  const showOnboarding = company ? needsOnboarding(company) : false;
  const branches = showOnboarding
    ? await listBranches(supabase, {companyId})
    : null;
  const entitySummary = formatEntityFilterSummary(core.period, filterOptions);
  const hasOperationalData = hasExecutiveOperationalData(core.kpis);

  return (
    <>
      {showOnboarding && company && branches && (
        <OnboardingWizard company={company} branches={branches} />
      )}
      <PageTemplate
        title="Dashboard Executivo"
        description={
          periodLabel
            ? `Indicadores, rankings e alertas · ${periodLabel}`
            : 'Indicadores, rankings e alertas para tomada de decisão.'
        }
        breadcrumbItems={[
          {label: 'Dashboard', href: ROUTES.dashboard},
          {label: 'Visão Geral'},
        ]}
        actions={
          financingContext.canRead ? (
            <Suspense fallback={<Skeleton className="h-8 w-72 rounded-md" />}>
              <DashboardExportWithFinancing
                core={core}
                filterOptions={filterOptions}
                financingLoad={financingLoad}
              />
            </Suspense>
          ) : (
            <AnalyticsExportToolbar
              className="border-0 bg-transparent p-0"
              filters={core.period}
              basePath={ROUTES.dashboard}
              filenameBase={executiveDashboardExportFilenameBase(core.period)}
              payload={buildExecutiveDashboardExportPayload({core, filterOptions})}
            />
          )
        }
      >
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-2">
            <OperationalDreFiltersBar
              options={filterOptions}
              initialFilters={core.period}
              basePath={ROUTES.dashboard}
              showNamedPeriodPresets
              variant="executive"
            />
            {entitySummary ? (
              <p className="text-xs text-muted-foreground">{entitySummary}</p>
            ) : null}
            <OperationalDreCostsOnlyBanner active={core.kpis.costsOnlyMode} />
          </div>

          <Section
            title="Indicadores executivos"
            description="Visão consolidada para tomada de decisão."
          >
            <ExecutiveKpiGrid
              kpis={core.kpis}
              accountsPayableTitle={
                financingContext.canRead ? EXECUTIVE_ACCOUNTS_PAYABLE_TITLE_WITHOUT_FINANCING : undefined
              }
            />
          </Section>

          <ExecutivePeriodSnapshot
            revenue={core.kpis.totalRevenue}
            costs={core.kpis.totalCosts}
            profit={core.kpis.operatingProfit}
            marginPercent={core.kpis.operatingMarginPercent}
            costsOnlyMode={core.kpis.costsOnlyMode}
            hasOperationalData={hasOperationalData}
          />

          <ExecutiveTopHighlight
            route={core.topRoutes[0] ?? null}
            filters={core.period}
          />

          <Section
            title="Top Rankings"
            description="Melhores resultados do período."
          >
            <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
              <TopRoutesCard routes={core.topRoutes} filters={core.period} />
              <TopCustomersCard
                customers={core.topCustomers}
                filters={core.period}
              />
            </div>
          </Section>

          <Suspense
            fallback={
              <>
                <AlertsSkeleton />
                <RankingsSkeleton />
              </>
            }
          >
            <ExecutiveSecondaryPanels
              companyId={companyId}
              core={core}
              financingLoad={financingLoad}
            />
          </Suspense>

          <QuickAccessCards />
        </div>
      </PageTemplate>
    </>
  );
}
