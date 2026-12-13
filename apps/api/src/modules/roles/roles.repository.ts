import { Injectable } from '@nestjs/common';
import { resolvePaginationParams, type PaginationQuery, type PermissionGrant } from '@sms/shared';
import { PrismaService } from '../../common/prisma/prisma.service';

@Injectable()
export class RolesRepository {
  constructor(private readonly prisma: PrismaService) {}

  findAllRolesWithPermissions() {
    return this.prisma.role.findMany({
      where: { deletedAt: null },
      orderBy: { code: 'asc' },
      take: 50,
      include: {
        rolePermissions: {
          include: { permission: true },
        },
        _count: { select: { userRoles: true } },
      },
    });
  }

  findAllPermissionsCatalog() {
    return this.prisma.permission.findMany({
      orderBy: [{ resource: 'asc' }, { action: 'asc' }, { scope: 'asc' }],
      take: 500,
    });
  }

  findRoleById(id: string) {
    return this.prisma.role.findFirst({
      where: { id, deletedAt: null },
      include: {
        rolePermissions: { include: { permission: true } },
      },
    });
  }

  async replaceRolePermissions(roleId: string, grants: PermissionGrant[]) {
    return this.prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId } });

      for (const grant of grants) {
        const perm = await tx.permission.upsert({
          where: {
            resource_action_scope: {
              resource: grant.resource,
              action: grant.action,
              scope: grant.scope,
            },
          },
          update: {},
          create: {
            resource: grant.resource,
            action: grant.action,
            scope: grant.scope,
          },
        });
        await tx.rolePermission.create({
          data: { roleId, permissionId: perm.id },
        });
      }

      return tx.role.findUniqueOrThrow({
        where: { id: roleId },
        include: {
          rolePermissions: { include: { permission: true } },
        },
      });
    });
  }

  async assignUserRoles(userId: string, roleIds: string[], assignedById: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId } });
      await tx.userRole.createMany({
        data: roleIds.map((roleId) => ({ userId, roleId, assignedById })),
      });
      return tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          userRoles: { include: { role: true } },
        },
      });
    });
  }

  listUsersDirectory(pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.user.findMany({
      where: { deletedAt: null },
      orderBy: { email: 'asc' },
      skip,
      take,
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        status: true,
        mfaEnabled: true,
        lastLoginAt: true,
        userRoles: {
          include: {
            role: { select: { id: true, code: true, name: true, mfaRequired: true } },
          },
        },
      },
    });
  }
}
