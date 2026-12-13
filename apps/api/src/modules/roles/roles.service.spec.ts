import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  ACTIONS,
  ERROR_CODES,
  RESOURCES,
  ROLE_CODES,
  SCOPES,
  SUPER_ADMIN_IMMUTABLE_GRANTS,
} from '@sms/shared';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { RolesRepository } from './roles.repository';
import { RolesService } from './roles.service';

async function expectRolesErrorCode(
  promise: Promise<unknown>,
  Ctor: new (...args: never[]) => { getResponse: () => unknown },
  code: string,
) {
  let caught: unknown;
  try {
    await promise;
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Ctor);
  expect((caught as { getResponse: () => unknown }).getResponse()).toMatchObject({ code });
}

describe('RolesService & RolesRepository Unit Tests', () => {
  const superAdminActor: AuthenticatedUser = {
    userId: 'sa-1',
    email: 'super@school.local',
    sessionId: 's1',
    roleCodes: [ROLE_CODES.SUPER_ADMIN],
    permissions: [],
    mfaVerified: true,
    tokenPurpose: 'access',
  };

  const principalActor: AuthenticatedUser = {
    userId: 'pr-1',
    email: 'principal@school.local',
    sessionId: 's2',
    roleCodes: [ROLE_CODES.PRINCIPAL],
    permissions: [
      { resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.ALL },
      { resource: RESOURCES.ROLES_PERMISSIONS, action: ACTIONS.READ, scope: SCOPES.ALL },
    ],
    mfaVerified: true,
    tokenPurpose: 'access',
  };

  const makeService = () => {
    const rolesRepo = {
      findAllRolesWithPermissions: vi.fn(),
      findAllPermissionsCatalog: vi.fn().mockResolvedValue([{ id: 'p1', resource: RESOURCES.STUDENTS }]),
      findRoleById: vi.fn(),
      replaceRolePermissions: vi.fn(),
      assignUserRoles: vi.fn(),
      listUsersDirectory: vi.fn().mockResolvedValue([]),
    };
    const audit = { log: vi.fn().mockResolvedValue(undefined) };
    const service = new RolesService(rolesRepo as never, audit as never);
    return { service, rolesRepo, audit };
  };

  it('lists formatted roles, permission catalog, and user directory', async () => {
    const { service, rolesRepo } = makeService();
    rolesRepo.findAllRolesWithPermissions.mockResolvedValue([
      {
        id: 'r1',
        code: ROLE_CODES.TEACHER,
        name: 'Teacher',
        description: 'Teacher',
        isSystem: true,
        mfaRequired: false,
        _count: { userRoles: 5 },
        rolePermissions: [
          { permission: { resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.OWN_CLASSES } },
        ],
      },
    ]);

    const roles = await service.listRoles();
    expect(roles).toEqual([
      {
        id: 'r1',
        code: ROLE_CODES.TEACHER,
        name: 'Teacher',
        description: 'Teacher',
        isSystem: true,
        mfaRequired: false,
        userCount: 5,
        grants: [
          {
            resource: RESOURCES.STUDENTS,
            action: ACTIONS.READ,
            scope: SCOPES.OWN_CLASSES,
          },
        ],
      },
    ]);
    expect(await service.listPermissionsCatalog()).toHaveLength(1);
    expect(await service.listUsers()).toEqual([]);
  });

  it('blocks privilege escalation, non-super-admin super-admin edits, and immutable grant removal', async () => {
    const { service, rolesRepo, audit } = makeService();
    const meta = { requestId: 'req-r1' };

    rolesRepo.findRoleById.mockResolvedValueOnce(null);
    await expectRolesErrorCode(
      service.updateRolePermissions('missing', { grants: [] }, superAdminActor, meta),
      NotFoundException,
      ERROR_CODES.NOT_FOUND,
    );

    rolesRepo.findRoleById.mockResolvedValueOnce({ id: 'r-sa', code: ROLE_CODES.SUPER_ADMIN });
    await expectRolesErrorCode(
      service.updateRolePermissions('r-sa', { grants: [] }, principalActor, meta),
      ForbiddenException,
      ERROR_CODES.FORBIDDEN,
    );

    rolesRepo.findRoleById.mockResolvedValueOnce({ id: 'r-t', code: ROLE_CODES.TEACHER });
    await expectRolesErrorCode(
      service.updateRolePermissions(
        'r-t',
        { grants: [{ resource: RESOURCES.GRADES, action: ACTIONS.MANAGE, scope: SCOPES.ALL }] },
        principalActor,
        meta,
      ),
      ForbiddenException,
      ERROR_CODES.FORBIDDEN,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: principalActor.userId,
        action: 'PRIVILEGE_ESCALATION_BLOCKED',
        resource: 'roles_permissions',
        resourceId: 'r-t',
        status: 'DENIED',
        requestId: 'req-r1',
        metadata: {
          exceeding: [{ resource: RESOURCES.GRADES, action: ACTIONS.MANAGE, scope: SCOPES.ALL }],
        },
      }),
    );

    // Non-super-admin successfully granting a subset of their own exact grants
    rolesRepo.findRoleById.mockResolvedValueOnce({ id: 'r-t', code: ROLE_CODES.TEACHER });
    rolesRepo.replaceRolePermissions.mockResolvedValueOnce({
      id: 'r-t',
      code: ROLE_CODES.TEACHER,
      name: 'Teacher',
      rolePermissions: [
        { permission: { resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.ALL } },
      ],
    });
    const principalUpdated = await service.updateRolePermissions(
      'r-t',
      { grants: [{ resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.ALL }] },
      principalActor,
      meta,
    );
    expect(principalUpdated).toEqual({
      id: 'r-t',
      code: ROLE_CODES.TEACHER,
      name: 'Teacher',
      grants: [{ resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.ALL }],
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ROLE_PERMISSIONS_UPDATED',
        resourceId: 'r-t',
        metadata: { roleCode: ROLE_CODES.TEACHER, grantCount: 1 },
      }),
    );

    rolesRepo.findRoleById.mockResolvedValueOnce({ id: 'r-sa', code: ROLE_CODES.SUPER_ADMIN });
    await expectRolesErrorCode(
      service.updateRolePermissions('r-sa', { grants: [] }, superAdminActor, meta),
      BadRequestException,
      ERROR_CODES.VALIDATION_ERROR,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ROLE_LOCKOUT_PREVENTED',
        status: 'DENIED',
        metadata: { missingRequiredGrant: SUPER_ADMIN_IMMUTABLE_GRANTS[0] },
      }),
    );

    // Partial immutable grants check (matching resource+action but wrong scope must fail!)
    const partialWrongScope = [
      ...SUPER_ADMIN_IMMUTABLE_GRANTS.slice(0, -1),
      {
        ...SUPER_ADMIN_IMMUTABLE_GRANTS[SUPER_ADMIN_IMMUTABLE_GRANTS.length - 1]!,
        scope: SCOPES.OWN,
      },
    ];
    rolesRepo.findRoleById.mockResolvedValueOnce({ id: 'r-sa', code: ROLE_CODES.SUPER_ADMIN });
    await expectRolesErrorCode(
      service.updateRolePermissions('r-sa', { grants: partialWrongScope }, superAdminActor, meta),
      BadRequestException,
      ERROR_CODES.VALIDATION_ERROR,
    );

    // Super admin with immutable grants ONLY (no sensitive grants): SENSITIVE audit log must NOT fire
    audit.log.mockClear();
    rolesRepo.findRoleById.mockResolvedValueOnce({ id: 'r-sa', code: ROLE_CODES.SUPER_ADMIN });
    rolesRepo.replaceRolePermissions.mockResolvedValueOnce({
      id: 'r-sa',
      code: ROLE_CODES.SUPER_ADMIN,
      name: 'Super Admin',
      rolePermissions: SUPER_ADMIN_IMMUTABLE_GRANTS.map((g) => ({ permission: g })),
    });
    await service.updateRolePermissions(
      'r-sa',
      { grants: [...SUPER_ADMIN_IMMUTABLE_GRANTS] },
      superAdminActor,
      meta,
    );
    expect(audit.log).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SUPER_ADMIN_SENSITIVE_PERMISSION_GRANTED' }),
    );

    const grantsWithSensitive = [
      ...SUPER_ADMIN_IMMUTABLE_GRANTS,
      { resource: RESOURCES.GRADES, action: ACTIONS.READ, scope: SCOPES.ALL },
    ];
    rolesRepo.findRoleById.mockResolvedValueOnce({ id: 'r-sa', code: ROLE_CODES.SUPER_ADMIN });
    rolesRepo.replaceRolePermissions.mockResolvedValueOnce({
      id: 'r-sa',
      code: ROLE_CODES.SUPER_ADMIN,
      name: 'Super Admin',
      rolePermissions: grantsWithSensitive.map((g) => ({ permission: g })),
    });
    const updated = await service.updateRolePermissions(
      'r-sa',
      { grants: grantsWithSensitive },
      superAdminActor,
      meta,
    );
    expect(updated.grants).toHaveLength(grantsWithSensitive.length);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'SUPER_ADMIN_SENSITIVE_PERMISSION_GRANTED',
        resource: 'roles_permissions',
        resourceId: 'r-sa',
        status: 'SUCCESS',
        metadata: { grantedSensitive: [{ resource: RESOURCES.GRADES, action: ACTIONS.READ, scope: SCOPES.ALL }] },
      }),
    );
  });

  it('prevents self-role assignment and non-super-admin over-assignment, allowing authorized assignment', async () => {
    const { service, rolesRepo, audit } = makeService();
    const meta = { requestId: 'req-a1' };

    await expectRolesErrorCode(
      service.assignUserRoles(principalActor.userId, { roleIds: ['r1'] }, principalActor, meta),
      ForbiddenException,
      ERROR_CODES.FORBIDDEN,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'PRIVILEGE_ESCALATION_BLOCKED',
        metadata: { reason: 'self_role_assignment_blocked' },
      }),
    );

    rolesRepo.findAllRolesWithPermissions.mockResolvedValueOnce([]);
    await expectRolesErrorCode(
      service.assignUserRoles('other-user', { roleIds: ['missing'] }, superAdminActor, meta),
      NotFoundException,
      ERROR_CODES.NOT_FOUND,
    );

    rolesRepo.findAllRolesWithPermissions.mockResolvedValueOnce([
      { id: 'r-sa', code: ROLE_CODES.SUPER_ADMIN, rolePermissions: [] },
      {
        id: 'r-t',
        code: ROLE_CODES.TEACHER,
        rolePermissions: [
          { permission: { resource: RESOURCES.EXAMS, action: ACTIONS.MANAGE, scope: SCOPES.OWN_CLASSES } },
        ],
      },
    ]);
    await expectRolesErrorCode(
      service.assignUserRoles('other-user', { roleIds: ['r-sa'] }, principalActor, meta),
      ForbiddenException,
      ERROR_CODES.FORBIDDEN,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'PRIVILEGE_ESCALATION_BLOCKED',
        metadata: { attemptedRoleCodes: [ROLE_CODES.SUPER_ADMIN] },
      }),
    );

    rolesRepo.findAllRolesWithPermissions.mockResolvedValueOnce([
      {
        id: 'r-t',
        code: ROLE_CODES.TEACHER,
        rolePermissions: [
          { permission: { resource: RESOURCES.EXAMS, action: ACTIONS.MANAGE, scope: SCOPES.OWN_CLASSES } },
        ],
      },
    ]);
    await expectRolesErrorCode(
      service.assignUserRoles('other-user', { roleIds: ['r-t'] }, principalActor, meta),
      ForbiddenException,
      ERROR_CODES.FORBIDDEN,
    );

    // Partial exceeds check: 2 roles (one within scope, one exceeding) and mixed grants
    rolesRepo.findAllRolesWithPermissions.mockResolvedValueOnce([
      {
        id: 'r-ok',
        code: 'VIEWER',
        rolePermissions: [
          { permission: { resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.ALL } },
        ],
      },
      {
        id: 'r-t',
        code: ROLE_CODES.TEACHER,
        rolePermissions: [
          { permission: { resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.ALL } },
          { permission: { resource: RESOURCES.EXAMS, action: ACTIONS.MANAGE, scope: SCOPES.OWN_CLASSES } },
        ],
      },
    ]);
    await expectRolesErrorCode(
      service.assignUserRoles('other-user', { roleIds: ['r-ok', 'r-t'] }, principalActor, meta),
      ForbiddenException,
      ERROR_CODES.FORBIDDEN,
    );

    rolesRepo.findAllRolesWithPermissions.mockResolvedValueOnce([
      {
        id: 'r-viewer',
        code: 'VIEWER',
        rolePermissions: [
          { permission: { resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.ALL } },
        ],
      },
    ]);
    rolesRepo.assignUserRoles.mockResolvedValueOnce({
      id: 'other-user',
      userRoles: [{ role: { code: 'VIEWER' } }],
    });
    const assignedWithinScope = await service.assignUserRoles(
      'other-user',
      { roleIds: ['r-viewer'] },
      principalActor,
      meta,
    );
    expect(assignedWithinScope.userRoles).toHaveLength(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'USER_ROLES_ASSIGNED',
        resource: 'users',
        resourceId: 'other-user',
        status: 'SUCCESS',
        metadata: { assignedRoles: ['VIEWER'] },
      }),
    );

    rolesRepo.findAllRolesWithPermissions.mockResolvedValueOnce([
      { id: 'r-t', code: ROLE_CODES.TEACHER, rolePermissions: [] },
    ]);
    rolesRepo.assignUserRoles.mockResolvedValueOnce({
      id: 'other-user',
      userRoles: [{ role: { code: ROLE_CODES.TEACHER } }],
    });
    const assigned = await service.assignUserRoles(
      'other-user',
      { roleIds: ['r-t'] },
      superAdminActor,
      meta,
    );
    expect(assigned.userRoles).toHaveLength(1);
  });

  it('exercises RolesRepository transaction helpers cleanly', async () => {
    const tx = {
      rolePermission: { deleteMany: vi.fn(), create: vi.fn() },
      permission: { upsert: vi.fn().mockResolvedValue({ id: 'perm-1' }) },
      role: { findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'r1', rolePermissions: [] }) },
      userRole: { deleteMany: vi.fn(), createMany: vi.fn() },
      user: { findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'u1', userRoles: [] }) },
    };
    const prisma = {
      role: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
      permission: { findMany: vi.fn().mockResolvedValue([]) },
      user: { findMany: vi.fn().mockResolvedValue([]) },
      $transaction: vi.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };

    const repo = new RolesRepository(prisma as never);
    await repo.findAllRolesWithPermissions();
    await repo.findAllPermissionsCatalog();
    await repo.findRoleById('r1');
    await repo.listUsersDirectory();
    await repo.replaceRolePermissions('r1', [
      { resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.ALL },
    ]);
    await repo.assignUserRoles('u1', ['r1'], 'sa-1');

    expect(tx.rolePermission.deleteMany).toHaveBeenCalledWith({ where: { roleId: 'r1' } });
    expect(tx.userRole.createMany).toHaveBeenCalledWith({
      data: [{ userId: 'u1', roleId: 'r1', assignedById: 'sa-1' }],
    });
  });
});
