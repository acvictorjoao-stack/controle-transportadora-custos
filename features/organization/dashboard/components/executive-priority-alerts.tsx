import {ChevronDown} from 'lucide-react';
import Link from 'next/link';

import type {SharedAnalyticsFilters} from '@/features/analytics-nav/types';
import {cn} from '@/lib/utils';

import type {OperationalAlertItem} from '../utils/alerts';
import {ALERT_SEVERITY, alertTargetHref} from './operational-alerts-card';

/** Quantos alertas ficam sempre à vista; os demais abrem na própria faixa. */
export const PRIORITY_ALERTS_VISIBLE = 3;

const TONE: Record<OperationalAlertItem['variant'], string> = {
  destructive: 'border-destructive/35 bg-destructive/10',
  warning: 'border-warning/35 bg-warning/10',
  info: 'border-info/35 bg-info/10',
};

function PriorityAlertRow({
  alert,
  filters,
}: {
  alert: OperationalAlertItem;
  filters: SharedAnalyticsFilters;
}) {
  const severity = ALERT_SEVERITY[alert.variant];
  const href = alertTargetHref(alert.target, filters);
  return (
    <li
      className={cn(
        'flex flex-col gap-1 rounded-xl border px-4 py-2.5 sm:flex-row sm:items-center sm:gap-4',
        TONE[alert.variant],
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <severity.Icon className={cn('mt-0.5 size-4 shrink-0', severity.icon)} aria-hidden />
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold text-foreground">
            <span className="sr-only">{severity.label}: </span>
            {alert.title}
          </p>
          <p className="break-words text-xs text-foreground/80">{alert.description}</p>
        </div>
      </div>
      {href ? (
        <Link
          href={href}
          // Celular: link abaixo do texto (a faixa fica baixa); computador: botão à direita.
          className="ml-7 shrink-0 self-start py-0.5 text-xs font-semibold text-primary hover:underline sm:ml-0 sm:self-auto sm:rounded-md sm:border sm:border-border sm:bg-card sm:px-3 sm:py-1.5 sm:font-medium sm:text-foreground sm:hover:bg-muted sm:hover:no-underline"
        >
          {alert.actionLabel ?? 'Ver análise'}
        </Link>
      ) : null}
    </li>
  );
}

/** Faixa do topo com o que exige ação. Sem alertas, não ocupa espaço. */
function ExecutivePriorityAlerts({
  alerts,
  filters = {},
}: {
  alerts: OperationalAlertItem[];
  filters?: SharedAnalyticsFilters;
}) {
  if (alerts.length === 0) return null;
  const visible = alerts.slice(0, PRIORITY_ALERTS_VISIBLE);
  const more = alerts.slice(PRIORITY_ALERTS_VISIBLE);

  return (
    <section aria-label="Alertas prioritários" className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {visible.map((alert) => (
          <PriorityAlertRow key={alert.id} alert={alert} filters={filters} />
        ))}
      </ul>
      {more.length > 0 ? (
        <details className="group">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md text-xs font-medium text-primary hover:underline [&::-webkit-details-marker]:hidden">
            Mais {more.length} {more.length === 1 ? 'alerta crítico' : 'alertas críticos'}
            <ChevronDown
              className="size-3.5 transition-transform group-open:rotate-180"
              aria-hidden
            />
          </summary>
          <ul className="mt-2 flex flex-col gap-2">
            {more.map((alert) => (
              <PriorityAlertRow key={alert.id} alert={alert} filters={filters} />
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

export {ExecutivePriorityAlerts};
