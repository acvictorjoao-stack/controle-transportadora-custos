/**
 * Status de parcela e saldo de contrato (planejamento, seção 4 — "Pagamento e
 * saldo"; decisão 6). Espelho sem I/O das views
 * vehicle_financing_installment_status e vehicle_financing_balances e do
 * trigger de recálculo da migration 115.
 */

import type {InstallmentState, InstallmentStatus, PaymentRecord} from '../types';
import type {Cents} from '../utils/cents';
import {daysBetween} from '../utils/civil-month';

export interface PaidTotals {
  paidTotalCents: Cents;
  appliedInterestCents: Cents;
  appliedPrincipalCents: Cents;
  appliedChargesCents: Cents;
  status: InstallmentStatus;
}

/**
 * Totais pagos de uma parcela a partir dos seus movimentos (pagamento soma,
 * estorno subtrai), como o trigger vehicle_financing_recompute_installment.
 * Encargos de atraso não entram no valor pago da parcela.
 */
export function computePaidTotals(
  installment: Pick<InstallmentState, 'id' | 'status' | 'totalCents'>,
  payments: readonly PaymentRecord[],
): PaidTotals {
  let paid = 0;
  let interest = 0;
  let principal = 0;
  let charges = 0;
  for (const p of payments) {
    if (p.installmentId !== installment.id) continue;
    const sign = p.kind === 'payment' ? 1 : -1;
    paid += sign * (p.amountCents - p.lateChargesCents);
    interest += sign * p.appliedInterestCents;
    principal += sign * p.appliedPrincipalCents;
    charges += sign * p.appliedChargesCents;
  }
  const status: InstallmentStatus =
    installment.status === 'cancelled'
      ? 'cancelled'
      : paid >= installment.totalCents
        ? 'paid'
        : paid > 0
          ? 'partially_paid'
          : 'pending';
  return {
    paidTotalCents: paid,
    appliedInterestCents: interest,
    appliedPrincipalCents: principal,
    appliedChargesCents: charges,
    status,
  };
}

/** Pagamento válido = registrado e não estornado (regra das travas da 115). */
export function hasValidPayment(installmentId: string, payments: readonly PaymentRecord[]): boolean {
  const reversed = new Set(
    payments.filter((p) => p.kind === 'reversal' && p.reversesPaymentId).map((p) => p.reversesPaymentId),
  );
  return payments.some((p) => p.installmentId === installmentId && p.kind === 'payment' && !reversed.has(p.id));
}

export interface InstallmentView {
  openCents: Cents;
  isOverdue: boolean;
  daysOverdue: number;
}

/** Saldo em aberto e atraso, derivados (sem rotina agendada), como a view de status. */
export function describeInstallment(
  installment: Pick<InstallmentState, 'status' | 'totalCents' | 'paidTotalCents' | 'dueDate'>,
  today: string,
): InstallmentView {
  const open = installment.status === 'cancelled' ? 0 : installment.totalCents - installment.paidTotalCents;
  const openStatus = installment.status === 'pending' || installment.status === 'partially_paid';
  const overdue = openStatus && installment.dueDate < today;
  return {
    openCents: open,
    isOverdue: overdue,
    daysOverdue: overdue ? daysBetween(installment.dueDate, today) : 0,
  };
}

export interface ContractBalance {
  /** true quando toda parcela não cancelada tem juros e principal conhecidos. */
  compositionKnown: boolean;
  principalPaidCents: Cents;
  /** Saldo devedor; null sem composição conhecida (decisão 6). */
  outstandingPrincipalCents: Cents | null;
  /** "Saldo de parcelas a vencer": soma nominal em aberto, que pode incluir juros futuros. */
  remainingNominalCents: Cents;
  overdueCount: number;
  overdueCents: Cents;
}

export function computeContractBalance(
  financedCents: Cents,
  installments: readonly Pick<
    InstallmentState,
    'status' | 'compositionSource' | 'appliedPrincipalCents' | 'totalCents' | 'paidTotalCents' | 'dueDate'
  >[],
  today: string,
): ContractBalance {
  const active = installments.filter((i) => i.status !== 'cancelled');
  const compositionKnown = active.length > 0 && active.every((i) => i.compositionSource !== 'unknown');
  const principalPaid = installments.reduce((sum, i) => sum + i.appliedPrincipalCents, 0);
  let remaining = 0;
  let overdueCount = 0;
  let overdueCents = 0;
  for (const i of installments) {
    if (i.status !== 'pending' && i.status !== 'partially_paid') continue;
    const open = i.totalCents - i.paidTotalCents;
    remaining += open;
    if (i.dueDate < today) {
      overdueCount += 1;
      overdueCents += open;
    }
  }
  return {
    compositionKnown,
    principalPaidCents: principalPaid,
    outstandingPrincipalCents: compositionKnown ? financedCents - principalPaid : null,
    remainingNominalCents: remaining,
    overdueCount,
    overdueCents,
  };
}

export interface CompositionDivergence {
  number: number;
  message: string;
}

/**
 * Confere, nas parcelas com composição conhecida, que total = juros + encargos +
 * amortização. Só aponta divergências; não corrige (planejamento, seção 4).
 */
export function findCompositionDivergences(
  installments: readonly Pick<
    InstallmentState,
    'number' | 'compositionSource' | 'principalCents' | 'interestCents' | 'chargesCents' | 'totalCents'
  >[],
): CompositionDivergence[] {
  const out: CompositionDivergence[] = [];
  for (const i of installments) {
    if (i.compositionSource === 'unknown') {
      if (i.principalCents !== null || i.interestCents !== null) {
        out.push({number: i.number, message: 'Composição desconhecida com juros ou principal preenchidos'});
      }
      continue;
    }
    if (i.principalCents === null || i.interestCents === null) {
      out.push({number: i.number, message: 'Composição conhecida sem juros ou principal'});
      continue;
    }
    const sum = i.principalCents + i.interestCents + i.chargesCents;
    if (sum !== i.totalCents) {
      out.push({number: i.number, message: `Juros + encargos + amortização (${sum}) diferente do total (${i.totalCents})`});
    }
  }
  return out;
}
