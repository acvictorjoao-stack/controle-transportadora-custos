import {z} from 'zod';

import {TRIP_STORAGE_BUCKET} from '@/lib/storage/buckets';
import {storageObjectPathSchema, storageReferenceSchema} from '@/lib/storage/private-files';

import {
  SIMPLE_TRIP_STATUSES,
  TRIP_PAYMENT_CONDITIONS,
  TRIP_DOCUMENT_TYPES,
  TRIP_EXPENSE_PAID_BY,
  TRIP_EXPENSE_PAYMENT_METHODS,
  TRIP_EXPENSE_TYPES,
  TRIP_OCCURRENCE_TYPES,
  TRIP_STATUSES,
} from '../constants/enums';
import {validateTripExpensePayment} from '../utils/trip-expense-payment';
import {validateTripPayment} from '../utils/trip-payment';

// Campos opcionais aceitam null (formulários enviam null para vazio).
const optionalString = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v?.length ? v : null));

/** Comprovante: grava só o path do objeto em trip-files. */
const optionalReceiptPath = z
  .preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    storageReferenceSchema(TRIP_STORAGE_BUCKET).nullish(),
  )
  .transform((v) => v ?? null);

const optionalUppercaseString = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v?.length ? v.toUpperCase() : null));

const optionalNumber = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v) => {
    if (v === undefined || v === null || v === '') return null;
    const num = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
    return Number.isFinite(num) ? num : null;
  });

/** Inteiro positivo (>= 1) opcional — snapshot da rota na viagem. */
const optionalPositiveIntegerMinutes = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v, ctx) => {
    if (v === undefined || v === null || v === '') return null;
    const num = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'Informe um número inteiro maior ou igual a 1.',
      });
      return z.NEVER;
    }
    return num;
  });

const optionalOdometer = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v, ctx) => {
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) {
      return null;
    }
    const num = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
    if (!Number.isFinite(num) || num < 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Informe uma quilometragem válida.',
      });
      return z.NEVER;
    }
    return num;
  });

const optionalDateTime = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v?.length ? v : null));

const optionalDate = z
  .string()
  .trim()
  .nullish()
  .transform((v) => (v?.length ? v : null));

export const tripStatusSchema = z.enum(TRIP_STATUSES);
export const simpleTripStatusSchema = z.enum(SIMPLE_TRIP_STATUSES);
export const tripDocumentTypeSchema = z.enum(TRIP_DOCUMENT_TYPES);
export const tripOccurrenceTypeSchema = z.enum(TRIP_OCCURRENCE_TYPES);
export const tripExpenseTypeSchema = z.enum(TRIP_EXPENSE_TYPES);
export const tripExpensePaidBySchema = z.enum(TRIP_EXPENSE_PAID_BY);
export const tripExpensePaymentMethodSchema = z.enum(TRIP_EXPENSE_PAYMENT_METHODS);

/**
 * "Quem pagou" (migration 111). Ausente = não enviado: a despesa mantém o que
 * tem (o formulário atual não envia estes campos e despesas antigas seguem sem
 * "quem pagou"). Não há valor padrão: preencher sozinho mudaria o financeiro.
 */
const tripExpensePaymentFields = {
  paidBy: tripExpensePaidBySchema.optional(),
  paymentMethod: z
    .preprocess((v) => (v === '' ? null : v), tripExpensePaymentMethodSchema.nullable())
    .optional(),
  dueDate: z
    .string()
    .trim()
    .nullable()
    .transform((v) => (v?.length ? v : null))
    .optional(),
};

function refineTripExpensePayment(
  value: {
    paidBy?: (typeof TRIP_EXPENSE_PAID_BY)[number];
    paymentMethod?: (typeof TRIP_EXPENSE_PAYMENT_METHODS)[number] | null;
    dueDate?: string | null;
  },
  ctx: z.RefinementCtx,
) {
  for (const issue of validateTripExpensePayment(value)) {
    ctx.addIssue({code: z.ZodIssueCode.custom, path: [issue.field], message: issue.message});
  }
}

const tripBaseSchema = z.object({
  branchId: z
    .string()
    .uuid('Filial inválida.')
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  driverId: z
    .string()
    .uuid('Motorista inválido.')
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  vehicleId: z
    .string()
    .uuid('Veículo inválido.')
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  clientName: optionalString,
  customerId: z
    .string()
    .uuid('Cliente inválido.')
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  actualFreightValue: optionalNumber,
  paymentCondition: z
    .enum(TRIP_PAYMENT_CONDITIONS)
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  paymentIssueDate: optionalDate,
  paymentDueDate: optionalDate,
  creationRequestId: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  freightMargin: optionalNumber,
  routeId: z
    .string()
    .uuid('Selecione a rota.')
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  origin: optionalUppercaseString,
  destination: optionalUppercaseString,
  route: optionalUppercaseString,
  plannedDistanceKm: optionalNumber,
  plannedDepartureAt: optionalDateTime,
  leadTimeMinutes: optionalPositiveIntegerMinutes,
  unloadTimeMinutes: optionalPositiveIntegerMinutes,
  initialOdometerKm: optionalOdometer,
  finalOdometerKm: optionalOdometer,
  departedAt: optionalDateTime,
  arrivedAt: optionalDateTime,
  weightKg: optionalNumber,
  cargoType: optionalUppercaseString,
  notes: optionalString,
  responsible: optionalString,
  tripStatus: tripStatusSchema.optional().default('planned'),
});

function validateOdometerRange(
  data: {initialOdometerKm: number | null; finalOdometerKm: number | null},
  ctx: z.RefinementCtx,
) {
  if (
    data.initialOdometerKm !== null &&
    data.finalOdometerKm !== null &&
    data.finalOdometerKm <= data.initialOdometerKm
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['finalOdometerKm'],
      message: 'O KM final deve ser maior que o KM inicial.',
    });
  }
}

export const createTripSchema = tripBaseSchema.superRefine((data, ctx) => {
  if (!data.routeId) {
    ctx.addIssue({
      code: 'custom',
      path: ['routeId'],
      message: 'Selecione a rota.',
    });
  }
  validateOdometerRange(data, ctx);
  for (const issue of validateTripPayment(data)) {
    ctx.addIssue({code: 'custom', path: [issue.field], message: issue.message});
  }
});

export const updateTripSchema = tripBaseSchema.superRefine(validateOdometerRange);

export const updateTripStatusSchema = z.object({
  tripStatus: tripStatusSchema,
});

export const cancelTripSchema = z.object({
  cancellationNotes: z
    .string()
    .trim()
    .min(1, 'Informe a observação do cancelamento.'),
});

function requiredOdometer(missingMessage: string) {
  return z
    .union([z.string(), z.number()])
    .nullish()
    .transform((v, ctx) => {
      if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) {
        ctx.addIssue({code: 'custom', message: missingMessage});
        return z.NEVER;
      }
      const num = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
      if (!Number.isFinite(num) || num < 0) {
        ctx.addIssue({code: 'custom', message: 'Informe uma quilometragem válida.'});
        return z.NEVER;
      }
      return num;
    });
}

/**
 * Conclusão (migration 119): odômetro final obrigatório e maior que o
 * inicial. O inicial vem da viagem; se ela não tiver, é obrigatório aqui
 * (a exigência final é do servidor, que conhece a viagem, e do banco).
 */
export const completeTripSchema = z
  .object({
    completedAt: z
      .string()
      .trim()
      .min(1, 'Informe a data e hora da conclusão.')
      .refine((value) => !Number.isNaN(new Date(value).getTime()), {
        message: 'Informe uma data e hora de conclusão válida.',
      })
      .transform((value) => new Date(value).toISOString()),
    initialOdometerKm: optionalOdometer,
    finalOdometerKm: requiredOdometer('Informe o KM final da viagem.'),
  })
  .superRefine((data, ctx) => {
    if (data.initialOdometerKm !== null && data.finalOdometerKm <= data.initialOdometerKm) {
      ctx.addIssue({
        code: 'custom',
        path: ['finalOdometerKm'],
        message: 'O KM final deve ser maior que o KM inicial.',
      });
    }
  });

/** Correção excepcional do odômetro de viagem concluída (RPC correct_trip_odometer). */
export const correctTripOdometerSchema = z
  .object({
    initialOdometerKm: requiredOdometer('Informe o KM inicial da viagem.'),
    finalOdometerKm: requiredOdometer('Informe o KM final da viagem.'),
    reason: z
      .string()
      .trim()
      .min(10, 'Explique o motivo da correção (mínimo de 10 caracteres).')
      .max(500, 'Use no máximo 500 caracteres.'),
  })
  .superRefine((data, ctx) => {
    if (data.finalOdometerKm <= data.initialOdometerKm) {
      ctx.addIssue({
        code: 'custom',
        path: ['finalOdometerKm'],
        message: 'O KM final deve ser maior que o KM inicial.',
      });
    }
  });

export const uploadTripFileSchema = z.object({
  tripId: z.string().uuid(),
  storagePath: storageObjectPathSchema,
  name: z.string().trim().min(1),
  documentType: tripDocumentTypeSchema,
  mimeType: z.string().optional().nullable(),
  fileSize: z.number().optional().nullable(),
});

export const upsertTripChecklistSchema = z.object({
  tripId: z.string().uuid(),
  tiresOk: z.boolean().nullable().optional(),
  headlightsOk: z.boolean().nullable().optional(),
  brakesOk: z.boolean().nullable().optional(),
  documentationOk: z.boolean().nullable().optional(),
  fuelOk: z.boolean().nullable().optional(),
  odometerReading: optionalNumber,
  hourMeterReading: optionalNumber,
  photoUrls: z.array(z.string().url()).optional().default([]),
  signatureUrl: optionalString,
  notes: optionalString,
  completedAt: optionalDateTime,
});

export const createTripOccurrenceSchema = z.object({
  tripId: z.string().uuid(),
  occurrenceType: tripOccurrenceTypeSchema,
  description: optionalString,
  occurredAt: optionalDateTime,
});

export const createTripExpenseSchema = z.object({
  tripId: z.string().uuid(),
  expenseType: tripExpenseTypeSchema,
  amount: z
    .union([z.string(), z.number()])
    .transform((v) => {
      const num = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
      return Number.isFinite(num) && num >= 0 ? num : 0;
    }),
  currency: z.string().trim().min(1).optional().default('BRL'),
  description: optionalString,
  notes: optionalString,
  expenseDate: optionalDate,
  receiptUrl: optionalReceiptPath,
  ...tripExpensePaymentFields,
}).superRefine(refineTripExpensePayment);

export const updateTripExpenseSchema = z.object({
  id: z.string().uuid(),
  tripId: z.string().uuid(),
  expenseType: tripExpenseTypeSchema,
  amount: z
    .union([z.string(), z.number()])
    .transform((v) => {
      const num = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
      return Number.isFinite(num) && num >= 0 ? num : 0;
    }),
  currency: z.string().trim().min(1).optional().default('BRL'),
  description: optionalString,
  notes: optionalString,
  expenseDate: optionalDate,
  receiptUrl: optionalReceiptPath,
  ...tripExpensePaymentFields,
}).superRefine(refineTripExpensePayment);

export const deleteTripExpenseSchema = z.object({
  id: z.string().uuid(),
  tripId: z.string().uuid(),
});

export const createTripStopSchema = z.object({
  tripId: z.string().uuid(),
  clientName: optionalString,
  stopDate: optionalDate,
  stopTime: optionalString,
  latitude: optionalNumber,
  longitude: optionalNumber,
  stoppedMinutes: z
    .union([z.string(), z.number()])
    .optional()
    .transform((v) => {
      if (v === undefined || v === null || v === '') return null;
      const num = typeof v === 'number' ? v : Number(v);
      return Number.isInteger(num) && num >= 0 ? num : null;
    }),
  notes: optionalString,
});

export type CreateTripInput = z.infer<typeof createTripSchema>;
export type UpdateTripInput = z.infer<typeof updateTripSchema>;
export type UpdateTripStatusInput = z.infer<typeof updateTripStatusSchema>;
export type CancelTripInput = z.infer<typeof cancelTripSchema>;
export type CompleteTripInput = z.infer<typeof completeTripSchema>;
export type CorrectTripOdometerInput = z.infer<typeof correctTripOdometerSchema>;
export type UploadTripFileInput = z.infer<typeof uploadTripFileSchema>;
export type UpsertTripChecklistInput = z.infer<typeof upsertTripChecklistSchema>;
export type CreateTripOccurrenceInput = z.infer<typeof createTripOccurrenceSchema>;
export type CreateTripExpenseInput = z.infer<typeof createTripExpenseSchema>;
export type UpdateTripExpenseInput = z.infer<typeof updateTripExpenseSchema>;
export type DeleteTripExpenseInput = z.infer<typeof deleteTripExpenseSchema>;
export type CreateTripStopInput = z.infer<typeof createTripStopSchema>;
