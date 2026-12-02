/**
 * Conversão das linhas do banco (snake_case, numeric em reais) para os tipos
 * da interface (centavos inteiros). Funções puras, testadas.
 */

import type {FinancingPaymentMethod} from '../constants';
import {describeInstallment, hasValidPayment} from '../services/balance';
import type {
  AllocationSource,
  AmortizationSystem,
  CompositionSource,
  FinancingStatus,
  InstallmentStatus,
  PaymentAllocationRule,
  PaymentKind,
  RatePeriod,
} from '../types';
import {toCents} from '../utils/cents';
import type {
  FinancingContract,
  FinancingHistoryView,
  FinancingInstallmentView,
  FinancingPaymentView,
  FinancingVehicleLinkView,
} from './view-types';

type Numeric = number | string;

export interface FinancingRow {
  id: string;
  title: string;
  creditor_name: string;
  supplier_id: string | null;
  contract_number: string | null;
  contract_date: string;
  first_due_date: string;
  expected_end_date: string;
  financed_amount: Numeric;
  down_payment: Numeric;
  installment_count: number;
  installment_amount: Numeric;
  interest_rate: Numeric | null;
  rate_period: string | null;
  amortization_system: string;
  allows_partial_payment: boolean;
  payment_allocation_rule: string;
  allocation_clause_text: string | null;
  vehicle_split_mode: string;
  status: string;
  notes: string | null;
  created_at: string;
}

export interface LinkRow {
  id: string;
  vehicle_id: string;
  share_percent: Numeric;
  start_date: string;
  end_date: string | null;
  notes: string | null;
  vehicles?: {plate: string | null; model: string | null} | {plate: string | null; model: string | null}[] | null;
}

export interface InstallmentRow {
  id: string;
  financing_id: string;
  number: number;
  due_date: string;
  principal_amount: Numeric | null;
  interest_amount: Numeric | null;
  charges_amount: Numeric;
  total_amount: Numeric;
  composition_source: string;
  status: string;
  paid_total: Numeric;
  applied_interest_total: Numeric;
  applied_principal_total: Numeric;
  applied_charges_total: Numeric;
  cancelled_at: string | null;
  notes: string | null;
}

export interface PaymentRow {
  id: string;
  installment_id: string;
  kind: string;
  reverses_payment_id: string | null;
  payment_date: string;
  amount: Numeric;
  late_charges_amount: Numeric;
  applied_interest: Numeric;
  applied_principal: Numeric;
  applied_charges: Numeric;
  unapplied_amount: Numeric;
  allocation_source: string;
  payment_method: string | null;
  receipt_path: string | null;
  reason: string | null;
  notes: string | null;
  created_at: string;
}

export interface HistoryRow {
  id: string;
  entity: string;
  entity_id: string;
  action: string;
  changes: unknown;
  created_at: string;
}

const cents = (value: Numeric | null | undefined): number => (value === null || value === undefined ? 0 : toCents(value));
const centsOrNull = (value: Numeric | null | undefined): number | null =>
  value === null || value === undefined ? null : toCents(value);

export function mapFinancingRow(row: FinancingRow): FinancingContract {
  return {
    id: row.id,
    title: row.title,
    creditorName: row.creditor_name,
    supplierId: row.supplier_id,
    contractNumber: row.contract_number,
    contractDate: row.contract_date,
    firstDueDate: row.first_due_date,
    expectedEndDate: row.expected_end_date,
    financedCents: cents(row.financed_amount),
    downPaymentCents: cents(row.down_payment),
    installmentCount: row.installment_count,
    installmentCents: cents(row.installment_amount),
    interestRate: row.interest_rate === null ? null : Number(row.interest_rate),
    ratePeriod: (row.rate_period as RatePeriod | null) ?? null,
    amortizationSystem: row.amortization_system as AmortizationSystem,
    allowsPartialPayment: row.allows_partial_payment,
    paymentAllocationRule: row.payment_allocation_rule as PaymentAllocationRule,
    allocationClauseText: row.allocation_clause_text,
    vehicleSplitMode: row.vehicle_split_mode === 'percent' ? 'percent' : 'single',
    status: row.status as FinancingStatus,
    notes: row.notes,
    createdAt: row.created_at,
  };
}

function firstEmbedded<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

export function mapLinkRow(row: LinkRow): FinancingVehicleLinkView {
  const vehicle = firstEmbedded(row.vehicles);
  return {
    id: row.id,
    vehicleId: row.vehicle_id,
    plate: vehicle?.plate ?? null,
    model: vehicle?.model ?? null,
    sharePercent: Number(row.share_percent),
    startDate: row.start_date,
    endDate: row.end_date,
    notes: row.notes,
  };
}

export function mapPaymentRow(row: PaymentRow, reversedIds: ReadonlySet<string>, installmentNumber: number | null): FinancingPaymentView {
  return {
    id: row.id,
    installmentId: row.installment_id,
    kind: row.kind as PaymentKind,
    reversesPaymentId: row.reverses_payment_id,
    paymentDate: row.payment_date,
    amountCents: cents(row.amount),
    lateChargesCents: cents(row.late_charges_amount),
    appliedInterestCents: cents(row.applied_interest),
    appliedPrincipalCents: cents(row.applied_principal),
    appliedChargesCents: cents(row.applied_charges),
    unappliedCents: cents(row.unapplied_amount),
    installmentNumber,
    allocationSource: row.allocation_source as AllocationSource,
    paymentMethod: (row.payment_method as FinancingPaymentMethod | null) ?? null,
    receiptPath: row.receipt_path,
    reason: row.reason,
    notes: row.notes,
    createdAt: row.created_at,
    reversed: reversedIds.has(row.id),
  };
}

/** Ids dos pagamentos que já têm estorno. */
export function reversedPaymentIds(rows: readonly Pick<PaymentRow, 'kind' | 'reverses_payment_id'>[]): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.kind === 'reversal' && row.reverses_payment_id) ids.add(row.reverses_payment_id);
  }
  return ids;
}

export function mapInstallmentRow(
  row: InstallmentRow,
  today: string,
  payments: readonly FinancingPaymentView[] = [],
): FinancingInstallmentView {
  const base = {
    id: row.id,
    financingId: row.financing_id,
    number: row.number,
    dueDate: row.due_date,
    principalCents: centsOrNull(row.principal_amount),
    interestCents: centsOrNull(row.interest_amount),
    chargesCents: cents(row.charges_amount),
    totalCents: cents(row.total_amount),
    compositionSource: row.composition_source as CompositionSource,
    status: row.status as InstallmentStatus,
    paidTotalCents: cents(row.paid_total),
    appliedInterestCents: cents(row.applied_interest_total),
    appliedPrincipalCents: cents(row.applied_principal_total),
    appliedChargesCents: cents(row.applied_charges_total),
  };
  const view = describeInstallment(base, today);
  return {
    ...base,
    notes: row.notes,
    cancelledAt: row.cancelled_at,
    openCents: view.openCents,
    isOverdue: view.isOverdue,
    daysOverdue: view.daysOverdue,
    hasValidPayment: hasValidPayment(row.id, payments),
  };
}

export function mapHistoryRow(row: HistoryRow): FinancingHistoryView {
  const changes = row.changes && typeof row.changes === 'object' && !Array.isArray(row.changes)
    ? Object.keys(row.changes as Record<string, unknown>)
    : [];
  const ignored = new Set(['id', 'company_id', 'created_at', 'updated_at', 'created_by', 'updated_by']);
  return {
    id: row.id,
    entity: row.entity,
    entityId: row.entity_id,
    action: row.action,
    changedFields: row.action === 'update' ? changes.filter((key) => !ignored.has(key)) : [],
    createdAt: row.created_at,
  };
}
