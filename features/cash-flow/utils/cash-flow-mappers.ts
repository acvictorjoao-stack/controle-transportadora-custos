import {ACCOUNTS_PAYABLE_SOURCE_MODULE} from '@/features/accounts-payable/constants';
import {ACCOUNTS_RECEIVABLE_SOURCE_MODULE} from '@/features/accounts-receivable/constants';
import type {FinancialEntry} from '@/features/financial/types';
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

export function mapCashFlowLine(
  entry: FinancialEntry,
  line: CashFlowLineData,
  runningBalance: number,
): CashFlowLine {
  const cashFlowType = getCashFlowType(entry) ?? 'pagamento';
  const signedAmount = getCashFlowSignedLineAmount(cashFlowType, line.amount);

  return {
    ...entry,
    entryStatus: line.status,
    lineId: line.lineId,
    cashFlowType,
    personName: getCashFlowPerson(entry),
    movementDate: line.movementDate,
    entrada: signedAmount >= 0 ? signedAmount : null,
    saida: signedAmount < 0 ? Math.abs(signedAmount) : null,
    signedAmount,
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
  const signedAmount = getCashFlowSignedLineAmount(source.cashFlowType, row.amount);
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
    entrada: signedAmount >= 0 ? signedAmount : null,
    saida: signedAmount < 0 ? Math.abs(signedAmount) : null,
    signedAmount,
    runningBalance,
    externalOrigin: {label: source.originLabel, href: source.hrefForLine(row.lineId)},
  };
}
