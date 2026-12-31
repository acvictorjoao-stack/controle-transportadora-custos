import type {ReactNode} from 'react';

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {formatCurrencyBr, formatPercent} from '@/features/financial/utils/financial-format';
import {cn} from '@/lib/utils';

import {shareOfRevenue} from '../utils/executive-kpi-display';
import {ExecutiveCascadeChart} from './executive-cascade-chart';

export interface ExecutivePeriodSnapshotProps {
  revenue: number;
  costs: number;
  profit: number | null;
  /** Margem operacional já calculada pelo loader (mesmo valor do card de Margem). */
  marginPercent?: number | null;
  costsOnlyMode?: boolean;
  hasOperationalData?: boolean;
  /** Gráfico com etapas extras (integrações); o padrão vai do faturamento ao lucro. */
  chart?: ReactNode;
  className?: string;
}

interface SnapshotSeries {
  key: 'revenue' | 'costs' | 'profit';
  label: string;
  value: number;
  /** Participação no faturamento; null quando não se aplica. */
  share: number | null;
  shareLabel: string;
  /** Cor de identidade da série (paleta categórica do tema, ordem fixa). */
  swatch: string;
}

/**
 * Comparativo visual do período já carregado (sem consultas extras).
 * Valores e margem chegam prontos do loader; aqui só se desenha.
 */
function ExecutivePeriodSnapshot({
  revenue,
  costs,
  profit,
  marginPercent = null,
  costsOnlyMode = false,
  hasOperationalData = true,
  chart,
  className,
}: ExecutivePeriodSnapshotProps) {
  const profitValue = profit ?? 0;
  const loss = profitValue < 0;

  const series: SnapshotSeries[] = [
    {
      key: 'revenue',
      label: 'Faturamento',
      value: revenue,
      share: null,
      shareLabel: 'base do comparativo',
      swatch: 'bg-chart-1',
    },
    {
      key: 'costs',
      label: 'Despesas',
      value: costs,
      share: shareOfRevenue(costs, revenue),
      shareLabel: 'do faturamento',
      swatch: 'bg-chart-2',
    },
    {
      key: 'profit',
      label: loss ? 'Prejuízo' : 'Lucro',
      value: profitValue,
      share: revenue > 0 ? marginPercent : null,
      shareLabel: 'de margem',
      swatch: 'bg-chart-3',
    },
  ];

  const showChart = hasOperationalData && !costsOnlyMode;

  return (
    <Card className={cn('gap-5', className)}>
      <CardHeader>
        <CardTitle>Faturamento × Despesas</CardTitle>
        <CardDescription>
          Do faturamento ao resultado do período selecionado, na mesma escala.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!showChart ? (
          <p className="py-4 text-center text-sm text-muted-foreground">
            Sem dados operacionais suficientes para o comparativo neste período.
          </p>
        ) : (
          <div className="flex flex-col gap-5">
            <dl className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {series.map((item) => (
                <div
                  key={item.key}
                  className="@container min-w-0 rounded-lg border border-border/70 bg-muted/30 px-3.5 py-3"
                >
                  <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    <span aria-hidden className={cn('size-2.5 shrink-0 rounded-[3px]', item.swatch)} />
                    {item.label}
                  </dt>
                  <dd
                    className={cn(
                      'mt-1.5 truncate font-financial text-lg font-semibold tracking-tight @[10.5rem]:text-xl',
                      item.value < 0 ? 'text-destructive' : 'text-foreground',
                    )}
                    data-financial="true"
                  >
                    {formatCurrencyBr(item.value)}
                  </dd>
                  <dd className="mt-0.5 text-xs text-muted-foreground">
                    {item.share == null
                      ? item.key === 'revenue'
                        ? item.shareLabel
                        : '—'
                      : `${formatPercent(item.share)} ${item.shareLabel}`}
                  </dd>
                </div>
              ))}
            </dl>

            {chart ?? <ExecutiveCascadeChart revenue={revenue} costs={costs} profit={profitValue} />}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export {ExecutivePeriodSnapshot};
