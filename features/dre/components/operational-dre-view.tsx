import type {ReactNode} from 'react';

import {DataTable} from '@/components/data-display/data-table';
import {STAT_CARD_GRID_CLASS, StatCard} from '@/components/data-display/stat-card';
import {TableContainer} from '@/components/data-display/table-container';
import {Section} from '@/components/layout/section';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Card, CardContent, CardHeader, CardTitle} from '@/components/ui/card';
import {ROUTES} from '@/constants/routes/paths';
import {AnalyticsExportToolbar} from '@/features/analytics-nav/components/analytics-export-toolbar';
import type {AnalyticsExportSupplement} from '@/features/analytics-nav/types';
import {
  formatCurrencyBr,
  formatPercent,
} from '@/features/financial/utils/financial-format';

import type {
  OperationalDreAnalyticalRow,
  OperationalDreByRouteData,
  OperationalDreCostCenterRow,
  OperationalDreData,
  OperationalDreFilterOptions,
  OperationalDreFilters,
} from '../types';
import {OperationalDreCompetenceDisclaimer} from './operational-dre-competence-disclaimer';
import {OperationalDreCostAllocationDisclaimer} from './operational-dre-cost-allocation-disclaimer';
import {OperationalDreCostsOnlyBanner} from './operational-dre-costs-only-banner';
import {OperationalDreFiltersBar} from './operational-dre-filters';
import {OperationalDreRouteCosts} from './operational-dre-route-costs';
import {OPERATIONAL_DRE_COST_ALLOCATION_LABELS} from '../services/operational-dre-cost-allocation';
import {
  buildOperationalDreExportPayload,
  operationalDreExportFilenameBase,
} from '../utils/export-payload';

export interface OperationalDreViewProps {
  data: OperationalDreData;
  byRoute: OperationalDreByRouteData;
  filterOptions: OperationalDreFilterOptions;
  initialFilters: OperationalDreFilters;
  error?: string | null;
  /**
   * Conteúdo opcional no card Resultado, abaixo da Margem Operacional
   * (integrações aditivas). Sem ele, o card fica exatamente como antes.
   */
  resultSupplement?: ReactNode;
  /** Seção opcional logo abaixo dos cards de resumo. */
  afterSummary?: ReactNode;
  /**
   * KPIs e seções opcionais somados ao fim da exportação (Excel/PDF), com os
   * mesmos dados dos encaixes acima. Sem ele, a exportação fica como antes.
   */
  exportSupplement?: AnalyticsExportSupplement | null;
}

function formatMoney(value: number): string {
  return formatCurrencyBr(value);
}

function formatRatio(value: number | null, suffix: string): string {
  if (value === null) return '—';
  return `${formatCurrencyBr(value)}${suffix}`;
}

function formatCount(value: number): string {
  return value.toLocaleString('pt-BR');
}

function formatKm(value: number): string {
  return `${value.toLocaleString('pt-BR', {
    maximumFractionDigits: 1,
  })} km`;
}

function resultClass(value: number | null | undefined): string | undefined {
  if (value == null) return undefined;
  return value < 0 ? 'text-destructive' : undefined;
}

/**
 * Camada de apresentação da DRE — apenas renderiza `OperationalDreData`.
 * Nenhuma regra financeira vive aqui.
 */
function OperationalDreView({
  data,
  byRoute,
  filterOptions,
  initialFilters,
  error = null,
  resultSupplement = null,
  afterSummary = null,
  exportSupplement = null,
}: OperationalDreViewProps) {
  const {revenues, costs, result, indicators, analyticalTable, costCenterBreakdown} =
    data;
  const costsOnlyMode = data.costsOnlyMode;
  const revenueDisplay = costsOnlyMode ? '—' : formatMoney(revenues.freightRevenue);
  const totalRevenueDisplay = costsOnlyMode
    ? '—'
    : formatMoney(revenues.totalRevenue);
  const profitDisplay =
    costsOnlyMode || result.operatingProfit == null
      ? '—'
      : formatMoney(result.operatingProfit);

  const displayCenters = costCenterBreakdown.ranking.length
    ? costCenterBreakdown.ranking.map((row) => ({
        code: row.code,
        name: row.name,
        value: row.value,
        percent: row.percent,
      }))
    : [];

  const analyticalColumns = [
    {
      id: 'category',
      header: 'Categoria',
      cell: (row: OperationalDreAnalyticalRow) => row.label,
    },
    {
      id: 'value',
      header: 'Valor',
      cell: (row: OperationalDreAnalyticalRow) => (
        <span className={resultClass(row.value)}>{formatMoney(row.value)}</span>
      ),
    },
    {
      id: 'percent',
      header: '% Receita',
      cell: (row: OperationalDreAnalyticalRow) =>
        row.percentOfRevenue === null ? '—' : formatPercent(row.percentOfRevenue),
    },
  ];

  return (
    <Section>
      <div className="flex flex-col gap-6">
        <OperationalDreFiltersBar
          options={filterOptions}
          initialFilters={initialFilters}
          basePath={ROUTES.dashboardDre}
          allowAllPeriod
          heading={
            <div className="space-y-1">
              <h2 className="text-lg font-semibold tracking-tight">DRE Operacional</h2>
              <p className="text-sm text-muted-foreground">
                Consolidação de receitas e custos da operação no período filtrado.
              </p>
            </div>
          }
          actions={
            <AnalyticsExportToolbar
              compact
              filters={initialFilters}
              basePath={ROUTES.dashboardDre}
              filenameBase={operationalDreExportFilenameBase(initialFilters)}
              payload={buildOperationalDreExportPayload({
                data,
                byRoute,
                filters: initialFilters,
                filterOptions,
                supplement: exportSupplement,
              })}
            />
          }
        />

        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <OperationalDreCompetenceDisclaimer />

        <OperationalDreCostAllocationDisclaimer />

        <OperationalDreCostsOnlyBanner active={costsOnlyMode} />

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Receitas</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div>
                <p className="text-xs text-muted-foreground">Receita de Fretes</p>
                <p className="font-financial text-lg font-semibold">
                  {revenueDisplay}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Receita Total</p>
                <p className="font-financial text-xl font-semibold">
                  {totalRevenueDisplay}
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Custos Operacionais</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <CostLine label="Despesas de viagem" value={costs.tripExpenses} />
              <CostLine label="Combustível" value={costs.fuel} />
              <CostLine label="Manutenções" value={costs.maintenance} />
              <CostLine label="Pneus" value={costs.tires} />
              <CostLine label="Financeiro" value={costs.financial} />
              <CostLine label="Contas Operacionais" value={costs.accountsPayable} />
              <CostLine label="Outros Custos" value={costs.other} />
              <div className="border-t pt-2 space-y-2">
                <CostLine
                  label={OPERATIONAL_DRE_COST_ALLOCATION_LABELS.allocated}
                  value={costs.allocatedOperatingCosts}
                />
                <CostLine
                  label={OPERATIONAL_DRE_COST_ALLOCATION_LABELS.unattributable}
                  value={costs.unattributableOperatingCosts}
                />
                <CostLine
                  label={OPERATIONAL_DRE_COST_ALLOCATION_LABELS.total}
                  value={costs.totalOperatingCosts}
                  emphasize
                />
                <p className="text-xs text-muted-foreground">
                  {OPERATIONAL_DRE_COST_ALLOCATION_LABELS.rankingHint}
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Resultado</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div>
                <p className="text-xs text-muted-foreground">Lucro Operacional</p>
                <p
                  className={`font-financial text-xl font-semibold ${
                    resultClass(result.operatingProfit) ?? ''
                  }`}
                >
                  {profitDisplay}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Margem Operacional</p>
                <p
                  className={`font-financial text-lg font-semibold ${
                    result.operatingMarginPercent == null
                      ? ''
                      : (resultClass(result.operatingMarginPercent) ?? '')
                  }`}
                >
                  {costsOnlyMode || result.operatingMarginPercent == null
                    ? '—'
                    : formatPercent(result.operatingMarginPercent)}
                </p>
                {indicators.tripCount === 0 &&
                  revenues.totalRevenue === 0 &&
                  costs.totalOperatingCosts === 0 && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Sem dados para o período selecionado.
                    </p>
                  )}
              </div>
              {resultSupplement}
            </CardContent>
          </Card>
        </div>

        {afterSummary}

        <div>
          <h3 className="mb-3 text-sm font-medium text-muted-foreground">
            Indicadores
          </h3>
          <div className={STAT_CARD_GRID_CLASS}>
            <StatCard
              title="Receita/km"
              value={formatRatio(indicators.revenuePerKm, '/km')}
            />
            <StatCard
              title="Custo/km"
              value={formatRatio(indicators.costPerKm, '/km')}
            />
            <StatCard
              title="Lucro/km"
              value={
                <span className={resultClass(indicators.profitPerKm ?? 0)}>
                  {formatRatio(indicators.profitPerKm, '/km')}
                </span>
              }
            />
            <StatCard
              title="Receita/Viagem"
              value={formatRatio(indicators.revenuePerTrip, '')}
            />
            <StatCard
              title="Custo/Viagem"
              value={formatRatio(indicators.costPerTrip, '')}
            />
            <StatCard
              title="Lucro/Viagem"
              value={
                <span className={resultClass(indicators.profitPerTrip ?? 0)}>
                  {formatRatio(indicators.profitPerTrip, '')}
                </span>
              }
            />
            <StatCard
              title="Viagens"
              value={formatCount(indicators.tripCount)}
            />
            <StatCard title="KM Rodados" value={formatKm(indicators.totalKm)} />
            <StatCard
              title="Clientes Atendidos"
              value={formatCount(indicators.customersServed)}
            />
            <StatCard
              title="Rotas Utilizadas"
              value={formatCount(indicators.routesUsed)}
            />
            <StatCard
              title="Veículos Utilizados"
              value={formatCount(indicators.vehiclesUsed)}
            />
          </div>
        </div>

        <div>
          <h3 className="mb-3 text-sm font-medium text-muted-foreground">
            Custos por Centro
          </h3>
          <div className={STAT_CARD_GRID_CLASS}>
            {displayCenters.length === 0 ? (
              <p className="col-span-full text-sm text-muted-foreground">
                Sem dados para o período selecionado.
              </p>
            ) : (
              displayCenters.map((center) => (
                <StatCard
                  key={center.code}
                  title={center.name}
                  value={
                    <span className="flex flex-col gap-0.5">
                      <span>{formatMoney(center.value)}</span>
                      <span className="text-xs font-normal text-muted-foreground">
                        {center.percent === null
                          ? '—'
                          : formatPercent(center.percent)}
                      </span>
                    </span>
                  }
                />
              ))
            )}
          </div>
        </div>

        <div>
          <h3 className="mb-3 text-sm font-medium text-muted-foreground">
            Ranking — Centros de Custo
          </h3>
          <TableContainer>
            <DataTable
              columns={[
                {
                  id: 'center',
                  header: 'Centro',
                  cell: (row: OperationalDreCostCenterRow) =>
                    `${row.code} — ${row.name}`,
                },
                {
                  id: 'value',
                  header: 'Valor',
                  cell: (row: OperationalDreCostCenterRow) => formatMoney(row.value),
                },
                {
                  id: 'percent',
                  header: '%',
                  cell: (row: OperationalDreCostCenterRow) =>
                    row.percent === null ? '—' : formatPercent(row.percent),
                },
                {
                  id: 'share',
                  header: 'Participação',
                  cell: (row: OperationalDreCostCenterRow) => (
                    <div className="flex min-w-[8rem] items-center gap-2">
                      <div className="h-2 flex-1 overflow-hidden rounded bg-muted">
                        <div
                          className="h-full bg-primary/80"
                          style={{
                            width: `${Math.min(100, Math.max(0, row.percent ?? 0))}%`,
                          }}
                        />
                      </div>
                    </div>
                  ),
                },
              ]}
              data={costCenterBreakdown.ranking}
              getRowKey={(row) => row.costCenterId ?? row.code}
              emptyTitle="Sem custos por centro"
              emptyDescription="Lançamentos com centro de custo aparecerão aqui."
            />
          </TableContainer>
        </div>

        <div>
          <h3 className="mb-3 text-sm font-medium text-muted-foreground">
            Tabela Analítica
          </h3>
          <TableContainer>
            <DataTable
              columns={analyticalColumns}
              data={analyticalTable}
              getRowKey={(row) => row.category}
              emptyTitle="Sem dados para o período"
              emptyDescription="Ajuste os filtros para visualizar a DRE."
            />
          </TableContainer>
        </div>

        <OperationalDreRouteCosts
          data={byRoute}
          filters={initialFilters}
          basePath={ROUTES.dashboardDre}
        />
      </div>
    </Section>
  );
}

function CostLine({
  label,
  value,
  emphasize = false,
}: {
  label: string;
  value: number;
  emphasize?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className={emphasize ? 'font-medium' : 'text-muted-foreground'}>
        {label}
      </span>
      <span
        className={`font-financial ${emphasize ? 'font-semibold' : ''} ${
          resultClass(value) ?? ''
        }`}
      >
        {formatMoney(value)}
      </span>
    </div>
  );
}

export {OperationalDreView};
