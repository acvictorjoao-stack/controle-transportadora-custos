/**
 * Mensagens das RPCs da migration 115 para o usuário. As RPCs já levantam
 * textos em português (raise exception); aqui só traduzimos os erros genéricos
 * do PostgreSQL/PostgREST e escondemos detalhes técnicos.
 */

export interface RpcErrorLike {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}

const UNIQUE_CONTRACT_NUMBER = 'idx_vehicle_financings_contract_number';

export function mapFinancingRpcError(error: RpcErrorLike | null | undefined, fallback: string): string {
  if (!error) return fallback;
  const message = error.message ?? '';
  const code = error.code ?? '';

  if (message.includes(UNIQUE_CONTRACT_NUMBER) || (code === '23505' && message.includes('contract_number'))) {
    return 'Já existe um contrato ativo com este número para o mesmo credor.';
  }
  if (code === '42501' && /permission denied|row-level security/i.test(message)) {
    return 'Você não tem permissão para esta operação, ou o módulo não está habilitado para a empresa.';
  }
  if (code === 'PGRST202' || /Could not find the function/i.test(message)) {
    return 'O módulo de financiamentos não está disponível neste ambiente.';
  }
  if (code === '22003' || /numeric field overflow/i.test(message)) {
    return 'Valor acima do limite aceito.';
  }
  if (code === '23514' || code === '23P01' || code === '22023' || code === '42501' || code === '23505') {
    // Mensagens escritas nas RPCs e nos triggers da migration 115.
    return message || fallback;
  }
  return fallback;
}
