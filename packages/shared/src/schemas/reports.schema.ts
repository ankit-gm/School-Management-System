import { z } from 'zod';

export const reportKeyEnum = z.enum([
  'ATTENDANCE_SUMMARY',
  'ACADEMIC_PERFORMANCE',
  'FEES_COLLECTION',
  'ADMISSIONS_PIPELINE',
  'LIBRARY_CIRCULATION',
  'SYSTEM_AUDIT_SUMMARY',
]);

export const runReportQuerySchema = z.object({
  reportKey: reportKeyEnum,
  academicYearId: z.string().uuid().optional(),
  classSectionId: z.string().uuid().optional(),
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});

export const createReportExportJobSchema = z.object({
  reportKey: reportKeyEnum,
  format: z.enum(['CSV', 'JSON']).default('CSV'),
  academicYearId: z.string().uuid().optional(),
  classSectionId: z.string().uuid().optional(),
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(1000),
});

export type ReportKey = z.infer<typeof reportKeyEnum>;
export type RunReportQueryInput = z.infer<typeof runReportQuerySchema>;
export type CreateReportExportJobInput = z.infer<typeof createReportExportJobSchema>;
