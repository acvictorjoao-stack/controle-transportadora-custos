/**
 * Custo ligado a uma viagem cancelada ou excluída.
 *
 * A DRE só reconhece custo vinculado de viagem concluída. Uma viagem que não vai
 * mais ser concluída nunca entraria, mas o dinheiro foi gasto: o custo dela vale
 * como custo sem viagem, na data do lançamento. Viagem em andamento continua de
 * fora até ser concluída.
 *
 * Uso: acrescentar VOIDED_TRIP_JOIN ao SELECT de `financial_entries` e filtrar
 * com `.or(VOIDED_TRIP_FILTER, {referencedTable: VOIDED_TRIP_ALIAS})`.
 */
export const VOIDED_TRIP_ALIAS = 'voided_trip';
export const VOIDED_TRIP_JOIN = `${VOIDED_TRIP_ALIAS}:trip_id!inner (id)`;
export const VOIDED_TRIP_FILTER = 'trip_status.eq.cancelled,deleted_at.not.is.null';
