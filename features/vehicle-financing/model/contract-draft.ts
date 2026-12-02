/**
 * Monta o contrato novo a partir do formulário usando SOMENTE o motor da
 * etapa 3 (buildContractSchedule / validateSchedule). Roda no navegador (prévia
 * do cronograma antes de salvar) e de novo no servidor, que nunca confia no
 * cronograma vindo do cliente. A RPC create_vehicle_financing confere tudo
 * uma terceira vez.
 */

import {
  buildContractSchedule,
  FinancingScheduleError,
  monthlyRateFromPercent,
  validateSchedule,
} from '../services/schedule';
import type {AmortizationSystem, PaymentAllocationRule, ScheduleInstallment} from '../types';
import {
  assertCents,
  type Cents,
  FinancingMoneyError,
  fromCents,
  MAX_CONTRACT_AMOUNT_CENTS,
  MAX_INSTALLMENT_AMOUNT_CENTS,
} from '../utils/cents';
import {FinancingDateError} from '../utils/civil-month';

export interface ContractDraftVehicle {
  vehicleId: string;
  /** Percentual do veículo no contrato (até 4 casas, como numeric(7,4)). */
  sharePercent: number;
}

export interface ContractDraftInput {
  title: string;
  creditorName: string;
  supplierId: string | null;
  contractNumber: string | null;
  contractDate: string;
  firstDueDate: string;
  financedCents: Cents;
  downPaymentCents: Cents;
  installmentCount: number;
  /** Valor contratado da parcela, com encargos fixos (Price e composição desconhecida). */
  installmentCents: Cents | null;
  amortizationSystem: AmortizationSystem;
  /** Taxa MENSAL em percentual, como digitada (1,5 = 1,5% a.m.). Só Price/SAC. */
  monthlyRatePercent: number | null;
  chargesPerInstallmentCents: Cents;
  allowsPartialPayment: boolean;
  paymentAllocationRule: PaymentAllocationRule;
  allocationClauseText: string | null;
  notes: string | null;
  vehicles: ContractDraftVehicle[];
}

export interface ContractDraftPayload {
  financing: Record<string, unknown>;
  vehicles: Record<string, unknown>[];
  installments: Record<string, unknown>[];
}

export type ContractDraftResult =
  | {
      ok: true;
      schedule: ScheduleInstallment[];
      /** Valor gravado em installment_amount (SAC: a 1ª parcela). */
      installmentAmountCents: Cents;
      monthlyRate: number | null;
      /** true quando juros e principal não serão calculados (decisão 2). */
      compositionUnknown: boolean;
    }
  | {ok: false; error: string; field?: keyof ContractDraftInput};

const COMPUTED_SYSTEMS: readonly AmortizationSystem[] = ['price', 'sac'];

export function isComputedSystem(system: AmortizationSystem): boolean {
  return COMPUTED_SYSTEMS.includes(system);
}

/** Soma de percentuais com 4 casas, sem erro de ponto flutuante. */
export function sumSharePercent(vehicles: readonly ContractDraftVehicle[]): number {
  return vehicles.reduce((sum, v) => sum + Math.round(v.sharePercent * 10_000), 0) / 10_000;
}

function fail(error: string, field?: keyof ContractDraftInput): ContractDraftResult {
  return {ok: false, error, field};
}

function engineMessage(error: unknown): string {
  if (error instanceof FinancingScheduleError) {
    switch (error.code) {
      case 'CONTRACTED_PAYMENT_MISMATCH':
        return 'A parcela informada difere do cálculo pela taxa mensal em mais de R$ 0,01. Confira taxa e valor ou cadastre como "Não informado" e informe a composição de cada parcela fornecida pelo credor.';
      case 'ROUNDING_DRIFT':
        return 'Com essa taxa e esse valor de parcela o cálculo não fecha o saldo. Cadastre como "Não informado" e informe a composição de cada parcela fornecida pelo credor.';
      case 'NEGATIVE_AMORTIZATION':
        return 'Com essa taxa os juros consomem a parcela inteira. Confira a taxa mensal.';
      case 'RATE_REQUIRED':
      case 'RATE_PERIOD_REQUIRED':
        return 'Price e SAC exigem a taxa mensal do contrato.';
      default:
        return error.message;
    }
  }
  if (error instanceof FinancingMoneyError || error instanceof FinancingDateError) return error.message;
  return error instanceof Error ? error.message : 'Não foi possível montar o cronograma.';
}

/**
 * Cronograma e valores derivados pelo motor; nenhuma estimativa fora dele.
 * `scheduleOnly` (prévia no formulário): pula as conferências que não mudam o
 * cronograma (título, credor, cláusula e veículos); o salvamento confere tudo.
 */
export function buildContractDraft(input: ContractDraftInput, options: {scheduleOnly?: boolean} = {}): ContractDraftResult {
  const full = !options.scheduleOnly;
  if (full && !input.title.trim()) return fail('Informe o título do contrato.', 'title');
  if (full && !input.creditorName.trim()) return fail('Informe o credor.', 'creditorName');
  if (!input.contractDate) return fail('Informe a data do contrato.', 'contractDate');
  if (!input.firstDueDate) return fail('Informe o vencimento da 1ª parcela.', 'firstDueDate');
  if (input.firstDueDate < input.contractDate) {
    return fail('O 1º vencimento não pode ser anterior à data do contrato.', 'firstDueDate');
  }
  for (const [value, field, label, max] of [
    [input.financedCents, 'financedCents', 'Valor financiado', MAX_CONTRACT_AMOUNT_CENTS],
    [input.downPaymentCents, 'downPaymentCents', 'Entrada', MAX_CONTRACT_AMOUNT_CENTS],
    [input.chargesPerInstallmentCents, 'chargesPerInstallmentCents', 'Encargos por parcela', MAX_INSTALLMENT_AMOUNT_CENTS],
  ] as const) {
    try {
      assertCents(value);
    } catch {
      return fail(`${label} inválido.`, field);
    }
    if (value < 0 || value > max) return fail(`${label} fora do limite aceito.`, field);
  }
  if (input.financedCents <= 0) return fail('Informe o valor financiado.', 'financedCents');
  if (!Number.isInteger(input.installmentCount) || input.installmentCount < 1 || input.installmentCount > 360) {
    return fail('A quantidade de parcelas vai de 1 a 360.', 'installmentCount');
  }
  if (full && input.paymentAllocationRule === 'contract_clause' && !input.allocationClauseText?.trim()) {
    return fail('Transcreva a cláusula do contrato que define a ordem de aplicação.', 'allocationClauseText');
  }

  if (full) {
    if (input.vehicles.length === 0) return fail('Informe ao menos um veículo.', 'vehicles');
    const ids = new Set(input.vehicles.map((v) => v.vehicleId));
    if (ids.size !== input.vehicles.length) return fail('O mesmo veículo aparece duas vezes.', 'vehicles');
    for (const v of input.vehicles) {
      const scaled = v.sharePercent * 10_000;
      if (!v.vehicleId || !(v.sharePercent > 0) || v.sharePercent > 100 || Math.abs(scaled - Math.round(scaled)) > 1e-6) {
        return fail('Cada veículo precisa de percentual entre 0 e 100, com até 4 casas decimais.', 'vehicles');
      }
    }
    if (sumSharePercent(input.vehicles) !== 100) {
      return fail('Os percentuais dos veículos precisam somar 100%.', 'vehicles');
    }
  }

  const computed = isComputedSystem(input.amortizationSystem);
  let monthlyRate: number | null = null;
  if (computed) {
    if (input.monthlyRatePercent === null) return fail('Price e SAC exigem a taxa mensal do contrato.', 'monthlyRatePercent');
    try {
      monthlyRate = monthlyRateFromPercent(input.monthlyRatePercent);
    } catch (error) {
      return fail(engineMessage(error), 'monthlyRatePercent');
    }
  }

  const needsInstallment = input.amortizationSystem !== 'sac';
  if (needsInstallment && (input.installmentCents === null || input.installmentCents <= 0)) {
    return fail('Informe o valor da parcela do contrato.', 'installmentCents');
  }

  let schedule: ScheduleInstallment[];
  try {
    schedule = buildContractSchedule({
      amortizationSystem: input.amortizationSystem,
      financedCents: input.financedCents,
      installmentCents: input.installmentCents ?? 0,
      installmentCount: input.installmentCount,
      firstDueDate: input.firstDueDate,
      rate: monthlyRate,
      ratePeriod: computed ? 'monthly' : null,
      chargesPerInstallmentCents: computed ? input.chargesPerInstallmentCents : 0,
    });
  } catch (error) {
    return fail(engineMessage(error));
  }

  const issues = validateSchedule(schedule, {
    installmentCount: input.installmentCount,
    firstDueDate: input.firstDueDate,
    financedCents: input.financedCents,
    amortizationSystem: input.amortizationSystem,
  });
  if (issues.length > 0) return fail(issues[0]!.message);

  return {
    ok: true,
    schedule,
    installmentAmountCents: input.amortizationSystem === 'sac' ? schedule[0]!.totalCents : input.installmentCents!,
    monthlyRate,
    compositionUnknown: schedule.every((row) => row.compositionSource === 'unknown'),
  };
}

/** Corpo das três listas de create_vehicle_financing (valores em reais). */
export function toCreatePayload(
  input: ContractDraftInput,
  draft: Extract<ContractDraftResult, {ok: true}>,
  ids: {companyId: string; creationRequestId: string},
): ContractDraftPayload {
  const optional = (value: string | null) => (value && value.trim() ? value.trim() : null);
  return {
    financing: {
      company_id: ids.companyId,
      creation_request_id: ids.creationRequestId,
      title: input.title.trim(),
      creditor_name: input.creditorName.trim(),
      supplier_id: input.supplierId || null,
      contract_number: optional(input.contractNumber),
      contract_date: input.contractDate,
      first_due_date: input.firstDueDate,
      financed_amount: fromCents(input.financedCents),
      down_payment: fromCents(input.downPaymentCents),
      installment_count: input.installmentCount,
      installment_amount: fromCents(draft.installmentAmountCents),
      interest_rate: draft.monthlyRate,
      rate_period: draft.monthlyRate === null ? null : 'monthly',
      amortization_system: input.amortizationSystem,
      allows_partial_payment: input.allowsPartialPayment,
      payment_allocation_rule: input.paymentAllocationRule,
      allocation_clause_text: input.paymentAllocationRule === 'contract_clause' ? optional(input.allocationClauseText) : null,
      vehicle_split_mode: input.vehicles.length > 1 ? 'percent' : 'single',
      notes: optional(input.notes),
    },
    vehicles: input.vehicles.map((v) => ({
      vehicle_id: v.vehicleId,
      share_percent: v.sharePercent,
      start_date: input.contractDate,
    })),
    installments: draft.schedule.map((row) => ({
      number: row.number,
      due_date: row.dueDate,
      principal_amount: row.principalCents === null ? null : fromCents(row.principalCents),
      interest_amount: row.interestCents === null ? null : fromCents(row.interestCents),
      charges_amount: fromCents(row.chargesCents),
      total_amount: fromCents(row.totalCents),
      composition_source: row.compositionSource,
    })),
  };
}
