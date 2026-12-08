import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ACTIONS, RESOURCES, ROLE_CODES, SCOPES } from '@sms/shared';
import { describe, expect, it, vi } from 'vitest';
import type { AppEnv } from '../config/env.config';
import { CryptoService } from '../crypto/crypto.service';
import {
  ALLOW_MFA_PENDING_KEY,
  ALLOW_MFA_SETUP_KEY,
  IS_PUBLIC_KEY,
  POLICIES_KEY,
  SKIP_CSRF_KEY,
  SKIP_POLICY_KEY,
  type AuthenticatedUser,
} from '../decorators/auth.decorators';
import { CaslAbilityFactory } from '../../modules/roles/casl-ability.factory';
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME, CsrfGuard } from './csrf.guard';
import { ACCESS_COOKIE_NAME, JwtAuthGuard } from './jwt-auth.guard';
import { PoliciesGuard } from './policies.guard';

function makeContext(req: Record<string, unknown>): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

describe('Security Guards (CsrfGuard, JwtAuthGuard, PoliciesGuard)', () => {
  const envConfig = {
    get: (key: string) => {
      if (key === 'WEB_ORIGIN') return 'http://localhost:3000';
      if (key === 'CSRF_SECRET') return 'test_csrf_secret_min_32_characters_long';
      if (key === 'JWT_ACCESS_SECRET') return 'test_jwt_secret_min_32_characters_long';
      if (key === 'JWT_ISSUER') return 'sms-api';
      if (key === 'JWT_AUDIENCE') return 'sms-web';
      if (key === 'ENCRYPTION_ACTIVE_KID') return 'k1';
      if (key === 'ENCRYPTION_KEYS_JSON') return '{"k1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}';
      if (key === 'BLIND_INDEX_HMAC_SECRET') return 'test_hmac_secret';
      return '';
    },
  } as unknown as ConfigService<AppEnv, true>;

  const crypto = new CryptoService(envConfig);

  describe('CsrfGuard', () => {
    it('allows safe methods, @SkipCsrf routes, and valid double-submit origin/referer tokens', () => {
      const reflector = {
        getAllAndOverride: vi.fn().mockReturnValue(false),
      } as unknown as Reflector;
      const guard = new CsrfGuard(reflector, envConfig, crypto);

      expect(guard.canActivate(makeContext({ method: 'GET', headers: {} }))).toBe(true);

      const skipReflector = {
        getAllAndOverride: vi.fn((key: string) => key === SKIP_CSRF_KEY),
      } as unknown as Reflector;
      const skipGuard = new CsrfGuard(skipReflector, envConfig, crypto);
      expect(skipGuard.canActivate(makeContext({ method: 'POST', headers: {} }))).toBe(true);

      const token = guard.generateSignedToken();
      expect(guard.verifySignedToken('malformed')).toBe(false);
      expect(guard.verifySignedToken('.sig')).toBe(false);
      expect(
        guard.canActivate(
          makeContext({
            method: 'POST',
            headers: {
              referer: 'http://localhost:3000/en/fees',
              [CSRF_HEADER_NAME]: token,
            },
            cookies: { [CSRF_COOKIE_NAME]: token },
          }),
        ),
      ).toBe(true);
    });

    it('rejects mismatched origin, mismatched/malformed referer, and missing/invalid CSRF tokens', () => {
      const reflector = {
        getAllAndOverride: vi.fn().mockReturnValue(false),
      } as unknown as Reflector;
      const guard = new CsrfGuard(reflector, envConfig, crypto);
      const token = guard.generateSignedToken();

      expect(() =>
        guard.canActivate(
          makeContext({
            method: 'POST',
            headers: { origin: 'https://evil.example', [CSRF_HEADER_NAME]: token },
            cookies: { [CSRF_COOKIE_NAME]: token },
          }),
        ),
      ).toThrow(ForbiddenException);

      expect(() =>
        guard.canActivate(
          makeContext({
            method: 'POST',
            headers: { referer: 'https://evil.example/page', [CSRF_HEADER_NAME]: token },
            cookies: { [CSRF_COOKIE_NAME]: token },
          }),
        ),
      ).toThrow(ForbiddenException);

      expect(() =>
        guard.canActivate(
          makeContext({
            method: 'POST',
            headers: { referer: 'not-a-valid-url', [CSRF_HEADER_NAME]: token },
            cookies: { [CSRF_COOKIE_NAME]: token },
          }),
        ),
      ).toThrow(ForbiddenException);

      expect(() =>
        guard.canActivate(
          makeContext({
            method: 'POST',
            headers: { origin: 'http://localhost:3000', [CSRF_HEADER_NAME]: 'tampered.sig' },
            cookies: { [CSRF_COOKIE_NAME]: token },
          }),
        ),
      ).toThrow(ForbiddenException);
    });
  });

  describe('JwtAuthGuard', () => {
    const makeJwtGuard = (overrides?: {
      reflectorMap?: Record<string, boolean>;
      verifyResult?: unknown;
      verifyError?: Error;
      redisRevoked?: string | null;
      txUserRecord?: unknown;
    }) => {
      const reflector = {
        getAllAndOverride: vi.fn((key: string) => overrides?.reflectorMap?.[key] ?? false),
      } as unknown as Reflector;

      const jwtService = {
        verifyAsync: overrides?.verifyError
          ? vi.fn().mockRejectedValue(overrides.verifyError)
          : vi.fn().mockResolvedValue(
              overrides?.verifyResult ?? {
                sub: 'user-1',
                email: 'principal@school.local',
                sid: 'sid-1',
                mfaVerified: true,
                purpose: 'access',
              },
            ),
      } as unknown as JwtService;

      const tx = {
        $executeRaw: vi.fn().mockResolvedValue(1),
        user: {
          findFirst: vi.fn().mockResolvedValue(
            overrides && 'txUserRecord' in overrides
              ? overrides.txUserRecord
              : {
                  id: 'user-1',
                  email: 'principal@school.local',
                  userRoles: [
                    {
                      role: {
                        code: ROLE_CODES.PRINCIPAL,
                        deletedAt: null,
                        mfaRequired: true,
                        rolePermissions: [
                          {
                            permission: {
                              resource: RESOURCES.STUDENTS,
                              action: ACTIONS.READ,
                              scope: SCOPES.ALL,
                            },
                          },
                          {
                            permission: {
                              resource: RESOURCES.STUDENTS,
                              action: ACTIONS.READ,
                              scope: SCOPES.ALL,
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
          ),
        },
        staffProfile: { findFirst: vi.fn().mockResolvedValue({ id: 'staff-1' }) },
        student: { findFirst: vi.fn().mockResolvedValue(null) },
        guardian: { findFirst: vi.fn().mockResolvedValue(null) },
      };

      const prisma = {
        $transaction: vi.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      };
      const redis = {
        getClient: () => ({
          get: vi.fn().mockResolvedValue(overrides?.redisRevoked ?? null),
        }),
      };

      return new JwtAuthGuard(
        reflector,
        jwtService,
        envConfig,
        prisma as never,
        redis as never,
      );
    };

    it('handles @Public, Bearer header extraction, and populates req.user', async () => {
      const publicGuard = makeJwtGuard({ reflectorMap: { [IS_PUBLIC_KEY]: true } });
      expect(await publicGuard.canActivate(makeContext({ headers: {}, cookies: {} }))).toBe(true);

      const guard = makeJwtGuard();
      const req: { headers: Record<string, string>; cookies: Record<string, string>; user?: AuthenticatedUser } = {
        headers: { authorization: 'Bearer test-jwt-token' },
        cookies: {},
      };
      expect(await guard.canActivate(makeContext(req))).toBe(true);
      expect(req.user?.userId).toBe('user-1');
      expect(req.user?.staffProfileId).toBe('staff-1');
      expect(req.user?.permissions).toHaveLength(1);
    });

    it('rejects missing token, invalid JWT, revoked Redis session, MFA stage violations, and inactive users', async () => {
      const guardMissing = makeJwtGuard();
      await expect(
        guardMissing.canActivate(makeContext({ headers: {}, cookies: {} })),
      ).rejects.toThrow(UnauthorizedException);

      const guardInvalidJwt = makeJwtGuard({ verifyError: new Error('bad token') });
      await expect(
        guardInvalidJwt.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'bad' } }),
        ),
      ).rejects.toThrow(UnauthorizedException);

      const guardRevoked = makeJwtGuard({ redisRevoked: '1' });
      await expect(
        guardRevoked.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'tok' } }),
        ),
      ).rejects.toThrow(UnauthorizedException);

      const guardMfaSetup = makeJwtGuard({
        verifyResult: { sub: 'u', email: 'a@b', sid: 's', mfaVerified: false, purpose: 'mfa_setup' },
      });
      await expect(
        guardMfaSetup.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'tok' } }),
        ),
      ).rejects.toThrow(ForbiddenException);

      const guardMfaPending = makeJwtGuard({
        verifyResult: { sub: 'u', email: 'a@b', sid: 's', mfaVerified: false, purpose: 'mfa_pending' },
      });
      await expect(
        guardMfaPending.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'tok' } }),
        ),
      ).rejects.toThrow(ForbiddenException);

      const guardSuspended = makeJwtGuard({ txUserRecord: null });
      await expect(
        guardSuspended.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'tok' } }),
        ),
      ).rejects.toThrow(UnauthorizedException);

      const guardMfaNotVerifiedForRole = makeJwtGuard({
        reflectorMap: { [ALLOW_MFA_SETUP_KEY]: true, [ALLOW_MFA_PENDING_KEY]: true },
        verifyResult: { sub: 'user-1', email: 'p@b', sid: 's', mfaVerified: false, purpose: 'access' },
      });
      await expect(
        guardMfaNotVerifiedForRole.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'tok' } }),
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('PoliciesGuard', () => {
    const abilityFactory = new CaslAbilityFactory();

    it('allows @Public and @SkipPolicy routes', async () => {
      const guardPublic = new PoliciesGuard(
        { getAllAndOverride: vi.fn((k: string) => k === IS_PUBLIC_KEY) } as unknown as Reflector,
        abilityFactory,
      );
      expect(await guardPublic.canActivate(makeContext({}))).toBe(true);

      const guardSkip = new PoliciesGuard(
        { getAllAndOverride: vi.fn((k: string) => k === SKIP_POLICY_KEY) } as unknown as Reflector,
        abilityFactory,
      );
      expect(await guardSkip.canActivate(makeContext({}))).toBe(true);
    });

    it('fails closed when @CheckPolicies or req.user is missing, and audits sensitive denials', async () => {
      const audit = { log: vi.fn().mockResolvedValue(undefined) };

      const guardMissingPolicy = new PoliciesGuard(
        { getAllAndOverride: vi.fn().mockReturnValue(undefined) } as unknown as Reflector,
        abilityFactory,
      );
      await expect(guardMissingPolicy.canActivate(makeContext({}))).rejects.toThrow(
        ForbiddenException,
      );

      const guardMissingUser = new PoliciesGuard(
        {
          getAllAndOverride: vi.fn((k: string) =>
            k === POLICIES_KEY ? [{ resource: RESOURCES.USERS, action: ACTIONS.MANAGE }] : false,
          ),
        } as unknown as Reflector,
        abilityFactory,
      );
      await expect(guardMissingUser.canActivate(makeContext({}))).rejects.toThrow(
        ForbiddenException,
      );

      const guardDeniedSensitive = new PoliciesGuard(
        {
          getAllAndOverride: vi.fn((k: string) =>
            k === POLICIES_KEY
              ? [{ resource: RESOURCES.ROLES_PERMISSIONS, action: ACTIONS.MANAGE }]
              : false,
          ),
        } as unknown as Reflector,
        abilityFactory,
        audit as never,
      );
      await expect(
        guardDeniedSensitive.canActivate(
          makeContext({
            ip: '127.0.0.1',
            headers: { 'user-agent': 'vitest' },
            originalUrl: '/api/v1/roles',
            user: {
              userId: 't1',
              email: 'teacher@school.local',
              sessionId: 's1',
              roleCodes: [ROLE_CODES.TEACHER],
              permissions: [],
              mfaVerified: true,
              tokenPurpose: 'access',
            },
          }),
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'PRIVILEGE_ESCALATION_BLOCKED', status: 'DENIED' }),
      );
    });
  });
});
