/**
 * Os três números de cada mês (planejamento, seção 4 — "Os três números"):
 *
 * - Caixa do mês: pagamentos com payment_date no mês (inclui encargos de
 *   atraso), menos estornos — o estorno sai na data do próprio estorno.
 * - Custo financeiro do mês: juros + encargos das parcelas com competência no
 *   mês (decisão 1: mês de vencimento) + encargos de atraso pagos no mês
 *   (decisão 5). O estorno de um encargo de atraso corrige o mês do pagamento
 *   estornado, como na view vehicle_financing_monthly_cost.
 * - Amortização PROGRAMADA do mês: principal das parcelas com competência no
 *   mês, pagas ou não. Não é caixa e não diz quanto o saldo devedor caiu.
 * - Amortização PAGA do mês: principal efetivamente aplicado pelos pagamentos
 *   com payment_date no mês, menos estornos (o estorno sai na data do próprio
 *   estorno, como o caixa). É o que reduziu o saldo devedor.
 *
 * Parcelas sem composição não geram custo nem amortização: o total delas fica
 * em `unknownCompositionCents` (decisão 2). Parcelas canceladas e contratos
 * cancelados ou excluídos ficam fora da competência, como na view.
 */

import type {
  FinancingSummary,
  FinancingVehicleLink,
  InstallmentState,
  PaymentRecord,
} from '../types';
import {type Cents, distributeByLargestRemainder} from '../utils/cents';
import {competenceMonth, lastDayOfMonth} from '../utils/civil-month';

export interface InstallmentRef {
  installmentId: string;
  number: number;
}

export interface MonthlyFinancingFigures {
  financingId: string;
  month: string;
  cashOutCents: Cents;
  interestCents: Cents;
  chargesCents: Cents;
  lateChargesCents: Cents;
  /** juros + encargos + encargos de atraso */
  financialCostCents: Cents;
  /** Amortização PROGRAMADA: principal das parcelas com competência no mês. */
  amortizationCents: Cents;
  /** Amortização PAGA: principal aplicado pelos pagamentos do mês, menos estornos. */
  paidPrincipalCents: Cents;
  /** Soma das parcelas com competência no mês (base do "custo de caixa" de referência). */
  installmentTotalCents: Cents;
  unknownCompositionCents: Cents;
  /** Parcelas que compõem a competência do mês (rastreabilidade). */
  installments: InstallmentRef[];
}

function emptyFigures(financingId: string, month: string): MonthlyFinancingFigures {
  return {
    financingId,
    month,
    cashOutCents: 0,
    interestCents: 0,
    chargesCents: 0,
    lateChargesCents: 0,
    financialCostCents: 0,
    amortizationCents: 0,
    paidPrincipalCents: 0,
    installmentTotalCents: 0,
    unknownCompositionCents: 0,
    installments: [],
  };
}

export function computeMonthlyFigures(input: {
  financings: readonly FinancingSummary[];
  installments: readonly InstallmentState[];
  payments: readonly PaymentRecord[];
}): MonthlyFinancingFigures[] {
  const financingById = new Map(input.financings.map((f) => [f.id, f]));
  const installmentById = new Map(input.installments.map((i) => [i.id, i]));
  const paymentById = new Map(input.payments.map((p) => [p.id, p]));
  const figures = new Map<string, MonthlyFinancingFigures>();

  const bucket = (financingId: string, month: string) => {
    const key = `${financingId}|${month}`;
    let entry = figures.get(key);
    if (!entry) {
      entry = emptyFigures(financingId, month);
      figures.set(key, entry);
    }
    return entry;
  };

  for (const inst of input.installments) {
    const fin = financingById.get(inst.financingId);
    if (!fin || fin.deletedAt || fin.status === 'cancelled' || inst.status === 'cancelled') continue;
    const entry = bucket(inst.financingId, competenceMonth(inst.dueDate));
    entry.installmentTotalCents += inst.totalCents;
    entry.installments.push({installmentId: inst.id, number: inst.number});
    if (inst.compositionSource === 'unknown') {
      entry.unknownCompositionCents += inst.totalCents;
    } else {
      entry.interestCents += inst.interestCents ?? 0;
      entry.chargesCents += inst.chargesCents;
      entry.amortizationCents += inst.principalCents ?? 0;
    }
  }

  for (const pay of input.payments) {
    const inst = installmentById.get(pay.installmentId);
    if (!inst) continue;
    const fin = financingById.get(inst.financingId);
    if (!fin || fin.deletedAt) continue;
    const sign = pay.kind === 'payment' ? 1 : -1;

    // Caixa: na data do próprio movimento.
    const cashBucket = bucket(inst.financingId, competenceMonth(pay.paymentDate));
    cashBucket.cashOutCents += sign * pay.amountCents;
    // Amortização paga: principal aplicado, na data do próprio movimento.
    cashBucket.paidPrincipalCents += sign * pay.appliedPrincipalCents;

    // Encargo de atraso: mês do pagamento; o estorno corrige o mês do pagamento estornado.
    if (pay.lateChargesCents !== 0) {
      const original = pay.reversesPaymentId ? paymentById.get(pay.reversesPaymentId) : undefined;
      const month = competenceMonth(original?.paymentDate ?? pay.paymentDate);
      bucket(inst.financingId, month).lateChargesCents += sign * pay.lateChargesCents;
    }
  }

  return [...figures.values()]
    .map((f) => ({
      ...f,
      financialCostCents: f.interestCents + f.chargesCents + f.lateChargesCents,
      installments: [...f.installments].sort((a, b) => a.number - b.number),
    }))
    .sort((a, b) => a.financingId.localeCompare(b.financingId) || a.month.localeCompare(b.month));
}

export interface VehicleMonthlyFigures extends Omit<MonthlyFinancingFigures, 'cashOutCents'> {
  /** null = nenhum veículo vigente no último dia do mês. */
  vehicleId: string | null;
  sharePercent: number;
}

/** Vínculos vigentes no último dia do mês (planejamento, seção 5, item 2). */
export function linksAtMonthEnd(
  links: readonly FinancingVehicleLink[],
  financingId: string,
  month: string,
): FinancingVehicleLink[] {
  const monthEnd = lastDayOfMonth(month);
  return links
    .filter(
      (l) =>
        l.financingId === financingId &&
        l.startDate <= monthEnd &&
        (l.endDate === null || l.endDate >= monthEnd),
    )
    .sort((a, b) => a.vehicleId.localeCompare(b.vehicleId));
}

/**
 * Divide os números de competência de cada contrato/mês entre os veículos pelos
 * percentuais vigentes no fim do mês. Cada componente é dividido pelo maior
 * resto, então a soma por veículo bate exatamente com o total. O caixa não é
 * dividido: é do contrato (Fluxo de Caixa).
 */
export function splitFiguresByVehicle(
  figures: readonly MonthlyFinancingFigures[],
  links: readonly FinancingVehicleLink[],
): VehicleMonthlyFigures[] {
  const out: VehicleMonthlyFigures[] = [];
  for (const f of figures) {
    const active = linksAtMonthEnd(links, f.financingId, f.month);
    if (active.length === 0) {
      out.push({
        financingId: f.financingId,
        month: f.month,
        vehicleId: null,
        sharePercent: 100,
        interestCents: f.interestCents,
        chargesCents: f.chargesCents,
        lateChargesCents: f.lateChargesCents,
        financialCostCents: f.financialCostCents,
        amortizationCents: f.amortizationCents,
        paidPrincipalCents: f.paidPrincipalCents,
        installmentTotalCents: f.installmentTotalCents,
        unknownCompositionCents: f.unknownCompositionCents,
        installments: f.installments,
      });
      continue;
    }
    const weights = active.map((l) => l.sharePercent);
    const split = (value: Cents) => distributeByLargestRemainder(value, weights);
    const interest = split(f.interestCents);
    const charges = split(f.chargesCents);
    const late = split(f.lateChargesCents);
    const amortization = split(f.amortizationCents);
    const paidPrincipal = split(f.paidPrincipalCents);
    const total = split(f.installmentTotalCents);
    const unknown = split(f.unknownCompositionCents);
    active.forEach((link, k) => {
      out.push({
        financingId: f.financingId,
        month: f.month,
        vehicleId: link.vehicleId,
        sharePercent: link.sharePercent,
        interestCents: interest[k]!,
        chargesCents: charges[k]!,
        lateChargesCents: late[k]!,
        financialCostCents: interest[k]! + charges[k]! + late[k]!,
        amortizationCents: amortization[k]!,
        paidPrincipalCents: paidPrincipal[k]!,
        installmentTotalCents: total[k]!,
        unknownCompositionCents: unknown[k]!,
        installments: f.installments,
      });
    });
  }
  return out;
}
