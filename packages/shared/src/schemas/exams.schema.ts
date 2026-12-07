import { z } from 'zod';

export const examTypeSchema = z.enum(['UNIT_TEST', 'MID_TERM', 'FINAL']);
export type ExamType = z.infer<typeof examTypeSchema>;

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
        marksObtained: z.coerce.number().min(0).max(1000),
        isAbsent: z.boolean().default(false),
        teacherRemarks: z.string().trim().max(300).optional(),
      }),
    )
    .min(1)
    .max(120),
});

export type UpsertExamResultsInput = z.infer<typeof upsertExamResultsSchema>;

export const listExamsQuerySchema = z.object({
  termId: z.string().uuid().optional(),
  classSectionId: z.string().uuid().optional(),
});

export type ListExamsQuery = z.infer<typeof listExamsQuerySchema>;
