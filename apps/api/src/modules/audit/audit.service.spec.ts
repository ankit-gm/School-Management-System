import type { Job } from 'bullmq';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AUDIT_EXPORT_FAILURES_KEY,
  AUDIT_EXPORT_LAST_SUCCESS_KEY,
  AuditExportProcessor,
} from './audit-export.processor';
import { AuditService, computeAuditEntryHash } from './audit.service';

describe('AuditService fail-closed policy & hash chain verification', () => {
  it('propagates failure and increments sms_audit_write_failures_total when persistence fails', async () => {
    const mockPrisma = {
      withRlsContext: vi.fn().mockRejectedValue(new Error('DB connection lost')),
    };
    const mockMetrics = {
      incFailedLogin: vi.fn(),
      incWebhookFailure: vi.fn(),
      incAuditWriteFailure: vi.fn(),
    };

    const service = new AuditService(mockPrisma as never, mockMetrics as never);

    await expect(
      service.log({
        actorUserId: 'u-1',
        action: 'AUTH_LOGIN_FAILED',
        resource: 'auth',
        status: 'DENIED',
      }),
    ).rejects.toThrow('DB connection lost');

    expect(mockMetrics.incFailedLogin).toHaveBeenCalledTimes(1);
    expect(mockMetrics.incAuditWriteFailure).toHaveBeenCalledTimes(1);
  });

  it('detects tampered rows or gaps in verifyHashChain', async () => {
    const t1 = new Date('2026-12-17T08:00:00.123Z');
    const prev0 = '0'.repeat(64);
    const h1 = computeAuditEntryHash({
      chainSeq: 1,
      prevHash: prev0,
      id: 'id-1',
      actorRole: 'PRINCIPAL',
      action: 'LOGIN',
      resource: 'auth',
      resourceId: null,
      status: 'SUCCESS',
      createdAt: t1,
    });

    const t2 = new Date('2026-12-17T08:00:01.000Z');
    const h2 = computeAuditEntryHash({
      chainSeq: 2,
      prevHash: h1,
      id: 'id-2',
      actorRole: 'ACCOUNTANT',
      action: 'FEES_WAIVER',
      resource: 'invoices',
      resourceId: 'inv-1',
      status: 'SUCCESS',
      createdAt: t2,
    });

    const validRows = [
      {
        chainSeq: 1,
        prevHash: prev0,
        entryHash: h1,
        id: 'id-1',
        actorRole: 'PRINCIPAL',
        action: 'LOGIN',
        resource: 'auth',
        resourceId: null,
        status: 'SUCCESS',
        createdAt: t1,
      },
      {
        chainSeq: 2,
        prevHash: h1,
        entryHash: h2,
        id: 'id-2',
        actorRole: 'ACCOUNTANT',
        action: 'FEES_WAIVER',
        resource: 'invoices',
        resourceId: 'inv-1',
        status: 'SUCCESS',
        createdAt: t2,
      },
    ];

    const prismaOk = {
      withRlsContext: vi.fn(async (_actor, fn) =>
        fn({ auditLog: { findMany: async () => validRows } }),
      ),
    };
    const svcOk = new AuditService(prismaOk as never);
    const okRes = await svcOk.verifyHashChain({ userId: 'u-1', roleCodes: ['SUPER_ADMIN'] });
    expect(okRes.valid).toBe(true);
    expect(okRes.checkedCount).toBe(2);
    expect(okRes.headHash).toBe(h2);

    // Tamper action on row 2 while leaving stored hash untouched
    const tamperedRows = [
      validRows[0]!,
      { ...validRows[1]!, action: 'TAMPERED_ACTION' },
    ];
    const prismaBad = {
      withRlsContext: vi.fn(async (_actor, fn) =>
        fn({ auditLog: { findMany: async () => tamperedRows } }),
      ),
    };
    const svcBad = new AuditService(prismaBad as never);
    const badRes = await svcBad.verifyHashChain({ userId: 'u-1', roleCodes: ['SUPER_ADMIN'] });
    expect(badRes.valid).toBe(false);
    expect(badRes.brokenAtSeq).toBe(2);
    expect(badRes.reason).toContain('tampered row');
  });

  it('AuditExportProcessor verifies hash chain, exports archive+manifest, and tracks Redis success/failure timestamps', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'sms-audit-export-'));
    try {
      const t1 = new Date('2026-12-17T08:00:00.123Z');
      const prev0 = '0'.repeat(64);
      const h1 = computeAuditEntryHash({
        chainSeq: 1,
        prevHash: prev0,
        id: 'id-1',
        actorRole: 'PRINCIPAL',
        action: 'LOGIN',
        resource: 'auth',
        resourceId: null,
        status: 'SUCCESS',
        createdAt: t1,
      });

      const validRow = {
        chainSeq: 1,
        prevHash: prev0,
        entryHash: h1,
        id: 'id-1',
        actorUserId: 'u-1',
        actorRole: 'PRINCIPAL',
        action: 'LOGIN',
        resource: 'auth',
        resourceId: null,
        status: 'SUCCESS',
        requestId: 'req-1',
        metadata: null,
        createdAt: t1,
      };

      const prismaOk = {
        withRlsContext: vi.fn(async (_actor, fn) =>
          fn({ auditLog: { findMany: async () => [validRow] } }),
        ),
      };
      const auditSvc = new AuditService(prismaOk as never);
      const redisClient = { set: vi.fn().mockResolvedValue('OK'), incr: vi.fn().mockResolvedValue(1) };
      const config = {
        get: vi.fn((key: string) => {
          if (key === 'AUDIT_ARCHIVE_DIR') return tmpDir;
          if (key === 'AUDIT_EXPORT_CRON') return '0 2 * * *';
          return undefined;
        }),
      };
      const processor = new AuditExportProcessor(
        { upsertJobScheduler: vi.fn() } as never,
        prismaOk as never,
        auditSvc,
        { getClient: () => redisClient } as never,
        config as never,
      );

      const res = await processor.process({} as Job);
      expect(res.valid).toBe(true);
      expect(res.checkedCount).toBe(1);
      expect(res.headHash).toBe(h1);
      expect(res.exportedPath).toBeTruthy();
      expect(existsSync(res.exportedPath!)).toBe(true);
      expect(existsSync(`${res.exportedPath!}.manifest.json`)).toBe(true);
      const manifest = JSON.parse(readFileSync(`${res.exportedPath!}.manifest.json`, 'utf8')) as {
        sha256: string;
        exportedCount: number;
      };
      expect(manifest.sha256).toBe(res.sha256);
      expect(manifest.exportedCount).toBe(1);
      expect(redisClient.set).toHaveBeenCalledWith(
        AUDIT_EXPORT_LAST_SUCCESS_KEY,
        expect.stringMatching(/^\d+$/),
      );

      // Broken chain triggers failure metric counter in Redis
      const badAuditSvc = {
        verifyHashChain: vi.fn().mockResolvedValue({
          valid: false,
          checkedCount: 1,
          headHash: null,
          brokenAtSeq: 1,
          reason: 'tampered',
        }),
      };
      const badProcessor = new AuditExportProcessor(
        { upsertJobScheduler: vi.fn() } as never,
        prismaOk as never,
        badAuditSvc as never,
        { getClient: () => redisClient } as never,
        config as never,
      );
      await expect(badProcessor.process({} as Job)).rejects.toThrow(/verification failed/i);
      expect(redisClient.incr).toHaveBeenCalledWith(AUDIT_EXPORT_FAILURES_KEY);

      // Failed offsite WORM upload increments failure counter AND leaves last_success_ts untouched
      const uploadTmpDir = mkdtempSync(join(tmpdir(), 'sms-audit-upload-fail-'));
      try {
        const uploadRedis = { set: vi.fn().mockResolvedValue('OK'), incr: vi.fn().mockResolvedValue(1) };
        const wormConfig = {
          get: vi.fn((key: string) => {
            if (key === 'AUDIT_ARCHIVE_DIR') return uploadTmpDir;
            if (key === 'AUDIT_EXPORT_CRON') return '0 2 * * *';
            if (key === 'AUDIT_WORM_S3_URI') return 's3://sms-prod-audit-worm/archives';
            if (key === 'AUDIT_WORM_RETENTION_DAYS') return 2555;
            return undefined;
          }),
        };
        const failingUploader = vi.fn().mockRejectedValue(new Error('S3 Object Lock upload refused'));
        const uploadFailProcessor = new AuditExportProcessor(
          { upsertJobScheduler: vi.fn() } as never,
          prismaOk as never,
          auditSvc,
          { getClient: () => uploadRedis } as never,
          wormConfig as never,
          failingUploader,
        );
        await expect(uploadFailProcessor.process({} as Job)).rejects.toThrow(/S3 Object Lock upload refused/);
        expect(failingUploader).toHaveBeenCalledWith(
          expect.objectContaining({
            destinationUri: 's3://sms-prod-audit-worm/archives',
            retentionDays: 2555,
          }),
        );
        expect(uploadRedis.incr).toHaveBeenCalledWith(AUDIT_EXPORT_FAILURES_KEY);
        expect(uploadRedis.set).not.toHaveBeenCalled();

        // Successful WORM upload in a fresh archive directory sets last_success_ts and uploadedOffsite=true
        const uploadOkDir = mkdtempSync(join(tmpdir(), 'sms-audit-upload-ok-'));
        try {
          const okWormConfig = {
            get: vi.fn((key: string) => {
              if (key === 'AUDIT_ARCHIVE_DIR') return uploadOkDir;
              if (key === 'AUDIT_EXPORT_CRON') return '0 2 * * *';
              if (key === 'AUDIT_WORM_S3_URI') return 's3://sms-prod-audit-worm/archives';
              if (key === 'AUDIT_WORM_RETENTION_DAYS') return 2555;
              return undefined;
            }),
          };
          const okUploader = vi.fn().mockResolvedValue(undefined);
          const uploadOkProcessor = new AuditExportProcessor(
            { upsertJobScheduler: vi.fn() } as never,
            prismaOk as never,
            auditSvc,
            { getClient: () => uploadRedis } as never,
            okWormConfig as never,
            okUploader,
          );
          const uploadedRes = await uploadOkProcessor.process({} as Job);
          expect(uploadedRes.uploadedOffsite).toBe(true);
          expect(okUploader).toHaveBeenCalledWith(
            expect.objectContaining({ lockMode: 'GOVERNANCE', retentionDays: 2555 }),
          );
          expect(uploadRedis.set).toHaveBeenCalledWith(
            AUDIT_EXPORT_LAST_SUCCESS_KEY,
            expect.stringMatching(/^\d+$/),
          );

          // COMPLIANCE mode must be rejected outside NODE_ENV=production before exporting/uploading
          const complianceDir = mkdtempSync(join(tmpdir(), 'sms-audit-compliance-'));
          try {
            const complianceNonProdConfig = {
              get: vi.fn((key: string) => {
                if (key === 'NODE_ENV') return 'staging';
                if (key === 'AUDIT_ARCHIVE_DIR') return complianceDir;
                if (key === 'AUDIT_WORM_S3_URI') return 's3://sms-staging-audit-worm/archives';
                if (key === 'AUDIT_WORM_LOCK_MODE') return 'COMPLIANCE';
                if (key === 'AUDIT_WORM_RETENTION_DAYS') return 7;
                return undefined;
              }),
            };
            const blockedComplianceProcessor = new AuditExportProcessor(
              { upsertJobScheduler: vi.fn() } as never,
              prismaOk as never,
              auditSvc,
              { getClient: () => uploadRedis } as never,
              complianceNonProdConfig as never,
              okUploader,
            );
            await expect(blockedComplianceProcessor.process({} as Job)).rejects.toThrow(
              /COMPLIANCE is permitted only when NODE_ENV=production/i,
            );
          } finally {
            rmSync(complianceDir, { recursive: true, force: true });
          }
        } finally {
          rmSync(uploadOkDir, { recursive: true, force: true });
        }
      } finally {
        rmSync(uploadTmpDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
