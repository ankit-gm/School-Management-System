import { z } from 'zod';
import { ROLE_CODES } from '../permissions/constants';

export const notificationChannelEnum = z.enum(['IN_APP', 'EMAIL', 'SMS']);

export const createAnnouncementSchema = z.object({
  title: z.string().trim().min(3).max(160),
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
  isBroadcast: z.boolean().default(false),
});

export const approveAnnouncementSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  rejectionReason: z.string().trim().min(3).max(300).optional(),
});

export const sendParentMessageSchema = z.object({
  classSectionId: z.string().uuid(),
  title: z.string().trim().min(3).max(160),
  bodyTemplate: z.string().trim().min(3).max(2000),
  templateVariables: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .default({}),
  channels: z.array(notificationChannelEnum).min(1).default(['IN_APP', 'EMAIL']),
});

export type CreateAnnouncementInput = z.infer<typeof createAnnouncementSchema>;
export type ApproveAnnouncementInput = z.infer<typeof approveAnnouncementSchema>;
export type SendParentMessageInput = z.infer<typeof sendParentMessageSchema>;
