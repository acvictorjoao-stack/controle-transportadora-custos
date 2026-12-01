/**
 * Cronogramas de parcelas (planejamento, seção 4 — "Composição da parcela").
 *
 * Prioridade (decisão aprovada em 2026-12-01):
 *   1. Composição fornecida pelo credor (carnê, contrato, extrato) — sempre
 *      prevalece sobre qualquer simulação.
 *   2. Price ou SAC calculados — SOMENTE com taxa MENSAL do contrato. Taxa
 *      anual, diária ou sem período é recusada; nada é convertido.
 *   3. Sem os dois: composição desconhecida, só com o valor total (decisão 2:
 *      juros e principal nulos, nenhuma estimativa).
 *
 * Price: parcela fixa igual ao valor contratado (até 1 centavo do cálculo pela
 * taxa). O resíduo de arredondamento acumulado vai para os JUROS da última
 * parcela; a amortização dela zera o saldo, a soma das amortizações é
 * exatamente o valor financiado e nenhuma parcela passa do valor contratado.
 * O resíduo é de centavos em prazos usuais (48–72 meses), mas cresce em prazos
 * longos (ex.: −R$ 8,35 em 360 meses a 0,99%), porque o centavo da parcela
 * arredondada capitaliza; ele fica exposto em `roundingAdjustmentCents`. Se o
 * saldo antes da última parcela passar da parcela contratada, o cálculo é
 * recusado e a composição do credor é exigida.
 * SAC: amortização constante (PV / n); a última amortização absorve os
 * centavos da divisão; juros sobre o saldo.
 *
 * Centavos inteiros, arredondamento meio para cima. Sem I/O: o resultado é
 * conferido de novo pela RPC create_vehicle_financing.
 */

import type {AmortizationSystem, CompositionSource, ScheduleInstallment} from '../types';
import {assertCents, type Cents, roundHalfUp} from '../utils/cents';
import {addMonthsClamped, assertCivilDate} from '../utils/civil-month';

export type FinancingScheduleErrorCode =
  | 'INVALID_INPUT'
  | 'RATE_REQUIRED'
  | 'RATE_PERIOD_REQUIRED'
  | 'RATE_PERIOD_NOT_MONTHLY'
  | 'NEGATIVE_AMORTIZATION'
  | 'ROUNDING_DRIFT'
  | 'CONTRACTED_PAYMENT_MISMATCH'
  | 'INVALID_CREDITOR_SCHEDULE';

export class FinancingScheduleError extends Error {
  constructor(
    public readonly code: FinancingScheduleErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'FinancingScheduleError';
  }
}

const MAX_INSTALLMENTS = 360;

function assertCount(count: number): void {
  if (!Number.isInteger(count) || count < 1 || count > MAX_INSTALLMENTS) {
    throw new FinancingScheduleError('INVALID_INPUT', `Quantidade de parcelas inválida: ${count} (1 a ${MAX_INSTALLMENTS})`);
  }
}

/**
 * Única porta de entrada de taxa nos cronogramas calculados. Exige taxa e
 * período e aceita SOMENTE período mensal. Taxa anual pode ser nominal ou
 * efetiva e taxa diária depende da contagem de dias: convertê-las seria supor
 * o que o contrato não disse. Sem taxa mensal, use a composição do credor.
 */
export function resolveMonthlyRate(rate: unknown, period: unknown): number {
  if (rate === null || rate === undefined) {
    throw new FinancingScheduleError('RATE_REQUIRED', 'Price e SAC exigem a taxa de juros do contrato');
  }
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0) {
    throw new FinancingScheduleError('INVALID_INPUT', `Taxa inválida: ${String(rate)}`);
  }
  if (period === null || period === undefined || period === '') {
    throw new FinancingScheduleError('RATE_PERIOD_REQUIRED', 'Informe o período da taxa; só taxa mensal é aceita');
  }
  if (period !== 'monthly') {
    throw new FinancingScheduleError(
      'RATE_PERIOD_NOT_MONTHLY',
      `Taxa ${String(period)} não é convertida: informe a taxa MENSAL do contrato ou a composição de cada parcela fornecida pelo credor`,
    );
  }
  return rate;
}

/** Vencimentos mensais a partir do primeiro, sempre ancorados no dia original (29–31 vão para o último dia do mês). */
export function buildDueDates(firstDueDate: string, count: number): string[] {
  assertCivilDate(firstDueDate);
  assertCount(count);
  return Array.from({length: count}, (_, k) => addMonthsClamped(firstDueDate, k));
}

export interface ComputedScheduleInput {
  financedCents: Cents;
  /** Taxa do contrato, como decimal (1,5% = 0.015). */
  rate: number | null;
  /** Só 'monthly' é aceito. */
  ratePeriod: string | null;
  installmentCount: number;
  firstDueDate: string;
  /** Encargos fixos por parcela (ex.: seguro prestamista), quando o contrato os traz. */
  chargesPerInstallmentCents?: Cents;
  /**
   * Só Price: valor contratado da parcela, sem encargos. Quando informado, é a
   * parcela fixa do cronograma; pode diferir do cálculo pela taxa em no máximo
   * 1 centavo (arredondamento do credor). Diferença maior = use a composição
   * do credor.
   */
  contractedPaymentCents?: Cents;
}

interface ValidatedComputedInput {
  financedCents: Cents;
  monthlyRate: number;
  installmentCount: number;
  charges: Cents;
  dueDates: string[];
}

function validateComputedInput(input: ComputedScheduleInput): ValidatedComputedInput {
  const monthlyRate = resolveMonthlyRate(input.rate, input.ratePeriod);
  assertCents(input.financedCents);
  if (input.financedCents <= 0) {
    throw new FinancingScheduleError('INVALID_INPUT', 'Valor financiado precisa ser positivo');
  }
  assertCount(input.installmentCount);
  if (input.financedCents < input.installmentCount) {
    throw new FinancingScheduleError('INVALID_INPUT', 'Valor financiado menor que 1 centavo por parcela');
  }
  const charges = input.chargesPerInstallmentCents ?? 0;
  assertCents(charges);
  if (charges < 0) throw new FinancingScheduleError('INVALID_INPUT', 'Encargos não podem ser negativos');
  return {
    financedCents: input.financedCents,
    monthlyRate,
    installmentCount: input.installmentCount,
    charges,
    dueDates: buildDueDates(input.firstDueDate, input.installmentCount),
  };
}

/** Parcela Price (sem encargos), arredondada meio para cima. Interno: a taxa já foi validada. */
function pricePayment(financedCents: Cents, monthlyRate: number, count: number): Cents {
  if (monthlyRate === 0) return Math.ceil(financedCents / count);
  return roundHalfUp((financedCents * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -count)));
}

/** Valor da parcela Price (sem encargos) para um contrato com taxa MENSAL. */
export function computePricePaymentCents(input: Omit<ComputedScheduleInput, 'firstDueDate' | 'chargesPerInstallmentCents'>): Cents {
  const monthlyRate = resolveMonthlyRate(input.rate, input.ratePeriod);
  assertCents(input.financedCents);
  assertCount(input.installmentCount);
  return pricePayment(input.financedCents, monthlyRate, input.installmentCount);
}

/**
 * Maior resíduo possível na última parcela vindo só de arredondamentos: até
 * meio centavo de juros por mês mais a diferença da parcela arredondada (até
 * 1 centavo, com a do credor) capitalizada até o fim. Acima disso é erro.
 */
function maxRoundingResidual(monthlyRate: number, count: number): number {
  const annuity = monthlyRate === 0 ? count : (Math.pow(1 + monthlyRate, count) - 1) / monthlyRate;
  return Math.ceil(annuity + 0.5 * count) + 2;
}

export function buildPriceSchedule(input: ComputedScheduleInput): ScheduleInstallment[] {
  const v = validateComputedInput(input);
  const computedPayment = pricePayment(v.financedCents, v.monthlyRate, v.installmentCount);
  let payment = computedPayment;
  if (input.contractedPaymentCents !== undefined) {
    assertCents(input.contractedPaymentCents);
    if (Math.abs(input.contractedPaymentCents - computedPayment) > 1) {
      throw new FinancingScheduleError(
        'CONTRACTED_PAYMENT_MISMATCH',
        `A parcela contratada (${input.contractedPaymentCents}) difere do cálculo pela taxa mensal (${computedPayment}): use a composição do credor`,
      );
    }
    payment = input.contractedPaymentCents;
  }

  let balance = v.financedCents;
  return v.dueDates.map((dueDate, index) => {
    const isLast = index === v.installmentCount - 1;
    const periodInterest = roundHalfUp(balance * v.monthlyRate);

    if (!isLast) {
      const principal = payment - periodInterest;
      if (principal <= 0 || principal >= balance) {
        throw new FinancingScheduleError('NEGATIVE_AMORTIZATION', `Parcela ${index + 1}: amortização fora do saldo`);
      }
      balance -= principal;
      return row(index + 1, dueDate, principal, periodInterest, v.charges, 'computed_price');
    }

    // Última parcela: a amortização zera o saldo e a parcela não passa do
    // valor contratado. Se o saldo restante já for maior que a parcela, não há
    // como cumprir as duas regras: recusa e pede a composição do credor.
    const principal = balance;
    if (principal > payment) {
      throw new FinancingScheduleError(
        'ROUNDING_DRIFT',
        `Saldo antes da última parcela (${principal}) maior que a parcela contratada (${payment}): use a composição do credor`,
      );
    }
    if (v.monthlyRate === 0) {
      // Sem juros contratados não há onde absorver centavos: a última parcela
      // fica menor ou igual à contratada, nunca com juros inventados.
      return row(index + 1, dueDate, principal, 0, v.charges, 'computed_price');
    }
    // Parcela fixa: os juros absorvem o resíduo de arredondamento.
    const interest = payment - principal;
    const adjustment = interest - periodInterest;
    if (Math.abs(adjustment) > maxRoundingResidual(v.monthlyRate, v.installmentCount)) {
      throw new FinancingScheduleError(
        'ROUNDING_DRIFT',
        `Resíduo na última parcela (${adjustment} centavos) maior que o possível por arredondamento: use a composição do credor`,
      );
    }
    return {
      ...row(index + 1, dueDate, principal, interest, v.charges, 'computed_price'),
      roundingAdjustmentCents: adjustment,
    };
  });
}

export function buildSacSchedule(input: ComputedScheduleInput): ScheduleInstallment[] {
  const v = validateComputedInput(input);
  const amortization = Math.floor(v.financedCents / v.installmentCount);

  let balance = v.financedCents;
  return v.dueDates.map((dueDate, index) => {
    const isLast = index === v.installmentCount - 1;
    const interest = roundHalfUp(balance * v.monthlyRate);
    const principal = isLast ? balance : amortization;
    balance -= principal;
    return row(index + 1, dueDate, principal, interest, v.charges, 'computed_sac');
  });
}

/** Composição desconhecida: só o total da parcela, sem juros nem principal. */
export function buildUnknownCompositionSchedule(input: {
  installmentCents: Cents;
  installmentCount: number;
  firstDueDate: string;
}): ScheduleInstallment[] {
  assertCents(input.installmentCents);
  if (input.installmentCents <= 0) {
    throw new FinancingScheduleError('INVALID_INPUT', 'Valor da parcela precisa ser positivo');
  }
  return buildDueDates(input.firstDueDate, input.installmentCount).map((dueDate, index) => ({
    number: index + 1,
    dueDate,
    principalCents: null,
    interestCents: null,
    chargesCents: 0,
    totalCents: input.installmentCents,
    compositionSource: 'unknown',
  }));
}

export interface CreditorInstallmentInput {
  number: number;
  dueDate: string;
  principalCents: Cents;
  interestCents: Cents;
  chargesCents?: Cents;
  totalCents: Cents;
}

/**
 * Composição fornecida pelo credor, exatamente como no carnê ou contrato
 * (composition_source = 'informed'). Só confere a coerência; nunca recalcula.
 */
export function buildCreditorSchedule(rows: readonly CreditorInstallmentInput[]): ScheduleInstallment[] {
  if (rows.length === 0) {
    throw new FinancingScheduleError('INVALID_CREDITOR_SCHEDULE', 'Cronograma do credor vazio');
  }
  return rows.map((r) => {
    assertCivilDate(r.dueDate);
    const charges = r.chargesCents ?? 0;
    for (const v of [r.principalCents, r.interestCents, charges, r.totalCents]) assertCents(v);
    if (r.principalCents < 0 || r.interestCents < 0 || charges < 0 || r.totalCents <= 0) {
      throw new FinancingScheduleError('INVALID_CREDITOR_SCHEDULE', `Parcela ${r.number}: valores inválidos`);
    }
    if (r.principalCents + r.interestCents + charges !== r.totalCents) {
      throw new FinancingScheduleError(
        'INVALID_CREDITOR_SCHEDULE',
        `Parcela ${r.number}: principal + juros + encargos diferente do total informado pelo credor`,
      );
    }
    return {
      number: r.number,
      dueDate: r.dueDate,
      principalCents: r.principalCents,
      interestCents: r.interestCents,
      chargesCents: charges,
      totalCents: r.totalCents,
      compositionSource: 'informed' as const,
    };
  });
}

export interface ContractScheduleInput {
  amortizationSystem: AmortizationSystem;
  financedCents: Cents;
  installmentCents: Cents;
  installmentCount: number;
  firstDueDate: string;
  rate: number | null;
  ratePeriod: string | null;
  chargesPerInstallmentCents?: Cents;
  /** Quando existe, prevalece sobre qualquer cálculo. */
  creditorSchedule?: readonly CreditorInstallmentInput[] | null;
}

/**
 * Ponto único para montar o cronograma de um contrato, na ordem de prioridade
 * aprovada: credor → Price/SAC com taxa mensal → composição desconhecida.
 * Price/SAC sem taxa mensal NÃO cai para "desconhecida" silenciosamente: o
 * erro obriga a informar a taxa mensal ou a composição do credor.
 */
export function buildContractSchedule(input: ContractScheduleInput): ScheduleInstallment[] {
  if (input.creditorSchedule && input.creditorSchedule.length > 0) {
    return buildCreditorSchedule(input.creditorSchedule);
  }
  const computed = {
    financedCents: input.financedCents,
    rate: input.rate,
    ratePeriod: input.ratePeriod,
    installmentCount: input.installmentCount,
    firstDueDate: input.firstDueDate,
    chargesPerInstallmentCents: input.chargesPerInstallmentCents,
  };
  if (input.amortizationSystem === 'price') {
    // Valor contratado da parcela (sem encargos fixos) é a parcela fixa.
    return buildPriceSchedule({
      ...computed,
      contractedPaymentCents: input.installmentCents - (input.chargesPerInstallmentCents ?? 0),
    });
  }
  if (input.amortizationSystem === 'sac') return buildSacSchedule(computed);
  return buildUnknownCompositionSchedule({
    installmentCents: input.installmentCents,
    installmentCount: input.installmentCount,
    firstDueDate: input.firstDueDate,
  });
}

function row(
  number: number,
  dueDate: string,
  principal: Cents,
  interest: Cents,
  charges: Cents,
  source: CompositionSource,
): ScheduleInstallment {
  return {
    number,
    dueDate,
    principalCents: principal,
    interestCents: interest,
    chargesCents: charges,
    totalCents: principal + interest + charges,
    compositionSource: source,
  };
}

// ---------------------------------------------------------------------------
// Conferência (mesmas regras da RPC create_vehicle_financing + checks da 115)
// ---------------------------------------------------------------------------

export type ScheduleIssueCode =
  | 'COUNT_MISMATCH'
  | 'NUMBERING'
  | 'DUE_DATES_NOT_INCREASING'
  | 'FIRST_DUE_DATE_MISMATCH'
  | 'COMPOSITION_SOURCE_MISMATCH'
  | 'PRINCIPAL_SUM_MISMATCH'
  | 'UNKNOWN_WITH_VALUES'
  | 'KNOWN_WITHOUT_VALUES'
  | 'TOTAL_MISMATCH'
  | 'NON_POSITIVE_TOTAL';

export interface ScheduleIssue {
  code: ScheduleIssueCode;
  number?: number;
  message: string;
}

export function validateSchedule(
  rows: readonly ScheduleInstallment[],
  contract: {
    installmentCount: number;
    firstDueDate: string;
    financedCents: Cents;
    amortizationSystem: AmortizationSystem;
  },
): ScheduleIssue[] {
  const issues: ScheduleIssue[] = [];
  if (rows.length !== contract.installmentCount) {
    issues.push({code: 'COUNT_MISMATCH', message: `O cronograma tem ${rows.length} parcelas; o contrato informa ${contract.installmentCount}`});
  }
  rows.forEach((r, index) => {
    if (r.number !== index + 1) {
      issues.push({code: 'NUMBERING', number: r.number, message: 'Parcelas precisam ser numeradas de 1 a n, em ordem'});
    }
    if (index > 0 && r.dueDate <= rows[index - 1]!.dueDate) {
      issues.push({code: 'DUE_DATES_NOT_INCREASING', number: r.number, message: 'Vencimentos precisam ser crescentes'});
    }
    if (r.totalCents <= 0) {
      issues.push({code: 'NON_POSITIVE_TOTAL', number: r.number, message: 'Total da parcela precisa ser positivo'});
    }
    if (r.compositionSource === 'unknown') {
      if (r.principalCents !== null || r.interestCents !== null) {
        issues.push({code: 'UNKNOWN_WITH_VALUES', number: r.number, message: 'Composição desconhecida não pode ter juros nem principal (decisão 2)'});
      }
    } else if (r.principalCents === null || r.interestCents === null) {
      issues.push({code: 'KNOWN_WITHOUT_VALUES', number: r.number, message: 'Composição informada ou calculada exige juros e principal'});
    } else if (r.principalCents + r.interestCents + r.chargesCents !== r.totalCents) {
      issues.push({code: 'TOTAL_MISMATCH', number: r.number, message: 'Principal + juros + encargos precisa ser igual ao total'});
    }
    if (
      (r.compositionSource === 'computed_price' && contract.amortizationSystem !== 'price') ||
      (r.compositionSource === 'computed_sac' && contract.amortizationSystem !== 'sac')
    ) {
      issues.push({code: 'COMPOSITION_SOURCE_MISMATCH', number: r.number, message: 'Composição calculada exige o sistema correspondente no contrato'});
    }
  });
  if (rows[0] && rows[0].dueDate !== contract.firstDueDate) {
    issues.push({code: 'FIRST_DUE_DATE_MISMATCH', number: 1, message: 'A primeira parcela precisa vencer na data da primeira parcela do contrato'});
  }
  const computed = rows.filter((r) => r.compositionSource === 'computed_price' || r.compositionSource === 'computed_sac');
  if (computed.length > 0) {
    const sum = computed.reduce((total, r) => total + (r.principalCents ?? 0), 0);
    if (sum !== contract.financedCents) {
      issues.push({code: 'PRINCIPAL_SUM_MISMATCH', message: `A soma das amortizações (${sum}) precisa ser igual ao valor financiado (${contract.financedCents})`});
    }
  }
  return issues;
}
