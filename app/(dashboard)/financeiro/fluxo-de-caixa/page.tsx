import {redirect} from 'next/navigation';

import {CashFlowList} from '@/features/cash-flow/components';
import {getCashFlowSummary, listCashFlow} from '@/features/cash-flow/queries';
import type {
  CashFlowExternalSource,
  CashFlowListFilters,
  CashFlowStatus,
  CashFlowSummary,
  CashFlowType,
  PaginatedCashFlow,
} from '@/features/cash-flow/types';
import {CashFlowFinancingDuplicatesNotice} from '@/features/vehicle-financing/components/cash-flow-duplicates-notice';
import {financingCashFlowSource} from '@/features/vehicle-financing/model/cash-flow-source';
import {
  getFinancingDuplicateCandidates,
  type FinancingDuplicatesResult,
} from '@/features/vehicle-financing/queries/financing-duplicate-queries';
import {getFinancingReadContext} from '@/features/vehicle-financing/server/integration';
import {
  assertCompanyPermission,
  getCurrentCompanyId,
  getServerSupabaseClient,
} from '@/lib/auth/company';
import {ROUTES} from '@/constants/routes/paths';

interface FluxoDeCaixaPageProps {
  searchParams: Promise<{
    q?: string;
    page?: string;
    type?: string;
    status?: string;
    dateFrom?: string;
    dateTo?: string;
  }>;
}

export default async function FluxoDeCaixaPage({searchParams}: FluxoDeCaixaPageProps) {
  const supabase = await getServerSupabaseClient();
  const companyId = await getCurrentCompanyId(supabase);

  if (!companyId) {
    redirect(ROUTES.login);
  }

  const canRead =
    (await assertCompanyPermission(supabase, companyId, 'financeiro_fluxo:read')) ||
    (await assertCompanyPermission(supabase, companyId, 'financeiro:read'));

  if (!canRead) {
    redirect(ROUTES.dashboard);
  }

  const params = await searchParams;
  const search = params.q ?? '';
  const page = Number(params.page ?? '1');

  const filters: CashFlowListFilters = {
    cashFlowType: params.type as CashFlowType | undefined,
    entryStatus: params.status as CashFlowStatus | undefined,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
  };

  // Financiamentos (etapa 5): parcelas e pagamentos entram só com o módulo
  // habilitado e financiamentos:read. Sem isso, a tela é exatamente a atual.
  const financing = await getFinancingReadContext(supabase, companyId);
  const externalSources: CashFlowExternalSource[] = financing.canRead
    ? [financingCashFlowSource]
    : [];

  // Etapa 8 (M2): conta a pagar manual que parece parcela de financiamento
  // soma a mesma saída duas vezes. Só com o financiamento no caixa; falha ou
  // falta de financeiro:read = sem aviso (a Conciliação mostra o detalhe).
  const duplicatesPromise: Promise<FinancingDuplicatesResult | null> = financing.canRead
    ? getFinancingDuplicateCandidates(supabase, companyId, {
        dateFrom: filters.dateFrom,
        dateTo: filters.dateTo,
      }).catch(() => null)
    : Promise.resolve(null);

  let data: PaginatedCashFlow;
  let summary: CashFlowSummary;
  let error: string | null = null;

  try {
    const [entries, summaryData] = await Promise.all([
      listCashFlow(supabase, {companyId, search, page, filters, externalSources}),
      getCashFlowSummary(supabase, companyId, {
        dateFrom: filters.dateFrom,
        dateTo: filters.dateTo,
        externalSources,
      }),
    ]);

    data = entries;
    summary = summaryData;
  } catch (err) {
    error = err instanceof Error ? err.message : 'Erro ao carregar fluxo de caixa.';
    data = {items: [], total: 0, page: 1, pageSize: 10, totalPages: 1};
    summary = {
      entradasRecebidas: 0,
      saidasPagas: 0,
      saldoAtual: 0,
      aReceber: 0,
      aPagar: 0,
      saldoProjetado: 0,
    };
  }

  const duplicates = await duplicatesPromise;
  const reconciliationHref = `${ROUTES.conciliacaoFinanceira}${
    filters.dateFrom || filters.dateTo
      ? `?${new URLSearchParams({
          ...(filters.dateFrom ? {dateFrom: filters.dateFrom} : {}),
          ...(filters.dateTo ? {dateTo: filters.dateTo} : {}),
        }).toString()}`
      : ''
  }`;

  return (
    <CashFlowList
      initialData={data}
      summary={summary}
      initialSearch={search}
      initialFilters={filters}
      error={error}
      notice={
        duplicates && duplicates.candidates.length > 0 ? (
          <CashFlowFinancingDuplicatesNotice
            count={duplicates.candidates.length}
            truncated={duplicates.truncated}
            href={reconciliationHref}
          />
        ) : null
      }
    />
  );
}
