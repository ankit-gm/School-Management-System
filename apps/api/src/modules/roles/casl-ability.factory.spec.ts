import { AbilityBuilder, createMongoAbility, subject } from '@casl/ability';
import { ACTIONS, DEFAULT_ROLE_DEFINITIONS, RESOURCES, ROLE_CODES } from '@sms/shared';
import { describe, expect, it } from 'vitest';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { CaslAbilityFactory, INTERNAL_MANAGE_ACTION, resolveCaslAction } from './casl-ability.factory';

const EXPLICIT_MANAGE_ALLOWLIST: Record<string, string[]> = {
  [ROLE_CODES.SUPER_ADMIN]: [
    RESOURCES.SCHOOL_SETTINGS,
    RESOURCES.USERS,
    RESOURCES.ROLES_PERMISSIONS,
    RESOURCES.ANNOUNCEMENTS,
    RESOURCES.PRIVACY_DSAR,
    RESOURCES.CONTENT,
    RESOURCES.PUBLIC_INBOX,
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
    RESOURCES.CONTENT,
    RESOURCES.PUBLIC_INBOX,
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
  [ROLE_CODES.CONTENT_EDITOR]: [],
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
    expect(ability.cannot('read', RESOURCES.STUDENTS)).toBe(true);
    expect(ability.cannot('manage', RESOURCES.ROLES_PERMISSIONS)).toBe(true);
  });

  it('ignores corrupted "all" action or "all" resource wildcard grants cleanly', () => {
    expect(resolveCaslAction(ACTIONS.MANAGE)).toBe(INTERNAL_MANAGE_ACTION);
    expect(resolveCaslAction(ACTIONS.READ)).toBe(ACTIONS.READ);

    const ability = factory.createForUser({
      userId: 'u-bad',
      email: 'bad@school.local',
      sessionId: 's1',
      roleCodes: [ROLE_CODES.TEACHER],
      permissions: [
        { resource: RESOURCES.STUDENTS, action: 'all' as never, scope: 'ALL' },
        { resource: 'all' as never, action: ACTIONS.READ, scope: 'ALL' },
        { resource: RESOURCES.ATTENDANCE, action: ACTIONS.READ, scope: 'ALL' },
      ],
      mfaVerified: true,
      tokenPurpose: 'access',
    });

    expect(ability.can('read', RESOURCES.STUDENTS)).toBe(false);
    expect(ability.can('manage', RESOURCES.STUDENTS)).toBe(false);
    expect(ability.can('read', 'all' as never)).toBe(false);
    expect(ability.can('read', RESOURCES.ATTENDANCE)).toBe(true);
  });

  it('enforces exact condition matchers for SCOPES.ALL, SCOPES.OWN, SCOPES.OWN_CLASSES, and SCOPES.OWN_CHILDREN', () => {
    const ability = factory.createForUser({
      userId: 'user-123',
      email: 'scoped@school.local',
      sessionId: 's1',
      roleCodes: [ROLE_CODES.PARENT],
      permissions: [
        { resource: RESOURCES.ANNOUNCEMENTS, action: ACTIONS.READ, scope: 'ALL' },
        { resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.READ, scope: 'OWN' },
        { resource: RESOURCES.ATTENDANCE, action: ACTIONS.READ, scope: 'OWN_CLASSES' },
        { resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.READ, scope: 'OWN_CHILDREN' },
      ],
      mfaVerified: true,
      tokenPurpose: 'access',
    });

    // ALL scope matches bare resource and arbitrary object
    expect(ability.can('read', RESOURCES.ANNOUNCEMENTS)).toBe(true);
    expect(ability.cannot('read', RESOURCES.ANNOUNCEMENTS)).toBe(false);

    // OWN scope requires matching ownerUserId
    expect(ability.can('read', subject(RESOURCES.PRIVACY_DSAR, { ownerUserId: 'user-123' }))).toBe(true);
    expect(ability.can('read', subject(RESOURCES.PRIVACY_DSAR, { ownerUserId: 'other-user' }))).toBe(false);

    // OWN_CLASSES requires matching teacherScopeUserId
    expect(ability.can('read', subject(RESOURCES.ATTENDANCE, { teacherScopeUserId: 'user-123' }))).toBe(true);
    expect(ability.can('read', subject(RESOURCES.ATTENDANCE, { teacherScopeUserId: 'other-user' }))).toBe(false);

    // OWN_CHILDREN requires matching guardianScopeUserId
    expect(ability.can('read', subject(RESOURCES.INVOICES_PAYMENTS, { guardianScopeUserId: 'user-123' }))).toBe(true);
    expect(ability.can('read', subject(RESOURCES.INVOICES_PAYMENTS, { guardianScopeUserId: 'other-user' }))).toBe(false);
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
    expect(ability.rulesFor('manage', RESOURCES.ATTENDANCE)).toHaveLength(0);
  });

  it('prevents ACTIONS.MANAGE or "all" from expanding implicitly and restricts manage to explicit allowlist', () => {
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

  it('verifies @casl/ability v7 field-level rules, Mongo query matchers, and relevantRuleFor parity', () => {
    const { can, cannot, build } = new AbilityBuilder(createMongoAbility);
    can('read', 'Student', ['firstName', 'healthAlert'], { sectionId: 'sec-5a' });
    cannot('read', 'Student', ['govIdEncrypted']);
    const fieldAbility = build();

    expect(fieldAbility.can('read', subject('Student', { sectionId: 'sec-5a' }), 'firstName')).toBe(true);
    expect(fieldAbility.can('read', subject('Student', { sectionId: 'sec-5a' }), 'govIdEncrypted')).toBe(false);
    expect(fieldAbility.can('read', subject('Student', { sectionId: 'sec-6a' }), 'firstName')).toBe(false);
    expect(fieldAbility.rulesFor('read', 'Student', 'healthAlert').length).toBeGreaterThan(0);

    // CaslAbilityFactory blocks 'all' wildcard lookups even if raw rules contain manage
    const ability = factory.createForUser(userForRole(ROLE_CODES.PRINCIPAL));
    expect(ability.can('read', 'all' as never)).toBe(false);
    expect(ability.relevantRuleFor('read' as never, RESOURCES.STUDENTS)).not.toBeNull();
  });
});
