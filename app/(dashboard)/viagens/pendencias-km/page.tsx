import {redirect} from 'next/navigation';

import {ROUTES} from '@/constants/routes/paths';
import {TripOdometerPendenciesView} from '@/features/trips/components/trip-odometer-pendencies-view';
import {listTripOdometerPendencies} from '@/features/trips/queries';
import type {TripOdometerPendencyRow} from '@/features/trips/utils/trip-odometer-pendency';
import {
  assertCompanyPermission,
  getCurrentCompanyId,
  getServerSupabaseClient,
} from '@/lib/auth/company';

/** Levantamento (somente leitura) das viagens concluídas sem KM real válido. */
export default async function TripOdometerPendenciesPage() {
  const supabase = await getServerSupabaseClient();
  const companyId = await getCurrentCompanyId(supabase);

  if (!companyId) {
    redirect(ROUTES.login);
  }

  const canRead = await assertCompanyPermission(supabase, companyId, 'trips:read');
  if (!canRead) {
    redirect(ROUTES.dashboard);
  }

  const [canCorrect, loaded] = await Promise.all([
    assertCompanyPermission(supabase, companyId, 'trips:odometer_correct'),
    listTripOdometerPendencies(supabase, companyId).then(
      (rows): {rows: TripOdometerPendencyRow[]; error: string | null} => ({rows, error: null}),
      (err: unknown) => ({
        rows: [] as TripOdometerPendencyRow[],
        error: err instanceof Error ? err.message : 'Não foi possível carregar as pendências de KM.',
      }),
    ),
  ]);

  return <TripOdometerPendenciesView rows={loaded.rows} canCorrect={canCorrect} error={loaded.error} />;
}
