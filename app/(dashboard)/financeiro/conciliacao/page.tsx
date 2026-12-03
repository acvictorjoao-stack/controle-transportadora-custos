import {redirect} from 'next/navigation';
import type {SupabaseClient} from '@supabase/supabase-js';

import {ROUTES} from '@/constants/routes/paths';
import {summarizeReconciliationFindings} from '@/features/financial/consistency/reconciliation';
import {ReconciliationPage} from '@/features/financial-reconciliation/components';
import {getFinancialReconciliationData} from '@/features/financial-reconciliation/loaders';
import type {FinancialReconciliationData, ReconciliationPeriod} from '@/features/financial-reconciliation/types';
import {parseReconciliationPeriod} from '@/features/financial-reconciliation/utils/format';
import {
  ReconciliationFinancingDuplicates,
  type FinancingDuplicatesState,
} from '@/features/vehicle-financing/components/reconciliation-financing-duplicates';
import {getFinancingDuplicateCandidates} from '@/features/vehicle-financing/queries/financing-duplicate-queries';
import {getFinancingReadContext} from '@/features/vehicle-financing/server/integration';
import {
  assertCompanyPermission,
  getCurrentCompanyId,
  getServerSupabaseClient,
} from '@/lib/auth/company';

interface ConciliacaoPageProps {
  searchParams: Promise<{dateFrom?: string; dateTo?: string}>;
}

/**
 * Financiamentos (etapa 5): aviso de possível parcela lançada à mão em Contas a
 * Pagar, só com o módulo habilitado e financiamentos:read. Sem isso, nada
 * do módulo é consultado e a tela é a de sempre.
 */
async function loadFinancingDuplicates(
  supabase: SupabaseClient,
  companyId: string,
  period: ReconciliationPeriod,
): Promise<FinancingDuplicatesState | null> {
  const context = await getFinancingReadContext(supabase, companyId);
  if (!context.canRead) return null;
  try {
    return await getFinancingDuplicateCandidates(supabase, companyId, period);
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'Não foi possível conferir as possíveis duplicidades de financiamento.',
    };
  }
}

export default async function ConciliacaoFinanceiraPage({searchParams}: ConciliacaoPageProps) {
  const supabase = await getServerSupabaseClient();
  const companyId = await getCurrentCompanyId(supabase);

  if (!companyId) {
    redirect(ROUTES.login);
  }

  // As funções da migration 113 exigem financeiro:read; a tela segue a mesma regra.
  const canRead = await assertCompanyPermission(supabase, companyId, 'financeiro:read');
  if (!canRead) {
    redirect(ROUTES.dashboard);
  }

  const {period, error: periodError} = parseReconciliationPeriod(await searchParams);

  let data: FinancialReconciliationData;
  let error: string | null = periodError;

  const [reconciliation, financingDuplicates] = await Promise.all([
    getFinancialReconciliationData(supabase, companyId, period).then(
      (value) => ({ok: true as const, value}),
      (reason: unknown) => ({ok: false as const, reason}),
    ),
    loadFinancingDuplicates(supabase, companyId, period),
  ]);

  if (reconciliation.ok) {
    data = reconciliation.value;
  } else {
    const err = reconciliation.reason;
    error = err instanceof Error ? err.message : 'Erro ao carregar a conciliação financeira.';
    data = {
      findings: [],
      summary: summarizeReconciliationFindings([]),
      period,
      coverage: null,
      truncatedChecks: [],
      errors: [],
    };
  }

  return (
    <ReconciliationPage
      data={data}
      error={error}
      supplement={
        financingDuplicates ? (
          <ReconciliationFinancingDuplicates state={financingDuplicates} period={period} />
        ) : null
      }
    />
  );
}
