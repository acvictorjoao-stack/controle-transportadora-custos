export type DatabaseErrorCategory =
  | 'unique_violation'
  | 'foreign_key_violation'
  | 'check_violation'
  | 'not_null_violation'
  | 'insufficient_privilege'
  | 'rls_or_permission'
  | 'raise_exception'
  | 'postgrest_no_rows'
  | 'unknown';

export type DatabaseErrorLike = {
  code?: string | null;
  message?: string | null;
};

function isUniqueViolation(error: {code?: string | null}): boolean {
  return error.code === '23505';
}

/**
 * Classifica apenas quando o código/mensagem comprova a categoria.
 * Não inventa "trigger" ou "RLS" sem evidência explícita.
 */
export function classifyDatabaseError(error: DatabaseErrorLike): DatabaseErrorCategory {
  const code = (error.code ?? '').trim();
  const message = (error.message ?? '').toLowerCase();

  if (code === '23505') return 'unique_violation';
  if (code === '23503') return 'foreign_key_violation';
  if (code === '23514') return 'check_violation';
  if (code === '23502') return 'not_null_violation';
  if (code === 'P0001') return 'raise_exception';
  if (code === 'PGRST116') return 'postgrest_no_rows';
  if (
    message.includes('row-level security') ||
    message.includes('violates row-level security')
  ) {
    return 'rls_or_permission';
  }
  if (code === '42501') return 'insufficient_privilege';

  return 'unknown';
}

/** Remove PII/segredos de textos de erro antes de logar ou anexar a diagnósticos. */
export function sanitizeDatabaseErrorText(value: string): string {
  return value
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[email]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, '[jwt]')
    .replace(/\bsb_[a-z]+_[A-Za-z0-9_]+/g, '[key]')
    .replace(/\b(password|senha|token)\s*[:=]\s*\S+/gi, '[redacted]')
    .replace(/\b(service_role|SUPABASE_SERVICE_ROLE_KEY)\b/gi, '[redacted]')
    // CPF com ou sem máscara (11 dígitos)
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[cpf]')
    // Sequências longas de dígitos (CNH / documentos) — 9+ dígitos
    .replace(/\b\d{9,}\b/g, '[digits]')
    .slice(0, 240);
}

export function formatSafeDatabaseDiagnostic(error: DatabaseErrorLike): string {
  const code = (error.code ?? '').trim() || 'none';
  const category = classifyDatabaseError(error);
  const message = sanitizeDatabaseErrorText(error.message ?? '').trim();
  return message
    ? `db_error code=${code} category=${category} message=${message}`
    : `db_error code=${code} category=${category}`;
}

/**
 * Mensagens de produto das regras de título a receber (migrations 106 e 107).
 * Lista fechada: outros erros do banco continuam com o texto genérico.
 */
const RECEIVABLE_BUSINESS_ERRORS = [
  'Esta viagem tem recebimentos.',
  'Esta viagem tem movimentos financeiros.',
  'Esta viagem já possui receita lançada.',
  'Informe o cliente para gerar o título do frete.',
  'Cliente não pertence a esta empresa.',
  'Este título é controlado pela viagem de origem.',
  'Este título não pode ser excluído.',
  'Título com movimentos só muda por ajuste ou estorno.',
  'Use o registro de recebimento',
  'O valor excede o saldo em aberto do título.',
  'A data do recebimento não pode ser futura.',
  'Somente títulos em aberto podem receber pagamentos.',
  'O novo valor é',
  'Este recebimento já foi estornado.',
  'Título cancelado não pode ser ajustado.',
  'Informe o motivo',
  'Informe um valor válido.',
  'Sem permissão para esta operação.',
  'Conta a receber não encontrada.',
  'Recebimento não encontrado.',
  'Chave de operação já utilizada.',
  'Viagem com cobrança não pode mudar de empresa.',
  'Título antigo com recebimento',
] as const;

/**
 * Mensagens de produto da despesa da viagem integrada ao financeiro
 * (migration 111). Lista fechada, como a do título a receber.
 */
const TRIP_EXPENSE_BUSINESS_ERRORS = [
  'O pagamento desta despesa já foi registrado no Financeiro.',
  'Esta despesa tem movimento de caixa.',
  'Informe quem pagou: esta despesa já está integrada ao financeiro.',
  'Despesa de viagem não pode mudar de empresa.',
  'Viagem não pertence a esta empresa.',
  'Lançamentos de despesa de viagem nascem da própria despesa, na viagem.',
  'Para estornar uma despesa de viagem, exclua ou altere a despesa na viagem.',
  'Lançamento de despesa de viagem não pode ser excluído.',
  'O estorno de uma despesa de viagem não pode ser alterado.',
  'Altere a despesa na viagem: este lançamento é controlado por ela.',
  'Este lançamento já nasce pago pela despesa da viagem.',
  'Para cancelar, exclua ou altere a despesa na viagem.',
] as const;

/**
 * Exclusão lógica de veículo barrada no banco (migration 116): veículo com
 * vínculo vigente ou futuro a contrato de financiamento ativo.
 */
const VEHICLE_DELETE_BUSINESS_ERRORS = [
  'Este veículo está vinculado a contrato de financiamento ativo.',
] as const;

/** Restrições de "quem pagou" em trip_expenses (migration 111). */
const TRIP_EXPENSE_CHECK_MESSAGES: Array<[string, string]> = [
  ['trip_expenses_paid_by_check', 'Quem pagou a despesa é inválido.'],
  ['trip_expenses_payment_method_check', 'Forma de pagamento da despesa inválida.'],
  [
    'trip_expenses_payment_combination_check',
    'Esta forma de pagamento não combina com quem pagou a despesa.',
  ],
  [
    'trip_expenses_supplier_credit_requires_due_date',
    'Informe o vencimento da compra a prazo.',
  ],
];

/**
 * Travas do odômetro das viagens (migration 119): mensagens de produto, com o
 * prefixo removido.
 */
const TRIP_ODOMETER_ERROR_PREFIX = 'Odômetro da viagem: ';
const TRIP_ODOMETER_AUDIT_ERRORS = [
  'O registro de correção de odômetro não pode ser alterado.',
  'O registro de correção de odômetro não pode ser excluído.',
] as const;

export function mapDatabaseError(error: {code?: string; message: string}): string {
  if (error.message?.startsWith(TRIP_ODOMETER_ERROR_PREFIX)) {
    const text = error.message.slice(TRIP_ODOMETER_ERROR_PREFIX.length).trim();
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  if (TRIP_ODOMETER_AUDIT_ERRORS.some((text) => error.message?.startsWith(text))) {
    return error.message;
  }

  if (RECEIVABLE_BUSINESS_ERRORS.some((text) => error.message?.startsWith(text))) {
    return error.message;
  }

  if (TRIP_EXPENSE_BUSINESS_ERRORS.some((text) => error.message?.startsWith(text))) {
    return error.message;
  }

  if (VEHICLE_DELETE_BUSINESS_ERRORS.some((text) => error.message?.startsWith(text))) {
    return error.message;
  }

  if (error.code === '23514') {
    const match = TRIP_EXPENSE_CHECK_MESSAGES.find(([constraint]) =>
      error.message?.includes(constraint),
    );
    if (match) return match[1];
  }

  if (isUniqueViolation(error)) {
    if (error.message.includes('idx_companies_slug')) {
      return 'Este slug já está em uso.';
    }
    if (error.message.includes('idx_companies_tax_id_active')) {
      return 'Este CNPJ já está cadastrado.';
    }
    if (error.message.includes('idx_branches_company_code_active')) {
      return 'Este código de filial já está em uso.';
    }
    if (error.message.includes('idx_vehicles_company_plate_active')) {
      return 'Esta placa já está cadastrada nesta empresa.';
    }
    if (error.message.includes('idx_drivers_company_cpf_active')) {
      return 'Este CPF já está cadastrado nesta empresa.';
    }
    if (error.message.includes('idx_drivers_company_cnh_active')) {
      return 'Esta CNH já está cadastrada nesta empresa.';
    }
    return 'Já existe um registro com estes dados.';
  }

  return 'Não foi possível concluir a operação.';
}

/**
 * Erro de banco com mensagem de produto inalterada + diagnóstico técnico sanitizado.
 * `message` permanece igual a `mapDatabaseError` para não mudar o UX do app.
 */
export class MappedDatabaseError extends Error {
  readonly code: string | null;
  readonly category: DatabaseErrorCategory;
  readonly safeDiagnostic: string;
  readonly userMessage: string;

  constructor(error: DatabaseErrorLike) {
    const rawMessage = error.message ?? '';
    const userMessage = mapDatabaseError({
      code: error.code ?? undefined,
      message: rawMessage,
    });
    super(userMessage);
    this.name = 'MappedDatabaseError';
    this.userMessage = userMessage;
    this.code = (error.code ?? '').trim() || null;
    this.category = classifyDatabaseError(error);
    this.safeDiagnostic = formatSafeDatabaseDiagnostic(error);
  }
}

export function toMappedDatabaseError(error: DatabaseErrorLike): MappedDatabaseError {
  return new MappedDatabaseError(error);
}

/** Motivo de abort sanitizado para seed/logs (sem PII). */
export function formatAbortReasonFromUnknown(error: unknown): string {
  if (error instanceof MappedDatabaseError) {
    return `${error.userMessage} [${error.safeDiagnostic}]`;
  }
  if (error instanceof Error) {
    return sanitizeDatabaseErrorText(error.message);
  }
  return sanitizeDatabaseErrorText(String(error));
}
