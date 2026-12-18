import { ACTIONS, RESOURCES, SCOPES } from '@sms/shared';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, apiFetch, hasPermission } from './api-client';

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

  it('captures Retry-After seconds on HTTP 429 busy responses in ApiError', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: 'THROTTLED', message: 'Too Many Requests' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '45' },
      }),
    ) as unknown as typeof fetch;

    try {
      let caught: unknown;
      try {
        await apiFetch('/auth/login', {
          method: 'POST',
          headers: { 'X-CSRF-Token': 'test-csrf' },
          body: JSON.stringify({ email: 'a@b.c', password: 'x' }),
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ApiError);
      expect((caught as ApiError).statusCode).toBe(429);
      expect((caught as ApiError).retryAfterSeconds).toBe(45);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
