import {describe, expect, it} from 'vitest';

import {
  buildTripOdometerPendencies,
  classifyTripOdometer,
  summarizeTripOdometerPendencies,
} from '../trip-odometer-pendency';

describe('Migration 119 — classificação das pendências de KM', () => {
  it('classifica cada situação sem inventar KM', () => {
    expect(classifyTripOdometer({vehicleId: 'v', initialOdometerKm: 1000, finalOdometerKm: 1480})).toBeNull();
    expect(classifyTripOdometer({vehicleId: 'v', initialOdometerKm: null, finalOdometerKm: null})).toBe('missing_both');
    expect(classifyTripOdometer({vehicleId: 'v', initialOdometerKm: null, finalOdometerKm: 1480})).toBe('missing_initial');
    expect(classifyTripOdometer({vehicleId: 'v', initialOdometerKm: 1000, finalOdometerKm: null})).toBe('missing_final');
    expect(classifyTripOdometer({vehicleId: 'v', initialOdometerKm: 1000, finalOdometerKm: 1000})).toBe('not_increasing');
    expect(classifyTripOdometer({vehicleId: 'v', initialOdometerKm: 1000, finalOdometerKm: 900})).toBe('not_increasing');
    expect(classifyTripOdometer({vehicleId: 'v', initialOdometerKm: -1, finalOdometerKm: 900})).toBe('invalid_value');
    expect(classifyTripOdometer({vehicleId: 'v', initialOdometerKm: 'abc', finalOdometerKm: 900})).toBe('invalid_value');
    expect(classifyTripOdometer({vehicleId: null, initialOdometerKm: 1000, finalOdometerKm: 1480})).toBe('missing_vehicle');
  });

  it('lista só as pendentes, com o planejado apenas como referência', () => {
    const rows = buildTripOdometerPendencies([
      {
        id: 'a', tripNumber: 'V202600022', completedAt: '2026-11-05T12:00:00Z', vehicleId: 'v1',
        vehicleLabel: 'HML1G07', routeLabel: 'Imperatriz → Belém', customerLabel: 'Cliente 1',
        initialOdometerKm: null, finalOdometerKm: null, plannedDistanceKm: 980,
      },
      {
        id: 'b', tripNumber: 'V202600007', completedAt: '2026-09-28T12:00:00Z', vehicleId: 'v1',
        vehicleLabel: 'HML1G07', routeLabel: null, customerLabel: null,
        initialOdometerKm: 1000, finalOdometerKm: 1410, plannedDistanceKm: 410,
      },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tripNumber: 'V202600022',
      issue: 'missing_both',
      initialOdometerKm: null,
      finalOdometerKm: null,
      plannedDistanceKm: 980,
    });
    expect(summarizeTripOdometerPendencies(rows)).toMatchObject({total: 1, withPlannedOnly: 1});
  });
});
