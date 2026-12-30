import type {SupabaseClient} from '@supabase/supabase-js';

import {ACCOUNTS_PAYABLE_SOURCE_MODULE} from '@/features/accounts-payable/constants';
import {ACCOUNTS_RECEIVABLE_SOURCE_MODULE} from '@/features/accounts-receivable/constants';
import {TRIP_EXPENSE_SOURCE_MODULE} from '@/features/financial/constants/operation-financial';
import {listFinancialEntriesByIds} from '@/features/financial/queries';
import type {
  FinancialEntryStatus,
  FinancialEntryType,
  FinancialListFilters,
} from '@/features/financial/types';
import {mapDatabaseError} from '@/features/master/companies/utils/database-error';
import {fetchAllPagedRows, type PagedFetchResult} from '@/lib/supabase/fetch-all-pages';

import {CASH_FLOW_PAGE_SIZE, CASH_FLOW_SOURCE_MODULES} from '../constants';
import type {
  CashFlowExternalSource,
  CashFlowLine,
  CashFlowListFilters,
  CashFlowQueryOptions,
  CashFlowSummary,
  PaginatedCashFlow,
} from '../types';
import {
  getCashFlowSignedLineAmount,
  getCashFlowType,
  mapCashFlowLine,
  mapExternalCashFlowLine,
} from '../utils/cash-flow-mappers';

type CashFlowLineRow = {
  line_id: string;
  /** Nulo nas linhas de origem externa (sem lançamento em financial_entries). */
  financial_entry_id: string | null;
  company_id?: string;
  entry_type: FinancialEntryType;
  line_status: FinancialEntryStatus;
  source_module: string | null;
  movement_date: string;
  line_amount: number;
  description?: string | null;
  supplier?: string | null;
  client?: string | null;
  due_date?: string | null;
};

const CASH_FLOW_VIEW = 'financial_cash_flow_lines';

const LINE_COLUMNS =
  'line_id, financial_entry_id, entry_type, line_status, source_module, movement_date, line_amount';

/** Colunas extras só quando há origem externa (montam a linha sem lançamento). */
const EXTERNAL_LINE_COLUMNS =
  'line_id, financial_entry_id, entry_type, line_status, source_module, movement_date, line_amount, company_id, description, supplier, client, due_date';

function sanitizeSearchTerm(value: string): string {
  return value.replace(/[%(),]/g, '').trim();
}

function isOpenStatus(status: FinancialEntryStatus): boolean {
  return status === 'pending' || status === 'overdue';
}

function postgrestError(error: {message: string; code?: string}): Error {
  return new Error(mapDatabaseError(error));
}

function resolveListFilters(
  filters: CashFlowListFilters = {},
  externalSources: readonly CashFlowExternalSource[] = [],
): FinancialListFilters {
  const financialFilters: FinancialListFilters = {
    sourceModules: [
      ...CASH_FLOW_SOURCE_MODULES,
      ...externalSources.map((source) => source.sourceModule),
    ],
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
  };

  if (filters.cashFlowType === 'recebimento' || filters.cashFlowType === 'pagamento') {
    const base =
      filters.cashFlowType === 'recebimento'
        ? ACCOUNTS_RECEIVABLE_SOURCE_MODULE
        : ACCOUNTS_PAYABLE_SOURCE_MODULE;
    const extra = externalSources
      .filter((source) => source.cashFlowType === filters.cashFlowType)
      .map((source) => source.sourceModule);
    // Sem origem externa do tipo: exatamente o filtro de sempre (eq).
    financialFilters.sourceModule = extra.length ? undefined : base;
    financialFilters.sourceModules = extra.length ? [base, ...extra] : undefined;
    financialFilters.entryType = filters.cashFlowType === 'recebimento' ? 'revenue' : 'expense';
  }

  if (filters.entryStatus === 'pending') {
    financialFilters.entryStatuses = ['pending', 'overdue'];
  } else if (filters.entryStatus) {
    financialFilters.entryStatus = filters.entryStatus;
  } else {
    financialFilters.entryStatuses = ['pending', 'overdue', 'paid'];
  }

  return financialFilters;
}

function signedLineAmount(row: CashFlowLineRow): number {
  const type = getCashFlowType({sourceModule: row.source_module, entryType: row.entry_type});
  return getCashFlowSignedLineAmount(type, Number(row.line_amount));
}

function sumSigned(rows: CashFlowLineRow[]): number {
  return rows.reduce((sum, row) => sum + signedLineAmount(row), 0);
}

/**
 * O lançamento de estorno só anula o original, que já sai do caixa ao ficar
 * 'reversed'. Contá-lo viraria uma saída nova. O estorno de recebimento é outra
 * coisa: vem como movimento negativo do próprio título e continua entrando.
 */
function isCashMovement(row: CashFlowLineRow): boolean {
  return row.entry_type !== 'reversal';
}

/**
 * Gasto da viagem pago com adiantamento do motorista não é uma segunda saída de
 * caixa: o dinheiro saiu no adiantamento (Fase 1, D6/D8). Esses lançamentos (e
 * os estornos deles) ficam fora do caixa; continuam no custo da viagem e da DRE.
 */
async function excludeAdvanceConsumption(
  supabase: SupabaseClient,
  companyId: string,
  rows: CashFlowLineRow[],
): Promise<CashFlowLineRow[]> {
  if (!rows.some((row) => row.source_module === TRIP_EXPENSE_SOURCE_MODULE)) return rows;

  const {data: consumed, error} = await supabase
    .from('financial_entries')
    .select('id')
    .eq('company_id', companyId)
    .eq('source_module', TRIP_EXPENSE_SOURCE_MODULE)
    .eq('metadata->>treatment', 'paid_by_advance');
  if (error) throw postgrestError(error);

  const excluded = new Set((consumed ?? []).map((row) => row.id as string));
  if (excluded.size === 0) return rows;

  const {data: reversals, error: reversalError} = await supabase
    .from('financial_entries')
    .select('id')
    .eq('company_id', companyId)
    .in('reversed_entry_id', [...excluded]);
  if (reversalError) throw postgrestError(reversalError);
  for (const row of reversals ?? []) excluded.add(row.id as string);

  return rows.filter(
    (row) => row.financial_entry_id === null || !excluded.has(row.financial_entry_id),
  );
}

async function fetchLineRows(
  supabase: SupabaseClient,
  companyId: string,
  filters: CashFlowListFilters,
  search: string | undefined,
  externalSources: readonly CashFlowExternalSource[] = [],
): Promise<CashFlowLineRow[]> {
  const resolved = resolveListFilters(filters, externalSources);
  const term = sanitizeSearchTerm(search ?? '');
  const columns: string = externalSources.length ? EXTERNAL_LINE_COLUMNS : LINE_COLUMNS;

  const rows = await fetchAllPagedRows<CashFlowLineRow>(
    async (from, to) => {
      let query = supabase
        .from(CASH_FLOW_VIEW)
        .select(columns, {count: 'exact'})
        .eq('company_id', companyId)
        .is('deleted_at', null);

      if (resolved.sourceModules?.length) {
        query = query.in('source_module', resolved.sourceModules);
      } else if (resolved.sourceModule) {
        query = query.eq('source_module', resolved.sourceModule);
      }

      if (resolved.entryType) query = query.eq('entry_type', resolved.entryType);

      if (resolved.entryStatuses?.length) {
        query = query.in('line_status', resolved.entryStatuses);
      } else if (resolved.entryStatus) {
        query = query.eq('line_status', resolved.entryStatus);
      }

      if (resolved.dateFrom) query = query.gte('movement_date', resolved.dateFrom);
      if (resolved.dateTo) query = query.lte('movement_date', resolved.dateTo);

      if (term) {
        query = query.or(
          `description.ilike.%${term}%,supplier.ilike.%${term}%,client.ilike.%${term}%`,
        );
      }

      // Colunas escolhidas em tempo de execução: o parser de tipos do
      // PostgREST não infere a linha, então o formato é declarado aqui.
      return (await query
        .order('movement_date', {ascending: false})
        .order('line_id', {ascending: false})
        .range(from, to)) as unknown as PagedFetchResult<CashFlowLineRow>;
    },
    {mapError: postgrestError},
  );

  return excludeAdvanceConsumption(supabase, companyId, rows.filter(isCashMovement));
}

export async function getCashFlowSummary(
  supabase: SupabaseClient,
  companyId: string,
  options?: {dateFrom?: string; dateTo?: string} & CashFlowQueryOptions,
): Promise<CashFlowSummary> {
  const rows = await fetchLineRows(
    supabase,
    companyId,
    {dateFrom: options?.dateFrom, dateTo: options?.dateTo},
    undefined,
    options?.externalSources,
  );

  let entradasRecebidas = 0;
  let saidasPagas = 0;
  let aReceber = 0;
  let aPagar = 0;

  for (const row of rows) {
    const amount = Number(row.line_amount);
    const isReceivable =
      row.source_module === ACCOUNTS_RECEIVABLE_SOURCE_MODULE ||
      row.entry_type === 'revenue';
    const isPayable =
      row.source_module === ACCOUNTS_PAYABLE_SOURCE_MODULE ||
      row.entry_type === 'expense';

    if (row.line_status === 'paid') {
      if (isReceivable) entradasRecebidas += amount;
      if (isPayable) saidasPagas += amount;
      continue;
    }

    if (isOpenStatus(row.line_status)) {
      if (isReceivable) aReceber += amount;
      if (isPayable) aPagar += amount;
    }
  }

  const saldoAtual = entradasRecebidas - saidasPagas;
  const saldoProjetado = saldoAtual + aReceber - aPagar;

  return {
    entradasRecebidas,
    saidasPagas,
    saldoAtual,
    aReceber,
    aPagar,
    saldoProjetado,
  };
}

export async function listCashFlow(
  supabase: SupabaseClient,
  options: {
    companyId: string;
    search?: string;
    page?: number;
    filters?: CashFlowListFilters;
  } & CashFlowQueryOptions,
): Promise<PaginatedCashFlow> {
  const page = options.page ?? 1;
  const pageSize = CASH_FLOW_PAGE_SIZE;
  const from = (page - 1) * pageSize;
  const filters = options.filters ?? {};
  const externalSources = options.externalSources ?? [];
  const externalByModule = new Map(
    externalSources.map((source) => [source.sourceModule, source] as const),
  );

  const rows = await fetchLineRows(
    supabase,
    options.companyId,
    filters,
    options.search,
    externalSources,
  );
  const pageRows = rows.slice(from, from + pageSize);
  const entries = await listFinancialEntriesByIds(
    supabase,
    options.companyId,
    pageRows
      .map((row) => row.financial_entry_id)
      .filter((id): id is string => id !== null),
  );
  const entryById = new Map(entries.map((entry) => [entry.id, entry] as const));

  let runningBalance = sumSigned(rows) - sumSigned(rows.slice(0, from));

  const items: CashFlowLine[] = [];
  for (const row of pageRows) {
    const external =
      row.financial_entry_id === null && row.source_module
        ? externalByModule.get(row.source_module)
        : undefined;
    if (external) {
      const line = mapExternalCashFlowLine(
        {
          lineId: row.line_id,
          companyId: row.company_id ?? options.companyId,
          status: row.line_status,
          movementDate: row.movement_date,
          amount: Number(row.line_amount),
          description: row.description ?? null,
          supplier: row.supplier ?? null,
          client: row.client ?? null,
          dueDate: row.due_date ?? null,
        },
        external,
        runningBalance,
      );
      runningBalance -= line.signedAmount;
      items.push(line);
      continue;
    }

    const entry = row.financial_entry_id ? entryById.get(row.financial_entry_id) : undefined;
    if (!entry) continue;

    const line = mapCashFlowLine(
      entry,
      {
        lineId: row.line_id,
        status: row.line_status,
        movementDate: row.movement_date,
        amount: Number(row.line_amount),
      },
      runningBalance,
    );
    runningBalance -= line.signedAmount;
    items.push(line);
  }

  return {
    items,
    total: rows.length,
    page,
    pageSize,
    totalPages: Math.ceil(rows.length / pageSize),
  };
}
