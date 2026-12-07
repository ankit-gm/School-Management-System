import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  ERROR_CODES,
  HIGH_SENSITIVITY_RESOURCES,
  ROLE_CODES,
  SUPER_ADMIN_IMMUTABLE_GRANTS,
  type AssignUserRolesInput,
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

    if (role.code === ROLE_CODES.SUPER_ADMIN) {
      for (const required of SUPER_ADMIN_IMMUTABLE_GRANTS) {
        const present = grants.some(
          (g) =>
            g.resource === required.resource &&
            g.action === required.action &&
            g.scope === required.scope,
        );
        if (!present) {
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

  listUsers() {
    return this.rolesRepo.listUsersDirectory();
  }
}
