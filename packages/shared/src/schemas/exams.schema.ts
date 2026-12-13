import { z } from 'zod';

export const examTypeSchema = z.enum(['UNIT_TEST', 'MID_TERM', 'FINAL']);
export type ExamType = z.infer<typeof examTypeSchema>;

export const resultStatusSchema = z.enum(['GRADED', 'ABSENT', 'EXEMPT']);
export type ResultStatus = z.infer<typeof resultStatusSchema>;

export const gradeBoundarySchema = z.object({
  minPercentage: z.coerce.number().min(0).max(100),
  grade: z.string().trim().min(1).max(6),
});

export type GradeBoundary = z.infer<typeof gradeBoundarySchema>;

export const updateGradeScaleSchema = z.object({
  name: z.string().trim().min(1).max(80).default('Default School Scale'),
  boundaries: z.array(gradeBoundarySchema).min(2).max(20),
});

export type UpdateGradeScaleInput = z.infer<typeof updateGradeScaleSchema>;

export const examSubjectInputSchema = z.object({
  classSectionId: z.string().uuid(),
  subjectId: z.string().uuid(),
  maxMarks: z.coerce.number().int().min(1).max(1000),
  passingMarks: z.coerce.number().int().min(0).max(1000),
  examDate: z.string().date(),
});

export const createExamSchema = z.object({
  termId: z.string().uuid(),
  name: z.string().trim().min(2).max(120),
  type: examTypeSchema,
  startDate: z.string().date(),
  endDate: z.string().date(),
  subjects: z.array(examSubjectInputSchema).max(50).optional(),
});

export type CreateExamInput = z.infer<typeof createExamSchema>;

export const upsertExamResultsSchema = z.object({
  examSubjectId: z.string().uuid(),
  entries: z
    .array(
      z.object({
        studentId: z.string().uuid(),
        marksObtained: z.coerce.number().min(0).max(1000).default(0),
        status: resultStatusSchema.optional(),
        isAbsent: z.boolean().optional(),
        teacherRemarks: z.string().trim().max(300).optional(),
      }),
    )
    .min(1)
    .max(120),
});

export type UpsertExamResultsInput = z.infer<typeof upsertExamResultsSchema>;

export const reviseExamResultSchema = z.object({
  marksObtained: z.coerce.number().min(0).max(1000).default(0),
  status: resultStatusSchema.default('GRADED'),
  teacherRemarks: z.string().trim().max(300).optional(),
  reason: z.string().trim().min(5, 'Revision reason must be at least 5 characters').max(500),
  justification: z.string().trim().min(10).max(500).optional(),
});

export type ReviseExamResultInput = z.infer<typeof reviseExamResultSchema>;

export const listExamsQuerySchema = z.object({
  termId: z.string().uuid().optional(),
  classSectionId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type ListExamsQuery = z.infer<typeof listExamsQuerySchema>;
