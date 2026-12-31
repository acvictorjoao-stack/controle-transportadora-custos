import type {OperationalDreRouteGroup} from '@/features/dre/types';
import type {FinancialDashboardData} from '@/features/financial-dashboard/types';
import type {MaintenanceStats} from '@/features/maintenance/types';

import {ROUTES} from '@/constants/routes/paths';

import {classifyMarginStatus} from './margin-status';
import type {TopCustomerRankingItem} from './rankings';
import {todayCivilDate} from '@/lib/formatting/date';

export type OperationalAlertVariant = 'warning' | 'destructive' | 'info';

/** Comparação com o período anterior; só existe quando há base comparável. */
export interface OperationalAlertComparison {
  metric: string;
  previous: number;
  current: number;
  /** Variação percentual sobre o período anterior (negativa = queda). */
  changePercent: number;
}

/** Para onde o atalho "Ver análise" leva. */
export type OperationalAlertTarget =
  | {kind: 'path'; href: string}
  | {kind: 'route'; routeId: string}
  | {kind: 'customer'; customerId: string};

export interface OperationalAlertItem {
  id: string;
  title: string;
  description: string;
  variant: OperationalAlertVariant;
  comparison?: OperationalAlertComparison;
  target?: OperationalAlertTarget;
  /** Texto do atalho; sem ele, "Ver análise". */
  actionLabel?: string;
}

function countDueToday(
  upcoming: FinancialDashboardData['proximosVencimentos'],
  todayIso: string,
): number {
  return upcoming.filter((row) => row.dueDate === todayIso).length;
}

/** Hoje no fuso de negócio: o servidor roda em UTC. */
function localTodayIso(): string {
  return todayCivilDate();
}

/**
 * Monta alertas inteligentes a partir de dados já carregados (sem novas queries).
 */
export function buildOperationalAlerts(input: {
  financial: FinancialDashboardData;
  maintenance: Pick<MaintenanceStats, 'overdueSchedules'>;
  currentRoutes: OperationalDreRouteGroup[];
  topCustomers: TopCustomerRankingItem[];
  previousCustomers: TopCustomerRankingItem[];
  routesWithoutLeadTimeCount?: number;
}): OperationalAlertItem[] {
  const alerts: OperationalAlertItem[] = [];
  const today = localTodayIso();
  const dueToday = countDueToday(input.financial.proximosVencimentos, today);

  if ((input.routesWithoutLeadTimeCount ?? 0) > 0) {
    const count = input.routesWithoutLeadTimeCount ?? 0;
    alerts.push({
      id: 'rotas-sem-lead-time',
      title: `${count} rota${count === 1 ? '' : 's'} sem Lead Time configurado`,
      description:
        'Regularize o cadastro para alimentar SLA, atrasos e Inteligência Operacional.',
      variant: 'warning',
      target: {kind: 'path', href: ROUTES.rotas},
    });
  }

  if (dueToday > 0) {
    alerts.push({
      id: 'contas-vencem-hoje',
      title: `${dueToday} conta${dueToday === 1 ? '' : 's'} vence${dueToday === 1 ? '' : 'm'} hoje`,
      description: 'Revise contas a pagar e a receber com vencimento no dia.',
      variant: 'warning',
      target: {kind: 'path', href: ROUTES.financeiro},
    });
  }

  if (input.maintenance.overdueSchedules > 0) {
    const count = input.maintenance.overdueSchedules;
    alerts.push({
      id: 'manutencao-atrasada',
      title: `${count} veículo${count === 1 ? '' : 's'} com manutenção atrasada`,
      description: 'Há agendamentos de manutenção vencidos na frota.',
      variant: 'destructive',
      target: {kind: 'path', href: ROUTES.manutencoes},
    });
  }

  for (const route of input.currentRoutes) {
    if (route.route.id == null) continue;
    if (route.totalRevenue <= 0 && route.totalCost <= 0) continue;
    if (classifyMarginStatus(route.marginPercent) !== 'critica') continue;

    alerts.push({
      id: `rota-margem-${route.dimensionKey}`,
      title: `Rota ${route.label} abaixo da margem mínima`,
      description: `Margem atual: ${
        route.marginPercent == null
          ? '—'
          : `${route.marginPercent.toLocaleString('pt-BR', {
              maximumFractionDigits: 1,
            })}%`
      }.`,
      variant: 'destructive',
      target: {kind: 'route', routeId: route.route.id},
    });

    if (alerts.length >= 6) break;
  }

  for (const customer of input.topCustomers.slice(0, 5)) {
    const previous = input.previousCustomers.find((item) => item.id === customer.id);
    // Sem lucro calculável (Audit #6) não há base para alerta de queda.
    if (
      !previous ||
      previous.profit == null ||
      previous.profit <= 0 ||
      customer.profit == null
    ) {
      continue;
    }
    const drop = (previous.profit - customer.profit) / previous.profit;
    if (drop < 0.2) continue;

    alerts.push({
      id: `cliente-queda-${customer.id}`,
      title: `Cliente ${customer.name} apresentou queda de rentabilidade`,
      description: `Lucro ${Math.round(drop * 100)}% abaixo do período anterior.`,
      variant: 'warning',
      comparison: {
        metric: 'Lucro',
        previous: previous.profit,
        current: customer.profit,
        changePercent: -drop * 100,
      },
      target: {kind: 'customer', customerId: customer.id},
    });
  }

  const unique = new Map(alerts.map((alert) => [alert.id, alert]));
  return Array.from(unique.values()).slice(0, 8);
}
