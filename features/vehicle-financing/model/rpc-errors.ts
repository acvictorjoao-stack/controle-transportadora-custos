/**
 * Mensagens das RPCs da migration 115 para o usuário. As RPCs já levantam
 * textos em português (raise exception); aqui só traduzimos os erros genéricos
 * do PostgreSQL/PostgREST e escondemos detalhes técnicos.
 *
 * Etapa 8 (achado E4-B1): os códigos 23514/23P01/23505 também chegam do
 * próprio PostgreSQL quando uma constraint da tabela barra a gravação, com
 * nome de tabela e de constraint no texto. Esses textos nunca vão para a tela:
 * viram uma mensagem conhecida (pelo nome da constraint) ou a genérica.
 */

export interface RpcErrorLike {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}

const UNIQUE_CONTRACT_NUMBER = 'idx_vehicle_financings_contract_number';

/** Texto gerado pelo PostgreSQL (não pelas RPCs) ao violar uma constraint. */
const POSTGRES_CONSTRAINT_TEXT =
  /violates (check|exclusion|unique|foreign key|not-null) constraint|duplicate key value|conflicting key value|null value in column/i;

export const FINANCING_CONSTRAINT_GENERIC =
  'Os dados não foram aceitos pelas regras do contrato. Revise os valores e tente de novo.';

/** Constraints da 115 com mensagem própria; as demais caem na genérica. */
const CONSTRAINT_MESSAGES: Record<string, string> = {
  vehicle_financings_creditor_check: 'Informe o credor.',
  vehicle_financings_title_check: 'Informe o título do contrato.',
  vehicle_financings_amounts_check: 'Valores do contrato inválidos: a parcela precisa ser maior que zero.',
  vehicle_financings_count_check: 'A quantidade de parcelas vai de 1 a 360.',
  vehicle_financings_dates_check: 'O fim previsto não pode ser anterior ao 1º vencimento.',
  vehicle_financings_rate_check: 'Taxa de juros inválida.',
  vehicle_financings_computed_needs_rate_check: 'Price e SAC exigem a taxa de juros do contrato.',
  vehicle_financings_clause_text_check: 'Transcreva a cláusula do contrato que define a ordem de aplicação.',
  vehicle_financings_request_key: 'Este contrato já foi enviado. Atualize a página antes de tentar de novo.',
  vehicle_financing_vehicles_share_check: 'Cada veículo precisa de percentual maior que 0 e até 100.',
  vehicle_financing_vehicles_period_check: 'O fim do vínculo não pode ser anterior ao início.',
  vehicle_financing_installments_number_key: 'Número de parcela repetido no contrato.',
  vehicle_financing_installments_amounts_check: 'Valores da parcela inválidos.',
  vehicle_financing_installments_composition_check:
    'Juros e principal precisam somar o valor da parcela (ou ficar em branco).',
  vehicle_financing_payments_amounts_check: 'Valores do pagamento inválidos.',
  idx_vehicle_financing_payments_idempotency: 'Este pagamento já foi registrado. Atualize a página.',
  idx_vehicle_financing_payments_single_reversal: 'Este pagamento já foi estornado.',
};

function constraintName(message: string): string | null {
  const match = /constraint "([a-z0-9_]+)"/i.exec(message);
  return match ? match[1]! : null;
}

export function isPostgresConstraintText(message: string | null | undefined): boolean {
  return POSTGRES_CONSTRAINT_TEXT.test(message ?? '');
}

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
  if (isPostgresConstraintText(message)) {
    // Texto técnico do PostgreSQL (tabela/constraint): nunca vai para a tela.
    const name = constraintName(message);
    return (name && CONSTRAINT_MESSAGES[name]) || FINANCING_CONSTRAINT_GENERIC;
  }
  if (code === '23514' || code === '23P01' || code === '22023' || code === '42501' || code === '23505') {
    // Mensagens escritas nas RPCs e nos triggers da migration 115.
    return message || fallback;
  }
  return fallback;
}
