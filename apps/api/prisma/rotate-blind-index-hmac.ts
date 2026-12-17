import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { decryptVersionedCiphertext, parseEncryptionKeyring } from './rotate-encryption-keys';

if (typeof process.loadEnvFile === 'function' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

export async function recomputeBlindIndexes(
  prisma: PrismaClient,
  options: {
    keysJson: string;
    activeKid: string;
    newHmacSecret: string;
    dryRun?: boolean;
    batchSize?: number;
  },
): Promise<{ dryRun: boolean; studentsUpdated: number; admissionsUpdated: number }> {
  if (!options.newHmacSecret || options.newHmacSecret.length < 16) {
    throw new Error('BLIND_INDEX_HMAC_SECRET (>= 16 chars) is required');
  }
  const keyring = parseEncryptionKeyring(options.keysJson, options.activeKid);
  const dryRun = options.dryRun === true;
  const batchSize = options.batchSize ?? 200;

  const computeHmac = (plaintext: string) =>
    createHmac('sha256', options.newHmacSecret)
      .update(plaintext.trim().toLowerCase())
      .digest('hex');

  let studentsUpdated = 0;
  let admissionsUpdated = 0;

  let studentCursor: string | undefined;
  while (true) {
    const more = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN,PRINCIPAL,ADMISSIONS', true)`;
      const rows = await tx.student.findMany({
        where: { govIdEncrypted: { not: null } },
        select: { id: true, govIdEncrypted: true, govIdHmac: true },
        orderBy: { id: 'asc' },
        take: batchSize,
        ...(studentCursor ? { cursor: { id: studentCursor }, skip: 1 } : {}),
      });
      for (const r of rows) {
        const { plaintext } = decryptVersionedCiphertext(r.govIdEncrypted!, keyring.keys);
        const nextHmac = computeHmac(plaintext);
        if (r.govIdHmac !== nextHmac) {
          studentsUpdated += 1;
          if (!dryRun) {
            await tx.student.update({ where: { id: r.id }, data: { govIdHmac: nextHmac } });
          }
        }
      }
      if (rows.length > 0) studentCursor = rows[rows.length - 1]!.id;
      return rows.length === batchSize;
    });
    if (!more) break;
  }

  let appCursor: string | undefined;
  while (true) {
    const more = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN,PRINCIPAL,ADMISSIONS', true)`;
      const rows = await tx.admissionApplication.findMany({
        where: { govIdEncrypted: { not: null } },
        select: { id: true, govIdEncrypted: true, govIdHmac: true },
        orderBy: { id: 'asc' },
        take: batchSize,
        ...(appCursor ? { cursor: { id: appCursor }, skip: 1 } : {}),
      });
      for (const r of rows) {
        const { plaintext } = decryptVersionedCiphertext(r.govIdEncrypted!, keyring.keys);
        const nextHmac = computeHmac(plaintext);
        if (r.govIdHmac !== nextHmac) {
          admissionsUpdated += 1;
          if (!dryRun) {
            await tx.admissionApplication.update({
              where: { id: r.id },
              data: { govIdHmac: nextHmac },
            });
          }
        }
      }
      if (rows.length > 0) appCursor = rows[rows.length - 1]!.id;
      return rows.length === batchSize;
    });
    if (!more) break;
  }

  return { dryRun, studentsUpdated, admissionsUpdated };
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const keysJson = process.env['ENCRYPTION_KEYS_JSON'];
  const activeKid = process.env['ENCRYPTION_ACTIVE_KID'];
  const newHmacSecret = process.env['BLIND_INDEX_HMAC_SECRET'];
  const dbUrl = process.env['DATABASE_URL'] ?? process.env['DIRECT_MIGRATION_URL'];
  if (!keysJson || !activeKid || !newHmacSecret || !dbUrl) {
    throw new Error('ENCRYPTION_KEYS_JSON, ENCRYPTION_ACTIVE_KID, BLIND_INDEX_HMAC_SECRET, and DATABASE_URL are required');
  }
  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  try {
    const out = await recomputeBlindIndexes(prisma, {
      keysJson,
      activeKid,
      newHmacSecret,
      dryRun,
    });
    console.log(JSON.stringify(out, null, 2));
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
