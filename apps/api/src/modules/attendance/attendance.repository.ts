import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { resolvePaginationParams, type ListAttendanceQuery, type MarkBulkAttendanceInput } from '@sms/shared';
import { randomUUID } from 'crypto';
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

      const rowsToUpsert = input.entries.map((entry) => ({
        id: randomUUID(),
        studentId: entry.studentId,
        status: entry.status,
        remarks: entry.remarks ?? null,
      }));

      if (rowsToUpsert.length > 0) {
        await tx.$executeRaw`
          INSERT INTO attendance_records ("id", "sessionId", "studentId", "status", "remarks", "createdAt", "updatedAt")
          VALUES ${Prisma.join(
            rowsToUpsert.map(
              (r) =>
                Prisma.sql`(${r.id}, ${session.id}, ${r.studentId}, ${r.status}::"AttendanceStatus", ${r.remarks}, NOW(), NOW())`,
            ),
          )}
          ON CONFLICT ("sessionId", "studentId")
          DO UPDATE SET
            "status" = EXCLUDED."status",
            "remarks" = EXCLUDED."remarks",
            "updatedAt" = NOW()
        `;
      }

      const absentStudentIds = rowsToUpsert.filter((r) => r.status === 'ABSENT').map((r) => r.studentId);
      const absentRecords =
        absentStudentIds.length === 0
          ? []
          : await tx.attendanceRecord.findMany({
              where: {
                sessionId: session.id,
                studentId: { in: absentStudentIds },
                status: 'ABSENT',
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

      return { session, markedCount: rowsToUpsert.length, absentRecords };
    });
  }

  async listAttendance(
    actor: RlsActorContext,
    params: Partial<ListAttendanceQuery> & {
      scopeWhere: Prisma.AttendanceRecordWhereInput;
    },
  ) {
    const { take, skip } = resolvePaginationParams(params, 50, 100);
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.attendanceRecord.findMany({
        where: {
          AND: [
            params.scopeWhere,
            {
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
          ],
        },
        orderBy: [{ session: { date: 'desc' } }, { student: { firstName: 'asc' } }],
        skip,
        take,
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
