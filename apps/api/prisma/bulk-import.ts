import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PrismaClient, type Gender, type RelationshipType } from '@prisma/client';
import * as argon2 from 'argon2';
import { createGuardrails, verifySync } from 'otplib';
import { z } from 'zod';

if (typeof process.loadEnvFile === 'function' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

export type ImportEntityType = 'students' | 'staff';

export interface ImportRowError {
  rowNumber: number;
  identifier: string;
  field: string;
  code: string;
  message: string;
}

export interface RollbackManifest {
  version: 'sms-bulk-import-v1';
  batchId: string;
  entity: ImportEntityType;
  actorUserId: string;
  actorEmail: string;
  actorRoles: string[];
  sourceCsvSha256: string;
  executedAt: string;
  createdIds: {
    consentIds: string[];
    enrollmentIds: string[];
    studentGuardianIds: string[];
    studentIds: string[];
    guardianIds: string[];
    teacherDirectoryIds: string[];
    staffProfileIds: string[];
    userRoleIds: string[];
    userIds: string[];
  };
}

export interface BulkImportResult {
  batchId: string;
  entity: ImportEntityType;
  dryRun: boolean;
  sourceCsvSha256: string;
  actorEmail: string;
  totalRows: number;
  validRows: number;
  importedRows: number;
  errorCount: number;
  errors: ImportRowError[];
  rollbackManifestPath?: string;
  errorReportPath?: string;
}

export interface OperatorAuthCredentials {
  actorEmail: string;
  actorPassword: string;
  actorTotp: string;
}

const TOTP_GUARDRAILS = createGuardrails({ MIN_SECRET_BYTES: 10 });

function decryptFieldFromEnv(encoded: string): string {
  const parts = encoded.split(':');
  if (parts.length !== 5 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted field format');
  }
  const [, kid, ivB64, tagB64, cipherB64] = parts as [string, string, string, string, string];
  const keysJson =
    process.env['ENCRYPTION_KEYS_JSON'] ??
    '{"k1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}';
  const keys = JSON.parse(keysJson) as Record<string, string>;
  const keyB64 = keys[kid];
  if (!keyB64) {
    throw new Error(`Missing encryption key for kid "${kid}"`);
  }
  const key = Buffer.from(keyB64, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(cipherB64, 'base64')), decipher.final()]).toString(
    'utf8',
  );
}

async function authenticateBulkOperator(
  prisma: PrismaClient,
  creds: OperatorAuthCredentials,
): Promise<{ id: string; email: string; actorRoles: string[]; actorRoleCodesCsv: string }> {
  const email = creds.actorEmail.trim().toLowerCase();
  if (!email || !creds.actorPassword || !creds.actorTotp?.trim()) {
    throw new Error(
      'Bulk import authentication requires non-empty actorEmail, actorPassword, and actorTotp',
    );
  }

  const actor = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', 'SYSTEM_AUTH', true)`;
    return tx.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        status: true,
        deletedAt: true,
        passwordHash: true,
        mfaEnabled: true,
        totpSecretEncrypted: true,
        userRoles: {
          include: {
            role: { select: { code: true } },
          },
        },
      },
    });
  });

  if (!actor || actor.deletedAt !== null || actor.status !== 'ACTIVE') {
    throw new Error(`Bulk import operator authentication failed for "${email}"`);
  }

  const passwordOk = await argon2.verify(actor.passwordHash, creds.actorPassword).catch(() => false);
  if (!passwordOk) {
    throw new Error(`Bulk import operator authentication failed for "${email}": invalid password`);
  }

  if (!actor.mfaEnabled || !actor.totpSecretEncrypted) {
    throw new Error(
      `Bulk import operator "${email}" must have TOTP MFA enabled before executing bulk imports`,
    );
  }

  const totpSecret = decryptFieldFromEnv(actor.totpSecretEncrypted);
  const normalizedTotp = creds.actorTotp.trim();
  const totpValid = verifySync({
    token: normalizedTotp,
    secret: totpSecret,
    epochTolerance: 30,
    guardrails: TOTP_GUARDRAILS,
  }).valid;
  if (!totpValid) {
    throw new Error(`Bulk import operator authentication failed for "${email}": invalid TOTP code`);
  }

  const actorRoles = actor.userRoles
    .map((ur) => ur.role.code)
    .filter((code) => code.length > 0);
  if (!actorRoles.includes('PRINCIPAL') && !actorRoles.includes('SUPER_ADMIN')) {
    throw new Error(
      `Unauthorized bulk import operator "${actor.email}": active PRINCIPAL or SUPER_ADMIN role required`,
    );
  }
  const actorRoleCodesCsv = actorRoles.join(',');

  // Enforce single-use TOTP per operator inside an atomic per-operator advisory lock transaction.
  // Replayed TOTP codes within +/- 120s are rejected before any bulk operation proceeds.
  const totpHash = createHmac('sha256', actor.id).update(normalizedTotp).digest('hex');
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`bulk-totp:${actor.id}`}))`;
    await tx.$executeRaw`SELECT set_config('app.user_id', ${actor.id}, true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', ${actorRoleCodesCsv}, true)`;

    const priorUses = await tx.$queryRaw<Array<{ exists: number }>>`
      SELECT 1 AS "exists"
      FROM "audit_logs"
      WHERE "actorUserId" = ${actor.id}
        AND "action" = 'PILOT_BULK_IMPORT_TOTP_CONSUMED'
        AND "createdAt" >= NOW() - INTERVAL '120 seconds'
        AND "metadata"->>'totpHash' = ${totpHash}
      LIMIT 1
    `;
    if (priorUses.length > 0) {
      throw new Error(
        `Bulk import authentication failed for "${actor.email}": TOTP code already used (single-use enforced)`,
      );
    }

    await tx.$executeRaw`SELECT set_config('app.role_codes', 'SYSTEM_AUDIT', true)`;
    const consumedMeta = JSON.stringify({ totpHash });
    await tx.$executeRaw`
      INSERT INTO "audit_logs" (
        "id", "actorUserId", "actorEmail", "actorRole",
        "action", "resource", "status", "metadata", "createdAt"
      ) VALUES (
        gen_random_uuid()::text,
        ${actor.id},
        ${actor.email},
        ${actorRoleCodesCsv},
        'PILOT_BULK_IMPORT_TOTP_CONSUMED',
        'bulk_import_auth',
        'SUCCESS'::"AuditStatus",
        ${consumedMeta}::jsonb,
        NOW()
      )
    `;
  });

  return {
    id: actor.id,
    email: actor.email,
    actorRoles,
    actorRoleCodesCsv,
  };
}

const studentCsvRowSchema = z.object({
  admissionNumber: z.string().trim().min(3).max(40),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD date'),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']),
  gradeCode: z.string().trim().min(1).max(40),
  sectionName: z.string().trim().min(1).max(20),
  academicYearName: z.string().trim().min(4).max(30),
  guardianFirstName: z.string().trim().min(1).max(80),
  guardianLastName: z.string().trim().min(1).max(80),
  guardianPhone: z.string().trim().min(10).max(20),
  guardianEmail: z.string().trim().email().optional().or(z.literal('')),
  relationship: z.enum(['MOTHER', 'FATHER', 'GUARDIAN']),
  consentVersion: z.string().trim().min(1).max(20),
  consentVerified: z.enum(['true', 'TRUE', '1', 'yes']),
  govId: z.string().trim().max(40).optional().or(z.literal('')),
  bloodGroup: z.string().trim().max(10).optional().or(z.literal('')),
  healthAlert: z.string().trim().max(240).optional().or(z.literal('')),
});

const staffCsvRowSchema = z.object({
  employeeCode: z.string().trim().min(3).max(40),
  email: z.string().trim().email(),
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  designation: z.string().trim().min(1).max(80),
  department: z.string().trim().max(80).optional().or(z.literal('')),
  joiningDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD date'),
  roleCode: z.enum(['TEACHER', 'LIBRARIAN', 'ADMISSIONS', 'ACADEMIC_COORDINATOR']),
  govId: z.string().trim().max(40).optional().or(z.literal('')),
});

function sanitizeFormulaText(val: string): string {
  const trimmed = val.trim();
  if (/^[=+\-@\t\r]/.test(trimmed)) {
    throw new Error('Value starts with disallowed spreadsheet formula prefix');
  }
  return trimmed;
}

export function parseCsvRecords(csvContent: string): Record<string, string>[] {
  const normalized = csvContent.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines: string[][] = [];
  let currentField = '';
  let currentRow: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!;
    if (inQuotes) {
      if (ch === '"' && normalized[i + 1] === '"') {
        currentField += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      if (currentRow.some((cell) => cell.trim().length > 0)) {
        lines.push(currentRow);
      }
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    if (currentRow.some((cell) => cell.trim().length > 0)) {
      lines.push(currentRow);
    }
  }

  if (lines.length < 2) {
    return [];
  }
  const headers = lines[0]!.map((h) => h.trim());
  const rows: Record<string, string>[] = [];
  for (let r = 1; r < lines.length; r += 1) {
    const row = lines[r]!;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      obj[headers[c]!] = (row[c] ?? '').trim();
    }
    rows.push(obj);
  }
  return rows;
}

function encryptFieldFromEnv(plaintext: string): string {
  const activeKid = process.env['ENCRYPTION_ACTIVE_KID'] ?? 'k1';
  const keysJson =
    process.env['ENCRYPTION_KEYS_JSON'] ??
    '{"k1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}';
  const keys = JSON.parse(keysJson) as Record<string, string>;
  const key = Buffer.from(keys[activeKid]!, 'base64');
  if (key.length !== 32) {
    throw new Error(`Invalid active encryption key length for ${activeKid}`);
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${activeKid}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function hmacFromEnv(value: string): string {
  const secret = process.env['BLIND_INDEX_HMAC_SECRET'] ?? 'local_dev_hmac_secret_for_blind_index';
  return createHmac('sha256', secret).update(value.trim().toLowerCase()).digest('hex');
}

export async function executeBulkImport(
  prisma: PrismaClient,
  options: {
    entity: ImportEntityType;
    csvContent: string;
    actorEmail: string;
    actorPassword: string;
    actorTotp: string;
    dryRun: boolean;
    batchId?: string;
    errorReportPath?: string;
    rollbackManifestPath?: string;
  },
): Promise<BulkImportResult> {
  const batchId = options.batchId ?? `import-${randomUUID().slice(0, 8)}`;
  const sourceCsvSha256 = createHash('sha256').update(options.csvContent, 'utf8').digest('hex');
  const rawRows = parseCsvRecords(options.csvContent);
  const errors: ImportRowError[] = [];

  const actor = await authenticateBulkOperator(prisma, {
    actorEmail: options.actorEmail,
    actorPassword: options.actorPassword,
    actorTotp: options.actorTotp,
  });
  const { actorRoles, actorRoleCodesCsv } = actor;

  const manifest: RollbackManifest = {
    version: 'sms-bulk-import-v1',
    batchId,
    entity: options.entity,
    actorUserId: actor.id,
    actorEmail: actor.email,
    actorRoles,
    sourceCsvSha256,
    executedAt: new Date().toISOString(),
    createdIds: {
      consentIds: [],
      enrollmentIds: [],
      studentGuardianIds: [],
      studentIds: [],
      guardianIds: [],
      teacherDirectoryIds: [],
      staffProfileIds: [],
      userRoleIds: [],
      userIds: [],
    },
  };

  let validCount = 0;

  if (options.entity === 'students') {
    const validatedRows: { rowNumber: number; data: z.infer<typeof studentCsvRowSchema> }[] = [];
    const seenAdmissionNumbers = new Set<string>();

    rawRows.forEach((raw, idx) => {
      const rowNumber = idx + 2;
      const parsed = studentCsvRowSchema.safeParse(raw);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          errors.push({
            rowNumber,
            identifier: raw['admissionNumber'] || `row-${rowNumber}`,
            field: issue.path.join('.') || 'row',
            code: 'VALIDATION_ERROR',
            message: issue.message,
          });
        }
        return;
      }

      try {
        sanitizeFormulaText(parsed.data.firstName);
        sanitizeFormulaText(parsed.data.lastName);
        sanitizeFormulaText(parsed.data.guardianFirstName);
        sanitizeFormulaText(parsed.data.guardianLastName);
      } catch (err) {
        errors.push({
          rowNumber,
          identifier: parsed.data.admissionNumber,
          field: 'name',
          code: 'FORMULA_PREFIX_REJECTED',
          message: err instanceof Error ? err.message : 'Disallowed formula prefix',
        });
        return;
      }

      if (seenAdmissionNumbers.has(parsed.data.admissionNumber)) {
        errors.push({
          rowNumber,
          identifier: parsed.data.admissionNumber,
          field: 'admissionNumber',
          code: 'DUPLICATE_IN_CSV',
          message: `Duplicate admissionNumber "${parsed.data.admissionNumber}" within CSV`,
        });
        return;
      }
      seenAdmissionNumbers.add(parsed.data.admissionNumber);
      validatedRows.push({ rowNumber, data: parsed.data });
    });

    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.user_id', ${actor.id}, true)`;
        await tx.$executeRaw`SELECT set_config('app.role_codes', ${actorRoleCodesCsv}, true)`;

        for (const { rowNumber, data } of validatedRows) {
          const existing = await tx.student.findUnique({
            where: { admissionNumber: data.admissionNumber },
            select: { id: true },
          });
          if (existing) {
            errors.push({
              rowNumber,
              identifier: data.admissionNumber,
              field: 'admissionNumber',
              code: 'ALREADY_EXISTS',
              message: `Student admissionNumber "${data.admissionNumber}" already exists`,
            });
            continue;
          }

          const year = await tx.academicYear.findUnique({
            where: { name: data.academicYearName },
            select: { id: true },
          });
          if (!year) {
            errors.push({
              rowNumber,
              identifier: data.admissionNumber,
              field: 'academicYearName',
              code: 'UNKNOWN_REFERENCE',
              message: `Unknown academicYearName "${data.academicYearName}"`,
            });
            continue;
          }

          const grade = await tx.gradeLevel.findUnique({
            where: { code: data.gradeCode },
            select: { id: true },
          });
          if (!grade) {
            errors.push({
              rowNumber,
              identifier: data.admissionNumber,
              field: 'gradeCode',
              code: 'UNKNOWN_REFERENCE',
              message: `Unknown gradeCode "${data.gradeCode}"`,
            });
            continue;
          }

          const section = await tx.classSection.findUnique({
            where: {
              academicYearId_gradeLevelId_name: {
                academicYearId: year.id,
                gradeLevelId: grade.id,
                name: data.sectionName,
              },
            },
            select: { id: true },
          });
          if (!section) {
            errors.push({
              rowNumber,
              identifier: data.admissionNumber,
              field: 'sectionName',
              code: 'UNKNOWN_REFERENCE',
              message: `Unknown section "${data.gradeCode}-${data.sectionName}" for ${data.academicYearName}`,
            });
            continue;
          }

          validCount += 1;

          if (!options.dryRun && errors.length === 0) {
            const student = await tx.student.create({
              data: {
                admissionNumber: data.admissionNumber,
                firstName: data.firstName,
                lastName: data.lastName,
                dob: new Date(`${data.dob}T00:00:00.000Z`),
                gender: data.gender as Gender,
                bloodGroup: data.bloodGroup || null,
                healthAlert: data.healthAlert || null,
                govIdEncrypted: data.govId ? encryptFieldFromEnv(data.govId) : null,
                govIdHmac: data.govId ? hmacFromEnv(data.govId) : null,
              },
            });
            manifest.createdIds.studentIds.push(student.id);

            const guardian = await tx.guardian.create({
              data: {
                firstName: data.guardianFirstName,
                lastName: data.guardianLastName,
                phone: data.guardianPhone,
                email: data.guardianEmail || null,
              },
            });
            manifest.createdIds.guardianIds.push(guardian.id);

            const sg = await tx.studentGuardian.create({
              data: {
                studentId: student.id,
                guardianId: guardian.id,
                relationship: data.relationship as RelationshipType,
                isPrimary: true,
              },
            });
            manifest.createdIds.studentGuardianIds.push(sg.id);

            const enr = await tx.studentEnrollment.create({
              data: {
                studentId: student.id,
                academicYearId: year.id,
                classSectionId: section.id,
              },
            });
            manifest.createdIds.enrollmentIds.push(enr.id);

            const consent = await tx.parentalConsent.create({
              data: {
                studentId: student.id,
                guardianId: guardian.id,
                purpose: 'CORE_EDUCATION',
                consentVersion: data.consentVersion,
                verifiedMethod: 'SIGNED_FORM',
              },
            });
            manifest.createdIds.consentIds.push(consent.id);
          }
        }

        if (!options.dryRun && errors.length > 0) {
          throw new Error('BULK_IMPORT_ABORTED_VALIDATION');
        }
      },
      { maxWait: 10_000, timeout: 30_000 },
    ).catch((err: unknown) => {
      if (err instanceof Error && err.message === 'BULK_IMPORT_ABORTED_VALIDATION') {
        manifest.createdIds = {
          consentIds: [],
          enrollmentIds: [],
          studentGuardianIds: [],
          studentIds: [],
          guardianIds: [],
          teacherDirectoryIds: [],
          staffProfileIds: [],
          userRoleIds: [],
          userIds: [],
        };
        return;
      }
      throw err;
    });
  } else {
    const validatedRows: { rowNumber: number; data: z.infer<typeof staffCsvRowSchema> }[] = [];
    const seenCodes = new Set<string>();
    const seenEmails = new Set<string>();

    rawRows.forEach((raw, idx) => {
      const rowNumber = idx + 2;
      const parsed = staffCsvRowSchema.safeParse(raw);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          errors.push({
            rowNumber,
            identifier: raw['employeeCode'] || `row-${rowNumber}`,
            field: issue.path.join('.') || 'row',
            code: 'VALIDATION_ERROR',
            message: issue.message,
          });
        }
        return;
      }
      if (seenCodes.has(parsed.data.employeeCode) || seenEmails.has(parsed.data.email)) {
        errors.push({
          rowNumber,
          identifier: parsed.data.employeeCode,
          field: 'employeeCode/email',
          code: 'DUPLICATE_IN_CSV',
          message: 'Duplicate employeeCode or email within CSV',
        });
        return;
      }
      seenCodes.add(parsed.data.employeeCode);
      seenEmails.add(parsed.data.email);
      validatedRows.push({ rowNumber, data: parsed.data });
    });

    const placeholderHash = await argon2.hash(randomBytes(24).toString('base64url'), {
      type: argon2.argon2id,
    });

    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.user_id', ${actor.id}, true)`;
        await tx.$executeRaw`SELECT set_config('app.role_codes', ${actorRoleCodesCsv}, true)`;

        for (const { rowNumber, data } of validatedRows) {
          const dupUser = await tx.user.findUnique({ where: { email: data.email }, select: { id: true } });
          const dupEmp = await tx.staffProfile.findUnique({
            where: { employeeCode: data.employeeCode },
            select: { id: true },
          });
          if (dupUser || dupEmp) {
            errors.push({
              rowNumber,
              identifier: data.employeeCode,
              field: dupUser ? 'email' : 'employeeCode',
              code: 'ALREADY_EXISTS',
              message: `Existing ${dupUser ? 'email' : 'employeeCode'} collision`,
            });
            continue;
          }

          const role = await tx.role.findUnique({ where: { code: data.roleCode }, select: { id: true } });
          if (!role) {
            errors.push({
              rowNumber,
              identifier: data.employeeCode,
              field: 'roleCode',
              code: 'UNKNOWN_REFERENCE',
              message: `Unknown role "${data.roleCode}"`,
            });
            continue;
          }

          validCount += 1;

          if (!options.dryRun && errors.length === 0) {
            const user = await tx.user.create({
              data: {
                email: data.email,
                firstName: data.firstName,
                lastName: data.lastName,
                passwordHash: placeholderHash,
                status: 'ACTIVE',
              },
            });
            manifest.createdIds.userIds.push(user.id);

            const ur = await tx.userRole.create({
              data: { userId: user.id, roleId: role.id, assignedById: actor.id },
            });
            manifest.createdIds.userRoleIds.push(ur.id);

            const sp = await tx.staffProfile.create({
              data: {
                employeeCode: data.employeeCode,
                userId: user.id,
                designation: data.designation,
                department: data.department || null,
                joiningDate: new Date(`${data.joiningDate}T00:00:00.000Z`),
                govIdEncrypted: data.govId ? encryptFieldFromEnv(data.govId) : null,
              },
            });
            manifest.createdIds.staffProfileIds.push(sp.id);

            const td = await tx.teacherDirectory.create({
              data: { id: sp.id, displayName: `${data.firstName} ${data.lastName}` },
            });
            manifest.createdIds.teacherDirectoryIds.push(td.id);
          }
        }

        if (!options.dryRun && errors.length > 0) {
          throw new Error('BULK_IMPORT_ABORTED_VALIDATION');
        }
      },
      { maxWait: 10_000, timeout: 30_000 },
    ).catch((err: unknown) => {
      if (err instanceof Error && err.message === 'BULK_IMPORT_ABORTED_VALIDATION') {
        manifest.createdIds = {
          consentIds: [],
          enrollmentIds: [],
          studentGuardianIds: [],
          studentIds: [],
          guardianIds: [],
          teacherDirectoryIds: [],
          staffProfileIds: [],
          userRoleIds: [],
          userIds: [],
        };
        return;
      }
      throw err;
    });
  }

  const importedRows = !options.dryRun && errors.length === 0 ? validCount : 0;

  // Persist structured error report if requested (0o600, no PII values in report)
  if (options.errorReportPath) {
    mkdirSync(dirname(options.errorReportPath), { recursive: true });
    writeFileSync(
      options.errorReportPath,
      JSON.stringify(
        {
          batchId,
          dryRun: options.dryRun,
          sourceCsvSha256,
          actorEmail: actor.email,
          errors,
        },
        null,
        2,
      ),
      { encoding: 'utf8', mode: 0o600 },
    );
  }

  // Persist rollback manifest on committed runs (0o600)
  if (options.rollbackManifestPath && importedRows > 0) {
    mkdirSync(dirname(options.rollbackManifestPath), { recursive: true });
    writeFileSync(options.rollbackManifestPath, JSON.stringify(manifest, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  // Record audit entry under blind INSERT-only SYSTEM_AUDIT context
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${actor.id}, true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', 'SYSTEM_AUDIT', true)`;
    const action = options.dryRun
      ? 'PILOT_BULK_IMPORT_DRY_RUN'
      : importedRows > 0
        ? 'PILOT_BULK_IMPORT_EXECUTED'
        : 'PILOT_BULK_IMPORT_FAILED';
    const status = errors.length === 0 ? 'SUCCESS' : 'ERROR';
    const meta = JSON.stringify({
      batchId,
      entity: options.entity,
      actorEmail: actor.email,
      actorRoles,
      sourceCsvSha256,
      totalRows: rawRows.length,
      validRows: validCount,
      importedRows,
      errorCount: errors.length,
    });
    await tx.$executeRaw`
      INSERT INTO "audit_logs" (
        "id", "actorUserId", "actorEmail", "actorRole",
        "action", "resource", "resourceId", "status", "metadata", "createdAt"
      ) VALUES (
        gen_random_uuid()::text,
        ${actor.id},
        ${actor.email},
        ${actorRoleCodesCsv},
        ${action},
        ${options.entity},
        ${batchId},
        ${status}::"AuditStatus",
        ${meta}::jsonb,
        NOW()
      )
    `;
  });

  return {
    batchId,
    entity: options.entity,
    dryRun: options.dryRun,
    sourceCsvSha256,
    actorEmail: actor.email,
    totalRows: rawRows.length,
    validRows: validCount,
    importedRows,
    errorCount: errors.length,
    errors,
    ...(options.rollbackManifestPath && importedRows > 0
      ? { rollbackManifestPath: options.rollbackManifestPath }
      : {}),
    ...(options.errorReportPath ? { errorReportPath: options.errorReportPath } : {}),
  };
}

export async function rollbackBulkImport(
  prisma: PrismaClient,
  manifest: RollbackManifest,
  auth: OperatorAuthCredentials,
): Promise<{ batchId: string; removedStudents: number; removedStaff: number }> {
  if (!manifest.actorUserId || manifest.actorUserId === '00000000-0000-0000-0000-000000000000') {
    throw new Error('Rollback manifest requires a valid non-system operator actorUserId');
  }

  const verifiedActor = await authenticateBulkOperator(prisma, auth);
  const { actorRoles, actorRoleCodesCsv } = verifiedActor;

  let removedStudents = 0;
  let removedStaff = 0;

  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${verifiedActor.id}, true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', ${actorRoleCodesCsv}, true)`;

      if (manifest.createdIds.studentIds.length > 0) {
        const invCount = await tx.invoice.count({
          where: { studentId: { in: manifest.createdIds.studentIds } },
        });
        const attCount = await tx.attendanceRecord.count({
          where: { studentId: { in: manifest.createdIds.studentIds } },
        });
        if (invCount > 0 || attCount > 0) {
          throw new Error(
            `Cannot roll back batch ${manifest.batchId}: dependent invoices (${invCount}) or attendance (${attCount}) exist`,
          );
        }

        if (manifest.createdIds.consentIds.length > 0) {
          await tx.parentalConsent.deleteMany({ where: { id: { in: manifest.createdIds.consentIds } } });
        }
        if (manifest.createdIds.enrollmentIds.length > 0) {
          await tx.studentEnrollment.deleteMany({ where: { id: { in: manifest.createdIds.enrollmentIds } } });
        }
        if (manifest.createdIds.studentGuardianIds.length > 0) {
          await tx.studentGuardian.deleteMany({ where: { id: { in: manifest.createdIds.studentGuardianIds } } });
        }
        const delStu = await tx.student.deleteMany({ where: { id: { in: manifest.createdIds.studentIds } } });
        removedStudents = delStu.count;
        if (manifest.createdIds.guardianIds.length > 0) {
          await tx.guardian.deleteMany({ where: { id: { in: manifest.createdIds.guardianIds } } });
        }
      }

      if (manifest.createdIds.userIds.length > 0) {
        if (manifest.createdIds.teacherDirectoryIds.length > 0) {
          await tx.teacherDirectory.deleteMany({
            where: { id: { in: manifest.createdIds.teacherDirectoryIds } },
          });
        }
        if (manifest.createdIds.staffProfileIds.length > 0) {
          await tx.staffProfile.deleteMany({
            where: { id: { in: manifest.createdIds.staffProfileIds } },
          });
        }
        if (manifest.createdIds.userRoleIds.length > 0) {
          await tx.userRole.deleteMany({ where: { id: { in: manifest.createdIds.userRoleIds } } });
        }
        const delUsers = await tx.user.deleteMany({ where: { id: { in: manifest.createdIds.userIds } } });
        removedStaff = delUsers.count;
      }
    },
    { maxWait: 10_000, timeout: 30_000 },
  );

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${verifiedActor.id}, true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', 'SYSTEM_AUDIT', true)`;
    const meta = JSON.stringify({
      batchId: manifest.batchId,
      actorEmail: verifiedActor.email,
      actorRoles,
      sourceCsvSha256: manifest.sourceCsvSha256,
      removedStudents,
      removedStaff,
    });
    await tx.$executeRaw`
      INSERT INTO "audit_logs" (
        "id", "actorUserId", "actorEmail", "actorRole",
        "action", "resource", "resourceId", "status", "metadata", "createdAt"
      ) VALUES (
        gen_random_uuid()::text,
        ${verifiedActor.id},
        ${verifiedActor.email},
        ${actorRoleCodesCsv},
        'PILOT_BULK_IMPORT_ROLLED_BACK',
        ${manifest.entity},
        ${manifest.batchId},
        'SUCCESS'::"AuditStatus",
        ${meta}::jsonb,
        NOW()
      )
    `;
  });

  return { batchId: manifest.batchId, removedStudents, removedStaff };
}

export interface ParsedBulkImportCliArgs {
  entity: ImportEntityType;
  csvPath?: string;
  actorEmail?: string;
  dryRun: boolean;
  errorReportPath?: string;
  rollbackManifestPath?: string;
  rollbackFile?: string;
}

export function parseBulkImportCliArgs(
  args: readonly string[],
  env: Record<string, string | undefined> = process.env,
): ParsedBulkImportCliArgs {
  if (
    env['BULK_IMPORT_ACTOR_PASSWORD'] !== undefined ||
    env['BULK_IMPORT_ACTOR_TOTP'] !== undefined
  ) {
    throw new Error(
      'Refusing BULK_IMPORT_ACTOR_PASSWORD / BULK_IMPORT_ACTOR_TOTP environment variables: enter credentials interactively via non-echoing prompt only',
    );
  }

  let entity: ImportEntityType = 'students';
  let csvPath: string | undefined;
  let actorEmail: string | undefined;
  let dryRun = false;
  let errorReportPath: string | undefined;
  let rollbackManifestPath: string | undefined;
  let rollbackFile: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--actor-password' || a?.startsWith('--actor-password=') || a === '--actor-totp' || a?.startsWith('--actor-totp=')) {
      throw new Error(
        `Refusing CLI flag ${a.split('=')[0]}: operator password and TOTP must be entered via non-echoing prompt only`,
      );
    }
    if (a === '--entity') {
      entity = (args[++i] ?? 'students') as ImportEntityType;
    } else if (a === '--csv') {
      csvPath = args[++i];
    } else if (a === '--actor-email') {
      actorEmail = args[++i];
    } else if (a === '--dry-run') {
      dryRun = true;
    } else if (a === '--error-report') {
      errorReportPath = args[++i];
    } else if (a === '--rollback-manifest') {
      rollbackManifestPath = args[++i];
    } else if (a === '--rollback') {
      rollbackFile = args[++i];
    }
  }

  return {
    entity,
    csvPath,
    actorEmail,
    dryRun,
    errorReportPath,
    rollbackManifestPath,
    rollbackFile,
  };
}

export async function promptHiddenCredential(
  promptText: string,
  streams?: {
    input?: NodeJS.ReadableStream & { isTTY?: boolean; isRaw?: boolean; setRawMode?: (mode: boolean) => void };
    output?: NodeJS.WritableStream;
    requireTty?: boolean;
  },
): Promise<string> {
  const input =
    streams?.input ??
    (process.stdin as NodeJS.ReadableStream & {
      isTTY?: boolean;
      isRaw?: boolean;
      setRawMode?: (mode: boolean) => void;
    });
  const output = streams?.output ?? process.stderr;
  const requireTty = streams?.requireTty ?? input === process.stdin;

  if (requireTty && !input.isTTY) {
    throw new Error(
      `Interactive TTY required for non-echoing credential prompt (${promptText.trim()}).`,
    );
  }

  const wasRaw = Boolean(input.isRaw);
  if (typeof input.setRawMode === 'function') {
    input.setRawMode(true);
  }
  output.write(promptText);

  return new Promise((resolve, reject) => {
    let buffer = '';
    const cleanup = () => {
      input.off('data', onData);
      input.off('error', onError);
      if (typeof input.setRawMode === 'function') {
        input.setRawMode(wasRaw);
      }
      if (typeof (input as { pause?: () => void }).pause === 'function') {
        (input as { pause: () => void }).pause();
      }
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onData = (chunk: Buffer | string) => {
      const str = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (const ch of str) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          cleanup();
          output.write('\n');
          resolve(buffer.trim());
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          output.write('\n');
          reject(new Error('Credential prompt aborted by operator'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1);
          }
          continue;
        }
        buffer += ch;
      }
    };
    if (typeof (input as { resume?: () => void }).resume === 'function') {
      (input as { resume: () => void }).resume();
    }
    input.on('data', onData);
    input.on('error', onError);
  });
}

async function promptVisibleLine(promptText: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error(`Interactive TTY required to read ${promptText.trim()} when omitted from CLI.`);
  }
  process.stderr.write(promptText);
  return new Promise((resolve, reject) => {
    let line = '';
    const cleanup = () => {
      process.stdin.off('data', onData);
      process.stdin.off('error', onError);
      process.stdin.pause();
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onData = (chunk: Buffer | string) => {
      const s = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const idx = s.search(/[\r\n]/);
      if (idx !== -1) {
        line += s.slice(0, idx);
        cleanup();
        resolve(line.trim());
        return;
      }
      line += s;
    };
    process.stdin.resume();
    process.stdin.on('data', onData);
    process.stdin.on('error', onError);
  });
}

async function main(): Promise<void> {
  const parsed = parseBulkImportCliArgs(process.argv.slice(2), process.env);
  const actorEmail =
    parsed.actorEmail ?? (await promptVisibleLine('Operator email (PRINCIPAL/SUPER_ADMIN): '));
  const actorPassword = await promptHiddenCredential('Operator password (hidden): ');
  const actorTotp = await promptHiddenCredential('Operator 6-digit single-use TOTP code (hidden): ');

  const authCreds: OperatorAuthCredentials = {
    actorEmail,
    actorPassword,
    actorTotp,
  };

  const dbUrl = process.env['DATABASE_URL'] ?? process.env['DIRECT_MIGRATION_URL'];
  if (!dbUrl) throw new Error('DATABASE_URL or DIRECT_MIGRATION_URL is required');
  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });

  try {
    if (parsed.rollbackFile) {
      const manifest = JSON.parse(readFileSync(parsed.rollbackFile, 'utf8')) as RollbackManifest;
      const out = await rollbackBulkImport(prisma, manifest, authCreds);
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    if (!parsed.csvPath) {
      throw new Error(
        'Usage: bulk-import.ts --entity students|staff --csv <file> [--actor-email <email>] [--dry-run] [--error-report <path>] [--rollback-manifest <path>] | --rollback <manifest>',
      );
    }
    const result = await executeBulkImport(prisma, {
      entity: parsed.entity,
      csvContent: readFileSync(parsed.csvPath, 'utf8'),
      ...authCreds,
      dryRun: parsed.dryRun,
      errorReportPath: parsed.errorReportPath,
      rollbackManifestPath: parsed.rollbackManifestPath,
    });
    console.log(
      JSON.stringify(
        {
          ...result,
          sourceCsvDispositionGuidance:
            'Keep source CSVs inside an encrypted volume (FileVault/LUKS) or age/GPG-encrypted container and delete the ephemeral decryption key upon completion; do NOT rely on in-place file overwrite due to SSD wear-leveling and APFS copy-on-write snapshots.',
        },
        null,
        2,
      ),
    );
    if (result.errorCount > 0) {
      process.exitCode = 1;
    }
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
