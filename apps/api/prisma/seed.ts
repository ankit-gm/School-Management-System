import { PrismaClient } from '@prisma/client';
import { DEFAULT_ROLE_DEFINITIONS, ROLE_CODES } from '@sms/shared';
import * as argon2 from 'argon2';
import { createCipheriv, createHmac, randomBytes } from 'crypto';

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

  // Staff profiles for teachers
  const teacher1 = await prisma.staffProfile.upsert({
    where: { employeeCode: 'EMP-1001' },
    update: {},
    create: {
      employeeCode: 'EMP-1001',
      userId: userMap.get('teacher@school.local')!,
      department: 'Science',
      designation: 'Class Teacher',
      joiningDate: new Date('2023-06-01'),
    },
  });

  const teacher2 = await prisma.staffProfile.upsert({
    where: { employeeCode: 'EMP-1002' },
    update: {},
    create: {
      employeeCode: 'EMP-1002',
      userId: userMap.get('teacher2@school.local')!,
      department: 'Mathematics',
      designation: 'Senior Teacher',
      joiningDate: new Date('2022-04-01'),
    },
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

  // Guardian & Students
  const guardian = await prisma.guardian.upsert({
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

  const principalId = userMap.get('principal@school.local')!;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${principalId}, true)`;
    await tx.$executeRaw`SELECT set_config('app.role_codes', 'PRINCIPAL', true)`;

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
