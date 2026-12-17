import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { createGuardrails, generateSync } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  executeBulkImport,
  rollbackBulkImport,
  type RollbackManifest,
} from '../prisma/bulk-import';

const TEST_TOTP_GUARDRAILS = createGuardrails({ MIN_SECRET_BYTES: 10 });
const DEMO_PASSWORD = process.env['DEMO_SEED_PASSWORD'] ?? 'DemoPass!2026';
const DEMO_TOTP_SECRET = process.env['DEMO_DEV_TOTP_SECRET'] ?? 'JBSWY3DPEHPK3PXP';

function currentDemoTotp(): string {
  return generateSync({ secret: DEMO_TOTP_SECRET, guardrails: TEST_TOTP_GUARDRAILS });
}

describe('Pilot Bulk CSV Import Tooling (Dry-Run, Error Report, RLS, Audit & Rollback E2E)', () => {
  const dbUrl =
    process.env['DATABASE_URL'] ??
    'postgresql://sms_app:dev_app_pass_change_me@localhost:5432/sms_db?schema=public';
  let prisma: PrismaClient;
  let workDir: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'sms-bulk-import-'));
    prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  });

  afterAll(async () => {
    if (workDir && existsSync(workDir)) {
      rmSync(workDir, { recursive: true, force: true });
    }
    await prisma.$disconnect();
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
      actorEmail: 'principal@school.local',
      actorPassword: DEMO_PASSWORD,
      actorTotp: currentDemoTotp(),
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

  it('imports valid student batch under sms_app RLS, encrypts govId, writes audit log, and cleanly rolls back', async () => {
    const suffix = Date.now().toString().slice(-6);
    const adm1 = `ADM-PLT-${suffix}-1`;
    const adm2 = `ADM-PLT-${suffix}-2`;
    const manifestPath = join(workDir, 'rollback-manifest.json');

    const validCsv = [
      'admissionNumber,firstName,lastName,dob,gender,gradeCode,sectionName,academicYearName,guardianFirstName,guardianLastName,guardianPhone,guardianEmail,relationship,consentVersion,consentVerified,govId',
      `${adm1},Meera,Joshi,2016-02-14,FEMALE,GRADE_5,A,2026-2027,Sunita,Joshi,+91-9822222221,sunita.${suffix}@example.org,MOTHER,2026.1,true,AADHAAR-1111`,
      `${adm2},Arjun,Kulkarni,2015-11-22,MALE,GRADE_6,A,2026-2027,Vivek,Kulkarni,+91-9822222222,vivek.${suffix}@example.org,FATHER,2026.1,true,AADHAAR-2222`,
    ].join('\n');

    const dryRes = await executeBulkImport(prisma, {
      entity: 'students',
      csvContent: validCsv,
      actorEmail: 'principal@school.local',
      actorPassword: DEMO_PASSWORD,
      actorTotp: currentDemoTotp(),
      dryRun: true,
    });
    expect(dryRes.validRows).toBe(2);
    expect(dryRes.errorCount).toBe(0);
    expect(dryRes.importedRows).toBe(0);

    const liveRes = await executeBulkImport(prisma, {
      entity: 'students',
      csvContent: validCsv,
      actorEmail: 'principal@school.local',
      actorPassword: DEMO_PASSWORD,
      actorTotp: currentDemoTotp(),
      dryRun: false,
      rollbackManifestPath: manifestPath,
    });
    expect(liveRes.errorCount).toBe(0);
    expect(liveRes.importedRows).toBe(2);
    expect(existsSync(manifestPath)).toBe(true);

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
    expect(verifyCreated.audits[0]!.actorEmail).toBe('principal@school.local');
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
        actorEmail: 'principal@school.local',
        actorPassword: 'WrongPassword!999',
        actorTotp: currentDemoTotp(),
        dryRun: true,
      }),
    ).rejects.toThrow(/invalid password/i);

    await expect(
      executeBulkImport(prisma, {
        entity: 'students',
        csvContent: validCsv,
        actorEmail: 'principal@school.local',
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
        actorTotp: currentDemoTotp(),
        dryRun: true,
      }),
    ).rejects.toThrow(/TOTP MFA enabled/i);

    await expect(
      executeBulkImport(prisma, {
        entity: 'students',
        csvContent: validCsv,
        actorEmail: 'accountant@school.local',
        actorPassword: DEMO_PASSWORD,
        actorTotp: currentDemoTotp(),
        dryRun: true,
      }),
    ).rejects.toThrow(/Unauthorized bulk import operator/i);

    // Clean rollback requires re-authenticated operator credentials
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as RollbackManifest;
    await expect(
      rollbackBulkImport(prisma, manifest, {
        actorEmail: 'principal@school.local',
        actorPassword: DEMO_PASSWORD,
        actorTotp: '000000',
      }),
    ).rejects.toThrow(/invalid TOTP/i);

    const rbRes = await rollbackBulkImport(prisma, manifest, {
      actorEmail: 'principal@school.local',
      actorPassword: DEMO_PASSWORD,
      actorTotp: currentDemoTotp(),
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
