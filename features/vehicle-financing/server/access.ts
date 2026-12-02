/**
 * Acesso ao módulo no servidor: empresa atual, habilitação do módulo e
 * permissões — pelas mesmas funções SQL que a RLS e as RPCs usam
 * (company_module_enabled e vehicle_financing_allowed, migration 115).
 * O company_id nunca vem do cliente.
 */

import type {SupabaseClient} from '@supabase/supabase-js';

import {getCompanyAccessContext, getCurrentCompanyId, getServerSupabaseClient} from '@/lib/auth/company';

import {type FinancingAction, VEHICLE_FINANCING_MODULE_CODE} from '../constants';

export interface FinancingAccess {
  supabase: SupabaseClient;
  companyId: string;
  moduleEnabled: boolean;
  can: Record<FinancingAction, boolean>;
}

const ACTIONS: FinancingAction[] = ['read', 'create', 'update', 'delete'];

export async function isFinancingModuleEnabled(supabase: SupabaseClient, companyId: string): Promise<boolean> {
  const {data, error} = await supabase.rpc('company_module_enabled', {
    p_company_id: companyId,
    p_module_code: VEHICLE_FINANCING_MODULE_CODE,
  });
  // Função ausente (ambiente sem a 115) ou erro: módulo indisponível.
  if (error) return false;
  return data === true;
}

async function financingAllowed(supabase: SupabaseClient, companyId: string, action: FinancingAction): Promise<boolean> {
  const {data, error} = await supabase.rpc('vehicle_financing_allowed', {
    p_company_id: companyId,
    p_action: action,
  });
  if (error) return false;
  return data === true;
}

/** null = sem sessão ou sem empresa. */
export async function getFinancingAccess(): Promise<FinancingAccess | null> {
  const supabase = await getServerSupabaseClient();
  const companyId = await getCurrentCompanyId(supabase);
  if (!companyId) return null;
  const access = await getCompanyAccessContext(supabase, companyId);
  if (!access) return null;

  const moduleEnabled = await isFinancingModuleEnabled(supabase, companyId);
  if (!moduleEnabled) {
    return {supabase, companyId, moduleEnabled, can: {read: false, create: false, update: false, delete: false}};
  }
  const results = await Promise.all(ACTIONS.map((action) => financingAllowed(supabase, companyId, action)));
  const can = Object.fromEntries(ACTIONS.map((action, k) => [action, results[k]!])) as Record<FinancingAction, boolean>;
  return {supabase, companyId, moduleEnabled, can};
}
