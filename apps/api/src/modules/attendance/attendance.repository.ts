import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { MarkBulkAttendanceInput } from '@sms/shared';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class AttendanceRepository {
  constructor(private readonly prisma: PrismaService) {}

  async isTeacherAssignedToSection(
    actor: RlsActorContext,
    staffProfileId: string,
    classSectionId: string,
  ): Promise<boolean> {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const count = await tx.classSection.count({
        where: {
          id: classSectionId,
          deletedAt: null,
          OR: [
            { classTeacherId: staffProfileId },
            { subjectTeachers: { some: { staffProfileId, deletedAt: null } } },
          ],
        },
      });
      return count > 0;
    });
  }

  async upsertBulkAttendance(
    actor: RlsActorContext,
    input: MarkBulkAttendanceInput,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const dateObj = new Date(`${input.date}T00:00:00.000Z`);
      const periodNumber = input.periodNumber ?? 0;

      const session = await tx.attendanceSession.upsert({
        where: {
          classSectionId_date_periodNumber: {
            classSectionId: input.classSectionId,
            date: dateObj,
            periodNumber,
          },
        },
        update: {
          takenById: actor.userId,
          finalizedAt: new Date(),
        },
        create: {
          classSectionId: input.classSectionId,
          date: dateObj,
          periodNumber,
          takenById: actor.userId,
          finalizedAt: new Date(),
        },
      });

      const records = [];
      for (const entry of input.entries) {
        const record = await tx.attendanceRecord.upsert({
          where: {
            sessionId_studentId: {
              sessionId: session.id,
              studentId: entry.studentId,
            },
          },
          update: {
            status: entry.status,
            remarks: entry.remarks ?? null,
          },
          create: {
            sessionId: session.id,
            studentId: entry.studentId,
            status: entry.status,
            remarks: entry.remarks ?? null,
          },
          include: {
            student: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                guardians: {
                  where: { deletedAt: null, isPrimary: true },
                  include: { guardian: { select: { email: true, phone: true } } },
                },
              },
            },
          },
        });
        records.push(record);
      }

      return { session, records };
    });
  }

  async listAttendance(
    actor: RlsActorContext,
    params: {
      classSectionId?: string;
      studentId?: string;
      fromDate?: string;
      toDate?: string;
      scopeWhere: Prisma.AttendanceRecordWhereInput;
    },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.attendanceRecord.findMany({
        where: {
          ...params.scopeWhere,
          ...(params.studentId ? { studentId: params.studentId } : {}),
          session: {
            ...(params.classSectionId ? { classSectionId: params.classSectionId } : {}),
            ...(params.fromDate || params.toDate
              ? {
                  date: {
                    ...(params.fromDate ? { gte: new Date(`${params.fromDate}T00:00:00.000Z`) } : {}),
                    ...(params.toDate ? { lte: new Date(`${params.toDate}T00:00:00.000Z`) } : {}),
                  },
                }
              : {}),
          },
        },
        orderBy: [{ session: { date: 'desc' } }, { student: { firstName: 'asc' } }],
        take: 200,
        include: {
          session: {
            include: {
              classSection: { include: { gradeLevel: true } },
            },
          },
          student: {
            select: {
              id: true,
              admissionNumber: true,
              firstName: true,
              lastName: true,
            },
          },
        },
      });
    });
  }
}
