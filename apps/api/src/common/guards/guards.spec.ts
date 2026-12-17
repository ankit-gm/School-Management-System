import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ACTIONS, ERROR_CODES, RESOURCES, ROLE_CODES, SCOPES } from '@sms/shared';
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

async function expectHttpErrorCode(
  promiseOrFn: Promise<unknown> | (() => unknown),
  ExceptionCtor: new (...args: never[]) => { getResponse: () => unknown },
  expectedCode: string,
) {
  let caught: unknown;
  try {
    if (typeof promiseOrFn === 'function') {
      await promiseOrFn();
    } else {
      await promiseOrFn;
    }
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ExceptionCtor);
  expect((caught as { getResponse: () => unknown }).getResponse()).toMatchObject({
    code: expectedCode,
  });
}

describe('Security Guards (CsrfGuard, JwtAuthGuard, PoliciesGuard)', () => {
  const configGetImpl = (key: string) => {
    if (key === 'WEB_ORIGIN') return 'http://localhost:3000';
    if (key === 'CSRF_SECRET') return 'c'.repeat(36);
    if (key === 'JWT_ACCESS_SECRET') return 'j'.repeat(36);
    if (key === 'JWT_ISSUER') return 'sms-api';
    if (key === 'JWT_AUDIENCE') return 'sms-web';
    if (key === 'ENCRYPTION_ACTIVE_KID') return 'k1';
    if (key === 'ENCRYPTION_KEYS_JSON') return '{"k1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}';
    if (key === 'BLIND_INDEX_HMAC_SECRET') return 'test_hmac_secret';
    return '';
  };
  const configGetSpy = vi.fn(configGetImpl);
  const envConfig = {
    get: configGetSpy,
  } as unknown as ConfigService<AppEnv, true>;

  const crypto = new CryptoService(envConfig);

  describe('CsrfGuard', () => {
    it('allows safe methods, @SkipCsrf routes, and valid double-submit origin/referer tokens', () => {
      const reflector = {
        getAllAndOverride: vi.fn().mockReturnValue(false),
      } as unknown as Reflector;
      const guard = new CsrfGuard(reflector, envConfig, crypto);

      expect(guard.canActivate(makeContext({ method: 'GET', headers: {} }))).toBe(true);
      expect(guard.canActivate(makeContext({ method: 'HEAD', headers: {} }))).toBe(true);
      expect(guard.canActivate(makeContext({ method: 'OPTIONS', headers: {} }))).toBe(true);

      const handler = function testHandler() {};
      const cls = class TestController {};
      const skipReflector = {
        getAllAndOverride: vi.fn((key: string) => key === SKIP_CSRF_KEY),
      } as unknown as Reflector;
      const skipGuard = new CsrfGuard(skipReflector, envConfig, crypto);
      expect(
        skipGuard.canActivate({
          getHandler: () => handler,
          getClass: () => cls,
          switchToHttp: () => ({ getRequest: () => ({ method: 'POST', headers: {} }) }),
        } as unknown as ExecutionContext),
      ).toBe(true);
      expect(skipReflector.getAllAndOverride).toHaveBeenCalledWith(SKIP_CSRF_KEY, [handler, cls]);

      const token = guard.generateSignedToken();
      expect(token.split('.')).toHaveLength(2);
      expect(guard.verifySignedToken('malformed')).toBe(false);
      expect(guard.verifySignedToken('a.b.c')).toBe(false);
      expect(guard.verifySignedToken('.sig')).toBe(false);
      expect(guard.verifySignedToken('nonce.')).toBe(false);
      expect(guard.verifySignedToken(token)).toBe(true);
      expect(
        guard.canActivate(
          makeContext({
            method: 'post',
            headers: {
              referer: 'http://localhost:3000/en/fees',
              [CSRF_HEADER_NAME]: token,
            },
            cookies: { [CSRF_COOKIE_NAME]: token },
          }),
        ),
      ).toBe(true);
      expect(
        guard.canActivate(
          makeContext({
            method: 'DELETE',
            headers: {
              origin: 'http://localhost:3000',
              [CSRF_HEADER_NAME]: token,
            },
            cookies: { [CSRF_COOKIE_NAME]: token },
          }),
        ),
      ).toBe(true);
    });

    it('rejects mismatched origin, mismatched/malformed referer, and missing/invalid CSRF tokens', async () => {
      const reflector = {
        getAllAndOverride: vi.fn().mockReturnValue(false),
      } as unknown as Reflector;
      const guard = new CsrfGuard(reflector, envConfig, crypto);
      const token = guard.generateSignedToken();

      await expectHttpErrorCode(
        () =>
          guard.canActivate(
            makeContext({
              method: 'POST',
              headers: { origin: 'https://evil.example', [CSRF_HEADER_NAME]: token },
              cookies: { [CSRF_COOKIE_NAME]: token },
            }),
          ),
        ForbiddenException,
        ERROR_CODES.CSRF_INVALID,
      );

      await expectHttpErrorCode(
        () =>
          guard.canActivate(
            makeContext({
              method: 'POST',
              headers: { referer: 'https://evil.example/page', [CSRF_HEADER_NAME]: token },
              cookies: { [CSRF_COOKIE_NAME]: token },
            }),
          ),
        ForbiddenException,
        ERROR_CODES.CSRF_INVALID,
      );

      await expectHttpErrorCode(
        () =>
          guard.canActivate(
            makeContext({
              method: 'POST',
              headers: { referer: 'not-a-valid-url', [CSRF_HEADER_NAME]: token },
              cookies: { [CSRF_COOKIE_NAME]: token },
            }),
          ),
        ForbiddenException,
        ERROR_CODES.CSRF_INVALID,
      );

      await expectHttpErrorCode(
        () =>
          guard.canActivate(
            makeContext({
              method: 'POST',
              headers: { origin: 'http://localhost:3000', [CSRF_HEADER_NAME]: 'tampered.sig' },
              cookies: { [CSRF_COOKIE_NAME]: token },
            }),
          ),
        ForbiddenException,
        ERROR_CODES.CSRF_INVALID,
      );

      await expectHttpErrorCode(
        () =>
          guard.canActivate(
            makeContext({
              method: 'POST',
              headers: { origin: 'http://localhost:3000' },
              cookies: { [CSRF_COOKIE_NAME]: token },
            }),
          ),
        ForbiddenException,
        ERROR_CODES.CSRF_INVALID,
      );

      await expectHttpErrorCode(
        () =>
          guard.canActivate(
            makeContext({
              method: 'POST',
              headers: { origin: 'http://localhost:3000', [CSRF_HEADER_NAME]: 'unsigned-tok' },
              cookies: { [CSRF_COOKIE_NAME]: 'unsigned-tok' },
            }),
          ),
        ForbiddenException,
        ERROR_CODES.CSRF_INVALID,
      );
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
      const redisGet = vi.fn().mockResolvedValue(overrides?.redisRevoked ?? null);
      const redis = {
        getClient: () => ({
          get: redisGet,
        }),
      };

      const guard = new JwtAuthGuard(
        reflector,
        jwtService,
        envConfig,
        prisma as never,
        redis as never,
      );
      return { guard, reflector, jwtService, tx, redisGet };
    };

    it('handles @Public, Bearer header extraction, and populates req.user', async () => {
      const publicH = makeJwtGuard({ reflectorMap: { [IS_PUBLIC_KEY]: true } });
      const handler = function h() {};
      const cls = class C {};
      expect(
        await publicH.guard.canActivate({
          getHandler: () => handler,
          getClass: () => cls,
          switchToHttp: () => ({ getRequest: () => ({ headers: {}, cookies: {} }) }),
        } as unknown as ExecutionContext),
      ).toBe(true);
      expect(publicH.reflector.getAllAndOverride).toHaveBeenCalledWith(IS_PUBLIC_KEY, [handler, cls]);

      const h = makeJwtGuard();
      const req: { headers: Record<string, string>; cookies: Record<string, string>; user?: AuthenticatedUser } = {
        headers: { authorization: 'Bearer   test-jwt-token  ' },
        cookies: {},
      };
      expect(
        await h.guard.canActivate({
          getHandler: () => handler,
          getClass: () => cls,
          switchToHttp: () => ({ getRequest: () => req }),
        } as unknown as ExecutionContext),
      ).toBe(true);
      expect(h.jwtService.verifyAsync).toHaveBeenCalledWith('test-jwt-token', {
        secret: 'j'.repeat(36),
        algorithms: ['HS256'],
        issuer: 'sms-api',
        audience: 'sms-web',
      });
      expect(configGetSpy).toHaveBeenCalledWith('JWT_ACCESS_SECRET', { infer: true });
      expect(configGetSpy).toHaveBeenCalledWith('JWT_ISSUER', { infer: true });
      expect(configGetSpy).toHaveBeenCalledWith('JWT_AUDIENCE', { infer: true });
      expect(h.redisGet).toHaveBeenCalledWith('revoked:session:sid-1');
      expect(h.reflector.getAllAndOverride).toHaveBeenCalledWith(ALLOW_MFA_SETUP_KEY, [handler, cls]);
      expect(h.reflector.getAllAndOverride).toHaveBeenCalledWith(ALLOW_MFA_PENDING_KEY, [handler, cls]);
      expect(h.tx.user.findFirst).toHaveBeenCalledWith({
        where: { id: 'user-1', deletedAt: null, status: 'ACTIVE' },
        include: {
          userRoles: {
            include: {
              role: {
                include: {
                  rolePermissions: {
                    include: { permission: true },
                  },
                },
              },
            },
          },
        },
      });
      expect(h.tx.staffProfile.findFirst).toHaveBeenCalledWith({
        where: { userId: 'user-1', deletedAt: null },
        select: { id: true },
      });
      expect(h.tx.student.findFirst).toHaveBeenCalledWith({
        where: { userId: 'user-1', deletedAt: null },
        select: { id: true },
      });
      expect(h.tx.guardian.findFirst).toHaveBeenCalledWith({
        where: { userId: 'user-1', deletedAt: null },
        select: { id: true },
      });
      const rawCalls = h.tx.$executeRaw.mock.calls;
      expect(rawCalls).toHaveLength(2);
      expect(String(rawCalls[0]?.[0]?.join(''))).toContain('app.user_id');
      expect(rawCalls[0]?.[1]).toBe('user-1');
      expect(String(rawCalls[1]?.[0]?.join(''))).toContain('app.role_codes');
      expect(rawCalls[1]?.[1]).toBe(ROLE_CODES.PRINCIPAL);
      expect(req.user).toEqual({
        userId: 'user-1',
        email: 'principal@school.local',
        sessionId: 'sid-1',
        roleCodes: [ROLE_CODES.PRINCIPAL],
        permissions: [
          { resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.ALL },
        ],
        mfaVerified: true,
        tokenPurpose: 'access',
        staffProfileId: 'staff-1',
        studentId: undefined,
        guardianId: undefined,
      });

      const hNoMfa = makeJwtGuard({
        reflectorMap: { [ALLOW_MFA_SETUP_KEY]: true, [ALLOW_MFA_PENDING_KEY]: false },
        verifyResult: {
          sub: 'user-2',
          email: 'parent@school.local',
          sid: '',
          mfaVerified: false,
          purpose: 'mfa_setup',
        },
        txUserRecord: {
          id: 'user-2',
          email: 'parent@school.local',
          userRoles: [
            {
              role: {
                code: 'DELETED_ROLE',
                deletedAt: new Date(),
                mfaRequired: true,
                rolePermissions: [],
              },
            },
            {
              role: {
                code: ROLE_CODES.PARENT,
                deletedAt: null,
                mfaRequired: false,
                rolePermissions: [
                  {
                    permission: {
                      resource: RESOURCES.INVOICES_PAYMENTS,
                      action: ACTIONS.READ,
                      scope: SCOPES.OWN_CHILDREN,
                    },
                  },
                ],
              },
            },
          ],
        },
      });
      hNoMfa.tx.staffProfile.findFirst.mockResolvedValueOnce(null);
      hNoMfa.tx.student.findFirst.mockResolvedValueOnce({ id: 'stu-9' });
      hNoMfa.tx.guardian.findFirst.mockResolvedValueOnce({ id: 'guard-9' });
      const parentReq: { headers: Record<string, string>; cookies: Record<string, string>; user?: AuthenticatedUser } = {
        headers: {},
        cookies: { [ACCESS_COOKIE_NAME]: 'cookie-tok' },
      };
      expect(await hNoMfa.guard.canActivate(makeContext(parentReq))).toBe(true);
      expect(hNoMfa.redisGet).not.toHaveBeenCalled();
      expect(parentReq.user).toMatchObject({
        roleCodes: [ROLE_CODES.PARENT],
        studentId: 'stu-9',
        guardianId: 'guard-9',
        staffProfileId: undefined,
      });
    });

    it('rejects missing token, non-Bearer auth, invalid JWT, revoked Redis session, MFA stage violations, and inactive users', async () => {
      const hMissing = makeJwtGuard();
      await expectHttpErrorCode(
        hMissing.guard.canActivate(makeContext({ headers: { authorization: 'Basic xyz' }, cookies: {} })),
        UnauthorizedException,
        ERROR_CODES.UNAUTHORIZED,
      );

      const hInvalidJwt = makeJwtGuard({ verifyError: new Error('bad token') });
      await expectHttpErrorCode(
        hInvalidJwt.guard.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'bad' } }),
        ),
        UnauthorizedException,
        ERROR_CODES.UNAUTHORIZED,
      );

      const hRevoked = makeJwtGuard({ redisRevoked: '1' });
      await expectHttpErrorCode(
        hRevoked.guard.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'tok' } }),
        ),
        UnauthorizedException,
        ERROR_CODES.UNAUTHORIZED,
      );

      const hMfaSetup = makeJwtGuard({
        verifyResult: { sub: 'u', email: 'a@b', sid: 's', mfaVerified: false, purpose: 'mfa_setup' },
      });
      await expectHttpErrorCode(
        hMfaSetup.guard.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'tok' } }),
        ),
        ForbiddenException,
        ERROR_CODES.MFA_ENROLLMENT_REQUIRED,
      );

      const hMfaPending = makeJwtGuard({
        verifyResult: { sub: 'u', email: 'a@b', sid: 's', mfaVerified: false, purpose: 'mfa_pending' },
      });
      await expectHttpErrorCode(
        hMfaPending.guard.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'tok' } }),
        ),
        ForbiddenException,
        ERROR_CODES.MFA_REQUIRED,
      );

      const hMfaPendingAllowed = makeJwtGuard({
        reflectorMap: { [ALLOW_MFA_PENDING_KEY]: true },
        verifyResult: { sub: 'user-1', email: 'p@b', sid: 's', mfaVerified: false, purpose: 'mfa_pending' },
      });
      expect(
        await hMfaPendingAllowed.guard.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'tok' } }),
        ),
      ).toBe(true);

      const hSuspended = makeJwtGuard({ txUserRecord: null });
      await expectHttpErrorCode(
        hSuspended.guard.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'tok' } }),
        ),
        UnauthorizedException,
        ERROR_CODES.UNAUTHORIZED,
      );

      const hMixedRoles = makeJwtGuard({
        reflectorMap: { [ALLOW_MFA_SETUP_KEY]: true, [ALLOW_MFA_PENDING_KEY]: true },
        verifyResult: { sub: 'user-1', email: 'mixed@b', sid: 's', mfaVerified: true, purpose: 'access' },
        txUserRecord: {
          id: 'user-1',
          email: 'mixed@b',
          userRoles: [
            {
              role: {
                code: ROLE_CODES.TEACHER,
                deletedAt: null,
                mfaRequired: false,
                rolePermissions: [
                  { permission: { resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.OWN_CLASSES } },
                  { permission: { resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.ALL } },
                ],
              },
            },
            {
              role: {
                code: ROLE_CODES.PRINCIPAL,
                deletedAt: null,
                mfaRequired: true,
                rolePermissions: [
                  { permission: { resource: RESOURCES.EXAMS, action: ACTIONS.READ, scope: SCOPES.ALL } },
                  { permission: { resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.ALL } },
                ],
              },
            },
          ],
        },
      });
      const mixedReq: { headers: Record<string, string | undefined>; cookies: Record<string, string>; user?: AuthenticatedUser } = {
        headers: { authorization: undefined },
        cookies: { [ACCESS_COOKIE_NAME]: 'tok' },
      };
      expect(await hMixedRoles.guard.canActivate(makeContext(mixedReq))).toBe(true);
      expect(hMixedRoles.tx.$executeRaw.mock.calls[1]?.[1]).toBe(`${ROLE_CODES.TEACHER},${ROLE_CODES.PRINCIPAL}`);
      expect(mixedReq.user?.permissions).toHaveLength(3);

      const hMixedUnverified = makeJwtGuard({
        verifyResult: { sub: 'user-1', email: 'mixed@b', sid: 's', mfaVerified: false, purpose: 'access' },
        txUserRecord: {
          id: 'user-1',
          email: 'mixed@b',
          userRoles: [
            { role: { code: ROLE_CODES.TEACHER, deletedAt: null, mfaRequired: false, rolePermissions: [] } },
            { role: { code: ROLE_CODES.PRINCIPAL, deletedAt: null, mfaRequired: true, rolePermissions: [] } },
          ],
        },
      });
      await expectHttpErrorCode(
        hMixedUnverified.guard.canActivate(
          makeContext({ headers: { authorization: undefined }, cookies: { [ACCESS_COOKIE_NAME]: 'tok' } }),
        ),
        ForbiddenException,
        ERROR_CODES.MFA_REQUIRED,
      );

      const hMfaNotVerifiedForRole = makeJwtGuard({
        reflectorMap: { [ALLOW_MFA_SETUP_KEY]: true, [ALLOW_MFA_PENDING_KEY]: true },
        verifyResult: { sub: 'user-1', email: 'p@b', sid: 's', mfaVerified: false, purpose: 'access' },
      });
      await expectHttpErrorCode(
        hMfaNotVerifiedForRole.guard.canActivate(
          makeContext({ headers: {}, cookies: { [ACCESS_COOKIE_NAME]: 'tok' } }),
        ),
        ForbiddenException,
        ERROR_CODES.MFA_REQUIRED,
      );
    });
  });

  describe('PoliciesGuard', () => {
    const abilityFactory = new CaslAbilityFactory();

    it('allows @Public and @SkipPolicy routes and forwards handler/class to Reflector', async () => {
      const handler = function h() {};
      const cls = class C {};
      const publicReflector = {
        getAllAndOverride: vi.fn((k: string) => k === IS_PUBLIC_KEY),
      } as unknown as Reflector;
      const guardPublic = new PoliciesGuard(publicReflector, abilityFactory);
      expect(
        await guardPublic.canActivate({
          getHandler: () => handler,
          getClass: () => cls,
          switchToHttp: () => ({ getRequest: () => ({}) }),
        } as unknown as ExecutionContext),
      ).toBe(true);
      expect(publicReflector.getAllAndOverride).toHaveBeenCalledWith(IS_PUBLIC_KEY, [handler, cls]);

      const skipReflector = {
        getAllAndOverride: vi.fn((k: string) => k === SKIP_POLICY_KEY),
      } as unknown as Reflector;
      const guardSkip = new PoliciesGuard(skipReflector, abilityFactory);
      expect(
        await guardSkip.canActivate({
          getHandler: () => handler,
          getClass: () => cls,
          switchToHttp: () => ({ getRequest: () => ({}) }),
        } as unknown as ExecutionContext),
      ).toBe(true);
      expect(skipReflector.getAllAndOverride).toHaveBeenCalledWith(SKIP_POLICY_KEY, [handler, cls]);
    });

    it('fails closed when @CheckPolicies is missing/empty or req.user is missing, and audits only sensitive denials', async () => {
      const audit = { log: vi.fn().mockResolvedValue(undefined) };

      const guardMissingPolicy = new PoliciesGuard(
        { getAllAndOverride: vi.fn().mockReturnValue(undefined) } as unknown as Reflector,
        abilityFactory,
      );
      await expectHttpErrorCode(
        guardMissingPolicy.canActivate(makeContext({})),
        ForbiddenException,
        ERROR_CODES.FORBIDDEN,
      );

      const handler = function h() {};
      const cls = class C {};
      const emptyPoliciesReflector = {
        getAllAndOverride: vi.fn((k: string) => (k === POLICIES_KEY ? [] : false)),
      } as unknown as Reflector;
      const guardEmptyPolicies = new PoliciesGuard(emptyPoliciesReflector, abilityFactory);
      await expectHttpErrorCode(
        guardEmptyPolicies.canActivate({
          getHandler: () => handler,
          getClass: () => cls,
          switchToHttp: () => ({
            getRequest: () => ({
              user: {
                userId: 'u-empty',
                email: 'u@school.local',
                sessionId: 's1',
                roleCodes: ['TEACHER'],
                permissions: [],
                mfaVerified: true,
                tokenPurpose: 'access',
              },
            }),
          }),
        } as unknown as ExecutionContext),
        ForbiddenException,
        ERROR_CODES.FORBIDDEN,
      );
      expect(emptyPoliciesReflector.getAllAndOverride).toHaveBeenCalledWith(POLICIES_KEY, [handler, cls]);

      const guardMissingUser = new PoliciesGuard(
        {
          getAllAndOverride: vi.fn((k: string) =>
            k === POLICIES_KEY ? [{ resource: RESOURCES.USERS, action: ACTIONS.MANAGE }] : false,
          ),
        } as unknown as Reflector,
        abilityFactory,
      );
      await expectHttpErrorCode(
        guardMissingUser.canActivate(makeContext({})),
        ForbiddenException,
        ERROR_CODES.FORBIDDEN,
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
      await expectHttpErrorCode(
        guardDeniedSensitive.canActivate(
          makeContext({
            ip: '127.0.0.1',
            requestId: 'req-42',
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
        ForbiddenException,
        ERROR_CODES.FORBIDDEN,
      );
      expect(audit.log).toHaveBeenCalledWith({
        actorUserId: 't1',
        actorEmail: 'teacher@school.local',
        actorRole: 'TEACHER',
        action: 'PRIVILEGE_ESCALATION_BLOCKED',
        resource: RESOURCES.ROLES_PERMISSIONS,
        status: 'DENIED',
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        requestId: 'req-42',
        metadata: { attemptedAction: ACTIONS.MANAGE, path: '/api/v1/roles' },
      });

      const guardDeniedUsers = new PoliciesGuard(
        {
          getAllAndOverride: vi.fn((k: string) =>
            k === POLICIES_KEY ? [{ resource: RESOURCES.USERS, action: ACTIONS.CREATE }] : false,
          ),
        } as unknown as Reflector,
        abilityFactory,
        audit as never,
      );
      await expectHttpErrorCode(
        guardDeniedUsers.canActivate(
          makeContext({
            ip: '10.0.0.2',
            headers: {},
            originalUrl: '/api/v1/users',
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
        ForbiddenException,
        ERROR_CODES.FORBIDDEN,
      );
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PRIVILEGE_ESCALATION_BLOCKED',
          resource: RESOURCES.USERS,
          status: 'DENIED',
        }),
      );

      audit.log.mockClear();
      const guardDeniedStudents = new PoliciesGuard(
        {
          getAllAndOverride: vi.fn((k: string) =>
            k === POLICIES_KEY ? [{ resource: RESOURCES.STUDENTS, action: ACTIONS.READ }] : false,
          ),
        } as unknown as Reflector,
        abilityFactory,
        audit as never,
      );
      await expectHttpErrorCode(
        guardDeniedStudents.canActivate(
          makeContext({
            headers: {},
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
        ForbiddenException,
        ERROR_CODES.FORBIDDEN,
      );
      expect(audit.log).not.toHaveBeenCalled();

      const guardAllowed = new PoliciesGuard(
        {
          getAllAndOverride: vi.fn((k: string) =>
            k === POLICIES_KEY ? [{ resource: RESOURCES.STUDENTS, action: ACTIONS.READ }] : false,
          ),
        } as unknown as Reflector,
        abilityFactory,
      );
      expect(
        await guardAllowed.canActivate(
          makeContext({
            user: {
              userId: 't1',
              email: 'teacher@school.local',
              sessionId: 's1',
              roleCodes: [ROLE_CODES.TEACHER],
              permissions: [{ resource: RESOURCES.STUDENTS, action: ACTIONS.READ, scope: SCOPES.OWN_CLASSES }],
              mfaVerified: true,
              tokenPurpose: 'access',
            },
          }),
        ),
      ).toBe(true);
    });

    it('never treats ACTIONS.MANAGE as a wildcard over create/delete/approve actions', async () => {
      const guardCreateAdmissions = new PoliciesGuard(
        {
          getAllAndOverride: vi.fn((k: string) =>
            k === POLICIES_KEY ? [{ resource: RESOURCES.ADMISSIONS, action: ACTIONS.CREATE }] : false,
          ),
        } as unknown as Reflector,
        abilityFactory,
      );

      await expect(
        guardCreateAdmissions.canActivate(
          makeContext({
            user: {
              userId: 'p1',
              email: 'principal@school.local',
              sessionId: 's1',
              roleCodes: [ROLE_CODES.PRINCIPAL],
              permissions: [
                { resource: RESOURCES.ADMISSIONS, action: ACTIONS.MANAGE, scope: SCOPES.ALL },
              ],
              mfaVerified: true,
              tokenPurpose: 'access',
            },
          }),
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
