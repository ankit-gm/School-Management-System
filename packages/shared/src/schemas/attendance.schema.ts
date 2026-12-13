import { z } from 'zod';

export const attendanceStatusSchema = z.enum(['PRESENT', 'ABSENT', 'LATE', 'EXCUSED']);
export type AttendanceStatus = z.infer<typeof attendanceStatusSchema>;

export const markBulkAttendanceSchema = z.object({
  classSectionId: z.string().uuid(),
  date: z.string().date(),
  periodNumber: z.coerce.number().int().min(1).max(12).nullable().optional(),
  entries: z
    .array(
      z.object({
        studentId: z.string().uuid(),
        status: attendanceStatusSchema,
        remarks: z.string().trim().max(300).optional(),
      }),
    )
    .min(1)
    .max(120),
});

export type MarkBulkAttendanceInput = z.infer<typeof markBulkAttendanceSchema>;

export const listAttendanceQuerySchema = z.object({
  classSectionId: z.string().uuid().optional(),
  studentId: z.string().uuid().optional(),
  fromDate: z.string().date().optional(),
  toDate: z.string().date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type ListAttendanceQuery = z.infer<typeof listAttendanceQuerySchema>;
