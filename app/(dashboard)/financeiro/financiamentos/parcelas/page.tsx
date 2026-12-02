import {INSTALLMENT_TABS, INSTALLMENTS_PAGE_SIZE, type InstallmentTab} from '@/features/vehicle-financing/constants';
import {FinancingModuleUnavailable} from '@/features/vehicle-financing/components/financing-module-unavailable';
import {InstallmentsList} from '@/features/vehicle-financing/components/installments-list';
import type {PaginatedInstallments} from '@/features/vehicle-financing/model/view-types';
import {listInstallments} from '@/features/vehicle-financing/queries/financing-queries';
import {requireFinancingPage} from '@/features/vehicle-financing/server/page-guard';
import {todayCivilDate} from '@/lib/formatting/date';

interface PageProps {
  searchParams: Promise<{aba?: string; page?: string}>;
}

export default async function FinanciamentosParcelasPage({searchParams}: PageProps) {
  const page = await requireFinancingPage();
  if (page.kind === 'unavailable') return <FinancingModuleUnavailable />;
  const {supabase, companyId, can} = page.access;

  const params = await searchParams;
  const tab: InstallmentTab = INSTALLMENT_TABS.includes(params.aba as InstallmentTab) ? (params.aba as InstallmentTab) : 'pendentes';
  const pageNumber = Number(params.page ?? '1');

  let data: PaginatedInstallments = {items: [], total: 0, page: 1, pageSize: INSTALLMENTS_PAGE_SIZE, totalPages: 1};
  let error: string | null = null;
  try {
    data = await listInstallments(supabase, companyId, {tab, page: pageNumber}, todayCivilDate());
  } catch (err) {
    error = err instanceof Error ? err.message : 'Erro ao carregar as parcelas.';
  }

  return <InstallmentsList data={data} tab={tab} canPay={can.create} companyId={companyId} error={error} />;
}
