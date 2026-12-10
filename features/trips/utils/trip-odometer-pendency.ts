/**
 * Pendências de quilometragem de viagens concluídas (migration 119).
 *
 * Só classifica: nunca inventa KM nem troca o planejado pelo real. Viagem
 * pendente fica fora do custo/KM e do rateio até alguém com a permissão
 * trips:odometer_correct registrar as leituras reais pela correção auditada.
 */

import {resolveTripPlannedDistanceKm} from './trip-distance';

export type TripOdometerIssue =
  | 'missing_both'
  | 'missing_initial'
  | 'missing_final'
  | 'not_increasing'
  | 'invalid_value'
  | 'missing_vehicle';

export const TRIP_ODOMETER_ISSUE_LABELS: Record<TripOdometerIssue, string> = {
  missing_both: 'Sem odômetro inicial e final',
  missing_initial: 'Sem odômetro inicial',
  missing_final: 'Sem odômetro final',
  not_increasing: 'Final menor ou igual ao inicial',
  invalid_value: 'Leitura inválida (negativa)',
  missing_vehicle: 'Sem veículo',
};

export interface TripOdometerReading {
  vehicleId: string | null;
  initialOdometerKm: number | string | null | undefined;
  finalOdometerKm: number | string | null | undefined;
}

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : Number.NaN;
}

/**
 * Problema do odômetro de uma viagem concluída, ou `null` quando o KM real é
 * válido (final > inicial, ambos ≥ 0, com veículo).
 */
export function classifyTripOdometer(reading: TripOdometerReading): TripOdometerIssue | null {
  const initial = toNumber(reading.initialOdometerKm);
  const final = toNumber(reading.finalOdometerKm);
  if (initial === null && final === null) return 'missing_both';
  if (initial === null) return 'missing_initial';
  if (final === null) return 'missing_final';
  if (Number.isNaN(initial) || Number.isNaN(final) || initial < 0 || final < 0) return 'invalid_value';
  if (final <= initial) return 'not_increasing';
  if (!reading.vehicleId) return 'missing_vehicle';
  return null;
}

export interface TripOdometerPendencyRow {
  id: string;
  tripNumber: string;
  completedAt: string | null;
  vehicleId: string | null;
  vehicleLabel: string | null;
  routeLabel: string | null;
  customerLabel: string | null;
  initialOdometerKm: number | null;
  finalOdometerKm: number | null;
  /** KM planejado da rota: só referência, nunca usado como realizado. */
  plannedDistanceKm: number | null;
  issue: TripOdometerIssue;
}

export interface TripOdometerPendencySource extends TripOdometerReading {
  id: string;
  tripNumber: string;
  completedAt: string | null;
  vehicleLabel: string | null;
  routeLabel: string | null;
  customerLabel: string | null;
  plannedDistanceKm: number | string | null | undefined;
}

function finiteOrNull(value: number | string | null | undefined): number | null {
  const num = toNumber(value);
  return num === null || Number.isNaN(num) ? null : num;
}

/** Pendências ordenadas pela conclusão mais recente primeiro. */
export function buildTripOdometerPendencies(
  trips: readonly TripOdometerPendencySource[],
): TripOdometerPendencyRow[] {
  const rows: TripOdometerPendencyRow[] = [];
  for (const trip of trips) {
    const issue = classifyTripOdometer(trip);
    if (!issue) continue;
    rows.push({
      id: trip.id,
      tripNumber: trip.tripNumber,
      completedAt: trip.completedAt,
      vehicleId: trip.vehicleId,
      vehicleLabel: trip.vehicleLabel,
      routeLabel: trip.routeLabel,
      customerLabel: trip.customerLabel,
      initialOdometerKm: finiteOrNull(trip.initialOdometerKm),
      finalOdometerKm: finiteOrNull(trip.finalOdometerKm),
      plannedDistanceKm: resolveTripPlannedDistanceKm(trip.plannedDistanceKm),
      issue,
    });
  }
  return rows.sort(
    (a, b) =>
      (b.completedAt ?? '').localeCompare(a.completedAt ?? '') || a.tripNumber.localeCompare(b.tripNumber),
  );
}

export function summarizeTripOdometerPendencies(rows: readonly TripOdometerPendencyRow[]) {
  const byIssue = Object.fromEntries(
    (Object.keys(TRIP_ODOMETER_ISSUE_LABELS) as TripOdometerIssue[]).map((issue) => [issue, 0]),
  ) as Record<TripOdometerIssue, number>;
  for (const row of rows) byIssue[row.issue] += 1;
  return {
    total: rows.length,
    withPlannedOnly: rows.filter((row) => row.plannedDistanceKm !== null && row.plannedDistanceKm > 0).length,
    byIssue,
  };
}
