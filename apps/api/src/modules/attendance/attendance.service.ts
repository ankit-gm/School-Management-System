import { InjectQueue } from '@nestjs/bullmq';
import { ForbiddenException, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ACTIONS,
  ERROR_CODES,
  RESOURCES,
  SCOPES,
  type ListAttendanceQuery,
  type MarkBulkAttendanceInput,
  type Scope,
} from '@sms/shared';
import type { Queue } from 'bullmq';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { AuditService } from '../audit/audit.service';
import { AttendanceRepository } from './attendance.repository';

@Injectable()
export class AttendanceService {
  constructor(
    private readonly attendanceRepo: AttendanceRepository,
    private readonly audit: AuditService,
    @InjectQueue('notifications') private readonly notificationsQueue: Queue,
  ) {}

  async markBulkAttendance(
    actor: AuthenticatedUser,
    input: MarkBulkAttendanceInput,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    const scope = this.resolveScope(actor, ACTIONS.CREATE);
    if (scope === SCOPES.OWN_CLASSES) {
      if (!actor.staffProfileId) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Teacher staff profile is required to mark attendance',
        });
      }
      const assigned = await this.attendanceRepo.isTeacherAssignedToSection(
        { userId: actor.userId, roleCodes: actor.roleCodes },
        actor.staffProfileId,
        input.classSectionId,
      );
      if (!assigned) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'You are not assigned to this class section',
        });
      }
    }

    const { session, records } = await this.attendanceRepo.upsertBulkAttendance(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input,
    );

    const absentRecords = records.filter((r) => r.status === 'ABSENT');
    if (absentRecords.length > 0) {
      await Promise.allSettled(
        absentRecords.map((rec) =>
          this.notificationsQueue.add('attendance-absent-alert', {
            studentId: rec.student.id,
            studentName: `${rec.student.firstName} ${rec.student.lastName}`,
            date: input.date,
            guardianContacts: rec.student.guardians.map((g) => g.guardian),
          }),
        ),
      );
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'ATTENDANCE_MARKED',
      resource: RESOURCES.ATTENDANCE,
      resourceId: session.id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        classSectionId: input.classSectionId,
        date: input.date,
        count: records.length,
        absentCount: absentRecords.length,
      },
    });

    return {
      sessionId: session.id,
      date: input.date,
      periodNumber: session.periodNumber,
      markedCount: records.length,
      absentAlertsQueued: absentRecords.length,
    };
  }

  async listAttendance(actor: AuthenticatedUser, query: ListAttendanceQuery) {
    const scope = this.resolveScope(actor, ACTIONS.READ);
    const scopeWhere = this.buildScopeWhere(actor, scope);
    return this.attendanceRepo.listAttendance(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      { ...query, scopeWhere },
    );
  }

  private resolveScope(actor: AuthenticatedUser, action: string): Scope {
    const matching = actor.permissions.filter(
      (p) => p.resource === RESOURCES.ATTENDANCE && p.action === action,
    );
    if (matching.length === 0) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: `Missing permission attendance:${action}`,
      });
    }
    if (matching.some((m) => m.scope === SCOPES.ALL)) return SCOPES.ALL;
    if (matching.some((m) => m.scope === SCOPES.OWN_CLASSES)) return SCOPES.OWN_CLASSES;
    if (matching.some((m) => m.scope === SCOPES.OWN_CHILDREN)) return SCOPES.OWN_CHILDREN;
    return SCOPES.OWN;
  }

  private buildScopeWhere(actor: AuthenticatedUser, scope: Scope): Prisma.AttendanceRecordWhereInput {
    switch (scope) {
      case SCOPES.ALL:
        return {};
      case SCOPES.OWN_CLASSES:
        return {
          session: {
            classSection: {
              OR: [
                { classTeacherId: actor.staffProfileId ?? '__none__' },
                {
                  subjectTeachers: {
                    some: { staffProfileId: actor.staffProfileId ?? '__none__', deletedAt: null },
                  },
                },
              ],
            },
          },
        };
      case SCOPES.OWN_CHILDREN:
        return {
          student: {
            guardians: {
              some: {
                deletedAt: null,
                guardian: { userId: actor.userId },
              },
            },
          },
        };
      case SCOPES.OWN:
        return {
          student: { userId: actor.userId },
        };
    }
  }
}
