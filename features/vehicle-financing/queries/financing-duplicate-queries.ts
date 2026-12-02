/**
 * Conciliação (etapa 5): contas a pagar manuais que parecem parcela de
 * veículo financiado — mesmo veículo, valor igual ao da parcela e vencimento
 * no mesmo mês (migration 116, vehicle_financing_duplicate_candidates).
 * A função exige o módulo habilitado, financiamentos:read e financeiro:read.
 * Só aponta; nada é corrigido.
 */

import type {SupabaseClient} from '@supabase/supabase-js';

export const FINANCING_DUPLICATES_LIMIT = 500;

export interface FinancingDuplicateCandidate {
  financialEntryId: string;
  entryDescription: string | null;
  entryAmount: number;
  entryDueDate: string | null;
  entryStatus: string;
  vehicleId: string;
  /** Nulo quando quem consulta não lê veículos (RLS). */
  vehiclePlate: string | null;
  financingId: string;
  financingTitle: string;
  installmentId: string;
  installmentNumber: number;
  installmentCount: number;
  installmentDueDate: string;
  installmentTotal: number;
}

interface CandidateRow {
  financial_entry_id: string;
  entry_description: string | null;
  entry_amount: number | string;
  entry_due_date: string | null;
  entry_status: string;
  vehicle_id: string;
  vehicle_plate: string | null;
  financing_id: string;
  financing_title: string;
  installment_id: string;
  installment_number: number;
  installment_count: number;
  installment_due_date: string;
  installment_total: number | string;
}

export function mapFinancingDuplicateRow(row: CandidateRow): FinancingDuplicateCandidate {
  return {
    financialEntryId: row.financial_entry_id,
    entryDescription: row.entry_description,
    entryAmount: Number(row.entry_amount),
    entryDueDate: row.entry_due_date,
    entryStatus: row.entry_status,
    vehicleId: row.vehicle_id,
    vehiclePlate: row.vehicle_plate,
    financingId: row.financing_id,
    financingTitle: row.financing_title,
    installmentId: row.installment_id,
    installmentNumber: Number(row.installment_number),
    installmentCount: Number(row.installment_count),
    installmentDueDate: row.installment_due_date,
    installmentTotal: Number(row.installment_total),
  };
}

export interface FinancingDuplicatesResult {
  candidates: FinancingDuplicateCandidate[];
  /** Bateu no limite: pode haver mais do que os listados. */
  truncated: boolean;
}

/** Período pelo vencimento da parcela (YYYY-MM-DD, inclusivo). */
export async function getFinancingDuplicateCandidates(
  supabase: SupabaseClient,
  companyId: string,
  period: {dateFrom?: string; dateTo?: string},
): Promise<FinancingDuplicatesResult> {
  const {data, error} = await supabase.rpc('vehicle_financing_duplicate_candidates', {
    p_company_id: companyId,
    p_from: period.dateFrom ?? null,
    p_to: period.dateTo ?? null,
    p_limit: FINANCING_DUPLICATES_LIMIT,
  });
  if (error) {
    console.error('[vehicle-financing] duplicate candidates failed', {code: error.code, message: error.message});
    throw new Error('Não foi possível conferir as possíveis duplicidades de financiamento.');
  }
  const candidates = ((data ?? []) as CandidateRow[]).map(mapFinancingDuplicateRow);
  return {candidates, truncated: candidates.length >= FINANCING_DUPLICATES_LIMIT};
}
