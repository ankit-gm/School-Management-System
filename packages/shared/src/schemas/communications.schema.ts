import { z } from 'zod';
import { ROLE_CODES } from '../permissions/constants';
import { containsCrLfOrNull } from '../utils/template.util';

export const notificationChannelEnum = z.enum(['IN_APP', 'EMAIL', 'SMS']);
export const announcementCategoryEnum = z.enum([
  'GENERAL',
  'ACADEMIC',
  'FEE_MANDATORY',
  'SAFETY_MANDATORY',
  'EMERGENCY',
]);

const safeHeaderString = z
  .string()
  .trim()
  .min(3)
  .max(160)
  .refine((v) => !containsCrLfOrNull(v), 'CR/LF and NUL bytes are forbidden in headers/subjects');

export const createAnnouncementSchema = z.object({
  title: safeHeaderString,
  bodyTemplate: z.string().trim().min(3).max(4000),
  templateVariables: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .default({}),
  audienceRoles: z
    .array(
      z.enum([
        ROLE_CODES.TEACHER,
        ROLE_CODES.PARENT,
        ROLE_CODES.STUDENT,
        ROLE_CODES.ACCOUNTANT,
        ROLE_CODES.ADMISSIONS,
        ROLE_CODES.LIBRARIAN,
        ROLE_CODES.ACADEMIC_COORDINATOR,
      ]),
    )
    .min(1),
  targetClassSectionId: z.string().uuid().optional(),
  channels: z.array(notificationChannelEnum).min(1).default(['IN_APP']),
  category: announcementCategoryEnum.default('GENERAL'),
  isBroadcast: z.boolean().default(false),
  isEmergency: z.boolean().default(false),
  emergencyReason: z.string().trim().min(5).max(300).optional(),
});

export const approveAnnouncementSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  rejectionReason: z.string().trim().min(3).max(300).optional(),
});

export const sendParentMessageSchema = z.object({
  classSectionId: z.string().uuid(),
  title: safeHeaderString,
  bodyTemplate: z.string().trim().min(3).max(2000),
  templateVariables: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .default({}),
  channels: z.array(notificationChannelEnum).min(1).default(['IN_APP', 'EMAIL']),
  category: announcementCategoryEnum.default('ACADEMIC'),
});

export const updateNotificationPreferencesSchema = z.object({
  allowNonEssentialEmail: z.boolean().optional(),
  allowNonEssentialSms: z.boolean().optional(),
});

export type AnnouncementCategoryValue = z.infer<typeof announcementCategoryEnum>;
export type CreateAnnouncementInput = z.infer<typeof createAnnouncementSchema>;
export type ApproveAnnouncementInput = z.infer<typeof approveAnnouncementSchema>;
export type SendParentMessageInput = z.infer<typeof sendParentMessageSchema>;
export type UpdateNotificationPreferencesInput = z.infer<
  typeof updateNotificationPreferencesSchema
>;
