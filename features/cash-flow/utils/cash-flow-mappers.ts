import {ACCOUNTS_PAYABLE_SOURCE_MODULE} from '@/features/accounts-payable/constants';
import {ACCOUNTS_RECEIVABLE_SOURCE_MODULE} from '@/features/accounts-receivable/constants';
import type {FinancialEntry, FinancialEntryStatus} from '@/features/financial/types';
import {getReceivableBalance} from '@/features/financial/utils/receivable-balance';

import type {
  CashFlowExternalSource,
  CashFlowLine,
  CashFlowLineData,
  CashFlowType,
} from '../types';

type CashFlowTypeInput = {
  sourceModule: FinancialEntry['sourceModule'];
  entryType: FinancialEntry['entryType'];
};

export function getCashFlowType(entry: CashFlowTypeInput): CashFlowType | null {
  if (entry.sourceModule === ACCOUNTS_RECEIVABLE_SOURCE_MODULE || entry.entryType === 'revenue') {
    return 'recebimento';
  }
  if (entry.sourceModule === ACCOUNTS_PAYABLE_SOURCE_MODULE || entry.entryType === 'expense') {
    return 'pagamento';
  }
  return null;
}

export function getCashFlowPerson(entry: FinancialEntry): string | null {
  const type = getCashFlowType(entry);
  if (type === 'recebimento') {
    return entry.client ?? entry.customerName ?? null;
  }
  if (type === 'pagamento') {
    return entry.supplier ?? null;
  }
  return entry.client ?? entry.supplier ?? entry.customerName ?? null;
}

/** Valor do lançamento: pago quando quitado; saldo em aberto nos demais casos. */
export function getCashFlowAmount(entry: FinancialEntry): number {
  if (entry.entryStatus === 'paid' && entry.paidAmount != null) {
    return Number(entry.paidAmount);
  }
  return getReceivableBalance(entry);
}

/** Valor com sinal: estorno de recebimento chega negativo e reduz a entrada. */
export function getCashFlowSignedLineAmount(
  type: CashFlowType | null,
  lineAmount: number,
): number {
  if (type === 'recebimento') return lineAmount;
  if (type === 'pagamento') return -lineAmount;
  return 0;
}

/**
 * Estorno de recebimento: linha de recebimento, baixada, com valor negativo.
 * Na view `financial_cash_flow_lines` só o movimento `receipt_reversal` produz
 * essa combinação (linhas em aberto e baixas sem movimento nunca são negativas).
 */
export function isReceiptReversalLine(
  type: CashFlowType | null,
  status: FinancialEntryStatus,
  lineAmount: number,
): boolean {
  return type === 'recebimento' && status === 'paid' && lineAmount < 0;
}

export interface CashFlowLineColumns {
  entrada: number | null;
  saida: number | null;
  signedAmount: number;
  isReceiptReversal: boolean;
}

/**
 * Coluna em que a linha aparece. O estorno de recebimento fica na coluna
 * Entrada com valor negativo (ele desfaz uma entrada, não é uma saída); o
 * valor com sinal e o saldo acumulado não mudam.
 */
export function getCashFlowLineColumns(
  type: CashFlowType | null,
  status: FinancialEntryStatus,
  lineAmount: number,
): CashFlowLineColumns {
  const signedAmount = getCashFlowSignedLineAmount(type, lineAmount);
  if (isReceiptReversalLine(type, status, lineAmount)) {
    return {entrada: signedAmount, saida: null, signedAmount, isReceiptReversal: true};
  }
  return {
    entrada: signedAmount >= 0 ? signedAmount : null,
    saida: signedAmount < 0 ? Math.abs(signedAmount) : null,
    signedAmount,
    isReceiptReversal: false,
  };
}

export function mapCashFlowLine(
  entry: FinancialEntry,
  line: CashFlowLineData,
  runningBalance: number,
): CashFlowLine {
  const cashFlowType = getCashFlowType(entry) ?? 'pagamento';
  const columns = getCashFlowLineColumns(cashFlowType, line.status, line.amount);

  return {
    ...entry,
    entryStatus: line.status,
    lineId: line.lineId,
    cashFlowType,
    personName: getCashFlowPerson(entry),
    movementDate: line.movementDate,
    entrada: columns.entrada,
    saida: columns.saida,
    signedAmount: columns.signedAmount,
    isReceiptReversal: columns.isReceiptReversal,
    runningBalance,
  };
}

/** Colunas da view usadas para montar uma linha de origem externa. */
export interface CashFlowExternalLineRow {
  lineId: string;
  companyId: string;
  status: FinancialEntry['entryStatus'];
  movementDate: string;
  /** Valor da linha na view; estorno chega negativo. */
  amount: number;
  description: string | null;
  supplier: string | null;
  client: string | null;
  dueDate: string | null;
}

/**
 * Linha de origem externa (sem lançamento em financial_entries): os campos do
 * lançamento ficam vazios; tipo e sinal vêm da origem, como nas demais linhas.
 */
export function mapExternalCashFlowLine(
  row: CashFlowExternalLineRow,
  source: CashFlowExternalSource,
  runningBalance: number,
): CashFlowLine {
  const columns = getCashFlowLineColumns(source.cashFlowType, row.status, row.amount);
  const entry: FinancialEntry = {
    id: row.lineId,
    companyId: row.companyId,
    branchId: null,
    branchName: null,
    vehicleId: null,
    vehiclePlate: null,
    driverId: null,
    driverName: null,
    tripId: null,
    tripNumber: null,
    fuelRecordId: null,
    maintenanceRecordId: null,
    tireId: null,
    customerId: null,
    customerContractId: null,
    customerName: null,
    categoryId: null,
    categoryName: null,
    categorySlug: null,
    costCenterId: null,
    costCenterName: null,
    entryType: source.cashFlowType === 'recebimento' ? 'revenue' : 'expense',
    entryStatus: row.status,
    description: row.description,
    referenceNumber: null,
    supplierId: null,
    supplier: row.supplier,
    client: row.client,
    amount: Math.abs(row.amount),
    currency: 'BRL',
    entryDate: row.movementDate,
    dueDate: row.dueDate,
    paidAt: null,
    paidAmount: null,
    adjustmentTotal: 0,
    tripChargeKey: null,
    reversedEntryId: null,
    sourceModule: source.sourceModule,
    sourceId: null,
    isSystemGenerated: true,
    installmentNumber: null,
    installmentTotal: null,
    notes: null,
    externalId: null,
    integrationSource: null,
    metadata: {},
    status: 'active',
    createdAt: '',
    updatedAt: '',
  };

  return {
    ...entry,
    lineId: row.lineId,
    cashFlowType: source.cashFlowType,
    personName:
      source.cashFlowType === 'recebimento' ? (row.client ?? null) : (row.supplier ?? null),
    movementDate: row.movementDate,
    entrada: columns.entrada,
    saida: columns.saida,
    signedAmount: columns.signedAmount,
    isReceiptReversal: columns.isReceiptReversal,
    runningBalance,
    externalOrigin: {label: source.originLabel, href: source.hrefForLine(row.lineId)},
  };
}
