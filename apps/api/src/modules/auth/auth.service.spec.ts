import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ERROR_CODES, ROLE_CODES } from '@sms/shared';
import * as argon2 from 'argon2';
import { generateSync } from 'otplib';
import { describe, expect, it, vi } from 'vitest';
import type { AppEnv } from '../../common/config/env.config';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { AuthController, REFRESH_COOKIE_NAME } from './auth.controller';
import { ARGON2ID_HASH_OPTIONS, AuthService } from './auth.service';

async function expectAuthErrorCode(promise: Promise<unknown>, Ctor: new (...args: never[]) => { getResponse: () => unknown }, code: string) {
  let err: unknown;
  try {
    await promise;
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(Ctor);
  expect((err as { getResponse: () => unknown }).getResponse()).toMatchObject({ code });
}

describe('AuthService Unit Tests', () => {
  const config = {
    get: (key: string) => {
      if (key === 'JWT_ACCESS_SECRET') return 'j'.repeat(36);
      if (key === 'JWT_ISSUER') return 'sms-api';
      if (key === 'JWT_AUDIENCE') return 'sms-web';
      if (key === 'JWT_ACCESS_TTL_SECONDS') return 900;
      if (key === 'REFRESH_TOKEN_TTL_DAYS') return 7;
      if (key === 'ENCRYPTION_ACTIVE_KID') return 'k1';
      if (key === 'ENCRYPTION_KEYS_JSON') return '{"k1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}';
      if (key === 'BLIND_INDEX_HMAC_SECRET') return 'test_hmac_secret';
      return '';
    },
  } as unknown as ConfigService<AppEnv, true>;

  const crypto = new CryptoService(config);

  const makeHarness = () => {
    const redisStore = new Map<string, string>();
    const redisClient = {
      get: vi.fn((k: string) => Promise.resolve(redisStore.get(k) ?? null)),
      set: vi.fn((k: string, v: string) => {
        redisStore.set(k, v);
        return Promise.resolve('OK');
      }),
      del: vi.fn((k: string) => {
        redisStore.delete(k);
        return Promise.resolve(1);
      }),
    };
    const redis = { getClient: () => redisClient };
    const authRepo = {
      findUserByEmailForAuth: vi.fn(),
      recordFailedLogin: vi.fn().mockResolvedValue(undefined),
      recordSuccessfulLogin: vi.fn().mockResolvedValue(undefined),
      createSession: vi.fn().mockResolvedValue(undefined),
      enableMfa: vi.fn().mockResolvedValue(undefined),
      findUserById: vi.fn(),
      updateBackupCodes: vi.fn().mockResolvedValue(undefined),
      findSessionByTokenHash: vi.fn(),
      revokeFamily: vi.fn().mockResolvedValue(['sid-a', 'sid-b']),
      rotateSession: vi.fn().mockResolvedValue(undefined),
      revokeSession: vi.fn().mockResolvedValue(undefined),
      consumeInviteAndSetPassword: vi.fn(),
    };
    const jwtService = {
      signAsync: vi.fn().mockResolvedValue('signed-jwt-token'),
    } as unknown as JwtService;
    const audit = { log: vi.fn().mockResolvedValue(undefined) };

    const service = new AuthService(
      authRepo as never,
      jwtService,
      config,
      crypto,
      redis as never,
      audit as never,
    );

    return { service, authRepo, redisClient, redisStore, audit, jwtService };
  };

  const actor: AuthenticatedUser = {
    userId: 'user-1',
    email: 'admin@school.local',
    sessionId: 'sid-1',
    roleCodes: [ROLE_CODES.PRINCIPAL],
    permissions: [],
    mfaVerified: false,
    tokenPurpose: 'mfa_setup',
  };

  it('locks accounts on Redis flag, future lockedUntil, or exponential failed attempts', async () => {
    const { service, authRepo, redisClient, redisStore, audit } = makeHarness();
    const meta = { ipAddress: '10.1.1.1', userAgent: 'ua', requestId: 'req-1' };

    redisStore.set('lockout:email:locked@school.local', '1');
    await expectAuthErrorCode(
      service.login({ email: 'locked@school.local', password: 'pw' }, meta),
      ForbiddenException,
      ERROR_CODES.ACCOUNT_LOCKED,
    );

    authRepo.findUserByEmailForAuth.mockResolvedValueOnce(null);
    await expectAuthErrorCode(
      service.login({ email: 'missing@school.local', password: 'pw' }, meta),
      UnauthorizedException,
      ERROR_CODES.UNAUTHORIZED,
    );
    expect(audit.log).toHaveBeenCalledWith({
      actorEmail: 'missing@school.local',
      action: 'AUTH_LOGIN_FAILED',
      resource: 'auth',
      status: 'DENIED',
      ...meta,
      metadata: { reason: 'user_not_found_or_inactive' },
    });

    authRepo.findUserByEmailForAuth.mockResolvedValueOnce({
      id: 'u-susp',
      email: 'susp@school.local',
      status: 'SUSPENDED',
      passwordHash: 'unused',
      userRoles: [],
    });
    await expectAuthErrorCode(
      service.login({ email: 'susp@school.local', password: 'pw' }, meta),
      UnauthorizedException,
      ERROR_CODES.UNAUTHORIZED,
    );

    authRepo.findUserByEmailForAuth.mockResolvedValueOnce({
      id: 'u1',
      email: 'u1@school.local',
      status: 'ACTIVE',
      lockedUntil: new Date(Date.now() + 60_000),
      failedLoginCount: 5,
      passwordHash: 'unused',
      userRoles: [],
    });
    await expectAuthErrorCode(
      service.login({ email: 'u1@school.local', password: 'pw' }, meta),
      ForbiddenException,
      ERROR_CODES.ACCOUNT_LOCKED,
    );

    const passwordHash = await argon2.hash('CorrectPassword123!');
    // Past lockedUntil allows attempt; 4th failure does NOT lock out yet (< 5)
    authRepo.findUserByEmailForAuth.mockResolvedValueOnce({
      id: 'u2',
      email: 'u2@school.local',
      status: 'ACTIVE',
      lockedUntil: new Date(Date.now() - 10_000),
      failedLoginCount: 3,
      passwordHash,
      userRoles: [],
    });
    await expectAuthErrorCode(
      service.login({ email: 'u2@school.local', password: 'WrongPassword!' }, meta),
      UnauthorizedException,
      ERROR_CODES.UNAUTHORIZED,
    );
    expect(authRepo.recordFailedLogin).toHaveBeenCalledWith('u2', 4, null);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'u2',
        action: 'AUTH_LOGIN_FAILED',
        metadata: { failedLoginCount: 4 },
      }),
    );

    // 5th failure locks for 15 minutes (900s)
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      authRepo.findUserByEmailForAuth.mockResolvedValueOnce({
        id: 'u2',
        email: 'u2@school.local',
        status: 'ACTIVE',
        lockedUntil: null,
        failedLoginCount: 4,
        passwordHash,
        userRoles: [],
      });
      await expectAuthErrorCode(
        service.login({ email: 'u2@school.local', password: 'WrongPassword!' }, meta),
        UnauthorizedException,
        ERROR_CODES.UNAUTHORIZED,
      );
      expect(authRepo.recordFailedLogin).toHaveBeenCalledWith('u2', 5, new Date(1_700_000_000_000 + 900_000));
      expect(redisClient.set).toHaveBeenCalledWith('lockout:email:u2@school.local', '1', 'EX', 900);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'AUTH_LOCKOUT',
          metadata: { failedLoginCount: 5 },
        }),
      );

      // 8th failure escalates multiplier = 2 => 30 minutes (1800s)
      redisStore.delete('lockout:email:u2@school.local');
      authRepo.findUserByEmailForAuth.mockResolvedValueOnce({
        id: 'u2',
        email: 'u2@school.local',
        status: 'ACTIVE',
        lockedUntil: null,
        failedLoginCount: 7,
        passwordHash,
        userRoles: [],
      });
      await expectAuthErrorCode(
        service.login({ email: 'u2@school.local', password: 'WrongPassword!' }, meta),
        UnauthorizedException,
        ERROR_CODES.UNAUTHORIZED,
      );
      expect(redisClient.set).toHaveBeenCalledWith('lockout:email:u2@school.local', '1', 'EX', 1800);

      // >= 15th failure caps multiplier at 4 => 60 minutes (3600s)
      redisStore.delete('lockout:email:u2@school.local');
      authRepo.findUserByEmailForAuth.mockResolvedValueOnce({
        id: 'u2',
        email: 'u2@school.local',
        status: 'ACTIVE',
        lockedUntil: null,
        failedLoginCount: 15,
        passwordHash,
        userRoles: [],
      });
      await expectAuthErrorCode(
        service.login({ email: 'u2@school.local', password: 'WrongPassword!' }, meta),
        UnauthorizedException,
        ERROR_CODES.UNAUTHORIZED,
      );
      expect(redisClient.set).toHaveBeenCalledWith('lockout:email:u2@school.local', '1', 'EX', 3600);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('handles MFA enrollment required, MFA pending, soft-deleted roles, and JWT signing params', async () => {
    const { service, authRepo, jwtService, audit } = makeHarness();
    const passwordHash = await argon2.hash('ValidPass123!');

    authRepo.findUserByEmailForAuth.mockResolvedValueOnce({
      id: 'u-admin',
      email: 'admin@school.local',
      status: 'ACTIVE',
      lockedUntil: null,
      failedLoginCount: 0,
      passwordHash,
      mfaEnabled: false,
      userRoles: [
        { role: { code: ROLE_CODES.TEACHER, deletedAt: null, mfaRequired: false } },
        { role: { code: ROLE_CODES.PRINCIPAL, deletedAt: null, mfaRequired: true } },
      ],
    });
    const resSetup = await service.login({ email: 'admin@school.local', password: 'ValidPass123!' }, {});
    expect(resSetup).toEqual({
      status: 'MFA_ENROLLMENT_REQUIRED',
      cookies: { accessToken: 'signed-jwt-token', accessMaxAgeMs: 600_000 },
    });
    expect(jwtService.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: 'u-admin',
        email: 'admin@school.local',
        mfaVerified: false,
        purpose: 'mfa_setup',
      }),
      expect.objectContaining({
        secret: 'j'.repeat(36),
        algorithm: 'HS256',
        issuer: 'sms-api',
        audience: 'sms-web',
        expiresIn: 600,
      }),
    );

    authRepo.findUserByEmailForAuth.mockResolvedValueOnce({
      id: 'u-mfa',
      email: 'mfa@school.local',
      status: 'ACTIVE',
      lockedUntil: null,
      failedLoginCount: 0,
      passwordHash,
      mfaEnabled: true,
      userRoles: [{ role: { code: ROLE_CODES.PRINCIPAL, deletedAt: null, mfaRequired: true } }],
    });
    const resPending = await service.login({ email: 'mfa@school.local', password: 'ValidPass123!' }, {});
    expect(resPending).toEqual({
      status: 'MFA_REQUIRED',
      cookies: { accessToken: 'signed-jwt-token', accessMaxAgeMs: 300_000 },
    });
    expect(jwtService.signAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sub: 'u-mfa',
        mfaVerified: false,
        purpose: 'mfa_pending',
      }),
      expect.objectContaining({ expiresIn: 300 }),
    );

    authRepo.findUserByEmailForAuth.mockResolvedValueOnce({
      id: 'u-teacher',
      email: 'teacher@school.local',
      status: 'ACTIVE',
      lockedUntil: null,
      failedLoginCount: 0,
      passwordHash,
      mfaEnabled: false,
      userRoles: [
        { role: { code: ROLE_CODES.PRINCIPAL, deletedAt: new Date(), mfaRequired: true } },
        { role: { code: ROLE_CODES.TEACHER, deletedAt: null, mfaRequired: false } },
      ],
    });
    const resOk = await service.login(
      { email: 'teacher@school.local', password: 'ValidPass123!' },
      { requestId: 'r-ok' },
    );
    expect(resOk.status).toBe('AUTHENTICATED');
    expect(resOk.cookies).toMatchObject({
      accessMaxAgeMs: 900_000,
      refreshMaxAgeMs: 7 * 86_400_000,
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'u-teacher',
        actorRole: 'TEACHER',
        action: 'AUTH_LOGIN_SUCCESS',
        resource: 'auth',
        resourceId: 'u-teacher',
        status: 'SUCCESS',
        requestId: 'r-ok',
      }),
    );
  });

  it('completes MFA setup, enablement, backup code consumption, TOTP verification, and failure auditing', async () => {
    const { service, authRepo, redisClient, audit, jwtService } = makeHarness();

    await expectAuthErrorCode(
      service.enableMfa(actor, '123456', {}),
      BadRequestException,
      ERROR_CODES.MFA_INVALID,
    );

    const setup = await service.setupMfa(actor);
    expect(setup.qrCodeDataUrl).toContain('data:image/png;base64');
    expect(setup.otpauthUrl).toContain('SchoolManagementSystem');
    expect(redisClient.set).toHaveBeenCalledWith(
      `mfa:pending-setup:${actor.userId}`,
      expect.any(String),
      'EX',
      600,
    );

    await expectAuthErrorCode(
      service.enableMfa(actor, '1234567', {}),
      UnauthorizedException,
      ERROR_CODES.MFA_INVALID,
    );
    await expectAuthErrorCode(
      service.enableMfa(actor, '000000', {}),
      UnauthorizedException,
      ERROR_CODES.MFA_INVALID,
    );

    const validTotp = generateSync({ secret: setup.secret });
    const enabled = await service.enableMfa(actor, validTotp, { requestId: 'r-mfa' });
    expect(enabled.backupCodes).toHaveLength(10);
    expect(authRepo.enableMfa).toHaveBeenCalledTimes(1);
    expect(redisClient.del).toHaveBeenCalledWith(`mfa:pending-setup:${actor.userId}`);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: actor.userId,
        action: 'AUTH_MFA_ENABLED',
        status: 'SUCCESS',
        requestId: 'r-mfa',
      }),
    );

    authRepo.findUserById.mockResolvedValueOnce(null);
    await expectAuthErrorCode(
      service.verifyMfa(actor, '123456', {}),
      BadRequestException,
      ERROR_CODES.MFA_INVALID,
    );

    const backupHash = await argon2.hash('BACKUP123456', { type: argon2.argon2id });
    const secondHash = await argon2.hash('BACKUP999999', { type: argon2.argon2id });
    const encSecret = crypto.encryptField(setup.secret);
    authRepo.findUserById.mockResolvedValue({
      id: actor.userId,
      email: actor.email,
      mfaEnabled: true,
      totpSecretEncrypted: encSecret,
      mfaBackupCodesHash: [backupHash, secondHash],
    });

    const verifiedTotp = await service.verifyMfa(actor, validTotp, {});
    expect(verifiedTotp.cookies.accessToken).toBe('signed-jwt-token');
    expect(jwtService.signAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({ mfaVerified: true, purpose: 'access' }),
      expect.any(Object),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'AUTH_MFA_VERIFIED', status: 'SUCCESS' }),
    );

    const verifiedBackup = await service.verifyMfa(actor, 'backup123456', {});
    expect(verifiedBackup.cookies.accessToken).toBe('signed-jwt-token');
    expect(authRepo.updateBackupCodes).toHaveBeenCalledWith(actor.userId, [secondHash]);

    await expectAuthErrorCode(
      service.verifyMfa(actor, '000000', {}),
      UnauthorizedException,
      ERROR_CODES.MFA_INVALID,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: actor.userId,
        action: 'AUTH_MFA_FAILED',
        resource: 'auth',
        status: 'DENIED',
      }),
    );
  });

  it('handles refresh token rotation, reuse detection, logout, getMe defaults, and invite flow', async () => {
    const { service, authRepo, redisClient, redisStore, audit } = makeHarness();

    await expectAuthErrorCode(
      service.refresh(undefined, {}),
      UnauthorizedException,
      ERROR_CODES.UNAUTHORIZED,
    );

    authRepo.findSessionByTokenHash.mockResolvedValueOnce(null);
    await expectAuthErrorCode(
      service.refresh('unknown-token', {}),
      UnauthorizedException,
      ERROR_CODES.UNAUTHORIZED,
    );

    authRepo.findSessionByTokenHash.mockResolvedValueOnce({
      id: 'sess-1',
      userId: 'u1',
      familyId: 'fam-1',
      revokedAt: new Date(),
      replacedById: null,
      user: { email: 'u1@school.local', status: 'ACTIVE', deletedAt: null, mfaEnabled: true },
    });
    await expectAuthErrorCode(
      service.refresh('reused-token', {}),
      UnauthorizedException,
      ERROR_CODES.TOKEN_REUSE_DETECTED,
    );
    expect(authRepo.revokeFamily).toHaveBeenCalledWith('fam-1');
    expect(redisClient.set).toHaveBeenCalledWith('revoked:session:sid-a', '1', 'EX', 900);
    expect(redisStore.get('revoked:session:sid-b')).toBe('1');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'u1',
        action: 'AUTH_TOKEN_REUSE_DETECTED',
        resourceId: 'fam-1',
        status: 'DENIED',
      }),
    );

    // replacedById alone triggers reuse detection too
    authRepo.findSessionByTokenHash.mockResolvedValueOnce({
      id: 'sess-1b',
      userId: 'u1',
      familyId: 'fam-2',
      revokedAt: null,
      replacedById: 'sess-next',
      user: { email: 'u1@school.local', status: 'ACTIVE', deletedAt: null, mfaEnabled: true },
    });
    await expectAuthErrorCode(
      service.refresh('replaced-token', {}),
      UnauthorizedException,
      ERROR_CODES.TOKEN_REUSE_DETECTED,
    );

    authRepo.findSessionByTokenHash.mockResolvedValueOnce({
      id: 'sess-2',
      userId: 'u1',
      familyId: 'fam-1',
      revokedAt: null,
      replacedById: null,
      expiresAt: new Date(Date.now() - 10_000),
      user: { email: 'u1@school.local', status: 'ACTIVE', deletedAt: null, mfaEnabled: true },
    });
    await expectAuthErrorCode(
      service.refresh('expired-token', {}),
      UnauthorizedException,
      ERROR_CODES.UNAUTHORIZED,
    );

    authRepo.findSessionByTokenHash.mockResolvedValueOnce({
      id: 'sess-2b',
      userId: 'u1',
      familyId: 'fam-1',
      revokedAt: null,
      replacedById: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: { email: 'u1@school.local', status: 'ACTIVE', deletedAt: new Date(), mfaEnabled: true },
    });
    await expectAuthErrorCode(
      service.refresh('deleted-user-token', {}),
      UnauthorizedException,
      ERROR_CODES.UNAUTHORIZED,
    );

    authRepo.findSessionByTokenHash.mockResolvedValueOnce({
      id: 'sess-3',
      userId: 'u1',
      familyId: 'fam-1',
      revokedAt: null,
      replacedById: null,
      expiresAt: new Date(Date.now() + 600_000_000),
      user: { email: 'u1@school.local', status: 'ACTIVE', deletedAt: null, mfaEnabled: true },
    });
    const rotated = await service.refresh('valid-token', { ipAddress: '1.2.3.4' });
    expect(rotated.accessToken).toBe('signed-jwt-token');
    expect(rotated.accessMaxAgeMs).toBe(900_000);
    expect(rotated.refreshMaxAgeMs).toBe(7 * 86_400_000);
    expect(authRepo.rotateSession).toHaveBeenCalledWith(
      'sess-3',
      expect.objectContaining({
        userId: 'u1',
        familyId: 'fam-1',
        ipAddress: '1.2.3.4',
      }),
    );

    await service.logout(actor, {});
    expect(authRepo.revokeSession).toHaveBeenCalledWith('sid-1');
    expect(redisClient.set).toHaveBeenCalledWith('revoked:session:sid-1', '1', 'EX', 900);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'AUTH_LOGOUT', resource: 'auth', status: 'SUCCESS' }),
    );

    authRepo.revokeSession.mockClear();
    await service.logout({ ...actor, sessionId: '' }, {});
    expect(authRepo.revokeSession).not.toHaveBeenCalled();

    authRepo.findUserById.mockResolvedValueOnce(null);
    const meFallback = await service.getMe(actor);
    expect(meFallback).toMatchObject({ firstName: '', lastName: '', locale: 'en', mfaEnabled: false });

    authRepo.findUserById.mockResolvedValueOnce({
      firstName: 'Anita',
      lastName: 'Rao',
      locale: 'hi',
      mfaEnabled: true,
    });
    const me = await service.getMe(actor);
    expect(me).toMatchObject({ firstName: 'Anita', lastName: 'Rao', locale: 'hi', mfaEnabled: true });

    authRepo.consumeInviteAndSetPassword.mockResolvedValueOnce(null);
    await expectAuthErrorCode(
      service.acceptInvite({ email: 'new@school.local', token: 'bad-token', password: 'Password123!' }, {}),
      BadRequestException,
      ERROR_CODES.VALIDATION_ERROR,
    );
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'AUTH_INVITE_INVALID', status: 'DENIED' }));

    authRepo.consumeInviteAndSetPassword.mockResolvedValueOnce({
      userId: 'new-user',
      email: 'new@school.local',
      mfaRequired: true,
    });
    const accepted = await service.acceptInvite(
      { email: 'new@school.local', token: 'good-token', password: 'Password123!' },
      {},
    );
    expect(accepted).toEqual({
      status: 'INVITE_ACCEPTED',
      email: 'new@school.local',
      mfaEnrollmentRequired: true,
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: 'new-user',
        action: 'AUTH_INVITE_ACCEPTED',
        metadata: { mfaEnrollmentRequired: true },
      }),
    );
  });

  it('sets Secure, HttpOnly, SameSite, and scoped Path flags via AuthController when COOKIE_SECURE=true', async () => {
    const secureConfig = {
      get: (key: string) => (key === 'COOKIE_SECURE' ? true : config.get(key as never)),
    } as unknown as ConfigService<AppEnv, true>;
    const mockAuthService = {
      login: vi.fn().mockResolvedValue({
        status: 'AUTHENTICATED',
        cookies: {
          accessToken: 'acc.jwt.tok',
          accessMaxAgeMs: 900_000,
          refreshToken: 'ref.tok.val',
          refreshMaxAgeMs: 604_800_000,
        },
      }),
    } as unknown as AuthService;
    const mockCsrfGuard = {
      generateSignedToken: vi.fn().mockReturnValue('nonce.sig'),
    };
    const ctrl = new AuthController(mockAuthService, mockCsrfGuard as never, secureConfig);
    const cookieJar: Array<{ name: string; opts: Record<string, unknown> }> = [];
    const res = {
      cookie: vi.fn((name: string, _val: string, opts: Record<string, unknown>) => {
        cookieJar.push({ name, opts });
      }),
    } as never;

    ctrl.getCsrfToken(res);
    await ctrl.login(
      { email: 'a@b.local', password: 'Password123!' },
      { ip: '127.0.0.1', headers: {} } as never,
      res,
    );

    const csrf = cookieJar.find((c) => c.name === 'sms_csrf')?.opts;
    const access = cookieJar.find((c) => c.name === 'sms_access')?.opts;
    const refresh = cookieJar.find((c) => c.name === REFRESH_COOKIE_NAME)?.opts;
    expect(csrf).toMatchObject({ httpOnly: false, secure: true, sameSite: 'lax', path: '/' });
    expect(access).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' });
    expect(refresh).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/api/v1/auth',
    });
  });

  it('enforces OWASP Argon2id parameters and configures per-IP Throttler metadata on login/mfa endpoints', () => {
    expect(ARGON2ID_HASH_OPTIONS).toEqual({
      type: argon2.argon2id,
      memoryCost: 65_536,
      timeCost: 3,
      parallelism: 4,
      hashLength: 32,
    });
    expect(ARGON2ID_HASH_OPTIONS.memoryCost).toBeGreaterThanOrEqual(19_456);
    expect(ARGON2ID_HASH_OPTIONS.timeCost).toBeGreaterThanOrEqual(2);

    const loginLimit = Reflect.getMetadata('THROTTLER:LIMITdefault', AuthController.prototype.login);
    const loginTtl = Reflect.getMetadata('THROTTLER:TTLdefault', AuthController.prototype.login);
    const mfaLimit = Reflect.getMetadata('THROTTLER:LIMITdefault', AuthController.prototype.verifyMfa);
    expect(loginLimit).toBeGreaterThan(0);
    expect(loginTtl).toBe(60_000);
    expect(mfaLimit).toBeGreaterThan(0);
  });
});
