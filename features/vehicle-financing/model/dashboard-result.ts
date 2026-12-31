/**
 * "Resultado após juros" do Dashboard Executivo: é o mesmo número da linha
 * "Resultado após custos financeiros" do DRE (resultAfterFinancingCents sobre
 * o mesmo custo financeiro do período). Nada é recalculado aqui; esta função
 * só decide o que o card e a exportação mostram, com os mesmos avisos.
 */

import type {DashboardFinancingResult} from '../queries/financing-dre-queries';
import type {Cents} from '../utils/cents';
import {resultAfterFinancingCents} from './dre-financing';
import {formatCents} from './format';

export const DASHBOARD_RESULT_AFTER_INTEREST_TITLE = 'Resultado após juros';

export interface DashboardResultAfterInterest {
  /** Null quando não há como calcular (falha, centro de custo ou sem período). */
  valueCents: Cents | null;
  /** Juros e encargos descontados; null junto com `valueCents`. */
  chargesCents: Cents | null;
  subtitle: string;
  /** O que ficou de fora do valor. */
  notes: string[];
}

/** Null = a empresa não tem contratos ou o usuário não lê financiamentos: sem card. */
export function buildDashboardResultAfterInterest(input: {
  data: DashboardFinancingResult | null;
  failed: boolean;
  /** Lucro Operacional do Dashboard, em reais; null no modo só custos. */
  operatingProfit: number | null;
  /** Falso = período sem viagens, receita nem custos (o Lucro Operacional mostra "—"). */
  hasOperationalData?: boolean;
}): DashboardResultAfterInterest | null {
  const {data, failed, operatingProfit, hasOperationalData = true} = input;
  const unavailable = (subtitle: string): DashboardResultAfterInterest => ({
    valueCents: null,
    chargesCents: null,
    subtitle,
    notes: [],
  });
  if (failed) return unavailable('não foi possível carregar os juros dos financiamentos');
  if (!data || data.kind !== 'ok') return null;
  if (data.costCenterFilter) {
    return unavailable('não se aplica com filtro de centro de custo');
  }
  const {period} = data;
  if (!period) return unavailable('selecione um período para calcular');

  const valueCents = resultAfterFinancingCents(operatingProfit, period.financialCostCents);
  if (valueCents === null) return unavailable('sem lucro operacional para calcular');

  if (!hasOperationalData && period.financialCostCents === 0) {
    return unavailable('sem dados para o período selecionado');
  }

  const late = period.lateChargesCents !== 0 ? ` (${formatCents(period.lateChargesCents)} por atraso)` : '';
  const notes: string[] = [];
  const unknown = period.unknownComposition;
  if (unknown.count > 0) {
    notes.push(
      `Faltam os juros de ${unknown.count} ${unknown.count === 1 ? 'parcela' : 'parcelas'} (${formatCents(unknown.cents)}) sem composição informada.`,
    );
  }
  if (!period.includesUnallocated) {
    notes.push('Com este filtro, entra só a parte dos juros rateada às viagens.');
  } else if (period.partialMonths) {
    notes.push('O período corta um mês: dele, entram só os juros rateados às viagens.');
  }
  return {
    valueCents,
    chargesCents: period.financialCostCents,
    subtitle:
      period.financialCostCents === 0
        ? 'sem juros de financiamentos no período'
        : `lucro operacional − ${formatCents(period.financialCostCents)} de juros e encargos${late}`,
    notes,
  };
}
