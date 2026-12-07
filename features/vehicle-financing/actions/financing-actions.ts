'use server';

/**
 * Gravações do módulo: SOMENTE pelas RPCs da migration 115 (não há policy de
 * escrita nas tabelas). Cada ação confere de novo, no servidor, a empresa, a
 * habilitação do módulo e a permissão; o contrato novo é recalculado aqui pelo
 * motor da etapa 3 (o cronograma do navegador é só prévia).
 */

import {revalidatePath} from 'next/cache';

import {ROUTES} from '@/constants/routes/paths';
import type {ActionResult} from '@/features/organization/shared/action-result';
import {todayCivilDate} from '@/lib/formatting/date';
import {zodFieldErrors} from '@/lib/validators/zod-field-errors';

import type {FinancingAction} from '../constants';
import {buildContractDraft, sumSharePercent, toCreatePayload} from '../model/contract-draft';
import {paymentDateError, reversalDateError} from '../model/movement-dates';
import {validateCreditorAllocation} from '../model/payment-preview';
import {isReceiptPathFor} from '../model/receipt-path';
import {mapFinancingRpcError} from '../model/rpc-errors';
import {getFinancingAccess} from '../server/access';
import {fromCents} from '../utils/cents';
import {
  compositionSchema,
  createFinancingSchema,
  reasonSchema,
  registerPaymentSchema,
  replaceVehiclesSchema,
  reversePaymentSchema,
  updateFinancingDetailsSchema,
} from '../validation/schemas';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_AVAILABLE = 'O módulo de financiamentos não está habilitado para esta empresa.';
const DENIED = 'Você não tem permissão para esta operação.';

async function resolve(action: FinancingAction) {
  const access = await getFinancingAccess();
  if (!access) return {ok: false as const, error: 'Empresa não encontrada ou sessão expirada.'};
  if (!access.moduleEnabled) return {ok: false as const, error: NOT_AVAILABLE};
  if (!access.can[action]) return {ok: false as const, error: DENIED};
  return {ok: true as const, access};
}

function revalidateFinancing(financingId?: string) {
  revalidatePath(ROUTES.financiamentos);
  revalidatePath(ROUTES.financiamentosContratos);
  revalidatePath(ROUTES.financiamentosParcelas);
  if (financingId) revalidatePath(ROUTES.financiamentosContratoDetail(financingId));
}

function invalidId(id: string): boolean {
  return !UUID.test(id);
}

export async function createFinancingAction(input: unknown): Promise<ActionResult<{id: string}>> {
  const resolved = await resolve('create');
  if (!resolved.ok) return {success: false, error: resolved.error};

  const parsed = createFinancingSchema.safeParse(input);
  if (!parsed.success) {
    return {success: false, error: 'Verifique os campos do contrato.', fieldErrors: zodFieldErrors(parsed.error.issues)};
  }
  const data = parsed.data;
  if (sumSharePercent(data.vehicles) !== 100) {
    return {success: false, error: 'Os percentuais dos veículos precisam somar 100%.'};
  }

  // Recalcula no servidor com o motor: nunca grava cronograma vindo do cliente.
  const draftInput = {
    title: data.title,
    creditorName: data.creditorName,
    supplierId: data.supplierId,
    contractNumber: data.contractNumber,
    contractDate: data.contractDate,
    firstDueDate: data.firstDueDate,
    financedCents: data.financedCents,
    downPaymentCents: data.downPaymentCents,
    installmentCount: data.installmentCount,
    installmentCents: data.installmentCents,
    amortizationSystem: data.amortizationSystem,
    monthlyRatePercent: data.monthlyRatePercent,
    chargesPerInstallmentCents: data.chargesPerInstallmentCents,
    allowsPartialPayment: data.allowsPartialPayment,
    paymentAllocationRule: data.paymentAllocationRule,
    allocationClauseText: data.allocationClauseText,
    notes: data.notes,
    vehicles: data.vehicles,
  };
  const draft = buildContractDraft(draftInput);
  if (!draft.ok) return {success: false, error: draft.error};

  const {supabase, companyId} = resolved.access;
  const payload = toCreatePayload(draftInput, draft, {companyId, creationRequestId: data.creationRequestId});
  const {data: id, error} = await supabase.rpc('create_vehicle_financing', {
    p_financing: payload.financing,
    p_vehicles: payload.vehicles,
    p_installments: payload.installments,
  });
  if (error || typeof id !== 'string') {
    return {success: false, error: mapFinancingRpcError(error, 'Não foi possível cadastrar o contrato.')};
  }
  revalidateFinancing(id);
  return {success: true, data: {id}};
}

export async function updateFinancingDetailsAction(financingId: string, input: unknown): Promise<ActionResult<{id: string}>> {
  if (invalidId(financingId)) return {success: false, error: 'Contrato inválido.'};
  const resolved = await resolve('update');
  if (!resolved.ok) return {success: false, error: resolved.error};

  const parsed = updateFinancingDetailsSchema.safeParse(input);
  if (!parsed.success) {
    return {success: false, error: 'Verifique os campos.', fieldErrors: zodFieldErrors(parsed.error.issues)};
  }
  const {data: id, error} = await resolved.access.supabase.rpc('update_vehicle_financing_details', {
    p_financing_id: financingId,
    p_changes: {
      title: parsed.data.title,
      creditor_name: parsed.data.creditorName,
      supplier_id: parsed.data.supplierId ?? '',
      contract_number: parsed.data.contractNumber,
      notes: parsed.data.notes,
      allocation_clause_text: parsed.data.allocationClauseText,
    },
  });
  if (error || typeof id !== 'string') {
    return {success: false, error: mapFinancingRpcError(error, 'Não foi possível salvar o contrato.')};
  }
  revalidateFinancing(financingId);
  return {success: true, data: {id}};
}

export async function cancelFinancingAction(financingId: string, input: unknown): Promise<ActionResult<{id: string}>> {
  if (invalidId(financingId)) return {success: false, error: 'Contrato inválido.'};
  const resolved = await resolve('delete');
  if (!resolved.ok) return {success: false, error: resolved.error};
  const parsed = reasonSchema.safeParse(input);
  if (!parsed.success) return {success: false, error: 'Informe o motivo do cancelamento.'};

  const {data: id, error} = await resolved.access.supabase.rpc('cancel_vehicle_financing', {
    p_financing_id: financingId,
    p_reason: parsed.data.reason,
  });
  if (error || typeof id !== 'string') {
    return {success: false, error: mapFinancingRpcError(error, 'Não foi possível cancelar o contrato.')};
  }
  revalidateFinancing(financingId);
  return {success: true, data: {id}};
}

export async function replaceFinancingVehiclesAction(financingId: string, input: unknown): Promise<ActionResult<{id: string}>> {
  if (invalidId(financingId)) return {success: false, error: 'Contrato inválido.'};
  const resolved = await resolve('update');
  if (!resolved.ok) return {success: false, error: resolved.error};
  const parsed = replaceVehiclesSchema.safeParse(input);
  if (!parsed.success) {
    return {success: false, error: 'Verifique os veículos.', fieldErrors: zodFieldErrors(parsed.error.issues)};
  }
  if (sumSharePercent(parsed.data.vehicles) !== 100) {
    return {success: false, error: 'Os percentuais dos veículos precisam somar 100%.'};
  }
  const {data: id, error} = await resolved.access.supabase.rpc('replace_vehicle_financing_links', {
    p_financing_id: financingId,
    p_effective_date: parsed.data.effectiveDate,
    p_vehicles: parsed.data.vehicles.map((v) => ({vehicle_id: v.vehicleId, share_percent: v.sharePercent})),
  });
  if (error || typeof id !== 'string') {
    return {success: false, error: mapFinancingRpcError(error, 'Não foi possível trocar os veículos.')};
  }
  revalidateFinancing(financingId);
  return {success: true, data: {id}};
}

export async function setInstallmentCompositionAction(
  installmentId: string,
  financingId: string,
  totalCents: number,
  input: unknown,
): Promise<ActionResult<{id: string}>> {
  if (invalidId(installmentId)) return {success: false, error: 'Parcela inválida.'};
  const resolved = await resolve('update');
  if (!resolved.ok) return {success: false, error: resolved.error};
  const parsed = compositionSchema.safeParse(input);
  if (!parsed.success) {
    return {success: false, error: 'Verifique os valores.', fieldErrors: zodFieldErrors(parsed.error.issues)};
  }
  const {principalCents, interestCents, chargesCents} = parsed.data;
  if (principalCents + interestCents + chargesCents !== totalCents) {
    return {success: false, error: 'Principal + juros + encargos precisa ser igual ao total da parcela.'};
  }
  const {data: id, error} = await resolved.access.supabase.rpc('set_vehicle_financing_installment_composition', {
    p_installment_id: installmentId,
    p_principal_amount: fromCents(principalCents),
    p_interest_amount: fromCents(interestCents),
    p_charges_amount: fromCents(chargesCents),
  });
  if (error || typeof id !== 'string') {
    return {success: false, error: mapFinancingRpcError(error, 'Não foi possível informar a composição.')};
  }
  revalidateFinancing(invalidId(financingId) ? undefined : financingId);
  return {success: true, data: {id}};
}

export async function cancelInstallmentAction(
  installmentId: string,
  financingId: string,
  input: unknown,
): Promise<ActionResult<{id: string}>> {
  if (invalidId(installmentId)) return {success: false, error: 'Parcela inválida.'};
  const resolved = await resolve('update');
  if (!resolved.ok) return {success: false, error: resolved.error};
  const parsed = reasonSchema.safeParse(input);
  if (!parsed.success) return {success: false, error: 'Informe o motivo do cancelamento.'};
  const {data: id, error} = await resolved.access.supabase.rpc('cancel_vehicle_financing_installment', {
    p_installment_id: installmentId,
    p_reason: parsed.data.reason,
  });
  if (error || typeof id !== 'string') {
    return {success: false, error: mapFinancingRpcError(error, 'Não foi possível cancelar a parcela.')};
  }
  revalidateFinancing(invalidId(financingId) ? undefined : financingId);
  return {success: true, data: {id}};
}

export async function registerPaymentAction(
  installmentId: string,
  financingId: string,
  input: unknown,
): Promise<ActionResult<{id: string}>> {
  if (invalidId(installmentId)) return {success: false, error: 'Parcela inválida.'};
  const resolved = await resolve('create');
  if (!resolved.ok) return {success: false, error: resolved.error};
  const parsed = registerPaymentSchema.safeParse(input);
  if (!parsed.success) {
    return {success: false, error: 'Verifique os campos do pagamento.', fieldErrors: zodFieldErrors(parsed.error.issues)};
  }
  const data = parsed.data;
  const dateError = paymentDateError(data.paymentDate, todayCivilDate());
  if (dateError) return {success: false, error: dateError, fieldErrors: {paymentDate: dateError}};
  if (data.lateChargesCents > data.amountCents) {
    return {success: false, error: 'Encargos de atraso não podem passar do valor pago.'};
  }
  if (data.receiptPath && !isReceiptPathFor(data.receiptPath, resolved.access.companyId, installmentId)) {
    return {success: false, error: 'Comprovante inválido para esta parcela.'};
  }
  const allocation = data.creditorAllocation;
  const allocationError = validateCreditorAllocation(allocation, data.amountCents, data.lateChargesCents);
  if (allocationError) return {success: false, error: allocationError};
  const {data: payment, error} = await resolved.access.supabase.rpc('register_vehicle_financing_payment', {
    p_installment_id: installmentId,
    p_payment_date: data.paymentDate,
    p_amount: fromCents(data.amountCents),
    p_idempotency_key: data.idempotencyKey,
    p_late_charges_amount: fromCents(data.lateChargesCents),
    p_creditor_allocation: allocation
      ? {
          interest: fromCents(allocation.interestCents),
          principal: fromCents(allocation.principalCents),
          charges: fromCents(allocation.chargesCents),
        }
      : null,
    p_payment_method: data.paymentMethod,
    p_receipt_path: data.receiptPath,
    p_notes: data.notes,
  });
  const paymentId = (payment as {id?: string} | null)?.id;
  if (error || !paymentId) {
    return {success: false, error: mapFinancingRpcError(error, 'Não foi possível registrar o pagamento.')};
  }
  revalidateFinancing(invalidId(financingId) ? undefined : financingId);
  return {success: true, data: {id: paymentId}};
}

export async function reversePaymentAction(
  paymentId: string,
  financingId: string,
  input: unknown,
): Promise<ActionResult<{id: string}>> {
  if (invalidId(paymentId)) return {success: false, error: 'Pagamento inválido.'};
  const resolved = await resolve('create');
  if (!resolved.ok) return {success: false, error: resolved.error};
  const parsed = reversePaymentSchema.safeParse(input);
  if (!parsed.success) {
    return {success: false, error: 'Verifique os campos do estorno.', fieldErrors: zodFieldErrors(parsed.error.issues)};
  }
  // P4: a data do pagamento original vem do banco (RLS da empresa); a RPC confere de novo (migration 118).
  const {data: original} = await resolved.access.supabase
    .from('vehicle_financing_payments')
    .select('payment_date')
    .eq('company_id', resolved.access.companyId)
    .eq('id', paymentId)
    .maybeSingle();
  const originalDate = (original as {payment_date?: string} | null)?.payment_date;
  if (originalDate) {
    const dateError = reversalDateError(parsed.data.reversalDate, originalDate, todayCivilDate());
    if (dateError) return {success: false, error: dateError, fieldErrors: {reversalDate: dateError}};
  }
  const {data: reversal, error} = await resolved.access.supabase.rpc('reverse_vehicle_financing_payment', {
    p_payment_id: paymentId,
    p_reason: parsed.data.reason,
    p_idempotency_key: parsed.data.idempotencyKey,
    p_reversal_date: parsed.data.reversalDate,
  });
  const reversalId = (reversal as {id?: string} | null)?.id;
  if (error || !reversalId) {
    return {success: false, error: mapFinancingRpcError(error, 'Não foi possível estornar o pagamento.')};
  }
  revalidateFinancing(invalidId(financingId) ? undefined : financingId);
  return {success: true, data: {id: reversalId}};
}
