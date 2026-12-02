import {notFound} from 'next/navigation';

import {getSuppliersForSelect} from '@/features/suppliers/loaders';
import {FinancingDetailView} from '@/features/vehicle-financing/components/financing-detail-view';
import {FinancingModuleUnavailable} from '@/features/vehicle-financing/components/financing-module-unavailable';
import {getFinancingDetail} from '@/features/vehicle-financing/queries/financing-queries';
import {requireFinancingPage} from '@/features/vehicle-financing/server/page-guard';
import {listVehiclesForSelect} from '@/features/vehicles/queries/vehicles';
import {todayCivilDate} from '@/lib/formatting/date';

interface PageProps {
  params: Promise<{id: string}>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function FinanciamentoContratoPage({params}: PageProps) {
  const page = await requireFinancingPage();
  if (page.kind === 'unavailable') return <FinancingModuleUnavailable />;
  const {supabase, companyId, can, canReadReceipts} = page.access;

  const {id} = await params;
  if (!UUID.test(id)) notFound();

  const [detail, vehicles, suppliers] = await Promise.all([
    getFinancingDetail(supabase, companyId, id, todayCivilDate()),
    can.update ? listVehiclesForSelect(supabase, companyId, 500) : Promise.resolve([]),
    can.update ? getSuppliersForSelect(supabase, companyId) : Promise.resolve([]),
  ]);
  if (!detail) notFound();

  return (
    <FinancingDetailView
      detail={detail}
      can={can}
      companyId={companyId}
      canReadReceipts={canReadReceipts}
      vehicles={vehicles}
      suppliers={suppliers}
    />
  );
}
