import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MetricsService } from '../src/common/metrics/metrics.service';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AuditService } from '../src/modules/audit/audit.service';

describe('Audit Log Cryptographic Hash Chain & Fail-Closed Behavior (PostgreSQL E2E)', () => {
  const dbUrl =
    process.env['DATABASE_URL'] ??
    'postgresql://sms_app:dev_app_pass_change_me@localhost:5432/sms_db?schema=public';

  let prismaService: PrismaService;
  let metricsService: MetricsService;
  let auditService: AuditService;
  let principalId: string;

  beforeAll(async () => {
    prismaService = new PrismaService({
      datasources: { db: { url: dbUrl } },
    });
    await prismaService.$connect();
    metricsService = new MetricsService(prismaService, { getClient: () => ({}) } as never);
    auditService = new AuditService(prismaService, metricsService);

    const pUser = await prismaService.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SUPER_ADMIN'] },
      (tx) => tx.user.findUniqueOrThrow({ where: { email: 'principal@school.local' } }),
    );
    principalId = pUser.id;
  });

  afterAll(async () => {
    await prismaService.$disconnect();
  });

  it('appends monotonically chained SHA-256 entries via trigger under SYSTEM_AUDIT and verifies continuity', async () => {
    await auditService.log({
      actorUserId: principalId,
      actorRole: 'PRINCIPAL',
      action: 'AUDIT_CHAIN_TEST_STEP_1',
      resource: 'audit_logs',
      status: 'SUCCESS',
    });
    await auditService.log({
      actorUserId: principalId,
      actorRole: 'PRINCIPAL',
      action: 'AUDIT_CHAIN_TEST_STEP_2',
      resource: 'audit_logs',
      status: 'SUCCESS',
    });

    const verification = await auditService.verifyHashChain(
      { userId: principalId, roleCodes: ['PRINCIPAL'] },
      20_000,
    );
    expect(verification.valid).toBe(true);
    expect(verification.checkedCount).toBeGreaterThanOrEqual(2);
    expect(verification.headHash).toMatch(/^[a-f0-9]{64}$/);
    expect(verification.brokenAtSeq).toBeNull();

    // Verify fails closed if SYSTEM_AUDIT insert encounters invalid input (invalid enum cast)
    const rawBadClient = {
      withRlsContext: async () => {
        throw new Error('forced audit write outage');
      },
    } as unknown as PrismaClient;
    const failingAudit = new AuditService(rawBadClient as unknown as PrismaService, metricsService);
    await expect(
      failingAudit.log({
        actorUserId: principalId,
        action: 'SENSITIVE_ACTION_TEST',
        resource: 'fees',
        status: 'SUCCESS',
      }),
    ).rejects.toThrow('forced audit write outage');

    expect(metricsService.getCountersSnapshot().auditWriteFailuresTotal).toBeGreaterThanOrEqual(1);
  });

  it('pins search_path on every SECURITY DEFINER function in public schema', async () => {
    const definerRows = await prismaService.$queryRaw<
      Array<{ proname: string; proconfig: string[] | null }>
    >`
      SELECT p.proname, p.proconfig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prosecdef = true
    `;

    expect(definerRows.length).toBeGreaterThanOrEqual(2);
    for (const row of definerRows) {
      const hasPinnedSearchPath = (row.proconfig ?? []).some((cfg) =>
        /^search_path=/.test(cfg),
      );
      expect(
        hasPinnedSearchPath,
        `SECURITY DEFINER function ${row.proname} must pin search_path`,
      ).toBe(true);
    }
  });

  it('handles 20 concurrent audit writes cleanly without chainSeq contention or gaps', async () => {
    const marker = `CONCURRENT_BATCH_${Date.now()}`;
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        auditService.log({
          actorUserId: principalId,
          actorRole: 'PRINCIPAL',
          action: `${marker}_${index}`,
          resource: 'audit_logs',
          status: 'SUCCESS',
        }),
      ),
    );

    const rows = await prismaService.withRlsContext(
      { userId: principalId, roleCodes: ['PRINCIPAL'] },
      (tx) =>
        tx.auditLog.findMany({
          where: { action: { startsWith: marker } },
          orderBy: { chainSeq: 'asc' },
          select: { chainSeq: true, action: true },
        }),
    );

    expect(rows).toHaveLength(20);
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i]!.chainSeq).not.toBeNull();
      expect(rows[i - 1]!.chainSeq).not.toBeNull();
      expect(rows[i]!.chainSeq! - rows[i - 1]!.chainSeq!).toBe(1);
    }

    const verification = await auditService.verifyHashChain(
      { userId: principalId, roleCodes: ['PRINCIPAL'] },
      20_000,
    );
    expect(verification.valid).toBe(true);
    expect(verification.brokenAtSeq).toBeNull();
  });
});
