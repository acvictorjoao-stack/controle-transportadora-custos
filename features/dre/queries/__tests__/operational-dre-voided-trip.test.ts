import {describe, expect, it} from 'vitest';

import {VOIDED_TRIP_FILTER, VOIDED_TRIP_JOIN} from '@/features/financial/queries/voided-trip';

import {calculateOperationalDre} from '../../services/operational-dre-calculator';
import type {OperationalDreTripRow} from '../../types';
import {
  fetchOperationalDreExpenses,
  fetchOperationalDreUnlinkedVehicleExpenses,
} from '../operational-dre-data';

type Call = {columns: string; ors: string[]; filters: unknown[][]};

const row = (id: string, amount: number, trip_id: string | null) => ({
  id,
  amount,
  trip_id,
  vehicle_id: 'vehicle-1',
  driver_id: null,
  customer_id: null,
  source_module: 'fuel',
  cost_center_id: null,
  financial_categories: null,
});

/** Devolve `voided` só para a consulta que faz o join com a viagem. */
function fakeSupabase(rows: unknown[], voided: unknown[]) {
  const calls: Call[] = [];
  const from = () => {
    const call: Call = {columns: '', ors: [], filters: []};
    calls.push(call);
    const chain: Record<string, unknown> = {};
    chain.select = (columns: string) => ((call.columns = columns), chain);
    chain.or = (expr: string) => (call.ors.push(expr), chain);
    for (const op of ['eq', 'is', 'in', 'gte', 'lte', 'not']) {
      chain[op] = (...args: unknown[]) => (call.filters.push([op, ...args]), chain);
    }
    chain.order = () => chain;
    chain.range = async () => {
      const data = call.columns.includes(VOIDED_TRIP_JOIN) ? voided : rows;
      return {data, error: null, count: data.length};
    };
    return chain;
  };
  return {client: {from} as never, calls};
}

const period = {dateFrom: '2026-12-01', dateTo: '2026-12-31'};
const trip = {
  id: 'trip-done',
  vehicleId: 'vehicle-1',
  contractedFreightValue: 1000,
  actualFreightValue: null,
  distanceKm: 100,
} as OperationalDreTripRow;

describe('custo de viagem cancelada na DRE', () => {
  it('entra no custo do período como custo sem viagem', async () => {
    const {client, calls} = fakeSupabase(
      [row('done', 300, 'trip-done')],
      [row('cancelled', 200, 'trip-cancelled')],
    );
    const expenses = await fetchOperationalDreExpenses(client, 'company-1', {
      filters: period,
      tripIds: ['trip-done'],
    });

    expect(expenses.map(({id, tripId}) => [id, tripId])).toEqual([
      ['done', 'trip-done'],
      ['cancelled', null],
    ]);
    const dre = calculateOperationalDre([trip], expenses, period);
    expect(dre.costs.totalOperatingCosts).toBe(500);
    expect(dre.result.operatingProfit).toBe(500);

    const voided = calls[1];
    expect(voided.ors).toEqual([VOIDED_TRIP_FILTER]);
    expect(voided.filters).toEqual(
      expect.arrayContaining([
        ['eq', 'company_id', 'company-1'],
        ['gte', 'entry_date', '2026-12-01'],
        ['lte', 'entry_date', '2026-12-31'],
      ]),
    );
  });

  it('viagem em andamento não é buscada: só canceladas e excluídas', () => {
    expect(VOIDED_TRIP_FILTER).toBe('trip_status.eq.cancelled,deleted_at.not.is.null');
  });

  it('respeita os filtros da tela e fica de fora com filtro de rota', async () => {
    const byVehicle = fakeSupabase([], []);
    await fetchOperationalDreExpenses(byVehicle.client, 'company-1', {
      filters: {...period, vehicleId: 'vehicle-1', branchId: 'branch-1'},
    });
    expect(byVehicle.calls[1].filters).toEqual(
      expect.arrayContaining([
        ['eq', 'vehicle_id', 'vehicle-1'],
        ['eq', 'branch_id', 'branch-1'],
      ]),
    );

    const byRoute = fakeSupabase([], []);
    await fetchOperationalDreExpenses(byRoute.client, 'company-1', {
      filters: {...period, routeId: 'route-1'},
      tripIds: ['trip-done'],
    });
    expect(byRoute.calls).toHaveLength(1);
  });

  it('entra também na base do rateio por KM do veículo', async () => {
    const {client} = fakeSupabase([row('free', 50, null)], [row('cancelled', 200, 'trip-x')]);
    const expenses = await fetchOperationalDreUnlinkedVehicleExpenses(
      client,
      'company-1',
      ['vehicle-1'],
      period,
    );
    expect(expenses.map(({id, tripId}) => [id, tripId])).toEqual([
      ['free', null],
      ['cancelled', null],
    ]);
  });
});
