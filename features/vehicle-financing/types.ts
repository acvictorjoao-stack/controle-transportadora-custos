/**
 * Tipos do motor de cálculo do módulo de Financiamento de Veículos (etapa 3).
 * Espelham as colunas da migration 115, com valores em centavos inteiros.
 */

import type {Cents} from './utils/cents';

export type AmortizationSystem = 'price' | 'sac' | 'other' | 'unknown';
export type RatePeriod = 'monthly' | 'yearly';
export type CompositionSource = 'informed' | 'computed_price' | 'computed_sac' | 'unknown';
export type InstallmentStatus = 'pending' | 'partially_paid' | 'paid' | 'cancelled';
export type FinancingStatus = 'active' | 'settled' | 'renegotiated' | 'cancelled';
export type PaymentAllocationRule = 'contract_clause' | 'legal_default';
export type AllocationSource =
  | 'creditor_statement'
  | 'contract_clause'
  | 'legal_default'
  | 'unknown_composition';
export type PaymentKind = 'payment' | 'reversal';

/** Linha de cronograma pronta para create_vehicle_financing. */
export interface ScheduleInstallment {
  number: number;
  dueDate: string;
  /** null quando a composição é desconhecida (decisão 2: nunca estimada). */
  principalCents: Cents | null;
  interestCents: Cents | null;
  chargesCents: Cents;
  totalCents: Cents;
  compositionSource: CompositionSource;
  /**
   * Só na última parcela Price calculada: centavos de arredondamento acumulados
   * que os juros dessa parcela absorveram para manter o valor contratado
   * (juros gravados − saldo × taxa). Transparência; não vai para o banco.
   */
  roundingAdjustmentCents?: Cents;
}

/** Parcela como gravada no banco, com os totais mantidos pelo trigger. */
export interface InstallmentState {
  id: string;
  financingId: string;
  number: number;
  dueDate: string;
  principalCents: Cents | null;
  interestCents: Cents | null;
  chargesCents: Cents;
  totalCents: Cents;
  compositionSource: CompositionSource;
  status: InstallmentStatus;
  paidTotalCents: Cents;
  appliedInterestCents: Cents;
  appliedPrincipalCents: Cents;
  appliedChargesCents: Cents;
}

export interface PaymentRecord {
  id: string;
  installmentId: string;
  kind: PaymentKind;
  reversesPaymentId: string | null;
  paymentDate: string;
  amountCents: Cents;
  lateChargesCents: Cents;
  appliedInterestCents: Cents;
  appliedPrincipalCents: Cents;
  appliedChargesCents: Cents;
  unappliedCents: Cents;
}

export interface FinancingVehicleLink {
  financingId: string;
  vehicleId: string;
  sharePercent: number;
  startDate: string;
  endDate: string | null;
}

export interface FinancingSummary {
  id: string;
  status: FinancingStatus;
  deletedAt: string | null;
  financedAmountCents: Cents;
}
