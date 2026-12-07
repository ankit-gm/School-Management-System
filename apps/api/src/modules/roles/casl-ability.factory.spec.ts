import { subject } from '@casl/ability';
import { DEFAULT_ROLE_DEFINITIONS, RESOURCES, ROLE_CODES } from '@sms/shared';
import { describe, expect, it } from 'vitest';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { CaslAbilityFactory } from './casl-ability.factory';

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
});
