import { describe, expect, it, vi } from 'vitest';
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
});
