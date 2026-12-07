/**
 * Tipos da interface (etapa 4). Valores em centavos inteiros, como no motor.
 */

import type {FinancingPaymentMethod} from '../constants';
import type {ContractBalance} from '../services/balance';
import type {MonthlyFinancingFigures, VehicleMonthlyFigures} from '../services/monthly-figures';
import type {
  AllocationSource,
  AmortizationSystem,
  FinancingStatus,
  InstallmentState,
  PaymentAllocationRule,
  PaymentRecord,
  RatePeriod,
} from '../types';
import type {Cents} from '../utils/cents';

export interface FinancingContract {
  id: string;
  title: string;
  creditorName: string;
  supplierId: string | null;
  contractNumber: string | null;
  contractDate: string;
  firstDueDate: string;
  expectedEndDate: string;
  financedCents: Cents;
  downPaymentCents: Cents;
  installmentCount: number;
  installmentCents: Cents;
  /** Decimal, como gravado (1,5% = 0.015). */
  interestRate: number | null;
  ratePeriod: RatePeriod | null;
  amortizationSystem: AmortizationSystem;
  allowsPartialPayment: boolean;
  paymentAllocationRule: PaymentAllocationRule;
  allocationClauseText: string | null;
  vehicleSplitMode: 'single' | 'percent';
  status: FinancingStatus;
  notes: string | null;
  createdAt: string;
}

export interface FinancingVehicleLinkView {
  id: string;
  vehicleId: string;
  plate: string | null;
  model: string | null;
  sharePercent: number;
  startDate: string;
  endDate: string | null;
  notes: string | null;
}

export interface FinancingInstallmentView extends InstallmentState {
  notes: string | null;
  cancelledAt: string | null;
  openCents: Cents;
  isOverdue: boolean;
  daysOverdue: number;
  /** Há pagamento registrado e não estornado (bloqueia composição e cancelamento). */
  hasValidPayment: boolean;
}

export interface FinancingPaymentView extends PaymentRecord {
  installmentNumber: number | null;
  allocationSource: AllocationSource;
  paymentMethod: FinancingPaymentMethod | null;
  receiptPath: string | null;
  reason: string | null;
  notes: string | null;
  createdAt: string;
  /** Pagamento já estornado por outro movimento. */
  reversed: boolean;
}

export interface FinancingHistoryView {
  id: string;
  entity: string;
  entityId: string;
  action: string;
  changedFields: string[];
  createdAt: string;
}

/** Dados do contrato para aplicar pagamento (motor e RPC usam os mesmos). */
export interface FinancingPaymentContext {
  financingId: string;
  financingTitle: string;
  creditorName: string;
  financingStatus: FinancingStatus;
  allowsPartialPayment: boolean;
  paymentAllocationRule: PaymentAllocationRule;
}

export interface FinancingDetail {
  contract: FinancingContract;
  links: FinancingVehicleLinkView[];
  installments: FinancingInstallmentView[];
  payments: FinancingPaymentView[];
  history: FinancingHistoryView[];
  balance: ContractBalance;
  /** Custo financeiro, amortização e caixa por mês (motor da etapa 3). */
  monthly: MonthlyFinancingFigures[];
  /** Mesmos números divididos pelos veículos vigentes no fim de cada mês. */
  monthlyByVehicle: VehicleMonthlyFigures[];
  today: string;
}

export interface FinancingListItem {
  id: string;
  title: string;
  creditorName: string;
  contractNumber: string | null;
  status: FinancingStatus;
  amortizationSystem: AmortizationSystem;
  financedCents: Cents;
  installmentCents: Cents;
  installmentCount: number;
  paidCount: number;
  firstDueDate: string;
  expectedEndDate: string;
  vehicles: {vehicleId: string; plate: string | null; sharePercent: number}[];
  balance: ContractBalance;
}

export interface InstallmentListItem extends FinancingInstallmentView, FinancingPaymentContext {
  plates: string[];
}

export interface PaginatedInstallments {
  items: InstallmentListItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface FinancingMonthTotals {
  month: string;
  interestCents: Cents;
  chargesCents: Cents;
  lateChargesCents: Cents;
  financialCostCents: Cents;
  /** Amortização programada (competência). */
  amortizationCents: Cents;
  /** Amortização paga (data do pagamento, menos estornos). */
  paidPrincipalCents: Cents;
  installmentTotalCents: Cents;
  unknownCompositionCents: Cents;
  cashOutCents: Cents;
}

export interface FinancingOverview {
  today: string;
  year: number;
  activeCount: number;
  contractCount: number;
  /** Soma dos saldos devedores dos contratos com composição conhecida. */
  outstandingPrincipalCents: Cents;
  /** Soma nominal em aberto dos contratos sem composição (nunca chamada de saldo devedor). */
  remainingNominalUnknownCents: Cents;
  remainingNominalCents: Cents;
  contractsWithoutComposition: number;
  overdueCount: number;
  overdueCents: Cents;
  months: FinancingMonthTotals[];
  yearTotals: FinancingMonthTotals;
  upcoming: InstallmentListItem[];
}
