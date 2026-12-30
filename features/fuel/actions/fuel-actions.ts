'use server';

import {revalidatePath} from 'next/cache';

import {ROUTES} from '@/constants/routes/paths';
import {
  FINANCIAL_SYNC_WARNING,
  getFinancialIntegrationClient,
} from '@/features/financial/services/integration-client';
import type {ActionResult} from '@/features/organization/shared/action-result';
import {
  assertCompanyPermission,
  COMPANY_ACCESS_DENIED,
  getCurrentCompanyId,
  getServerSupabaseClient,
  getUserCompanyMembership,
} from '@/lib/auth/company';
import {isCompanyStoragePath, STORAGE_PATH_OUTSIDE_COMPANY} from '@/lib/storage/private-files';
import {zodFieldErrors} from '@/lib/validators/zod-field-errors';

import {
  createFuelDocument,
  createFuelRecord,
  getFuelRecordById,
  getVehicleLastFuelOdometer,
  softDeleteFuelDocument,
  softDeleteFuelRecord,
  updateFuelRecord,
} from '../queries';
import type {FuelDocument, FuelRecord} from '../types';
import {
  createFuelRecordSchema,
  updateFuelRecordSchema,
  uploadFuelFileSchema,
} from '../validation';

type FuelPermission = 'fuel:read' | 'fuel:create' | 'fuel:update' | 'fuel:delete';

function mapFuelMutationError(
  error: unknown,
  fallback: string,
): ActionResult<never> {
  const message = error instanceof Error ? error.message : fallback;
  if (message.startsWith('Odômetro inválido')) {
    return {
      success: false,
      error: message,
      fieldErrors: {odometerKm: 'Odômetro inválido'},
    };
  }
  return {success: false, error: message};
}

function revalidateFuelPaths(fuelRecordId?: string) {
  revalidatePath(ROUTES.abastecimentos);
  revalidatePath(ROUTES.dashboard);
  if (fuelRecordId) {
    revalidatePath(ROUTES.abastecimentoDetail(fuelRecordId));
  }
}

async function resolveFuelAccess(
  permission: FuelPermission,
): Promise<ActionResult<{companyId: string; profileId: string}>> {
  const supabase = await getServerSupabaseClient();
  const companyId = await getCurrentCompanyId(supabase);

  if (!companyId) {
    return {success: false, error: 'Empresa não encontrada.'};
  }

  const membership = await getUserCompanyMembership(supabase, companyId);
  if (!membership) {
    return {success: false, error: COMPANY_ACCESS_DENIED};
  }

  const allowed = await assertCompanyPermission(supabase, companyId, permission);
  if (!allowed) {
    return {success: false, error: COMPANY_ACCESS_DENIED};
  }

  return {success: true, data: {companyId, profileId: membership.profileId}};
}

export async function getVehicleLastFuelOdometerAction(input: {
  vehicleId: string;
  beforeFueledAt?: string | null;
  excludeId?: string | null;
}): Promise<ActionResult<number | null>> {
  const resolved = await resolveFuelAccess('fuel:read');
  if (!resolved.success) return resolved;

  if (!input.vehicleId) {
    return {success: true, data: null};
  }

  try {
    const supabase = await getServerSupabaseClient();
    const data = await getVehicleLastFuelOdometer(
      supabase,
      resolved.data.companyId,
      input.vehicleId,
      {
        beforeFueledAt: input.beforeFueledAt ?? undefined,
        excludeId: input.excludeId ?? undefined,
      },
    );
    return {success: true, data};
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Erro ao buscar odômetro.',
    };
  }
}

export async function createFuelRecordAction(
  input: unknown,
): Promise<ActionResult<FuelRecord>> {
  const resolved = await resolveFuelAccess('fuel:create');
  if (!resolved.success) return resolved;

  const parsed = createFuelRecordSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: 'Verifique os campos do formulário.',
      fieldErrors: zodFieldErrors(parsed.error.issues),
    };
  }

  try {
    const supabase = await getServerSupabaseClient();
    let warning: string | undefined;
    const data = await createFuelRecord(
      supabase,
      resolved.data.companyId,
      parsed.data,
      resolved.data.profileId,
      {
        client: getFinancialIntegrationClient(supabase),
        onFailure: () => {
          warning = FINANCIAL_SYNC_WARNING;
        },
      },
    );
    revalidateFuelPaths();
    return {success: true, data, ...(warning ? {warning} : {})};
  } catch (error) {
    return mapFuelMutationError(error, 'Erro ao registrar abastecimento.');
  }
}

export async function updateFuelRecordAction(
  fuelRecordId: string,
  input: unknown,
): Promise<ActionResult<FuelRecord>> {
  const resolved = await resolveFuelAccess('fuel:update');
  if (!resolved.success) return resolved;

  const parsed = updateFuelRecordSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: 'Verifique os campos do formulário.',
      fieldErrors: zodFieldErrors(parsed.error.issues),
    };
  }

  try {
    const supabase = await getServerSupabaseClient();
    let warning: string | undefined;
    const data = await updateFuelRecord(
      supabase,
      resolved.data.companyId,
      fuelRecordId,
      parsed.data,
      resolved.data.profileId,
      {
        client: getFinancialIntegrationClient(supabase),
        onFailure: () => {
          warning = FINANCIAL_SYNC_WARNING;
        },
      },
    );
    revalidateFuelPaths(fuelRecordId);
    return {success: true, data, ...(warning ? {warning} : {})};
  } catch (error) {
    return mapFuelMutationError(error, 'Erro ao atualizar abastecimento.');
  }
}

export async function deleteFuelRecordAction(
  fuelRecordId: string,
): Promise<ActionResult<void>> {
  const resolved = await resolveFuelAccess('fuel:delete');
  if (!resolved.success) return resolved;

  try {
    const supabase = await getServerSupabaseClient();
    await softDeleteFuelRecord(
      supabase,
      resolved.data.companyId,
      fuelRecordId,
      resolved.data.profileId,
      {client: getFinancialIntegrationClient(supabase)},
    );
    revalidateFuelPaths(fuelRecordId);
    return {success: true, data: undefined};
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Erro ao excluir abastecimento.',
    };
  }
}

export async function registerFuelFileAction(
  input: unknown,
): Promise<ActionResult<FuelDocument>> {
  const resolved = await resolveFuelAccess('fuel:update');
  if (!resolved.success) return resolved;

  const parsed = uploadFuelFileSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: 'Dados do arquivo inválidos.',
      fieldErrors: zodFieldErrors(parsed.error.issues),
    };
  }
  if (!isCompanyStoragePath(resolved.data.companyId, parsed.data.storagePath)) {
    return {success: false, error: STORAGE_PATH_OUTSIDE_COMPANY};
  }

  try {
    const supabase = await getServerSupabaseClient();
    const record = await getFuelRecordById(
      supabase,
      resolved.data.companyId,
      parsed.data.fuelRecordId,
    );

    if (!record) {
      return {success: false, error: 'Abastecimento não encontrado.'};
    }

    const data = await createFuelDocument(
      supabase,
      resolved.data.companyId,
      parsed.data.fuelRecordId,
      {
        name: parsed.data.name,
        fileUrl: parsed.data.storagePath,
        storagePath: parsed.data.storagePath,
        documentType: parsed.data.documentType,
        mimeType: parsed.data.mimeType,
        fileSize: parsed.data.fileSize,
        branchId: record.branchId,
        vehicleId: record.vehicleId,
        driverId: record.driverId,
        tripId: record.tripId,
      },
      resolved.data.profileId,
    );

    revalidateFuelPaths(parsed.data.fuelRecordId);
    return {success: true, data};
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Erro ao registrar documento.',
    };
  }
}

export async function deleteFuelDocumentAction(
  documentId: string,
  fuelRecordId: string,
): Promise<ActionResult<void>> {
  const resolved = await resolveFuelAccess('fuel:delete');
  if (!resolved.success) return resolved;

  try {
    const supabase = await getServerSupabaseClient();
    await softDeleteFuelDocument(supabase, resolved.data.companyId, documentId);
    revalidateFuelPaths(fuelRecordId);
    return {success: true, data: undefined};
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Erro ao excluir documento.',
    };
  }
}
