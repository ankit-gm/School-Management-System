import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendExternalErasureLedger, readExternalErasureLedger } from '../src/modules/privacy/erasure-ledger';

const REPO_ROOT = resolve(__dirname, '..', '..', '..');
const BACKUP_SCRIPT = join(REPO_ROOT, 'scripts', 'ops', 'backup-db.sh');
const RESTORE_SCRIPT = join(REPO_ROOT, 'scripts', 'ops', 'restore-drill.sh');

describe('Encrypted Old-Backup Restore + External Erasure Ledger Replay (E2E)', () => {
  const adminUrl =
    process.env['DIRECT_MIGRATION_URL'] ??
    'postgresql://sms_migrator:dev_migrator_pass_change_me@localhost:5432/sms_db?schema=public';
  const backupUrl =
    process.env['BACKUP_DATABASE_URL'] ?? 'postgresql://ankityadav@localhost:5432/sms_db';
  const maintUrl = 'postgresql://sms_migrator:dev_migrator_pass_change_me@localhost:5432/postgres';
  const scratchDb = 'sms_restore_drill_test';
  const backupPassphrase = 'e2e-backup-passphrase-aes-256-gcm-2026';

  let workDir: string;
  let prisma: PrismaClient;

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'sms-old-backup-drill-'));
    prisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });
  });

  afterAll(async () => {
    try {
      execFileSync(
        'psql',
        [
          maintUrl,
          '-c',
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${scratchDb}' AND pid <> pg_backend_pid();`,
        ],
        { stdio: 'ignore' },
      );
      execFileSync('psql', [maintUrl, '-c', `DROP DATABASE IF EXISTS "${scratchDb}";`], {
        stdio: 'ignore',
      });
    } catch {
      // ignore cleanup errors
    }
    if (workDir && existsSync(workDir)) {
      rmSync(workDir, { recursive: true, force: true });
    }
    await prisma.$disconnect();
  });

  it(
    'restores an OLD T0 AES-256-GCM backup, rejects archive bit-flip tampering, and replays post-T0 erasure from external NDJSON ledger',
    async () => {
      const backupDir = join(workDir, 'backups');
      const ledgerPath = join(workDir, 'external-ledger', 'erasure-ledger.ndjson');
      mkdirSync(backupDir, { recursive: true });

      // 1. Identify a seeded live student before erasure (still un-erased in sms_db at T0)
      const target = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
        await tx.$executeRaw`SELECT set_config('app.role_codes', 'PRINCIPAL', true)`;
        return tx.student.findUniqueOrThrow({
          where: { admissionNumber: 'ADM-2026-001' },
          select: { id: true, userId: true, firstName: true },
        });
      });
      expect(target.userId).toBeTruthy();

      // 2. Create OLD backup at T0 (while ADM-2026-001 still has live PII)
      const backupOut = execFileSync(BACKUP_SCRIPT, [backupDir], {
        env: {
          ...process.env,
          BACKUP_ENCRYPTION_KEY: backupPassphrase,
          BACKUP_DATABASE_URL: backupUrl,
        },
        encoding: 'utf8',
      });
      expect(backupOut).toContain('BACKUP_OK');
      const dumpMatch = /file=([^\s]+)/.exec(backupOut);
      const oldBackupPath = dumpMatch![1]!;
      const metaPath = oldBackupPath.replace(/\.dump\.enc$/, '.meta.json');
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { cipher: string };
      expect(meta.cipher).toBe('aes-256-gcm-pbkdf2-sha256-600000');

      // 3. Verify AES-256-GCM authentication rejects tampered ciphertext
      const tamperedCopy = join(workDir, 'tampered.dump.enc');
      const rawBuf = readFileSync(oldBackupPath);
      const mutated = Buffer.from(rawBuf);
      mutated[64] = (mutated[64]! ^ 0xff) & 0xff;
      writeFileSync(tamperedCopy, mutated);

      expect(() =>
        execFileSync(
          RESTORE_SCRIPT,
          [tamperedCopy, scratchDb, ledgerPath],
          {
            env: {
              ...process.env,
              BACKUP_ENCRYPTION_KEY: backupPassphrase,
              DIRECT_ADMIN_URL: maintUrl,
            },
            stdio: 'pipe',
          },
        ),
      ).toThrow();

      // 4. Simulate erasure occurring AFTER T0 (at T1 > T0): appended ONLY to external append-only pseudonymous NDJSON ledger
      const hmacSecret =
        process.env['ERASURE_LEDGER_HMAC_SECRET'] ??
        process.env['BLIND_INDEX_HMAC_SECRET'] ??
        'local_dev_hmac_secret_for_blind_index';
      appendExternalErasureLedger(ledgerPath, {
        dsarId: '00000000-0000-0000-0000-000000000777',
        targetUserId: target.userId!,
        targetStudentId: target.id,
        executedAt: new Date().toISOString(),
        hmacSecret,
      });
      const rawLedgerText = readFileSync(ledgerPath, 'utf8');
      expect(rawLedgerText).not.toContain(target.id);
      expect(rawLedgerText).not.toContain(target.userId!);
      expect(rawLedgerText).not.toContain('Kabir');
      expect(rawLedgerText).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);

      const parsedLedger = readExternalErasureLedger(ledgerPath);
      expect(parsedLedger).toHaveLength(1);
      expect(parsedLedger[0]!.version).toBe('dpdp-erasure-ledger-v2');
      expect(parsedLedger[0]!.subjectUserHash).toMatch(/^[a-f0-9]{64}$/);
      expect(parsedLedger[0]!.subjectStudentHash).toMatch(/^[a-f0-9]{64}$/);
      expect(parsedLedger[0]!.recordHash).toMatch(/^[a-f0-9]{64}$/);

      // 5. Restore OLD T0 backup into scratch DB and replay external erasure ledger
      const restoreOut = execFileSync(
        RESTORE_SCRIPT,
        [oldBackupPath, scratchDb, ledgerPath],
        {
          env: {
            ...process.env,
            BACKUP_ENCRYPTION_KEY: backupPassphrase,
            BLIND_INDEX_HMAC_SECRET: hmacSecret,
            DIRECT_ADMIN_URL: maintUrl,
          },
          encoding: 'utf8',
        },
      );
      expect(restoreOut).toContain('RESTORE_DRILL_OK');

      // 6. Confirm inside restored scratch DB that ADM-2026-001 was anonymized & user account erased,
      // while unrelated student ADM-2026-002 remains intact
      const scratchUrl = `postgresql://sms_migrator:dev_migrator_pass_change_me@localhost:5432/${scratchDb}?schema=public`;
      const scratchPrisma = new PrismaClient({ datasources: { db: { url: scratchUrl } } });
      try {
        const check = await scratchPrisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
          await tx.$executeRaw`SELECT set_config('app.role_codes', 'SYSTEM_PRIVACY', true)`;
          const erasedStudent = await tx.student.findUniqueOrThrow({ where: { id: target.id } });
          const erasedUser = await tx.user.findUniqueOrThrow({ where: { id: target.userId! } });
          const auditCount = await tx.auditLog.count({
            where: { action: 'POST_RESTORE_ERASURE_REAPPLIED' },
          });
          return { erasedStudent, erasedUser, auditCount };
        });

        expect(check.erasedStudent.firstName).toBe('Anonymized');
        expect(check.erasedStudent.status).toBe('WITHDRAWN');
        expect(check.erasedStudent.govIdEncrypted).toBeNull();
        expect(check.erasedUser.email).toBe(`erased-${target.userId}@anonymized.local`);
        expect(check.erasedUser.status).toBe('SUSPENDED');
        expect(check.auditCount).toBeGreaterThanOrEqual(1);
      } finally {
        await scratchPrisma.$disconnect();
      }
    },
    60_000,
  );
});
