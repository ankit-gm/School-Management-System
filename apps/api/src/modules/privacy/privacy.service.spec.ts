import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ROLE_CODES } from '@sms/shared';
import * as argon2 from 'argon2';
import type { Job } from 'bullmq';
import { generateSecret, generateSync } from 'otplib';
import { describe, expect, it, vi } from 'vitest';
import type { AppEnv } from '../../common/config/env.config';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { PrivacyRetentionProcessor } from './privacy-retention.processor';
import {
  createConsentWithdrawalError,
  DEFAULT_CONSENT_PURGE_PATHS,
  resolveConsentPurgePaths,
  shouldTriggerConsentContentPurge,
} from './privacy-consent-policy';
import { PrivacyController } from './privacy.controller';
import { PrivacyRepository } from './privacy.repository';
import { PrivacyService } from './privacy.service';

describe('PrivacyService & PrivacyRetentionProcessor Unit Tests', () => {
  const config = {
    get: (key: string) => {
      if (key === 'ERASURE_GRACE_PERIOD_DAYS') return 14;
      if (key === 'REJECTED_APPLICATION_RETENTION_DAYS') return 90;
      if (key === 'MESSAGE_RETENTION_DAYS') return 180;
      if (key === 'ENCRYPTION_ACTIVE_KID') return 'k1';
      if (key === 'ENCRYPTION_KEYS_JSON') return '{"k1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}';
      if (key === 'BLIND_INDEX_HMAC_SECRET') return 'test_hmac_secret';
      return undefined;
    },
  } as unknown as ConfigService<AppEnv, true>;

  const crypto = new CryptoService(config);

  const parentActor: AuthenticatedUser = {
    userId: 'parent-1',
    email: 'parent@school.local',
    sessionId: 's1',
    roleCodes: [ROLE_CODES.PARENT],
    permissions: [],
    mfaVerified: false,
    tokenPurpose: 'access',
  };

  const principalActor: AuthenticatedUser = {
    userId: 'principal-1',
    email: 'principal@school.local',
    sessionId: 's2',
    roleCodes: [ROLE_CODES.PRINCIPAL],
    permissions: [],
    mfaVerified: true,
    tokenPurpose: 'access',
  };

  const superAdminActor: AuthenticatedUser = {
    userId: 'sa-1',
    email: 'sa@school.local',
    sessionId: 's3',
    roleCodes: [ROLE_CODES.SUPER_ADMIN],
    permissions: [],
    mfaVerified: true,
    tokenPurpose: 'access',
  };

  const makeHarness = () => {
    const counters = new Map<string, number>();
    const redis = {
      getClient: () => ({
        incr: vi.fn((k: string) => {
          const next = (counters.get(k) ?? 0) + 1;
          counters.set(k, next);
          return Promise.resolve(next);
        }),
        expire: vi.fn().mockResolvedValue(1),
      }),
    };
    const repo = {
      listDsarRequests: vi.fn().mockResolvedValue([]),
      resolveDsarTarget: vi.fn(),
      createDsarRequest: vi.fn(),
      findDsarById: vi.fn(),
      getUserAuthSecrets: vi.fn(),
      markDsarIdentityVerified: vi.fn(),
      setStudentLegalHold: vi.fn(),
      rejectDsarRequest: vi.fn(),
      buildDsarExportBundle: vi.fn().mockResolvedValue({ user: { id: 'u1' } }),
      markDsarExportCompleted: vi.fn().mockResolvedValue({ id: 'dsar-1', status: 'COMPLETED' }),
      checkLegalHoldForDsar: vi.fn(),
      scheduleErasureGracePeriod: vi.fn(),
      executeDsarErasureTx: vi.fn(),
      consumeExportDownloadOnce: vi.fn(),
      listConsents: vi.fn().mockResolvedValue([]),
      withdrawConsentTx: vi.fn(),
      runRetentionCleanup: vi.fn().mockResolvedValue({ dryRun: true, purgedApplications: 0, purgedMessages: 0 }),
    };
    const storage = {
      getPresignedDownloadUrl: vi.fn().mockResolvedValue('https://minio.local/signed-export.json'),
      deleteObject: vi.fn().mockResolvedValue(undefined),
    };
    const audit = { log: vi.fn().mockResolvedValue(undefined) };
    const purgeService = {
      requestPurge: vi.fn().mockResolvedValue({ cacheInvalidated: true, jobQueued: true }),
    };

    const service = new PrivacyService(
      repo as never,
      crypto,
      storage as never,
      redis as never,
      audit as never,
      purgeService as never,
      config,
    );

    return { service, repo, storage, audit, counters };
  };

  it('enforces DSAR rate limit, cross-scope denial, missing target, and identity verification checks', async () => {
    const { service, repo, counters } = makeHarness();

    expect(await service.listDsarRequests(parentActor)).toEqual([]);

    repo.resolveDsarTarget.mockResolvedValueOnce({ forbidden: true });
    await expect(
      service.createDsarRequest(parentActor, { type: 'EXPORT', targetStudentId: 'unlinked', reason: 'Copy' }, {}),
    ).rejects.toThrow(ForbiddenException);

    repo.resolveDsarTarget.mockResolvedValueOnce({ notFound: true });
    await expect(
      service.createDsarRequest(parentActor, { type: 'EXPORT', targetStudentId: 'missing', reason: 'Copy' }, {}),
    ).rejects.toThrow(NotFoundException);

    repo.resolveDsarTarget.mockResolvedValueOnce({ targetUserId: null, targetStudentId: 'stu-1' });
    repo.createDsarRequest.mockResolvedValueOnce({ id: 'dsar-1' });
    await expect(
      service.createDsarRequest(parentActor, { type: 'EXPORT', targetStudentId: 'stu-1', reason: 'Copy' }, {}),
    ).resolves.toEqual({ id: 'dsar-1' });

    counters.set(`privacy:dsar-rate:${parentActor.userId}`, 5);
    await expect(
      service.createDsarRequest(parentActor, { type: 'EXPORT', reason: 'Spam' }, {}),
    ).rejects.toThrow(HttpException);

    repo.findDsarById.mockResolvedValueOnce(null);
    await expect(
      service.verifyDsarIdentity(parentActor, 'missing', { password: 'p' }, {}),
    ).rejects.toThrow(NotFoundException);

    repo.findDsarById.mockResolvedValueOnce({ id: 'dsar-1', requestedById: 'other-user' });
    await expect(
      service.verifyDsarIdentity(parentActor, 'dsar-1', { password: 'p' }, {}),
    ).rejects.toThrow(ForbiddenException);

    repo.findDsarById.mockResolvedValue({ id: 'dsar-1', requestedById: parentActor.userId });
    await expect(service.verifyDsarIdentity(parentActor, 'dsar-1', {}, {})).rejects.toThrow(
      BadRequestException,
    );

    repo.getUserAuthSecrets.mockResolvedValueOnce(null);
    await expect(
      service.verifyDsarIdentity(parentActor, 'dsar-1', { password: 'p' }, {}),
    ).rejects.toThrow(UnauthorizedException);

    const passwordHash = await argon2.hash('ParentPass123!');
    const totpSecret = generateSecret();
    repo.getUserAuthSecrets.mockResolvedValue({
      passwordHash,
      mfaEnabled: true,
      totpSecretEncrypted: crypto.encryptField(totpSecret),
    });

    await expect(
      service.verifyDsarIdentity(parentActor, 'dsar-1', { password: 'Wrong' }, {}),
    ).rejects.toThrow(UnauthorizedException);

    repo.markDsarIdentityVerified.mockResolvedValueOnce({ id: 'dsar-1', status: 'IDENTITY_VERIFIED' });
    await service.verifyDsarIdentity(
      parentActor,
      'dsar-1',
      { totpCode: generateSync({ secret: totpSecret }) },
      {},
    );
    expect(repo.markDsarIdentityVerified).toHaveBeenCalledWith(expect.any(Object), 'dsar-1', 'TOTP_REAUTH');
  });

  it('enforces dual-control erasure, grace period, legal hold, single-use export, consent, and retention guards', async () => {
    const { service, repo, storage } = makeHarness();

    repo.setStudentLegalHold.mockResolvedValueOnce(null);
    await expect(
      service.setStudentLegalHold(principalActor, 'stu-missing', { legalHold: true, legalHoldReason: 'Litigation' }, {}),
    ).rejects.toThrow(NotFoundException);
    repo.setStudentLegalHold.mockResolvedValueOnce({ id: 'stu-1', legalHold: true });
    await service.setStudentLegalHold(principalActor, 'stu-1', { legalHold: true, legalHoldReason: 'Audit' }, {});

    repo.findDsarById.mockResolvedValueOnce(null);
    await expect(service.executeDsar(principalActor, 'missing', { decision: 'COMPLETE' }, {})).rejects.toThrow(
      NotFoundException,
    );

    repo.findDsarById.mockResolvedValueOnce({ id: 'd1', status: 'COMPLETED' });
    await expect(service.executeDsar(principalActor, 'd1', { decision: 'COMPLETE' }, {})).rejects.toThrow(
      BadRequestException,
    );

    repo.findDsarById.mockResolvedValueOnce({ id: 'd1', status: 'IDENTITY_VERIFIED', type: 'EXPORT' });
    repo.rejectDsarRequest.mockResolvedValueOnce({ id: 'd1', status: 'REJECTED' });
    await service.executeDsar(principalActor, 'd1', { decision: 'REJECT', notes: 'Invalid' }, {});

    repo.findDsarById.mockResolvedValueOnce({ id: 'd2', status: 'PENDING', type: 'EXPORT' });
    await expect(service.executeDsar(principalActor, 'd2', { decision: 'COMPLETE' }, {})).rejects.toThrow(
      BadRequestException,
    );

    repo.findDsarById.mockResolvedValueOnce({
      id: 'd2',
      status: 'IDENTITY_VERIFIED',
      type: 'EXPORT',
      targetUserId: 'u1',
      targetStudentId: 's1',
    });
    const exp = await service.executeDsar(principalActor, 'd2', { decision: 'COMPLETE' }, {});
    expect(exp).toHaveProperty('downloadUrl');

    // Erasure Stage 1 guards + legal hold block + happy grace schedule
    repo.findDsarById.mockResolvedValueOnce({ id: 'e1', status: 'PENDING', type: 'ERASURE' });
    await expect(service.executeDsar(principalActor, 'e1', { decision: 'APPROVE_ERASURE' }, {})).rejects.toThrow(
      BadRequestException,
    );

    repo.findDsarById.mockResolvedValueOnce({
      id: 'e1',
      status: 'IDENTITY_VERIFIED',
      type: 'ERASURE',
      targetStudentId: 's1',
    });
    repo.checkLegalHoldForDsar.mockResolvedValueOnce({ active: true, reason: 'Court order' });
    repo.scheduleErasureGracePeriod.mockResolvedValueOnce({ id: 'e1' });
    await expect(service.executeDsar(principalActor, 'e1', { decision: 'APPROVE_ERASURE' }, {})).rejects.toThrow(
      ConflictException,
    );

    repo.findDsarById.mockResolvedValueOnce({
      id: 'e1',
      status: 'IDENTITY_VERIFIED',
      type: 'ERASURE',
      targetStudentId: 's1',
    });
    repo.checkLegalHoldForDsar.mockResolvedValueOnce({ active: false, reason: null });
    repo.scheduleErasureGracePeriod.mockResolvedValueOnce({ id: 'e1', status: 'GRACE_PERIOD' });
    await service.executeDsar(principalActor, 'e1', { decision: 'APPROVE_ERASURE' }, {});

    // Erasure Stage 2 guards + execution
    repo.findDsarById.mockResolvedValueOnce({ id: 'e1', status: 'IDENTITY_VERIFIED', type: 'ERASURE' });
    await expect(service.executeDsar(superAdminActor, 'e1', { decision: 'COMPLETE' }, {})).rejects.toThrow(
      BadRequestException,
    );

    repo.findDsarById.mockResolvedValueOnce({
      id: 'e1',
      status: 'GRACE_PERIOD',
      type: 'ERASURE',
      processedById: superAdminActor.userId,
      requestedById: parentActor.userId,
    });
    await expect(service.executeDsar(superAdminActor, 'e1', { decision: 'COMPLETE' }, {})).rejects.toThrow(
      ForbiddenException,
    );

    repo.findDsarById.mockResolvedValueOnce({
      id: 'e1',
      status: 'GRACE_PERIOD',
      type: 'ERASURE',
      processedById: principalActor.userId,
      requestedById: parentActor.userId,
      scheduledFor: new Date(Date.now() + 60_000),
    });
    await expect(service.executeDsar(superAdminActor, 'e1', { decision: 'COMPLETE' }, {})).rejects.toThrow(
      ConflictException,
    );

    repo.findDsarById.mockResolvedValueOnce({
      id: 'e1',
      status: 'GRACE_PERIOD',
      type: 'ERASURE',
      processedById: principalActor.userId,
      requestedById: parentActor.userId,
      scheduledFor: new Date(Date.now() - 60_000),
      targetStudentId: 's1',
    });
    repo.checkLegalHoldForDsar.mockResolvedValueOnce({ active: true, reason: 'Late hold' });
    await expect(service.executeDsar(superAdminActor, 'e1', { decision: 'COMPLETE' }, {})).rejects.toThrow(
      ConflictException,
    );

    repo.findDsarById.mockResolvedValueOnce({
      id: 'e1',
      status: 'GRACE_PERIOD',
      type: 'ERASURE',
      processedById: principalActor.userId,
      requestedById: parentActor.userId,
      scheduledFor: new Date(Date.now() - 60_000),
      targetStudentId: 's1',
    });
    repo.checkLegalHoldForDsar.mockResolvedValueOnce({ active: false, reason: null });
    repo.executeDsarErasureTx.mockResolvedValueOnce({
      id: 'e1',
      status: 'COMPLETED',
      retentionExceptions: {},
      anonymisationManifest: { fields: ['name'] },
    });
    await service.executeDsar(superAdminActor, 'e1', { decision: 'COMPLETE' }, {});

    // Export download single-use
    repo.findDsarById.mockResolvedValueOnce(null);
    await expect(service.getExportDownloadUrl(parentActor, 'd2', {})).rejects.toThrow(NotFoundException);

    repo.findDsarById.mockResolvedValue({ id: 'd2', targetUserId: 'u1', targetStudentId: 's1' });
    repo.consumeExportDownloadOnce.mockResolvedValueOnce({ notFound: true });
    await expect(service.getExportDownloadUrl(parentActor, 'd2', {})).rejects.toThrow(NotFoundException);
    repo.consumeExportDownloadOnce.mockResolvedValueOnce({ expired: true });
    await expect(service.getExportDownloadUrl(parentActor, 'd2', {})).rejects.toThrow(BadRequestException);
    repo.consumeExportDownloadOnce.mockResolvedValueOnce({ alreadyDownloaded: true });
    await expect(service.getExportDownloadUrl(parentActor, 'd2', {})).rejects.toThrow(BadRequestException);

    repo.consumeExportDownloadOnce.mockResolvedValueOnce({
      exportObjectKey: 'privacy-exports/d2/file.json',
      exportExpiresAt: new Date(Date.now() + 120_000),
    });
    const dl = await service.getExportDownloadUrl(parentActor, 'd2', {});
    expect(dl.singleUseConsumed).toBe(true);

    // Consents + retention
    expect(await service.listConsents(parentActor)).toEqual([]);
    repo.withdrawConsentTx.mockResolvedValueOnce({ forbidden: true });
    await expect(
      service.withdrawConsent(parentActor, { studentId: 's1', purpose: 'MEDIA_COMMUNICATION', reason: 'Stop' }, {}),
    ).rejects.toThrow(ForbiddenException);
    repo.withdrawConsentTx.mockResolvedValueOnce({ notFound: true });
    await expect(
      service.withdrawConsent(parentActor, { studentId: 's1', purpose: 'MEDIA_COMMUNICATION', reason: 'Stop' }, {}),
    ).rejects.toThrow(NotFoundException);
    repo.withdrawConsentTx.mockResolvedValueOnce({
      disabledNonEssentialCommsForGuardians: 1,
      publicContentUnpublished: {
        unpublishedGalleryCount: 1,
        unpublishedNewsCount: 0,
        disabledMediaCount: 1,
        affectedPaths: ['/en/gallery', '/hi/gallery'],
      },
    });
    await service.withdrawConsent(parentActor, { studentId: 's1', purpose: 'MEDIA_COMMUNICATION', reason: 'Stop' }, {});
    expect(repo.withdrawConsentTx).toHaveBeenCalled();

    repo.runRetentionCleanup.mockResolvedValueOnce({
      dryRun: false,
      deletedApplications: 1,
      deletedNotifications: 1,
      deletedAnnouncements: 1,
      deletedContactSubmissions: 1,
      deletedCareerApplications: 1,
      deletedResumeObjectKeys: ['public/resumes/expired.pdf'],
    });
    await service.runRetention(principalActor, { dryRun: false, confirmExecution: true } as never, {});
    expect(storage.deleteObject).toHaveBeenCalledWith('public/resumes/expired.pdf');

    await expect(
      service.runRetention(principalActor, { dryRun: false, confirmExecution: false } as never, {}),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.runRetention(null, { dryRun: false, confirmExecution: true } as never, {}),
    ).rejects.toThrow(BadRequestException);

    const processor = new PrivacyRetentionProcessor(service, config);
    await processor.process({
      id: 'job-1',
      data: { dryRun: false, confirmExecution: true },
    } as Job);
    expect(repo.runRetentionCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ dryRun: true, confirmExecution: false }),
    );

    const controller = new PrivacyController(service);
    await expect(controller.listDsar(parentActor)).resolves.toEqual([]);
    await expect(controller.listConsents(parentActor)).resolves.toEqual([]);
  });

  it('covers PrivacyRepository consent withdrawal, download replay/expiry, legal hold, and retention delete', async () => {
    const tx = {
      student: {
        findUnique: vi.fn().mockResolvedValue({ legalHold: true, legalHoldReason: 'Hold' }),
        update: vi.fn().mockResolvedValue({ id: 'stu-1', legalHold: true }),
      },
      user: { findUnique: vi.fn().mockResolvedValue(null) },
      dataPrivacyRequest: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            id: 'd1',
            type: 'EXPORT',
            status: 'COMPLETED',
            exportObjectKey: 'k1',
            exportExpiresAt: new Date(Date.now() - 1000),
          })
          .mockResolvedValueOnce({
            id: 'd2',
            type: 'EXPORT',
            status: 'COMPLETED',
            exportObjectKey: 'k2',
            exportExpiresAt: new Date(Date.now() + 10_000),
          }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      parentalConsent: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({ id: 'pc-1', status: 'WITHDRAWN' }),
      },
      studentGuardian: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            { guardianId: 'g-1', guardian: { id: 'g-1', userId: parentActor.userId } },
          ]),
      },
      notificationPreference: { upsert: vi.fn().mockResolvedValue({}) },
      publicGalleryStudentTag: { findMany: vi.fn().mockResolvedValue([{ galleryItemId: 'gi-1' }]) },
      publicNewsStudentTag: { findMany: vi.fn().mockResolvedValue([{ newsPostId: 'np-1' }]) },
      publicGalleryItem: {
        findMany: vi.fn().mockResolvedValue([{ id: 'gi-1', mediaAssetId: 'ma-1', version: 1 }]),
        update: vi.fn().mockResolvedValue({ id: 'gi-1', status: 'UNPUBLISHED', version: 2 }),
      },
      publicNewsPost: {
        findMany: vi.fn().mockResolvedValue([{ id: 'np-1', slug: 'annual-day', coverMediaId: null, version: 1 }]),
        update: vi.fn().mockResolvedValue({ id: 'np-1', status: 'UNPUBLISHED', version: 2 }),
      },
      publicMediaAsset: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      $executeRaw: vi.fn().mockResolvedValue(1),
      admissionApplication: {
        count: vi.fn().mockResolvedValue(1),
        deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      notification: {
        count: vi.fn().mockResolvedValue(1),
        deleteMany: vi.fn().mockResolvedValue({ count: 3 }),
      },
      announcement: {
        count: vi.fn().mockResolvedValue(1),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      publicContactSubmission: {
        count: vi.fn().mockResolvedValue(1),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      publicCareerApplication: {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([{ resumeObjectKey: 'public/resumes/r1.pdf' }]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const prisma = {
      withRlsContext: vi.fn((_actor: unknown, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const privacyRepo = new PrivacyRepository(prisma as never);

    expect(
      await privacyRepo.resolveDsarTarget({ userId: parentActor.userId, roleCodes: ['PARENT'] }, { targetUserId: 'other' }),
    ).toEqual({ forbidden: true });
    expect(
      await privacyRepo.resolveDsarTarget({ userId: parentActor.userId, roleCodes: ['PARENT'] }, {}),
    ).toEqual({ notFound: true });

    expect(await privacyRepo.checkLegalHoldForDsar(null)).toEqual({ active: false, reason: null });
    expect(await privacyRepo.checkLegalHoldForDsar('stu-1')).toEqual({ active: true, reason: 'Hold' });

    expect(await privacyRepo.consumeExportDownloadOnce({ userId: 'u', roleCodes: ['PARENT'] }, 'missing')).toEqual({
      notFound: true,
    });
    expect(await privacyRepo.consumeExportDownloadOnce({ userId: 'u', roleCodes: ['PARENT'] }, 'd1')).toEqual({
      expired: true,
    });
    expect(await privacyRepo.consumeExportDownloadOnce({ userId: 'u', roleCodes: ['PARENT'] }, 'd2')).toEqual({
      alreadyDownloaded: true,
    });

    await privacyRepo.listConsents({ userId: parentActor.userId, roleCodes: ['PARENT'] });
    expect(
      await privacyRepo.withdrawConsentTx(
        { userId: 't1', roleCodes: ['TEACHER'] },
        { studentId: 's1', purpose: 'MEDIA_COMMUNICATION', reason: 'Stop' },
      ),
    ).toEqual({ forbidden: true });
    expect(
      await privacyRepo.withdrawConsentTx(
        { userId: 'p1', roleCodes: ['PRINCIPAL'] },
        { studentId: 's1', purpose: 'MEDIA_COMMUNICATION', reason: 'Stop' },
      ),
    ).toEqual({ notFound: true });
    const withdrawn = await privacyRepo.withdrawConsentTx(
      { userId: parentActor.userId, roleCodes: ['PARENT'] },
      { studentId: 's1', purpose: 'MEDIA_COMMUNICATION', reason: 'Stop' },
    );
    expect(withdrawn).toMatchObject({
      disabledNonEssentialCommsForGuardians: 1,
      publicContentUnpublished: {
        unpublishedGalleryCount: 1,
        unpublishedNewsCount: 1,
        disabledMediaCount: 1,
      },
    });

    const purged = await privacyRepo.runRetentionCleanup({
      dryRun: false,
      rejectedApplicationDays: 90,
      messageRetentionDays: 180,
      contactInboxDays: 180,
      careerInboxDays: 365,
    });
    expect(purged).toEqual({
      dryRun: false,
      deletedApplications: 2,
      deletedNotifications: 3,
      deletedAnnouncements: 1,
      deletedContactSubmissions: 1,
      deletedCareerApplications: 1,
      deletedResumeObjectKeys: ['public/resumes/r1.pdf'],
    });

    // Privacy consent withdrawal gating policy assertions
    expect(shouldTriggerConsentContentPurge(null)).toBe(false);
    expect(
      shouldTriggerConsentContentPurge({
        unpublishedGalleryCount: 0,
        unpublishedNewsCount: 0,
        disabledMediaCount: 0,
        affectedPaths: [],
      }),
    ).toBe(false);
    expect(
      shouldTriggerConsentContentPurge({
        unpublishedGalleryCount: 0,
        unpublishedNewsCount: 1,
        disabledMediaCount: 0,
        affectedPaths: [],
      }),
    ).toBe(true);
    expect(
      shouldTriggerConsentContentPurge({
        unpublishedGalleryCount: 0,
        unpublishedNewsCount: 0,
        disabledMediaCount: 1,
        affectedPaths: ['/en/gallery'],
      }),
    ).toBe(true);
    expect(
      resolveConsentPurgePaths({
        unpublishedGalleryCount: 1,
        unpublishedNewsCount: 0,
        disabledMediaCount: 0,
        affectedPaths: [],
      }),
    ).toEqual([...DEFAULT_CONSENT_PURGE_PATHS]);
    expect(
      resolveConsentPurgePaths({
        unpublishedGalleryCount: 1,
        unpublishedNewsCount: 0,
        disabledMediaCount: 0,
        affectedPaths: ['/en/news/a'],
      }),
    ).toEqual(['/en/news/a']);
    const forbErr = createConsentWithdrawalError({ forbidden: true });
    expect(forbErr).toBeInstanceOf(ForbiddenException);
    expect(forbErr.getResponse()).toMatchObject({ code: 'FORBIDDEN' });
    const nfErr = createConsentWithdrawalError({ notFound: true });
    expect(nfErr).toBeInstanceOf(NotFoundException);
    expect(nfErr.getResponse()).toMatchObject({ code: 'NOT_FOUND' });
  });
});
