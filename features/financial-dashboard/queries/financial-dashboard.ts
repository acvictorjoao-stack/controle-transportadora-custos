import type {SupabaseClient} from '@supabase/supabase-js';

import {ACCOUNTS_PAYABLE_SOURCE_MODULE} from '@/features/accounts-payable/constants';
import {ACCOUNTS_RECEIVABLE_SOURCE_MODULE} from '@/features/accounts-receivable/constants';
import {CASH_FLOW_SOURCE_MODULES} from '@/features/cash-flow/constants';
import {getCashFlowSummary} from '@/features/cash-flow/queries';
import type {CashFlowExternalSource, CashFlowQueryOptions} from '@/features/cash-flow/types';
import {
  getCashFlowAmount,
  getCashFlowPerson,
  getCashFlowType,
} from '@/features/cash-flow/utils/cash-flow-mappers';
import {listFinancialEntries} from '@/features/financial/queries';
import type {FinancialEntryStatus} from '@/features/financial/types';
import {mapDatabaseError} from '@/features/master/companies/utils/database-error';
import {fetchAllPagedRows} from '@/lib/supabase/fetch-all-pages';

import {FINANCIAL_DASHBOARD_UPCOMING_LIMIT} from '../constants';
import type {
  FinancialDashboardData,
  FinancialDashboardExternalBreakdown,
  FinancialDashboardUpcomingRow,
} from '../types';
import {localDateIso, startOfMonthIso} from '../utils/dates';

type MetricRow = {
  entry_type: string;
  line_status: FinancialEntryStatus;
  line_amount: number;
  source_module: string | null;
  due_date: string | null;
  movement_date: string;
};

const METRIC_COLUMNS =
  'entry_type, line_status, line_amount, source_module, due_date, movement_date';

function isOpenStatus(status: FinancialEntryStatus): boolean {
  return status === 'pending' || status === 'overdue';
}

// O estorno só anula o original (que sai da conta como 'reversed'), como no Fluxo de Caixa.
function isReceivable(row: Pick<MetricRow, 'source_module' | 'entry_type'>): boolean {
  if (row.entry_type === 'reversal') return false;
  return (
    row.source_module === ACCOUNTS_RECEIVABLE_SOURCE_MODULE || row.entry_type === 'revenue'
  );
}

function isPayable(row: Pick<MetricRow, 'source_module' | 'entry_type'>): boolean {
  if (row.entry_type === 'reversal') return false;
  return row.source_module === ACCOUNTS_PAYABLE_SOURCE_MODULE || row.entry_type === 'expense';
}


function isOverdueOpen(row: MetricRow, today: string): boolean {
  if (!isOpenStatus(row.line_status)) return false;
  if (row.line_status === 'overdue') return true;
  return Boolean(row.due_date && row.due_date < today);
}

type ExternalUpcomingRow = {
  line_id: string;
  line_status: FinancialEntryStatus;
  source_module: string | null;
  due_date: string | null;
  line_amount: number;
  supplier: string | null;
  client: string | null;
};

/**
 * Próximos vencimentos das origens externas (linhas sem lançamento), lidos da
 * mesma view do Fluxo de Caixa. Só roda quando há origem externa.
 */
async function listExternalUpcoming(
  supabase: SupabaseClient,
  companyId: string,
  externalSources: readonly CashFlowExternalSource[],
  today: string,
): Promise<FinancialDashboardUpcomingRow[]> {
  if (externalSources.length === 0) return [];
  const byModule = new Map(externalSources.map((source) => [source.sourceModule, source] as const));
  const {data, error} = await supabase
    .from('financial_cash_flow_lines')
    .select('line_id, line_status, source_module, due_date, line_amount, supplier, client')
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .in('source_module', [...byModule.keys()])
    .in('line_status', ['pending', 'overdue'])
    .gte('due_date', today)
    .order('due_date', {ascending: true})
    .order('line_id', {ascending: true})
    .limit(FINANCIAL_DASHBOARD_UPCOMING_LIMIT);
  if (error) throw new Error(mapDatabaseError(error));

  const items: FinancialDashboardUpcomingRow[] = [];
  for (const row of (data ?? []) as ExternalUpcomingRow[]) {
    const source = row.source_module ? byModule.get(row.source_module) : undefined;
    if (!source) continue;
    items.push({
      id: row.line_id,
      dueDate: row.due_date,
      cashFlowType: source.cashFlowType,
      personName: source.cashFlowType === 'recebimento' ? row.client : row.supplier,
      amount: Number(row.line_amount),
      currency: 'BRL',
      entryStatus: row.line_status,
      href: source.hrefForLine(row.line_id),
      originLabel: source.originLabel,
    });
  }
  return items;
}

/**
 * Painel financeiro. `externalSources` (opcional) inclui origens sem
 * lançamento com a mesma regra do Fluxo de Caixa, para que os dois mostrem os
 * mesmos totais. Sem ela, consultas e números são exatamente os de sempre.
 */
export async function getFinancialDashboardData(
  supabase: SupabaseClient,
  companyId: string,
  options: CashFlowQueryOptions = {},
): Promise<FinancialDashboardData> {
  const today = localDateIso();
  const monthStart = startOfMonthIso();
  const externalSources = options.externalSources ?? [];
  const externalByModule = new Map(
    externalSources.map((source) => [source.sourceModule, source] as const),
  );
  const sourceModules = [
    ...CASH_FLOW_SOURCE_MODULES,
    ...externalSources.map((source) => source.sourceModule),
  ];

  const [summary, rows, upcoming, externalUpcoming] = await Promise.all([
    getCashFlowSummary(supabase, companyId, externalSources.length ? {externalSources} : undefined),
    fetchAllPagedRows<MetricRow>(
      async (from, to) =>
        supabase
          .from('financial_cash_flow_lines')
          .select(METRIC_COLUMNS, {count: 'exact'})
          .eq('company_id', companyId)
          .is('deleted_at', null)
          .in('source_module', sourceModules)
          .in('line_status', ['pending', 'overdue', 'paid'])
          .order('line_id', {ascending: true})
          .range(from, to),
      {
        mapError: (error) => new Error(mapDatabaseError(error)),
      },
    ),
    listFinancialEntries(supabase, {
      companyId,
      page: 1,
      pageSize: FINANCIAL_DASHBOARD_UPCOMING_LIMIT,
      filters: {
        sourceModules: [...CASH_FLOW_SOURCE_MODULES],
        entryStatuses: ['pending', 'overdue'],
        dueDateFrom: today,
      },
      sort: {sortBy: 'due_date', sortOrder: 'asc'},
    }),
    listExternalUpcoming(supabase, companyId, externalSources, today),
  ]);

  const breakdown = new Map<string, FinancialDashboardExternalBreakdown>(
    externalSources.map((source) => [
      source.sourceModule,
      {originLabel: source.originLabel, aPagar: 0, quantidadeAPagar: 0, vencidasAPagar: 0, pagoMes: 0},
    ]),
  );

  let receberQtd = 0;
  let pagarQtd = 0;
  let recebidoMes = 0;
  let recebidoHoje = 0;
  let pagoMes = 0;
  let pagoHoje = 0;
  let vencidasReceber = 0;
  let vencidasPagar = 0;

  for (const row of rows) {
    const amount = Number(row.line_amount);
    const receivable = isReceivable(row);
    const payable = isPayable(row);
    const external =
      row.source_module && externalByModule.has(row.source_module)
        ? breakdown.get(row.source_module)
        : undefined;
    if (external && payable) {
      if (isOpenStatus(row.line_status)) {
        external.aPagar += amount;
        external.quantidadeAPagar += 1;
        if (isOverdueOpen(row, today)) external.vencidasAPagar += amount;
      } else if (
        row.line_status === 'paid' &&
        row.movement_date >= monthStart &&
        row.movement_date <= today
      ) {
        external.pagoMes += amount;
      }
    }

    if (isOpenStatus(row.line_status)) {
      if (receivable) receberQtd += 1;
      if (payable) pagarQtd += 1;

      if (isOverdueOpen(row, today)) {
        if (receivable) vencidasReceber += amount;
        if (payable) vencidasPagar += amount;
      }
      continue;
    }

    if (row.line_status !== 'paid') continue;

    const paidDate = row.movement_date;

    if (receivable) {
      if (paidDate >= monthStart && paidDate <= today) recebidoMes += amount;
      if (paidDate === today) recebidoHoje += amount;
    }

    if (payable) {
      if (paidDate >= monthStart && paidDate <= today) pagoMes += amount;
      if (paidDate === today) pagoHoje += amount;
    }
  }

  const entryUpcoming: FinancialDashboardUpcomingRow[] = upcoming.items.map((entry) => {
    const cashFlowType = getCashFlowType(entry) ?? 'pagamento';
    return {
      id: entry.id,
      dueDate: entry.dueDate,
      cashFlowType,
      personName: getCashFlowPerson(entry),
      amount: getCashFlowAmount(entry),
      currency: entry.currency || 'BRL',
      entryStatus: entry.entryStatus,
    };
  });
  // Com origem externa: as duas listas juntas, pelo vencimento, no mesmo limite.
  const proximosVencimentos = externalUpcoming.length
    ? [...entryUpcoming, ...externalUpcoming]
        .sort((a, b) => (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31'))
        .slice(0, FINANCIAL_DASHBOARD_UPCOMING_LIMIT)
    : entryUpcoming;

  return {
    summary,
    contasAReceber: {
      total: summary.aReceber,
      quantidade: receberQtd,
    },
    contasAPagar: {
      total: summary.aPagar,
      quantidade: pagarQtd,
    },
    recebimentos: {
      mes: recebidoMes,
      hoje: recebidoHoje,
    },
    pagamentos: {
      mes: pagoMes,
      hoje: pagoHoje,
    },
    inadimplencia: {
      aReceber: vencidasReceber,
      aPagar: vencidasPagar,
    },
    proximosVencimentos,
    resumo: {
      totalRecebido: summary.entradasRecebidas,
      totalPago: summary.saidasPagas,
      resultado: summary.saldoAtual,
    },
    ...(externalSources.length ? {externalBreakdown: [...breakdown.values()]} : {}),
  };
}
