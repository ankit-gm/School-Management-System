import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CreateStaffInput, ListStaffQuery, RoleCode, UpdateStaffInput } from '@sms/shared';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class StaffRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listStaff(actor: RlsActorContext, query: ListStaffQuery & { ownOnly?: boolean }) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const conditions: Prisma.StaffProfileWhereInput[] = [{ deletedAt: null }];
      if (query.ownOnly) {
        conditions.push({ userId: actor.userId });
      }
      if (query.department) {
        conditions.push({ department: { contains: query.department, mode: 'insensitive' } });
      }
      if (query.status) {
        conditions.push({ status: query.status });
      }
      if (query.search) {
        conditions.push({
          OR: [
            { employeeCode: { contains: query.search, mode: 'insensitive' } },
            { designation: { contains: query.search, mode: 'insensitive' } },
            { user: { firstName: { contains: query.search, mode: 'insensitive' } } },
            { user: { lastName: { contains: query.search, mode: 'insensitive' } } },
            { user: { email: { contains: query.search, mode: 'insensitive' } } },
          ],
        });
      }
      const where: Prisma.StaffProfileWhereInput = { AND: conditions };

      const [items, total] = await Promise.all([
        tx.staffProfile.findMany({
          where,
          skip: (query.page - 1) * query.limit,
          take: query.limit,
          orderBy: { employeeCode: 'asc' },
          include: {
            user: {
              select: {
                id: true,
                email: true,
                firstName: true,
                lastName: true,
                phone: true,
                status: true,
                userRoles: { include: { role: { select: { code: true, name: true } } } },
              },
            },
            homeroomSections: {
              where: { deletedAt: null },
              select: {
                id: true,
                name: true,
                reassignmentRequired: true,
                gradeLevel: { select: { name: true } },
              },
            },
            classSubjectAssignments: {
              where: { deletedAt: null },
              select: {
                id: true,
                reassignmentRequired: true,
                subject: { select: { code: true, name: true } },
                classSection: { select: { name: true, gradeLevel: { select: { name: true } } } },
              },
            },
          },
        }),
        tx.staffProfile.count({ where }),
      ]);

      return { items, total, page: query.page, limit: query.limit };
    });
  }

  async findByUserId(actor: RlsActorContext, userId: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.staffProfile.findFirst({
        where: { userId, deletedAt: null },
      });
    });
  }

  async findById(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.staffProfile.findFirst({
        where: { id, deletedAt: null },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              phone: true,
              status: true,
              userRoles: { include: { role: { select: { code: true, name: true } } } },
            },
          },
          homeroomSections: {
            where: { deletedAt: null },
            select: {
              id: true,
              name: true,
              reassignmentRequired: true,
              gradeLevel: { select: { name: true } },
            },
          },
          classSubjectAssignments: {
            where: { deletedAt: null },
            select: {
              id: true,
              reassignmentRequired: true,
              subject: { select: { code: true, name: true } },
              classSection: { select: { name: true, gradeLevel: { select: { name: true } } } },
            },
          },
        },
      });
    });
  }

  async createStaff(
    actor: RlsActorContext,
    data: Omit<CreateStaffInput, 'govId' | 'bankAccount' | 'monthlySalary'> & {
      sentinelPasswordHash: string;
      inviteTokenHash: string;
      inviteExpiresAt: Date;
      govIdEncrypted?: string;
      bankAccountEncrypted?: string;
      salaryEncrypted?: string;
      roleCode: RoleCode;
    },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const [existingUser, existingCode, role] = await Promise.all([
        tx.user.findUnique({ where: { email: data.email } }),
        tx.staffProfile.findUnique({ where: { employeeCode: data.employeeCode } }),
        tx.role.findFirst({ where: { code: data.roleCode, deletedAt: null } }),
      ]);

      if (existingUser) return { conflict: 'EMAIL_EXISTS' as const };
      if (existingCode) return { conflict: 'EMPLOYEE_CODE_EXISTS' as const };
      if (!role) return { missingRole: true as const };

      const user = await tx.user.create({
        data: {
          email: data.email,
          firstName: data.firstName,
          lastName: data.lastName,
          phone: data.phone ?? null,
          passwordHash: data.sentinelPasswordHash,
          mfaEnabled: false,
          status: 'ACTIVE',
        },
      });

      await tx.userRole.create({
        data: {
          userId: user.id,
          roleId: role.id,
          assignedById: actor.userId,
        },
      });

      await tx.userInviteToken.create({
        data: {
          userId: user.id,
          tokenHash: data.inviteTokenHash,
          expiresAt: data.inviteExpiresAt,
          createdById: actor.userId,
        },
      });

      const staff = await tx.staffProfile.create({
        data: {
          employeeCode: data.employeeCode,
          userId: user.id,
          department: data.department ?? null,
          designation: data.designation,
          joiningDate: new Date(data.joiningDate),
          qualification: data.qualification ?? null,
          govIdEncrypted: data.govIdEncrypted ?? null,
          bankAccountEncrypted: data.bankAccountEncrypted ?? null,
          salaryEncrypted: data.salaryEncrypted ?? null,
        },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              phone: true,
              status: true,
              userRoles: { include: { role: { select: { code: true, name: true } } } },
            },
          },
        },
      });

      // TeacherDirectory stores displayName only
      await tx.teacherDirectory.upsert({
        where: { id: staff.id },
        update: { displayName: `${staff.user.firstName} ${staff.user.lastName}` },
        create: { id: staff.id, displayName: `${staff.user.firstName} ${staff.user.lastName}` },
      });

      return { staff, mfaRequired: role.mfaRequired };
    });
  }

  async updateStaff(
    actor: RlsActorContext,
    id: string,
    data: UpdateStaffInput & {
      govIdEncrypted?: string;
      bankAccountEncrypted?: string;
      salaryEncrypted?: string;
    },
  ) {
    if (data.status === 'RESIGNED') {
      const offboard = await this.offboardStaffTx(actor, id, false);
      if (!offboard) return null;
      return offboard;
    }

    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.staffProfile.findFirst({
        where: { id, deletedAt: null },
      });
      if (!existing) return null;

      if (
        data.firstName !== undefined ||
        data.lastName !== undefined ||
        data.phone !== undefined
      ) {
        await tx.user.update({
          where: { id: existing.userId },
          data: {
            ...(data.firstName !== undefined ? { firstName: data.firstName } : {}),
            ...(data.lastName !== undefined ? { lastName: data.lastName } : {}),
            ...(data.phone !== undefined ? { phone: data.phone } : {}),
          },
        });
      }

      const updated = await tx.staffProfile.update({
        where: { id },
        data: {
          ...(data.department !== undefined ? { department: data.department } : {}),
          ...(data.designation !== undefined ? { designation: data.designation } : {}),
          ...(data.qualification !== undefined ? { qualification: data.qualification } : {}),
          ...(data.status !== undefined ? { status: data.status } : {}),
          ...(data.govIdEncrypted !== undefined ? { govIdEncrypted: data.govIdEncrypted } : {}),
          ...(data.bankAccountEncrypted !== undefined
            ? { bankAccountEncrypted: data.bankAccountEncrypted }
            : {}),
          ...(data.salaryEncrypted !== undefined ? { salaryEncrypted: data.salaryEncrypted } : {}),
        },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              phone: true,
              status: true,
              userRoles: { include: { role: { select: { code: true, name: true } } } },
            },
          },
        },
      });

      await tx.teacherDirectory.upsert({
        where: { id: updated.id },
        update: { displayName: `${updated.user.firstName} ${updated.user.lastName}` },
        create: { id: updated.id, displayName: `${updated.user.firstName} ${updated.user.lastName}` },
      });

      return { staff: updated, revokedSessionIds: [] as string[], flaggedAssignments: null };
    });
  }

  async offboardStaff(actor: RlsActorContext, id: string, softDelete: boolean) {
    return this.offboardStaffTx(actor, id, softDelete);
  }

  private async offboardStaffTx(actor: RlsActorContext, id: string, softDelete: boolean) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.staffProfile.findFirst({
        where: { id, deletedAt: null },
      });
      if (!existing) return null;

      // 1. Revoke all active DB sessions and collect session IDs for Redis immediate revocation
      const activeSessions = await tx.userSession.findMany({
        where: { userId: existing.userId, revokedAt: null },
        select: { id: true },
      });
      const revokedSessionIds = activeSessions.map((s) => s.id);

      await tx.userSession.updateMany({
        where: { userId: existing.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });

      await tx.userInviteToken.updateMany({
        where: { userId: existing.userId, usedAt: null },
        data: { usedAt: new Date() },
      });

      await tx.user.update({
        where: { id: existing.userId },
        data: { status: 'SUSPENDED' },
      });

      // 2. Flag active homeroom & subject-teacher assignments for reassignment
      const [homerooms, subjects] = await Promise.all([
        tx.classSection.findMany({
          where: { classTeacherId: id, deletedAt: null },
          select: { id: true, name: true },
        }),
        tx.classSubjectTeacher.findMany({
          where: { staffProfileId: id, deletedAt: null },
          select: { id: true, classSectionId: true, subjectId: true },
        }),
      ]);

      if (homerooms.length > 0) {
        await tx.classSection.updateMany({
          where: { id: { in: homerooms.map((h) => h.id) } },
          data: { reassignmentRequired: true },
        });
      }
      if (subjects.length > 0) {
        await tx.classSubjectTeacher.updateMany({
          where: { id: { in: subjects.map((s) => s.id) } },
          data: { reassignmentRequired: true },
        });
      }

      // 3. Remove from TeacherDirectory so inactive/offboarded staff disappear immediately
      await tx.teacherDirectory.deleteMany({ where: { id } });

      const updated = await tx.staffProfile.update({
        where: { id },
        data: {
          status: 'RESIGNED',
          ...(softDelete ? { deletedAt: new Date() } : {}),
        },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              phone: true,
              status: true,
              userRoles: { include: { role: { select: { code: true, name: true } } } },
            },
          },
        },
      });

      return {
        staff: updated,
        revokedSessionIds,
        flaggedAssignments: {
          homeroomSectionIds: homerooms.map((h) => h.id),
          subjectAssignmentIds: subjects.map((s) => s.id),
        },
      };
    });
  }
}
