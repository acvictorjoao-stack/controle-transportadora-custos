/**
 * Constantes da interface do módulo de Financiamento de Veículos (etapa 4).
 * O motor de cálculo (services/, utils/, types.ts) não depende deste arquivo.
 */

import type {
  AllocationSource,
  AmortizationSystem,
  CompositionSource,
  FinancingStatus,
  InstallmentStatus,
} from './types';

/** Código do módulo em company_enabled_modules (migration 115). */
export const VEHICLE_FINANCING_MODULE_CODE = 'vehicle_financing';

/**
 * Marcador incluído na lista de permissões do menu quando a empresa tem o
 * módulo habilitado. Sem ele, nenhum item `financiamentos:*` aparece, nem para
 * quem tem todas as permissões. É só apresentação: o servidor e a RLS
 * conferem a habilitação de novo em toda leitura e gravação.
 */
export const VEHICLE_FINANCING_NAV_MODULE_MARKER = 'module:vehicle_financing';

export type FinancingAction = 'read' | 'create' | 'update' | 'delete';

export const FINANCING_PERMISSIONS: Record<FinancingAction, string> = {
  read: 'financiamentos:read',
  create: 'financiamentos:create',
  update: 'financiamentos:update',
  delete: 'financiamentos:delete',
};

export const FINANCING_STATUS_LABELS: Record<FinancingStatus, string> = {
  active: 'Ativo',
  settled: 'Quitado',
  renegotiated: 'Renegociado',
  cancelled: 'Cancelado',
};

export const AMORTIZATION_SYSTEM_LABELS: Record<AmortizationSystem, string> = {
  price: 'Price (parcela fixa)',
  sac: 'SAC (amortização constante)',
  other: 'Outro sistema',
  unknown: 'Não informado',
};

export const INSTALLMENT_STATUS_LABELS: Record<InstallmentStatus, string> = {
  pending: 'Em aberto',
  partially_paid: 'Paga parcialmente',
  paid: 'Paga',
  cancelled: 'Cancelada',
};

export const COMPOSITION_SOURCE_LABELS: Record<CompositionSource, string> = {
  informed: 'Informada pelo credor',
  computed_price: 'Calculada (Price)',
  computed_sac: 'Calculada (SAC)',
  unknown: 'Composição não informada',
};

export const ALLOCATION_SOURCE_LABELS: Record<AllocationSource, string> = {
  creditor_statement: 'Discriminação do credor',
  contract_clause: 'Cláusula do contrato',
  legal_default: 'Juros antes do capital (art. 354 CC)',
  unknown_composition: 'Sem composição: nada aplicado a juros ou principal',
};

export const PAYMENT_METHODS = [
  'pix',
  'bank_transfer',
  'boleto',
  'cash',
  'card',
  'debit_account',
  'other',
] as const;

export type FinancingPaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<FinancingPaymentMethod, string> = {
  pix: 'PIX',
  bank_transfer: 'Transferência',
  boleto: 'Boleto',
  cash: 'Dinheiro',
  card: 'Cartão',
  debit_account: 'Débito em conta',
  other: 'Outro',
};

export const HISTORY_ENTITY_LABELS: Record<string, string> = {
  financing: 'Contrato',
  vehicle_link: 'Veículo vinculado',
  installment: 'Parcela',
  payment: 'Pagamento',
};

export const HISTORY_ACTION_LABELS: Record<string, string> = {
  insert: 'Inclusão',
  update: 'Alteração',
};

/** Abas da tela de parcelas (tela C do planejamento). */
export const INSTALLMENT_TABS = ['pendentes', 'vencidas', 'pagas', 'todas'] as const;
export type InstallmentTab = (typeof INSTALLMENT_TABS)[number];

export const INSTALLMENT_TAB_LABELS: Record<InstallmentTab, string> = {
  pendentes: 'Pendentes',
  vencidas: 'Vencidas',
  pagas: 'Pagas',
  todas: 'Todas',
};

/**
 * Permissão exigida para ABRIR comprovantes: a policy financial_files_select
 * (migration 097) libera a leitura do bucket financial-files só com
 * financeiro:read. Sem ela, a tela não mostra o link.
 */
export const RECEIPT_READ_PERMISSION = 'financeiro:read';

export type ReceiptAccess = 'none' | 'link' | 'denied';

/** Link do comprovante: só para quem a policy deixa ler. */
export function receiptAccess(receiptPath: string | null, canReadReceipts: boolean): ReceiptAccess {
  if (!receiptPath) return 'none';
  return canReadReceipts ? 'link' : 'denied';
}

/** Prefixo do arquivo de comprovante no bucket financial-files. */
export const RECEIPT_FILE_PREFIX = 'vehicle-financing-receipt';

export const RECEIPT_ACCEPTED_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;

export const INSTALLMENTS_PAGE_SIZE = 20;
