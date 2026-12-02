import {getSuppliersForSelect} from '@/features/suppliers/loaders';
import type {SupplierSelectOption} from '@/features/suppliers/types';
import {FinancingList} from '@/features/vehicle-financing/components/financing-list';
import {FinancingModuleUnavailable} from '@/features/vehicle-financing/components/financing-module-unavailable';
import type {FinancingListItem} from '@/features/vehicle-financing/model/view-types';
import {listFinancings} from '@/features/vehicle-financing/queries/financing-queries';
import {requireFinancingPage} from '@/features/vehicle-financing/server/page-guard';
import type {FinancingStatus} from '@/features/vehicle-financing/types';
import {listVehiclesForSelect} from '@/features/vehicles/queries/vehicles';
import type {VehicleSelectOption} from '@/features/vehicles/types';
import {todayCivilDate} from '@/lib/formatting/date';

interface PageProps {
  searchParams: Promise<{q?: string; status?: string}>;
}

const STATUSES: FinancingStatus[] = ['active', 'settled', 'renegotiated', 'cancelled'];

export default async function FinanciamentosContratosPage({searchParams}: PageProps) {
  const page = await requireFinancingPage();
  if (page.kind === 'unavailable') return <FinancingModuleUnavailable />;
  const {supabase, companyId, can} = page.access;

  const params = await searchParams;
  const search = params.q ?? '';
  const status = STATUSES.includes(params.status as FinancingStatus) ? (params.status as FinancingStatus) : 'all';

  let items: FinancingListItem[] = [];
  let vehicles: VehicleSelectOption[] = [];
  let suppliers: SupplierSelectOption[] = [];
  let error: string | null = null;
  try {
    [items, vehicles, suppliers] = await Promise.all([
      listFinancings(supabase, companyId, {status, search}, todayCivilDate()),
      can.create ? listVehiclesForSelect(supabase, companyId, 500) : Promise.resolve([]),
      can.create ? getSuppliersForSelect(supabase, companyId) : Promise.resolve([]),
    ]);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Erro ao carregar os contratos.';
  }

  return (
    <FinancingList
      items={items}
      initialSearch={search}
      status={status}
      canCreate={can.create}
      vehicles={vehicles}
      suppliers={suppliers}
      error={error}
    />
  );
}
