/**
 * Soma, por mês, os números mensais do motor (computeMonthlyFigures) de vários
 * contratos. Só soma centavos já calculados pelo motor; não recalcula nada.
 */

import type {MonthlyFinancingFigures} from '../services/monthly-figures';
import type {FinancingMonthTotals} from './view-types';

export function emptyMonthTotals(month: string): FinancingMonthTotals {
  return {
    month,
    interestCents: 0,
    chargesCents: 0,
    lateChargesCents: 0,
    financialCostCents: 0,
    amortizationCents: 0,
    paidPrincipalCents: 0,
    installmentTotalCents: 0,
    unknownCompositionCents: 0,
    cashOutCents: 0,
  };
}

function add(target: FinancingMonthTotals, f: Omit<FinancingMonthTotals, 'month'>): void {
  target.interestCents += f.interestCents;
  target.chargesCents += f.chargesCents;
  target.lateChargesCents += f.lateChargesCents;
  target.financialCostCents += f.financialCostCents;
  target.amortizationCents += f.amortizationCents;
  target.paidPrincipalCents += f.paidPrincipalCents;
  target.installmentTotalCents += f.installmentTotalCents;
  target.unknownCompositionCents += f.unknownCompositionCents;
  target.cashOutCents += f.cashOutCents;
}

/** Os 12 meses de um ano (YYYY-01-01 … YYYY-12-01), com zeros onde não há valor. */
export function totalsByMonthOfYear(figures: readonly MonthlyFinancingFigures[], year: number): FinancingMonthTotals[] {
  const months = Array.from({length: 12}, (_, k) => emptyMonthTotals(`${year}-${String(k + 1).padStart(2, '0')}-01`));
  const index = new Map(months.map((m) => [m.month, m]));
  for (const f of figures) {
    const target = index.get(f.month);
    if (target) add(target, f);
  }
  return months;
}

export function sumMonthTotals(months: readonly FinancingMonthTotals[], label: string): FinancingMonthTotals {
  const total = emptyMonthTotals(label);
  for (const m of months) add(total, m);
  return total;
}

/** Todos os meses de um contrato, em ordem. */
export function totalsByMonth(figures: readonly MonthlyFinancingFigures[]): FinancingMonthTotals[] {
  const index = new Map<string, FinancingMonthTotals>();
  for (const f of figures) {
    const target = index.get(f.month) ?? emptyMonthTotals(f.month);
    add(target, f);
    index.set(f.month, target);
  }
  return [...index.values()].sort((a, b) => a.month.localeCompare(b.month));
}
