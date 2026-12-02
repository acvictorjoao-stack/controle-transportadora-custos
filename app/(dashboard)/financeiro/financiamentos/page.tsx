import {FinancingModuleUnavailable} from '@/features/vehicle-financing/components/financing-module-unavailable';
import {FinancingOverview} from '@/features/vehicle-financing/components/financing-overview';
import type {FinancingOverview as Overview} from '@/features/vehicle-financing/model/view-types';
import {getFinancingOverview} from '@/features/vehicle-financing/queries/financing-queries';
import {requireFinancingPage} from '@/features/vehicle-financing/server/page-guard';
import {todayCivilDate} from '@/lib/formatting/date';

interface PageProps {
  searchParams: Promise<{ano?: string}>;
}

export default async function FinanciamentosPage({searchParams}: PageProps) {
  const page = await requireFinancingPage();
  if (page.kind === 'unavailable') return <FinancingModuleUnavailable />;
  const {supabase, companyId} = page.access;

  const today = todayCivilDate();
  const currentYear = Number(today.slice(0, 4));
  const requested = Number((await searchParams).ano);
  const year = Number.isInteger(requested) && requested >= 2000 && requested <= 2100 ? requested : currentYear;
  const years = Array.from({length: 11}, (_, k) => currentYear - 5 + k);
  if (!years.includes(year)) years.push(year);
  years.sort((a, b) => a - b);

  let overview: Overview | null = null;
  let error: string | null = null;
  try {
    overview = await getFinancingOverview(supabase, companyId, year, today);
  } catch (err) {
    error = err instanceof Error ? err.message : 'Erro ao carregar os financiamentos.';
  }

  return <FinancingOverview overview={overview} years={years} error={error} />;
}
