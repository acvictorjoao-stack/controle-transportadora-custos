/**
 * Etapa 8: financiamento nas exportações (Excel/PDF) do DRE e do Dashboard.
 * Funções puras sobre os mesmos resultados que as telas mostram (etapa 7):
 * nada é recalculado aqui, só convertido em KPIs e tabelas da exportação.
 * Valores das tabelas em reais (número), como as demais tabelas exportadas;
 * KPIs em texto formatado, como os KPIs atuais.
 */

import type {AnalyticsExportSection, AnalyticsExportSupplement} from '@/features/analytics-nav/types';
import {EXECUTIVE_OPEN_BALANCE_LABELS} from '@/features/organization/dashboard/utils/executive-kpi-display';

import type {ProfitabilityFinancingColumns} from '../queries/financing-cost-queries';
import type {DashboardFinancingResult, DreFinancingResult} from '../queries/financing-dre-queries';
import type {Cents} from '../utils/cents';
import {
  DASHBOARD_RESULT_AFTER_INTEREST_TITLE,
  type DashboardResultAfterInterest,
} from './dashboard-result';
import {resultAfterFinancingCents} from './dre-financing';
import {formatCents} from './format';

const EMPTY = '—';

/**
 * Auditoria do PR #30 (M2): com o módulo legível, o KPI de Contas a Pagar do
 * Dashboard Executivo deixa explícito que não soma os financiamentos (eles têm
 * card próprio). Só o rótulo muda, na tela e na exportação; o valor é o mesmo.
 */
export const EXECUTIVE_ACCOUNTS_PAYABLE_TITLE_WITHOUT_FINANCING = `${EXECUTIVE_OPEN_BALANCE_LABELS.accountsPayableTitle} (sem financiamentos)`;

export const FINANCING_EXPORT_LABELS = {
  interest: '(−) Juros e encargos de financiamentos',
  late: '(−) Encargos de atraso',
  result: '= Resultado após custos financeiros',
  unavailable: 'Custos de financiamento',
} as const;

const NOTES = {
  error: 'Não foi possível carregar os custos de financiamento. O Lucro Operacional não foi afetado.',
  costCenter:
    'Não exibidos: com filtro de centro de custo, os custos de financiamento não pertencem a um centro de custo.',
  noPeriod: 'Selecione um período (de e até) para incluir os custos de financiamento.',
  filtered: 'Com filtro de cliente, rota ou motorista, entra só a parte rateada às viagens filtradas.',
  partialDre:
    'O período corta algum mês ao meio: desse mês entra só a parte rateada às viagens do período; o não rateado e a amortização entram apenas para meses inteiros.',
  partialDashboard: 'O período corta algum mês ao meio: desse mês entra só a parte rateada às viagens do período.',
  dashboardError: 'Não foi possível carregar os financiamentos. Os demais indicadores não foram afetados.',
} as const;

function reais(cents: Cents | null): number | string {
  return cents === null ? EMPTY : cents / 100;
}

const LINE_COLUMNS = [
  {id: 'line', header: 'Linha'},
  {id: 'value', header: 'Valor (R$)'},
  {id: 'note', header: 'Observação'},
];

function noteSection(title: string, note: string): AnalyticsExportSection {
  return {title, columns: LINE_COLUMNS, rows: [{line: note, value: EMPTY, note: ''}]};
}

/**
 * DRE: as três linhas abaixo do Lucro Operacional viram KPIs (logo depois da
 * Margem Operacional, como no card Resultado) e o detalhe vira uma seção.
 * Sem contratos (`none`), nada muda na exportação.
 */
export function buildDreFinancingExport(
  state: DreFinancingResult | {kind: 'error'},
  operatingProfit: number | null,
): AnalyticsExportSupplement | null {
  if (state.kind === 'none') return null;
  if (state.kind !== 'ok') {
    const note =
      state.kind === 'error' ? NOTES.error : state.kind === 'cost-center' ? NOTES.costCenter : NOTES.noPeriod;
    return {kpis: [{label: FINANCING_EXPORT_LABELS.unavailable, value: note}]};
  }

  const {figures} = state;
  const result = resultAfterFinancingCents(operatingProfit, figures.financialCostCents);
  const rows: AnalyticsExportSection['rows'] = [
    {line: FINANCING_EXPORT_LABELS.interest, value: reais(figures.interestAndChargesCents), note: 'Mês de vencimento da parcela'},
    {line: FINANCING_EXPORT_LABELS.late, value: reais(figures.lateChargesCents), note: 'Mês do pagamento'},
    {
      line: FINANCING_EXPORT_LABELS.result,
      value: reais(result),
      note: result === null ? 'Sem Lucro Operacional no período (modo só custos)' : 'Lucro Operacional − custo financeiro',
    },
    {
      line: 'Amortização paga no período',
      value: reais(figures.paidAmortizationCents),
      note: 'Fora do resultado: principal quitado (menos estornos), reduziu o saldo devedor; não é despesa',
    },
    {
      line: 'Amortização programada no período',
      value: reais(figures.amortizationCents),
      note: 'Fora do resultado: principal das parcelas que vencem no período, pagas ou não; não é caixa',
    },
    {
      line: 'Pagamentos de financiamento no período (caixa)',
      value: reais(figures.paymentsCents),
      note:
        figures.paymentsCents === null
          ? 'O pagamento é do contrato: aparece sem filtros de filial, veículo, cliente, rota ou motorista'
          : 'Saída de caixa, menos estornos; não é despesa',
    },
  ];
  if (figures.unknownComposition.count > 0) {
    const n = figures.unknownComposition.count;
    rows.push({
      line: 'Parcelas sem composição de juros e principal',
      value: reais(figures.unknownComposition.cents),
      note: `${n} ${n === 1 ? 'parcela' : 'parcelas'} com vencimento no período: custo financeiro não calculado nem estimado`,
    });
  }
  if (!figures.includesUnallocated) rows.push({line: NOTES.filtered, value: EMPTY, note: ''});
  if (figures.includesUnallocated && figures.partialMonths) rows.push({line: NOTES.partialDre, value: EMPTY, note: ''});

  return {
    kpis: [
      {label: FINANCING_EXPORT_LABELS.interest, value: formatCents(figures.interestAndChargesCents)},
      {label: FINANCING_EXPORT_LABELS.late, value: formatCents(figures.lateChargesCents)},
      {label: FINANCING_EXPORT_LABELS.result, value: formatCents(result)},
    ],
    sections: [{title: 'Financiamentos', columns: LINE_COLUMNS, rows}],
  };
}

const INDICATOR_COLUMNS = [
  {id: 'indicator', header: 'Indicador'},
  {id: 'value', header: 'Valor'},
  {id: 'note', header: 'Observação'},
];

/**
 * Dashboard Executivo: os indicadores do card "Financiamentos" em duas seções
 * (posição atual e período). Sem contratos, nada muda; com falha, uma linha
 * avisa que os financiamentos ficaram de fora. Com `result`, soma o
 * KPI "Resultado após juros", o mesmo do card da tela.
 */
export function buildDashboardFinancingExport(
  data: DashboardFinancingResult | null,
  failed: boolean,
  result?: DashboardResultAfterInterest | null,
): AnalyticsExportSupplement | null {
  const resultKpis = result
    ? {
        kpis: [
          {
            label: `${DASHBOARD_RESULT_AFTER_INTEREST_TITLE} (${[result.subtitle, ...result.notes].map((text) => text.replace(/\.$/, '')).join('; ')})`,
            value: formatCents(result.valueCents),
          },
        ],
      }
    : {};
  if (failed) return {...resultKpis, sections: [noteSection('Financiamentos', NOTES.dashboardError)]};
  if (!data || data.kind === 'none') return null;

  const {position, period} = data;
  const positionRows: AnalyticsExportSection['rows'] = [
    {indicator: 'Veículos financiados', value: position.financedVehicles, note: 'Vínculos vigentes hoje'},
    {indicator: 'Contratos ativos', value: position.activeContracts, note: ''},
    {
      indicator: 'Parcelas mensais vigentes (R$)',
      value: reais(position.monthlyInstallmentsCents),
      note: 'Soma dos contratos ativos',
    },
    {
      indicator: 'Saldo devedor (R$)',
      value: reais(position.outstandingPrincipalCents),
      note: 'Contratos com composição conhecida',
    },
  ];
  if (position.remainingNominalUnknownCents > 0) {
    positionRows.push({
      indicator: 'Parcelas a vencer sem composição (R$)',
      value: reais(position.remainingNominalUnknownCents),
      note: 'Não é saldo devedor',
    });
  }
  positionRows.push(
    {
      indicator: 'Parcelas vencidas (R$)',
      value: reais(position.overdue.cents),
      note: position.overdue.oldestDueDate
        ? `${position.overdue.count} em aberto; a mais antiga venceu em ${position.overdue.oldestDueDate.split('-').reverse().join('/')}`
        : `${position.overdue.count} em aberto`,
    },
    {
      indicator: 'Próximos vencimentos — 30 dias (R$)',
      value: reais(position.upcoming30.cents),
      note: `${position.upcoming30.count} parcela(s)`,
    },
  );

  let periodRows: AnalyticsExportSection['rows'];
  if (period === null) {
    periodRows = [
      {
        indicator: data.costCenterFilter ? NOTES.costCenter : 'Selecione um período para ver o custo financeiro.',
        value: EMPTY,
        note: '',
      },
    ];
  } else {
    periodRows = [
      {indicator: 'Juros e encargos (R$)', value: reais(period.interestAndChargesCents), note: 'Mês de vencimento da parcela'},
      {indicator: 'Encargos de atraso (R$)', value: reais(period.lateChargesCents), note: 'Mês do pagamento'},
      {indicator: 'Amortização paga (R$)', value: reais(period.paidAmortizationCents), note: 'Fora do resultado; reduziu o saldo devedor'},
      {indicator: 'Amortização programada (R$)', value: reais(period.amortizationCents), note: 'Fora do resultado; parcelas que vencem no período, pagas ou não'},
      {
        indicator: 'Custo financeiro médio por km (R$/km)',
        value: period.financialCostPerKmCents === null ? EMPTY : period.financialCostPerKmCents / 100,
        note: '',
      },
      {
        indicator: 'Participação no custo da frota (%)',
        value: period.fleetCostSharePercent ?? EMPTY,
        note: 'Custo financeiro ÷ (custos operacionais + custo financeiro)',
      },
    ];
    if (!period.includesUnallocated) periodRows.push({indicator: NOTES.filtered, value: EMPTY, note: ''});
    if (period.includesUnallocated && period.partialMonths) {
      periodRows.push({indicator: NOTES.partialDashboard, value: EMPTY, note: ''});
    }
  }

  return {
    ...resultKpis,
    sections: [
      {title: 'Financiamentos — posição atual (não muda com o período)', columns: INDICATOR_COLUMNS, rows: positionRows},
      {title: 'Financiamentos — no período', columns: INDICATOR_COLUMNS, rows: periodRows},
    ],
  };
}

/** Estado do painel de financiamentos da Rentabilidade por Veículo, como a página o resolve. */
export type ProfitabilityFinancingExportState =
  | {kind: 'ok'; data: ProfitabilityFinancingColumns}
  | {kind: 'cost-center'}
  | {kind: 'error'};

const PROFITABILITY_COLUMNS = [
  {id: 'vehicle', header: 'Veículo'},
  {id: 'profit', header: 'Lucro Operacional (R$)'},
  {id: 'financial', header: 'Custo financeiro (R$)'},
  {id: 'allocated', header: 'Rateado às viagens (R$)'},
  {id: 'unallocated', header: 'Não rateado (R$)'},
  {id: 'result', header: 'Resultado após custos financeiros (R$)'},
  {id: 'margin', header: 'Margem após custos financeiros (%)'},
  {id: 'costPerKm', header: 'Custo total/km (R$)'},
  {id: 'amortization', header: 'Amortização programada (R$)'},
  {id: 'paidAmortization', header: 'Amortização paga (R$)'},
  {id: 'cashPerKm', header: 'Parcelas programadas/km (ref.) (R$)'},
];

const PROFITABILITY_SECTION = 'Financiamentos: custo financeiro por veículo';

/** Centavos por km (fracionário) em reais com 4 casas, como na tela. */
function reaisPerKm(cents: number | null): number | string {
  return cents === null ? EMPTY : Math.round(cents * 100) / 10_000;
}

function roundedPercent(value: number | null): number | string {
  return value === null ? EMPTY : Math.round(value * 10) / 10;
}

/**
 * Rentabilidade por Veículo: as colunas do painel de financiamentos (etapa 6)
 * na exportação Excel/PDF, com os mesmos números da tela. Sem linhas (nenhum
 * custo de financiamento no período), nada muda na exportação, como na tela.
 */
export function buildProfitabilityFinancingExport(state: ProfitabilityFinancingExportState | null): AnalyticsExportSupplement | null {
  if (!state) return null;
  if (state.kind === 'cost-center') return {sections: [noteSection(PROFITABILITY_SECTION, NOTES.costCenter)]};
  if (state.kind === 'error') return {sections: [noteSection(PROFITABILITY_SECTION, NOTES.error)]};

  const {data} = state;
  if (data.rows.length === 0) return null;

  const rows: AnalyticsExportSection['rows'] = data.rows.map((r) => ({
    vehicle: r.label,
    profit: reais(r.operationalProfitCents),
    financial: reais(r.financialCostCents),
    allocated: reais(r.allocatedCents),
    unallocated: reais(r.unallocatedCents),
    result: reais(r.resultAfterFinancingCents),
    margin: roundedPercent(r.marginAfterFinancingPercent),
    costPerKm: reaisPerKm(r.totalCostPerKmCents),
    amortization: reais(r.amortizationCents),
    paidAmortization: reais(r.paidAmortizationCents),
    cashPerKm: reaisPerKm(r.cashReferencePerKmCents),
  }));

  const notes: AnalyticsExportSection['rows'] = [
    {
      line: 'Total do custo financeiro no período',
      value: reais(data.totals.financialCostCents),
      note: `Rateado ${formatCents(data.totals.allocatedCents)} · não rateado ${formatCents(data.totals.unallocatedCents)}`,
    },
    {
      line: 'Amortização paga no período',
      value: reais(data.totals.paidAmortizationCents),
      note: 'Fora do resultado: principal quitado (menos estornos), reduziu o saldo devedor; não é despesa',
    },
    {
      line: 'Amortização programada no período',
      value: reais(data.totals.amortizationCents),
      note: 'Fora do resultado: principal das parcelas que vencem no período, pagas ou não; não é caixa',
    },
    {
      line: 'Parcelas programadas/km',
      value: EMPTY,
      note: 'Só referência, não é caixa. Custo financeiro = juros e encargos (mês da parcela) + multa e mora (mês do pagamento). Sem depreciação.',
    },
  ];
  if (data.totals.noVehicleCents > 0) {
    notes.push({line: 'Meses sem veículo vigente no contrato', value: reais(data.totals.noVehicleCents), note: 'Não pertencem a nenhum veículo'});
  }
  if (!data.includesUnallocated) notes.push({line: NOTES.filtered, value: EMPTY, note: ''});
  if (data.includesUnallocated && data.partialMonths) notes.push({line: NOTES.partialDre, value: EMPTY, note: ''});

  return {
    kpis: [{label: 'Custo financeiro dos financiamentos', value: formatCents(data.totals.financialCostCents)}],
    sections: [
      {title: PROFITABILITY_SECTION, columns: PROFITABILITY_COLUMNS, rows},
      {title: 'Financiamentos: totais e observações', columns: LINE_COLUMNS, rows: notes},
    ],
  };
}
