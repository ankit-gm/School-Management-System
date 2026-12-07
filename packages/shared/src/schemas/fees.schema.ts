import { z } from 'zod';

export const feeFrequencySchema = z.enum(['MONTHLY', 'QUARTERLY', 'ANNUAL', 'ONE_TIME']);
export type FeeFrequency = z.infer<typeof feeFrequencySchema>;

export const createFeeStructureSchema = z.object({
  academicYearId: z.string().uuid(),
  gradeLevelId: z.string().uuid(),
  name: z.string().trim().min(2).max(120),
  frequency: feeFrequencySchema,
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(100),
        amount: z.coerce.number().positive().max(1_000_000),
        isOptional: z.boolean().default(false),
      }),
    )
    .min(1)
    .max(30),
});

export type CreateFeeStructureInput = z.infer<typeof createFeeStructureSchema>;

export const createInvoiceSchema = z.object({
  studentId: z.string().uuid(),
  feeStructureId: z.string().uuid(),
  dueDate: z.string().date(),
  discountAmount: z.coerce.number().min(0).max(500_000).default(0),
  optionalItemIds: z.array(z.string().uuid()).optional(),
});

export type CreateInvoiceInput = z.infer<typeof createInvoiceSchema>;

export const createRazorpayOrderSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120),
});

export type CreateRazorpayOrderInput = z.infer<typeof createRazorpayOrderSchema>;

export const recordManualPaymentSchema = z.object({
  amount: z.coerce.number().positive().max(1_000_000),
  method: z.enum(['CASH', 'CARD', 'UPI', 'BANK_TRANSFER']),
  transactionRef: z.string().trim().max(120).optional(),
  idempotencyKey: z.string().trim().min(8).max(120),
});

export type RecordManualPaymentInput = z.infer<typeof recordManualPaymentSchema>;

export const verifyRazorpayCheckoutSchema = z.object({
  razorpayOrderId: z.string().min(4),
  razorpayPaymentId: z.string().min(4),
  razorpaySignature: z.string().min(16),
});

export type VerifyRazorpayCheckoutInput = z.infer<typeof verifyRazorpayCheckoutSchema>;

export const voidInvoiceSchema = z.object({
  reason: z.string().trim().min(5, 'Void reason must be at least 5 characters').max(500),
});

export type VoidInvoiceInput = z.infer<typeof voidInvoiceSchema>;

export const createFeeAdjustmentSchema = z.object({
  invoiceId: z.string().uuid(),
  paymentId: z.string().uuid().optional(),
  type: z.enum(['WAIVER', 'CONCESSION', 'REFUND']),
  amount: z.coerce.number().positive().max(1_000_000),
  reason: z.string().trim().min(5, 'Reason must be at least 5 characters').max(500),
});

export type CreateFeeAdjustmentInput = z.infer<typeof createFeeAdjustmentSchema>;

export const decideFeeAdjustmentSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  decisionNotes: z.string().trim().max(500).optional(),
});

export type DecideFeeAdjustmentInput = z.infer<typeof decideFeeAdjustmentSchema>;

export const resolveReconciliationExceptionSchema = z.object({
  resolutionNotes: z.string().trim().min(5, 'Resolution notes must be at least 5 characters').max(500),
});

export type ResolveReconciliationExceptionInput = z.infer<typeof resolveReconciliationExceptionSchema>;

export const updateMakerCheckerThresholdSchema = z.object({
  amountInr: z.coerce.number().min(0).max(1_000_000),
});

export type UpdateMakerCheckerThresholdInput = z.infer<typeof updateMakerCheckerThresholdSchema>;
