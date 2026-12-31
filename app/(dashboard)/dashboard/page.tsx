import {Suspense} from 'react';
import {redirect} from 'next/navigation';

import {BreadcrumbNavigation} from '@/components/layout/breadcrumb/breadcrumb-navigation';
import {ContentContainer} from '@/components/layout/content-container';
import {PageHeader} from '@/components/layout/page-header';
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
import {ExecutiveCascadeChart} from '@/features/organization/dashboard/components/executive-cascade-chart';
import {
  ExecutiveKpiGrid,
  ExecutiveKpiSupplementSlot,
} from '@/features/organization/dashboard/components/executive-kpi-grid';
import {ExecutivePeriodSnapshot} from '@/features/organization/dashboard/components/executive-period-snapshot';
import {ExecutivePriorityAlerts} from '@/features/organization/dashboard/components/executive-priority-alerts';
import {ExecutiveTopHighlight} from '@/features/organization/dashboard/components/executive-top-highlight';
import {OperationalAlertsCard} from '@/features/organization/dashboard/components/operational-alerts-card';
import {QuickAccessCards} from '@/features/organization/dashboard/components/quick-access-cards';
import {TopCustomersCard} from '@/features/organization/dashboard/components/top-customers-card';
import {TopRoutesCard} from '@/features/organization/dashboard/components/top-routes-card';
import {
  getExecutiveDashboardCore,
  getExecutiveDashboardSecondary,
  type ExecutiveDashboardCoreData,
  type ExecutiveDashboardSecondaryData,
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
import {splitDashboardAlerts} from '@/features/organization/dashboard/utils/split-alerts';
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
import {DashboardInterestPerKm} from '@/features/vehicle-financing/components/dashboard-interest-per-km';
import {DashboardResultAfterInterestCard} from '@/features/vehicle-financing/components/dashboard-result-after-interest-card';
import {buildDashboardResultAfterInterest} from '@/features/vehicle-financing/model/dashboard-result';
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

/**
 * Parcelas vencidas ficam sempre no topo (Atenção até 30 dias de atraso,
 * Crítico acima disso), junto com os demais alertas críticos.
 */
function splitAlerts(
  secondary: ExecutiveDashboardSecondaryData | null,
  financing: DashboardFinancingLoad,
  today: string,
) {
  const overdueAlert =
    financing.data?.kind === 'ok'
      ? buildOverdueFinancingAlert(
          financing.data.position.overdue,
          formatCents,
          `${ROUTES.financiamentosParcelas}?aba=vencidas`,
          today,
        )
      : null;
  return splitDashboardAlerts(
    secondary?.alerts ?? [],
    overdueAlert ? [{...overdueAlert, actionLabel: 'Ver parcelas'}] : [],
  );
}

async function PriorityAlerts({
  core,
  secondaryLoad,
  financingLoad,
}: {
  core: ExecutiveDashboardCoreData;
  secondaryLoad: Promise<ExecutiveDashboardSecondaryData>;
  financingLoad: Promise<DashboardFinancingLoad>;
}) {
  const [secondary, financing] = await Promise.all([
    // Se os demais alertas falharem, o de parcelas vencidas ainda aparece.
    secondaryLoad.catch(() => null),
    financingLoad,
  ]);
  const {top} = splitAlerts(secondary, financing, todayCivilDate());
  return <ExecutivePriorityAlerts alerts={top} filters={core.period} />;
}

function resultAfterInterest(core: ExecutiveDashboardCoreData, financing: DashboardFinancingLoad) {
  return buildDashboardResultAfterInterest({
    ...financing,
    operatingProfit: core.kpis.operatingProfit,
    hasOperationalData: hasExecutiveOperationalData(core.kpis),
  });
}

async function ResultAfterInterest({
  core,
  financingLoad,
}: {
  core: ExecutiveDashboardCoreData;
  financingLoad: Promise<DashboardFinancingLoad>;
}) {
  const result = resultAfterInterest(core, await financingLoad);
  // Sem contratos não há card, e a grade volta aos 4 de sempre.
  if (!result) return null;
  return (
    <ExecutiveKpiSupplementSlot>
      <DashboardResultAfterInterestCard result={result} />
    </ExecutiveKpiSupplementSlot>
  );
}

async function InterestPerKm({financingLoad}: {financingLoad: Promise<DashboardFinancingLoad>}) {
  const {data} = await financingLoad;
  return <DashboardInterestPerKm data={data} />;
}

function cascadeBase(core: ExecutiveDashboardCoreData) {
  return {
    revenue: core.kpis.totalRevenue,
    costs: core.kpis.totalCosts,
    profit: core.kpis.operatingProfit ?? 0,
  };
}

/** Cascata até o resultado após juros; sem contratos, termina no lucro. */
async function CascadeAfterInterest({
  core,
  financingLoad,
}: {
  core: ExecutiveDashboardCoreData;
  financingLoad: Promise<DashboardFinancingLoad>;
}) {
  const result = resultAfterInterest(core, await financingLoad);
  const base = cascadeBase(core);
  if (!result) return <ExecutiveCascadeChart {...base} />;
  if (result.valueCents === null || result.chargesCents === null) {
    return <ExecutiveCascadeChart {...base} note={`Juros fora do gráfico: ${result.subtitle}.`} />;
  }
  return (
    <ExecutiveCascadeChart
      {...base}
      after={{charges: result.chargesCents / 100, result: result.valueCents / 100}}
      note={
        result.notes.length > 0
          ? 'Parte dos juros ficou de fora: veja o aviso em "Resultado após juros". Amortização não entra como despesa.'
          : 'Amortização não entra como despesa.'
      }
    />
  );
}

async function ExecutiveSecondaryPanels({
  core,
  secondaryLoad,
  financingLoad,
}: {
  core: ExecutiveDashboardCoreData;
  secondaryLoad: Promise<ExecutiveDashboardSecondaryData>;
  financingLoad: Promise<DashboardFinancingLoad>;
}) {
  const [secondary, financing] = await Promise.all([secondaryLoad, financingLoad]);
  const today = todayCivilDate();
  const {top, rest} = splitAlerts(secondary, financing, today);

  return (
    <>
      <RoutesWithoutLeadTimeAlert
        routes={secondary.routesWithoutLeadTime}
        compact
      />
      <OperationalAlertsCard alerts={rest} filters={core.period} shownAbove={top.length} />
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
      compact
      filters={core.period}
      basePath={ROUTES.dashboard}
      filenameBase={executiveDashboardExportFilenameBase(core.period)}
      payload={buildExecutiveDashboardExportPayload({
        core,
        filterOptions,
        supplement: buildDashboardFinancingExport(
          financing.data,
          financing.failed,
          resultAfterInterest(core, financing),
        ),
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
  // Uma leitura só para a faixa do topo e para os painéis do fim da página.
  const secondaryLoad = getExecutiveDashboardSecondary(supabase, companyId, core);
  // Os componentes tratam a falha; aqui só se evita o aviso de rejeição solta.
  secondaryLoad.catch(() => undefined);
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
      <ContentContainer className="lg:py-6">
        {/* No computador, o caminho já está no cabeçalho do sistema. */}
        <BreadcrumbNavigation
          className="lg:hidden"
          items={[{label: 'Dashboard', href: ROUTES.dashboard}, {label: 'Visão Geral'}]}
        />
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-2">
            <OperationalDreFiltersBar
              options={filterOptions}
              initialFilters={core.period}
              basePath={ROUTES.dashboard}
              showNamedPeriodPresets
              variant="executive"
              heading={
                <PageHeader
                  title="Dashboard Executivo"
                  description={periodLabel ?? 'Indicadores, rankings e alertas para tomada de decisão.'}
                />
              }
              actions={
                financingContext.canRead ? (
                  <Suspense fallback={<Skeleton className="h-8 w-56 rounded-lg" />}>
                    <DashboardExportWithFinancing
                      core={core}
                      filterOptions={filterOptions}
                      financingLoad={financingLoad}
                    />
                  </Suspense>
                ) : (
                  <AnalyticsExportToolbar
                    compact
                    filters={core.period}
                    basePath={ROUTES.dashboard}
                    filenameBase={executiveDashboardExportFilenameBase(core.period)}
                    payload={buildExecutiveDashboardExportPayload({core, filterOptions})}
                  />
                )
              }
            />
            {entitySummary ? (
              <p className="text-xs text-muted-foreground">{entitySummary}</p>
            ) : null}
            <OperationalDreCostsOnlyBanner active={core.kpis.costsOnlyMode} />
          </div>

          <Suspense fallback={null}>
            <PriorityAlerts
              core={core}
              secondaryLoad={secondaryLoad}
              financingLoad={financingLoad}
            />
          </Suspense>

          <Section
            title="Indicadores executivos"
            description="Visão consolidada para tomada de decisão."
          >
            <ExecutiveKpiGrid
              kpis={core.kpis}
              accountsPayableTitle={
                financingContext.canRead ? EXECUTIVE_ACCOUNTS_PAYABLE_TITLE_WITHOUT_FINANCING : undefined
              }
              resultSupplement={
                financingContext.canRead ? (
                  <Suspense
                    fallback={
                      <ExecutiveKpiSupplementSlot>
                        <Skeleton className="h-36 w-full rounded-xl" />
                      </ExecutiveKpiSupplementSlot>
                    }
                  >
                    <ResultAfterInterest core={core} financingLoad={financingLoad} />
                  </Suspense>
                ) : undefined
              }
              kmSupplement={
                financingContext.canRead ? (
                  <Suspense fallback={null}>
                    <InterestPerKm financingLoad={financingLoad} />
                  </Suspense>
                ) : undefined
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
            chart={
              financingContext.canRead ? (
                <Suspense fallback={<ExecutiveCascadeChart {...cascadeBase(core)} />}>
                  <CascadeAfterInterest core={core} financingLoad={financingLoad} />
                </Suspense>
              ) : undefined
            }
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
              core={core}
              secondaryLoad={secondaryLoad}
              financingLoad={financingLoad}
            />
          </Suspense>

          <QuickAccessCards />
        </div>
      </ContentContainer>
    </>
  );
}
