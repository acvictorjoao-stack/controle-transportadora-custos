'use client';

import * as React from 'react';

import {DataTable} from '@/components/data-display/data-table';
import {STAT_CARD_GRID_CLASS, StatCard} from '@/components/data-display/stat-card';
import {TableContainer} from '@/components/data-display/table-container';
import {Section} from '@/components/layout/section';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {
  AnalyticsShell,
  buildContextualAnalyticsBreadcrumbs,
  buildCrossNavHref,
  buildRankingExportPayload,
  buildRelatedInsights,
} from '@/features/analytics-nav';
import {ROUTES} from '@/constants/routes/paths';
import {formatCurrencyBr, formatPercent} from '@/features/financial/utils/financial-format';
import {
  formatMarginStatus,
  type MarginStatus,
} from '@/features/organization/dashboard/utils/margin-status';
import type {
  CustomerRankingRow,
  TopCustomerRankingItem,
} from '@/features/organization/dashboard/utils/rankings';
import type {BreadcrumbItem} from '@/types/global/navigation';
import {cn} from '@/lib/utils';
import {consolidatedRankingMarginPercent} from '@/features/dre/utils/consolidated-ranking-margin';

import type {
  OperationalDreByCustomerData,
  OperationalDreCustomerGroup,
  OperationalDreData,
  OperationalDreDriverGroup,
  OperationalDreFilterOptions,
  OperationalDreFilters,
  OperationalDreRouteGroup,
  OperationalDreTripMetrics,
  OperationalDreVehicleGroup,
} from '../types';
import type {PeriodDelta} from '../utils/period-comparison';
import {
  formatCompactDeltaPercent,
  isFavorableDelta,
} from '../utils/period-comparison';
import {CustomerSideRankingCard} from './customer-side-ranking-card';
import type {PeriodChartPoint} from './revenue-cost-profit-chart';
import {OperationalDreCompetenceDisclaimer} from './operational-dre-competence-disclaimer';
import {OperationalDreCostAllocationDisclaimer} from './operational-dre-cost-allocation-disclaimer';
import {OperationalDreCostsOnlyBanner} from './operational-dre-costs-only-banner';
import {ProfitabilityDataNotes} from './profitability-data-notes';
import {resolveAttributedCostsCard} from '../utils/ranking-coverage';
import {OperationalDreCustomerCosts} from './operational-dre-customer-costs';
import {OperationalDreFiltersBar} from './operational-dre-filters';
import dynamic from 'next/dynamic';
import {Skeleton} from '@/components/ui/skeleton';

const DimensionBarChart = dynamic(
  () => import('./dimension-bar-chart').then((m) => m.DimensionBarChart),
  {loading: () => <Skeleton className="h-56 w-full rounded-xl" />},
);
const RevenueCostProfitChart = dynamic(
  () =>
    import('./revenue-cost-profit-chart').then((m) => m.RevenueCostProfitChart),
  {loading: () => <Skeleton className="h-64 w-full rounded-xl" />},
);

export interface CustomerBarChartPoint {
  key: string;
  label: string;
  /** Null no modo só custos (Audit #6). */
  value: number | null;
}

export interface CustomerProfitabilityDashboardProps {
  dre: OperationalDreData;
  byCustomer: OperationalDreByCustomerData;
  byRouteGroups?: OperationalDreRouteGroup[];
  byVehicleGroups?: OperationalDreVehicleGroup[];
  byDriverGroups?: OperationalDreDriverGroup[];
  filterOptions: OperationalDreFilterOptions;
  initialFilters: OperationalDreFilters;
  chartPoints: PeriodChartPoint[];
  profitByCustomerPoints: CustomerBarChartPoint[];
  topCustomersChartPoints: CustomerBarChartPoint[];
  rankingRows: CustomerRankingRow[];
  topCustomers: TopCustomerRankingItem[];
  lossMakingCustomers: TopCustomerRankingItem[];
  comparisons: Map<string, PeriodDelta>;
  periodComparison: PeriodDelta;
  error?: string | null;
  onBreadcrumbTrailChange?: (items: BreadcrumbItem[]) => void;
}

function formatRatio(value: number | null): string {
  if (value === null) return '—';
  return formatCurrencyBr(value);
}

function DeltaSubtitle({
  value,
  invertGood = false,
}: {
  value: number | null;
  invertGood?: boolean;
}) {
  const favorable = isFavorableDelta(value, invertGood);
  return (
    <span
      className={cn(
        'font-financial',
        favorable === true
          ? 'text-success'
          : favorable === false
            ? 'text-destructive'
            : undefined,
      )}
    >
      {formatCompactDeltaPercent(value)} vs período anterior
    </span>
  );
}

/**
 * Dashboard especializado de Rentabilidade por Cliente (RC 27.4.0 + 27.6.0).
 */
function CustomerProfitabilityDashboard({
  dre,
  byCustomer,
  byRouteGroups = [],
  byVehicleGroups = [],
  byDriverGroups = [],
  filterOptions,
  initialFilters,
  chartPoints,
  profitByCustomerPoints,
  topCustomersChartPoints,
  rankingRows,
  topCustomers,
  lossMakingCustomers,
  comparisons,
  periodComparison,
  error = null,
  onBreadcrumbTrailChange,
}: CustomerProfitabilityDashboardProps) {
  const handleTrailChange = React.useCallback(
    (trail: {
      group: OperationalDreCustomerGroup | null;
      detail: OperationalDreTripMetrics | null;
    }) => {
      if (!onBreadcrumbTrailChange) return;

      const crumbTrail = [];
      if (trail.group?.customer.id) {
        crumbTrail.push({
          type: 'customer' as const,
          id: trail.group.customer.id,
          label: trail.group.label,
        });
      }
      if (trail.detail) {
        crumbTrail.push({
          type: 'trip' as const,
          id: trail.detail.id,
          label: trail.detail.tripNumber,
        });
      }

      onBreadcrumbTrailChange(
        buildContextualAnalyticsBreadcrumbs({
          moduleLabel: 'Rentabilidade por Cliente',
          moduleHref: ROUTES.dashboardRentabilidadeClientes,
          filters: initialFilters,
          trail: crumbTrail,
        }),
      );
    },
    [initialFilters, onBreadcrumbTrailChange],
  );

  const avgMargin = consolidatedRankingMarginPercent(byCustomer.groups);
  const customerCount = byCustomer.groups.length;
  const ticketMedio =
    customerCount > 0 ? dre.revenues.totalRevenue / customerCount : null;
  const hideProfitability =
    dre.costsOnlyMode || dre.result.operatingProfit == null;
  const profitClass =
    dre.result.operatingProfit != null && dre.result.operatingProfit < 0
      ? 'text-destructive'
      : undefined;
  const revenueDisplay = hideProfitability
    ? '—'
    : formatCurrencyBr(dre.revenues.totalRevenue);
  const profitDisplay =
    dre.costsOnlyMode || dre.result.operatingProfit == null
      ? '—'
      : formatCurrencyBr(dre.result.operatingProfit);
  const marginDisplay = hideProfitability ? '—' : formatPercent(avgMargin);

  const branchLabel =
    filterOptions.branches.find((b) => b.id === initialFilters.branchId)
      ?.name ?? null;

  const insights = React.useMemo(
    () =>
      buildRelatedInsights({
        filters: initialFilters,
        customers: byCustomer.groups,
        routes: byRouteGroups,
        vehicles: byVehicleGroups,
        drivers: byDriverGroups,
        branchLabel,
      }),
    [
      branchLabel,
      byCustomer.groups,
      byDriverGroups,
      byRouteGroups,
      byVehicleGroups,
      initialFilters,
    ],
  );

  const exportPayload = React.useMemo(
    () =>
      buildRankingExportPayload({
        title: 'Rentabilidade por Cliente',
        kpis: [
          {
            label: 'Receita Total',
            value: revenueDisplay,
          },
          {
            label: 'Lucro Operacional',
            value: profitDisplay,
          },
          {label: 'Margem Média', value: marginDisplay},
          {
            label: 'Clientes',
            value: customerCount.toLocaleString('pt-BR'),
          },
        ],
        columns: [
          {id: 'name', header: 'Cliente'},
          {id: 'revenue', header: 'Receita'},
          {id: 'costs', header: 'Custos'},
          {id: 'profit', header: 'Lucro'},
          {id: 'margin', header: 'Margem'},
          {id: 'trips', header: 'Viagens'},
          {id: 'status', header: 'Status'},
        ],
        rows: rankingRows.map((row) => ({
          name: row.name,
          revenue: dre.costsOnlyMode ? '—' : row.revenue,
          costs: row.costs,
          profit:
            dre.costsOnlyMode || row.profit == null ? '—' : row.profit,
          margin: row.marginPercent,
          trips: row.tripCount,
          status: formatMarginStatus(row.status as MarginStatus),
        })),
      }),
    [
      customerCount,
      dre.costsOnlyMode,
      marginDisplay,
      profitDisplay,
      rankingRows,
      revenueDisplay,
    ],
  );

  const crossLinks = React.useMemo(
    () => [
      {
        label: 'Abrir Rotas',
        href: buildCrossNavHref('rentabilidade-rotas', initialFilters),
      },
      {
        label: 'Abrir Veículos',
        href: buildCrossNavHref('rentabilidade-veiculos', initialFilters),
      },
      {
        label: 'Abrir Inteligência Operacional',
        href: buildCrossNavHref('inteligencia', initialFilters),
      },
    ],
    [initialFilters],
  );

  const attributedCard = resolveAttributedCostsCard({
    dre,
    groups: byCustomer.groups,
    filters: initialFilters,
  });

  return (
    <AnalyticsShell
      filters={initialFilters}
      currentModule="rentabilidade-clientes"
      basePath={ROUTES.dashboardRentabilidadeClientes}
      filenameBase="rentabilidade-clientes"
      exportPayload={exportPayload}
      insights={insights}
      crossLinks={crossLinks}
    >
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <OperationalDreFiltersBar
        options={filterOptions}
        initialFilters={initialFilters}
        basePath={ROUTES.dashboardRentabilidadeClientes}
      />

      <OperationalDreCompetenceDisclaimer />

      <OperationalDreCostAllocationDisclaimer />

      <OperationalDreCostsOnlyBanner active={dre.costsOnlyMode} />

      <ProfitabilityDataNotes
        dre={dre}
        groups={byCustomer.groups}
        filters={initialFilters}
        dimension="customer"
      />

      <Section
        title="Indicadores"
        description="Quanto cada cliente realmente deixa de lucro no período."
      >
        <div className={STAT_CARD_GRID_CLASS}>
          <StatCard
            title="Receita Total"
            value={revenueDisplay}
            subtitle={
              <DeltaSubtitle value={periodComparison.revenuePercent} />
            }
          />
          <StatCard
            title="Custos Totais"
            value={formatCurrencyBr(dre.costs.totalOperatingCosts)}
            subtitle={
              <DeltaSubtitle
                value={periodComparison.costPercent}
                invertGood
              />
            }
          />
          <StatCard
            title="Custos Atribuídos"
            value={formatCurrencyBr(attributedCard.value)}
            subtitle={attributedCard.subtitle}
          />
          <StatCard
            title="Não Atribuíveis"
            value={formatCurrencyBr(dre.costs.unattributableOperatingCosts)}
            subtitle="Fora do ranking"
          />
          <StatCard
            title="Lucro Operacional"
            value={<span className={profitClass}>{profitDisplay}</span>}
            subtitle={
              <DeltaSubtitle value={periodComparison.profitPercent} />
            }
          />
          <StatCard title="Margem Média" value={marginDisplay} />
          <StatCard
            title="Número de Clientes"
            value={customerCount.toLocaleString('pt-BR')}
          />
          <StatCard title="Ticket Médio" value={formatRatio(ticketMedio)} />
          <StatCard
            title="Receita Média por Viagem"
            value={formatRatio(dre.indicators.revenuePerTrip)}
          />
          <StatCard
            title="Lucro Médio por Viagem"
            value={formatRatio(dre.indicators.profitPerTrip)}
          />
        </div>
      </Section>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="xl:col-span-2">
          <RevenueCostProfitChart
            points={chartPoints}
            title="Receita × Custos"
            description="Evolução operacional no período"
          />
        </div>
        <CustomerSideRankingCard
          title="Top 10 Clientes Mais Lucrativos"
          description="Maiores lucros no período"
          customers={topCustomers}
          emptyMessage="Nenhum cliente lucrativo no período."
        />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <div className="xl:col-span-2">
          <Section
            title="Ranking de Clientes"
            description="Classificação por lucratividade real."
          >
            <TableContainer>
              <DataTable
                columns={[
                  {
                    id: 'customer',
                    header: 'Cliente',
                    cell: (row: CustomerRankingRow) => row.name,
                  },
                  {
                    id: 'revenue',
                    header: 'Receita',
                    cell: (row: CustomerRankingRow) =>
                      formatCurrencyBr(row.revenue),
                  },
                  {
                    id: 'costs',
                    header: 'Custos',
                    cell: (row: CustomerRankingRow) =>
                      formatCurrencyBr(row.costs),
                  },
                  {
                    id: 'profit',
                    header: 'Lucro',
                    cell: (row: CustomerRankingRow) => (
                      <span
                        className={
                          row.profit != null && row.profit < 0
                            ? 'text-destructive'
                            : undefined
                        }
                      >
                        {row.profit == null
                          ? '—'
                          : formatCurrencyBr(row.profit)}
                      </span>
                    ),
                  },
                  {
                    id: 'margin',
                    header: 'Margem',
                    cell: (row: CustomerRankingRow) =>
                      row.marginPercent == null
                        ? '—'
                        : formatPercent(row.marginPercent),
                  },
                  {
                    id: 'trips',
                    header: 'Viagens',
                    cell: (row: CustomerRankingRow) =>
                      row.tripCount.toLocaleString('pt-BR'),
                  },
                  {
                    id: 'status',
                    header: 'Status',
                    cell: (row: CustomerRankingRow) =>
                      formatMarginStatus(row.status as MarginStatus),
                  },
                ]}
                data={rankingRows}
                getRowKey={(row) => row.id}
              emptyTitle="Nenhum registro encontrado"
              emptyDescription="Ajuste os filtros para visualizar o ranking."
              />
            </TableContainer>
          </Section>
        </div>
        <CustomerSideRankingCard
          title="Clientes com Prejuízo"
          description="Apenas clientes com margem negativa"
          customers={lossMakingCustomers}
          emptyMessage="Nenhum cliente com margem negativa no período."
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <DimensionBarChart
          title="Lucro por Cliente"
          description="Resultado operacional dos principais clientes"
          points={profitByCustomerPoints}
          valueLabel="Lucro"
        />
        <DimensionBarChart
          title="Top Clientes"
          description="Top 10 por lucro no período"
          points={topCustomersChartPoints}
          valueLabel="Lucro"
        />
      </div>

      <Section
        title="Drill-down operacional"
        description="Cliente → Viagens → Custos → Categorias financeiras → Lançamentos."
      >
        <OperationalDreCustomerCosts
          data={byCustomer}
          filters={initialFilters}
          basePath={ROUTES.dashboardRentabilidadeClientes}
          comparisons={comparisons}
          onActiveTrailChange={handleTrailChange}
        />
      </Section>
    </AnalyticsShell>
  );
}

export {CustomerProfitabilityDashboard};
