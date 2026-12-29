'use client';

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {formatCurrencyBr} from '@/features/financial/utils/financial-format';
import {cn} from '@/lib/utils';

export interface PeriodChartPoint {
  key: string;
  label: string;
  revenue: number;
  costs: number;
  profit: number | null;
}

export interface RevenueCostProfitChartProps {
  points: PeriodChartPoint[];
  title?: string;
  description?: string;
  className?: string;
}

// Barras e legenda leem daqui, para as cores não divergirem.
const SERIES_COLORS = {
  revenue: 'bg-primary',
  costs: 'bg-muted-foreground/40',
  profit: 'bg-success',
  loss: 'bg-destructive/80',
} as const;

function RevenueCostProfitChart({
  points,
  title = 'Receita × Custos × Lucro',
  description = 'Evolução por período',
  className,
}: RevenueCostProfitChartProps) {
  const maxValue = Math.max(
    1,
    ...points.flatMap((point) => [
      Math.abs(point.revenue),
      Math.abs(point.costs),
      Math.abs(point.profit ?? 0),
    ]),
  );

  const hasLoss = points.some((point) => point.profit != null && point.profit < 0);

  return (
    <Card className={cn(className)}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        {points.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Sem dados para montar o gráfico no período.
          </p>
        ) : (
          <div className="space-y-4">
            <div
              className="flex h-56 items-end gap-2 overflow-x-auto pb-2"
              role="img"
              aria-label={title}
            >
              {points.map((point) => (
                <div
                  key={point.key}
                  className="flex min-w-[3.25rem] flex-1 flex-col items-center gap-2"
                >
                  <div className="flex h-44 w-full items-end justify-center gap-1">
                    <Bar
                      value={point.revenue}
                      max={maxValue}
                      className={SERIES_COLORS.revenue}
                      label="Receita"
                    />
                    <Bar
                      value={point.costs}
                      max={maxValue}
                      className={SERIES_COLORS.costs}
                      label="Custos"
                    />
                    <Bar
                      value={point.profit ?? 0}
                      max={maxValue}
                      className={
                        point.profit != null && point.profit < 0
                          ? SERIES_COLORS.loss
                          : SERIES_COLORS.profit
                      }
                      label="Lucro"
                      empty={point.profit == null}
                    />
                  </div>
                  <span className="whitespace-nowrap text-center text-[11px] text-muted-foreground">
                    {point.label}
                  </span>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
              <Legend swatch={SERIES_COLORS.revenue} label="Receita" />
              <Legend swatch={SERIES_COLORS.costs} label="Custos" />
              <Legend swatch={SERIES_COLORS.profit} label="Lucro" />
              {hasLoss && <Legend swatch={SERIES_COLORS.loss} label="Prejuízo" />}
            </div>
            <div className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-3">
              {points.map((point) => (
                <div key={`legend-${point.key}`} className="rounded-md border p-2">
                  <p className="font-medium text-foreground">{point.label}</p>
                  <p>Receita {formatCurrencyBr(point.revenue)}</p>
                  <p>Custos {formatCurrencyBr(point.costs)}</p>
                  <p>
                    Lucro{' '}
                    {point.profit == null
                      ? '—'
                      : formatCurrencyBr(point.profit)}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Bar({
  value,
  max,
  className,
  label,
  empty = false,
}: {
  value: number;
  max: number;
  className: string;
  label: string;
  empty?: boolean;
}) {
  if (empty) {
    return (
      <div
        title={`${label}: —`}
        className="w-2.5 rounded-t-sm bg-muted"
        style={{height: '4px'}}
      />
    );
  }
  const height = Math.max(4, (Math.abs(value) / max) * 100);
  return (
    <div
      title={`${label}: ${formatCurrencyBr(value)}`}
      className={cn('w-2.5 rounded-t-sm', className)}
      style={{height: `${height}%`}}
    />
  );
}

function Legend({swatch, label}: {swatch: string; label: string}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn('size-2.5 rounded-sm', swatch)} />
      {label}
    </span>
  );
}

export {RevenueCostProfitChart};
