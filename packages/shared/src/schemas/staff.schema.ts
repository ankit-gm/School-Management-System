import { z } from 'zod';
import { ROLE_CODES } from '../permissions/constants';

export const staffStatusEnum = z.enum(['ACTIVE', 'ON_LEAVE', 'RESIGNED']);

export const staffAssignableRoleEnum = z.enum([
  ROLE_CODES.SUPER_ADMIN,
  ROLE_CODES.PRINCIPAL,
  ROLE_CODES.ACADEMIC_COORDINATOR,
  ROLE_CODES.TEACHER,
  ROLE_CODES.ACCOUNTANT,
  ROLE_CODES.ADMISSIONS,
  ROLE_CODES.LIBRARIAN,
]);

export const createStaffSchema = z.object({
  email: z.string().trim().email().max(160),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  phone: z.string().trim().min(7).max(24).optional(),
  roleCode: staffAssignableRoleEnum.default(ROLE_CODES.TEACHER),
  employeeCode: z.string().trim().min(2).max(32),
  department: z.string().trim().max(80).optional(),
  designation: z.string().trim().min(2).max(100),
  joiningDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  qualification: z.string().trim().max(120).optional(),
  govId: z.string().trim().max(64).optional(),
  bankAccount: z.string().trim().max(64).optional(),
  monthlySalary: z.coerce.number().min(0).max(5_000_000).optional(),
});

export const offboardStaffSchema = z.object({
  reason: z.string().trim().min(5).max(300),
});

export const updateStaffSchema = z.object({
  firstName: z.string().trim().min(1).max(80).optional(),
  lastName: z.string().trim().min(1).max(80).optional(),
  phone: z.string().trim().min(7).max(24).nullable().optional(),
  department: z.string().trim().max(80).nullable().optional(),
  designation: z.string().trim().min(2).max(100).optional(),
  qualification: z.string().trim().max(120).nullable().optional(),
  status: staffStatusEnum.optional(),
  govId: z.string().trim().max(64).optional(),
  bankAccount: z.string().trim().max(64).optional(),
  monthlySalary: z.coerce.number().min(0).max(5_000_000).optional(),
});

export const listStaffQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  department: z.string().trim().max(80).optional(),
  status: staffStatusEnum.optional(),
});

export type StaffStatusValue = z.infer<typeof staffStatusEnum>;
export type CreateStaffInput = z.infer<typeof createStaffSchema>;
export type OffboardStaffInput = z.infer<typeof offboardStaffSchema>;
export type UpdateStaffInput = z.infer<typeof updateStaffSchema>;
export type ListStaffQuery = z.infer<typeof listStaffQuerySchema>;
