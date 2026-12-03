/**
 * Leituras do módulo. Todas filtram pela empresa atual e passam pela RLS
 * (vehicle_financing_allowed: empresa habilitada + financiamentos:read).
 * Saldos, atrasos e números mensais saem do motor da etapa 3, a partir das
 * parcelas e pagamentos gravados — a mesma regra das views da migration 115.
 */

import type {SupabaseClient} from '@supabase/supabase-js';

import {INSTALLMENTS_PAGE_SIZE, type InstallmentTab} from '../constants';
import {
  type FinancingRow,
  type HistoryRow,
  type InstallmentRow,
  type LinkRow,
  mapFinancingRow,
  mapHistoryRow,
  mapInstallmentRow,
  mapLinkRow,
  mapPaymentRow,
  type PaymentRow,
  reversedPaymentIds,
} from '../model/mappers';
import {sumMonthTotals, totalsByMonthOfYear} from '../model/monthly-totals';
import type {
  FinancingContract,
  FinancingDetail,
  FinancingInstallmentView,
  FinancingListItem,
  FinancingOverview,
  FinancingPaymentView,
  InstallmentListItem,
  PaginatedInstallments,
} from '../model/view-types';
import {computeContractBalance} from '../services/balance';
import {computeMonthlyFigures, splitFiguresByVehicle} from '../services/monthly-figures';
import type {FinancingStatus} from '../types';
import {failFinancingRead} from './read-failure';

const FINANCING_COLUMNS =
  'id, title, creditor_name, supplier_id, contract_number, contract_date, first_due_date, expected_end_date, financed_amount, down_payment, installment_count, installment_amount, interest_rate, rate_period, amortization_system, allows_partial_payment, payment_allocation_rule, allocation_clause_text, vehicle_split_mode, status, notes, created_at';
const INSTALLMENT_COLUMNS =
  'id, financing_id, number, due_date, principal_amount, interest_amount, charges_amount, total_amount, composition_source, status, paid_total, applied_interest_total, applied_principal_total, applied_charges_total, cancelled_at, notes';
const PAYMENT_COLUMNS =
  'id, installment_id, kind, reverses_payment_id, payment_date, amount, late_charges_amount, applied_interest, applied_principal, applied_charges, unapplied_amount, allocation_source, payment_method, receipt_path, reason, notes, created_at';
const LINK_COLUMNS = 'id, financing_id, vehicle_id, share_percent, start_date, end_date, notes, vehicles(plate, model)';

const PAGE = 1000;

/** Lista de parcelas: view da 115 sem contratos removidos (deleted_at). */
export const INSTALLMENT_LIST_SOURCE = 'vehicle_financing_installment_status';

function fail(context: string, error: {message?: string | null; code?: string | null} | null): never {
  return failFinancingRead(context, error);
}

/** Lê todas as linhas em páginas de 1000 (limite padrão do PostgREST). */
async function readAll<T>(
  build: (from: number, to: number) => PromiseLike<{data: T[] | null; error: {message?: string} | null}>,
  context: string,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const {data, error} = await build(from, from + PAGE - 1);
    if (error) fail(context, error);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

type LinkRowWithFinancing = LinkRow & {financing_id: string};

async function readContracts(supabase: SupabaseClient, companyId: string): Promise<FinancingContract[]> {
  const rows = await readAll<FinancingRow>(
    (from, to) =>
      supabase
        .from('vehicle_financings')
        .select(FINANCING_COLUMNS)
        .eq('company_id', companyId)
        .is('deleted_at', null)
        .order('created_at', {ascending: false})
        .range(from, to),
    'Erro ao carregar contratos',
  );
  return rows.map(mapFinancingRow);
}

async function readCompanyInstallments(supabase: SupabaseClient, companyId: string): Promise<InstallmentRow[]> {
  return readAll<InstallmentRow>(
    (from, to) =>
      supabase
        .from('vehicle_financing_installments')
        .select(INSTALLMENT_COLUMNS)
        .eq('company_id', companyId)
        .order('financing_id')
        .order('number')
        .range(from, to),
    'Erro ao carregar parcelas',
  );
}

async function readCompanyPayments(supabase: SupabaseClient, companyId: string): Promise<PaymentRow[]> {
  return readAll<PaymentRow>(
    (from, to) =>
      supabase
        .from('vehicle_financing_payments')
        .select(PAYMENT_COLUMNS)
        .eq('company_id', companyId)
        .order('created_at')
        .order('id')
        .range(from, to),
    'Erro ao carregar pagamentos',
  );
}

async function readLinks(supabase: SupabaseClient, companyId: string, financingId?: string): Promise<LinkRowWithFinancing[]> {
  let query = supabase.from('vehicle_financing_vehicles').select(LINK_COLUMNS).eq('company_id', companyId);
  if (financingId) query = query.eq('financing_id', financingId);
  const {data, error} = await query.order('start_date').limit(PAGE);
  if (error) fail('Erro ao carregar veículos do contrato', error);
  return (data ?? []) as unknown as LinkRowWithFinancing[];
}

function mapPayments(rows: readonly PaymentRow[], numbers: ReadonlyMap<string, number>): FinancingPaymentView[] {
  const reversed = reversedPaymentIds(rows);
  return rows.map((row) => mapPaymentRow(row, reversed, numbers.get(row.installment_id) ?? null));
}

function currentLinks(links: readonly LinkRowWithFinancing[], financingId: string, today: string) {
  return links
    .filter((l) => l.financing_id === financingId && l.start_date <= today && (l.end_date === null || l.end_date >= today))
    .map(mapLinkRow);
}

export interface FinancingLedger {
  contracts: FinancingContract[];
  installments: FinancingInstallmentView[];
  payments: FinancingPaymentView[];
  links: {financingId: string; vehicleId: string; plate: string | null; sharePercent: number; startDate: string; endDate: string | null}[];
}

/**
 * Livro completo da empresa (contratos não excluídos, parcelas, pagamentos e
 * vínculos), para os cálculos do motor fora das telas do módulo (etapa 6).
 */
export async function loadFinancingLedger(supabase: SupabaseClient, companyId: string, today: string): Promise<FinancingLedger> {
  const [contracts, installmentRows, paymentRows, links] = await Promise.all([
    readContracts(supabase, companyId),
    readCompanyInstallments(supabase, companyId),
    readCompanyPayments(supabase, companyId),
    readLinks(supabase, companyId),
  ]);
  const contractIds = new Set(contracts.map((c) => c.id));
  const kept = installmentRows.filter((row) => contractIds.has(row.financing_id));
  const numbers = new Map(kept.map((row) => [row.id, row.number]));
  const payments = mapPayments(paymentRows.filter((p) => numbers.has(p.installment_id)), numbers);
  return {
    contracts,
    installments: kept.map((row) => mapInstallmentRow(row, today, payments)),
    payments,
    links: links
      .filter((l) => contractIds.has(l.financing_id))
      .map((l) => {
        const view = mapLinkRow(l);
        return {
          financingId: l.financing_id,
          vehicleId: view.vehicleId,
          plate: view.plate,
          sharePercent: view.sharePercent,
          startDate: view.startDate,
          endDate: view.endDate,
        };
      }),
  };
}

export interface FinancingListFilters {
  status?: FinancingStatus | 'all';
  search?: string;
}

export async function listFinancings(
  supabase: SupabaseClient,
  companyId: string,
  filters: FinancingListFilters,
  today: string,
): Promise<FinancingListItem[]> {
  const [contracts, installmentRows, links] = await Promise.all([
    readContracts(supabase, companyId),
    readCompanyInstallments(supabase, companyId),
    readLinks(supabase, companyId),
  ]);

  const byFinancing = new Map<string, FinancingInstallmentView[]>();
  for (const row of installmentRows) {
    const list = byFinancing.get(row.financing_id) ?? [];
    list.push(mapInstallmentRow(row, today));
    byFinancing.set(row.financing_id, list);
  }

  const search = filters.search?.trim().toUpperCase() ?? '';
  return contracts
    .filter((c) => !filters.status || filters.status === 'all' || c.status === filters.status)
    .map((c) => {
      const installments = byFinancing.get(c.id) ?? [];
      const vehicles = currentLinks(links, c.id, today);
      const shownVehicles = vehicles.length > 0 ? vehicles : links.filter((l) => l.financing_id === c.id).map(mapLinkRow);
      return {
        id: c.id,
        title: c.title,
        creditorName: c.creditorName,
        contractNumber: c.contractNumber,
        status: c.status,
        amortizationSystem: c.amortizationSystem,
        financedCents: c.financedCents,
        installmentCents: c.installmentCents,
        installmentCount: c.installmentCount,
        paidCount: installments.filter((i) => i.status === 'paid').length,
        firstDueDate: c.firstDueDate,
        expectedEndDate: c.expectedEndDate,
        vehicles: shownVehicles.map((v) => ({vehicleId: v.vehicleId, plate: v.plate, sharePercent: v.sharePercent})),
        balance: computeContractBalance(c.financedCents, installments, today),
      } satisfies FinancingListItem;
    })
    .filter((item) => {
      if (!search) return true;
      const haystack = [item.title, item.creditorName, item.contractNumber ?? '', ...item.vehicles.map((v) => v.plate ?? '')]
        .join(' ')
        .toUpperCase();
      return haystack.includes(search);
    });
}

export async function getFinancingDetail(
  supabase: SupabaseClient,
  companyId: string,
  financingId: string,
  today: string,
): Promise<FinancingDetail | null> {
  const {data: contractRow, error: contractError} = await supabase
    .from('vehicle_financings')
    .select(FINANCING_COLUMNS)
    .eq('company_id', companyId)
    .eq('id', financingId)
    .is('deleted_at', null)
    .maybeSingle();
  if (contractError) fail('Erro ao carregar o contrato', contractError);
  if (!contractRow) return null;
  const contract = mapFinancingRow(contractRow as FinancingRow);

  const [installmentRows, links, historyResult] = await Promise.all([
    readAll<InstallmentRow>(
      (from, to) =>
        supabase
          .from('vehicle_financing_installments')
          .select(INSTALLMENT_COLUMNS)
          .eq('company_id', companyId)
          .eq('financing_id', financingId)
          .order('number')
          .range(from, to),
      'Erro ao carregar parcelas',
    ),
    readLinks(supabase, companyId, financingId),
    supabase
      .from('vehicle_financing_history')
      .select('id, entity, entity_id, action, changes, created_at')
      .eq('company_id', companyId)
      .eq('financing_id', financingId)
      .order('created_at', {ascending: false})
      .limit(500),
  ]);
  if (historyResult.error) fail('Erro ao carregar o histórico', historyResult.error);

  // Pagamentos do contrato: o histórico já traz o financing_id de cada pagamento
  // (trigger da 115); a leitura é pelos ids das parcelas, em lotes.
  const numbers = new Map(installmentRows.map((row) => [row.id, row.number]));
  const ids = [...numbers.keys()];
  const paymentRows: PaymentRow[] = [];
  for (let k = 0; k < ids.length; k += 100) {
    const {data, error} = await supabase
      .from('vehicle_financing_payments')
      .select(PAYMENT_COLUMNS)
      .eq('company_id', companyId)
      .in('installment_id', ids.slice(k, k + 100))
      .order('created_at')
      .order('id');
    if (error) fail('Erro ao carregar pagamentos', error);
    paymentRows.push(...((data ?? []) as PaymentRow[]));
  }
  paymentRows.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));

  const payments = mapPayments(paymentRows, numbers);
  const installments = installmentRows.map((row) => mapInstallmentRow(row, today, payments));
  const linkViews = links.map(mapLinkRow);

  const monthly = computeMonthlyFigures({
    financings: [{id: contract.id, status: contract.status, deletedAt: null, financedAmountCents: contract.financedCents}],
    installments,
    payments,
  });
  const monthlyByVehicle = splitFiguresByVehicle(
    monthly,
    links.map((l) => ({
      financingId: contract.id,
      vehicleId: l.vehicle_id,
      sharePercent: Number(l.share_percent),
      startDate: l.start_date,
      endDate: l.end_date,
    })),
  );

  return {
    contract,
    links: linkViews,
    installments,
    payments: [...payments].reverse(),
    history: ((historyResult.data ?? []) as HistoryRow[]).map(mapHistoryRow),
    balance: computeContractBalance(contract.financedCents, installments, today),
    monthly,
    monthlyByVehicle,
    today,
  };
}

function platesByFinancing(links: readonly LinkRowWithFinancing[], today: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const link of links) {
    const active = link.start_date <= today && (link.end_date === null || link.end_date >= today);
    if (!active) continue;
    const plate = mapLinkRow(link).plate;
    if (!plate) continue;
    map.set(link.financing_id, [...(map.get(link.financing_id) ?? []), plate]);
  }
  return map;
}

export async function listInstallments(
  supabase: SupabaseClient,
  companyId: string,
  options: {tab: InstallmentTab; page: number; financingId?: string},
  today: string,
): Promise<PaginatedInstallments> {
  const pageSize = INSTALLMENTS_PAGE_SIZE;
  const page = Math.max(1, Math.floor(options.page) || 1);
  const from = (page - 1) * pageSize;

  // A view da migration 115 já exclui parcelas de contratos removidos
  // (deleted_at) e é security_invoker (vale a RLS de quem consulta). Linhas e
  // total vêm da MESMA consulta, então a paginação conta só o que é exibido.
  let query = supabase
    .from(INSTALLMENT_LIST_SOURCE)
    .select(INSTALLMENT_COLUMNS, {count: 'exact'})
    .eq('company_id', companyId);
  if (options.financingId) query = query.eq('financing_id', options.financingId);
  // Atraso pela data de negócio (America/Sao_Paulo), como o motor — não pelo
  // current_date em UTC das views.
  switch (options.tab) {
    case 'pendentes':
      query = query.in('status', ['pending', 'partially_paid']).gte('due_date', today).order('due_date').order('number');
      break;
    case 'vencidas':
      query = query.in('status', ['pending', 'partially_paid']).lt('due_date', today).order('due_date').order('number');
      break;
    case 'pagas':
      query = query.eq('status', 'paid').order('due_date', {ascending: false}).order('number');
      break;
    default:
      query = query.order('due_date').order('number');
  }
  const {data, error, count} = await query.range(from, from + pageSize - 1);
  if (error) fail('Erro ao carregar parcelas', error);
  const rows = (data ?? []) as InstallmentRow[];

  const financingIds = [...new Set(rows.map((r) => r.financing_id))];
  const installmentIds = rows.map((r) => r.id);
  const [contractsResult, links, paymentsResult] = await Promise.all([
    financingIds.length
      ? supabase
          .from('vehicle_financings')
          .select(FINANCING_COLUMNS)
          .eq('company_id', companyId)
          .is('deleted_at', null)
          .in('id', financingIds)
      : Promise.resolve({data: [], error: null}),
    financingIds.length ? readLinks(supabase, companyId) : Promise.resolve([] as LinkRowWithFinancing[]),
    installmentIds.length
      ? supabase.from('vehicle_financing_payments').select(PAYMENT_COLUMNS).eq('company_id', companyId).in('installment_id', installmentIds)
      : Promise.resolve({data: [], error: null}),
  ]);
  if (contractsResult.error) fail('Erro ao carregar contratos', contractsResult.error);
  if (paymentsResult.error) fail('Erro ao carregar pagamentos', paymentsResult.error);

  const contracts = new Map(((contractsResult.data ?? []) as FinancingRow[]).map((row) => [row.id, mapFinancingRow(row)]));
  const plates = platesByFinancing(links, today);
  const payments = mapPayments((paymentsResult.data ?? []) as PaymentRow[], new Map(rows.map((r) => [r.id, r.number])));

  const items: InstallmentListItem[] = [];
  let vanished = 0;
  for (const row of rows) {
    const contract = contracts.get(row.financing_id);
    // A view já filtrou contratos removidos; só falta o contrato se ele for
    // removido entre as duas leituras — a linha sai e o total acompanha.
    if (!contract) {
      vanished += 1;
      continue;
    }
    items.push({
      ...mapInstallmentRow(row, today, payments),
      financingId: contract.id,
      financingTitle: contract.title,
      creditorName: contract.creditorName,
      financingStatus: contract.status,
      allowsPartialPayment: contract.allowsPartialPayment,
      paymentAllocationRule: contract.paymentAllocationRule,
      plates: plates.get(contract.id) ?? [],
    });
  }

  const total = Math.max(0, (count ?? rows.length) - vanished);
  return {items, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize))};
}

export async function getFinancingOverview(
  supabase: SupabaseClient,
  companyId: string,
  year: number,
  today: string,
): Promise<FinancingOverview> {
  const [contracts, installmentRows, paymentRows, links] = await Promise.all([
    readContracts(supabase, companyId),
    readCompanyInstallments(supabase, companyId),
    readCompanyPayments(supabase, companyId),
    readLinks(supabase, companyId),
  ]);
  const contractIds = new Set(contracts.map((c) => c.id));
  const numbers = new Map(installmentRows.map((row) => [row.id, row.number]));
  const payments = mapPayments(
    paymentRows.filter((p) => numbers.has(p.installment_id)),
    numbers,
  );
  const installments = installmentRows
    .filter((row) => contractIds.has(row.financing_id))
    .map((row) => mapInstallmentRow(row, today, payments));

  let outstanding = 0;
  let remainingUnknown = 0;
  let remaining = 0;
  let withoutComposition = 0;
  let overdueCount = 0;
  let overdueCents = 0;
  for (const contract of contracts) {
    if (contract.status === 'cancelled') continue;
    const balance = computeContractBalance(
      contract.financedCents,
      installments.filter((i) => i.financingId === contract.id),
      today,
    );
    remaining += balance.remainingNominalCents;
    overdueCount += balance.overdueCount;
    overdueCents += balance.overdueCents;
    if (balance.outstandingPrincipalCents === null) {
      withoutComposition += 1;
      remainingUnknown += balance.remainingNominalCents;
    } else {
      outstanding += balance.outstandingPrincipalCents;
    }
  }

  const figures = computeMonthlyFigures({
    financings: contracts.map((c) => ({id: c.id, status: c.status, deletedAt: null, financedAmountCents: c.financedCents})),
    installments,
    payments,
  });
  const months = totalsByMonthOfYear(figures, year);

  const contractById = new Map(contracts.map((c) => [c.id, c]));
  const plates = platesByFinancing(links, today);
  const upcoming: InstallmentListItem[] = installments
    .filter((i) => (i.status === 'pending' || i.status === 'partially_paid') && contractById.get(i.financingId)?.status !== 'cancelled')
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.number - b.number)
    .slice(0, 8)
    .map((i) => {
      const contract = contractById.get(i.financingId)!;
      return {
        ...i,
        financingTitle: contract.title,
        creditorName: contract.creditorName,
        financingStatus: contract.status,
        allowsPartialPayment: contract.allowsPartialPayment,
        paymentAllocationRule: contract.paymentAllocationRule,
        plates: plates.get(contract.id) ?? [],
      };
    });

  return {
    today,
    year,
    activeCount: contracts.filter((c) => c.status === 'active').length,
    contractCount: contracts.length,
    outstandingPrincipalCents: outstanding,
    remainingNominalUnknownCents: remainingUnknown,
    remainingNominalCents: remaining,
    contractsWithoutComposition: withoutComposition,
    overdueCount,
    overdueCents,
    months,
    yearTotals: sumMonthTotals(months, String(year)),
    upcoming,
  };
}
