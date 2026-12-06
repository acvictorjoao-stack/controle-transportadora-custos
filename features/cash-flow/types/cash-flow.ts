import type {FinancialEntry, FinancialEntryStatus} from '@/features/financial/types';

import type {CASH_FLOW_STATUSES, CASH_FLOW_TYPES} from '../constants';

export type CashFlowType = (typeof CASH_FLOW_TYPES)[number];
export type CashFlowStatus = (typeof CASH_FLOW_STATUSES)[number];

export interface CashFlowListFilters {
  cashFlowType?: CashFlowType;
  entryStatus?: CashFlowStatus;
  dateFrom?: string;
  dateTo?: string;
}

export interface CashFlowSummary {
  entradasRecebidas: number;
  saidasPagas: number;
  saldoAtual: number;
  aReceber: number;
  aPagar: number;
  saldoProjetado: number;
}

export interface CashFlowLineData {
  lineId: string;
  status: FinancialEntryStatus;
  movementDate: string;
  /** Valor da linha; estorno de recebimento é negativo. */
  amount: number;
}

/**
 * Origem opcional com linhas na view do Fluxo de Caixa sem lançamento em
 * financial_entries (financial_entry_id nulo). Só entra quando a página a
 * informa; sem ela, as consultas e os totais são exatamente os de sempre.
 */
export interface CashFlowExternalSource {
  /** Valor de source_module na view. */
  sourceModule: string;
  /** Tipo da linha (filtro "Tipo" e sinal no saldo). */
  cashFlowType: CashFlowType;
  /** Rótulo exibido sob a descrição (a origem). */
  originLabel: string;
  /** Link da linha, resolvido no servidor a partir do line_id. */
  hrefForLine: (lineId: string) => string | null;
}

export interface CashFlowExternalOrigin {
  label: string;
  href: string | null;
}

export interface CashFlowQueryOptions {
  externalSources?: readonly CashFlowExternalSource[];
}

export interface CashFlowLine extends FinancialEntry {
  /** Identifica a linha: um título pode gerar várias. */
  lineId: string;
  cashFlowType: CashFlowType;
  personName: string | null;
  movementDate: string;
  entrada: number | null;
  saida: number | null;
  signedAmount: number;
  /** Estorno de recebimento: exibido na coluna Entrada, com valor negativo. */
  isReceiptReversal: boolean;
  runningBalance: number;
  /** Linha de origem externa (sem lançamento financeiro); ausente nas demais. */
  externalOrigin?: CashFlowExternalOrigin | null;
}

export interface PaginatedCashFlow {
  items: CashFlowLine[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type {FinancialEntryStatus};
