import { subject } from '@casl/ability';
import { ACTIONS, DEFAULT_ROLE_DEFINITIONS, RESOURCES, ROLE_CODES } from '@sms/shared';
import { describe, expect, it } from 'vitest';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { CaslAbilityFactory } from './casl-ability.factory';

const EXPLICIT_MANAGE_ALLOWLIST: Record<string, string[]> = {
  [ROLE_CODES.SUPER_ADMIN]: [
    RESOURCES.SCHOOL_SETTINGS,
    RESOURCES.USERS,
    RESOURCES.ROLES_PERMISSIONS,
    RESOURCES.ANNOUNCEMENTS,
    RESOURCES.PRIVACY_DSAR,
  ],
  [ROLE_CODES.PRINCIPAL]: [
    RESOURCES.ACADEMIC_SETUP,
    RESOURCES.TIMETABLE,
    RESOURCES.ADMISSIONS,
    RESOURCES.STUDENTS,
    RESOURCES.EXAMS,
    RESOURCES.GRADES,
    RESOURCES.ANNOUNCEMENTS,
    RESOURCES.PRIVACY_DSAR,
  ],
  [ROLE_CODES.ACADEMIC_COORDINATOR]: [
    RESOURCES.ACADEMIC_SETUP,
    RESOURCES.TIMETABLE,
    RESOURCES.EXAMS,
    RESOURCES.GRADES,
  ],
  [ROLE_CODES.TEACHER]: [],
  [ROLE_CODES.ACCOUNTANT]: [RESOURCES.INVOICES_PAYMENTS],
  [ROLE_CODES.ADMISSIONS]: [RESOURCES.ADMISSIONS],
  [ROLE_CODES.LIBRARIAN]: [RESOURCES.LIBRARY_CIRCULATION],
  [ROLE_CODES.PARENT]: [],
  [ROLE_CODES.STUDENT]: [],
};

describe('CaslAbilityFactory', () => {
  const factory = new CaslAbilityFactory();

  const userForRole = (roleCode: string): AuthenticatedUser => {
    const def = DEFAULT_ROLE_DEFINITIONS.find((d) => d.code === roleCode)!;
    return {
      userId: '11111111-1111-1111-1111-111111111111',
      email: `${roleCode.toLowerCase()}@school.local`,
      sessionId: '22222222-2222-2222-2222-222222222222',
      roleCodes: [roleCode],
      permissions: def.grants,
      mfaVerified: true,
      tokenPurpose: 'access',
    };
  };

  it('denies everything when user has zero grants (deny by default)', () => {
    const ability = factory.createForUser({
      userId: 'u1',
      email: 'nobody@school.local',
      sessionId: 's1',
      roleCodes: [],
      permissions: [],
      mfaVerified: false,
      tokenPurpose: 'access',
    });
    expect(ability.can('read', RESOURCES.STUDENTS)).toBe(false);
    expect(ability.can('manage', RESOURCES.ROLES_PERMISSIONS)).toBe(false);
  });

  it('restricts SUPER_ADMIN from grades and students_sensitive by default', () => {
    const ability = factory.createForUser(userForRole(ROLE_CODES.SUPER_ADMIN));
    expect(ability.can('manage', RESOURCES.ROLES_PERMISSIONS)).toBe(true);
    expect(ability.can('manage', RESOURCES.USERS)).toBe(true);
    expect(ability.can('read', RESOURCES.AUDIT_LOGS)).toBe(true);
    expect(ability.can('read', RESOURCES.GRADES)).toBe(false);
    expect(ability.can('read', RESOURCES.STUDENTS_SENSITIVE)).toBe(false);
  });

  it('scopes TEACHER permissions to OWN_CLASSES rather than allowing other teachers classes', () => {
    const teacher = userForRole(ROLE_CODES.TEACHER);
    const ability = factory.createForUser(teacher);
    expect(ability.can('read', subject(RESOURCES.STUDENTS, { teacherScopeUserId: teacher.userId }))).toBe(true);
    expect(ability.can('read', subject(RESOURCES.STUDENTS, { teacherScopeUserId: 'other-teacher' }))).toBe(false);
    expect(ability.rulesFor('read', RESOURCES.STUDENTS_SENSITIVE)).toHaveLength(0);
  });

  it('prevents ACTIONS.MANAGE or "all" from expanding implicitly and restricts manage to explicit allowlist', () => {
    // 1. No role in DEFAULT_ROLE_DEFINITIONS may hold 'all' or unapproved ACTIONS.MANAGE grants
    for (const roleDef of DEFAULT_ROLE_DEFINITIONS) {
      const allowedManage = new Set(EXPLICIT_MANAGE_ALLOWLIST[roleDef.code] ?? []);
      for (const grant of roleDef.grants) {
        expect(grant.action as string).not.toBe('all');
        expect(grant.resource as string).not.toBe('all');
        if (grant.action === ACTIONS.MANAGE) {
          expect(
            allowedManage.has(grant.resource),
            `Role ${roleDef.code} unexpectedly holds manage on ${grant.resource}`,
          ).toBe(true);
        }
      }
    }

    // 2. CASL ability itself must not treat MANAGE as a wildcard over create/read/update/delete/approve
    const manageOnly = factory.createForUser({
      userId: 'u-adm',
      email: 'p@school.local',
      sessionId: 's1',
      roleCodes: [ROLE_CODES.PRINCIPAL],
      permissions: [{ resource: RESOURCES.ADMISSIONS, action: ACTIONS.MANAGE, scope: 'ALL' }],
      mfaVerified: true,
      tokenPurpose: 'access',
    });
    expect(manageOnly.can('manage', RESOURCES.ADMISSIONS)).toBe(true);
    expect(manageOnly.can('create', RESOURCES.ADMISSIONS)).toBe(false);
    expect(manageOnly.can('read', RESOURCES.ADMISSIONS)).toBe(false);
    expect(manageOnly.can('delete', RESOURCES.ADMISSIONS)).toBe(false);
    expect(manageOnly.can('approve', RESOURCES.ADMISSIONS)).toBe(false);
  });
});
