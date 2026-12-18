import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ERROR_CODES, type AcceptInviteInput, type LoginInput } from '@sms/shared';
import * as argon2 from 'argon2';
import { randomUUID } from 'crypto';
import { createGuardrails, generateSecret, generateURI, verifySync } from 'otplib';
import * as QRCode from 'qrcode';
import type { AppEnv } from '../../common/config/env.config';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { RedisService } from '../../common/redis/redis.service';
import { AuditService } from '../audit/audit.service';
import { AuthRepository } from './auth.repository';

export interface RequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

export interface IssuedAuthCookies {
  accessToken: string;
  refreshToken?: string;
  accessMaxAgeMs: number;
  refreshMaxAgeMs?: number;
}

const TOTP_GUARDRAILS = createGuardrails({ MIN_SECRET_BYTES: 10 });

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_BASE_MINUTES = 15;

export const ARGON2ID_HASH_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65_536, // 64 MiB
  timeCost: 3,
  parallelism: 4,
  hashLength: 32,
} as const;

@Injectable()
export class AuthService {
  constructor(
    private readonly authRepo: AuthRepository,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService<AppEnv, true>,
    private readonly crypto: CryptoService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
  ) {}

  async login(input: LoginInput, meta: RequestMeta) {
    const emailLockKey = `lockout:email:${input.email}`;
    const redisLocked = await this.redis.getClient().get(emailLockKey);
    if (redisLocked) {
      throw new ForbiddenException({
        code: ERROR_CODES.ACCOUNT_LOCKED,
        message: 'Account temporarily locked due to repeated failed login attempts',
      });
    }

    const user = await this.authRepo.findUserByEmailForAuth(input.email);
    if (!user || user.status !== 'ACTIVE') {
      await this.audit.log({
        actorEmail: input.email,
        action: 'AUTH_LOGIN_FAILED',
        resource: 'auth',
        status: 'DENIED',
        ...meta,
        metadata: { reason: 'user_not_found_or_inactive' },
      });
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid email or password',
      });
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new ForbiddenException({
        code: ERROR_CODES.ACCOUNT_LOCKED,
        message: 'Account temporarily locked due to repeated failed login attempts',
      });
    }

    const validPassword = await argon2.verify(user.passwordHash, input.password);
    if (!validPassword) {
      const nextCount = user.failedLoginCount + 1;
      let lockedUntil: Date | null = null;
      if (nextCount >= MAX_FAILED_ATTEMPTS) {
        const multiplier = Math.min(4, Math.pow(2, Math.floor((nextCount - MAX_FAILED_ATTEMPTS) / 3)));
        const lockMinutes = LOCKOUT_BASE_MINUTES * multiplier;
        lockedUntil = new Date(Date.now() + lockMinutes * 60_000);
        await this.redis.getClient().set(emailLockKey, '1', 'EX', lockMinutes * 60);
      }
      await this.authRepo.recordFailedLogin(user.id, nextCount, lockedUntil);
      await this.audit.log({
        actorUserId: user.id,
        actorEmail: user.email,
        action: lockedUntil ? 'AUTH_LOCKOUT' : 'AUTH_LOGIN_FAILED',
        resource: 'auth',
        resourceId: user.id,
        status: 'DENIED',
        ...meta,
        metadata: { failedLoginCount: nextCount },
      });
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid email or password',
      });
    }

    await this.authRepo.recordSuccessfulLogin(user.id);
    const activeRoles = user.userRoles.map((ur) => ur.role).filter((r) => !r.deletedAt);
    const mfaRequiredForRole = activeRoles.some((r) => r.mfaRequired);

    const sessionId = randomUUID();
    if (mfaRequiredForRole && !user.mfaEnabled) {
      const accessToken = await this.signAccessToken({
        sub: user.id,
        email: user.email,
        sid: sessionId,
        mfaVerified: false,
        purpose: 'mfa_setup',
      });
      return {
        status: 'MFA_ENROLLMENT_REQUIRED' as const,
        cookies: { accessToken, accessMaxAgeMs: 600_000 } satisfies IssuedAuthCookies,
      };
    }

    if (user.mfaEnabled) {
      const accessToken = await this.signAccessToken({
        sub: user.id,
        email: user.email,
        sid: sessionId,
        mfaVerified: false,
        purpose: 'mfa_pending',
      });
      return {
        status: 'MFA_REQUIRED' as const,
        cookies: { accessToken, accessMaxAgeMs: 300_000 } satisfies IssuedAuthCookies,
      };
    }

    const cookies = await this.issueFullSessionCookies(user.id, user.email, false, meta);
    await this.audit.log({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: activeRoles.map((r) => r.code).join(','),
      action: 'AUTH_LOGIN_SUCCESS',
      resource: 'auth',
      resourceId: user.id,
      status: 'SUCCESS',
      ...meta,
    });

    return {
      status: 'AUTHENTICATED' as const,
      cookies,
    };
  }

  async setupMfa(user: AuthenticatedUser) {
    const secret = generateSecret();
    const otpauthUrl = generateURI({
      issuer: 'SchoolManagementSystem',
      label: user.email,
      secret,
    });
    const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl);

    await this.redis
      .getClient()
      .set(`mfa:pending-setup:${user.userId}`, this.crypto.encryptField(secret), 'EX', 600);

    return { secret, otpauthUrl, qrCodeDataUrl };
  }

  async enableMfa(user: AuthenticatedUser, token: string, meta: RequestMeta) {
    const encryptedPending = await this.redis.getClient().get(`mfa:pending-setup:${user.userId}`);
    if (!encryptedPending) {
      throw new BadRequestException({
        code: ERROR_CODES.MFA_INVALID,
        message: 'MFA setup session expired; please initiate setup again',
      });
    }

    const secret = this.crypto.decryptField(encryptedPending);
    const isValid =
      /^\d{6}$/.test(token) &&
      verifySync({ token, secret, epochTolerance: 30, guardrails: TOTP_GUARDRAILS }).valid;
    if (!isValid) {
      throw new UnauthorizedException({
        code: ERROR_CODES.MFA_INVALID,
        message: 'Invalid TOTP verification code',
      });
    }

    const backupCodes = Array.from({ length: 10 }, () => this.crypto.randomToken(6).toUpperCase());
    const backupHashes = await Promise.all(
      backupCodes.map((c) => argon2.hash(c, ARGON2ID_HASH_OPTIONS)),
    );

    await this.authRepo.enableMfa(user.userId, encryptedPending, backupHashes);
    await this.redis.getClient().del(`mfa:pending-setup:${user.userId}`);

    const cookies = await this.issueFullSessionCookies(user.userId, user.email, true, meta);
    await this.audit.log({
      actorUserId: user.userId,
      actorEmail: user.email,
      actorRole: user.roleCodes.join(','),
      action: 'AUTH_MFA_ENABLED',
      resource: 'auth',
      resourceId: user.userId,
      status: 'SUCCESS',
      ...meta,
    });

    return { backupCodes, cookies };
  }

  async verifyMfa(user: AuthenticatedUser, token: string, meta: RequestMeta) {
    const record = await this.authRepo.findUserById(user.userId);
    if (!record || !record.mfaEnabled || !record.totpSecretEncrypted) {
      throw new BadRequestException({
        code: ERROR_CODES.MFA_INVALID,
        message: 'MFA is not configured for this user',
      });
    }

    const secret = this.crypto.decryptField(record.totpSecretEncrypted);
    let verified =
      /^\d{6}$/.test(token) &&
      verifySync({ token, secret, epochTolerance: 30, guardrails: TOTP_GUARDRAILS }).valid;

    if (!verified && Array.isArray(record.mfaBackupCodesHash)) {
      const hashes = record.mfaBackupCodesHash as string[];
      for (let i = 0; i < hashes.length; i++) {
        const hash = hashes[i];
        if (hash && (await argon2.verify(hash, token.toUpperCase()))) {
          verified = true;
          const remaining = [...hashes.slice(0, i), ...hashes.slice(i + 1)];
          await this.authRepo.updateBackupCodes(record.id, remaining);
          break;
        }
      }
    }

    if (!verified) {
      await this.audit.log({
        actorUserId: user.userId,
        actorEmail: user.email,
        action: 'AUTH_MFA_FAILED',
        resource: 'auth',
        resourceId: user.userId,
        status: 'DENIED',
        ...meta,
      });
      throw new UnauthorizedException({
        code: ERROR_CODES.MFA_INVALID,
        message: 'Invalid MFA token or backup code',
      });
    }

    const cookies = await this.issueFullSessionCookies(record.id, record.email, true, meta);
    await this.audit.log({
      actorUserId: record.id,
      actorEmail: record.email,
      actorRole: user.roleCodes.join(','),
      action: 'AUTH_MFA_VERIFIED',
      resource: 'auth',
      resourceId: record.id,
      status: 'SUCCESS',
      ...meta,
    });

    return { cookies };
  }

  async refresh(refreshToken: string | undefined, meta: RequestMeta): Promise<IssuedAuthCookies> {
    if (!refreshToken) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Missing refresh token',
      });
    }

    const tokenHash = this.crypto.sha256(refreshToken);
    const existing = await this.authRepo.findSessionByTokenHash(tokenHash);

    if (!existing) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid refresh token',
      });
    }

    // Reuse detection: presenting an already rotated or revoked refresh token revokes the entire family
    if (existing.revokedAt || existing.replacedById) {
      const revokedIds = await this.authRepo.revokeFamily(existing.familyId);
      const ttl = this.config.get('JWT_ACCESS_TTL_SECONDS', { infer: true });
      await Promise.all(
        revokedIds.map((sid) =>
          this.redis.getClient().set(`revoked:session:${sid}`, '1', 'EX', ttl),
        ),
      );
      await this.audit.log({
        actorUserId: existing.userId,
        actorEmail: existing.user.email,
        action: 'AUTH_TOKEN_REUSE_DETECTED',
        resource: 'auth',
        resourceId: existing.familyId,
        status: 'DENIED',
        ...meta,
      });
      throw new UnauthorizedException({
        code: ERROR_CODES.TOKEN_REUSE_DETECTED,
        message: 'Refresh token reuse detected; session family revoked',
      });
    }

    if (existing.expiresAt < new Date() || existing.user.status !== 'ACTIVE' || existing.user.deletedAt) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Refresh token expired or account inactive',
      });
    }

    const newSessionId = randomUUID();
    const rawNewRefresh = this.crypto.randomToken(48);
    const refreshDays = this.config.get('REFRESH_TOKEN_TTL_DAYS', { infer: true });
    const refreshMaxAgeMs = refreshDays * 86_400_000;

    await this.authRepo.rotateSession(existing.id, {
      id: newSessionId,
      userId: existing.userId,
      familyId: existing.familyId,
      refreshTokenHash: this.crypto.sha256(rawNewRefresh),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      expiresAt: new Date(Date.now() + refreshMaxAgeMs),
    });

    const accessTtl = this.config.get('JWT_ACCESS_TTL_SECONDS', { infer: true });
    const accessToken = await this.signAccessToken({
      sub: existing.userId,
      email: existing.user.email,
      sid: newSessionId,
      mfaVerified: existing.user.mfaEnabled,
      purpose: 'access',
    });

    return {
      accessToken,
      refreshToken: rawNewRefresh,
      accessMaxAgeMs: accessTtl * 1000,
      refreshMaxAgeMs,
    };
  }

  async logout(user: AuthenticatedUser, meta: RequestMeta): Promise<void> {
    if (user.sessionId) {
      await this.authRepo.revokeSession(user.sessionId);
      const ttl = this.config.get('JWT_ACCESS_TTL_SECONDS', { infer: true });
      await this.redis.getClient().set(`revoked:session:${user.sessionId}`, '1', 'EX', ttl);
    }
    await this.audit.log({
      actorUserId: user.userId,
      actorEmail: user.email,
      actorRole: user.roleCodes.join(','),
      action: 'AUTH_LOGOUT',
      resource: 'auth',
      resourceId: user.userId,
      status: 'SUCCESS',
      ...meta,
    });
  }

  async getMe(user: AuthenticatedUser) {
    const dbUser = await this.authRepo.findUserById(user.userId);
    return {
      id: user.userId,
      email: user.email,
      firstName: dbUser?.firstName ?? '',
      lastName: dbUser?.lastName ?? '',
      locale: dbUser?.locale ?? 'en',
      mfaEnabled: dbUser?.mfaEnabled ?? false,
      mfaVerified: user.mfaVerified,
      tokenPurpose: user.tokenPurpose,
      roleCodes: user.roleCodes,
      permissions: user.permissions,
    };
  }

  async acceptInvite(input: AcceptInviteInput, meta: RequestMeta) {
    const tokenHash = this.crypto.sha256(input.token);
    const passwordHash = await argon2.hash(input.password, ARGON2ID_HASH_OPTIONS);
    const consumed = await this.authRepo.consumeInviteAndSetPassword(
      tokenHash,
      passwordHash,
      input.email,
    );

    if (!consumed) {
      await this.audit.log({
        actorEmail: input.email,
        action: 'AUTH_INVITE_INVALID',
        resource: 'auth',
        status: 'DENIED',
        ...meta,
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid or expired invitation token',
      });
    }

    await this.audit.log({
      actorUserId: consumed.userId,
      actorEmail: consumed.email,
      action: 'AUTH_INVITE_ACCEPTED',
      resource: 'auth',
      resourceId: consumed.userId,
      status: 'SUCCESS',
      ...meta,
      metadata: { mfaEnrollmentRequired: consumed.mfaRequired },
    });

    return {
      status: 'INVITE_ACCEPTED' as const,
      email: consumed.email,
      mfaEnrollmentRequired: consumed.mfaRequired,
    };
  }

  private async issueFullSessionCookies(
    userId: string,
    email: string,
    mfaVerified: boolean,
    meta: RequestMeta,
  ): Promise<IssuedAuthCookies> {
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const rawRefresh = this.crypto.randomToken(48);
    const refreshDays = this.config.get('REFRESH_TOKEN_TTL_DAYS', { infer: true });
    const refreshMaxAgeMs = refreshDays * 86_400_000;
    const accessTtl = this.config.get('JWT_ACCESS_TTL_SECONDS', { infer: true });

    await this.authRepo.createSession({
      id: sessionId,
      userId,
      familyId,
      refreshTokenHash: this.crypto.sha256(rawRefresh),
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      expiresAt: new Date(Date.now() + refreshMaxAgeMs),
    });

    const accessToken = await this.signAccessToken({
      sub: userId,
      email,
      sid: sessionId,
      mfaVerified,
      purpose: 'access',
    });

    return {
      accessToken,
      refreshToken: rawRefresh,
      accessMaxAgeMs: accessTtl * 1000,
      refreshMaxAgeMs,
    };
  }

  private signAccessToken(payload: {
    sub: string;
    email: string;
    sid: string;
    mfaVerified: boolean;
    purpose: 'access' | 'mfa_pending' | 'mfa_setup';
  }): Promise<string> {
    const expiresIn =
      payload.purpose === 'access'
        ? this.config.get('JWT_ACCESS_TTL_SECONDS', { infer: true })
        : payload.purpose === 'mfa_setup'
          ? 600
          : 300;
    return this.jwtService.signAsync(payload, {
      secret: this.config.get('JWT_ACCESS_SECRET', { infer: true }),
      algorithm: 'HS256',
      issuer: this.config.get('JWT_ISSUER', { infer: true }),
      audience: this.config.get('JWT_AUDIENCE', { infer: true }),
      expiresIn,
      jwtid: randomUUID(),
    });
  }
}
