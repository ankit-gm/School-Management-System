import { z } from 'zod';

export const dsarTypeEnum = z.enum(['EXPORT', 'ERASURE']);

export const createDsarSchema = z.object({
  type: dsarTypeEnum,
  targetUserId: z.string().uuid().optional(),
  targetStudentId: z.string().uuid().optional(),
  reason: z.string().trim().min(5).max(500),
});

export const verifyDsarIdentitySchema = z.object({
  password: z.string().min(8).max(128).optional(),
  totpCode: z.string().trim().min(6).max(16).optional(),
});

export const executeDsarSchema = z.object({
  decision: z.enum(['APPROVE_ERASURE', 'COMPLETE', 'REJECT']),
  notes: z.string().trim().min(3).max(400).optional(),
});

export const setStudentLegalHoldSchema = z.object({
  legalHold: z.boolean(),
  legalHoldReason: z.string().trim().min(5).max(300).optional(),
});

export const withdrawConsentSchema = z.object({
  studentId: z.string().uuid(),
  purpose: z.enum(['CORE_EDUCATION', 'HEALTH_EMERGENCY', 'MEDIA_COMMUNICATION']),
  reason: z.string().trim().min(5).max(400),
});

export const runRetentionSchema = z.object({
  dryRun: z.boolean().default(true),
  confirmExecution: z.boolean().default(false),
  rejectedApplicationDays: z.coerce.number().int().min(1).max(3650).default(90),
  messageRetentionDays: z.coerce.number().int().min(1).max(3650).default(180),
  contactInboxDays: z.coerce.number().int().min(1).max(3650).default(180),
  careerInboxDays: z.coerce.number().int().min(1).max(3650).default(365),
});

export type DsarTypeValue = z.infer<typeof dsarTypeEnum>;
export type CreateDsarInput = z.infer<typeof createDsarSchema>;
export type VerifyDsarIdentityInput = z.infer<typeof verifyDsarIdentitySchema>;
export type ExecuteDsarInput = z.infer<typeof executeDsarSchema>;
export type SetStudentLegalHoldInput = z.infer<typeof setStudentLegalHoldSchema>;
export type WithdrawConsentInput = z.infer<typeof withdrawConsentSchema>;
export type RunRetentionInput = z.infer<typeof runRetentionSchema>;
