import { z } from 'zod';

export const createStudentSchema = z.object({
  admissionNumber: z.string().trim().min(3).max(32),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  dob: z.string().date(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY']),
  bloodGroup: z.string().trim().max(10).optional(),
  healthAlert: z.string().trim().max(240).optional(),
  govId: z.string().trim().min(4).max(32).optional(),
  medicalNotes: z.string().trim().max(2000).optional(),
  address: z.string().trim().max(500).optional(),
  classSectionId: z.string().uuid(),
  rollNumber: z.coerce.number().int().min(1).max(999).optional(),
  guardian: z
    .object({
      firstName: z.string().trim().min(1).max(80),
      lastName: z.string().trim().min(1).max(80),
      phone: z.string().trim().min(7).max(20),
      email: z.string().trim().email().toLowerCase().optional(),
      relationship: z.enum(['MOTHER', 'FATHER', 'GUARDIAN']),
      parentalConsent: z
        .object({
          consentVersion: z.string().trim().min(1).max(20).default('2026.1'),
          verifiedMethod: z.enum(['SIGNED_FORM', 'OTP_VERIFIED', 'DIGILOCKER']).default('SIGNED_FORM'),
        })
        .optional(),
    })
    .optional(),
});

export type CreateStudentInput = z.infer<typeof createStudentSchema>;

export const updateStudentSchema = createStudentSchema
  .omit({ admissionNumber: true, guardian: true })
  .partial()
  .extend({
    status: z.enum(['ACTIVE', 'GRADUATED', 'TRANSFERRED', 'WITHDRAWN']).optional(),
  });

export type UpdateStudentInput = z.infer<typeof updateStudentSchema>;

export const presignDocumentUploadSchema = z.object({
  type: z.enum(['BIRTH_CERT', 'TRANSFER_CERT', 'ID_PROOF', 'MEDICAL', 'OTHER']),
  fileName: z.string().trim().min(1).max(160),
  mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
  sizeBytes: z.coerce.number().int().min(1).max(10 * 1024 * 1024),
});

export type PresignDocumentUploadInput = z.infer<typeof presignDocumentUploadSchema>;

export const recordParentalConsentSchema = z.object({
  guardianId: z.string().uuid(),
  purpose: z.enum(['CORE_EDUCATION', 'HEALTH_EMERGENCY', 'MEDIA_COMMUNICATION']),
  consentVersion: z.string().trim().min(1).max(20).default('2026.1'),
  verifiedMethod: z.enum(['SIGNED_FORM', 'OTP_VERIFIED', 'DIGILOCKER']),
});

export type RecordParentalConsentInput = z.infer<typeof recordParentalConsentSchema>;
