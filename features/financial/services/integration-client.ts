import type {SupabaseClient} from '@supabase/supabase-js';

import {logError} from '@/lib/logging/error-logger';
import {createAdminClient} from '@/supabase/server/admin';

/** Mostrado quando o registro foi salvo, mas o lançamento financeiro não acompanhou. */
export const FINANCIAL_SYNC_WARNING =
  'O registro foi salvo, mas o lançamento financeiro não foi atualizado. Confira o Financeiro ou edite e salve novamente para tentar.';

export interface FinancialSyncOptions {
  /** Cliente usado só nos lançamentos automáticos. Padrão: o da sessão. */
  client?: SupabaseClient;
  /** Chamado quando a sincronização falha; o registro de origem já foi salvo. */
  onFailure?: () => void;
}

/**
 * Cliente dos lançamentos automáticos (abastecimento, manutenção e pneu).
 *
 * O lançamento é consequência do registro de origem, não um ato no módulo
 * Financeiro: quem pode lançar um abastecimento gera o custo mesmo sem
 * permissão no Financeiro. Por isso a gravação é do servidor.
 *
 * Só chame em Server Action, DEPOIS de conferir a empresa da sessão e a
 * permissão no módulo de origem. As consultas da integração filtram sempre por
 * `company_id` e registram o usuário em created_by/updated_by.
 *
 * Sem a chave do servidor, volta ao cliente da sessão (vale a permissão do usuário).
 */
export function getFinancialIntegrationClient(sessionClient: SupabaseClient): SupabaseClient {
  try {
    return createAdminClient() as unknown as SupabaseClient;
  } catch (error) {
    logError(
      error instanceof Error ? error : new Error(String(error)),
      'financial.integrationClient',
    );
    return sessionClient;
  }
}
