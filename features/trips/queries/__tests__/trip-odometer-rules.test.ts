import {describe, expect, it, vi} from 'vitest';

// A conclusão dispara a integração financeira (import dinâmico); aqui só as
// regras de odômetro importam.
vi.mock('@/features/financial/services/integration-events', () => ({onTripCompleted: vi.fn()}));

import {mapDatabaseError} from '@/features/master/companies/utils/database-error';

import {
  assertCompletedTripOdometerUnchanged,
  COMPLETED_TRIP_ODOMETER_LOCKED,
  completeTrip,
  updateTripStatus,
} from '../trips';
import {completeTripSchema, correctTripOdometerSchema} from '../../validation';

/**
 * Migration 119 — regras de odômetro no servidor (o banco repete as mesmas
 * travas; ver database/tests/trip-odometer-119.sql).
 */

const COMPANY = 'company-1';
const TRIP = 'trip-1';
const PROFILE = 'profile-1';

interface StubOptions {
  trip: Record<string, unknown>;
  vehicle?: {initial_odometer_km: number; current_odometer_km: number};
  otherTrips?: Array<Record<string, unknown>>;
}

/** Cliente PostgREST mínimo: lê a viagem, o veículo e as outras viagens; grava updates. */
function createStub(options: StubOptions) {
  const updates: Array<{table: string; payload: Record<string, unknown>}> = [];
  const client = {
    from(table: string) {
      let mode: 'select' | 'update' | 'insert' = 'select';
      let payload: Record<string, unknown> = {};
      const result = () => {
        if (table === 'trips' && mode === 'update') {
          return {data: {...options.trip, ...payload}, error: null};
        }
        if (table === 'trips') return {data: options.trip, error: null};
        if (table === 'vehicles' && mode === 'select') {
          return {data: options.vehicle ?? {initial_odometer_km: 0, current_odometer_km: 0}, error: null};
        }
        return {data: {id: 'x'}, error: null};
      };
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        neq: () => chain,
        is: () => chain,
        in: () => chain,
        // Consulta aguardada sem single/maybeSingle: lista das outras viagens
        // do veículo (contexto de odômetro).
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve(resolve({data: options.otherTrips ?? [], error: null})),
        order: () => chain,
        limit: () => chain,
        update: (next: Record<string, unknown>) => {
          mode = 'update';
          payload = next;
          updates.push({table, payload: next});
          return chain;
        },
        insert: (next: Record<string, unknown>) => {
          mode = 'insert';
          updates.push({table, payload: next});
          return Promise.resolve({error: null});
        },
        maybeSingle: () => Promise.resolve(result()),
        single: () => Promise.resolve(result()),
      };
      return chain;
    },
  };
  return {client: client as never, updates};
}

function tripRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TRIP,
    company_id: COMPANY,
    trip_number: 'V-1',
    trip_status: 'in_progress',
    vehicle_id: 'vehicle-1',
    driver_id: null,
    initial_odometer_km: 1000,
    final_odometer_km: null,
    planned_distance_km: 980,
    created_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

const completedAt = '2026-12-05T12:00:00.000Z';

describe('Migration 119 — conclusão exige odômetro inicial e final', () => {
  it('recusa concluir sem veículo', async () => {
    const {client} = createStub({trip: tripRow({vehicle_id: null})});
    await expect(
      completeTrip(client, COMPANY, TRIP, {completedAt, initialOdometerKm: null, finalOdometerKm: 1500}, PROFILE),
    ).rejects.toThrow('Informe o veículo da viagem');
  });

  it('recusa concluir sem odômetro inicial (nem na viagem, nem informado)', async () => {
    const {client, updates} = createStub({trip: tripRow({initial_odometer_km: null})});
    await expect(
      completeTrip(client, COMPANY, TRIP, {completedAt, initialOdometerKm: null, finalOdometerKm: 1500}, PROFILE),
    ).rejects.toThrow('Informe o KM inicial');
    expect(updates).toEqual([]);
  });

  it('recusa final igual ou menor que o inicial', async () => {
    const {client} = createStub({trip: tripRow()});
    await expect(
      completeTrip(client, COMPANY, TRIP, {completedAt, initialOdometerKm: null, finalOdometerKm: 1000}, PROFILE),
    ).rejects.toThrow('maior que o KM inicial');
    await expect(
      completeTrip(client, COMPANY, TRIP, {completedAt, initialOdometerKm: null, finalOdometerKm: 900}, PROFILE),
    ).rejects.toThrow('maior que o KM inicial');
  });

  it('recusa trocar o KM inicial já registrado na conclusão', async () => {
    const {client} = createStub({trip: tripRow()});
    await expect(
      completeTrip(client, COMPANY, TRIP, {completedAt, initialOdometerKm: 1100, finalOdometerKm: 1500}, PROFILE),
    ).rejects.toThrow('não pode ser alterado na conclusão');
  });

  it('recusa inicial abaixo do odômetro de cadastro do veículo', async () => {
    const {client} = createStub({
      trip: tripRow({initial_odometer_km: null}),
      vehicle: {initial_odometer_km: 40000, current_odometer_km: 40000},
    });
    await expect(
      completeTrip(client, COMPANY, TRIP, {completedAt, initialOdometerKm: 100, finalOdometerKm: 500}, PROFILE),
    ).rejects.toThrow('odômetro de cadastro do veículo');
  });

  it('viagem iniciada sem KM inicial: grava o inicial informado junto com o final', async () => {
    const {client, updates} = createStub({
      trip: tripRow({initial_odometer_km: null}),
      vehicle: {initial_odometer_km: 0, current_odometer_km: 1000},
    });
    await completeTrip(client, COMPANY, TRIP, {completedAt, initialOdometerKm: 1000, finalOdometerKm: 1480}, PROFILE);
    const tripUpdate = updates.find((u) => u.table === 'trips');
    expect(tripUpdate?.payload).toMatchObject({
      trip_status: 'completed',
      initial_odometer_km: 1000,
      final_odometer_km: 1480,
    });
  });
});

describe('Migration 119 — viagem concluída protegida', () => {
  const completed = {
    tripStatus: 'completed' as const,
    vehicleId: 'vehicle-1',
    initialOdometerKm: 1000,
    finalOdometerKm: 1500,
  };

  it('edição comum não altera odômetro nem veículo de viagem concluída', () => {
    expect(() =>
      assertCompletedTripOdometerUnchanged(completed, {vehicleId: 'vehicle-1', initialOdometerKm: 1000, finalOdometerKm: 1500}),
    ).not.toThrow();
    expect(() =>
      assertCompletedTripOdometerUnchanged(completed, {vehicleId: 'vehicle-1', initialOdometerKm: 1000, finalOdometerKm: 1600}),
    ).toThrow(COMPLETED_TRIP_ODOMETER_LOCKED);
    expect(() =>
      assertCompletedTripOdometerUnchanged(completed, {vehicleId: 'vehicle-1', initialOdometerKm: null, finalOdometerKm: 1500}),
    ).toThrow(COMPLETED_TRIP_ODOMETER_LOCKED);
    expect(() =>
      assertCompletedTripOdometerUnchanged(completed, {vehicleId: 'vehicle-2', initialOdometerKm: 1000, finalOdometerKm: 1500}),
    ).toThrow('trocar o veículo');
  });

  it('viagem antiga concluída sem odômetro: edição comum não preenche KM (só a correção)', () => {
    const legacy = {...completed, initialOdometerKm: null, finalOdometerKm: null};
    expect(() =>
      assertCompletedTripOdometerUnchanged(legacy, {vehicleId: 'vehicle-1', initialOdometerKm: 2000, finalOdometerKm: 2300}),
    ).toThrow(COMPLETED_TRIP_ODOMETER_LOCKED);
    expect(() =>
      assertCompletedTripOdometerUnchanged(legacy, {vehicleId: 'vehicle-1', initialOdometerKm: null, finalOdometerKm: null}),
    ).not.toThrow();
  });

  it('viagens não concluídas seguem a edição normal', () => {
    expect(() =>
      assertCompletedTripOdometerUnchanged(
        {...completed, tripStatus: 'in_progress' as const},
        {vehicleId: 'vehicle-2', initialOdometerKm: 900, finalOdometerKm: null},
      ),
    ).not.toThrow();
  });

  it('status de viagem concluída não volta atrás', async () => {
    const {client, updates} = createStub({trip: tripRow({trip_status: 'completed', final_odometer_km: 1500})});
    await expect(updateTripStatus(client, COMPANY, TRIP, 'in_progress', PROFILE)).rejects.toThrow(
      'não pode voltar para outro status',
    );
    expect(updates).toEqual([]);
  });
});

describe('Migration 119 — validação dos formulários (zod)', () => {
  it('conclusão: final obrigatório e maior que o inicial informado', () => {
    expect(completeTripSchema.safeParse({completedAt, finalOdometerKm: ''}).success).toBe(false);
    expect(completeTripSchema.safeParse({completedAt, finalOdometerKm: -5}).success).toBe(false);
    expect(completeTripSchema.safeParse({completedAt, initialOdometerKm: 1000, finalOdometerKm: 1000}).success).toBe(false);
    const ok = completeTripSchema.safeParse({completedAt, initialOdometerKm: '1000', finalOdometerKm: '1480,5'});
    expect(ok.success && ok.data).toMatchObject({initialOdometerKm: 1000, finalOdometerKm: 1480.5});
  });

  it('correção: inicial, final > inicial e motivo com 10+ caracteres', () => {
    expect(correctTripOdometerSchema.safeParse({initialOdometerKm: 1000, finalOdometerKm: 1400, reason: 'curto'}).success).toBe(false);
    expect(
      correctTripOdometerSchema.safeParse({initialOdometerKm: 1000, finalOdometerKm: 900, reason: 'leitura conferida'}).success,
    ).toBe(false);
    expect(
      correctTripOdometerSchema.safeParse({initialOdometerKm: null, finalOdometerKm: 900, reason: 'leitura conferida'}).success,
    ).toBe(false);
    expect(
      correctTripOdometerSchema.safeParse({initialOdometerKm: 1000, finalOdometerKm: 1400, reason: 'leitura conferida'}).success,
    ).toBe(true);
  });
});

describe('Migration 119 — mensagens do banco chegam ao usuário', () => {
  it('remove o prefixo técnico das travas de odômetro', () => {
    expect(
      mapDatabaseError({code: '42501', message: 'Odômetro da viagem: uma viagem concluída não pode voltar para outro status.'}),
    ).toBe('Uma viagem concluída não pode voltar para outro status.');
    expect(mapDatabaseError({code: '23514', message: 'Odômetro da viagem: informe o odômetro inicial.'})).toBe(
      'Informe o odômetro inicial.',
    );
  });
});
