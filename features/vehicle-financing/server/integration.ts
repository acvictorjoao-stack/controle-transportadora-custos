/**
 * Pontos de integração do módulo com telas existentes (etapa 6). Tudo é
 * condicional: sem módulo habilitado ou sem financiamentos:read, as telas
 * existentes ficam exatamente como hoje.
 */

import type {SupabaseClient} from '@supabase/supabase-js';

import {VEHICLE_FINANCING_MODULE_CODE} from '../constants';
import {isFinancingModuleEnabled} from './access';

export interface FinancingReadContext {
  enabled: boolean;
  canRead: boolean;
}

/** Módulo habilitado para a empresa E usuário com financiamentos:read. */
export async function getFinancingReadContext(supabase: SupabaseClient, companyId: string): Promise<FinancingReadContext> {
  try {
    const enabled = await isFinancingModuleEnabled(supabase, companyId);
    if (!enabled) return {enabled: false, canRead: false};
    const {data, error} = await supabase.rpc('vehicle_financing_allowed', {p_company_id: companyId, p_action: 'read'});
    return {enabled: true, canRead: !error && data === true};
  } catch {
    return {enabled: false, canRead: false};
  }
}

export const VEHICLE_DELETE_UNVERIFIABLE =
  'Este veículo pode estar vinculado a um financiamento, e sua conta não tem acesso ao módulo de financiamentos para conferir. Peça a exclusão a quem tem esse acesso.';

export const VEHICLE_DELETE_CHECK_FAILED =
  'Não foi possível confirmar se este veículo está vinculado a um financiamento. Por segurança, a exclusão foi bloqueada; tente novamente em instantes.';

/**
 * Exclusão de veículo (lógica, por deleted_at — o RESTRICT do banco não
 * dispara): bloqueia quando o veículo tem vínculo vigente ou futuro com
 * contrato ativo. Empresa sem o módulo habilitado: nada muda (null).
 * Retorna a mensagem de bloqueio, ou null quando pode excluir.
 *
 * Fail-closed (etapa 5): se a consulta "módulo habilitado?" ou qualquer
 * leitura seguinte falhar, a exclusão é bloqueada. O banco também barra a
 * exclusão (gatilho da migration 116); esta checagem dá a mensagem com o
 * contrato a quem pode vê-lo.
 */
export async function getVehicleDeletionBlock(
  supabase: SupabaseClient,
  companyId: string,
  vehicleId: string,
  today: string,
): Promise<string | null> {
  try {
    return await checkVehicleDeletion(supabase, companyId, vehicleId, today);
  } catch {
    return VEHICLE_DELETE_CHECK_FAILED;
  }
}

async function checkVehicleDeletion(
  supabase: SupabaseClient,
  companyId: string,
  vehicleId: string,
  today: string,
): Promise<string | null> {
  // Consulta direta, sem isFinancingModuleEnabled: lá o erro vira "desligado".
  const {data: enabled, error: enabledError} = await supabase.rpc('company_module_enabled', {
    p_company_id: companyId,
    p_module_code: VEHICLE_FINANCING_MODULE_CODE,
  });
  if (enabledError) return VEHICLE_DELETE_CHECK_FAILED;
  if (enabled !== true) return null;

  const {data: canRead, error: canReadError} = await supabase.rpc('vehicle_financing_allowed', {
    p_company_id: companyId,
    p_action: 'read',
  });
  if (canReadError) return VEHICLE_DELETE_CHECK_FAILED;
  if (canRead !== true) return VEHICLE_DELETE_UNVERIFIABLE;

  const {data: links, error} = await supabase
    .from('vehicle_financing_vehicles')
    .select('financing_id, end_date')
    .eq('company_id', companyId)
    .eq('vehicle_id', vehicleId);
  if (error) return VEHICLE_DELETE_CHECK_FAILED;
  const open = ((links ?? []) as {financing_id: string; end_date: string | null}[]).filter(
    (l) => l.end_date === null || l.end_date >= today,
  );
  if (open.length === 0) return null;

  const {data: contracts, error: contractsError} = await supabase
    .from('vehicle_financings')
    .select('id, title, status')
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .eq('status', 'active')
    .in('id', [...new Set(open.map((l) => l.financing_id))]);
  if (contractsError) return VEHICLE_DELETE_CHECK_FAILED;
  const active = (contracts ?? []) as {id: string; title: string}[];
  if (active.length === 0) return null;
  const titles = active.map((c) => `"${c.title}"`).join(', ');
  return `Este veículo está vinculado a contrato de financiamento ativo (${titles}). Troque o veículo do contrato ou encerre o contrato antes de excluir.`;
}
