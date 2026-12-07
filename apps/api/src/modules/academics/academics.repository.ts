import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  CreateAcademicYearInput,
  CreateClassSectionInput,
  CreateGradeLevelInput,
  CreateSubjectInput,
  CreateTermInput,
  CreateTimetableSlotInput,
  ListTimetableQuery,
  UpdateAcademicYearInput,
  UpdateTimetableSlotInput,
} from '@sms/shared';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class AcademicsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private async resolveTeacherDisplayMap(
    tx: Prisma.TransactionClient,
    profileIds: string[],
  ): Promise<Map<string, { id: string; employeeCode: string; displayName: string }>> {
    const unique = Array.from(new Set(profileIds.filter(Boolean)));
    const map = new Map<string, { id: string; employeeCode: string; displayName: string }>();
    if (unique.length === 0) return map;

    const rows = await tx.teacherDirectory.findMany({
      where: { id: { in: unique } },
      select: { id: true, employeeCode: true, displayName: true },
    });
    for (const row of rows) {
      map.set(row.id, row);
    }
    return map;
  }

  listAcademicYears() {
    return this.prisma.academicYear.findMany({
      where: { deletedAt: null },
      orderBy: { startDate: 'desc' },
      include: {
        terms: { where: { deletedAt: null }, orderBy: { startDate: 'asc' } },
      },
    });
  }

  async createAcademicYear(input: CreateAcademicYearInput) {
    return this.prisma.$transaction(async (tx) => {
      if (input.isCurrent) {
        await tx.academicYear.updateMany({ where: { isCurrent: true }, data: { isCurrent: false } });
      }
      return tx.academicYear.create({
        data: {
          name: input.name,
          startDate: new Date(input.startDate),
          endDate: new Date(input.endDate),
          isCurrent: input.isCurrent,
        },
      });
    });
  }

  async updateAcademicYear(id: string, input: UpdateAcademicYearInput) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.academicYear.findFirst({ where: { id, deletedAt: null } });
      if (!existing) return null;
      if (input.isCurrent) {
        await tx.academicYear.updateMany({
          where: { id: { not: id }, isCurrent: true },
          data: { isCurrent: false },
        });
      }
      return tx.academicYear.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.startDate !== undefined ? { startDate: new Date(input.startDate) } : {}),
          ...(input.endDate !== undefined ? { endDate: new Date(input.endDate) } : {}),
          ...(input.isCurrent !== undefined ? { isCurrent: input.isCurrent } : {}),
        },
      });
    });
  }

  listTerms(academicYearId?: string) {
    return this.prisma.term.findMany({
      where: {
        deletedAt: null,
        ...(academicYearId ? { academicYearId } : {}),
      },
      orderBy: { startDate: 'asc' },
      include: { academicYear: { select: { id: true, name: true } } },
    });
  }

  async createTerm(input: CreateTermInput) {
    const year = await this.prisma.academicYear.findFirst({
      where: { id: input.academicYearId, deletedAt: null },
    });
    if (!year) return null;
    return this.prisma.term.create({
      data: {
        academicYearId: input.academicYearId,
        name: input.name,
        startDate: new Date(input.startDate),
        endDate: new Date(input.endDate),
      },
    });
  }

  listGradeLevels() {
    return this.prisma.gradeLevel.findMany({
      where: { deletedAt: null },
      orderBy: { sortOrder: 'asc' },
    });
  }

  createGradeLevel(input: CreateGradeLevelInput) {
    return this.prisma.gradeLevel.create({
      data: {
        code: input.code,
        name: input.name,
        sortOrder: input.sortOrder,
      },
    });
  }

  listSubjects() {
    return this.prisma.subject.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
    });
  }

  createSubject(input: CreateSubjectInput) {
    return this.prisma.subject.create({
      data: {
        code: input.code,
        name: input.name,
        department: input.department,
        isElective: input.isElective,
      },
    });
  }

  async listClassSections(actor: RlsActorContext) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const sections = await tx.classSection.findMany({
        where: { deletedAt: null },
        include: {
          academicYear: { select: { id: true, name: true, isCurrent: true } },
          gradeLevel: { select: { id: true, code: true, name: true, sortOrder: true } },
          subjectTeachers: {
            where: { deletedAt: null },
            include: { subject: { select: { id: true, code: true, name: true } } },
          },
        },
        orderBy: [{ gradeLevel: { sortOrder: 'asc' } }, { name: 'asc' }],
      });

      const teacherIds: string[] = [];
      for (const s of sections) {
        if (s.classTeacherId) teacherIds.push(s.classTeacherId);
        for (const st of s.subjectTeachers) teacherIds.push(st.staffProfileId);
      }
      const namesMap = await this.resolveTeacherDisplayMap(tx, teacherIds);

      return sections.map((s) => ({
        id: s.id,
        academicYearId: s.academicYearId,
        gradeLevelId: s.gradeLevelId,
        name: s.name,
        capacity: s.capacity,
        roomNumber: s.roomNumber,
        classTeacherId: s.classTeacherId,
        classTeacher: s.classTeacherId ? (namesMap.get(s.classTeacherId) ?? null) : null,
        academicYear: s.academicYear,
        gradeLevel: s.gradeLevel,
        subjectTeachers: s.subjectTeachers.map((st) => ({
          id: st.id,
          subjectId: st.subjectId,
          staffProfileId: st.staffProfileId,
          subject: st.subject,
          teacher: namesMap.get(st.staffProfileId) ?? null,
        })),
      }));
    });
  }

  async createClassSection(actor: RlsActorContext, input: CreateClassSectionInput) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.classSection.create({
        data: {
          academicYearId: input.academicYearId,
          gradeLevelId: input.gradeLevelId,
          name: input.name,
          capacity: input.capacity,
          classTeacherId: input.classTeacherId ?? null,
          roomNumber: input.roomNumber ?? null,
        },
        include: {
          academicYear: { select: { id: true, name: true } },
          gradeLevel: { select: { id: true, code: true, name: true } },
        },
      });
    });
  }

  async assignClassTeacher(
    actor: RlsActorContext,
    classSectionId: string,
    classTeacherId: string | null,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const cs = await tx.classSection.findFirst({ where: { id: classSectionId, deletedAt: null } });
      if (!cs) return null;
      if (classTeacherId) {
        const staff = await tx.staffProfile.findFirst({
          where: { id: classTeacherId, deletedAt: null, status: 'ACTIVE' },
        });
        if (!staff) return { invalidTeacher: true as const };
      }
      const updated = await tx.classSection.update({
        where: { id: classSectionId },
        data: { classTeacherId },
      });
      return { updated };
    });
  }

  async assignSubjectTeacher(
    actor: RlsActorContext,
    classSectionId: string,
    subjectId: string,
    staffProfileId: string,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const [cs, subject, staff] = await Promise.all([
        tx.classSection.findFirst({ where: { id: classSectionId, deletedAt: null } }),
        tx.subject.findFirst({ where: { id: subjectId, deletedAt: null } }),
        tx.staffProfile.findFirst({
          where: { id: staffProfileId, deletedAt: null, status: 'ACTIVE' },
        }),
      ]);
      if (!cs || !subject) return null;
      if (!staff) return { invalidTeacher: true as const };

      const assignment = await tx.classSubjectTeacher.upsert({
        where: { classSectionId_subjectId: { classSectionId, subjectId } },
        update: { staffProfileId, deletedAt: null },
        create: { classSectionId, subjectId, staffProfileId },
        include: { subject: { select: { id: true, code: true, name: true } } },
      });
      return { assignment };
    });
  }

  async getScopedClassSectionIds(
    actor: RlsActorContext,
    mode: 'OWN_CHILDREN' | 'OWN',
  ): Promise<string[]> {
    return this.prisma.withRlsContext(actor, async (tx) => {
      if (mode === 'OWN') {
        const student = await tx.student.findFirst({
          where: { userId: actor.userId, deletedAt: null },
          select: {
            enrollments: {
              where: { deletedAt: null, status: 'ACTIVE' },
              select: { classSectionId: true },
            },
          },
        });
        return student?.enrollments.map((e) => e.classSectionId) ?? [];
      }

      const students = await tx.student.findMany({
        where: {
          deletedAt: null,
          guardians: {
            some: { deletedAt: null, guardian: { userId: actor.userId, deletedAt: null } },
          },
        },
        select: {
          enrollments: {
            where: { deletedAt: null, status: 'ACTIVE' },
            select: { classSectionId: true },
          },
        },
      });
      return Array.from(
        new Set(students.flatMap((s) => s.enrollments.map((e) => e.classSectionId))),
      );
    });
  }

  async listTimetableSlots(
    actor: RlsActorContext,
    query: ListTimetableQuery & { allowedClassSectionIds?: string[] },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const where: Prisma.TimetableSlotWhereInput = {
        deletedAt: null,
        ...(query.academicYearId ? { academicYearId: query.academicYearId } : {}),
        ...(query.teacherId ? { teacherId: query.teacherId } : {}),
        ...(query.dayOfWeek ? { dayOfWeek: query.dayOfWeek } : {}),
        ...(query.allowedClassSectionIds
          ? {
              classSectionId: query.classSectionId
                ? query.allowedClassSectionIds.includes(query.classSectionId)
                  ? query.classSectionId
                  : '00000000-0000-0000-0000-000000000000'
                : { in: query.allowedClassSectionIds },
            }
          : query.classSectionId
            ? { classSectionId: query.classSectionId }
            : {}),
      };

      const slots = await tx.timetableSlot.findMany({
        where,
        include: {
          academicYear: { select: { id: true, name: true } },
          classSection: {
            select: {
              id: true,
              name: true,
              gradeLevel: { select: { id: true, code: true, name: true } },
            },
          },
          subject: { select: { id: true, code: true, name: true } },
        },
        orderBy: [{ dayOfWeek: 'asc' }, { periodNumber: 'asc' }],
      });

      const namesMap = await this.resolveTeacherDisplayMap(
        tx,
        slots.map((s) => s.teacherId),
      );

      return slots.map((s) => ({
        ...s,
        teacher: namesMap.get(s.teacherId) ?? null,
      }));
    });
  }

  async createTimetableSlot(actor: RlsActorContext, input: CreateTimetableSlotInput) {
    try {
      return await this.prisma.withRlsContext(actor, async (tx) => {
        const [cs, subject, teacher] = await Promise.all([
          tx.classSection.findFirst({ where: { id: input.classSectionId, deletedAt: null } }),
          tx.subject.findFirst({ where: { id: input.subjectId, deletedAt: null } }),
          tx.staffProfile.findFirst({
            where: { id: input.teacherId, deletedAt: null, status: 'ACTIVE' },
          }),
        ]);
        if (!cs || !subject || !teacher) {
          return { invalidReference: true as const };
        }
        const academicYearId = input.academicYearId ?? cs.academicYearId;

        const [classClash, teacherClash] = await Promise.all([
          tx.timetableSlot.findFirst({
            where: {
              academicYearId,
              classSectionId: input.classSectionId,
              dayOfWeek: input.dayOfWeek,
              periodNumber: input.periodNumber,
              deletedAt: null,
            },
          }),
          tx.timetableSlot.findFirst({
            where: {
              academicYearId,
              teacherId: input.teacherId,
              dayOfWeek: input.dayOfWeek,
              periodNumber: input.periodNumber,
              deletedAt: null,
            },
          }),
        ]);

        if (classClash) {
          return { conflict: 'CLASS_SECTION_CLASH' as const };
        }
        if (teacherClash) {
          return { conflict: 'TEACHER_CLASH' as const };
        }

        const slot = await tx.timetableSlot.create({
          data: {
            academicYearId,
            classSectionId: input.classSectionId,
            subjectId: input.subjectId,
            teacherId: input.teacherId,
            dayOfWeek: input.dayOfWeek,
            periodNumber: input.periodNumber,
            startTime: input.startTime,
            endTime: input.endTime,
            roomNumber: input.roomNumber ?? cs.roomNumber ?? null,
          },
          include: {
            subject: { select: { id: true, code: true, name: true } },
            classSection: {
              select: { id: true, name: true, gradeLevel: { select: { name: true } } },
            },
          },
        });
        const namesMap = await this.resolveTeacherDisplayMap(tx, [slot.teacherId]);
        return { slot: { ...slot, teacher: namesMap.get(slot.teacherId) ?? null } };
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { conflict: 'SLOT_ALREADY_BOOKED' as const };
      }
      throw err;
    }
  }

  async updateTimetableSlot(actor: RlsActorContext, id: string, input: UpdateTimetableSlotInput) {
    try {
      return await this.prisma.withRlsContext(actor, async (tx) => {
        const existing = await tx.timetableSlot.findFirst({ where: { id, deletedAt: null } });
        if (!existing) return null;

        const nextTeacherId = input.teacherId ?? existing.teacherId;
        const nextDay = input.dayOfWeek ?? existing.dayOfWeek;
        const nextPeriod = input.periodNumber ?? existing.periodNumber;
        const nextStart = input.startTime ?? existing.startTime;
        const nextEnd = input.endTime ?? existing.endTime;
        if (nextEnd <= nextStart) {
          return { invalidTimeRange: true as const };
        }

        if (input.teacherId) {
          const teacher = await tx.staffProfile.findFirst({
            where: { id: input.teacherId, deletedAt: null, status: 'ACTIVE' },
          });
          if (!teacher) return { invalidReference: true as const };
        }

        const [classClash, teacherClash] = await Promise.all([
          tx.timetableSlot.findFirst({
            where: {
              id: { not: id },
              academicYearId: existing.academicYearId,
              classSectionId: existing.classSectionId,
              dayOfWeek: nextDay,
              periodNumber: nextPeriod,
              deletedAt: null,
            },
          }),
          tx.timetableSlot.findFirst({
            where: {
              id: { not: id },
              academicYearId: existing.academicYearId,
              teacherId: nextTeacherId,
              dayOfWeek: nextDay,
              periodNumber: nextPeriod,
              deletedAt: null,
            },
          }),
        ]);
        if (classClash) return { conflict: 'CLASS_SECTION_CLASH' as const };
        if (teacherClash) return { conflict: 'TEACHER_CLASH' as const };

        const slot = await tx.timetableSlot.update({
          where: { id },
          data: {
            ...(input.subjectId !== undefined ? { subjectId: input.subjectId } : {}),
            ...(input.teacherId !== undefined ? { teacherId: input.teacherId } : {}),
            ...(input.dayOfWeek !== undefined ? { dayOfWeek: input.dayOfWeek } : {}),
            ...(input.periodNumber !== undefined ? { periodNumber: input.periodNumber } : {}),
            ...(input.startTime !== undefined ? { startTime: input.startTime } : {}),
            ...(input.endTime !== undefined ? { endTime: input.endTime } : {}),
            ...(input.roomNumber !== undefined ? { roomNumber: input.roomNumber } : {}),
          },
          include: {
            subject: { select: { id: true, code: true, name: true } },
            classSection: {
              select: { id: true, name: true, gradeLevel: { select: { name: true } } },
            },
          },
        });
        const namesMap = await this.resolveTeacherDisplayMap(tx, [slot.teacherId]);
        return { slot: { ...slot, teacher: namesMap.get(slot.teacherId) ?? null } };
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { conflict: 'SLOT_ALREADY_BOOKED' as const };
      }
      throw err;
    }
  }

  async softDeleteTimetableSlot(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.timetableSlot.findFirst({ where: { id, deletedAt: null } });
      if (!existing) return null;
      return tx.timetableSlot.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
    });
  }
}
