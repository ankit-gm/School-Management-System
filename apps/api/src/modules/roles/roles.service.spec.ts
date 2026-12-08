import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  ACTIONS,
  RESOURCES,
  ROLE_CODES,
  SCOPES,
  SUPER_ADMIN_IMMUTABLE_GRANTS,
} from '@sms/shared';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { RolesRepository } from './roles.repository';
import { RolesService } from './roles.service';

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
    expect(roles[0]).toMatchObject({ code: ROLE_CODES.TEACHER, userCount: 5 });
    expect(await service.listPermissionsCatalog()).toHaveLength(1);
    expect(await service.listUsers()).toEqual([]);
  });

  it('blocks privilege escalation, non-super-admin super-admin edits, and immutable grant removal', async () => {
    const { service, rolesRepo, audit } = makeService();

    rolesRepo.findRoleById.mockResolvedValueOnce(null);
    await expect(
      service.updateRolePermissions('missing', { grants: [] }, superAdminActor, {}),
    ).rejects.toThrow(NotFoundException);

    rolesRepo.findRoleById.mockResolvedValueOnce({ id: 'r-sa', code: ROLE_CODES.SUPER_ADMIN });
    await expect(
      service.updateRolePermissions('r-sa', { grants: [] }, principalActor, {}),
    ).rejects.toThrow(ForbiddenException);

    rolesRepo.findRoleById.mockResolvedValueOnce({ id: 'r-t', code: ROLE_CODES.TEACHER });
    await expect(
      service.updateRolePermissions(
        'r-t',
        { grants: [{ resource: RESOURCES.GRADES, action: ACTIONS.MANAGE, scope: SCOPES.ALL }] },
        principalActor,
        {},
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'PRIVILEGE_ESCALATION_BLOCKED' }));

    rolesRepo.findRoleById.mockResolvedValueOnce({ id: 'r-sa', code: ROLE_CODES.SUPER_ADMIN });
    await expect(
      service.updateRolePermissions('r-sa', { grants: [] }, superAdminActor, {}),
    ).rejects.toThrow(BadRequestException);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'ROLE_LOCKOUT_PREVENTED' }));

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
      {},
    );
    expect(updated.grants).toHaveLength(grantsWithSensitive.length);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SUPER_ADMIN_SENSITIVE_PERMISSION_GRANTED' }),
    );
  });

  it('prevents self-role assignment and non-super-admin over-assignment, allowing authorized assignment', async () => {
    const { service, rolesRepo } = makeService();

    await expect(
      service.assignUserRoles(principalActor.userId, { roleIds: ['r1'] }, principalActor, {}),
    ).rejects.toThrow(ForbiddenException);

    rolesRepo.findAllRolesWithPermissions.mockResolvedValueOnce([]);
    await expect(
      service.assignUserRoles('other-user', { roleIds: ['missing'] }, superAdminActor, {}),
    ).rejects.toThrow(NotFoundException);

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
    await expect(
      service.assignUserRoles('other-user', { roleIds: ['r-sa'] }, principalActor, {}),
    ).rejects.toThrow(ForbiddenException);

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
      {},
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
