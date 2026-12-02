/**
 * Validação das entradas das server actions. Valores monetários chegam em
 * centavos inteiros; os limites são os das colunas da migration 115.
 */

import {z} from 'zod';

import {PAYMENT_METHODS} from '../constants';
import {MAX_CONTRACT_AMOUNT_CENTS, MAX_INSTALLMENT_AMOUNT_CENTS} from '../utils/cents';

const civilDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida');
const uuid = z.string().uuid('Identificador inválido');
const optionalText = (max: number) =>
  z
    .string()
    .max(max, `Máximo de ${max} caracteres`)
    .nullable()
    .optional()
    .transform((value) => (value && value.trim() ? value.trim() : null));
const requiredText = (max: number, message: string) => z.string().trim().min(1, message).max(max, `Máximo de ${max} caracteres`);
const contractCents = z.number().int('Valor inválido').min(0, 'Valor inválido').max(MAX_CONTRACT_AMOUNT_CENTS, 'Valor acima do limite');
const installmentCents = z.number().int('Valor inválido').min(0, 'Valor inválido').max(MAX_INSTALLMENT_AMOUNT_CENTS, 'Valor acima do limite');
const idempotencyKey = z.string().trim().min(8).max(100);

export const createFinancingSchema = z.object({
  creationRequestId: idempotencyKey,
  title: requiredText(160, 'Informe o título do contrato'),
  creditorName: requiredText(160, 'Informe o credor'),
  supplierId: uuid.nullable().optional().transform((v) => v ?? null),
  contractNumber: optionalText(80),
  contractDate: civilDate,
  firstDueDate: civilDate,
  financedCents: contractCents,
  downPaymentCents: contractCents,
  installmentCount: z.number().int().min(1, 'Mínimo de 1 parcela').max(360, 'Máximo de 360 parcelas'),
  installmentCents: installmentCents.nullable(),
  amortizationSystem: z.enum(['price', 'sac', 'other', 'unknown']),
  monthlyRatePercent: z.number().min(0).max(99.9999).nullable(),
  chargesPerInstallmentCents: installmentCents,
  allowsPartialPayment: z.boolean(),
  paymentAllocationRule: z.enum(['legal_default', 'contract_clause']),
  allocationClauseText: optionalText(2000),
  notes: optionalText(2000),
  vehicles: z
    .array(z.object({vehicleId: uuid, sharePercent: z.number().gt(0).max(100)}))
    .min(1, 'Informe ao menos um veículo')
    .max(20, 'Máximo de 20 veículos'),
});

export type CreateFinancingInput = z.input<typeof createFinancingSchema>;

export const updateFinancingDetailsSchema = z.object({
  title: requiredText(160, 'Informe o título do contrato'),
  creditorName: requiredText(160, 'Informe o credor'),
  supplierId: uuid.nullable().optional().transform((v) => v ?? null),
  contractNumber: optionalText(80),
  notes: optionalText(2000),
  allocationClauseText: optionalText(2000),
});

export type UpdateFinancingDetailsInput = z.input<typeof updateFinancingDetailsSchema>;

export const reasonSchema = z.object({
  reason: requiredText(500, 'Informe o motivo'),
});

export const replaceVehiclesSchema = z.object({
  effectiveDate: civilDate,
  vehicles: z
    .array(z.object({vehicleId: uuid, sharePercent: z.number().gt(0).max(100)}))
    .min(1, 'Informe ao menos um veículo')
    .max(20, 'Máximo de 20 veículos'),
});

export const compositionSchema = z.object({
  principalCents: installmentCents,
  interestCents: installmentCents,
  chargesCents: installmentCents,
});

export const registerPaymentSchema = z.object({
  idempotencyKey,
  paymentDate: civilDate,
  amountCents: installmentCents.refine((v) => v > 0, 'Informe o valor pago'),
  lateChargesCents: installmentCents,
  creditorAllocation: z
    .object({interestCents: installmentCents, principalCents: installmentCents, chargesCents: installmentCents})
    .nullable(),
  paymentMethod: z.enum(PAYMENT_METHODS).nullable(),
  receiptPath: z.string().max(300).nullable(),
  notes: optionalText(1000),
});

export type RegisterPaymentInput = z.input<typeof registerPaymentSchema>;

export const reversePaymentSchema = z.object({
  idempotencyKey,
  reason: requiredText(500, 'Informe o motivo do estorno'),
  reversalDate: civilDate,
});
