import { PrismaClient } from '@prisma/client';
import { DEFAULT_ROLE_DEFINITIONS, ROLE_CODES } from '@sms/shared';
import * as argon2 from 'argon2';
import { createCipheriv, createHmac, randomBytes } from 'crypto';
import { existsSync } from 'fs';

if (typeof process.loadEnvFile === 'function' && existsSync('.env')) {
  process.loadEnvFile('.env');
}

const prisma = new PrismaClient({
  datasources: {
    db: {
      url: process.env['DIRECT_MIGRATION_URL'] ?? process.env['DATABASE_URL'],
    },
  },
});

function encryptSeedField(plaintext: string): string {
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

function hmacSeed(value: string): string {
  const secret = process.env['BLIND_INDEX_HMAC_SECRET'] ?? 'dev-hmac-secret-change-me';
  return createHmac('sha256', secret).update(value.trim().toLowerCase()).digest('hex');
}

export const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

async function main(): Promise<void> {
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('Refusing to run demo seed script when NODE_ENV=production');
  }
  console.log('Seeding roles and permissions...');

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

  const demoPasswordHash = await argon2.hash('DemoPass!2026', { type: argon2.argon2id });
  const encryptedTotp = encryptSeedField(DEMO_DEV_TOTP_SECRET);

  const demoUsers = [
    { email: 'superadmin@school.local', firstName: 'Aarav', lastName: 'Admin', role: ROLE_CODES.SUPER_ADMIN, mfa: true },
    { email: 'principal@school.local', firstName: 'Meera', lastName: 'Principal', role: ROLE_CODES.PRINCIPAL, mfa: true },
    { email: 'coordinator@school.local', firstName: 'Rohan', lastName: 'Coordinator', role: ROLE_CODES.ACADEMIC_COORDINATOR, mfa: false },
    { email: 'teacher@school.local', firstName: 'Priya', lastName: 'Sharma', role: ROLE_CODES.TEACHER, mfa: false },
    { email: 'teacher2@school.local', firstName: 'Vikram', lastName: 'Verma', role: ROLE_CODES.TEACHER, mfa: false },
    { email: 'accountant@school.local', firstName: 'Kiran', lastName: 'Patel', role: ROLE_CODES.ACCOUNTANT, mfa: true },
    { email: 'admissions@school.local', firstName: 'Neha', lastName: 'Kapoor', role: ROLE_CODES.ADMISSIONS, mfa: false },
    { email: 'librarian@school.local', firstName: 'Suresh', lastName: 'Iyer', role: ROLE_CODES.LIBRARIAN, mfa: false },
    { email: 'parent@school.local', firstName: 'Ananya', lastName: 'Rao', role: ROLE_CODES.PARENT, mfa: false },
    { email: 'student@school.local', firstName: 'Kabir', lastName: 'Rao', role: ROLE_CODES.STUDENT, mfa: false },
  ];

  const userMap = new Map<string, string>();
  for (const u of demoUsers) {
    const user = await prisma.user.upsert({
      where: { email: u.email },
      update: {},
      create: {
        email: u.email,
        firstName: u.firstName,
        lastName: u.lastName,
        passwordHash: demoPasswordHash,
        mfaEnabled: u.mfa,
        totpSecretEncrypted: u.mfa ? encryptedTotp : null,
      },
    });
    userMap.set(u.email, user.id);

    const roleId = roleMap.get(u.role)!;
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: user.id, roleId } },
      update: {},
      create: { userId: user.id, roleId },
    });
  }

  // Staff profiles for teachers & librarian (seeded under SUPER_ADMIN RLS context)
  const superAdminId = userMap.get('superadmin@school.local')!;
  const { teacher1, teacher2 } = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${superAdminId}, true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN', true)`;

    const t1 = await tx.staffProfile.upsert({
      where: { employeeCode: 'EMP-1001' },
      update: {
        govIdEncrypted: encryptSeedField('DEMO-PAN-T1001'),
        bankAccountEncrypted: encryptSeedField('DEMO-HDFC-0001001'),
        salaryEncrypted: encryptSeedField('62000'),
      },
      create: {
        employeeCode: 'EMP-1001',
        userId: userMap.get('teacher@school.local')!,
        department: 'Science',
        designation: 'Class Teacher',
        qualification: 'M.Sc., B.Ed.',
        joiningDate: new Date('2023-06-01'),
        govIdEncrypted: encryptSeedField('DEMO-PAN-T1001'),
        bankAccountEncrypted: encryptSeedField('DEMO-HDFC-0001001'),
        salaryEncrypted: encryptSeedField('62000'),
      },
    });

    const t2 = await tx.staffProfile.upsert({
      where: { employeeCode: 'EMP-1002' },
      update: {
        govIdEncrypted: encryptSeedField('DEMO-PAN-T1002'),
        bankAccountEncrypted: encryptSeedField('DEMO-ICIC-0001002'),
        salaryEncrypted: encryptSeedField('68000'),
      },
      create: {
        employeeCode: 'EMP-1002',
        userId: userMap.get('teacher2@school.local')!,
        department: 'Mathematics',
        designation: 'Senior Teacher',
        qualification: 'M.Sc. Mathematics, B.Ed.',
        joiningDate: new Date('2022-04-01'),
        govIdEncrypted: encryptSeedField('DEMO-PAN-T1002'),
        bankAccountEncrypted: encryptSeedField('DEMO-ICIC-0001002'),
        salaryEncrypted: encryptSeedField('68000'),
      },
    });

    const l1 = await tx.staffProfile.upsert({
      where: { employeeCode: 'EMP-1003' },
      update: {
        govIdEncrypted: encryptSeedField('DEMO-PAN-L1003'),
        bankAccountEncrypted: encryptSeedField('DEMO-SBI-0001003'),
        salaryEncrypted: encryptSeedField('45000'),
      },
      create: {
        employeeCode: 'EMP-1003',
        userId: userMap.get('librarian@school.local')!,
        department: 'Library',
        designation: 'School Librarian',
        qualification: 'M.Lib.Sc.',
        joiningDate: new Date('2024-01-15'),
        govIdEncrypted: encryptSeedField('DEMO-PAN-L1003'),
        bankAccountEncrypted: encryptSeedField('DEMO-SBI-0001003'),
        salaryEncrypted: encryptSeedField('45000'),
      },
    });

    for (const [profile, label] of [
      [t1, 'Priya Sharma'],
      [t2, 'Vikram Verma'],
      [l1, 'Suresh Iyer'],
    ] as const) {
      await tx.teacherDirectory.upsert({
        where: { id: profile.id },
        update: { displayName: label },
        create: { id: profile.id, displayName: label },
      });
    }

    return { teacher1: t1, teacher2: t2 };
  });

  // Academic Year, Grades, Sections
  const year = await prisma.academicYear.upsert({
    where: { name: '2026-2027' },
    update: { isCurrent: true },
    create: {
      name: '2026-2027',
      startDate: new Date('2026-04-01'),
      endDate: new Date('2027-03-31'),
      isCurrent: true,
    },
  });

  const grade5 = await prisma.gradeLevel.upsert({
    where: { code: 'GRADE_5' },
    update: {},
    create: { code: 'GRADE_5', name: 'Grade 5', sortOrder: 5 },
  });

  const grade6 = await prisma.gradeLevel.upsert({
    where: { code: 'GRADE_6' },
    update: {},
    create: { code: 'GRADE_6', name: 'Grade 6', sortOrder: 6 },
  });

  const section5A = await prisma.classSection.upsert({
    where: {
      academicYearId_gradeLevelId_name: {
        academicYearId: year.id,
        gradeLevelId: grade5.id,
        name: 'A',
      },
    },
    update: { classTeacherId: teacher1.id },
    create: {
      academicYearId: year.id,
      gradeLevelId: grade5.id,
      name: 'A',
      classTeacherId: teacher1.id,
      roomNumber: '201',
    },
  });

  const section6A = await prisma.classSection.upsert({
    where: {
      academicYearId_gradeLevelId_name: {
        academicYearId: year.id,
        gradeLevelId: grade6.id,
        name: 'A',
      },
    },
    update: { classTeacherId: teacher2.id },
    create: {
      academicYearId: year.id,
      gradeLevelId: grade6.id,
      name: 'A',
      classTeacherId: teacher2.id,
      roomNumber: '301',
    },
  });

  // Guardian & Students (seeded under PRINCIPAL RLS context)
  const principalId = userMap.get('principal@school.local')!;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${principalId}, true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', 'PRINCIPAL', true)`;

    const guardian = await tx.guardian.upsert({
      where: { userId: userMap.get('parent@school.local')! },
      update: {},
      create: {
        userId: userMap.get('parent@school.local')!,
        firstName: 'Ananya',
        lastName: 'Rao',
        phone: '+91-9876543210',
        email: 'parent@school.local',
        occupation: 'Architect',
      },
    });

    const student1 = await tx.student.upsert({
      where: { admissionNumber: 'ADM-2026-001' },
      update: {},
      create: {
        admissionNumber: 'ADM-2026-001',
        userId: userMap.get('student@school.local')!,
        firstName: 'Kabir',
        lastName: 'Rao',
        dob: new Date('2015-08-14'),
        gender: 'MALE',
        bloodGroup: 'O+',
        healthAlert: 'Severe peanut allergy — EpiPen stored in nurse office',
        govIdEncrypted: encryptSeedField('XXXX-XXXX-1234'),
        govIdHmac: hmacSeed('XXXX-XXXX-1234'),
        medicalNotesEncrypted: encryptSeedField('Carry EpiPen; avoid nut-based snacks in cafeteria.'),
        address: '42 MG Road, Bengaluru',
      },
    });

    const student2 = await tx.student.upsert({
      where: { admissionNumber: 'ADM-2026-002' },
      update: {},
      create: {
        admissionNumber: 'ADM-2026-002',
        firstName: 'Diya',
        lastName: 'Menon',
        dob: new Date('2014-03-22'),
        gender: 'FEMALE',
        bloodGroup: 'A+',
        healthAlert: 'Mild exercise-induced asthma — inhaler in backpack',
        govIdEncrypted: encryptSeedField('XXXX-XXXX-5678'),
        govIdHmac: hmacSeed('XXXX-XXXX-5678'),
        medicalNotesEncrypted: encryptSeedField('Asthma action plan filed with school nurse.'),
        address: '19 Indiranagar, Bengaluru',
      },
    });

    await tx.studentGuardian.upsert({
      where: { studentId_guardianId: { studentId: student1.id, guardianId: guardian.id } },
      update: {},
      create: {
        studentId: student1.id,
        guardianId: guardian.id,
        relationship: 'MOTHER',
        isPrimary: true,
      },
    });

    const existingConsent = await tx.parentalConsent.findFirst({
      where: { studentId: student1.id, guardianId: guardian.id, purpose: 'CORE_EDUCATION' },
    });
    if (!existingConsent) {
      await tx.parentalConsent.create({
        data: {
          studentId: student1.id,
          guardianId: guardian.id,
          purpose: 'CORE_EDUCATION',
          consentVersion: '2026.1',
          verifiedMethod: 'OTP_VERIFIED',
        },
      });
    }

    await tx.studentEnrollment.upsert({
      where: { studentId_academicYearId: { studentId: student1.id, academicYearId: year.id } },
      update: { classSectionId: section5A.id },
      create: {
        studentId: student1.id,
        academicYearId: year.id,
        classSectionId: section5A.id,
        rollNumber: 1,
      },
    });

    await tx.studentEnrollment.upsert({
      where: { studentId_academicYearId: { studentId: student2.id, academicYearId: year.id } },
      update: { classSectionId: section6A.id },
      create: {
        studentId: student2.id,
        academicYearId: year.id,
        classSectionId: section6A.id,
        rollNumber: 1,
      },
    });

    // Terms, Subjects, and Exams (1 Published + 1 Draft for publication gating)
    let term1 = await tx.term.findFirst({ where: { academicYearId: year.id, name: 'Term 1' } });
    if (!term1) {
      term1 = await tx.term.create({
        data: {
          academicYearId: year.id,
          name: 'Term 1',
          startDate: new Date('2026-04-01'),
          endDate: new Date('2026-09-30'),
        },
      });
    }

    const subjSci = await tx.subject.upsert({
      where: { code: 'SCI' },
      update: {},
      create: { code: 'SCI', name: 'Science', department: 'Science' },
    });
    const subjMath = await tx.subject.upsert({
      where: { code: 'MATH' },
      update: {},
      create: { code: 'MATH', name: 'Mathematics', department: 'Mathematics' },
    });

    await tx.classSubjectTeacher.upsert({
      where: { classSectionId_subjectId: { classSectionId: section5A.id, subjectId: subjSci.id } },
      update: { staffProfileId: teacher1.id },
      create: { classSectionId: section5A.id, subjectId: subjSci.id, staffProfileId: teacher1.id },
    });
    await tx.classSubjectTeacher.upsert({
      where: { classSectionId_subjectId: { classSectionId: section5A.id, subjectId: subjMath.id } },
      update: { staffProfileId: teacher2.id },
      create: { classSectionId: section5A.id, subjectId: subjMath.id, staffProfileId: teacher2.id },
    });
    await tx.classSubjectTeacher.upsert({
      where: { classSectionId_subjectId: { classSectionId: section6A.id, subjectId: subjMath.id } },
      update: { staffProfileId: teacher2.id },
      create: { classSectionId: section6A.id, subjectId: subjMath.id, staffProfileId: teacher2.id },
    });

    // Sample timetable slots (idempotent check)
    const sampleSlots = [
      {
        academicYearId: year.id,
        classSectionId: section5A.id,
        subjectId: subjSci.id,
        teacherId: teacher1.id,
        dayOfWeek: 'MONDAY' as const,
        periodNumber: 1,
        startTime: '08:30',
        endTime: '09:15',
        roomNumber: '201',
      },
      {
        academicYearId: year.id,
        classSectionId: section5A.id,
        subjectId: subjMath.id,
        teacherId: teacher2.id,
        dayOfWeek: 'MONDAY' as const,
        periodNumber: 2,
        startTime: '09:15',
        endTime: '10:00',
        roomNumber: '201',
      },
      {
        academicYearId: year.id,
        classSectionId: section6A.id,
        subjectId: subjMath.id,
        teacherId: teacher2.id,
        dayOfWeek: 'MONDAY' as const,
        periodNumber: 1,
        startTime: '08:30',
        endTime: '09:15',
        roomNumber: '301',
      },
    ];

    for (const slot of sampleSlots) {
      const exists = await tx.timetableSlot.findFirst({
        where: {
          academicYearId: slot.academicYearId,
          classSectionId: slot.classSectionId,
          dayOfWeek: slot.dayOfWeek,
          periodNumber: slot.periodNumber,
          deletedAt: null,
        },
      });
      if (!exists) {
        await tx.timetableSlot.create({ data: slot });
      }
    }

    await tx.gradeScale.upsert({
      where: { name: 'Default School Scale' },
      update: {},
      create: {
        name: 'Default School Scale',
        isDefault: true,
        boundaries: [
          { minPercentage: 90, grade: 'A+' },
          { minPercentage: 80, grade: 'A' },
          { minPercentage: 70, grade: 'B+' },
          { minPercentage: 60, grade: 'B' },
          { minPercentage: 50, grade: 'C' },
          { minPercentage: 35, grade: 'D' },
          { minPercentage: 0, grade: 'F' },
        ],
      },
    });

    await tx.$executeRaw`SELECT set_config('app.user_id', ${userMap.get('superadmin@school.local')!}, true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', 'SUPER_ADMIN', true)`;
    await tx.schoolSetting.upsert({
      where: { key: 'MAKER_CHECKER_THRESHOLD_INR' },
      update: {},
      create: {
        key: 'MAKER_CHECKER_THRESHOLD_INR',
        value: { amountInr: 1000 },
        updatedById: userMap.get('superadmin@school.local')!,
      },
    });
    await tx.schoolSetting.upsert({
      where: { key: 'TEACHER_DIRECT_STUDENT_MESSAGING_ENABLED' },
      update: {},
      create: {
        key: 'TEACHER_DIRECT_STUDENT_MESSAGING_ENABLED',
        value: { enabled: false },
        updatedById: userMap.get('superadmin@school.local')!,
      },
    });
    await tx.$executeRaw`SELECT set_config('app.user_id', ${principalId}, true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', 'PRINCIPAL', true)`;

    let publishedExam = await tx.exam.findFirst({
      where: { termId: term1.id, name: 'Mid-Term 2026' },
    });
    if (!publishedExam) {
      publishedExam = await tx.exam.create({
        data: {
          termId: term1.id,
          name: 'Mid-Term 2026',
          type: 'MID_TERM',
          startDate: new Date('2026-09-10'),
          endDate: new Date('2026-09-20'),
          publishedAt: new Date('2026-09-28T10:00:00.000Z'),
        },
      });
    }

    const pubEs5A = await tx.examSubject.upsert({
      where: {
        examId_classSectionId_subjectId: {
          examId: publishedExam.id,
          classSectionId: section5A.id,
          subjectId: subjSci.id,
        },
      },
      update: {},
      create: {
        examId: publishedExam.id,
        classSectionId: section5A.id,
        subjectId: subjSci.id,
        maxMarks: 100,
        passingMarks: 35,
        examDate: new Date('2026-09-12'),
      },
    });

    const pubEs6A = await tx.examSubject.upsert({
      where: {
        examId_classSectionId_subjectId: {
          examId: publishedExam.id,
          classSectionId: section6A.id,
          subjectId: subjMath.id,
        },
      },
      update: {},
      create: {
        examId: publishedExam.id,
        classSectionId: section6A.id,
        subjectId: subjMath.id,
        maxMarks: 100,
        passingMarks: 35,
        examDate: new Date('2026-09-14'),
      },
    });

    await tx.examResult.upsert({
      where: { examSubjectId_studentId: { examSubjectId: pubEs5A.id, studentId: student1.id } },
      update: {},
      create: {
        examSubjectId: pubEs5A.id,
        studentId: student1.id,
        marksObtained: 88,
        gradeLetter: 'A',
        teacherRemarks: 'Strong lab work and conceptual clarity.',
        enteredById: userMap.get('teacher@school.local')!,
      },
    });

    await tx.examResult.upsert({
      where: { examSubjectId_studentId: { examSubjectId: pubEs6A.id, studentId: student2.id } },
      update: {},
      create: {
        examSubjectId: pubEs6A.id,
        studentId: student2.id,
        marksObtained: 92,
        gradeLetter: 'A+',
        teacherRemarks: 'Excellent problem solving.',
        enteredById: userMap.get('teacher2@school.local')!,
      },
    });

    await tx.reportCard.upsert({
      where: { examId_studentId: { examId: publishedExam.id, studentId: student1.id } },
      update: {},
      create: {
        examId: publishedExam.id,
        studentId: student1.id,
        totalMarks: 88,
        maxTotalMarks: 100,
        percentage: 88,
        overallGrade: 'A',
        rank: 1,
        principalRemarks: 'Keep up the good work!',
        publishedAt: publishedExam.publishedAt,
      },
    });

    let draftExam = await tx.exam.findFirst({
      where: { termId: term1.id, name: 'Final Exam 2026 (Draft)' },
    });
    if (!draftExam) {
      draftExam = await tx.exam.create({
        data: {
          termId: term1.id,
          name: 'Final Exam 2026 (Draft)',
          type: 'FINAL',
          startDate: new Date('2026-12-01'),
          endDate: new Date('2026-12-10'),
          publishedAt: null,
        },
      });
    }

    const draftEs5A = await tx.examSubject.upsert({
      where: {
        examId_classSectionId_subjectId: {
          examId: draftExam.id,
          classSectionId: section5A.id,
          subjectId: subjSci.id,
        },
      },
      update: {},
      create: {
        examId: draftExam.id,
        classSectionId: section5A.id,
        subjectId: subjSci.id,
        maxMarks: 100,
        passingMarks: 35,
        examDate: new Date('2026-12-03'),
      },
    });

    // Second subject in 5-A taught by teacher2 (so teacher1 cannot enter MATH marks in 5-A)
    await tx.examSubject.upsert({
      where: {
        examId_classSectionId_subjectId: {
          examId: draftExam.id,
          classSectionId: section5A.id,
          subjectId: subjMath.id,
        },
      },
      update: {},
      create: {
        examId: draftExam.id,
        classSectionId: section5A.id,
        subjectId: subjMath.id,
        maxMarks: 100,
        passingMarks: 35,
        examDate: new Date('2026-12-04'),
      },
    });

    await tx.examResult.upsert({
      where: { examSubjectId_studentId: { examSubjectId: draftEs5A.id, studentId: student1.id } },
      update: {},
      create: {
        examSubjectId: draftEs5A.id,
        studentId: student1.id,
        marksObtained: 79,
        gradeLetter: 'B+',
        teacherRemarks: 'Unpublished draft mark.',
        enteredById: userMap.get('teacher@school.local')!,
      },
    });
  });

  // Fee Structure & Sample Invoice seeded under ACCOUNTANT RLS context
  const accountantId = userMap.get('accountant@school.local')!;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${accountantId}, true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', 'ACCOUNTANT', true)`;

    let feeStruct = await tx.feeStructure.findFirst({
      where: { academicYearId: year.id, gradeLevelId: grade5.id, name: 'Grade 5 Term 1 Fee' },
    });
    if (!feeStruct) {
      feeStruct = await tx.feeStructure.create({
        data: {
          academicYearId: year.id,
          gradeLevelId: grade5.id,
          name: 'Grade 5 Term 1 Fee',
          frequency: 'QUARTERLY',
          items: {
            create: [
              { name: 'Tuition Fee', amount: 12000, isOptional: false },
              { name: 'Science Lab Fee', amount: 2500, isOptional: false },
            ],
          },
        },
      });
    }

    const kabir = await tx.student.findUniqueOrThrow({
      where: { admissionNumber: 'ADM-2026-001' },
    });

    await tx.invoice.upsert({
      where: { invoiceNumber: 'INV-2026-0001' },
      update: {},
      create: {
        invoiceNumber: 'INV-2026-0001',
        studentId: kabir.id,
        academicYearId: year.id,
        feeStructureId: feeStruct.id,
        dueDate: new Date('2026-12-31'),
        subtotal: 14500,
        discountAmount: 0,
        lateFeeAmount: 0,
        totalAmount: 14500,
        paidAmount: 0,
        status: 'ISSUED',
        lineItems: {
          create: [
            { description: 'Tuition Fee', amount: 12000 },
            { description: 'Science Lab Fee', amount: 2500 },
          ],
        },
      },
    });
  });

  // Sample Library Catalog & Book Copies seeded under LIBRARIAN RLS context
  const librarianId = userMap.get('librarian@school.local')!;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${librarianId}, true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', 'LIBRARIAN', true)`;

    let book1 = await tx.book.findFirst({ where: { isbn: '978-0262046305' } });
    if (!book1) {
      book1 = await tx.book.create({
        data: {
          isbn: '978-0262046305',
          title: 'Introduction to Algorithms',
          author: 'Thomas H. Cormen',
          publisher: 'MIT Press',
          category: 'Computer Science',
          shelfLocation: 'CS-A1',
        },
      });
    }
    await tx.bookCopy.upsert({
      where: { barcode: 'LIB-2026-001' },
      update: {},
      create: { bookId: book1.id, barcode: 'LIB-2026-001', condition: 'GOOD', status: 'AVAILABLE' },
    });

    let book2 = await tx.book.findFirst({ where: { isbn: '978-8173711466' } });
    if (!book2) {
      book2 = await tx.book.create({
        data: {
          isbn: '978-8173711466',
          title: 'Wings of Fire',
          author: 'A.P.J. Abdul Kalam',
          publisher: 'Universities Press',
          category: 'Biography',
          shelfLocation: 'GEN-B2',
        },
      });
    }
    await tx.bookCopy.upsert({
      where: { barcode: 'LIB-2026-002' },
      update: {},
      create: { bookId: book2.id, barcode: 'LIB-2026-002', condition: 'NEW', status: 'AVAILABLE' },
    });
  });

  console.log('Seed complete! Demo password for all accounts: DemoPass!2026');
  console.log(`Dev TOTP secret for MFA-required roles (SUPER_ADMIN, PRINCIPAL, ACCOUNTANT): ${DEMO_DEV_TOTP_SECRET}`);
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
