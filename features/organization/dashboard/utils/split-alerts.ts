import type {OperationalAlertItem} from './alerts';

/**
 * Separa os alertas da tela em dois lugares, sem repetir nem perder nenhum:
 * no topo ficam os fixados (integrações) e os críticos; no card, os demais.
 */
export function splitDashboardAlerts(
  alerts: readonly OperationalAlertItem[],
  pinned: readonly OperationalAlertItem[] = [],
): {top: OperationalAlertItem[]; rest: OperationalAlertItem[]} {
  return {
    top: [...pinned, ...alerts.filter((alert) => alert.variant === 'destructive')],
    rest: alerts.filter((alert) => alert.variant !== 'destructive'),
  };
}
