import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  ERROR_CODES,
  HIGH_SENSITIVITY_RESOURCES,
  ROLE_CODES,
  SUPER_ADMIN_IMMUTABLE_GRANTS,
  type AssignUserRolesInput,
  type PaginationQuery,
  type PermissionGrant,
  type UpdateRolePermissionsInput,
} from '@sms/shared';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { AuditService } from '../audit/audit.service';
import { RolesRepository } from './roles.repository';

@Injectable()
export class RolesService {
  constructor(
    private readonly rolesRepo: RolesRepository,
    private readonly audit: AuditService,
  ) {}

  async listRoles() {
    const roles = await this.rolesRepo.findAllRolesWithPermissions();
    return roles.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      description: r.description,
      isSystem: r.isSystem,
      mfaRequired: r.mfaRequired,
      userCount: r._count.userRoles,
      grants: r.rolePermissions.map((rp) => ({
        resource: rp.permission.resource,
        action: rp.permission.action,
        scope: rp.permission.scope,
      })),
    }));
  }

  listPermissionsCatalog() {
    return this.rolesRepo.findAllPermissionsCatalog();
  }

  async updateRolePermissions(
    roleId: string,
    input: UpdateRolePermissionsInput,
    actor: AuthenticatedUser,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    const role = await this.rolesRepo.findRoleById(roleId);
    if (!role) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Role not found' });
    }

    const grants = input.grants as PermissionGrant[];
    const actorIsSuperAdmin = actor.roleCodes.includes(ROLE_CODES.SUPER_ADMIN);

    if (!actorIsSuperAdmin) {
      if (role.code === ROLE_CODES.SUPER_ADMIN) {
        await this.audit.log({
          actorUserId: actor.userId,
          actorEmail: actor.email,
          actorRole: actor.roleCodes.join(','),
          action: 'PRIVILEGE_ESCALATION_BLOCKED',
          resource: 'roles_permissions',
          resourceId: roleId,
          status: 'DENIED',
          ...meta,
          metadata: { reason: 'non_super_admin_cannot_modify_super_admin_role' },
        });
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Only Super Admin may modify the Super Admin role',
        });
      }

      const actorGrantKeys = new Set(
        actor.permissions.map((p) => `${p.resource}:${p.action}:${p.scope}`),
      );
      const exceeding = grants.filter(
        (g) => !actorGrantKeys.has(`${g.resource}:${g.action}:${g.scope}`),
      );
      if (exceeding.length > 0) {
        await this.audit.log({
          actorUserId: actor.userId,
          actorEmail: actor.email,
          actorRole: actor.roleCodes.join(','),
          action: 'PRIVILEGE_ESCALATION_BLOCKED',
          resource: 'roles_permissions',
          resourceId: roleId,
          status: 'DENIED',
          ...meta,
          metadata: { exceeding },
        });
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Cannot grant permissions you do not hold',
        });
      }
    }

    if (role.code === ROLE_CODES.SUPER_ADMIN) {
      for (const required of SUPER_ADMIN_IMMUTABLE_GRANTS) {
        const present = grants.some(
          (g) =>
            g.resource === required.resource &&
            g.action === required.action &&
            g.scope === required.scope,
        );
        if (!present) {
          await this.audit.log({
            actorUserId: actor.userId,
            actorEmail: actor.email,
            actorRole: actor.roleCodes.join(','),
            action: 'ROLE_LOCKOUT_PREVENTED',
            resource: 'roles_permissions',
            resourceId: roleId,
            status: 'DENIED',
            ...meta,
            metadata: { missingRequiredGrant: required },
          });
          throw new BadRequestException({
            code: ERROR_CODES.VALIDATION_ERROR,
            message: `Cannot remove immutable Super Admin grant ${required.resource}:${required.action} (${required.scope})`,
          });
        }
      }

      const grantedSensitive = grants.filter((g) =>
        (HIGH_SENSITIVITY_RESOURCES as readonly string[]).includes(g.resource),
      );
      if (grantedSensitive.length > 0) {
        await this.audit.log({
          actorUserId: actor.userId,
          actorEmail: actor.email,
          actorRole: actor.roleCodes.join(','),
          action: 'SUPER_ADMIN_SENSITIVE_PERMISSION_GRANTED',
          resource: 'roles_permissions',
          resourceId: roleId,
          status: 'SUCCESS',
          ...meta,
          metadata: { grantedSensitive },
        });
      }
    }

    const updated = await this.rolesRepo.replaceRolePermissions(roleId, grants);
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'ROLE_PERMISSIONS_UPDATED',
      resource: 'roles_permissions',
      resourceId: roleId,
      status: 'SUCCESS',
      ...meta,
      metadata: { roleCode: role.code, grantCount: grants.length },
    });

    return {
      id: updated.id,
      code: updated.code,
      name: updated.name,
      grants: updated.rolePermissions.map((rp) => ({
        resource: rp.permission.resource,
        action: rp.permission.action,
        scope: rp.permission.scope,
      })),
    };
  }

  async assignUserRoles(
    userId: string,
    input: AssignUserRolesInput,
    actor: AuthenticatedUser,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    if (userId === actor.userId) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PRIVILEGE_ESCALATION_BLOCKED',
        resource: 'users',
        resourceId: userId,
        status: 'DENIED',
        ...meta,
        metadata: { reason: 'self_role_assignment_blocked' },
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Users cannot modify their own assigned roles',
      });
    }

    const allRoles = await this.rolesRepo.findAllRolesWithPermissions();
    const targetRoles = allRoles.filter((r) => input.roleIds.includes(r.id));
    if (targetRoles.length !== input.roleIds.length) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'One or more roles not found' });
    }

    const actorIsSuperAdmin = actor.roleCodes.includes(ROLE_CODES.SUPER_ADMIN);
    if (!actorIsSuperAdmin) {
      const assigningSuperAdmin = targetRoles.some((r) => r.code === ROLE_CODES.SUPER_ADMIN);
      const actorGrantKeys = new Set(
        actor.permissions.map((p) => `${p.resource}:${p.action}:${p.scope}`),
      );
      const exceeds = targetRoles.some((r) =>
        r.rolePermissions.some(
          (rp) =>
            !actorGrantKeys.has(
              `${rp.permission.resource}:${rp.permission.action}:${rp.permission.scope}`,
            ),
        ),
      );
      if (assigningSuperAdmin || exceeds) {
        await this.audit.log({
          actorUserId: actor.userId,
          actorEmail: actor.email,
          actorRole: actor.roleCodes.join(','),
          action: 'PRIVILEGE_ESCALATION_BLOCKED',
          resource: 'users',
          resourceId: userId,
          status: 'DENIED',
          ...meta,
          metadata: { attemptedRoleCodes: targetRoles.map((r) => r.code) },
        });
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Cannot assign a role exceeding your own permissions',
        });
      }
    }

    const updated = await this.rolesRepo.assignUserRoles(userId, input.roleIds, actor.userId);
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'USER_ROLES_ASSIGNED',
      resource: 'users',
      resourceId: userId,
      status: 'SUCCESS',
      ...meta,
      metadata: { assignedRoles: updated.userRoles.map((ur) => ur.role.code) },
    });
    return updated;
  }

  listUsers(query?: Partial<PaginationQuery>) {
    return query ? this.rolesRepo.listUsersDirectory(query) : this.rolesRepo.listUsersDirectory();
  }
}
