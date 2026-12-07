/**
 * Prévia, antes de confirmar, de como o pagamento será aplicado — pelo mesmo
 * motor que espelha a RPC register_vehicle_financing_payment (decisão 4).
 * Quem grava continua sendo a RPC; a prévia só informa.
 */

import {allocatePayment, type PaymentAllocation} from '../services/payment-allocation';
import type {Cents} from '../utils/cents';
import type {FinancingInstallmentView, FinancingPaymentContext} from './view-types';

export interface PaymentPreviewInput {
  installment: FinancingInstallmentView;
  contract: Pick<FinancingPaymentContext, 'financingStatus' | 'allowsPartialPayment' | 'paymentAllocationRule'>;
  paymentDate: string;
  amountCents: Cents;
  lateChargesCents: Cents;
  creditorAllocation: {interestCents: Cents; principalCents: Cents; chargesCents: Cents} | null;
}

export type PaymentPreview =
  | {ok: true; allocation: PaymentAllocation; settlesInstallment: boolean}
  | {ok: false; message: string};

const MESSAGES: Record<string, string> = {
  CANCELLED: 'Parcela ou contrato cancelado.',
  INVALID_PAYMENT: 'Informe data e valor válidos; encargos de atraso não podem passar do valor pago.',
  OVERPAYMENT: 'O valor (sem encargos de atraso) é maior que o saldo da parcela.',
  PARTIAL_NOT_ALLOWED: 'O contrato não permite pagamento parcial: pague o saldo inteiro da parcela.',
  COMPOSITION_REQUIRED: 'Informe primeiro juros e principal da parcela, como discriminados pelo credor.',
  INVALID_CREDITOR_ALLOCATION: 'A discriminação do credor não pode passar do valor pago (sem encargos de atraso).',
  CREDITOR_ALLOCATION_EXCEEDS_OPEN: 'A discriminação do credor excede juros, principal ou encargos em aberto.',
  CONTRACT_CLAUSE_REQUIRES_ALLOCATION:
    'O contrato define a ordem de aplicação em cláusula: informe a aplicação conforme ela (discriminação).',
};

const BRL = new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'BRL'});

/**
 * Discriminação do credor: a interface e a action exigem que ela aplique algum
 * valor (todos zerados gravariam o pagamento inteiro como "sem aplicação" e o
 * saldo devedor não cairia) e que a soma não passe do valor líquido pago
 * (pago − multa/mora), como a RPC. Soma menor que o líquido continua aceita:
 * a diferença fica sem aplicação definida, regra aprovada na decisão 4.
 * null = válida (ou sem discriminação).
 */
export function validateCreditorAllocation(
  allocation: {interestCents: Cents; principalCents: Cents; chargesCents: Cents} | null,
  amountCents: Cents,
  lateChargesCents: Cents,
): string | null {
  if (!allocation) return null;
  const parts = [allocation.interestCents, allocation.principalCents, allocation.chargesCents];
  if (parts.some((v) => !Number.isSafeInteger(v) || v < 0)) {
    return 'Valores da discriminação do credor inválidos.';
  }
  const sum = parts.reduce((total, v) => total + v, 0);
  if (sum === 0) {
    return 'Com a aplicação discriminada pelo credor, informe juros, principal ou encargos: todos zerados não são aceitos.';
  }
  const net = amountCents - lateChargesCents;
  if (sum > net) {
    return `A soma de juros, principal e encargos (${BRL.format(sum / 100)}) passa do valor líquido pago (${BRL.format(net / 100)}, sem multa e mora).`;
  }
  return null;
}

export function previewPayment(input: PaymentPreviewInput): PaymentPreview {
  const invalid = validateCreditorAllocation(input.creditorAllocation, input.amountCents, input.lateChargesCents);
  if (invalid) return {ok: false, message: invalid};
  const result = allocatePayment({
    installment: input.installment,
    contract: {
      status: input.contract.financingStatus,
      deleted: false,
      allowsPartialPayment: input.contract.allowsPartialPayment,
      paymentAllocationRule: input.contract.paymentAllocationRule,
    },
    paymentDate: input.paymentDate || null,
    amountCents: input.amountCents,
    lateChargesCents: input.lateChargesCents,
    creditorAllocation: input.creditorAllocation
      ? {
          interestCents: input.creditorAllocation.interestCents,
          principalCents: input.creditorAllocation.principalCents,
          chargesCents: input.creditorAllocation.chargesCents,
        }
      : null,
  });
  if (!result.ok) return {ok: false, message: MESSAGES[result.code] ?? result.message};
  return {ok: true, allocation: result.allocation, settlesInstallment: result.allocation.remainingCents === 0};
}

export interface OpenComposition {
  interestCents: Cents;
  principalCents: Cents;
  chargesCents: Cents;
}

/**
 * Juros, principal e encargos ainda em aberto na parcela (composição do
 * contrato menos o que já foi aplicado). Null quando a composição é desconhecida.
 */
export function openComposition(
  installment: Pick<
    FinancingInstallmentView,
    'compositionSource' | 'interestCents' | 'principalCents' | 'chargesCents' | 'appliedInterestCents' | 'appliedPrincipalCents' | 'appliedChargesCents'
  >,
): OpenComposition | null {
  if (installment.compositionSource === 'unknown') return null;
  return {
    interestCents: Math.max(0, (installment.interestCents ?? 0) - installment.appliedInterestCents),
    principalCents: Math.max(0, (installment.principalCents ?? 0) - installment.appliedPrincipalCents),
    chargesCents: Math.max(0, installment.chargesCents - installment.appliedChargesCents),
  };
}

/**
 * Sugestão para preencher a discriminação do credor a partir da composição em
 * aberto da parcela, limitada ao valor líquido pago (pago − multa/mora): juros,
 * depois principal, depois encargos. É só um ponto de partida: o usuário confere
 * com o recibo do credor antes de confirmar.
 */
export function suggestCreditorAllocation(open: OpenComposition, netCents: Cents): OpenComposition {
  let rest = Math.max(0, netCents);
  const take = (value: Cents) => {
    const used = Math.min(value, rest);
    rest -= used;
    return used;
  };
  const interestCents = take(open.interestCents);
  const principalCents = take(open.principalCents);
  const chargesCents = take(open.chargesCents);
  return {interestCents, principalCents, chargesCents};
}

/**
 * Encargos que a regra legal (juros antes do capital) deixaria sem aplicação
 * definida neste pagamento: os encargos em aberto que caberiam no valor pago.
 */
export function chargesLeftUnapplied(preview: PaymentPreview, open: OpenComposition | null): Cents {
  if (!preview.ok || !open || preview.allocation.source !== 'legal_default') return 0;
  return Math.min(open.chargesCents, preview.allocation.unappliedCents);
}

/** Parcela aceita novo pagamento? (status em aberto e contrato ativo). */
export function canReceivePayment(
  installment: Pick<FinancingInstallmentView, 'status'>,
  contract: Pick<FinancingPaymentContext, 'financingStatus'>,
): boolean {
  return (
    (installment.status === 'pending' || installment.status === 'partially_paid') &&
    contract.financingStatus !== 'cancelled'
  );
}

/** Composição só pode ser informada antes de qualquer pagamento válido. */
export function canSetComposition(installment: Pick<FinancingInstallmentView, 'status' | 'hasValidPayment'>): boolean {
  return installment.status !== 'cancelled' && !installment.hasValidPayment;
}

/** Cancelar parcela: sem pagamento válido e não cancelada. */
export function canCancelInstallment(installment: Pick<FinancingInstallmentView, 'status' | 'hasValidPayment'>): boolean {
  return installment.status !== 'cancelled' && !installment.hasValidPayment;
}
