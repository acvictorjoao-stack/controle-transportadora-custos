/**
 * Fluxo de Caixa (etapa 5): as linhas do financiamento vêm da view
 * financial_cash_flow_lines (migration 116), com source_module
 * 'vehicle_financing' e financial_entry_id nulo. A tela do Fluxo de Caixa só
 * as inclui quando a página passa esta origem (módulo habilitado e
 * financiamentos:read). Etapa 8 (M1): o Dashboard Financeiro passa a mesma
 * origem, na mesma condição, para mostrar os mesmos totais do Fluxo de Caixa.
 * A conciliação não a passa (as linhas não têm lançamento para conciliar).
 */

import {ROUTES} from '@/constants/routes/paths';
import type {CashFlowExternalSource} from '@/features/cash-flow/types';

export const FINANCING_CASH_FLOW_SOURCE_MODULE = 'vehicle_financing';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const LINE_ID = new RegExp(`^vf:(${UUID}):(${UUID}):(?:open|payment:${UUID})$`, 'i');

/** line_id = 'vf:<contrato>:<parcela>:open' ou 'vf:<contrato>:<parcela>:payment:<pagamento>'. */
export function parseFinancingCashFlowLineId(
  lineId: string,
): {financingId: string; installmentId: string} | null {
  const match = LINE_ID.exec(lineId);
  if (!match) return null;
  return {financingId: match[1]!, installmentId: match[2]!};
}

export const financingCashFlowSource: CashFlowExternalSource = {
  sourceModule: FINANCING_CASH_FLOW_SOURCE_MODULE,
  cashFlowType: 'pagamento',
  originLabel: 'Financiamento',
  hrefForLine: (lineId) => {
    const parsed = parseFinancingCashFlowLineId(lineId);
    return parsed ? ROUTES.financiamentosContratoDetail(parsed.financingId) : null;
  },
};
