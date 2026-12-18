import { existsSync } from 'fs';
import { PrismaClient, type Prisma } from '@prisma/client';
import {
  pseudonymizeErasureIdentifier,
  readExternalErasureLedger,
  type PseudonymousErasureLedgerEntry,
} from '../src/modules/privacy/erasure-ledger';

if (typeof process.loadEnvFile === 'function' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

export interface ErasureManifestEntry {
  dsarId?: string;
  targetUserId: string;
  targetStudentId: string | null;
  anonymizeUser?: boolean;
  executedAt?: string;
}

export interface ReapplyErasureResult {
  dryRun: boolean;
  entriesProcessed: number;
  studentsScrubbed: number;
  documentsScrubbed: number;
  applicationsScrubbed: number;
  guardiansScrubbed: number;
  usersScrubbed: number;
  sessionsRevoked: number;
  notificationsScrubbed: number;
  auditLogged: boolean;
}

export async function resolvePseudonymousLedgerEntries(
  prisma: PrismaClient,
  ledgerEntries: PseudonymousErasureLedgerEntry[],
  hmacSecret: string,
): Promise<ErasureManifestEntry[]> {
  if (ledgerEntries.length === 0) {
    return [];
  }

  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SYSTEM_PRIVACY', true)`;

      const users = await tx.user.findMany({ select: { id: true } });
      const userByHash = new Map<string, string>();
      for (const u of users) {
        userByHash.set(pseudonymizeErasureIdentifier(u.id, hmacSecret), u.id);
      }

      const students = await tx.student.findMany({ select: { id: true } });
      const studentByHash = new Map<string, string>();
      for (const s of students) {
        studentByHash.set(pseudonymizeErasureIdentifier(s.id, hmacSecret), s.id);
      }

      const resolved: ErasureManifestEntry[] = [];
      for (const entry of ledgerEntries) {
        const targetUserId = userByHash.get(entry.subjectUserHash);
        const targetStudentId = entry.subjectStudentHash
          ? (studentByHash.get(entry.subjectStudentHash) ?? null)
          : null;
        if (targetUserId || targetStudentId) {
          resolved.push({
            targetUserId: targetUserId ?? '',
            targetStudentId,
            anonymizeUser: entry.anonymizeUser,
            executedAt: entry.executedAt,
          });
        }
      }
      return resolved;
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
}

export async function reapplyErasureManifest(
  prisma: PrismaClient,
  entries: ErasureManifestEntry[],
  options: { dryRun?: boolean; actorUserId?: string | null; logAudit?: boolean } = {},
): Promise<ReapplyErasureResult> {
  const dryRun = options.dryRun === true;
  const now = new Date();
  const deduped = new Map<string, ErasureManifestEntry>();

  for (const entry of entries) {
    const key = `${entry.targetUserId}::${entry.targetStudentId ?? ''}`;
    if (!deduped.has(key)) {
      deduped.set(key, entry);
    }
  }

  const uniqueEntries = Array.from(deduped.values());
  const summary: ReapplyErasureResult = {
    dryRun,
    entriesProcessed: uniqueEntries.length,
    studentsScrubbed: 0,
    documentsScrubbed: 0,
    applicationsScrubbed: 0,
    guardiansScrubbed: 0,
    usersScrubbed: 0,
    sessionsRevoked: 0,
    notificationsScrubbed: 0,
    auditLogged: false,
  };

  if (uniqueEntries.length === 0) {
    return summary;
  }

  await prisma.$transaction(
    async (tx) => {
      const privacyActorId = options.actorUserId ?? '00000000-0000-0000-0000-000000000000';
      await tx.$executeRaw`SELECT set_config('app.user_id', ${privacyActorId}, true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SYSTEM_PRIVACY', true)`;

      for (const entry of uniqueEntries) {
        if (dryRun) {
          if (entry.targetStudentId) {
            const stCount = await tx.student.count({ where: { id: entry.targetStudentId } });
            summary.studentsScrubbed += stCount;
          }
          if (entry.targetUserId) {
            const uCount = await tx.user.count({ where: { id: entry.targetUserId } });
            summary.usersScrubbed += uCount;
          }
          continue;
        }

        if (entry.targetStudentId) {
          const stUpd = await tx.student.updateMany({
            where: { id: entry.targetStudentId },
            data: {
              firstName: 'Anonymized',
              lastName: `Student-${entry.targetStudentId.slice(0, 6)}`,
              govIdEncrypted: null,
              govIdHmac: null,
              healthAlert: null,
              medicalNotesEncrypted: null,
              address: null,
              status: 'WITHDRAWN',
              deletedAt: now,
            },
          });
          summary.studentsScrubbed += stUpd.count;

          const docUpd = await tx.studentDocument.updateMany({
            where: { studentId: entry.targetStudentId, deletedAt: null },
            data: { deletedAt: now },
          });
          summary.documentsScrubbed += docUpd.count;

          const appUpd = await tx.admissionApplication.updateMany({
            where: { onboardedStudentId: entry.targetStudentId },
            data: {
              applicantFirstName: 'Anonymized',
              applicantLastName: 'Applicant',
              guardianFirstName: 'Anonymized',
              guardianLastName: 'Guardian',
              guardianPhone: '0000000000',
              guardianEmail: null,
              govIdEncrypted: null,
              govIdHmac: null,
              healthAlert: null,
              address: null,
            },
          });
          summary.applicationsScrubbed += appUpd.count;
        }

        if (entry.targetUserId) {
          const gUpd = await tx.guardian.updateMany({
            where: { userId: entry.targetUserId },
            data: {
              firstName: 'Anonymized',
              lastName: 'Guardian',
              phone: '0000000000',
              email: null,
              govIdEncrypted: null,
              address: null,
              deletedAt: now,
            },
          });
          summary.guardiansScrubbed += gUpd.count;

          const targetUser = await tx.user.findUnique({
            where: { id: entry.targetUserId },
            select: { id: true, student: { select: { id: true } } },
          });
          const shouldAnonymizeUser =
            entry.anonymizeUser ??
            (!entry.targetStudentId || targetUser?.student?.id === entry.targetStudentId);

          if (shouldAnonymizeUser && targetUser) {
            await tx.user.update({
              where: { id: entry.targetUserId },
              data: {
                email: `erased-${entry.targetUserId}@anonymized.local`,
                firstName: 'Anonymized',
                lastName: 'User',
                phone: null,
                totpSecretEncrypted: null,
                status: 'SUSPENDED',
                deletedAt: now,
              },
            });
            summary.usersScrubbed += 1;

            const sesRes = await tx.userSession.updateMany({
              where: { userId: entry.targetUserId, revokedAt: null },
              data: { revokedAt: now },
            });
            summary.sessionsRevoked += sesRes.count;

            const notifRes = await tx.notification.updateMany({
              where: { recipientUserId: entry.targetUserId },
              data: { title: '[Erased]', body: '[Erased under DPDP DSAR]' },
            });
            summary.notificationsScrubbed += notifRes.count;
          }
        }
      }
    },
    { maxWait: 10_000, timeout: 30_000 },
  );

  if (!dryRun && options.logAudit !== false) {
    await prisma.$transaction(async (tx) => {
      const auditActorId = options.actorUserId ?? '00000000-0000-0000-0000-000000000000';
      await tx.$executeRaw`SELECT set_config('app.user_id', ${auditActorId}, true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SYSTEM_AUDIT', true)`;
      const metadata: Prisma.InputJsonValue = {
        entriesProcessed: summary.entriesProcessed,
        studentsScrubbed: summary.studentsScrubbed,
        guardiansScrubbed: summary.guardiansScrubbed,
        usersScrubbed: summary.usersScrubbed,
        sessionsRevoked: summary.sessionsRevoked,
      };
      await tx.$executeRaw`
        INSERT INTO "audit_logs" (
          "id", "actorUserId", "actorRole", "action", "resource", "status", "metadata", "createdAt"
        ) VALUES (
          gen_random_uuid()::text,
          NULL,
          'SYSTEM_AUDIT',
          'POST_RESTORE_ERASURE_REAPPLIED',
          'privacy_dsar',
          'SUCCESS'::"AuditStatus",
          ${JSON.stringify(metadata)}::jsonb,
          NOW()
        )
      `;
      summary.auditLogged = true;
    });
  }

  return summary;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let manifestPath: string | undefined;
  let fromDb = false;
  let dryRun = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--manifest') {
      manifestPath = args[i + 1];
      i += 1;
    } else if (arg === '--from-db') {
      fromDb = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    }
  }

  const dbUrl = process.env['DIRECT_MIGRATION_URL'] ?? process.env['DATABASE_URL'];
  if (!dbUrl) {
    throw new Error('DIRECT_MIGRATION_URL or DATABASE_URL is required');
  }

  const prisma = new PrismaClient({
    datasources: { db: { url: dbUrl } },
  });

  try {
    const entries: ErasureManifestEntry[] = [];
    if (manifestPath) {
      const hmacSecret =
        process.env['ERASURE_LEDGER_HMAC_SECRET'] ??
        process.env['BLIND_INDEX_HMAC_SECRET'] ??
        '';
      const ledgerEntries = readExternalErasureLedger(manifestPath);
      if (ledgerEntries.length > 0) {
        entries.push(...(await resolvePseudonymousLedgerEntries(prisma, ledgerEntries, hmacSecret)));
      }
    }

    if (fromDb || !manifestPath) {
      const dbCompleted = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
        await tx.$executeRaw`SELECT set_config('app.role_codes', 'SYSTEM_PRIVACY', true)`;
        return tx.dataPrivacyRequest.findMany({
          where: { type: 'ERASURE', status: 'COMPLETED' },
          select: { id: true, targetUserId: true, targetStudentId: true, completedAt: true },
        });
      });

      for (const row of dbCompleted) {
        entries.push({
          dsarId: row.id,
          targetUserId: row.targetUserId,
          targetStudentId: row.targetStudentId,
          executedAt: row.completedAt?.toISOString(),
        });
      }
    }

    const result = await reapplyErasureManifest(prisma, entries, { dryRun });
    console.log(JSON.stringify(result));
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
