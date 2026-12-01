/**
 * Aplicação de pagamento de parcela (decisão 4, versão final aprovada).
 *
 * Espelho, sem I/O, da RPC register_vehicle_financing_payment (migration 115):
 * mesmas validações, na mesma ordem, e a mesma aplicação. Serve para mostrar ao
 * usuário, antes de confirmar, como o valor será aplicado; quem grava continua
 * sendo a RPC.
 *
 * Ordem de aplicação:
 *   1. discriminação do credor (recibo, boleto ou extrato);
 *   2. sem ela, a cláusula do contrato — que o sistema não interpreta: a
 *      aplicação precisa ser informada conforme a cláusula;
 *   3. sem as duas, juros vencidos antes do capital (art. 354 do Código Civil,
 *      que admite estipulação em contrário).
 * Encargos (tarifas, seguros, IOF, multa, mora) não têm prioridade presumida:
 * sem discriminação ficam em aberto e o valor correspondente vai para
 * `unappliedCents`. Composição desconhecida: nada é aplicado a juros ou
 * principal (decisão 2).
 */

import type {
  AllocationSource,
  CompositionSource,
  InstallmentStatus,
  PaymentAllocationRule,
  FinancingStatus,
} from '../types';
import {assertCents, type Cents, MAX_INSTALLMENT_AMOUNT_CENTS} from '../utils/cents';

export interface AllocationInstallment {
  status: InstallmentStatus;
  compositionSource: CompositionSource;
  totalCents: Cents;
  principalCents: Cents | null;
  interestCents: Cents | null;
  chargesCents: Cents;
  paidTotalCents: Cents;
  appliedInterestCents: Cents;
  appliedPrincipalCents: Cents;
  appliedChargesCents: Cents;
}

export interface AllocationContract {
  status: FinancingStatus;
  deleted: boolean;
  allowsPartialPayment: boolean;
  paymentAllocationRule: PaymentAllocationRule;
}

export interface CreditorAllocation {
  interestCents?: Cents;
  principalCents?: Cents;
  chargesCents?: Cents;
}

export interface PaymentAllocationInput {
  installment: AllocationInstallment;
  contract: AllocationContract;
  paymentDate: string | null;
  amountCents: Cents;
  lateChargesCents?: Cents;
  creditorAllocation?: CreditorAllocation | null;
}

export interface PaymentAllocation {
  source: AllocationSource;
  amountCents: Cents;
  lateChargesCents: Cents;
  appliedInterestCents: Cents;
  appliedPrincipalCents: Cents;
  appliedChargesCents: Cents;
  unappliedCents: Cents;
  /** Saldo da parcela depois do pagamento (sem encargos de atraso). */
  remainingCents: Cents;
}

export type PaymentAllocationErrorCode =
  | 'CANCELLED'
  | 'INVALID_PAYMENT'
  | 'OVERPAYMENT'
  | 'PARTIAL_NOT_ALLOWED'
  | 'COMPOSITION_REQUIRED'
  | 'INVALID_CREDITOR_ALLOCATION'
  | 'CREDITOR_ALLOCATION_EXCEEDS_OPEN'
  | 'CONTRACT_CLAUSE_REQUIRES_ALLOCATION';

export type PaymentAllocationResult =
  | {ok: true; allocation: PaymentAllocation}
  | {ok: false; code: PaymentAllocationErrorCode; message: string};

function fail(code: PaymentAllocationErrorCode, message: string): PaymentAllocationResult {
  return {ok: false, code, message};
}

export function allocatePayment(input: PaymentAllocationInput): PaymentAllocationResult {
  const {installment: inst, contract} = input;
  const late = input.lateChargesCents ?? 0;
  const amount = input.amountCents;

  if (inst.status === 'cancelled' || contract.status === 'cancelled' || contract.deleted) {
    return fail('CANCELLED', 'Parcela ou contrato cancelado');
  }
  if (
    !input.paymentDate ||
    !Number.isSafeInteger(amount) ||
    !Number.isSafeInteger(late) ||
    amount <= 0 ||
    late < 0 ||
    late > amount ||
    // amount e late_charges_amount são numeric(12,2) na migration 115: acima
    // disso o banco recusaria a gravação; o motor recusa antes (late ≤ amount).
    amount > MAX_INSTALLMENT_AMOUNT_CENTS
  ) {
    return fail('INVALID_PAYMENT', 'Data, valor do pagamento ou encargos de atraso inválidos');
  }

  const net = amount - late;
  const openTotal = inst.totalCents - inst.paidTotalCents;
  if (net > openTotal) {
    return fail('OVERPAYMENT', `Pagamento (${net} sem encargos de atraso) maior que o saldo da parcela (${openTotal})`);
  }
  if (net < openTotal && !contract.allowsPartialPayment) {
    return fail('PARTIAL_NOT_ALLOWED', `O contrato não permite pagamento parcial; saldo da parcela: ${openTotal}`);
  }

  const creditor = input.creditorAllocation ?? null;
  if (creditor && inst.compositionSource === 'unknown') {
    return fail('COMPOSITION_REQUIRED', 'Informe primeiro juros e principal da parcela, como discriminados pelo credor');
  }

  let source: AllocationSource;
  let interest = 0;
  let principal = 0;
  let charges = 0;

  if (creditor) {
    source = 'creditor_statement';
    interest = creditor.interestCents ?? 0;
    principal = creditor.principalCents ?? 0;
    charges = creditor.chargesCents ?? 0;
    for (const v of [interest, principal, charges]) assertCents(v);
    if (interest < 0 || principal < 0 || charges < 0 || interest + principal + charges > net) {
      return fail('INVALID_CREDITOR_ALLOCATION', 'Discriminação do credor inválida para o valor pago');
    }
    const openInterest = (inst.interestCents ?? 0) - inst.appliedInterestCents;
    const openPrincipal = (inst.principalCents ?? 0) - inst.appliedPrincipalCents;
    const openCharges = inst.chargesCents - inst.appliedChargesCents;
    if (interest > openInterest || principal > openPrincipal || charges > openCharges) {
      return fail('CREDITOR_ALLOCATION_EXCEEDS_OPEN', 'Discriminação do credor excede juros, principal ou encargos em aberto');
    }
  } else if (inst.compositionSource === 'unknown') {
    source = 'unknown_composition';
  } else if (contract.paymentAllocationRule === 'contract_clause') {
    return fail(
      'CONTRACT_CLAUSE_REQUIRES_ALLOCATION',
      'O contrato define a ordem de aplicação em cláusula; informe a aplicação conforme ela',
    );
  } else {
    source = 'legal_default';
    const openInterest = (inst.interestCents ?? 0) - inst.appliedInterestCents;
    const openPrincipal = (inst.principalCents ?? 0) - inst.appliedPrincipalCents;
    interest = Math.min(net, Math.max(openInterest, 0));
    principal = Math.min(net - interest, Math.max(openPrincipal, 0));
  }

  return {
    ok: true,
    allocation: {
      source,
      amountCents: amount,
      lateChargesCents: late,
      appliedInterestCents: interest,
      appliedPrincipalCents: principal,
      appliedChargesCents: charges,
      unappliedCents: net - interest - principal - charges,
      remainingCents: openTotal - net,
    },
  };
}
