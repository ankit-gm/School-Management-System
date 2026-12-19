import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ERROR_CODES,
  RESOURCES,
  type CreateDsarInput,
  type ExecuteDsarInput,
  type PaginationQuery,
  type RunRetentionInput,
  type SetStudentLegalHoldInput,
  type VerifyDsarIdentityInput,
  type WithdrawConsentInput,
} from '@sms/shared';
import * as argon2 from 'argon2';
import { randomUUID } from 'crypto';
import { createGuardrails, verifySync } from 'otplib';
import type { AppEnv } from '../../common/config/env.config';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { RedisService } from '../../common/redis/redis.service';
import { StorageService } from '../../common/storage/storage.service';
import { AuditService } from '../audit/audit.service';
import { PublicContentPurgeService } from '../public-content/public-content-purge.service';
import { appendExternalErasureLedger } from './erasure-ledger';
import {
  createConsentWithdrawalError,
  resolveConsentPurgePaths,
  shouldTriggerConsentContentPurge,
} from './privacy-consent-policy';
import { PrivacyRepository } from './privacy.repository';

export interface PrivacyRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

const EXPORT_URL_TTL_SECONDS = 300;
const DSAR_RATE_LIMIT_PER_WINDOW = 5;

@Injectable()
export class PrivacyService {
  private readonly erasureGraceDays: number;
  private readonly erasureLedgerPath?: string;
  private readonly erasureLedgerHmacSecret: string;

  constructor(
    private readonly repo: PrivacyRepository,
    private readonly crypto: CryptoService,
    private readonly storage: StorageService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly purgeService: PublicContentPurgeService,
    config: ConfigService<AppEnv, true>,
  ) {
    this.erasureGraceDays = config.get('ERASURE_GRACE_PERIOD_DAYS', { infer: true });
    this.erasureLedgerPath =
      config.get('ERASURE_LEDGER_PATH', { infer: true }) ?? process.env['ERASURE_LEDGER_PATH'];
    this.erasureLedgerHmacSecret =
      config.get('ERASURE_LEDGER_HMAC_SECRET', { infer: true }) ??
      config.get('BLIND_INDEX_HMAC_SECRET', { infer: true });
  }

  listDsarRequests(actor: AuthenticatedUser, query?: Partial<PaginationQuery>) {
    return this.repo.listDsarRequests({ userId: actor.userId, roleCodes: actor.roleCodes }, query);
  }

  async createDsarRequest(
    actor: AuthenticatedUser,
    input: CreateDsarInput,
    meta: PrivacyRequestMeta,
  ) {
    const rateKey = `privacy:dsar-rate:${actor.userId}`;
    const client = this.redis.getClient();
    const count = await client.incr(rateKey);
    if (count === 1) {
      await client.expire(rateKey, 3600);
    }
    if (count > DSAR_RATE_LIMIT_PER_WINDOW) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PRIVACY_DSAR_RATE_LIMITED',
        resource: RESOURCES.PRIVACY_DSAR,
        status: 'DENIED',
        ...meta,
      });
      throw new HttpException(
        {
          code: ERROR_CODES.RATE_LIMITED,
          message: 'DSAR submission rate limit exceeded; please retry later',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    const resolved = await this.repo.resolveDsarTarget(rlsActor, {
      targetUserId: input.targetUserId,
      targetStudentId: input.targetStudentId,
    });

    if ('forbidden' in resolved) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PRIVACY_DSAR_CROSS_SCOPE_DENIED',
        resource: RESOURCES.PRIVACY_DSAR,
        resourceId: input.targetStudentId ?? input.targetUserId,
        status: 'DENIED',
        ...meta,
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'You may only submit privacy requests for yourself or linked children',
      });
    }
    if ('notFound' in resolved) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Target user or student not found',
      });
    }

    const dsar = await this.repo.createDsarRequest(rlsActor, {
      targetUserId: resolved.targetUserId,
      targetStudentId: resolved.targetStudentId,
      type: input.type,
      reason: input.reason,
    });

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PRIVACY_DSAR_CREATED',
      resource: RESOURCES.PRIVACY_DSAR,
      resourceId: dsar.id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        type: input.type,
        targetUserId: resolved.targetUserId,
        targetStudentId: resolved.targetStudentId,
      },
    });

    return dsar;
  }

  async verifyDsarIdentity(
    actor: AuthenticatedUser,
    id: string,
    input: VerifyDsarIdentityInput,
    meta: PrivacyRequestMeta,
  ) {
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    const dsar = await this.repo.findDsarById(rlsActor, id);
    if (!dsar) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'DSAR request not found',
      });
    }

    const isAdmin =
      actor.roleCodes.includes('SUPER_ADMIN') || actor.roleCodes.includes('PRINCIPAL');
    if (dsar.requestedById !== actor.userId && !isAdmin) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Cannot verify identity for another requester DSAR',
      });
    }

    if (!input.password && !input.totpCode) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Password or TOTP code is required for DSAR identity re-verification',
      });
    }

    const secrets = await this.repo.getUserAuthSecrets(actor.userId);
    if (!secrets) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'User account not found',
      });
    }

    let verifiedMethod: string | null = null;
    if (input.password) {
      const ok = await argon2.verify(secrets.passwordHash, input.password);
      if (ok) verifiedMethod = 'PASSWORD_REAUTH';
    } else if (input.totpCode && secrets.mfaEnabled && secrets.totpSecretEncrypted) {
      const totpSecret = this.crypto.decryptField(secrets.totpSecretEncrypted);
      if (
        /^\d{6}$/.test(input.totpCode) &&
        verifySync({
          token: input.totpCode,
          secret: totpSecret,
          epochTolerance: 30,
          guardrails: createGuardrails({ MIN_SECRET_BYTES: 10 }),
        }).valid
      ) {
        verifiedMethod = 'TOTP_REAUTH';
      }
    }

    if (!verifiedMethod) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PRIVACY_DSAR_IDENTITY_FAILED',
        resource: RESOURCES.PRIVACY_DSAR,
        resourceId: id,
        status: 'DENIED',
        ...meta,
      });
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'DSAR identity re-verification failed',
      });
    }

    const updated = await this.repo.markDsarIdentityVerified(rlsActor, id, verifiedMethod);
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PRIVACY_DSAR_IDENTITY_VERIFIED',
      resource: RESOURCES.PRIVACY_DSAR,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { verifiedMethod },
    });

    return updated;
  }

  async setStudentLegalHold(
    actor: AuthenticatedUser,
    studentId: string,
    input: SetStudentLegalHoldInput,
    meta: PrivacyRequestMeta,
  ) {
    const updated = await this.repo.setStudentLegalHold(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      studentId,
      input.legalHold,
      input.legalHoldReason,
    );
    if (!updated) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Student not found' });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PRIVACY_LEGAL_HOLD_UPDATED',
      resource: RESOURCES.PRIVACY_DSAR,
      resourceId: studentId,
      status: 'SUCCESS',
      ...meta,
      metadata: { legalHold: input.legalHold, legalHoldReason: input.legalHoldReason },
    });
    return updated;
  }

  async executeDsar(
    actor: AuthenticatedUser,
    id: string,
    input: ExecuteDsarInput,
    meta: PrivacyRequestMeta,
  ) {
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    const dsar = await this.repo.findDsarById(rlsActor, id);
    if (!dsar) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'DSAR request not found',
      });
    }

    if (dsar.status === 'COMPLETED' || dsar.status === 'REJECTED') {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'DSAR request has already been finalized',
      });
    }

    if (input.decision === 'REJECT') {
      const rejected = await this.repo.rejectDsarRequest(rlsActor, id, input.notes);
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PRIVACY_DSAR_REJECTED',
        resource: RESOURCES.PRIVACY_DSAR,
        resourceId: id,
        status: 'SUCCESS',
        ...meta,
      });
      return rejected;
    }

    if (dsar.type === 'EXPORT') {
      if (input.decision !== 'COMPLETE' || dsar.status !== 'IDENTITY_VERIFIED') {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Export DSAR must be IDENTITY_VERIFIED and finalized with decision=COMPLETE',
        });
      }
      const exportBundle = await this.repo.buildDsarExportBundle(
        dsar.targetUserId,
        dsar.targetStudentId,
      );
      const exportObjectKey = `privacy-exports/${dsar.id}/${randomUUID()}.json`;
      const exportExpiresAt = new Date(Date.now() + EXPORT_URL_TTL_SECONDS * 1000);
      const updated = await this.repo.markDsarExportCompleted(
        rlsActor,
        id,
        exportObjectKey,
        exportExpiresAt,
        input.notes,
      );
      const downloadUrl = await this.storage.getPresignedDownloadUrl(exportObjectKey, {
        downloadFileName: `dsar-export-${dsar.id}.json`,
        expiresInSeconds: EXPORT_URL_TTL_SECONDS,
      });

      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PRIVACY_DSAR_EXPORT_COMPLETED',
        resource: RESOURCES.PRIVACY_DSAR,
        resourceId: id,
        status: 'SUCCESS',
        ...meta,
        metadata: { exportExpiresAt: exportExpiresAt.toISOString() },
      });

      return {
        request: updated,
        downloadUrl,
        expiresAt: exportExpiresAt.toISOString(),
        expiresInSeconds: EXPORT_URL_TTL_SECONDS,
        exportBundle,
      };
    }

    // ERASURE workflow:
    // Stage 1: First approver triggers APPROVE_ERASURE -> legal hold check -> sets GRACE_PERIOD
    if (input.decision === 'APPROVE_ERASURE') {
      if (dsar.status !== 'IDENTITY_VERIFIED') {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Requester identity must be re-verified before starting erasure grace period',
        });
      }
      const hold = await this.repo.checkLegalHoldForDsar(dsar.targetStudentId);
      const scheduledFor = new Date(Date.now() + this.erasureGraceDays * 86_400_000);
      const updated = await this.repo.scheduleErasureGracePeriod(
        rlsActor,
        id,
        scheduledFor,
        hold.reason,
        hold.active,
        input.notes,
      );
      if (hold.active) {
        await this.audit.log({
          actorUserId: actor.userId,
          actorEmail: actor.email,
          actorRole: actor.roleCodes.join(','),
          action: 'PRIVACY_ERASURE_BLOCKED_LEGAL_HOLD',
          resource: RESOURCES.PRIVACY_DSAR,
          resourceId: id,
          status: 'DENIED',
          ...meta,
          metadata: { legalHoldReason: hold.reason },
        });
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: `Erasure blocked by active legal hold: ${hold.reason}`,
        });
      }
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PRIVACY_ERASURE_GRACE_PERIOD_STARTED',
        resource: RESOURCES.PRIVACY_DSAR,
        resourceId: id,
        status: 'SUCCESS',
        ...meta,
        metadata: { scheduledFor: scheduledFor.toISOString(), graceDays: this.erasureGraceDays },
      });
      return { request: updated };
    }

    // Stage 2: Second approver executes COMPLETE after grace period elapses and re-verifying legal hold
    if (dsar.status !== 'GRACE_PERIOD') {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Erasure must first complete APPROVE_ERASURE and grace period before execution',
      });
    }
    if (dsar.processedById === actor.userId || dsar.requestedById === actor.userId) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PRIVACY_ERASURE_SECOND_APPROVER_DENIED',
        resource: RESOURCES.PRIVACY_DSAR,
        resourceId: id,
        status: 'DENIED',
        ...meta,
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Dual-control required: erasure completion must be approved by a second distinct reviewer',
      });
    }
    if (dsar.scheduledFor && dsar.scheduledFor > new Date()) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: `Erasure grace period has not elapsed until ${dsar.scheduledFor.toISOString()}`,
      });
    }
    const hold = await this.repo.checkLegalHoldForDsar(dsar.targetStudentId);
    if (hold.active) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PRIVACY_ERASURE_BLOCKED_LEGAL_HOLD',
        resource: RESOURCES.PRIVACY_DSAR,
        resourceId: id,
        status: 'DENIED',
        ...meta,
        metadata: { legalHoldReason: hold.reason },
      });
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: `Erasure blocked by active legal hold: ${hold.reason}`,
      });
    }

    const updated = await this.repo.executeDsarErasureTx(rlsActor, dsar, input.notes);

    const ledgerPath = this.erasureLedgerPath ?? process.env['ERASURE_LEDGER_PATH'];
    if (ledgerPath) {
      appendExternalErasureLedger(ledgerPath, {
        dsarId: id,
        targetUserId: dsar.targetUserId,
        targetStudentId: dsar.targetStudentId,
        executedAt: updated.completedAt?.toISOString() ?? new Date().toISOString(),
        hmacSecret: process.env['ERASURE_LEDGER_HMAC_SECRET'] ?? this.erasureLedgerHmacSecret,
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PRIVACY_DSAR_ERASURE_COMPLETED',
      resource: RESOURCES.PRIVACY_DSAR,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        retentionExceptions: updated.retentionExceptions as Record<string, unknown>,
        anonymisationManifest: updated.anonymisationManifest as Record<string, unknown>,
      },
    });
    if (dsar.targetStudentId) {
      await this.purgeService
        .requestPurge({
          paths: ['/en', '/hi', '/en/gallery', '/hi/gallery', '/en/news', '/hi/news'],
          reason: 'dsar_student_erasure',
          triggeredByUserId: actor.userId,
          requestId: meta.requestId,
        })
        .catch(() => undefined);
    }
    return { request: updated };
  }

  async getExportDownloadUrl(
    actor: AuthenticatedUser,
    id: string,
    meta: PrivacyRequestMeta,
  ) {
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    const dsar = await this.repo.findDsarById(rlsActor, id);
    if (!dsar) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Completed DSAR export not found',
      });
    }

    const res = await this.repo.consumeExportDownloadOnce(rlsActor, id);
    if ('notFound' in res) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Completed DSAR export not found',
      });
    }
    if ('expired' in res) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Signed DSAR export URL has expired; generate a new export request',
      });
    }
    if ('alreadyDownloaded' in res) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PRIVACY_DSAR_EXPORT_REPLAY_BLOCKED',
        resource: RESOURCES.PRIVACY_DSAR,
        resourceId: id,
        status: 'DENIED',
        ...meta,
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'DSAR export link is single-use and has already been downloaded',
      });
    }

    const remainingSeconds = Math.max(
      10,
      Math.floor((res.exportExpiresAt.getTime() - Date.now()) / 1000),
    );
    const downloadUrl = await this.storage.getPresignedDownloadUrl(res.exportObjectKey, {
      downloadFileName: `dsar-export-${id}.json`,
      expiresInSeconds: remainingSeconds,
    });
    const exportBundle = await this.repo.buildDsarExportBundle(
      dsar.targetUserId,
      dsar.targetStudentId,
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PRIVACY_DSAR_EXPORT_DOWNLOADED',
      resource: RESOURCES.PRIVACY_DSAR,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
    });

    return {
      downloadUrl,
      singleUseConsumed: true,
      expiresAt: res.exportExpiresAt.toISOString(),
      expiresInSeconds: remainingSeconds,
      exportBundle,
    };
  }

  listConsents(actor: AuthenticatedUser, query?: Partial<PaginationQuery>) {
    return this.repo.listConsents({ userId: actor.userId, roleCodes: actor.roleCodes }, query);
  }

  async withdrawConsent(
    actor: AuthenticatedUser,
    input: WithdrawConsentInput,
    meta: PrivacyRequestMeta,
  ) {
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    const res = await this.repo.withdrawConsentTx(rlsActor, input);

    if ('forbidden' in res || 'notFound' in res) {
      if ('forbidden' in res) {
        await this.audit.log({
          actorUserId: actor.userId,
          actorEmail: actor.email,
          actorRole: actor.roleCodes.join(','),
          action: 'PRIVACY_CONSENT_WITHDRAW_DENIED',
          resource: RESOURCES.PRIVACY_DSAR,
          resourceId: input.studentId,
          status: 'DENIED',
          ...meta,
        });
      }
      throw createConsentWithdrawalError(res);
    }

    const summary = res.publicContentUnpublished;

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PRIVACY_CONSENT_WITHDRAWN',
      resource: RESOURCES.PRIVACY_DSAR,
      resourceId: input.studentId,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        purpose: input.purpose,
        reason: input.reason,
        disabledNonEssentialCommsForGuardians: res.disabledNonEssentialCommsForGuardians,
        unpublishedGalleryCount: summary.unpublishedGalleryCount,
        unpublishedNewsCount: summary.unpublishedNewsCount,
        disabledMediaCount: summary.disabledMediaCount,
      },
    });

    if (shouldTriggerConsentContentPurge(summary)) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PUBLIC_CONTENT_CONSENT_AUTO_UNPUBLISH',
        resource: RESOURCES.CONTENT,
        resourceId: input.studentId,
        status: 'SUCCESS',
        ...meta,
        metadata: summary,
      });

      // Async CDN/ISR purge only; DB unpublish is already committed above
      await this.purgeService
        .requestPurge({
          paths: resolveConsentPurgePaths(summary),
          reason: 'parental_consent_withdrawn',
          triggeredByUserId: actor.userId,
          requestId: meta.requestId,
        })
        .catch(() => undefined);
    }

    return res;
  }

  async runRetention(
    actor: AuthenticatedUser | null,
    input: RunRetentionInput,
    meta: PrivacyRequestMeta,
  ) {
    if (!input.dryRun && !input.confirmExecution) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message:
          'Retention defaults to dryRun=true. Non-dry-run deletion requires explicit confirmExecution=true and an authenticated approver.',
      });
    }

    if (!input.dryRun && !actor) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Non-dry-run retention execution requires an explicit recorded approver',
      });
    }

    const summary = await this.repo.runRetentionCleanup(input);
    if (!input.dryRun && summary.deletedResumeObjectKeys.length > 0) {
      for (const objKey of summary.deletedResumeObjectKeys) {
        await this.storage.deleteObject(objKey).catch(() => undefined);
      }
    }
    const result = {
      ...summary,
      approvedByUserId: actor?.userId ?? null,
      approvedByEmail: actor?.email ?? null,
    };

    await this.audit.log({
      actorUserId: actor?.userId,
      actorEmail: actor?.email,
      actorRole: actor?.roleCodes.join(',') ?? 'RETENTION_SCHEDULED_DRY_RUN',
      action: input.dryRun ? 'PRIVACY_RETENTION_DRY_RUN' : 'PRIVACY_RETENTION_EXECUTED',
      resource: RESOURCES.PRIVACY_DSAR,
      status: 'SUCCESS',
      ...meta,
      metadata: result,
    });
    return result;
  }
}
