import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  resolvePaginationParams,
  type CreateAcademicYearInput,
  type CreateClassSectionInput,
  type CreateGradeLevelInput,
  type CreateSubjectInput,
  type CreateSubstitutionInput,
  type CreateTermInput,
  type CreateTimetableSlotInput,
  type ListTimetableQuery,
  type PaginationQuery,
  type UpdateAcademicYearInput,
  type UpdateTimetableSlotInput,
} from '@sms/shared';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class AcademicsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private async resolveTeacherDisplayMap(
    tx: Prisma.TransactionClient,
    profileIds: string[],
  ): Promise<Map<string, { id: string; displayName: string }>> {
    const unique = Array.from(new Set(profileIds.filter(Boolean)));
    const map = new Map<string, { id: string; displayName: string }>();
    if (unique.length === 0) return map;

    const rows = await tx.teacherDirectory.findMany({
      where: { id: { in: unique } },
      select: { id: true, displayName: true },
    });
    for (const row of rows) {
      map.set(row.id, row);
    }
    return map;
  }

  listAcademicYears(pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.academicYear.findMany({
      where: { deletedAt: null },
      orderBy: { startDate: 'desc' },
      skip,
      take,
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
          ...(input.isClosed !== undefined ? { isClosed: input.isClosed } : {}),
        },
      });
    });
  }

  listTerms(academicYearId?: string, pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.term.findMany({
      where: {
        deletedAt: null,
        ...(academicYearId ? { academicYearId } : {}),
      },
      orderBy: { startDate: 'asc' },
      skip,
      take,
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

  listGradeLevels(pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 100, 100);
    return this.prisma.gradeLevel.findMany({
      where: { deletedAt: null },
      orderBy: { sortOrder: 'asc' },
      skip,
      take,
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

  listSubjects(pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 100, 100);
    return this.prisma.subject.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
      skip,
      take,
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

  async listClassSections(actor: RlsActorContext, pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, async (tx) => {
      const sections = await tx.classSection.findMany({
        where: { deletedAt: null },
        skip,
        take,
        include: {
          academicYear: { select: { id: true, name: true, isCurrent: true, isClosed: true } },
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
        reassignmentRequired: s.reassignmentRequired,
        classTeacher: s.classTeacherId ? (namesMap.get(s.classTeacherId) ?? null) : null,
        academicYear: s.academicYear,
        gradeLevel: s.gradeLevel,
        subjectTeachers: s.subjectTeachers.map((st) => ({
          id: st.id,
          subjectId: st.subjectId,
          staffProfileId: st.staffProfileId,
          reassignmentRequired: st.reassignmentRequired,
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
        data: { classTeacherId, reassignmentRequired: false },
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
        update: { staffProfileId, deletedAt: null, reassignmentRequired: false },
        create: { classSectionId, subjectId, staffProfileId, reassignmentRequired: false },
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

      const { take, skip } = resolvePaginationParams(query, 100, 100);
      const slots = await tx.timetableSlot.findMany({
        where,
        skip,
        take,
        include: {
          academicYear: { select: { id: true, name: true, isClosed: true } },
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
        const academicYear = await tx.academicYear.findFirst({
          where: { id: academicYearId, deletedAt: null },
        });
        if (!academicYear) return { invalidReference: true as const };
        if (academicYear.isClosed) return { yearClosed: true as const };

        const effectiveRoom = (input.roomNumber ?? cs.roomNumber ?? '').trim() || null;

        const [classClash, teacherClash, roomClash] = await Promise.all([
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
          effectiveRoom
            ? tx.timetableSlot.findFirst({
                where: {
                  academicYearId,
                  dayOfWeek: input.dayOfWeek,
                  periodNumber: input.periodNumber,
                  roomNumber: { equals: effectiveRoom, mode: 'insensitive' },
                  deletedAt: null,
                },
              })
            : Promise.resolve(null),
        ]);

        if (classClash) return { conflict: 'CLASS_SECTION_CLASH' as const };
        if (teacherClash) return { conflict: 'TEACHER_CLASH' as const };
        if (roomClash) return { conflict: 'ROOM_CLASH' as const };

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
            roomNumber: effectiveRoom,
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
        const existing = await tx.timetableSlot.findFirst({
          where: { id, deletedAt: null },
          include: { academicYear: { select: { isClosed: true } } },
        });
        if (!existing) return null;
        if (existing.academicYear.isClosed) return { yearClosed: true as const };

        const nextTeacherId = input.teacherId ?? existing.teacherId;
        const nextDay = input.dayOfWeek ?? existing.dayOfWeek;
        const nextPeriod = input.periodNumber ?? existing.periodNumber;
        const nextStart = input.startTime ?? existing.startTime;
        const nextEnd = input.endTime ?? existing.endTime;
        const nextRoom =
          input.roomNumber !== undefined
            ? (input.roomNumber?.trim() || null)
            : (existing.roomNumber?.trim() || null);

        if (nextEnd <= nextStart) {
          return { invalidTimeRange: true as const };
        }

        if (input.teacherId) {
          const teacher = await tx.staffProfile.findFirst({
            where: { id: input.teacherId, deletedAt: null, status: 'ACTIVE' },
          });
          if (!teacher) return { invalidReference: true as const };
        }

        const [classClash, teacherClash, roomClash] = await Promise.all([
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
          nextRoom
            ? tx.timetableSlot.findFirst({
                where: {
                  id: { not: id },
                  academicYearId: existing.academicYearId,
                  dayOfWeek: nextDay,
                  periodNumber: nextPeriod,
                  roomNumber: { equals: nextRoom, mode: 'insensitive' },
                  deletedAt: null,
                },
              })
            : Promise.resolve(null),
        ]);
        if (classClash) return { conflict: 'CLASS_SECTION_CLASH' as const };
        if (teacherClash) return { conflict: 'TEACHER_CLASH' as const };
        if (roomClash) return { conflict: 'ROOM_CLASH' as const };

        const slot = await tx.timetableSlot.update({
          where: { id },
          data: {
            ...(input.subjectId !== undefined ? { subjectId: input.subjectId } : {}),
            ...(input.teacherId !== undefined ? { teacherId: input.teacherId } : {}),
            ...(input.dayOfWeek !== undefined ? { dayOfWeek: input.dayOfWeek } : {}),
            ...(input.periodNumber !== undefined ? { periodNumber: input.periodNumber } : {}),
            ...(input.startTime !== undefined ? { startTime: input.startTime } : {}),
            ...(input.endTime !== undefined ? { endTime: input.endTime } : {}),
            ...(input.roomNumber !== undefined ? { roomNumber: nextRoom } : {}),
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
      const existing = await tx.timetableSlot.findFirst({
        where: { id, deletedAt: null },
        include: { academicYear: { select: { isClosed: true } } },
      });
      if (!existing) return null;
      if (existing.academicYear.isClosed) return { yearClosed: true as const };

      const deleted = await tx.timetableSlot.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return { deleted };
    });
  }

  async listSubstitutions(
    actor: RlsActorContext,
    filters: { date?: string; allowedClassSectionIds?: string[]; page?: number; limit?: number },
  ) {
    const { take, skip } = resolvePaginationParams(filters, 50, 100);
    return this.prisma.withRlsContext(actor, async (tx) => {
      const rows = await tx.timetableSubstitution.findMany({
        where: {
          ...(filters.date ? { date: new Date(filters.date) } : {}),
          ...(filters.allowedClassSectionIds
            ? { timetableSlot: { classSectionId: { in: filters.allowedClassSectionIds } } }
            : {}),
        },
        skip,
        take,
        include: {
          timetableSlot: {
            include: {
              subject: { select: { code: true, name: true } },
              classSection: {
                select: { id: true, name: true, gradeLevel: { select: { name: true } } },
              },
            },
          },
        },
        orderBy: { date: 'desc' },
      });

      const teacherIds = rows.flatMap((r) => [r.originalTeacherId, r.substituteTeacherId]);
      const namesMap = await this.resolveTeacherDisplayMap(tx, teacherIds);

      return rows.map((r) => ({
        ...r,
        originalTeacher: namesMap.get(r.originalTeacherId) ?? null,
        substituteTeacher: namesMap.get(r.substituteTeacherId) ?? null,
      }));
    });
  }

  async createSubstitution(actor: RlsActorContext, input: CreateSubstitutionInput) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const [slot, substitute] = await Promise.all([
        tx.timetableSlot.findFirst({
          where: { id: input.timetableSlotId, deletedAt: null },
          include: { academicYear: { select: { isClosed: true } } },
        }),
        tx.staffProfile.findFirst({
          where: { id: input.substituteTeacherId, deletedAt: null, status: 'ACTIVE' },
        }),
      ]);
      if (!slot || !substitute) return { invalidReference: true as const };
      if (slot.academicYear.isClosed) return { yearClosed: true as const };
      if (slot.teacherId === input.substituteTeacherId) return { sameTeacher: true as const };

      const subDate = new Date(input.date);

      const [existingSlotSub, busyRegular, busyOtherSub] = await Promise.all([
        tx.timetableSubstitution.findFirst({
          where: { timetableSlotId: slot.id, date: subDate, status: 'ASSIGNED' },
        }),
        tx.timetableSlot.findFirst({
          where: {
            academicYearId: slot.academicYearId,
            teacherId: input.substituteTeacherId,
            dayOfWeek: slot.dayOfWeek,
            periodNumber: slot.periodNumber,
            deletedAt: null,
          },
        }),
        tx.timetableSubstitution.findFirst({
          where: {
            substituteTeacherId: input.substituteTeacherId,
            date: subDate,
            status: 'ASSIGNED',
            timetableSlot: { periodNumber: slot.periodNumber },
          },
        }),
      ]);

      if (existingSlotSub) return { conflict: 'ALREADY_SUBSTITUTED' as const };
      if (busyRegular || busyOtherSub) return { conflict: 'SUBSTITUTE_TEACHER_BUSY' as const };

      const created = await tx.timetableSubstitution.create({
        data: {
          timetableSlotId: slot.id,
          date: subDate,
          originalTeacherId: slot.teacherId,
          substituteTeacherId: input.substituteTeacherId,
          reason: input.reason,
          status: 'ASSIGNED',
          assignedById: actor.userId,
        },
      });
      const namesMap = await this.resolveTeacherDisplayMap(tx, [
        created.originalTeacherId,
        created.substituteTeacherId,
      ]);
      return {
        substitution: {
          ...created,
          originalTeacher: namesMap.get(created.originalTeacherId) ?? null,
          substituteTeacher: namesMap.get(created.substituteTeacherId) ?? null,
        },
      };
    });
  }

  async cancelSubstitution(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.timetableSubstitution.findUnique({
        where: { id },
        include: { timetableSlot: { include: { academicYear: { select: { isClosed: true } } } } },
      });
      if (!existing) return null;
      if (existing.timetableSlot.academicYear.isClosed) return { yearClosed: true as const };
      const updated = await tx.timetableSubstitution.update({
        where: { id },
        data: { status: 'CANCELLED' },
      });
      return { updated };
    });
  }
}
