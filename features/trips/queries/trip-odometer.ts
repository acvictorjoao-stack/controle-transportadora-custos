import type {SupabaseClient} from '@supabase/supabase-js';

import {mapDatabaseError} from '@/features/master/companies/utils/database-error';
import {fetchAllPagedRows} from '@/lib/supabase/fetch-all-pages';

import type {Trip} from '../types';
import {
  buildTripOdometerPendencies,
  type TripOdometerPendencyRow,
} from '../utils/trip-odometer-pendency';
import type {CorrectTripOdometerInput} from '../validation';
import {getTripById} from './trips';

/** Registro de auditoria de uma correção de odômetro (migration 119). */
export interface TripOdometerCorrection {
  id: string;
  tripId: string;
  previousInitialOdometerKm: number | null;
  previousFinalOdometerKm: number | null;
  newInitialOdometerKm: number;
  newFinalOdometerKm: number;
  reason: string;
  correctedBy: string;
  correctedByName: string | null;
  correctedAt: string;
}

interface TripOdometerCorrectionRow {
  id: string;
  trip_id: string;
  previous_initial_odometer_km: number | string | null;
  previous_final_odometer_km: number | string | null;
  new_initial_odometer_km: number | string;
  new_final_odometer_km: number | string;
  reason: string;
  corrected_by: string;
  corrected_by_name: string | null;
  corrected_at: string;
}

const numOrNull = (value: number | string | null): number | null =>
  value === null ? null : Number(value);

/**
 * Correção excepcional do odômetro de viagem concluída. Toda a regra está na
 * RPC correct_trip_odometer (SECURITY DEFINER): permissão
 * trips:odometer_correct, motivo, validações de leitura e auditoria na mesma
 * transação. Aqui só se confirma que a viagem é da empresa ativa.
 */
export async function correctTripOdometer(
  supabase: SupabaseClient,
  companyId: string,
  tripId: string,
  input: CorrectTripOdometerInput,
): Promise<Trip> {
  const current = await getTripById(supabase, companyId, tripId);
  if (!current) throw new Error('Viagem não encontrada.');
  if (current.tripStatus !== 'completed') {
    throw new Error('A correção de KM vale só para viagens concluídas; edite a viagem normalmente.');
  }

  const {error} = await supabase.rpc('correct_trip_odometer', {
    p_trip_id: tripId,
    p_initial_odometer_km: input.initialOdometerKm,
    p_final_odometer_km: input.finalOdometerKm,
    p_reason: input.reason,
  });
  if (error) throw new Error(mapDatabaseError(error));

  const updated = await getTripById(supabase, companyId, tripId);
  if (!updated) throw new Error('Viagem não encontrada.');
  return updated;
}

export async function listTripOdometerCorrections(
  supabase: SupabaseClient,
  companyId: string,
  tripId: string,
): Promise<TripOdometerCorrection[]> {
  const {data, error} = await supabase
    .from('trip_odometer_corrections')
    .select(
      'id, trip_id, previous_initial_odometer_km, previous_final_odometer_km, new_initial_odometer_km, new_final_odometer_km, reason, corrected_by, corrected_by_name, corrected_at',
    )
    .eq('company_id', companyId)
    .eq('trip_id', tripId)
    .order('corrected_at', {ascending: false});

  if (error) throw new Error(mapDatabaseError(error));

  return ((data ?? []) as TripOdometerCorrectionRow[]).map((row) => ({
    id: row.id,
    tripId: row.trip_id,
    previousInitialOdometerKm: numOrNull(row.previous_initial_odometer_km),
    previousFinalOdometerKm: numOrNull(row.previous_final_odometer_km),
    newInitialOdometerKm: Number(row.new_initial_odometer_km),
    newFinalOdometerKm: Number(row.new_final_odometer_km),
    reason: row.reason,
    correctedBy: row.corrected_by,
    correctedByName: row.corrected_by_name,
    correctedAt: row.corrected_at,
  }));
}

interface PendencyTripRow {
  id: string;
  trip_number: string;
  completed_at: string | null;
  vehicle_id: string | null;
  initial_odometer_km: number | string | null;
  final_odometer_km: number | string | null;
  planned_distance_km: number | string | null;
  client_name: string | null;
  route: string | null;
  vehicles: {plate: string | null; fleet_number: string | null} | null;
  routes: {name: string | null; planned_distance_km: number | string | null} | null;
  customers: {legal_name: string | null; trade_name: string | null} | null;
}

/**
 * Levantamento (somente leitura) das viagens concluídas sem KM real válido.
 * Não altera nada. O KM planejado vem só como referência.
 */
export async function listTripOdometerPendencies(
  supabase: SupabaseClient,
  companyId: string,
): Promise<TripOdometerPendencyRow[]> {
  const rows = await fetchAllPagedRows<PendencyTripRow>(
    async (from, to) => {
      const result = await supabase
        .from('trips')
        .select(
          `id, trip_number, completed_at, vehicle_id, initial_odometer_km, final_odometer_km,
           planned_distance_km, client_name, route,
           vehicles:vehicle_id (plate, fleet_number),
           routes:route_id (name, planned_distance_km),
           customers:customer_id (legal_name, trade_name)`,
          {count: 'exact'},
        )
        .eq('company_id', companyId)
        .eq('trip_status', 'completed')
        .is('deleted_at', null)
        .order('id', {ascending: true})
        .range(from, to);
      return {
        data: (result.data ?? null) as unknown as PendencyTripRow[] | null,
        error: result.error,
        count: result.count,
      };
    },
    {mapError: (error) => new Error(mapDatabaseError(error))},
  );

  return buildTripOdometerPendencies(
    rows.map((row) => ({
      id: row.id,
      tripNumber: row.trip_number,
      completedAt: row.completed_at,
      vehicleId: row.vehicle_id,
      vehicleLabel: row.vehicles?.plate ?? row.vehicles?.fleet_number ?? null,
      routeLabel: row.routes?.name ?? row.route ?? null,
      customerLabel: row.customers?.trade_name ?? row.customers?.legal_name ?? row.client_name ?? null,
      initialOdometerKm: row.initial_odometer_km,
      finalOdometerKm: row.final_odometer_km,
      plannedDistanceKm: row.planned_distance_km ?? row.routes?.planned_distance_km ?? null,
    })),
  );
}
