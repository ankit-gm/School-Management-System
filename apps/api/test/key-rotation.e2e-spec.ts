import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { randomBytes, randomUUID } from 'crypto';
import {
  decryptVersionedCiphertext,
  encryptVersionedCiphertext,
  parseEncryptionKeyring,
  rotateAllEncryptedFields,
} from '../prisma/rotate-encryption-keys';

describe('Field Encryption Key Rotation E2E (All 8 Encrypted Columns under sms_app FORCE RLS)', () => {
  const dbUrl =
    process.env['DATABASE_URL'] ??
    'postgresql://sms_app:dev_app_pass_change_me@localhost:5432/sms_db?schema=public';
  const adminUrl =
    process.env['DIRECT_MIGRATION_URL'] ??
    'postgresql://sms_migrator:dev_migrator_pass_change_me@localhost:5432/sms_db?schema=public';

  let appPrisma: PrismaClient;
  let migratorPrisma: PrismaClient;

  const key1B64 =
    process.env['ENCRYPTION_KEYS_JSON']
      ? (JSON.parse(process.env['ENCRYPTION_KEYS_JSON']) as Record<string, string>)['k1'] ??
        Buffer.alloc(32, 0).toString('base64')
      : Buffer.alloc(32, 0).toString('base64');
  const key1Buf = Buffer.from(key1B64, 'base64');
  const key2Buf = randomBytes(32);
  const key2B64 = key2Buf.toString('base64');
  const rotatedKeysJson = JSON.stringify({ k1: key1B64, k2: key2B64 });

  const suffix = randomUUID().slice(0, 8);
  const ids = {
    userId: randomUUID(),
    staffProfileId: randomUUID(),
    studentId: randomUUID(),
    guardianId: randomUUID(),
    admissionId: randomUUID(),
    gradeLevelId: '',
    academicYearId: '',
  };

  beforeAll(async () => {
    appPrisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
    migratorPrisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });

    await migratorPrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN,PRINCIPAL,ADMISSIONS', true)`;

      const grade = await tx.gradeLevel.findFirstOrThrow();
      const year = await tx.academicYear.findFirstOrThrow();
      ids.gradeLevelId = grade.id;
      ids.academicYearId = year.id;

      await tx.user.create({
        data: {
          id: ids.userId,
          email: `keyrot-${suffix}@school.local`,
          firstName: 'Rotate',
          lastName: 'Test',
          passwordHash: 'not-a-login-hash',
          totpSecretEncrypted: encryptVersionedCiphertext('TOTP-SECRET-1', 'k1', key1Buf),
        },
      });

      await tx.staffProfile.create({
        data: {
          id: ids.staffProfileId,
          userId: ids.userId,
          employeeCode: `EMP-KR-${suffix}`,
          designation: 'Teacher',
          joiningDate: new Date('2025-06-01'),
          govIdEncrypted: encryptVersionedCiphertext('GOV-STAFF-1', 'k1', key1Buf),
          bankAccountEncrypted: encryptVersionedCiphertext('BANK-ACC-1', 'k1', key1Buf),
          salaryEncrypted: encryptVersionedCiphertext('75000', 'k1', key1Buf),
        },
      });

      await tx.student.create({
        data: {
          id: ids.studentId,
          admissionNumber: `ADM-KR-${suffix}`,
          firstName: 'KeyRot',
          lastName: 'Student',
          dob: new Date('2015-05-05'),
          gender: 'FEMALE',
          govIdEncrypted: encryptVersionedCiphertext('GOV-STU-1', 'k1', key1Buf),
          medicalNotesEncrypted: encryptVersionedCiphertext('ALLERGY-PEANUT', 'k1', key1Buf),
        },
      });

      await tx.guardian.create({
        data: {
          id: ids.guardianId,
          firstName: 'KeyRot',
          lastName: 'Guardian',
          phone: '9999900001',
          govIdEncrypted: encryptVersionedCiphertext('GOV-GUARD-1', 'k1', key1Buf),
        },
      });

      await tx.admissionApplication.create({
        data: {
          id: ids.admissionId,
          applicationNumber: `APP-KR-${suffix}`,
          academicYearId: ids.academicYearId,
          targetGradeId: ids.gradeLevelId,
          applicantFirstName: 'KeyRot',
          applicantLastName: 'Applicant',
          dob: new Date('2016-01-01'),
          gender: 'FEMALE',
          guardianFirstName: 'KeyRot',
          guardianLastName: 'Parent',
          guardianPhone: '9999900002',
          guardianRelationship: 'MOTHER',
          dedupKey: `dedup-kr-${suffix}`,
          govIdEncrypted: encryptVersionedCiphertext('GOV-ADM-1', 'k1', key1Buf),
        },
      });
    });
  });

  afterAll(async () => {
    await migratorPrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN,PRINCIPAL,ADMISSIONS', true)`;
      await tx.admissionApplication.deleteMany({ where: { id: ids.admissionId } });
      await tx.guardian.deleteMany({ where: { id: ids.guardianId } });
      await tx.student.deleteMany({ where: { id: ids.studentId } });
      await tx.staffProfile.deleteMany({ where: { id: ids.staffProfileId } });
      await tx.user.deleteMany({ where: { id: ids.userId } });
    });
    await appPrisma.$disconnect();
    await migratorPrisma.$disconnect();
  });

  it('rotates all 8 encrypted columns from k1 to k2 under sms_app FORCE RLS and decrypts without k1', async () => {
    // 1. Dry run reports at least the 8 seeded ciphertexts without mutating our rows
    const dryReport = await rotateAllEncryptedFields(appPrisma, {
      keysJson: rotatedKeysJson,
      activeKid: 'k2',
      fromKid: 'k1',
      batchSize: 50,
      dryRun: true,
    });
    expect(dryReport.totalRotated).toBeGreaterThanOrEqual(8);

    // Verify our user row is still on k1 after dry-run
    const stillK1 = await appPrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN', true)`;
      return tx.user.findUniqueOrThrow({ where: { id: ids.userId } });
    });
    expect(stillK1.totpSecretEncrypted).toMatch(/^v1:k1:/);

    // 2. Live rotation under non-owner sms_app role
    const liveReport = await rotateAllEncryptedFields(appPrisma, {
      keysJson: rotatedKeysJson,
      activeKid: 'k2',
      fromKid: 'k1',
      batchSize: 50,
      dryRun: false,
    });
    expect(liveReport.totalRotated).toBeGreaterThanOrEqual(8);
    expect(Object.keys(liveReport.columns).sort()).toEqual([
      'admission_applications.govIdEncrypted',
      'guardians.govIdEncrypted',
      'staff_profiles.bankAccountEncrypted',
      'staff_profiles.govIdEncrypted',
      'staff_profiles.salaryEncrypted',
      'students.govIdEncrypted',
      'students.medicalNotesEncrypted',
      'users.totpSecretEncrypted',
    ]);

    // 3. Re-read all 8 columns and decrypt using ONLY k2
    const k2Only = parseEncryptionKeyring(JSON.stringify({ k2: key2B64 }), 'k2');
    const fetched = await appPrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN,PRINCIPAL,ADMISSIONS', true)`;
      return {
        user: await tx.user.findUniqueOrThrow({ where: { id: ids.userId } }),
        staff: await tx.staffProfile.findUniqueOrThrow({ where: { id: ids.staffProfileId } }),
        student: await tx.student.findUniqueOrThrow({ where: { id: ids.studentId } }),
        guardian: await tx.guardian.findUniqueOrThrow({ where: { id: ids.guardianId } }),
        admission: await tx.admissionApplication.findUniqueOrThrow({ where: { id: ids.admissionId } }),
      };
    });

    expect(decryptVersionedCiphertext(fetched.user.totpSecretEncrypted!, k2Only.keys).plaintext).toBe('TOTP-SECRET-1');
    expect(decryptVersionedCiphertext(fetched.staff.govIdEncrypted!, k2Only.keys).plaintext).toBe('GOV-STAFF-1');
    expect(decryptVersionedCiphertext(fetched.staff.bankAccountEncrypted!, k2Only.keys).plaintext).toBe('BANK-ACC-1');
    expect(decryptVersionedCiphertext(fetched.staff.salaryEncrypted!, k2Only.keys).plaintext).toBe('75000');
    expect(decryptVersionedCiphertext(fetched.student.govIdEncrypted!, k2Only.keys).plaintext).toBe('GOV-STU-1');
    expect(decryptVersionedCiphertext(fetched.student.medicalNotesEncrypted!, k2Only.keys).plaintext).toBe('ALLERGY-PEANUT');
    expect(decryptVersionedCiphertext(fetched.guardian.govIdEncrypted!, k2Only.keys).plaintext).toBe('GOV-GUARD-1');
    expect(decryptVersionedCiphertext(fetched.admission.govIdEncrypted!, k2Only.keys).plaintext).toBe('GOV-ADM-1');

    // 4. Re-rotate back to k1 so existing seeded demo rows remain decryptable by .env's k1
    const rollbackReport = await rotateAllEncryptedFields(appPrisma, {
      keysJson: rotatedKeysJson,
      activeKid: 'k1',
      fromKid: 'k2',
      batchSize: 50,
      dryRun: false,
    });
    expect(rollbackReport.totalRotated).toBeGreaterThanOrEqual(8);
  });
});
