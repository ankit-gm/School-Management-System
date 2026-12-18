import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import { createGuardrails, generateSecret, generateSync } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  executeBulkImport,
  parseBulkImportCliArgs,
  promptHiddenCredential,
  rollbackBulkImport,
  type RollbackManifest,
} from '../prisma/bulk-import';

const TEST_TOTP_GUARDRAILS = createGuardrails({ MIN_SECRET_BYTES: 10 });
const DEMO_PASSWORD = process.env['DEMO_SEED_PASSWORD'] ?? 'DemoPass!2026';

function encryptTestField(plaintext: string): string {
  const activeKid = process.env['ENCRYPTION_ACTIVE_KID'] ?? 'k1';
  const keysJson =
    process.env['ENCRYPTION_KEYS_JSON'] ??
    '{"k1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}';
  const keys = JSON.parse(keysJson) as Record<string, string>;
  const key = Buffer.from(keys[activeKid]!, 'base64');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${activeKid}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function totpForOffset(secret: string, offsetSeconds: number): string {
  return generateSync({
    secret,
    epoch: Math.floor(Date.now() / 1000) + offsetSeconds,
    guardrails: TEST_TOTP_GUARDRAILS,
  });
}

describe('Pilot Bulk CSV Import Tooling (Dry-Run, Error Report, RLS, Audit & Rollback E2E)', () => {
  const dbUrl =
    process.env['DATABASE_URL'] ??
    'postgresql://sms_app:dev_app_pass_change_me@localhost:5432/sms_db?schema=public';
  let prisma: PrismaClient;
  let workDir: string;
  let opUserId: string;
  let opEmail: string;
  let opSecret: string;

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'sms-bulk-import-'));
    prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
    opUserId = randomUUID();
    opEmail = `bulk-op-${randomUUID().slice(0, 8)}@school.local`;
    opSecret = generateSecret();
    const passwordHash = await argon2.hash(DEMO_PASSWORD, { type: argon2.argon2id });

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN,PRINCIPAL,SYSTEM_AUTH', true)`;
      const principalRole = await tx.role.findUniqueOrThrow({
        where: { code: 'PRINCIPAL' },
        select: { id: true },
      });
      await tx.user.create({
        data: {
          id: opUserId,
          email: opEmail,
          firstName: 'Bulk',
          lastName: 'Operator',
          passwordHash,
          mfaEnabled: true,
          totpSecretEncrypted: encryptTestField(opSecret),
        },
      });
      await tx.userRole.create({
        data: { userId: opUserId, roleId: principalRole.id },
      });
    });
  });

  afterAll(async () => {
    if (opUserId) {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
        await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN', true)`;
        await tx.user.updateMany({
          where: { id: opUserId },
          data: { status: 'SUSPENDED', deletedAt: new Date() },
        });
      });
    }
    if (workDir && existsSync(workDir)) {
      rmSync(workDir, { recursive: true, force: true });
    }
    await prisma.$disconnect();
  });

  it('refuses argv/env credentials and captures password/TOTP strictly from non-echoing prompt', async () => {
    expect(() =>
      parseBulkImportCliArgs(['--entity', 'students', '--actor-password', 'secret'], {}),
    ).toThrow(/non-echoing prompt only/i);
    expect(() =>
      parseBulkImportCliArgs(['--entity', 'students', '--actor-totp=123456'], {}),
    ).toThrow(/non-echoing prompt only/i);
    expect(() =>
      parseBulkImportCliArgs(['--entity', 'students'], { BULK_IMPORT_ACTOR_PASSWORD: 'secret' }),
    ).toThrow(/BULK_IMPORT_ACTOR_PASSWORD/i);
    expect(() =>
      parseBulkImportCliArgs(['--entity', 'students'], { BULK_IMPORT_ACTOR_TOTP: '123456' }),
    ).toThrow(/BULK_IMPORT_ACTOR_TOTP/i);

    const mockInput = new PassThrough() as PassThrough & {
      isTTY?: boolean;
      isRaw?: boolean;
      setRawMode?: (mode: boolean) => void;
    };
    mockInput.isTTY = true;
    const rawModes: boolean[] = [];
    mockInput.setRawMode = (mode: boolean) => {
      rawModes.push(mode);
      mockInput.isRaw = mode;
    };
    const mockOutput = new PassThrough();
    let echoedOutput = '';
    mockOutput.on('data', (chunk) => {
      echoedOutput += chunk.toString('utf8');
    });

    const promptPromise = promptHiddenCredential('Operator password (hidden): ', {
      input: mockInput,
      output: mockOutput,
      requireTty: true,
    });
    mockInput.write('SuperSecretPass!99\r');
    const captured = await promptPromise;

    expect(captured).toBe('SuperSecretPass!99');
    expect(echoedOutput).toBe('Operator password (hidden): \n');
    expect(echoedOutput).not.toContain('SuperSecretPass!99');
    expect(rawModes).toEqual([true, false]);
  });

  it('runs dry-run validation without committing rows and produces structured error report for invalid/formula CSV rows', async () => {
    const errorReportPath = join(workDir, 'invalid-report.json');
    const badCsv = [
      'admissionNumber,firstName,lastName,dob,gender,gradeCode,sectionName,academicYearName,guardianFirstName,guardianLastName,guardianPhone,guardianEmail,relationship,consentVersion,consentVerified,govId',
      'ADM-PILOT-OK1,Asha,Nair,2016-05-10,FEMALE,GRADE_5,A,2026-2027,Deepa,Nair,+91-9811111111,deepa@example.org,MOTHER,2026.1,true,XXXX-1111',
      'ADM-PILOT-BAD1,=cmd|calc,Sharma,invalid-date,FEMALE,UNKNOWN_GRADE,A,2026-2027,Raj,Sharma,123,bad-email,FATHER,2026.1,true,',
    ].join('\n');

    const res = await executeBulkImport(prisma, {
      entity: 'students',
      csvContent: badCsv,
      actorEmail: opEmail,
      actorPassword: DEMO_PASSWORD,
      actorTotp: totpForOffset(opSecret, -30),
      dryRun: true,
      errorReportPath,
    });

    expect(res.dryRun).toBe(true);
    expect(res.totalRows).toBe(2);
    expect(res.importedRows).toBe(0);
    expect(res.errorCount).toBeGreaterThanOrEqual(1);
    expect(existsSync(errorReportPath)).toBe(true);

    const parsedReport = JSON.parse(readFileSync(errorReportPath, 'utf8')) as { errors: unknown[] };
    expect(parsedReport.errors.length).toBeGreaterThanOrEqual(1);

    // Ensure ADM-PILOT-OK1 was NOT committed during dry-run
    const found = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'PRINCIPAL', true)`;
      return tx.student.findUnique({ where: { admissionNumber: 'ADM-PILOT-OK1' } });
    });
    expect(found).toBeNull();
  });

  it('imports valid student batch under sms_app RLS, enforces single-use TOTP, encrypts govId, writes audit log, and rolls back', async () => {
    const suffix = Date.now().toString().slice(-6);
    const adm1 = `ADM-PLT-${suffix}-1`;
    const adm2 = `ADM-PLT-${suffix}-2`;
    const manifestPath = join(workDir, 'rollback-manifest.json');

    const validCsv = [
      'admissionNumber,firstName,lastName,dob,gender,gradeCode,sectionName,academicYearName,guardianFirstName,guardianLastName,guardianPhone,guardianEmail,relationship,consentVersion,consentVerified,govId',
      `${adm1},Meera,Joshi,2016-02-14,FEMALE,GRADE_5,A,2026-2027,Sunita,Joshi,+91-9822222221,sunita.${suffix}@example.org,MOTHER,2026.1,true,AADHAAR-1111`,
      `${adm2},Arjun,Kulkarni,2015-11-22,MALE,GRADE_6,A,2026-2027,Vivek,Kulkarni,+91-9822222222,vivek.${suffix}@example.org,FATHER,2026.1,true,AADHAAR-2222`,
    ].join('\n');

    const liveTotp = totpForOffset(opSecret, 0);
    const liveRes = await executeBulkImport(prisma, {
      entity: 'students',
      csvContent: validCsv,
      actorEmail: opEmail,
      actorPassword: DEMO_PASSWORD,
      actorTotp: liveTotp,
      dryRun: false,
      rollbackManifestPath: manifestPath,
    });
    expect(liveRes.errorCount).toBe(0);
    expect(liveRes.importedRows).toBe(2);
    expect(existsSync(manifestPath)).toBe(true);

    // Reusing the EXACT same TOTP code must fail immediately (single-use enforcement)
    await expect(
      executeBulkImport(prisma, {
        entity: 'students',
        csvContent: validCsv,
        actorEmail: opEmail,
        actorPassword: DEMO_PASSWORD,
        actorTotp: liveTotp,
        dryRun: true,
      }),
    ).rejects.toThrow(/TOTP code already used/i);

    const verifyCreated = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'PRINCIPAL', true)`;
      const s1 = await tx.student.findUniqueOrThrow({ where: { admissionNumber: adm1 } });
      const audits = await tx.auditLog.findMany({
        where: { action: 'PILOT_BULK_IMPORT_EXECUTED', resourceId: liveRes.batchId },
      });
      return { s1, audits };
    });
    expect(verifyCreated.s1.govIdEncrypted).toMatch(/^v1:k1:/);
    expect(verifyCreated.s1.govIdHmac).toMatch(/^[a-f0-9]{64}$/);
    expect(verifyCreated.audits).toHaveLength(1);
    expect(verifyCreated.audits[0]!.actorEmail).toBe(opEmail);
    expect(verifyCreated.audits[0]!.actorRole).toContain('PRINCIPAL');
    expect(
      (verifyCreated.audits[0]!.metadata as { sourceCsvSha256?: string }).sourceCsvSha256,
    ).toBe(liveRes.sourceCsvSha256);

    // Artifact files written with owner-only 0o600 permissions
    expect(statSync(manifestPath).mode & 0o777).toBe(0o600);

    // Reject wrong password, wrong TOTP, non-MFA user, and non-Principal MFA user before any DB writes
    await expect(
      executeBulkImport(prisma, {
        entity: 'students',
        csvContent: validCsv,
        actorEmail: opEmail,
        actorPassword: 'WrongPassword!999',
        actorTotp: totpForOffset(opSecret, 30),
        dryRun: true,
      }),
    ).rejects.toThrow(/invalid password/i);

    await expect(
      executeBulkImport(prisma, {
        entity: 'students',
        csvContent: validCsv,
        actorEmail: opEmail,
        actorPassword: DEMO_PASSWORD,
        actorTotp: '000000',
        dryRun: true,
      }),
    ).rejects.toThrow(/invalid TOTP/i);

    await expect(
      executeBulkImport(prisma, {
        entity: 'students',
        csvContent: validCsv,
        actorEmail: 'teacher@school.local',
        actorPassword: DEMO_PASSWORD,
        actorTotp: totpForOffset(opSecret, 30),
        dryRun: true,
      }),
    ).rejects.toThrow(/TOTP MFA enabled/i);

    const accSecret = process.env['DEMO_DEV_TOTP_SECRET'] ?? 'JBSWY3DPEHPK3PXP';
    await expect(
      executeBulkImport(prisma, {
        entity: 'students',
        csvContent: validCsv,
        actorEmail: 'accountant@school.local',
        actorPassword: DEMO_PASSWORD,
        actorTotp: totpForOffset(accSecret, 0),
        dryRun: true,
      }),
    ).rejects.toThrow(/Unauthorized bulk import operator/i);

    // Clean rollback requires re-authenticated operator credentials with a fresh unused TOTP step
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as RollbackManifest;
    await expect(
      rollbackBulkImport(prisma, manifest, {
        actorEmail: opEmail,
        actorPassword: DEMO_PASSWORD,
        actorTotp: '000000',
      }),
    ).rejects.toThrow(/invalid TOTP/i);

    const rbRes = await rollbackBulkImport(prisma, manifest, {
      actorEmail: opEmail,
      actorPassword: DEMO_PASSWORD,
      actorTotp: totpForOffset(opSecret, 30),
    });
    expect(rbRes.removedStudents).toBe(2);

    const afterRollback = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'PRINCIPAL', true)`;
      const s1After = await tx.student.findUnique({ where: { admissionNumber: adm1 } });
      const rbAudit = await tx.auditLog.count({
        where: { action: 'PILOT_BULK_IMPORT_ROLLED_BACK', resourceId: liveRes.batchId },
      });
      return { s1After, rbAudit };
    });
    expect(afterRollback.s1After).toBeNull();
    expect(afterRollback.rbAudit).toBe(1);
  });
});
