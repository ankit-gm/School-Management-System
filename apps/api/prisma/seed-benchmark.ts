import { PrismaClient } from '@prisma/client';
import { DEFAULT_ROLE_DEFINITIONS, ROLE_CODES } from '@sms/shared';
import * as argon2 from 'argon2';
import { createCipheriv, createHmac, randomBytes, randomUUID } from 'crypto';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { dirname } from 'path';

if (typeof process.loadEnvFile === 'function' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

const dbUrl = process.env['DIRECT_MIGRATION_URL'] ?? process.env['DATABASE_URL'] ?? '';
if (process.env['NODE_ENV'] === 'production') {
  throw new Error('Refusing to run benchmark seed script when NODE_ENV=production');
}
if (!dbUrl.includes('sms_bench') && process.env['ALLOW_NON_BENCH_SEED'] !== '1') {
  throw new Error('Refusing to run benchmark seed outside sms_bench DB (set DIRECT_MIGRATION_URL or ALLOW_NON_BENCH_SEED=1)');
}

const prisma = new PrismaClient({
  datasources: { db: { url: dbUrl } },
});

const STUDENT_COUNT = 2000;
const TEACHER_COUNT = 100;
const DAYS_PER_YEAR = 180;
const SECTIONS_PER_YEAR = 50; // 10 grades x 5 sections -> 40 students/section = 2000 students

function encryptField(plaintext: string): string {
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

function hmacValue(value: string): string {
  const secret = process.env['BLIND_INDEX_HMAC_SECRET'] ?? 'dev-hmac-secret-change-me';
  return createHmac('sha256', secret).update(value.trim().toLowerCase()).digest('hex');
}

async function seedRoles(): Promise<Map<string, string>> {
  const roleMap = new Map<string, string>();
  for (const def of DEFAULT_ROLE_DEFINITIONS) {
    const role = await prisma.role.upsert({
      where: { code: def.code },
      update: {
        name: def.name,
        description: def.description,
        isSystem: def.isSystem,
        mfaRequired: def.mfaRequired,
      },
      create: {
        code: def.code,
        name: def.name,
        description: def.description,
        isSystem: def.isSystem,
        mfaRequired: def.mfaRequired,
      },
    });
    roleMap.set(def.code, role.id);

    await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
    for (const grant of def.grants) {
      const perm = await prisma.permission.upsert({
        where: {
          resource_action_scope: {
            resource: grant.resource,
            action: grant.action,
            scope: grant.scope,
          },
        },
        update: {},
        create: {
          resource: grant.resource,
          action: grant.action,
          scope: grant.scope,
        },
      });
      await prisma.rolePermission.create({
        data: { roleId: role.id, permissionId: perm.id },
      });
    }
  }
  return roleMap;
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  const manifestOnly = process.argv.includes('--manifest-only');
  const benchPass = process.env['BENCH_SYNTH_PASS'] ?? 'BenchSynth!2026';

  if (!manifestOnly) {
    console.log('[bench-seed] Resetting synthetic benchmark dataset...');

  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      receipts, credit_notes, reconciliation_exceptions, fee_adjustment_requests,
      payment_webhook_events, payments, invoice_line_items, invoices, fee_items, fee_structures,
      report_cards, exam_results, exam_subjects, exams,
      attendance_records, attendance_sessions,
      student_enrollments, student_guardians, parental_consents, students, guardians,
      class_subject_teachers, timetable_substitutions, timetable_slots, class_sections,
      teacher_directory, staff_profiles, subjects, grade_levels, terms, academic_years,
      user_sessions, user_roles, users
    CASCADE;
  `);

  const roleMap = await seedRoles();
  const passwordHash = await argon2.hash(benchPass, { type: argon2.argon2id });
  const totpSecret = encryptField(
    process.env['BENCH_TOTP_SECRET'] ?? 'BENCH_SYNTHETIC_TOTP_SEED_ONLY',
  );

  // 1. Academic Years (5 years: 2022-23 through 2026-27 current)
  const yearConfigs = [
    { name: '2022-23', start: '2022-04-01', end: '2023-03-31', isCurrent: false, isClosed: true },
    { name: '2023-24', start: '2023-04-01', end: '2024-03-31', isCurrent: false, isClosed: true },
    { name: '2024-25', start: '2024-04-01', end: '2025-03-31', isCurrent: false, isClosed: true },
    { name: '2025-26', start: '2025-04-01', end: '2026-03-31', isCurrent: false, isClosed: true },
    { name: '2026-27', start: '2026-04-01', end: '2027-03-31', isCurrent: true, isClosed: false },
  ];

  const academicYears: Array<{ id: string; name: string; startYear: number; termIds: [string, string] }> = [];
  for (const yc of yearConfigs) {
    const startYear = Number(yc.name.slice(0, 4));
    const ay = await prisma.academicYear.create({
      data: {
        name: yc.name,
        startDate: new Date(`${yc.start}T00:00:00.000Z`),
        endDate: new Date(`${yc.end}T00:00:00.000Z`),
        isCurrent: yc.isCurrent,
        isClosed: yc.isClosed,
      },
    });
    const t1 = await prisma.term.create({
      data: {
        academicYearId: ay.id,
        name: 'Term 1',
        startDate: new Date(`${startYear}-04-01T00:00:00.000Z`),
        endDate: new Date(`${startYear}-09-30T00:00:00.000Z`),
      },
    });
    const t2 = await prisma.term.create({
      data: {
        academicYearId: ay.id,
        name: 'Term 2',
        startDate: new Date(`${startYear}-10-01T00:00:00.000Z`),
        endDate: new Date(`${startYear + 1}-03-31T00:00:00.000Z`),
      },
    });
    academicYears.push({ id: ay.id, name: yc.name, startYear, termIds: [t1.id, t2.id] });
  }

  // 2. Grade Levels (10 grades) + Subjects (5 subjects)
  const gradeLevels: Array<{ id: string; code: string }> = [];
  for (let g = 1; g <= 10; g++) {
    const gl = await prisma.gradeLevel.create({
      data: { code: `G${g}`, name: `Grade ${g}`, sortOrder: g },
    });
    gradeLevels.push({ id: gl.id, code: gl.code });
  }

  const subjects = await Promise.all(
    [
      { code: 'MATH', name: 'Mathematics', department: 'STEM' },
      { code: 'SCI', name: 'Science', department: 'STEM' },
      { code: 'ENG', name: 'English', department: 'Humanities' },
      { code: 'HIST', name: 'Social Studies', department: 'Humanities' },
      { code: 'CS', name: 'Computer Science', department: 'STEM' },
    ].map((s) => prisma.subject.create({ data: s })),
  );

  // 3. Privileged Accounts (Principal, Accountant, SuperAdmin) + 100 Teachers
  const principalId = randomUUID();
  const accountantId = randomUUID();
  const superAdminId = randomUUID();

  const staffUsersRows = [
    {
      id: superAdminId,
      email: 'bench.superadmin@synthetic.invalid',
      passwordHash,
      firstName: 'Bench',
      lastName: 'SuperAdmin',
      mfaEnabled: true,
      totpSecretEncrypted: totpSecret,
    },
    {
      id: principalId,
      email: 'bench.principal@synthetic.invalid',
      passwordHash,
      firstName: 'Bench',
      lastName: 'Principal',
      mfaEnabled: false,
      totpSecretEncrypted: null,
    },
    {
      id: accountantId,
      email: 'bench.accountant@synthetic.invalid',
      passwordHash,
      firstName: 'Bench',
      lastName: 'Accountant',
      mfaEnabled: false,
      totpSecretEncrypted: null,
    },
  ];

  const teacherUsers: Array<{
    userId: string;
    staffProfileId: string;
    email: string;
  }> = [];
  for (let i = 1; i <= TEACHER_COUNT; i++) {
    const userId = randomUUID();
    const staffProfileId = randomUUID();
    const email = `bench.teacher${String(i).padStart(3, '0')}@synthetic.invalid`;
    staffUsersRows.push({
      id: userId,
      email,
      passwordHash,
      firstName: 'Teacher',
      lastName: `Bench${i}`,
      mfaEnabled: false,
      totpSecretEncrypted: null,
    });
    teacherUsers.push({ userId, staffProfileId, email });
  }

  await prisma.user.createMany({ data: staffUsersRows });

  const userRolesRows = [
    { userId: superAdminId, roleId: roleMap.get(ROLE_CODES.SUPER_ADMIN)!, assignedById: superAdminId },
    { userId: principalId, roleId: roleMap.get(ROLE_CODES.PRINCIPAL)!, assignedById: superAdminId },
    { userId: accountantId, roleId: roleMap.get(ROLE_CODES.ACCOUNTANT)!, assignedById: superAdminId },
    ...teacherUsers.map((t) => ({
      userId: t.userId,
      roleId: roleMap.get(ROLE_CODES.TEACHER)!,
      assignedById: principalId,
    })),
  ];
  await prisma.userRole.createMany({ data: userRolesRows });

  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${principalId}, true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN,PRINCIPAL,ACADEMIC_COORDINATOR,ADMISSIONS,ACCOUNTANT', true)`;

      await tx.staffProfile.createMany({
    data: teacherUsers.map((t, idx) => ({
      id: t.staffProfileId,
      employeeCode: `EMP-B-${String(idx + 1).padStart(4, '0')}`,
      userId: t.userId,
      department: idx % 2 === 0 ? 'STEM' : 'Humanities',
      designation: 'Teacher',
      joiningDate: new Date('2022-04-01T00:00:00.000Z'),
    })),
  });
      await tx.teacherDirectory.createMany({
    data: teacherUsers.map((t, idx) => ({
      id: t.staffProfileId,
      displayName: `Teacher Bench${idx + 1}`,
    })),
  });

  // 4. ClassSections (50 per year x 5 years = 250 sections) & ClassSubjectTeacher assignments
  const sectionNames = ['A', 'B', 'C', 'D', 'E'];
  const classSectionsByYear = new Map<string, Array<{ id: string; gradeLevelId: string; slotIndex: number; classTeacherId: string }>>();
  const sectionRows: Array<{
    id: string;
    academicYearId: string;
    gradeLevelId: string;
    name: string;
    capacity: number;
    classTeacherId: string;
    roomNumber: string;
  }> = [];
  const cstRows: Array<{
    id: string;
    classSectionId: string;
    subjectId: string;
    staffProfileId: string;
  }> = [];

  for (const ay of academicYears) {
    const arr: Array<{ id: string; gradeLevelId: string; slotIndex: number; classTeacherId: string }> = [];
    let slotIndex = 0;
    for (let gIdx = 0; gIdx < gradeLevels.length; gIdx++) {
      const grade = gradeLevels[gIdx]!;
      for (const secName of sectionNames) {
        const csId = randomUUID();
        const primaryTeacher = teacherUsers[slotIndex % TEACHER_COUNT]!;
        const secondaryTeacher = teacherUsers[(slotIndex + 50) % TEACHER_COUNT]!;
        sectionRows.push({
          id: csId,
          academicYearId: ay.id,
          gradeLevelId: grade.id,
          name: secName,
          capacity: 45,
          classTeacherId: primaryTeacher.staffProfileId,
          roomNumber: `R-${gIdx + 1}${secName}`,
        });
        // Assign all 5 subjects across our 100 teachers so every teacher has current classes
        subjects.forEach((subj, sIdx) => {
          cstRows.push({
            id: randomUUID(),
            classSectionId: csId,
            subjectId: subj.id,
            staffProfileId:
              sIdx % 2 === 0 ? primaryTeacher.staffProfileId : secondaryTeacher.staffProfileId,
          });
        });
        arr.push({ id: csId, gradeLevelId: grade.id, slotIndex, classTeacherId: primaryTeacher.staffProfileId });
        slotIndex++;
      }
    }
    classSectionsByYear.set(ay.id, arr);
  }
      await tx.classSection.createMany({ data: sectionRows });
      await tx.classSubjectTeacher.createMany({ data: cstRows });

  // 5. 2,000 Students + 2,000 Parent Users/Guardians + 10,000 Enrollments (5 yrs)
  console.log(`[bench-seed] Seeding ${STUDENT_COUNT} students, ${STUDENT_COUNT} guardians, 10,000 enrollments...`);
  const studentRoleId = roleMap.get(ROLE_CODES.STUDENT)!;
  const parentRoleId = roleMap.get(ROLE_CODES.PARENT)!;

  const bulkUsers: Array<{
    id: string;
    email: string;
    passwordHash: string;
    firstName: string;
    lastName: string;
  }> = [];
  const bulkUserRoles: Array<{ userId: string; roleId: string; assignedById: string }> = [];
  const bulkStudents: Array<{
    id: string;
    admissionNumber: string;
    userId: string;
    firstName: string;
    lastName: string;
    dob: Date;
    gender: 'MALE' | 'FEMALE';
    govIdHmac: string;
  }> = [];
  const bulkGuardians: Array<{
    id: string;
    userId: string;
    firstName: string;
    lastName: string;
    phone: string;
    email: string;
  }> = [];
  const bulkLinks: Array<{
    id: string;
    studentId: string;
    guardianId: string;
    relationship: 'MOTHER' | 'FATHER';
    isPrimary: boolean;
  }> = [];

  const sampleParents: Array<{ email: string; userId: string; guardianId: string; studentId: string }> = [];

  for (let i = 0; i < STUDENT_COUNT; i++) {
    const stuUserId = randomUUID();
    const stuId = randomUUID();
    const parUserId = randomUUID();
    const guardId = randomUUID();
    const idxPad = String(i + 1).padStart(4, '0');
    const stuEmail = `bench.student${idxPad}@synthetic.invalid`;
    const parEmail = `bench.parent${idxPad}@synthetic.invalid`;

    bulkUsers.push(
      {
        id: stuUserId,
        email: stuEmail,
        passwordHash,
        firstName: 'Student',
        lastName: `Bench${idxPad}`,
      },
      {
        id: parUserId,
        email: parEmail,
        passwordHash,
        firstName: 'Parent',
        lastName: `Bench${idxPad}`,
      },
    );
    bulkUserRoles.push(
      { userId: stuUserId, roleId: studentRoleId, assignedById: principalId },
      { userId: parUserId, roleId: parentRoleId, assignedById: principalId },
    );
    bulkStudents.push({
      id: stuId,
      admissionNumber: `ADM-B-${idxPad}`,
      userId: stuUserId,
      firstName: 'Student',
      lastName: `Bench${idxPad}`,
      dob: new Date('2014-05-15T00:00:00.000Z'),
      gender: i % 2 === 0 ? 'FEMALE' : 'MALE',
      govIdHmac: hmacValue(`SYNTH-GOV-${idxPad}`),
    });
    bulkGuardians.push({
      id: guardId,
      userId: parUserId,
      firstName: 'Parent',
      lastName: `Bench${idxPad}`,
      phone: `+91999900${idxPad}`,
      email: parEmail,
    });
    bulkLinks.push({
      id: randomUUID(),
      studentId: stuId,
      guardianId: guardId,
      relationship: i % 2 === 0 ? 'MOTHER' : 'FATHER',
      isPrimary: true,
    });

    if (i < 50) {
      sampleParents.push({ email: parEmail, userId: parUserId, guardianId: guardId, studentId: stuId });
    }
  }

      await tx.user.createMany({ data: bulkUsers });
      await tx.userRole.createMany({ data: bulkUserRoles });
      await tx.student.createMany({ data: bulkStudents });
      await tx.guardian.createMany({ data: bulkGuardians });
      await tx.studentGuardian.createMany({ data: bulkLinks });

  // Enroll each student in 1 section for every academic year (10,000 enrollments)
  const enrollmentRows: Array<{
    id: string;
    studentId: string;
    academicYearId: string;
    classSectionId: string;
    rollNumber: number;
    status: 'ACTIVE' | 'PROMOTED';
  }> = [];

  for (let yIdx = 0; yIdx < academicYears.length; yIdx++) {
    const ay = academicYears[yIdx]!;
    const sections = classSectionsByYear.get(ay.id)!;
    for (let sIdx = 0; sIdx < bulkStudents.length; sIdx++) {
      const sec = sections[Math.floor(sIdx / 40)]!;
      enrollmentRows.push({
        id: randomUUID(),
        studentId: bulkStudents[sIdx]!.id,
        academicYearId: ay.id,
        classSectionId: sec.id,
        rollNumber: (sIdx % 40) + 1,
        status: yIdx === academicYears.length - 1 ? 'ACTIVE' : 'PROMOTED',
      });
    }
  }
      await tx.studentEnrollment.createMany({ data: enrollmentRows });

      // 6. 5 Years of Attendance (~45,000 sessions -> ~1,800,000 AttendanceRecord rows via set-based SQL)
      console.log(`[bench-seed] Generating ${academicYears.length * SECTIONS_PER_YEAR * DAYS_PER_YEAR} attendance sessions & ~1.8M attendance records...`);
      await tx.$executeRawUnsafe(`
    INSERT INTO attendance_sessions ("id", "classSectionId", "date", "periodNumber", "takenById", "finalizedAt", "createdAt", "updatedAt")
    SELECT
      gen_random_uuid(),
      cs.id,
      (ay."startDate"::date + (d * INTERVAL '1 day'))::date,
      0,
      '${principalId}',
      NOW(),
      NOW(),
      NOW()
    FROM class_sections cs
    JOIN academic_years ay ON ay.id = cs."academicYearId"
    CROSS JOIN generate_series(0, ${DAYS_PER_YEAR - 1}) AS d;
  `);

      await tx.$executeRawUnsafe(`
    INSERT INTO attendance_records ("id", "sessionId", "studentId", "status", "createdAt", "updatedAt")
    SELECT
      gen_random_uuid(),
      ats.id,
      se."studentId",
      (CASE
        WHEN (abs(hashtext(se."studentId" || ats.date::text)) % 20) = 0 THEN 'ABSENT'
        WHEN (abs(hashtext(se."studentId" || ats.date::text)) % 35) = 0 THEN 'LATE'
        ELSE 'PRESENT'
      END)::"AttendanceStatus",
      ats."createdAt",
      ats."updatedAt"
    FROM attendance_sessions ats
    JOIN student_enrollments se ON se."classSectionId" = ats."classSectionId"
    WHERE se."deletedAt" IS NULL;
  `);

  // 7. 5 Years of Fees (50 FeeStructures, 10,000 Invoices, 10,000 LineItems, 8,000 Payments/Receipts + 2,000 Current Unpaid)
  console.log('[bench-seed] Generating 5 years of fee structures, 10,000 invoices, 8,000 payments/receipts...');
      const feeStructureIds: string[] = [];
      for (const ay of academicYears) {
        for (const gl of gradeLevels) {
          const fs = await tx.feeStructure.create({
        data: {
          academicYearId: ay.id,
          gradeLevelId: gl.id,
          name: `${ay.name} ${gl.code} Tuition`,
          frequency: 'ANNUAL',
          items: {
            create: [
              { name: 'Annual Tuition Fee', amount: 24000, isOptional: false },
              { name: 'Tech & Lab Fee', amount: 6000, isOptional: false },
            ],
          },
        },
      });
      feeStructureIds.push(fs.id);
    }
  }

      await tx.$executeRawUnsafe(`
    WITH base_invoices AS (
      SELECT
        gen_random_uuid() AS id,
        'INV-' || ay.name || '-' || lpad((row_number() OVER ())::text, 6, '0') AS invoice_number,
        se."studentId",
        ay.id AS academic_year_id,
        fs.id AS fee_structure_id,
        (ay."startDate"::date + INTERVAL '30 days')::date AS due_date,
        ay."isCurrent" AS is_current
      FROM student_enrollments se
      JOIN class_sections cs ON cs.id = se."classSectionId"
      JOIN academic_years ay ON ay.id = se."academicYearId"
      JOIN fee_structures fs ON fs."academicYearId" = ay.id AND fs."gradeLevelId" = cs."gradeLevelId"
    )
    INSERT INTO invoices (
      "id", "invoiceNumber", "studentId", "academicYearId", "feeStructureId", "dueDate",
      "subtotal", "discountAmount", "creditApplied", "excessCredit", "lateFeeAmount",
      "totalAmount", "paidAmount", "status", "createdAt", "updatedAt"
    )
    SELECT
      id, invoice_number, "studentId", academic_year_id, fee_structure_id, due_date,
      30000.00, 0.00, 0.00, 0.00, 0.00,
      30000.00,
      CASE WHEN is_current THEN 0.00 ELSE 30000.00 END,
      (CASE WHEN is_current THEN 'ISSUED' ELSE 'PAID' END)::"InvoiceStatus",
      due_date::timestamp,
      NOW()
    FROM base_invoices;
  `);

      await tx.$executeRawUnsafe(`
    INSERT INTO invoice_line_items ("id", "invoiceId", "description", "amount")
    SELECT gen_random_uuid(), inv.id, 'Annual Tuition & Tech Fee', 30000.00
    FROM invoices inv;
  `);

      await tx.$executeRawUnsafe(`
    WITH paid_inv AS (
      SELECT id, "createdAt", row_number() OVER () AS rn
      FROM invoices
      WHERE status = 'PAID'
    ),
    ins_pay AS (
      INSERT INTO payments (
        "id", "invoiceId", "amount", "currency", "method", "idempotencyKey",
        "transactionRef", "status", "paidAt", "recordedById", "createdAt", "updatedAt"
      )
      SELECT
        gen_random_uuid(),
        id,
        30000.00,
        'INR',
        'RAZORPAY'::"PaymentMethod",
        'bench-idem-' || id,
        'pay_bench_' || rn,
        'SUCCEEDED'::"PaymentStatus",
        "createdAt",
        '${accountantId}',
        "createdAt",
        NOW()
      FROM paid_inv
      RETURNING id, "createdAt", "transactionRef"
    )
    INSERT INTO receipts ("id", "receiptNumber", "paymentId", "issuedAt")
    SELECT
      gen_random_uuid(),
      'RCPT-BENCH-' || lpad((row_number() OVER ())::text, 6, '0'),
      id,
      "createdAt"
    FROM ins_pay;
  `);

  // 8. 5 Years of Exams, 2,500 ExamSubjects, 100,000 ExamResults, 20,000 ReportCards
  console.log('[bench-seed] Generating 10 exams, 2,500 subjects, 100,000 results & 20,000 report cards...');
  for (let yIdx = 0; yIdx < academicYears.length; yIdx++) {
    const ay = academicYears[yIdx]!;
    for (let tIdx = 0; tIdx < 2; tIdx++) {
      const termId = ay.termIds[tIdx]!;
      await tx.exam.create({
        data: {
          termId,
          name: `${ay.name} ${tIdx === 0 ? 'Mid-Term' : 'Final Exam'}`,
          type: tIdx === 0 ? 'MID_TERM' : 'FINAL',
          startDate: new Date(`${ay.startYear + tIdx}-09-10T00:00:00.000Z`),
          endDate: new Date(`${ay.startYear + tIdx}-09-25T00:00:00.000Z`),
          publishedAt: new Date(`${ay.startYear + tIdx}-10-05T00:00:00.000Z`),
        },
      });
    }
  }

      await tx.$executeRawUnsafe(`
    INSERT INTO exam_subjects ("id", "examId", "classSectionId", "subjectId", "maxMarks", "passingMarks", "examDate", "createdAt", "updatedAt")
    SELECT
      gen_random_uuid(),
      e.id,
      cs.id,
      s.id,
      100,
      35,
      e."startDate",
      NOW(),
      NOW()
    FROM exams e
    JOIN terms t ON t.id = e."termId"
    JOIN class_sections cs ON cs."academicYearId" = t."academicYearId"
    CROSS JOIN subjects s;
  `);

      await tx.$executeRawUnsafe(`
    INSERT INTO exam_results (
      "id", "examSubjectId", "studentId", "marksObtained", "status",
      "gradeLetter", "isAbsent", "enteredById", "createdAt", "updatedAt"
    )
    SELECT
      gen_random_uuid(),
      es.id,
      se."studentId",
      (50 + (abs(hashtext(es.id || se."studentId")) % 50))::numeric(6,2),
      'GRADED'::"ResultStatus",
      CASE
        WHEN (50 + (abs(hashtext(es.id || se."studentId")) % 50)) >= 90 THEN 'A+'
        WHEN (50 + (abs(hashtext(es.id || se."studentId")) % 50)) >= 80 THEN 'A'
        WHEN (50 + (abs(hashtext(es.id || se."studentId")) % 50)) >= 70 THEN 'B'
        ELSE 'C'
      END,
      false,
      '${principalId}',
      NOW(),
      NOW()
    FROM exam_subjects es
    JOIN student_enrollments se ON se."classSectionId" = es."classSectionId";
  `);

      await tx.$executeRawUnsafe(`
    INSERT INTO report_cards (
      "id", "examId", "studentId", "totalMarks", "maxTotalMarks",
      "percentage", "overallGrade", "rank", "publishedAt", "generatedAt", "createdAt", "updatedAt"
    )
    SELECT
      gen_random_uuid(),
      es."examId",
      er."studentId",
      SUM(er."marksObtained")::numeric(8,2),
      SUM(es."maxMarks")::numeric(8,2),
      ROUND((SUM(er."marksObtained") / NULLIF(SUM(es."maxMarks"), 0)) * 100, 2)::numeric(5,2),
      'A',
      row_number() OVER (PARTITION BY es."examId" ORDER BY SUM(er."marksObtained") DESC),
      e."publishedAt",
      NOW(),
      NOW(),
      NOW()
    FROM exam_results er
    JOIN exam_subjects es ON es.id = er."examSubjectId"
    JOIN exams e ON e.id = es."examId"
    GROUP BY es."examId", er."studentId", e."publishedAt";
  `);
    },
    { timeout: 120_000, maxWait: 20_000 },
  );

  console.log('[bench-seed] Running ANALYZE...');
  await prisma.$executeRawUnsafe('ANALYZE;');
  } // end if (!manifestOnly)

  const currentYearRow = await prisma.academicYear.findFirstOrThrow({
    where: { isCurrent: true, deletedAt: null },
  });
  const principalRow = await prisma.user.findUniqueOrThrow({
    where: { email: 'bench.principal@synthetic.invalid' },
  });

  const { teacherMappings, sampleInvoices, sampleParentsDb, publishedCurrentExamId, counts } =
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${principalRow.id}, true)`;
      await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN,PRINCIPAL,ACCOUNTANT', true)`;

      const teacherMappings = await tx.classSection.findMany({
        where: { academicYearId: currentYearRow.id },
        include: {
          enrollments: {
            where: { deletedAt: null },
            select: { studentId: true },
            take: 40,
          },
          classTeacher: {
            include: { user: { select: { email: true } } },
          },
          subjectTeachers: {
            take: 1,
            include: { staffProfile: { include: { user: { select: { email: true } } } } },
          },
        },
      });

      const publishedExam = await tx.exam.findFirstOrThrow({
        where: { term: { academicYearId: currentYearRow.id }, publishedAt: { not: null } },
        orderBy: { startDate: 'desc' },
        select: { id: true },
      });

      const sampleInvoices = await tx.invoice.findMany({
        where: { academicYearId: currentYearRow.id, status: 'ISSUED' },
        select: { id: true, studentId: true },
        take: 50,
      });

      const guardianRows = await tx.guardian.findMany({
        where: { deletedAt: null },
        take: 50,
        orderBy: { email: 'asc' },
        include: {
          students: { take: 1, select: { studentId: true } },
        },
      });
      const sampleParentsDb = guardianRows
        .filter((g) => g.email && g.userId && g.students[0])
        .map((g) => ({
          email: g.email!,
          userId: g.userId!,
          guardianId: g.id,
          studentId: g.students[0]!.studentId,
        }));

      const counts = await tx.$queryRawUnsafe<Array<{ table_name: string; rows: string }>>(`
        SELECT 'students' AS table_name, COUNT(*)::text AS rows FROM students
        UNION ALL SELECT 'guardians', COUNT(*)::text FROM guardians
        UNION ALL SELECT 'student_enrollments', COUNT(*)::text FROM student_enrollments
        UNION ALL SELECT 'attendance_sessions', COUNT(*)::text FROM attendance_sessions
        UNION ALL SELECT 'attendance_records', COUNT(*)::text FROM attendance_records
        UNION ALL SELECT 'invoices', COUNT(*)::text FROM invoices
        UNION ALL SELECT 'payments', COUNT(*)::text FROM payments
        UNION ALL SELECT 'exam_results', COUNT(*)::text FROM exam_results
        UNION ALL SELECT 'report_cards', COUNT(*)::text FROM report_cards;
      `);
      return {
        teacherMappings,
        sampleInvoices,
        sampleParentsDb,
        publishedCurrentExamId: publishedExam.id,
        counts,
      };
    });

  // Collect 100 teachers mapped to their assigned current sections (50 homeroom + 50 subject teachers)
  const teacherPayloads: Array<{
    email: string;
    classSectionId: string;
    studentIds: string[];
  }> = [];
  const usedEmails = new Set<string>();
  for (const cs of teacherMappings) {
    const sIds = cs.enrollments.map((e) => e.studentId);
    const homeroomEmail = cs.classTeacher?.user.email;
    if (homeroomEmail && !usedEmails.has(homeroomEmail)) {
      usedEmails.add(homeroomEmail);
      teacherPayloads.push({ email: homeroomEmail, classSectionId: cs.id, studentIds: sIds });
    }
    for (const st of cs.subjectTeachers) {
      const subEmail = st.staffProfile.user.email;
      if (subEmail && !usedEmails.has(subEmail)) {
        usedEmails.add(subEmail);
        teacherPayloads.push({ email: subEmail, classSectionId: cs.id, studentIds: sIds });
      }
    }
  }

  const manifestPath =
    process.env['BENCH_MANIFEST_PATH'] ??
    '/Users/ankityadav/.gemini/antigravity/brain/fa6787ef-9035-434c-883f-e14a68d568e4/scratch/bench-manifest.json';
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        benchPass,
        principalUserId: principalRow.id,
        currentAcademicYearId: currentYearRow.id,
        publishedCurrentExamId,
        sampleClassSectionId: teacherMappings[0]?.id ?? '',
        principalEmail: 'bench.principal@synthetic.invalid',
        accountantEmail: 'bench.accountant@synthetic.invalid',
        teacherPayloads,
        sampleParents: sampleParentsDb,
        sampleInvoices,
      },
      null,
      2,
    ),
  );

  console.log('[bench-seed] Completed in', ((Date.now() - startedAt) / 1000).toFixed(2), 's');
  console.table(counts);
}

main()
  .catch((err) => {
    console.error('[bench-seed] Failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
