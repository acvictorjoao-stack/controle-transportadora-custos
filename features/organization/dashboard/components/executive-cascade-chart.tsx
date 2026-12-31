import {formatCurrencyBr} from '@/features/financial/utils/financial-format';
import {cn} from '@/lib/utils';

import {buildCascade, type CascadeInput, type CascadeStepKey} from '../utils/cascade';

export interface ExecutiveCascadeChartProps extends CascadeInput {
  /** Observação abaixo do gráfico. */
  note?: string;
}

/** Cores na ordem fixa do tema, as mesmas dos cartões do quadro. */
const SWATCH: Record<CascadeStepKey, string> = {
  revenue: 'bg-chart-1',
  costs: 'bg-chart-2',
  profit: 'bg-chart-3',
  charges: 'bg-chart-4',
  result: 'bg-chart-5',
};

function stepLabel(key: CascadeStepKey, value: number): string {
  switch (key) {
    case 'revenue':
      return 'Faturamento';
    case 'costs':
      return 'Despesas';
    case 'profit':
      return value < 0 ? 'Prejuízo' : 'Lucro';
    case 'charges':
      return 'Juros e encargos';
    case 'result':
      return 'Resultado após juros';
  }
}

/** Do faturamento ao resultado, em cascata: cada desconto parte do total anterior. */
function ExecutiveCascadeChart({note, ...input}: ExecutiveCascadeChartProps) {
  const {steps, zero} = buildCascade(input);

  return (
    <div data-slot="executive-cascade" className="flex flex-col gap-3">
      <dl className="flex flex-col gap-3 sm:gap-2">
        {steps.map((step) => {
          const label = stepLabel(step.key, step.value);
          const value = formatCurrencyBr(step.value);
          return (
            <div
              key={step.key}
              data-step={step.key}
              title={`${label}: ${value}`}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm sm:grid-cols-[9.5rem_minmax(0,1fr)_10rem]"
            >
              <dt
                className={cn(
                  step.kind === 'total' ? 'font-semibold text-foreground' : 'text-muted-foreground',
                )}
              >
                {label}
              </dt>
              <dd
                className={cn(
                  'text-right font-financial tabular-nums sm:order-last',
                  step.kind === 'total' && 'font-semibold',
                  step.kind === 'total' && step.value < 0 ? 'text-destructive' : 'text-foreground',
                )}
                data-financial="true"
              >
                {value}
              </dd>
              <dd aria-hidden className="relative col-span-2 h-4 sm:col-span-1 sm:h-6">
                {/* Linha do zero, contínua entre as linhas do gráfico. */}
                <span
                  className="absolute -inset-y-1 w-px bg-border"
                  style={{left: `${zero}%`}}
                />
                <span
                  className={cn('absolute inset-y-0 min-w-0.5 rounded-[3px]', SWATCH[step.key])}
                  style={{left: `min(${step.left}%, 100% - 2px)`, width: `${step.width}%`}}
                />
              </dd>
            </div>
          );
        })}
      </dl>
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}

export {ExecutiveCascadeChart};
