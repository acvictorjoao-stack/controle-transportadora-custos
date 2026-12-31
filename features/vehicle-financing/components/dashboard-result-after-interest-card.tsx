import {Landmark} from 'lucide-react';

import {ExecutiveKpiCard} from '@/features/organization/dashboard/components/executive-kpi-card';

import {
  DASHBOARD_RESULT_AFTER_INTEREST_TITLE,
  type DashboardResultAfterInterest,
} from '../model/dashboard-result';
import {formatCents} from '../model/format';

/** Card "Resultado após juros", ao lado do Lucro Operacional. Só apresenta o que o modelo decidiu. */
export function DashboardResultAfterInterestCard({result}: {result: DashboardResultAfterInterest}) {
  const negative = result.valueCents !== null && result.valueCents < 0;
  return (
    <ExecutiveKpiCard
      title={DASHBOARD_RESULT_AFTER_INTEREST_TITLE}
      value={formatCents(result.valueCents)}
      valueClassName={negative ? 'text-destructive' : undefined}
      className={negative ? 'border-destructive/60 ring-1 ring-destructive/40' : undefined}
      accent={result.valueCents === null ? 'muted' : negative ? 'danger' : 'success'}
      icon={<Landmark aria-hidden />}
      subtitle={
        <>
          {result.subtitle}
          {result.notes.map((note) => (
            <span key={note} className="mt-1 block text-warning">
              {note}
            </span>
          ))}
        </>
      }
    />
  );
}
