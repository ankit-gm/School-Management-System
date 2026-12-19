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
    { email: 'contenteditor@school.local', firstName: 'Kavita', lastName: 'Joshi', role: ROLE_CODES.CONTENT_EDITOR, mfa: true },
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

  // Seed synthetic [SAMPLE] Public Website CMS data (author = contenteditor, publisher = principal)
  const editorUserId = userMap.get('contenteditor@school.local')!;
  const cmsPrincipalId = userMap.get('principal@school.local')!;
  const cmsNow = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${cmsPrincipalId}, true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', 'PRINCIPAL,CONTENT_EDITOR', true)`;

    const existingSettings = await tx.publicSiteSetting.findFirst({ where: { deletedAt: null } });
    if (!existingSettings) {
      await tx.publicSiteSetting.create({
        data: {
          schoolNameEn: '[SAMPLE] Vidya Bharati Public School',
          schoolNameHi: '[नमूना] विद्या भारती पब्लिक स्कूल',
          taglineEn: '[SAMPLE] Rooted in Values, Ready for Tomorrow',
          taglineHi: '[नमूना] मूल्यों में निहित, भविष्य के लिए तैयार',
          boardAffiliationPlaceholder: '[SAMPLE AFFILIATION PLACEHOLDER — CBSE Affiliation No. 0000000]',
          udiseCodePlaceholder: '[SAMPLE UDISE PLACEHOLDER — 00000000000]',
          addressEn: '[SAMPLE] Sector 12, Institutional Area, New Delhi 110001',
          addressHi: '[नमूना] सेक्टर 12, इंस्टीट्यूशनल एरिया, नई दिल्ली 110001',
          officialPhone: '+91-11-2000-0000',
          officialEmail: 'info@sample-school.example',
          admissionsEmail: 'admissions@sample-school.example',
          grievanceOfficerName: '[SAMPLE] Grievance Officer (Administration)',
          grievanceOfficerEmail: 'grievance@sample-school.example',
          grievanceOfficerPhone: '+91-11-2000-0001',
          mapLinkUrl: 'https://maps.google.com/?q=New+Delhi',
          status: 'PUBLISHED',
          publishAt: cmsNow,
          authorId: editorUserId,
          lastEditedById: editorUserId,
          submittedById: editorUserId,
          publishedById: cmsPrincipalId,
          publishedAt: cmsNow,
          version: 1,
        },
      });
    }

    const samplePages: Array<{
      slug: string;
      pageType: 'ABOUT' | 'ACADEMICS' | 'ADMISSIONS_INFO' | 'FACILITIES' | 'PRIVACY' | 'TERMS' | 'ACCESSIBILITY';
      titleEn: string;
      titleHi: string;
      summaryEn: string;
      summaryHi: string;
      bodyEn: string;
      bodyHi: string;
    }> = [
      {
        slug: 'about',
        pageType: 'ABOUT',
        titleEn: '[SAMPLE] About Our School',
        titleHi: '[नमूना] हमारे विद्यालय के बारे में',
        summaryEn: 'Our vision, mission, and leadership commitment to holistic education.',
        summaryHi: 'समग्र शिक्षा के प्रति हमारा दृष्टिकोण, मिशन और नेतृत्व।',
        bodyEn: '<h2>Vision &amp; Mission</h2><p>[SAMPLE] Our school fosters curiosity, integrity, and inclusive learning across Grades 1 to 12.</p>',
        bodyHi: '<h2>दृष्टिकोण और मिशन</h2><p>[नमूना] हमारा विद्यालय कक्षा 1 से 12 तक जिज्ञासा, सत्यनिष्ठा और समावेशी शिक्षा को बढ़ावा देता है।</p>',
      },
      {
        slug: 'academics',
        pageType: 'ACADEMICS',
        titleEn: '[SAMPLE] Academics & Curriculum',
        titleHi: '[नमूना] शैक्षणिक एवं पाठ्यक्रम',
        summaryEn: 'Foundational, preparatory, middle, and senior secondary academic pathways.',
        summaryHi: 'प्राथमिक, माध्यमिक और उच्च माध्यमिक शैक्षणिक पाठ्यक्रम।',
        bodyEn: '<h2>Academic Framework</h2><p>[SAMPLE] Bilingual instruction, experiential science labs, and continuous assessment aligned with national curriculum guidelines.</p>',
        bodyHi: '<h2>शैक्षणिक रूपरेखा</h2><p>[नमूना] द्विभाषी शिक्षण, प्रयोगात्मक विज्ञान प्रयोगशालाएं और सतत मूल्यांकन।</p>',
      },
      {
        slug: 'admissions-info',
        pageType: 'ADMISSIONS_INFO',
        titleEn: '[SAMPLE] Admissions Overview',
        titleHi: '[नमूना] प्रवेश जानकारी',
        summaryEn: 'Step-by-step admissions timeline, age eligibility, and transparent fee overview.',
        summaryHi: 'प्रवेश प्रक्रिया, आयु पात्रता और शुल्क संरचना का विवरण।',
        bodyEn: '<h2>Admissions Process</h2><p>[SAMPLE] Submit an online enquiry with OTP-verified parental consent to receive a tracking reference number.</p>',
        bodyHi: '<h2>प्रवेश प्रक्रिया</h2><p>[नमूना] ओटीपी-सत्यापित अभिभावक सहमति के साथ ऑनलाइन पूछताछ जमा करें।</p>',
      },
      {
        slug: 'facilities',
        pageType: 'FACILITIES',
        titleEn: '[SAMPLE] Campus & Facilities',
        titleHi: '[नमूना] परिसर और सुविधाएं',
        summaryEn: 'Science and computer labs, library, sports grounds, and accessible classrooms.',
        summaryHi: 'विज्ञान एवं कंप्यूटर प्रयोगशालाएं, पुस्तकालय, खेल मैदान और सुगम कक्षाएं।',
        bodyEn: '<h2>Learning Spaces</h2><p>[SAMPLE] Accessible ramps, well-stocked library, and safe campus infrastructure.</p>',
        bodyHi: '<h2>शिक्षण स्थान</h2><p>[नमूना] सुगम्य रैंप, समृद्ध पुस्तकालय और सुरक्षित परिसर।</p>',
      },
      {
        slug: 'privacy',
        pageType: 'PRIVACY',
        titleEn: '[SAMPLE] Privacy Notice (DPDP Act)',
        titleHi: '[नमूना] गोपनीयता सूचना (डीपीडीपी अधिनियम)',
        summaryEn: 'How the school processes visitor, admissions, and student personal data.',
        summaryHi: 'विद्यालय द्वारा व्यक्तिगत डेटा के प्रसंस्करण और संरक्षण की जानकारी।',
        bodyEn: '<h2>Privacy &amp; Children\'s Data</h2><p>[LEGAL REVIEW PLACEHOLDER] This school processes minor data only with verifiable parental consent under the Digital Personal Data Protection Act, 2023. Contact our Grievance Officer for access or consent withdrawal.</p>',
        bodyHi: '<h2>गोपनीयता एवं बाल डेटा</h2><p>[LEGAL REVIEW PLACEHOLDER] विद्यालय डिजिटल व्यक्तिगत डेटा संरक्षण अधिनियम, 2023 के अंतर्गत सत्यापित अभिभावक सहमति से ही डेटा संसाधित करता है।</p>',
      },
      {
        slug: 'terms',
        pageType: 'TERMS',
        titleEn: '[SAMPLE] Terms of Use',
        titleHi: '[नमूना] उपयोग की शर्तें',
        summaryEn: 'Terms governing use of the public school website.',
        summaryHi: 'विद्यालय की सार्वजनिक वेबसाइट के उपयोग की शर्तें।',
        bodyEn: '<h2>Website Terms</h2><p>[LEGAL REVIEW PLACEHOLDER] Content published on this website is for public informational use by parents, students, and prospective applicants.</p>',
        bodyHi: '<h2>वेबसाइट की शर्तें</h2><p>[LEGAL REVIEW PLACEHOLDER] इस वेबसाइट पर प्रकाशित सामग्री अभिभावकों, छात्रों और आवेदकों की जानकारी के लिए है।</p>',
      },
      {
        slug: 'accessibility',
        pageType: 'ACCESSIBILITY',
        titleEn: '[SAMPLE] Accessibility Statement',
        titleHi: '[नमूना] सुगम्यता वक्तव्य',
        summaryEn: 'Our commitment to WCAG 2.1 Level AA accessibility in English and Hindi.',
        summaryHi: 'अंग्रेजी और हिंदी में WCAG 2.1 स्तर AA सुगम्यता के प्रति हमारी प्रतिबद्धता।',
        bodyEn: '<h2>WCAG 2.1 AA Commitment</h2><p>[LEGAL REVIEW PLACEHOLDER] This website supports keyboard navigation, screen readers, bilingual language switching, and high-contrast typography.</p>',
        bodyHi: '<h2>WCAG 2.1 AA प्रतिबद्धता</h2><p>[LEGAL REVIEW PLACEHOLDER] यह वेबसाइट कीबोर्ड नेविगेशन, स्क्रीन रीडर और द्विभाषी पठनीयता का समर्थन करती है।</p>',
      },
    ];

    for (const p of samplePages) {
      await tx.publicPage.upsert({
        where: { slug: p.slug },
        update: {},
        create: {
          ...p,
          status: 'PUBLISHED',
          publishAt: cmsNow,
          authorId: editorUserId,
          lastEditedById: editorUserId,
          submittedById: editorUserId,
          publishedById: cmsPrincipalId,
          publishedAt: cmsNow,
          version: 1,
        },
      });
    }

    await tx.publicNewsPost.upsert({
      where: { slug: 'sample-science-exhibition-2026' },
      update: {},
      create: {
        slug: 'sample-science-exhibition-2026',
        category: 'ACADEMIC',
        titleEn: '[SAMPLE] Annual Science & Innovation Showcase 2026',
        titleHi: '[नमूना] वार्षिक विज्ञान एवं नवाचार प्रदर्शनी 2026',
        excerptEn: '[SAMPLE] Campus teams demonstrated solar water purification and robotics models.',
        excerptHi: '[नमूना] विद्यालय के समूहों ने सौर जल शोधन और रोबोटिक्स मॉडल प्रदर्शित किए।',
        bodyEn: '<p>[SAMPLE] Students across middle and senior wings presented collaborative sustainability prototypes during the annual campus exhibition.</p>',
        bodyHi: '<p>[नमूना] वार्षिक प्रदर्शनी में माध्यमिक और वरिष्ठ वर्ग के विद्यार्थियों ने सतत विकास पर आधारित मॉडल प्रस्तुत किए।</p>',
        containsIdentifiableMinor: false,
        status: 'PUBLISHED',
        publishAt: cmsNow,
        authorId: editorUserId,
        lastEditedById: editorUserId,
        submittedById: editorUserId,
        publishedById: cmsPrincipalId,
        publishedAt: cmsNow,
        version: 1,
      },
    });

    await tx.publicEvent.upsert({
      where: { slug: 'sample-open-house-2026' },
      update: {},
      create: {
        slug: 'sample-open-house-2026',
        category: 'ADMISSIONS',
        titleEn: '[SAMPLE] Admissions Open House & Campus Tour',
        titleHi: '[नमूना] प्रवेश ओपन हाउस और परिसर भ्रमण',
        descriptionEn: '<p>[SAMPLE] Prospective families may visit campus labs and meet faculty coordinators.</p>',
        descriptionHi: '<p>[नमूना] इच्छुक अभिभावक परिसर प्रयोगशालाओं का भ्रमण कर सकते हैं।</p>',
        locationEn: 'Main Auditorium, Campus Block A',
        locationHi: 'मुख्य सभागार, परिसर ब्लॉक ए',
        startsAt: new Date(cmsNow.getTime() + 7 * 86_400_000),
        endsAt: new Date(cmsNow.getTime() + 7 * 86_400_000 + 3 * 3_600_000),
        isAllDay: false,
        status: 'PUBLISHED',
        publishAt: cmsNow,
        authorId: editorUserId,
        lastEditedById: editorUserId,
        submittedById: editorUserId,
        publishedById: cmsPrincipalId,
        publishedAt: cmsNow,
        version: 1,
      },
    });

    await tx.publicNotice.upsert({
      where: { slug: 'sample-admissions-schedule-2026-27' },
      update: {},
      create: {
        slug: 'sample-admissions-schedule-2026-27',
        noticeNumber: 'CIR-2026-001',
        category: 'ADMISSIONS',
        titleEn: '[SAMPLE] Admissions Enquiry Window 2026-27 Open',
        titleHi: '[नमूना] सत्र 2026-27 प्रवेश पूछताछ विंडो प्रारंभ',
        bodyEn: '<p>[SAMPLE] Online admissions enquiries for Academic Year 2026-27 are open through the public admissions portal.</p>',
        bodyHi: '<p>[नमूना] शैक्षणिक सत्र 2026-27 के लिए ऑनलाइन प्रवेश पूछताछ प्रारंभ हो गई है।</p>',
        isEmergency: false,
        status: 'PUBLISHED',
        publishAt: cmsNow,
        authorId: editorUserId,
        lastEditedById: editorUserId,
        submittedById: editorUserId,
        publishedById: cmsPrincipalId,
        publishedAt: cmsNow,
        version: 1,
      },
    });

    await tx.publicGalleryAlbum.upsert({
      where: { slug: 'sample-campus-overview' },
      update: {},
      create: {
        slug: 'sample-campus-overview',
        titleEn: '[SAMPLE] Campus & Learning Spaces',
        titleHi: '[नमूना] परिसर और शिक्षण कक्ष',
        descriptionEn: '[SAMPLE] Anonymous architectural & facility views.',
        descriptionHi: '[नमूना] परिसर और प्रयोगशालाओं के दृश्य।',
        eventDate: cmsNow,
        status: 'PUBLISHED',
        publishAt: cmsNow,
        authorId: editorUserId,
        lastEditedById: editorUserId,
        submittedById: editorUserId,
        publishedById: cmsPrincipalId,
        publishedAt: cmsNow,
        version: 1,
      },
    });

    await tx.publicStaffDirectory.upsert({
      where: { slug: 'sample-principal-office' },
      update: {},
      create: {
        slug: 'sample-principal-office',
        displayNameEn: '[SAMPLE] Dr. Meera Principal',
        displayNameHi: '[नमूना] डॉ. मीरा प्रधानाचार्या',
        roleTitleEn: 'Principal',
        roleTitleHi: 'प्रधानाचार्या',
        departmentEn: 'School Leadership',
        departmentHi: 'विद्यालय नेतृत्व',
        bioEn: '[SAMPLE] Leads curriculum innovation and inclusive student well-being initiatives.',
        bioHi: '[नमूना] पाठ्यक्रम नवाचार और समग्र छात्र कल्याण का नेतृत्व करती हैं।',
        officialEmail: 'principal@sample-school.example',
        staffConsentGranted: true,
        consentRecordedAt: cmsNow,
        sortOrder: 1,
        status: 'PUBLISHED',
        publishAt: cmsNow,
        authorId: editorUserId,
        lastEditedById: editorUserId,
        submittedById: editorUserId,
        publishedById: cmsPrincipalId,
        publishedAt: cmsNow,
        version: 1,
      },
    });

    await tx.publicTestimonial.upsert({
      where: { publicCode: 'sample-parent-testimonial-1' },
      update: {},
      create: {
        publicCode: 'sample-parent-testimonial-1',
        quoteEn: '[SAMPLE] Supportive teachers and clear communication keep families informed every term.',
        quoteHi: '[नमूना] सहयोगी शिक्षक और स्पष्ट संवाद हर सत्र में परिवारों को सूचित रखते हैं।',
        attributionName: '[SAMPLE] Parent Representative',
        attributionRoleEn: 'Middle School Parent',
        attributionRoleHi: 'माध्यमिक वर्ग अभिभावक',
        consentRecorded: true,
        sortOrder: 1,
        status: 'PUBLISHED',
        publishAt: cmsNow,
        authorId: editorUserId,
        lastEditedById: editorUserId,
        submittedById: editorUserId,
        publishedById: cmsPrincipalId,
        publishedAt: cmsNow,
        version: 1,
      },
    });

    await tx.publicJobPosting.upsert({
      where: { slug: 'sample-tgt-science-2026' },
      update: {},
      create: {
        slug: 'sample-tgt-science-2026',
        titleEn: '[SAMPLE] Trained Graduate Teacher — Science',
        titleHi: '[नमूना] प्रशिक्षित स्नातक शिक्षक — विज्ञान',
        departmentEn: 'Middle & Secondary Academics',
        departmentHi: 'माध्यमिक शैक्षणिक विभाग',
        employmentType: 'FULL_TIME',
        summaryEn: '[SAMPLE] Full-time science educator for Grades 6-8 with laboratory mentorship.',
        summaryHi: '[नमूना] कक्षा 6-8 के लिए पूर्णकालिक विज्ञान शिक्षक।',
        descriptionEn: '<p>[SAMPLE] B.Sc., B.Ed. with experience in hands-on laboratory pedagogy.</p>',
        descriptionHi: '<p>[नमूना] बी.एससी., बी.एड. तथा प्रयोगात्मक शिक्षण का अनुभव।</p>',
        closingDate: new Date(cmsNow.getTime() + 45 * 86_400_000),
        status: 'PUBLISHED',
        publishAt: cmsNow,
        authorId: editorUserId,
        lastEditedById: editorUserId,
        submittedById: editorUserId,
        publishedById: cmsPrincipalId,
        publishedAt: cmsNow,
        version: 1,
      },
    });
  });

  console.log('Seed complete! Demo password for all accounts: DemoPass!2026');
  console.log(`Dev TOTP secret for MFA-required roles (SUPER_ADMIN, PRINCIPAL, ACCOUNTANT, CONTENT_EDITOR): ${DEMO_DEV_TOTP_SECRET}`);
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
