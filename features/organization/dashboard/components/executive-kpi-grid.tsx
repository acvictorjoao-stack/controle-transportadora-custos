import type {ReactNode} from 'react';
import {
  CreditCard,
  DollarSign,
  HandCoins,
  Percent,
  Receipt,
  TrendingUp,
} from 'lucide-react';

import {Badge} from '@/components/ui/badge';
import {formatCurrencyBr, formatPercent} from '@/features/financial/utils/financial-format';
import {cn} from '@/lib/utils';

import type {ExecutiveDashboardKpis} from '../loaders/executive-dashboard-loader';
import {
  EXECUTIVE_OPEN_BALANCE_LABELS,
  formatExecutiveKm,
  hasExecutiveOperationalData,
  shareOfRevenue,
} from '../utils/executive-kpi-display';
import {ExecutiveKpiCard, ExecutiveKpiIcon} from './executive-kpi-card';

export {EXECUTIVE_OPEN_BALANCE_LABELS};

export interface ExecutiveKpiGridProps {
  kpis: ExecutiveDashboardKpis;
  className?: string;
  /**
   * Título opcional do card de Contas a Pagar (integrações que precisam deixar
   * claro o que o valor não inclui). Só o rótulo muda; o valor é o mesmo.
   */
  accountsPayableTitle?: string;
  /**
   * Card opcional ao lado do Lucro Operacional (integrações). Deve vir dentro de
   * `ExecutiveKpiSupplementSlot`: com ele, a margem passa para dentro do Lucro;
   * sem ele, a Margem Operacional continua como 4º card.
   */
  resultSupplement?: ReactNode;
  /** Indicador opcional na faixa por KM (`ExecutiveKmIndicator`). */
  kmSupplement?: ReactNode;
}

/**
 * Lugar do card opcional na grade dos Financeiros. Ele ocupa o espaço da Margem,
 * que só some quando este elemento está na tela (seletor :has).
 */
function ExecutiveKpiSupplementSlot({children}: {children: ReactNode}) {
  return (
    <div data-kpi-supplement="" className="min-w-0">
      {children}
    </div>
  );
}

/** Item da faixa por KM. */
function ExecutiveKmIndicator({
  label,
  value,
  negative = false,
}: {
  label: string;
  value: string;
  negative?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          'mt-1 font-financial text-base font-semibold tracking-tight break-words sm:text-lg',
          negative ? 'text-destructive' : 'text-foreground',
        )}
        data-financial="true"
      >
        {value}
      </dd>
    </div>
  );
}

function formatPerKm(value: number | null, hasData: boolean): string {
  if (!hasData || value == null) return '—';
  return `${formatCurrencyBr(value)}/km`;
}

function formatPerTrip(value: number | null, hasData: boolean): string {
  if (!hasData || value == null) return '—';
  return formatCurrencyBr(value);
}

/** Cabeçalho discreto de cada categoria de indicadores. */
function KpiGroup({
  title,
  hint,
  aside,
  children,
}: {
  title: string;
  hint: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex items-baseline gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">
            {title}
          </h3>
          <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
        {aside}
      </div>
      {children}
    </div>
  );
}

/** Card largo da posição financeira (AP/AR): ícone, valor e escopo lado a lado. */
function OpenBalanceCard({
  title,
  value,
  subtitle,
  icon,
}: {
  title: string;
  value: string;
  subtitle: string;
  icon: ReactNode;
}) {
  return (
    <div
      data-slot="executive-open-balance-card"
      className="flex min-w-0 items-center gap-4 rounded-xl border border-border bg-card px-4 py-3.5 shadow-card"
    >
      <ExecutiveKpiIcon accent="muted">{icon}</ExecutiveKpiIcon>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-muted-foreground">{title}</p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</p>
      </div>
      <p
        className="shrink-0 font-financial text-xl font-semibold tracking-tight text-foreground"
        data-financial="true"
      >
        {value}
      </p>
    </div>
  );
}

function ExecutiveKpiGrid({
  kpis,
  className,
  accountsPayableTitle = EXECUTIVE_OPEN_BALANCE_LABELS.accountsPayableTitle,
  resultSupplement = null,
  kmSupplement = null,
}: ExecutiveKpiGridProps) {
  const costsOnlyMode = kpis.costsOnlyMode;
  const hasOperationalData = hasExecutiveOperationalData(kpis);
  const profitNegative =
    hasOperationalData &&
    kpis.operatingProfit != null &&
    kpis.operatingProfit < 0;
  const profitClass = profitNegative ? 'text-destructive' : undefined;
  const profitAccent = profitNegative ? 'danger' : 'success';

  const revenueValue =
    !hasOperationalData || costsOnlyMode
      ? '—'
      : formatCurrencyBr(kpis.totalRevenue);
  const profitValue =
    !hasOperationalData || costsOnlyMode || kpis.operatingProfit == null
      ? '—'
      : formatCurrencyBr(kpis.operatingProfit);
  const marginValue =
    costsOnlyMode || kpis.operatingMarginPercent == null
      ? '—'
      : formatPercent(kpis.operatingMarginPercent);

  const costsShare =
    hasOperationalData && !costsOnlyMode ? shareOfRevenue(kpis.totalCosts, kpis.totalRevenue) : null;
  const trips = `${kpis.completedTrips.toLocaleString('pt-BR')} ${kpis.completedTrips === 1 ? 'viagem' : 'viagens'}`;
  const averagePerTrip = formatPerTrip(
    costsOnlyMode ? null : kpis.revenuePerTrip,
    hasOperationalData && !costsOnlyMode,
  );
  const tripsSummary =
    averagePerTrip === '—' ? trips : `${trips} · média de ${averagePerTrip}`;

  return (
    <div className={cn('flex flex-col gap-6', className)}>
      {!hasOperationalData && (
        <p className="text-sm text-muted-foreground">
          Sem dados para o período selecionado.
        </p>
      )}

      <KpiGroup title="Financeiros" hint="Resultado no período filtrado">
        <div className="group/financial grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <ExecutiveKpiCard
            title="Faturamento Total"
            value={revenueValue}
            subtitle={
              hasOperationalData ? tripsSummary : 'receita bruta de fretes'
            }
            accent="primary"
            icon={<DollarSign aria-hidden />}
          />
          <ExecutiveKpiCard
            title="Custos Totais"
            value={hasOperationalData ? formatCurrencyBr(kpis.totalCosts) : '—'}
            subtitle={
              hasOperationalData ? (
                <>
                  {costsShare == null ? null : (
                    <span className="block">{formatPercent(costsShare)} do faturamento</span>
                  )}
                  {EXECUTIVE_OPEN_BALANCE_LABELS.costsSubtitle}
                </>
              ) : (
                'combustível, manutenção e demais custos'
              )
            }
            accent="muted"
            icon={<Receipt aria-hidden />}
          />
          <ExecutiveKpiCard
            title="Lucro Operacional"
            value={<span className={profitClass}>{profitValue}</span>}
            subtitle={
              <>
                <span className="group-has-[[data-kpi-supplement]]/financial:hidden">
                  {profitNegative ? 'resultado líquido negativo' : 'resultado líquido do período'}
                </span>
                <span className="hidden group-has-[[data-kpi-supplement]]/financial:inline">
                  {marginValue === '—' ? '' : `margem de ${marginValue} · `}antes dos juros e encargos
                </span>
              </>
            }
            accent={profitAccent}
            icon={<TrendingUp aria-hidden />}
          />
          {resultSupplement}
          <ExecutiveKpiCard
            className="group-has-[[data-kpi-supplement]]/financial:hidden"
            title="Margem Operacional"
            value={<span className={profitClass}>{marginValue}</span>}
            subtitle="lucro / faturamento"
            accent={profitAccent}
            icon={<Percent aria-hidden />}
          />
        </div>
      </KpiGroup>

      <KpiGroup title="Operacionais" hint="Eficiência da operação no período filtrado">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-4 rounded-xl border border-border bg-card px-4 py-3.5 shadow-card sm:grid-cols-3 xl:auto-cols-fr xl:grid-flow-col xl:grid-cols-none">
          <ExecutiveKmIndicator
            label="Faturamento por KM"
            value={formatPerKm(costsOnlyMode ? null : kpis.revenuePerKm, hasOperationalData)}
          />
          <ExecutiveKmIndicator
            label="Custo por KM"
            value={formatPerKm(costsOnlyMode ? null : kpis.costPerKm, hasOperationalData)}
          />
          <ExecutiveKmIndicator
            label="Sobra por KM"
            value={formatPerKm(costsOnlyMode ? null : kpis.profitPerKm, hasOperationalData)}
            negative={hasOperationalData && !costsOnlyMode && (kpis.profitPerKm ?? 0) < 0}
          />
          {kmSupplement}
          <ExecutiveKmIndicator
            label="KM rodados"
            value={hasOperationalData ? formatExecutiveKm(kpis.totalKm) : '—'}
          />
        </dl>
      </KpiGroup>

      <KpiGroup
        title={EXECUTIVE_OPEN_BALANCE_LABELS.sectionTitle}
        hint={EXECUTIVE_OPEN_BALANCE_LABELS.sectionHint}
        aside={
          <Badge variant="outline" className="text-[11px] font-medium text-muted-foreground">
            Não muda com os filtros
          </Badge>
        }
      >
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <OpenBalanceCard
            title={accountsPayableTitle}
            value={formatCurrencyBr(kpis.accountsPayable)}
            subtitle={EXECUTIVE_OPEN_BALANCE_LABELS.accountsPayableSubtitle}
            icon={<CreditCard aria-hidden />}
          />
          <OpenBalanceCard
            title={EXECUTIVE_OPEN_BALANCE_LABELS.accountsReceivableTitle}
            value={formatCurrencyBr(kpis.accountsReceivable)}
            subtitle={EXECUTIVE_OPEN_BALANCE_LABELS.accountsReceivableSubtitle}
            icon={<HandCoins aria-hidden />}
          />
        </div>
      </KpiGroup>
    </div>
  );
}

export {ExecutiveKmIndicator, ExecutiveKpiGrid, ExecutiveKpiSupplementSlot};
