import { PrismaClient } from '@prisma/client';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { existsSync } from 'fs';

if (typeof process.loadEnvFile === 'function' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

export interface ParsedKeyring {
  activeKid: string;
  keys: Map<string, Buffer>;
}

export interface RotationColumnStat {
  scanned: number;
  rotated: number;
  alreadyOnActiveKid: number;
  skippedFromKidMismatch: number;
}

export interface KeyRotationReport {
  dryRun: boolean;
  activeKid: string;
  fromKid: string | null;
  totalScanned: number;
  totalRotated: number;
  columns: Record<string, RotationColumnStat>;
}

export function parseEncryptionKeyring(keysJson: string, activeKid: string): ParsedKeyring {
  const raw = JSON.parse(keysJson) as Record<string, string>;
  const keys = new Map<string, Buffer>();

  for (const [kid, b64] of Object.entries(raw)) {
    const buf = Buffer.from(b64, 'base64');
    if (buf.length !== 32) {
      throw new Error(`Encryption key "${kid}" must decode to exactly 32 bytes`);
    }
    keys.set(kid, buf);
  }

  if (!keys.has(activeKid)) {
    throw new Error(`Active encryption key "${activeKid}" is missing from ENCRYPTION_KEYS_JSON`);
  }

  return { activeKid, keys };
}

export function decryptVersionedCiphertext(payload: string, keys: Map<string, Buffer>): { kid: string; plaintext: string } {
  const parts = payload.split(':');
  if (parts.length !== 5 || parts[0] !== 'v1') {
    throw new Error('Malformed encrypted payload');
  }
  const [, kid, ivB64, tagB64, dataB64] = parts;
  const key = keys.get(kid!);
  if (!key) {
    throw new Error(`Unknown encryption key id: ${kid}`);
  }
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64!, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64!, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(dataB64!, 'base64')),
    decipher.final(),
  ]).toString('utf8');

  return { kid: kid!, plaintext };
}

export function encryptVersionedCiphertext(plaintext: string, kid: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${kid}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function rewrapVersionedCiphertext(
  payload: string,
  keyring: ParsedKeyring,
  fromKid?: string,
): { rotated: boolean; reason: 'rotated' | 'already-active' | 'from-kid-mismatch'; value: string } {
  const { kid, plaintext } = decryptVersionedCiphertext(payload, keyring.keys);

  if (kid === keyring.activeKid) {
    return { rotated: false, reason: 'already-active', value: payload };
  }
  if (fromKid && kid !== fromKid) {
    return { rotated: false, reason: 'from-kid-mismatch', value: payload };
  }

  const activeKey = keyring.keys.get(keyring.activeKid)!;
  return {
    rotated: true,
    reason: 'rotated',
    value: encryptVersionedCiphertext(plaintext, keyring.activeKid, activeKey),
  };
}

function initColumnStat(): RotationColumnStat {
  return { scanned: 0, rotated: 0, alreadyOnActiveKid: 0, skippedFromKidMismatch: 0 };
}

async function rotateModelColumns<T extends { id: string }>(
  prisma: PrismaClient,
  opts: {
    batchSize: number;
    dryRun: boolean;
    fromKid?: string;
    keyring: ParsedKeyring;
    report: KeyRotationReport;
    tableLabel: string;
    columns: readonly string[];
    fetchBatch: (tx: Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>, cursor?: string) => Promise<T[]>;
    updateRow: (
      tx: Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>,
      id: string,
      updates: Record<string, string>,
    ) => Promise<unknown>;
  },
): Promise<void> {
  for (const col of opts.columns) {
    opts.report.columns[`${opts.tableLabel}.${col}`] = initColumnStat();
  }

  let cursor: string | undefined;
  while (true) {
    const hasMore = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
        await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN,PRINCIPAL,ADMISSIONS', true)`;

        const rows = await opts.fetchBatch(tx, cursor);
        if (rows.length === 0) {
          return false;
        }

        for (const row of rows) {
          const updates: Record<string, string> = {};
          for (const col of opts.columns) {
            const rawVal = (row as Record<string, string | null | undefined>)[col] ?? null;
            if (!rawVal) continue;

            const stat = opts.report.columns[`${opts.tableLabel}.${col}`]!;
            stat.scanned += 1;
            opts.report.totalScanned += 1;

            const res = rewrapVersionedCiphertext(rawVal, opts.keyring, opts.fromKid);
            if (res.rotated) {
              stat.rotated += 1;
              opts.report.totalRotated += 1;
              updates[col] = res.value;
            } else if (res.reason === 'already-active') {
              stat.alreadyOnActiveKid += 1;
            } else {
              stat.skippedFromKidMismatch += 1;
            }
          }

          if (!opts.dryRun && Object.keys(updates).length > 0) {
            await opts.updateRow(tx, row.id, updates);
          }
        }

        cursor = rows[rows.length - 1]!.id;
        return rows.length === opts.batchSize;
      },
      { maxWait: 10_000, timeout: 30_000 },
    );

    if (!hasMore) break;
  }
}

export async function rotateAllEncryptedFields(
  prisma: PrismaClient,
  options: {
    keysJson: string;
    activeKid: string;
    fromKid?: string;
    batchSize?: number;
    dryRun?: boolean;
  },
): Promise<KeyRotationReport> {
  const keyring = parseEncryptionKeyring(options.keysJson, options.activeKid);
  const batchSize = options.batchSize ?? 200;
  const dryRun = options.dryRun === true;

  const report: KeyRotationReport = {
    dryRun,
    activeKid: keyring.activeKid,
    fromKid: options.fromKid ?? null,
    totalScanned: 0,
    totalRotated: 0,
    columns: {},
  };

  // 1. users.totpSecretEncrypted
  await rotateModelColumns(prisma, {
    batchSize,
    dryRun,
    fromKid: options.fromKid,
    keyring,
    report,
    tableLabel: 'users',
    columns: ['totpSecretEncrypted'],
    fetchBatch: (tx, cursor) =>
      tx.user.findMany({
        where: { totpSecretEncrypted: { not: null } },
        select: { id: true, totpSecretEncrypted: true },
        orderBy: { id: 'asc' },
        take: batchSize,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
    updateRow: (tx, id, updates) => tx.user.update({ where: { id }, data: updates }),
  });

  // 2. staff_profiles.{govIdEncrypted, bankAccountEncrypted, salaryEncrypted}
  await rotateModelColumns(prisma, {
    batchSize,
    dryRun,
    fromKid: options.fromKid,
    keyring,
    report,
    tableLabel: 'staff_profiles',
    columns: ['govIdEncrypted', 'bankAccountEncrypted', 'salaryEncrypted'],
    fetchBatch: (tx, cursor) =>
      tx.staffProfile.findMany({
        where: {
          OR: [
            { govIdEncrypted: { not: null } },
            { bankAccountEncrypted: { not: null } },
            { salaryEncrypted: { not: null } },
          ],
        },
        select: {
          id: true,
          govIdEncrypted: true,
          bankAccountEncrypted: true,
          salaryEncrypted: true,
        },
        orderBy: { id: 'asc' },
        take: batchSize,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
    updateRow: (tx, id, updates) => tx.staffProfile.update({ where: { id }, data: updates }),
  });

  // 3. students.{govIdEncrypted, medicalNotesEncrypted}
  await rotateModelColumns(prisma, {
    batchSize,
    dryRun,
    fromKid: options.fromKid,
    keyring,
    report,
    tableLabel: 'students',
    columns: ['govIdEncrypted', 'medicalNotesEncrypted'],
    fetchBatch: (tx, cursor) =>
      tx.student.findMany({
        where: {
          OR: [
            { govIdEncrypted: { not: null } },
            { medicalNotesEncrypted: { not: null } },
          ],
        },
        select: { id: true, govIdEncrypted: true, medicalNotesEncrypted: true },
        orderBy: { id: 'asc' },
        take: batchSize,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
    updateRow: (tx, id, updates) => tx.student.update({ where: { id }, data: updates }),
  });

  // 4. guardians.govIdEncrypted
  await rotateModelColumns(prisma, {
    batchSize,
    dryRun,
    fromKid: options.fromKid,
    keyring,
    report,
    tableLabel: 'guardians',
    columns: ['govIdEncrypted'],
    fetchBatch: (tx, cursor) =>
      tx.guardian.findMany({
        where: { govIdEncrypted: { not: null } },
        select: { id: true, govIdEncrypted: true },
        orderBy: { id: 'asc' },
        take: batchSize,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
    updateRow: (tx, id, updates) => tx.guardian.update({ where: { id }, data: updates }),
  });

  // 5. admission_applications.govIdEncrypted
  await rotateModelColumns(prisma, {
    batchSize,
    dryRun,
    fromKid: options.fromKid,
    keyring,
    report,
    tableLabel: 'admission_applications',
    columns: ['govIdEncrypted'],
    fetchBatch: (tx, cursor) =>
      tx.admissionApplication.findMany({
        where: { govIdEncrypted: { not: null } },
        select: { id: true, govIdEncrypted: true },
        orderBy: { id: 'asc' },
        take: batchSize,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
    updateRow: (tx, id, updates) =>
      tx.admissionApplication.update({ where: { id }, data: updates }),
  });

  return report;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let dryRun = false;
  let fromKid: string | undefined;
  let batchSize = 200;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--from-kid') {
      fromKid = args[i + 1];
      i += 1;
    } else if (arg === '--batch-size') {
      batchSize = Number.parseInt(args[i + 1] ?? '200', 10);
      i += 1;
    }
  }

  const keysJson = process.env['ENCRYPTION_KEYS_JSON'];
  const activeKid = process.env['ENCRYPTION_ACTIVE_KID'];
  const dbUrl = process.env['DATABASE_URL'] ?? process.env['DIRECT_MIGRATION_URL'];

  if (!keysJson || !activeKid || !dbUrl) {
    throw new Error('ENCRYPTION_KEYS_JSON, ENCRYPTION_ACTIVE_KID, and DATABASE_URL must be set');
  }

  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  try {
    const report = await rotateAllEncryptedFields(prisma, {
      keysJson,
      activeKid,
      fromKid,
      batchSize,
      dryRun,
    });
    console.log(JSON.stringify(report, null, 2));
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
