import {describe, expect, it} from 'vitest';

import type {OperationalAlertItem} from '../alerts';
import {splitDashboardAlerts} from '../split-alerts';

const alert = (id: string, variant: OperationalAlertItem['variant']): OperationalAlertItem => ({
  id,
  title: id,
  description: '',
  variant,
});
const ids = (items: OperationalAlertItem[]) => items.map((item) => item.id);

describe('alertas do topo e do card', () => {
  it('críticos vão para o topo, na mesma ordem; os demais ficam no card', () => {
    const out = splitDashboardAlerts([
      alert('lead', 'warning'),
      alert('manutencao', 'destructive'),
      alert('rota', 'destructive'),
      alert('info', 'info'),
    ]);
    expect(ids(out.top)).toEqual(['manutencao', 'rota']);
    expect(ids(out.rest)).toEqual(['lead', 'info']);
  });

  it('fixado vem primeiro, mesmo sendo só de Atenção, e nada se perde nem se repete', () => {
    const alerts = [alert('a', 'destructive'), alert('b', 'warning')];
    const out = splitDashboardAlerts(alerts, [alert('vencidas', 'warning')]);
    expect(ids(out.top)).toEqual(['vencidas', 'a']);
    expect(ids([...out.top, ...out.rest]).sort()).toEqual(['a', 'b', 'vencidas']);
  });

  it('sem alertas: os dois lugares vazios', () => {
    expect(splitDashboardAlerts([])).toEqual({top: [], rest: []});
  });
});
