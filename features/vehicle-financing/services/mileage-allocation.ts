/**
 * Rateio mensal do financiamento por km (planejamento, seção 5).
 *
 * 1. Base por contrato, veículo e mês: o custo financeiro (decisão 3) — ou,
 *    só como indicador de referência, a parcela inteira ("custo de caixa").
 * 2. Km válido do veículo no mês: km REAL (odômetro final − inicial, mesma
 *    regra do DRE) das viagens concluídas, não excluídas, com completed_at no
 *    mês (fuso de negócio). É a competência da receita. Viagem sem odômetro não
 *    recebe rateio, mesmo com km planejado: o planejado aparece só como
 *    referência (`plannedKm`), fora da conta.
 * 3. Parte da viagem = base × km da viagem ÷ km do mês, com centavos pelo maior
 *    resto: a soma bate exatamente com a base.
 * 4. Sem km no mês (ou sem veículo vigente): "não rateado".
 *
 * Cada mês usa só o próprio km — nunca o de outro mês. Este motor NÃO substitui
 * nem altera o rateio operacional atual (allocate-operational-costs-by-mileage).
 * Calculado na leitura, sem gravar nada: viagem corrigida = próximo cálculo
 * correto, sem o que duplicar.
 */

import {
  resolveTripDistanceSource,
  resolveTripOperationalDistanceKm,
  resolveTripPlannedDistanceKm,
  type TripDistanceSource,
} from '@/features/trips/utils/trip-distance';

import type {InstallmentRef, VehicleMonthlyFigures} from './monthly-figures';
import {type Cents, distributeByLargestRemainder} from '../utils/cents';
import {competenceMonthOfInstant} from '../utils/civil-month';

export type AllocationBasis = 'financial_cost' | 'cash_reference';

export interface AllocationCostEntry {
  financingId: string;
  /** null = nenhum veículo vigente no fim do mês. */
  vehicleId: string | null;
  month: string;
  amountCents: Cents;
  installments: readonly InstallmentRef[];
}

export interface AllocationTrip {
  tripId: string;
  vehicleId: string | null;
  tripStatus: string;
  completedAt: string | null;
  deletedAt: string | null;
  initialOdometerKm: number | string | null;
  finalOdometerKm: number | string | null;
  plannedDistanceKm: number | string | null;
}

export interface TripAllocation {
  basis: AllocationBasis;
  financingId: string;
  vehicleId: string;
  month: string;
  tripId: string;
  amountCents: Cents;
  tripKm: number;
  monthKm: number;
  distanceSource: TripDistanceSource;
  installments: readonly InstallmentRef[];
}

export interface UnallocatedAmount {
  basis: AllocationBasis;
  financingId: string;
  vehicleId: string | null;
  month: string;
  amountCents: Cents;
  reason: 'NO_VEHICLE' | 'NO_MILEAGE';
  installments: readonly InstallmentRef[];
}

export interface VehicleMonthMileage {
  vehicleId: string;
  month: string;
  /** Km real usado no rateio (= odometerKm). */
  totalKm: number;
  odometerKm: number;
  /**
   * Km planejado das viagens concluídas no mês SEM odômetro: só transparência,
   * fora do rateio e do custo/km.
   */
  plannedKm: number;
  /** Viagens com km real (as que recebem rateio). */
  tripCount: number;
}

export interface MileageAllocationResult {
  basis: AllocationBasis;
  allocations: TripAllocation[];
  unallocated: UnallocatedAmount[];
  /** Km por veículo e mês, com a origem (qualidade) do km. */
  mileage: VehicleMonthMileage[];
  allocatedCents: Cents;
  unallocatedCents: Cents;
}

interface EligibleTrip {
  tripId: string;
  km: number;
  source: TripDistanceSource;
}

/**
 * Viagens que contam: concluídas, não excluídas, com veículo, data e km real
 * > 0. As sem km real mas com km planejado ficam à parte (`plannedOnlyKm`).
 */
function groupEligibleTrips(trips: readonly AllocationTrip[]) {
  const byVehicleMonth = new Map<string, EligibleTrip[]>();
  const plannedOnlyKm = new Map<string, number>();
  for (const trip of trips) {
    if (trip.tripStatus !== 'completed' || trip.deletedAt || !trip.vehicleId) continue;
    const month = competenceMonthOfInstant(trip.completedAt);
    if (!month) continue;
    const input = {
      initialOdometerKm: trip.initialOdometerKm,
      finalOdometerKm: trip.finalOdometerKm,
      plannedDistanceKm: trip.plannedDistanceKm,
    };
    const km = resolveTripOperationalDistanceKm(input);
    const key = `${trip.vehicleId}|${month}`;
    if (km <= 0) {
      const planned = resolveTripPlannedDistanceKm(trip.plannedDistanceKm);
      if (planned !== null && planned > 0) plannedOnlyKm.set(key, (plannedOnlyKm.get(key) ?? 0) + planned);
      continue;
    }
    const list = byVehicleMonth.get(key) ?? [];
    list.push({tripId: trip.tripId, km, source: resolveTripDistanceSource(input)});
    byVehicleMonth.set(key, list);
  }
  for (const list of byVehicleMonth.values()) list.sort((a, b) => a.tripId.localeCompare(b.tripId));
  return {byVehicleMonth, plannedOnlyKm};
}

export function allocateFinancingCostByMonthlyMileage(input: {
  basis: AllocationBasis;
  costs: readonly AllocationCostEntry[];
  trips: readonly AllocationTrip[];
}): MileageAllocationResult {
  const {byVehicleMonth: tripsByVehicleMonth, plannedOnlyKm} = groupEligibleTrips(input.trips);
  const allocations: TripAllocation[] = [];
  const unallocated: UnallocatedAmount[] = [];

  for (const cost of input.costs) {
    if (cost.amountCents === 0) continue;
    const common = {
      basis: input.basis,
      financingId: cost.financingId,
      month: cost.month,
      installments: cost.installments,
    };
    if (!cost.vehicleId) {
      unallocated.push({...common, vehicleId: null, amountCents: cost.amountCents, reason: 'NO_VEHICLE'});
      continue;
    }
    const trips = tripsByVehicleMonth.get(`${cost.vehicleId}|${cost.month}`) ?? [];
    if (trips.length === 0) {
      unallocated.push({...common, vehicleId: cost.vehicleId, amountCents: cost.amountCents, reason: 'NO_MILEAGE'});
      continue;
    }
    const monthKm = trips.reduce((sum, t) => sum + t.km, 0);
    const parts = distributeByLargestRemainder(cost.amountCents, trips.map((t) => t.km));
    trips.forEach((trip, k) => {
      allocations.push({
        ...common,
        vehicleId: cost.vehicleId!,
        tripId: trip.tripId,
        amountCents: parts[k]!,
        tripKm: trip.km,
        monthKm,
        distanceSource: trip.source,
      });
    });
  }

  const mileageKeys = new Set([...tripsByVehicleMonth.keys(), ...plannedOnlyKm.keys()]);
  const mileage: VehicleMonthMileage[] = [...mileageKeys]
    .map((key) => {
      const [vehicleId, month] = key.split('|') as [string, string];
      const trips = tripsByVehicleMonth.get(key) ?? [];
      const realKm = trips.reduce((s, t) => s + t.km, 0);
      return {
        vehicleId,
        month,
        totalKm: realKm,
        odometerKm: realKm,
        plannedKm: plannedOnlyKm.get(key) ?? 0,
        tripCount: trips.length,
      };
    })
    .sort((a, b) => a.vehicleId.localeCompare(b.vehicleId) || a.month.localeCompare(b.month));

  return {
    basis: input.basis,
    allocations,
    unallocated,
    mileage,
    allocatedCents: allocations.reduce((s, a) => s + a.amountCents, 0),
    unallocatedCents: unallocated.reduce((s, u) => s + u.amountCents, 0),
  };
}

/**
 * Monta as bases do rateio a partir dos números por veículo: custo financeiro
 * (entra no resultado) ou parcela inteira (só referência de caixa, decisão 3).
 */
export function costsFromVehicleFigures(
  figures: readonly VehicleMonthlyFigures[],
  basis: AllocationBasis,
): AllocationCostEntry[] {
  return figures.map((f) => ({
    financingId: f.financingId,
    vehicleId: f.vehicleId,
    month: f.month,
    amountCents: basis === 'financial_cost' ? f.financialCostCents : f.installmentTotalCents,
    installments: f.installments,
  }));
}

/** Custo por km de um veículo no mês (centavos por km); null sem km. */
export function costPerKmCents(amountCents: Cents, monthKm: number): number | null {
  return monthKm > 0 ? amountCents / monthKm : null;
}

/** Soma por viagem (todas as linhas de rateio de uma viagem). */
export function totalsByTrip(allocations: readonly TripAllocation[]): Map<string, Cents> {
  const totals = new Map<string, Cents>();
  for (const a of allocations) totals.set(a.tripId, (totals.get(a.tripId) ?? 0) + a.amountCents);
  return totals;
}
