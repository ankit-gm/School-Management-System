import { z } from 'zod';

export const dayOfWeekEnum = z.enum([
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
]);

export const createAcademicYearSchema = z.object({
  name: z.string().trim().min(4).max(32),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  isCurrent: z.boolean().default(false),
});

export const updateAcademicYearSchema = z.object({
  name: z.string().trim().min(4).max(32).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  isCurrent: z.boolean().optional(),
  isClosed: z.boolean().optional(),
});

export const createTermSchema = z.object({
  academicYearId: z.string().uuid(),
  name: z.string().trim().min(2).max(64),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export const createGradeLevelSchema = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(2).max(64),
  sortOrder: z.coerce.number().int().min(1).max(100),
});

export const createSubjectSchema = z.object({
  code: z.string().trim().min(2).max(24),
  name: z.string().trim().min(2).max(100),
  department: z.string().trim().max(80).optional(),
  isElective: z.boolean().default(false),
});

export const createClassSectionSchema = z.object({
  academicYearId: z.string().uuid(),
  gradeLevelId: z.string().uuid(),
  name: z.string().trim().min(1).max(32),
  capacity: z.coerce.number().int().min(1).max(200).default(40),
  classTeacherId: z.string().uuid().optional(),
  roomNumber: z.string().trim().max(32).optional(),
});

export const assignClassTeacherSchema = z.object({
  classTeacherId: z.string().uuid().nullable(),
});

export const assignSubjectTeacherSchema = z.object({
  subjectId: z.string().uuid(),
  staffProfileId: z.string().uuid(),
});

const hhmmRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

export const createTimetableSlotSchema = z
  .object({
    academicYearId: z.string().uuid().optional(),
    classSectionId: z.string().uuid(),
    subjectId: z.string().uuid(),
    teacherId: z.string().uuid(),
    dayOfWeek: dayOfWeekEnum,
    periodNumber: z.coerce.number().int().min(1).max(12),
    startTime: z.string().regex(hhmmRegex, 'Expected HH:MM 24h format'),
    endTime: z.string().regex(hhmmRegex, 'Expected HH:MM 24h format'),
    roomNumber: z.string().trim().max(32).optional(),
  })
  .refine((v) => v.endTime > v.startTime, {
    message: 'endTime must be after startTime',
    path: ['endTime'],
  });

export const updateTimetableSlotSchema = z
  .object({
    subjectId: z.string().uuid().optional(),
    teacherId: z.string().uuid().optional(),
    dayOfWeek: dayOfWeekEnum.optional(),
    periodNumber: z.coerce.number().int().min(1).max(12).optional(),
    startTime: z.string().regex(hhmmRegex, 'Expected HH:MM 24h format').optional(),
    endTime: z.string().regex(hhmmRegex, 'Expected HH:MM 24h format').optional(),
    roomNumber: z.string().trim().max(32).nullable().optional(),
  })
  .refine((v) => !v.startTime || !v.endTime || v.endTime > v.startTime, {
    message: 'endTime must be after startTime',
    path: ['endTime'],
  });

export const listTimetableQuerySchema = z.object({
  academicYearId: z.string().uuid().optional(),
  classSectionId: z.string().uuid().optional(),
  teacherId: z.string().uuid().optional(),
  dayOfWeek: dayOfWeekEnum.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(100),
});

export const createSubstitutionSchema = z.object({
  timetableSlotId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  substituteTeacherId: z.string().uuid(),
  reason: z.string().trim().min(5).max(300),
});

export type DayOfWeekValue = z.infer<typeof dayOfWeekEnum>;
export type CreateAcademicYearInput = z.infer<typeof createAcademicYearSchema>;
export type UpdateAcademicYearInput = z.infer<typeof updateAcademicYearSchema>;
export type CreateTermInput = z.infer<typeof createTermSchema>;
export type CreateGradeLevelInput = z.infer<typeof createGradeLevelSchema>;
export type CreateSubjectInput = z.infer<typeof createSubjectSchema>;
export type CreateClassSectionInput = z.infer<typeof createClassSectionSchema>;
export type AssignClassTeacherInput = z.infer<typeof assignClassTeacherSchema>;
export type AssignSubjectTeacherInput = z.infer<typeof assignSubjectTeacherSchema>;
export type CreateTimetableSlotInput = z.infer<typeof createTimetableSlotSchema>;
export type UpdateTimetableSlotInput = z.infer<typeof updateTimetableSlotSchema>;
export type ListTimetableQuery = z.infer<typeof listTimetableQuerySchema>;
export type CreateSubstitutionInput = z.infer<typeof createSubstitutionSchema>;
