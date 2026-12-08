import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ERROR_CODES,
  RESOURCES,
  type CreateDsarInput,
  type ExecuteDsarInput,
  type RunRetentionInput,
  type VerifyDsarIdentityInput,
  type WithdrawConsentInput,
} from '@sms/shared';
import * as argon2 from 'argon2';
import { randomUUID } from 'crypto';
import { authenticator } from 'otplib';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { StorageService } from '../../common/storage/storage.service';
import { AuditService } from '../audit/audit.service';
import { PrivacyRepository } from './privacy.repository';

export interface PrivacyRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

const EXPORT_URL_TTL_SECONDS = 300;

@Injectable()
export class PrivacyService {
  constructor(
    private readonly repo: PrivacyRepository,
    private readonly crypto: CryptoService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  listDsarRequests(actor: AuthenticatedUser) {
    return this.repo.listDsarRequests({ userId: actor.userId, roleCodes: actor.roleCodes });
  }

  async createDsarRequest(
    actor: AuthenticatedUser,
    input: CreateDsarInput,
    meta: PrivacyRequestMeta,
  ) {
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
      authenticator.options = { window: 1 };
      if (authenticator.verify({ token: input.totpCode, secret: totpSecret })) {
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

    if (dsar.status !== 'IDENTITY_VERIFIED') {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Requester identity must be re-verified before executing DSAR export or erasure',
      });
    }

    if (dsar.type === 'EXPORT') {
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

    const updated = await this.repo.executeDsarErasureTx(rlsActor, dsar, input.notes);
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PRIVACY_DSAR_ERASURE_COMPLETED',
      resource: RESOURCES.PRIVACY_DSAR,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: updated.retentionExceptions as Record<string, unknown>,
    });
    return { request: updated };
  }

  async getExportDownloadUrl(
    actor: AuthenticatedUser,
    id: string,
    meta: PrivacyRequestMeta,
  ) {
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    const dsar = await this.repo.findDsarById(rlsActor, id);
    if (!dsar || dsar.type !== 'EXPORT' || dsar.status !== 'COMPLETED' || !dsar.exportObjectKey) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Completed DSAR export not found',
      });
    }

    if (!dsar.exportExpiresAt || dsar.exportExpiresAt <= new Date()) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Signed DSAR export URL has expired; generate a new export request',
      });
    }

    const remainingSeconds = Math.max(
      10,
      Math.floor((dsar.exportExpiresAt.getTime() - Date.now()) / 1000),
    );
    const downloadUrl = await this.storage.getPresignedDownloadUrl(dsar.exportObjectKey, {
      downloadFileName: `dsar-export-${dsar.id}.json`,
      expiresInSeconds: remainingSeconds,
    });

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
      expiresAt: dsar.exportExpiresAt.toISOString(),
      expiresInSeconds: remainingSeconds,
    };
  }

  listConsents(actor: AuthenticatedUser) {
    return this.repo.listConsents({ userId: actor.userId, roleCodes: actor.roleCodes });
  }

  async withdrawConsent(
    actor: AuthenticatedUser,
    input: WithdrawConsentInput,
    meta: PrivacyRequestMeta,
  ) {
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    const res = await this.repo.withdrawConsentTx(rlsActor, input);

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
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'You may only withdraw consent for linked children',
      });
    }
    if ('notFound' in res) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Student or linked guardian not found',
      });
    }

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
      },
    });

    return res;
  }

  async runRetention(
    actor: AuthenticatedUser | null,
    input: RunRetentionInput,
    meta: PrivacyRequestMeta,
  ) {
    const summary = await this.repo.runRetentionCleanup(input);
    await this.audit.log({
      actorUserId: actor?.userId,
      actorEmail: actor?.email,
      actorRole: actor?.roleCodes.join(',') ?? 'SYSTEM_RETENTION',
      action: 'PRIVACY_RETENTION_EXECUTED',
      resource: RESOURCES.PRIVACY_DSAR,
      status: 'SUCCESS',
      ...meta,
      metadata: summary,
    });
    return summary;
  }
}
