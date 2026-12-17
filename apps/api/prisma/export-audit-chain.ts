import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { computeAuditEntryHash } from '../src/modules/audit/audit.service';

if (typeof process.loadEnvFile === 'function' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

export async function exportVerifiedAuditChain(
  prisma: PrismaClient,
  outputDir: string,
): Promise<{
  filePath: string;
  sha256: string;
  exportedCount: number;
  headHash: string | null;
}> {
  const rows = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN', true)`;
    return tx.auditLog.findMany({
      where: { chainSeq: { not: null } },
      orderBy: { chainSeq: 'asc' },
    });
  });

  let expectedPrev = '0'.repeat(64);
  let expectedSeq = 1;
  const lines: string[] = [];

  for (const row of rows) {
    if (row.chainSeq !== expectedSeq || row.prevHash !== expectedPrev) {
      throw new Error(
        `Audit chain continuity broken at chainSeq=${row.chainSeq} (expectedSeq=${expectedSeq})`,
      );
    }
    const recomputed = computeAuditEntryHash({
      chainSeq: row.chainSeq,
      prevHash: row.prevHash,
      id: row.id,
      actorRole: row.actorRole,
      action: row.action,
      resource: row.resource,
      resourceId: row.resourceId,
      status: row.status,
      createdAt: row.createdAt,
    });
    if (recomputed !== row.entryHash) {
      throw new Error(`Audit hash mismatch at chainSeq=${row.chainSeq}`);
    }
    expectedPrev = recomputed;
    expectedSeq += 1;

    lines.push(
      JSON.stringify({
        chainSeq: row.chainSeq,
        prevHash: row.prevHash,
        entryHash: row.entryHash,
        id: row.id,
        actorUserId: row.actorUserId,
        actorRole: row.actorRole,
        action: row.action,
        resource: row.resource,
        resourceId: row.resourceId,
        status: row.status,
        requestId: row.requestId,
        metadata: row.metadata,
        createdAt: row.createdAt.toISOString(),
      }),
    );
  }

  mkdirSync(outputDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15) + 'Z';
  const filePath = join(outputDir, `sms_audit_archive_${stamp}.jsonl`);
  const content = lines.join('\n') + (lines.length > 0 ? '\n' : '');
  writeFileSync(filePath, content, { encoding: 'utf8', flag: 'wx' });

  const sha256 = createHash('sha256').update(content, 'utf8').digest('hex');
  writeFileSync(
    `${filePath}.manifest.json`,
    JSON.stringify(
      {
        archiveFile: filePath,
        sha256,
        exportedCount: rows.length,
        headHash: rows.length > 0 ? expectedPrev : null,
        exportedAtUtc: new Date().toISOString(),
      },
      null,
      2,
    ),
    { encoding: 'utf8', flag: 'wx' },
  );
  mkdirSync(dirname(filePath), { recursive: true });

  return {
    filePath,
    sha256,
    exportedCount: rows.length,
    headHash: rows.length > 0 ? expectedPrev : null,
  };
}

async function main(): Promise<void> {
  const outDir = process.argv[2] ?? './audit-archives';
  const dbUrl = process.env['DATABASE_URL'] ?? process.env['DIRECT_MIGRATION_URL'];
  if (!dbUrl) throw new Error('DATABASE_URL or DIRECT_MIGRATION_URL is required');

  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  try {
    const res = await exportVerifiedAuditChain(prisma, outDir);
    console.log(JSON.stringify(res));
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
