import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ROLE_CODES } from '@sms/shared';
import * as argon2 from 'argon2';
import { generateSync } from 'otplib';
import { describe, expect, it, vi } from 'vitest';
import type { AppEnv } from '../../common/config/env.config';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { AuthService } from './auth.service';

describe('AuthService Unit Tests', () => {
  const config = {
    get: (key: string) => {
      if (key === 'JWT_ACCESS_SECRET') return 'test_jwt_secret_min_32_characters_long';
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

  it('locks accounts on Redis flag, future lockedUntil, or repeated failed password attempts', async () => {
    const { service, authRepo, redisStore, audit } = makeHarness();

    redisStore.set('lockout:email:locked@school.local', '1');
    await expect(
      service.login({ email: 'locked@school.local', password: 'pw' }, {}),
    ).rejects.toThrow(ForbiddenException);

    authRepo.findUserByEmailForAuth.mockResolvedValueOnce(null);
    await expect(service.login({ email: 'missing@school.local', password: 'pw' }, {})).rejects.toThrow(
      UnauthorizedException,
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
    await expect(service.login({ email: 'u1@school.local', password: 'pw' }, {})).rejects.toThrow(
      ForbiddenException,
    );

    const passwordHash = await argon2.hash('CorrectPassword123!');
    authRepo.findUserByEmailForAuth.mockResolvedValueOnce({
      id: 'u2',
      email: 'u2@school.local',
      status: 'ACTIVE',
      lockedUntil: null,
      failedLoginCount: 4,
      passwordHash,
      userRoles: [],
    });
    await expect(service.login({ email: 'u2@school.local', password: 'WrongPassword!' }, {})).rejects.toThrow(
      UnauthorizedException,
    );
    expect(authRepo.recordFailedLogin).toHaveBeenCalledWith('u2', 5, expect.any(Date));
    expect(redisStore.get('lockout:email:u2@school.local')).toBe('1');
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'AUTH_LOCKOUT' }));
  });

  it('handles MFA enrollment required, MFA pending, and direct login paths', async () => {
    const { service, authRepo } = makeHarness();
    const passwordHash = await argon2.hash('ValidPass123!');

    authRepo.findUserByEmailForAuth.mockResolvedValueOnce({
      id: 'u-admin',
      email: 'admin@school.local',
      status: 'ACTIVE',
      lockedUntil: null,
      failedLoginCount: 0,
      passwordHash,
      mfaEnabled: false,
      userRoles: [{ role: { code: ROLE_CODES.PRINCIPAL, deletedAt: null, mfaRequired: true } }],
    });
    const resSetup = await service.login({ email: 'admin@school.local', password: 'ValidPass123!' }, {});
    expect(resSetup.status).toBe('MFA_ENROLLMENT_REQUIRED');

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
    expect(resPending.status).toBe('MFA_REQUIRED');

    authRepo.findUserByEmailForAuth.mockResolvedValueOnce({
      id: 'u-teacher',
      email: 'teacher@school.local',
      status: 'ACTIVE',
      lockedUntil: null,
      failedLoginCount: 0,
      passwordHash,
      mfaEnabled: false,
      userRoles: [{ role: { code: ROLE_CODES.TEACHER, deletedAt: null, mfaRequired: false } }],
    });
    const resOk = await service.login({ email: 'teacher@school.local', password: 'ValidPass123!' }, {});
    expect(resOk.status).toBe('AUTHENTICATED');
  });

  it('completes MFA setup, enablement, backup code consumption, and verification failure auditing', async () => {
    const { service, authRepo, audit } = makeHarness();

    await expect(service.enableMfa(actor, '123456', {})).rejects.toThrow(BadRequestException);

    const setup = await service.setupMfa(actor);
    expect(setup.qrCodeDataUrl).toContain('data:image/png;base64');

    await expect(service.enableMfa(actor, '000000', {})).rejects.toThrow(UnauthorizedException);

    const validTotp = generateSync({ secret: setup.secret });
    const enabled = await service.enableMfa(actor, validTotp, {});
    expect(enabled.backupCodes).toHaveLength(10);
    expect(authRepo.enableMfa).toHaveBeenCalledTimes(1);

    authRepo.findUserById.mockResolvedValueOnce(null);
    await expect(service.verifyMfa(actor, '123456', {})).rejects.toThrow(BadRequestException);

    const backupHash = await argon2.hash('BACKUP123456', { type: argon2.argon2id });
    const encSecret = crypto.encryptField(setup.secret);
    authRepo.findUserById.mockResolvedValue({
      id: actor.userId,
      email: actor.email,
      mfaEnabled: true,
      totpSecretEncrypted: encSecret,
      mfaBackupCodesHash: [backupHash],
    });

    const verifiedBackup = await service.verifyMfa(actor, 'backup123456', {});
    expect(verifiedBackup.cookies.accessToken).toBe('signed-jwt-token');
    expect(authRepo.updateBackupCodes).toHaveBeenCalledWith(actor.userId, []);

    await expect(service.verifyMfa(actor, '000000', {})).rejects.toThrow(UnauthorizedException);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'AUTH_MFA_FAILED' }));
  });

  it('handles refresh token rotation, reuse detection family revocation, logout, getMe, and invite errors', async () => {
    const { service, authRepo, redisStore, audit } = makeHarness();

    await expect(service.refresh(undefined, {})).rejects.toThrow(UnauthorizedException);

    authRepo.findSessionByTokenHash.mockResolvedValueOnce(null);
    await expect(service.refresh('unknown-token', {})).rejects.toThrow(UnauthorizedException);

    authRepo.findSessionByTokenHash.mockResolvedValueOnce({
      id: 'sess-1',
      userId: 'u1',
      familyId: 'fam-1',
      revokedAt: new Date(),
      replacedById: null,
      user: { email: 'u1@school.local', status: 'ACTIVE', deletedAt: null, mfaEnabled: true },
    });
    await expect(service.refresh('reused-token', {})).rejects.toThrow(UnauthorizedException);
    expect(authRepo.revokeFamily).toHaveBeenCalledWith('fam-1');
    expect(redisStore.get('revoked:session:sid-a')).toBe('1');

    authRepo.findSessionByTokenHash.mockResolvedValueOnce({
      id: 'sess-2',
      userId: 'u1',
      familyId: 'fam-1',
      revokedAt: null,
      replacedById: null,
      expiresAt: new Date(Date.now() - 10_000),
      user: { email: 'u1@school.local', status: 'ACTIVE', deletedAt: null, mfaEnabled: true },
    });
    await expect(service.refresh('expired-token', {})).rejects.toThrow(UnauthorizedException);

    authRepo.findSessionByTokenHash.mockResolvedValueOnce({
      id: 'sess-3',
      userId: 'u1',
      familyId: 'fam-1',
      revokedAt: null,
      replacedById: null,
      expiresAt: new Date(Date.now() + 60_000),
      user: { email: 'u1@school.local', status: 'ACTIVE', deletedAt: null, mfaEnabled: true },
    });
    const rotated = await service.refresh('valid-token', {});
    expect(rotated.accessToken).toBe('signed-jwt-token');
    expect(authRepo.rotateSession).toHaveBeenCalledTimes(1);

    await service.logout(actor, {});
    expect(authRepo.revokeSession).toHaveBeenCalledWith('sid-1');
    expect(redisStore.get('revoked:session:sid-1')).toBe('1');

    authRepo.findUserById.mockResolvedValueOnce({
      firstName: 'Anita',
      lastName: 'Rao',
      locale: 'hi',
      mfaEnabled: true,
    });
    const me = await service.getMe(actor);
    expect(me).toMatchObject({ firstName: 'Anita', locale: 'hi', mfaEnabled: true });

    authRepo.consumeInviteAndSetPassword.mockResolvedValueOnce(null);
    await expect(
      service.acceptInvite({ email: 'new@school.local', token: 'bad-token', password: 'Password123!' }, {}),
    ).rejects.toThrow(BadRequestException);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'AUTH_INVITE_INVALID' }));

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
  });
});
