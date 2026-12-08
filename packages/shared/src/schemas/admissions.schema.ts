import { z } from 'zod';

export const enquiryStatusEnum = z.enum(['NEW', 'CONTACTED', 'CONVERTED', 'CLOSED']);
export const applicationStatusEnum = z.enum([
  'DRAFT',
  'SUBMITTED',
  'UNDER_REVIEW',
  'APPROVED',
  'REJECTED',
  'ENROLLED',
]);

export const publicEnquirySchema = z.object({
  applicantName: z.string().trim().min(2).max(120),
  guardianName: z.string().trim().min(2).max(120),
  guardianPhone: z.string().trim().min(7).max(24),
  guardianEmail: z.string().trim().email().max(160).optional(),
  targetGradeId: z.string().uuid(),
  academicYearId: z.string().uuid(),
  source: z.string().trim().max(60).default('WEBSITE'),
  notes: z.string().trim().max(500).optional(),
  consentAccepted: z.literal(true, {
    errorMap: () => ({ message: 'Verifiable parental consent is required under DPDP Act' }),
  }),
  consentVersion: z.string().trim().min(1).max(32).default('v1.0'),
  captchaChallengeId: z.string().trim().min(8).max(128),
  captchaAnswer: z.string().trim().min(1).max(32),
  captchaSignature: z.string().trim().min(16).max(128),
});

export const createApplicationSchema = z.object({
  enquiryId: z.string().uuid().optional(),
  academicYearId: z.string().uuid(),
  targetGradeId: z.string().uuid(),
  applicantFirstName: z.string().trim().min(1).max(80),
  applicantLastName: z.string().trim().min(1).max(80),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY']),
  guardianFirstName: z.string().trim().min(1).max(80),
  guardianLastName: z.string().trim().min(1).max(80),
  guardianPhone: z.string().trim().min(7).max(24),
  guardianEmail: z.string().trim().email().max(160).optional(),
  guardianRelationship: z.enum(['MOTHER', 'FATHER', 'GUARDIAN']),
  govId: z.string().trim().min(4).max(64).optional(),
  healthAlert: z.string().trim().max(240).optional(),
  address: z.string().trim().max(300).optional(),
  consentAccepted: z.literal(true),
  consentVersion: z.string().trim().min(1).max(32).default('v1.0'),
  verifiedMethod: z.enum(['SIGNED_FORM', 'OTP_VERIFIED', 'DIGILOCKER']).default('SIGNED_FORM'),
});

export const reviewApplicationSchema = z.object({
  decision: z.enum(['UNDER_REVIEW', 'APPROVED', 'REJECTED']),
  decisionNotes: z.string().trim().min(3).max(500),
});

export const convertApplicationSchema = z.object({
  classSectionId: z.string().uuid(),
  admissionNumber: z.string().trim().min(3).max(40),
  rollNumber: z.coerce.number().int().min(1).max(500).optional(),
});

export const admissionUploadSchema = z.object({
  type: z.enum(['BIRTH_CERT', 'TRANSFER_CERT', 'ID_PROOF', 'MEDICAL', 'OTHER']),
  fileName: z.string().trim().min(1).max(180),
  declaredMimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
  contentBase64: z.string().min(8).max(4_000_000),
});

export type PublicEnquiryInput = z.infer<typeof publicEnquirySchema>;
export type CreateApplicationInput = z.infer<typeof createApplicationSchema>;
export type ReviewApplicationInput = z.infer<typeof reviewApplicationSchema>;
export type ConvertApplicationInput = z.infer<typeof convertApplicationSchema>;
export type AdmissionUploadInput = z.infer<typeof admissionUploadSchema>;
