import {ExecutiveKmIndicator} from '@/features/organization/dashboard/components/executive-kpi-grid';

import {formatCents} from '../model/format';
import type {DashboardFinancingResult} from '../queries/financing-dre-queries';

/** "Juros por KM" na faixa do Dashboard: o mesmo custo financeiro médio do card de Financiamentos. */
export function DashboardInterestPerKm({data}: {data: DashboardFinancingResult | null}) {
  const cents = data?.kind === 'ok' ? (data.period?.financialCostPerKmCents ?? null) : null;
  if (cents === null) return null;
  return <ExecutiveKmIndicator label="Juros por KM" value={`${formatCents(cents)}/km`} />;
}
