import {redirect, notFound} from 'next/navigation';

import '@/features/financial/loaders/module-integration-loaders';
import '@/features/tires/loaders/vehicle-tires-loader';
import {listBranchesForSelect} from '@/features/organization/branches/queries';
import type {BranchSelectOption} from '@/features/organization/branches/types';
import {VehicleFinancingTab} from '@/features/vehicle-financing/components/vehicle-financing-tab';
import {
  getVehicleFinancingSummary,
  type VehicleFinancingSummary,
} from '@/features/vehicle-financing/queries/financing-cost-queries';
import {getFinancingReadContext} from '@/features/vehicle-financing/server/integration';
import {VehicleDetailView} from '@/features/vehicles/components';
import type {VehicleDetailExtraTab} from '@/features/vehicles/components/vehicle-detail-view';
import {todayCivilDate} from '@/lib/formatting/date';
import {getVehicleDetail} from '@/features/vehicles/queries';
import type {VehicleDetailData} from '@/features/vehicles/types';
import {
  assertCompanyPermission,
  getCurrentCompanyId,
  getServerSupabaseClient,
} from '@/lib/auth/company';
import {ROUTES} from '@/constants/routes/paths';

interface VeiculoDetailPageProps {
  params: Promise<{id: string}>;
}

export default async function VeiculoDetailPage({params}: VeiculoDetailPageProps) {
  const {id} = await params;
  const supabase = await getServerSupabaseClient();
  const companyId = await getCurrentCompanyId(supabase);

  if (!companyId) {
    redirect(ROUTES.login);
  }

  const canRead = await assertCompanyPermission(supabase, companyId, 'vehicles:read');
  if (!canRead) {
    redirect(ROUTES.dashboard);
  }

  let data: VehicleDetailData | null;
  let branches: BranchSelectOption[];

  try {
    [data, branches] = await Promise.all([
      getVehicleDetail(supabase, companyId, id),
      listBranchesForSelect(supabase, companyId),
    ]);
  } catch {
    notFound();
  }

  if (!data) {
    notFound();
  }

  // Financiamentos (etapa 6): aba só com o módulo habilitado e financiamentos:read.
  const extraTabs: VehicleDetailExtraTab[] = [];
  const financing = await getFinancingReadContext(supabase, companyId);
  if (financing.canRead) {
    let summary: VehicleFinancingSummary | null = null;
    let financingError: string | null = null;
    try {
      summary = await getVehicleFinancingSummary(supabase, companyId, data.vehicle.id, todayCivilDate());
    } catch {
      financingError = 'Não foi possível carregar os financiamentos do veículo.';
    }
    extraTabs.push({
      id: 'financiamento',
      label: 'Financiamento',
      content: <VehicleFinancingTab vehicleId={data.vehicle.id} summary={summary} error={financingError} />,
    });
  }

  return (
    <VehicleDetailView
      companyId={companyId}
      data={data}
      branches={branches}
      extraTabs={extraTabs}
    />
  );
}
