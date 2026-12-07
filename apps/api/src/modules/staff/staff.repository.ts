import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CreateStaffInput, ListStaffQuery, RoleCode, UpdateStaffInput } from '@sms/shared';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class StaffRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listStaff(
    actor: RlsActorContext,
    query: ListStaffQuery & { ownOnly?: boolean },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const where: Prisma.StaffProfileWhereInput = {
        deletedAt: null,
        ...(query.ownOnly ? { userId: actor.userId } : {}),
        ...(query.department
          ? { department: { contains: query.department, mode: 'insensitive' } }
          : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.search
          ? {
              OR: [
                { employeeCode: { contains: query.search, mode: 'insensitive' } },
                { designation: { contains: query.search, mode: 'insensitive' } },
                { user: { firstName: { contains: query.search, mode: 'insensitive' } } },
                { user: { lastName: { contains: query.search, mode: 'insensitive' } } },
                { user: { email: { contains: query.search, mode: 'insensitive' } } },
              ],
            }
          : {}),
      };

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
              select: { id: true, name: true, gradeLevel: { select: { name: true } } },
            },
            classSubjectAssignments: {
              where: { deletedAt: null },
              select: {
                id: true,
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
            select: { id: true, name: true, gradeLevel: { select: { name: true } } },
          },
          classSubjectAssignments: {
            where: { deletedAt: null },
            select: {
              id: true,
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
    data: Omit<CreateStaffInput, 'password' | 'govId' | 'bankAccount' | 'monthlySalary'> & {
      passwordHash: string;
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
          passwordHash: data.passwordHash,
          mfaEnabled: false,
        },
      });

      await tx.userRole.create({
        data: {
          userId: user.id,
          roleId: role.id,
          assignedById: actor.userId,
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

      await tx.teacherDirectory.upsert({
        where: { id: staff.id },
        update: {
          employeeCode: staff.employeeCode,
          displayName: `${staff.user.firstName} ${staff.user.lastName}`,
        },
        create: {
          id: staff.id,
          employeeCode: staff.employeeCode,
          displayName: `${staff.user.firstName} ${staff.user.lastName}`,
        },
      });

      return { staff };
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

      if (data.status === 'RESIGNED') {
        await tx.userSession.updateMany({
          where: { userId: existing.userId, revokedAt: null },
          data: { revokedAt: new Date() },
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
        update: {
          employeeCode: updated.employeeCode,
          displayName: `${updated.user.firstName} ${updated.user.lastName}`,
        },
        create: {
          id: updated.id,
          employeeCode: updated.employeeCode,
          displayName: `${updated.user.firstName} ${updated.user.lastName}`,
        },
      });

      return updated;
    });
  }

  async softDeleteStaff(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.staffProfile.findFirst({
        where: { id, deletedAt: null },
      });
      if (!existing) return null;

      await tx.user.update({
        where: { id: existing.userId },
        data: { status: 'SUSPENDED' },
      });
      await tx.userSession.updateMany({
        where: { userId: existing.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });

      await tx.teacherDirectory.deleteMany({ where: { id } });

      return tx.staffProfile.update({
        where: { id },
        data: { deletedAt: new Date(), status: 'RESIGNED' },
      });
    });
  }
}
