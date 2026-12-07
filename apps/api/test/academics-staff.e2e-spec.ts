import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ROLE_CODES } from '@sms/shared';
import cookieParser from 'cookie-parser';
import { authenticator } from 'otplib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('Academics, Timetable & Staff Modules (RBAC, ABAC, PII Encryption & RLS) (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();

    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function loginAs(email: string, withTotp = false) {
    const agent = request.agent(app.getHttpServer());
    const csrfRes = await agent.get('/api/v1/auth/csrf').expect(200);
    const csrf = csrfRes.body.csrfToken as string;
    const loginRes = await agent
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', csrf)
      .send({ email, password: 'DemoPass!2026' })
      .expect(200);

    if (withTotp && loginRes.body.status === 'MFA_REQUIRED') {
      const code = authenticator.generate(DEMO_DEV_TOTP_SECRET);
      await agent
        .post('/api/v1/auth/mfa/verify')
        .set('X-CSRF-Token', csrf)
        .send({ token: code })
        .expect(200);
    }

    return { agent, csrf };
  }

  it('PostgreSQL FORCE RLS blocks timetable_slots and staff_profiles when session context is missing or SYSTEM_WEBHOOK', async () => {
    expect(await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM timetable_slots')).toHaveLength(
      0,
    );
    expect(await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM staff_profiles')).toHaveLength(0);

    await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_WEBHOOK'] },
      async (tx) => {
        expect(await tx.timetableSlot.findMany()).toHaveLength(0);
        expect(await tx.staffProfile.findMany()).toHaveLength(0);
      },
    );
  });

  it('enforces Academics & Timetable RBAC, Parent/Student cross-class isolation, conflict detection, and audit logs', async () => {
    const { agent: coordAgent, csrf: coordCsrf } = await loginAs('coordinator@school.local');
    const { agent: teacherAgent, csrf: teacherCsrf } = await loginAs('teacher@school.local');
    const { agent: accountantAgent } = await loginAs('accountant@school.local', true);
    const { agent: librarianAgent } = await loginAs('librarian@school.local');
    const { agent: superAdminAgent } = await loginAs('superadmin@school.local', true);
    const { agent: parentAgent } = await loginAs('parent@school.local');
    const { agent: studentAgent } = await loginAs('student@school.local');

    // Wrong-role timetable read denial (Accountant, Librarian, Super Admin have no timetable:read)
    await accountantAgent.get('/api/v1/academics/timetable').expect(403);
    await librarianAgent.get('/api/v1/academics/timetable').expect(403);
    await superAdminAgent.get('/api/v1/academics/timetable').expect(403);

    // Fetch class sections & subjects as Academic Coordinator
    const sectionsRes = await coordAgent.get('/api/v1/academics/class-sections').expect(200);
    const sections = sectionsRes.body as Array<{
      id: string;
      name: string;
      gradeLevel: { code: string };
      classTeacherId: string | null;
    }>;
    const sec5A = sections.find((s) => s.gradeLevel.code === 'GRADE_5' && s.name === 'A')!;
    const sec6A = sections.find((s) => s.gradeLevel.code === 'GRADE_6' && s.name === 'A')!;
    expect(sec5A).toBeDefined();
    expect(sec6A).toBeDefined();

    const subjectsRes = await coordAgent.get('/api/v1/academics/subjects').expect(200);
    const subjSci = (subjectsRes.body as Array<{ id: string; code: string }>).find(
      (s) => s.code === 'SCI',
    )!;

    // Parent sees ONLY Grade 5-A slots (child Kabir Rao), never Grade 6-A
    const parentSlotsRes = await parentAgent.get('/api/v1/academics/timetable').expect(200);
    const parentSlots = parentSlotsRes.body as Array<{
      classSectionId: string;
      teacher: { displayName: string } | null;
    }>;
    expect(parentSlots.length).toBeGreaterThanOrEqual(1);
    expect(parentSlots.every((s) => s.classSectionId === sec5A.id)).toBe(true);
    expect(parentSlots[0]!.teacher?.displayName).toBeTruthy();

    // Parent & Student requesting another class section's timetable explicitly -> 403 Forbidden
    await parentAgent
      .get(`/api/v1/academics/timetable?classSectionId=${sec6A.id}`)
      .expect(403);
    await studentAgent
      .get(`/api/v1/academics/timetable?classSectionId=${sec6A.id}`)
      .expect(403);

    // Student default query also scoped exclusively to own class (Grade 5-A)
    const studentSlotsRes = await studentAgent.get('/api/v1/academics/timetable').expect(200);
    expect(
      (studentSlotsRes.body as Array<{ classSectionId: string }>).every(
        (s) => s.classSectionId === sec5A.id,
      ),
    ).toBe(true);

    // Teacher cannot create subjects or timetable slots -> 403
    await teacherAgent
      .post('/api/v1/academics/subjects')
      .set('X-CSRF-Token', teacherCsrf)
      .send({ code: 'ART_X', name: 'Art Studio' })
      .expect(403);

    await teacherAgent
      .post('/api/v1/academics/timetable')
      .set('X-CSRF-Token', teacherCsrf)
      .send({
        classSectionId: sec5A.id,
        subjectId: subjSci.id,
        teacherId: sec5A.classTeacherId!,
        dayOfWeek: 'TUESDAY',
        periodNumber: 4,
        startTime: '11:00',
        endTime: '11:45',
      })
      .expect(403);

    // Academic Coordinator schedules a Tuesday Period 4 slot for 5-A -> 201
    const createdSlot = await coordAgent
      .post('/api/v1/academics/timetable')
      .set('X-CSRF-Token', coordCsrf)
      .send({
        classSectionId: sec5A.id,
        subjectId: subjSci.id,
        teacherId: sec5A.classTeacherId!,
        dayOfWeek: 'TUESDAY',
        periodNumber: 4,
        startTime: '11:00',
        endTime: '11:45',
      })
      .expect(201);
    const createdSlotId = createdSlot.body.id as string;

    try {
      // Conflict check 1: Teacher double-booked in Grade 6-A same day & period -> 409 Conflict
      await coordAgent
        .post('/api/v1/academics/timetable')
        .set('X-CSRF-Token', coordCsrf)
        .send({
          classSectionId: sec6A.id,
          subjectId: subjSci.id,
          teacherId: sec5A.classTeacherId!,
          dayOfWeek: 'TUESDAY',
          periodNumber: 4,
          startTime: '11:00',
          endTime: '11:45',
        })
        .expect(409);

      // Conflict check 2: Class 5-A double-booked at Tuesday Period 4 with another teacher -> 409 Conflict
      await coordAgent
        .post('/api/v1/academics/timetable')
        .set('X-CSRF-Token', coordCsrf)
        .send({
          classSectionId: sec5A.id,
          subjectId: subjSci.id,
          teacherId: sec6A.classTeacherId!,
          dayOfWeek: 'TUESDAY',
          periodNumber: 4,
          startTime: '11:00',
          endTime: '11:45',
        })
        .expect(409);
    } finally {
      await coordAgent
        .delete(`/api/v1/academics/timetable/${createdSlotId}`)
        .set('X-CSRF-Token', coordCsrf)
        .expect(200);
    }

    // Verify audit log entries for TIMETABLE_SLOT_CREATED and TIMETABLE_CROSS_SCOPE_DENIED
    const auditRes = await superAdminAgent
      .get('/api/v1/audit-logs?resource=timetable&limit=20')
      .expect(200);
    const actions = (auditRes.body.items as Array<{ action: string }>).map((a) => a.action);
    expect(actions).toContain('TIMETABLE_SLOT_CREATED');
    expect(actions).toContain('TIMETABLE_CROSS_SCOPE_DENIED');
  });

  it('enforces Staff OWN vs ALL RBAC/RLS, non-PII coordinator isolation, encrypted HR PII, escalation block, and audit logs', async () => {
    const { agent: teacher1Agent } = await loginAs('teacher@school.local');
    const { agent: coordAgent } = await loginAs('coordinator@school.local');
    const { agent: accountantAgent } = await loginAs('accountant@school.local', true);
    const { agent: principalAgent, csrf: prinCsrf } = await loginAs('principal@school.local', true);
    const { agent: superAdminAgent, csrf: saCsrf } = await loginAs('superadmin@school.local', true);
    const { agent: admissionsAgent } = await loginAs('admissions@school.local');
    const { agent: parentAgent } = await loginAs('parent@school.local');
    const { agent: studentAgent } = await loginAs('student@school.local');

    // Wrong-role access: Admissions, Parent, Student cannot access staff module -> 403
    await admissionsAgent.get('/api/v1/staff').expect(403);
    await parentAgent.get('/api/v1/staff').expect(403);
    await studentAgent.get('/api/v1/staff').expect(403);

    // Teacher has OWN scope only: list returns solely their own profile (EMP-1001)
    const t1List = await teacher1Agent.get('/api/v1/staff').expect(200);
    expect(t1List.body.items).toHaveLength(1);
    const emp1Id = t1List.body.items[0].id as string;
    expect(t1List.body.items[0].employeeCode).toBe('EMP-1001');
    expect(t1List.body.items[0].govIdEncrypted).toBeUndefined();

    // Coordinator sees all staff (non-PII directory)
    const coordList = await coordAgent.get('/api/v1/staff').expect(200);
    const staffItems = coordList.body.items as Array<{ id: string; employeeCode: string }>;
    expect(staffItems.length).toBeGreaterThanOrEqual(3);
    const emp2 = staffItems.find((s) => s.employeeCode === 'EMP-1002')!;

    // Teacher1 cannot read Teacher2's profile OR sensitive HR data -> 403
    await teacher1Agent.get(`/api/v1/staff/${emp2.id}`).expect(403);
    await teacher1Agent.get(`/api/v1/staff/${emp2.id}/sensitive`).expect(403);

    // Teacher1 CAN read their OWN sensitive HR/bank data (audit-logged)
    const ownSens = await teacher1Agent.get(`/api/v1/staff/${emp1Id}/sensitive`).expect(200);
    expect(ownSens.body.govId).toBe('DEMO-PAN-T1001');

    // Academic Coordinator cannot read sensitive HR/bank PII or export CSV -> 403
    await coordAgent.get(`/api/v1/staff/${emp1Id}/sensitive`).expect(403);
    await coordAgent.get('/api/v1/staff/export').expect(403);

    // Privilege escalation guard: Principal cannot provision a SUPER_ADMIN staff account -> 403
    await principalAgent
      .post('/api/v1/staff')
      .set('X-CSRF-Token', prinCsrf)
      .send({
        email: `escalated_${Date.now()}@school.local`,
        password: 'StrongPassword!123',
        firstName: 'Fake',
        lastName: 'Super',
        roleCode: 'SUPER_ADMIN',
        employeeCode: `EMP-ESC-${Date.now()}`,
        designation: 'Admin',
        joiningDate: '2026-07-01',
      })
      .expect(403);

    // Principal creates a new Teacher staff member with sensitive HR/bank/salary PII encrypted at rest
    const empCode = `EMP-T-${Date.now()}`;
    const staffEmail = `newteacher_${Date.now()}@school.local`;
    const createdStaff = await principalAgent
      .post('/api/v1/staff')
      .set('X-CSRF-Token', prinCsrf)
      .send({
        email: staffEmail,
        password: 'TeacherTempPass!2026',
        firstName: 'Kavita',
        lastName: 'Mehta',
        roleCode: 'TEACHER',
        employeeCode: empCode,
        department: 'Languages',
        designation: 'Hindi Teacher',
        qualification: 'M.A. Hindi',
        joiningDate: '2026-07-01',
        govId: 'DEMO-PAN-NEW99',
        bankAccount: 'DEMO-AXIS-998877',
        monthlySalary: 58000,
      })
      .expect(201);

    const newStaffId = createdStaff.body.id as string;
    const newUserId = createdStaff.body.userId as string;

    try {
      // Confirm sensitive fields are encrypted in DB (AES-256-GCM envelope v1:k1:...)
      const rawStaff = await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.SUPER_ADMIN] },
        (tx) => tx.staffProfile.findUniqueOrThrow({ where: { id: newStaffId } }),
      );
      expect(rawStaff.govIdEncrypted).toMatch(/^v1:k1:/);
      expect(rawStaff.bankAccountEncrypted).toMatch(/^v1:k1:/);
      expect(rawStaff.salaryEncrypted).toMatch(/^v1:k1:/);
      expect(rawStaff.govIdEncrypted).not.toContain('DEMO-PAN-NEW99');

      // Accountant can read sensitive payroll/bank fields -> 200
      const accSens = await accountantAgent.get(`/api/v1/staff/${newStaffId}/sensitive`).expect(200);
      expect(accSens.body.bankAccount).toBe('DEMO-AXIS-998877');
      expect(accSens.body.monthlySalary).toBe('58000');

      // Principal cannot DELETE staff (only SUPER_ADMIN holds staff:delete) -> 403
      await principalAgent
        .delete(`/api/v1/staff/${newStaffId}`)
        .set('X-CSRF-Token', prinCsrf)
        .expect(403);

      // Super Admin exports staff directory CSV & soft-deletes test staff
      const csvRes = await superAdminAgent.get('/api/v1/staff/export').expect(200);
      expect(csvRes.text).toContain('employeeCode,firstName,lastName');
      expect(csvRes.text).toContain(empCode);

      await superAdminAgent
        .delete(`/api/v1/staff/${newStaffId}`)
        .set('X-CSRF-Token', saCsrf)
        .expect(200);
    } finally {
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.SUPER_ADMIN] },
        async (tx) => {
          await tx.staffProfile.deleteMany({ where: { id: newStaffId } });
          await tx.user.deleteMany({ where: { id: newUserId } });
        },
      );
    }

    const staffAudits = await superAdminAgent
      .get('/api/v1/audit-logs?resource=staff&limit=20')
      .expect(200);
    const staffActions = (staffAudits.body.items as Array<{ action: string }>).map((a) => a.action);
    expect(staffActions).toContain('STAFF_SENSITIVE_ACCESS');
    expect(staffActions).toContain('STAFF_SENSITIVE_ACCESS_DENIED');
    expect(staffActions).toContain('STAFF_PRIVILEGE_ESCALATION_DENIED');
    expect(staffActions).toContain('STAFF_CREATED');
    expect(staffActions).toContain('STAFF_DIRECTORY_EXPORTED');
    expect(staffActions).toContain('STAFF_DELETED');
  });
});
