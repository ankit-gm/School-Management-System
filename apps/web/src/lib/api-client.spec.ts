import { ACTIONS, RESOURCES, SCOPES } from '@sms/shared';
import { describe, expect, it } from 'vitest';
import { hasPermission } from './api-client';

describe('hasPermission', () => {
  it('denies when permissions list is empty or undefined', () => {
    expect(hasPermission(undefined, RESOURCES.STUDENTS, ACTIONS.READ)).toBe(false);
    expect(hasPermission([], RESOURCES.STUDENTS, ACTIONS.READ)).toBe(false);
  });

  it('matches exact resource and action grants', () => {
    const grants = [{ resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.OWN_CLASSES }];
    expect(hasPermission(grants, RESOURCES.STUDENTS, ACTIONS.READ)).toBe(true);
    expect(hasPermission(grants, RESOURCES.STUDENTS_SENSITIVE, ACTIONS.READ)).toBe(false);
  });
});
