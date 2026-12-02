import {FinancingModuleUnavailable} from '@/features/vehicle-financing/components/financing-module-unavailable';
import {VehicleCostView} from '@/features/vehicle-financing/components/vehicle-cost-view';
import {getVehicleCostReport, type VehicleCostReport} from '@/features/vehicle-financing/queries/financing-cost-queries';
import {requireFinancingPage} from '@/features/vehicle-financing/server/page-guard';
import {todayCivilDate} from '@/lib/formatting/date';

interface PageProps {
  searchParams: Promise<{ano?: string; veiculo?: string}>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function FinanciamentosCustoPorVeiculoPage({searchParams}: PageProps) {
  const page = await requireFinancingPage();
  if (page.kind === 'unavailable') return <FinancingModuleUnavailable />;
  const {supabase, companyId} = page.access;

  const params = await searchParams;
  const today = todayCivilDate();
  const currentYear = Number(today.slice(0, 4));
  const requested = Number(params.ano);
  const year = Number.isInteger(requested) && requested >= 2000 && requested <= 2100 ? requested : currentYear;
  const years = Array.from({length: 11}, (_, k) => currentYear - 5 + k);
  if (!years.includes(year)) years.push(year);
  years.sort((a, b) => a - b);
  const vehicleId = params.veiculo && UUID.test(params.veiculo) ? params.veiculo : null;

  let report: VehicleCostReport | null = null;
  let error: string | null = null;
  try {
    report = await getVehicleCostReport(supabase, companyId, {year, vehicleId}, today);
  } catch {
    error = 'Não foi possível carregar o custo por veículo. Tente novamente.';
  }

  return <VehicleCostView report={report} years={years} error={error} />;
}
