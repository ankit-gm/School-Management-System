import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ROLE_CODES } from '@sms/shared';
import cookieParser from 'cookie-parser';
import { createGuardrails, generateSync } from 'otplib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { MailTransportService } from '../src/common/mail/mail-transport.service';
import { PrismaService } from '../src/common/prisma/prisma.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

/**
 * Explicit allowlist of public-schema tables exempt from FORCE ROW LEVEL SECURITY.
 * `_prisma_migrations` is internal to Prisma Migrate and has all privileges revoked from `sms_app`.
 */
const RLS_EXEMPT_PUBLIC_TABLES = new Set<string>(['_prisma_migrations']);

describe('Academics, Timetable & Staff Modules (RBAC, ABAC, Offboarding, Invites & RLS) (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let mailTransport: MailTransportService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();

    prisma = app.get(PrismaService);
    mailTransport = app.get(MailTransportService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function loginAs(email: string, password = 'DemoPass!2026', withTotp = false) {
    const agent = request.agent(app.getHttpServer());
    const csrfRes = await agent.get('/api/v1/auth/csrf').expect(200);
    const csrf = csrfRes.body.csrfToken as string;
    const loginRes = await agent
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', csrf)
      .send({ email, password })
      .expect(200);

    if (withTotp && loginRes.body.status === 'MFA_REQUIRED') {
      const code = generateSync({
        secret: DEMO_DEV_TOTP_SECRET,
        guardrails: createGuardrails({ MIN_SECRET_BYTES: 10 }),
      });
      await agent
        .post('/api/v1/auth/mfa/verify')
        .set('X-CSRF-Token', csrf)
        .send({ token: code })
        .expect(200);
    }

    return { agent, csrf, loginStatus: loginRes.body.status as string };
  }

  it('CI guardrail: every public-schema table outside explicit allowlist enforces FORCE ROW LEVEL SECURITY', async () => {
    const tables = await prisma.$queryRaw<
      Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
      ORDER BY c.relname
    `;

    expect(tables.length).toBeGreaterThanOrEqual(28);
    const nonCompliant = tables.filter(
      (t) => !RLS_EXEMPT_PUBLIC_TABLES.has(t.relname) && (!t.relrowsecurity || !t.relforcerowsecurity),
    );
    expect(nonCompliant).toEqual([]);
  });

  it('PostgreSQL FORCE RLS blocks timetable_slots, timetable_substitutions, and staff_profiles when session context is missing or SYSTEM_WEBHOOK', async () => {
    expect(await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM timetable_slots')).toHaveLength(0);
    expect(
      await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM timetable_substitutions'),
    ).toHaveLength(0);
    expect(await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM staff_profiles')).toHaveLength(0);

    await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_WEBHOOK'] },
      async (tx) => {
        expect(await tx.timetableSlot.findMany()).toHaveLength(0);
        expect(await tx.timetableSubstitution.findMany()).toHaveLength(0);
        expect(await tx.staffProfile.findMany()).toHaveLength(0);
      },
    );
  });

  it('enforces Timetable RBAC, Parent/Student isolation, room-clash checks, substitutions, and closed-year lock', async () => {
    const { agent: coordAgent, csrf: coordCsrf } = await loginAs('coordinator@school.local');
    const { agent: principalAgent, csrf: prinCsrf } = await loginAs(
      'principal@school.local',
      'DemoPass!2026',
      true,
    );
    const { agent: teacherAgent, csrf: teacherCsrf } = await loginAs('teacher@school.local');
    const { agent: accountantAgent } = await loginAs('accountant@school.local', 'DemoPass!2026', true);
    const { agent: librarianAgent } = await loginAs('librarian@school.local');
    const { agent: superAdminAgent } = await loginAs('superadmin@school.local', 'DemoPass!2026', true);
    const { agent: parentAgent } = await loginAs('parent@school.local');
    const { agent: studentAgent } = await loginAs('student@school.local');

    // Wrong-role timetable read denial
    await accountantAgent.get('/api/v1/academics/timetable').expect(403);
    await librarianAgent.get('/api/v1/academics/timetable').expect(403);
    await superAdminAgent.get('/api/v1/academics/timetable').expect(403);

    const sectionsRes = await coordAgent.get('/api/v1/academics/class-sections').expect(200);
    const sections = sectionsRes.body as Array<{
      id: string;
      academicYearId: string;
      name: string;
      gradeLevel: { code: string };
      classTeacherId: string | null;
    }>;
    const sec5A = sections.find((s) => s.gradeLevel.code === 'GRADE_5' && s.name === 'A')!;
    const sec6A = sections.find((s) => s.gradeLevel.code === 'GRADE_6' && s.name === 'A')!;

    const subjectsRes = await coordAgent.get('/api/v1/academics/subjects').expect(200);
    const subjSci = (subjectsRes.body as Array<{ id: string; code: string }>).find(
      (s) => s.code === 'SCI',
    )!;

    // Parent & Student scoped strictly to Grade 5-A; display-only teacher name (no employeeCode)
    const parentSlotsRes = await parentAgent.get('/api/v1/academics/timetable').expect(200);
    const parentSlots = parentSlotsRes.body as Array<{
      id: string;
      classSectionId: string;
      dayOfWeek: string;
      periodNumber: number;
      teacher: { id: string; displayName: string; employeeCode?: string } | null;
    }>;
    expect(parentSlots.length).toBeGreaterThanOrEqual(1);
    expect(parentSlots.every((s) => s.classSectionId === sec5A.id)).toBe(true);
    expect(parentSlots[0]!.teacher?.displayName).toBeTruthy();
    expect(parentSlots[0]!.teacher?.employeeCode).toBeUndefined();

    await parentAgent.get(`/api/v1/academics/timetable?classSectionId=${sec6A.id}`).expect(403);
    await studentAgent.get(`/api/v1/academics/timetable?classSectionId=${sec6A.id}`).expect(403);

    const studentSlotsRes = await studentAgent.get('/api/v1/academics/timetable').expect(200);
    expect(
      (studentSlotsRes.body as Array<{ classSectionId: string }>).every(
        (s) => s.classSectionId === sec5A.id,
      ),
    ).toBe(true);

    // Teacher write denial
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

    // Room-clash detection: Grade 5-A has MONDAY Period 1 in Room 201 -> Grade 6-A trying Room 201 (lowercase) at MONDAY Period 2? No, Period 2 sec6A is free, try MONDAY Period 2 or THURSDAY Period 5:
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
        roomNumber: 'LAB-101',
      })
      .expect(201);
    const createdSlotId = createdSlot.body.id as string;

    try {
      // Teacher clash on TUESDAY Period 4 -> 409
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
          roomNumber: 'LAB-102',
        })
        .expect(409);

      // Room clash on TUESDAY Period 4 with different teacher in room 'lab-101' -> 409
      await coordAgent
        .post('/api/v1/academics/timetable')
        .set('X-CSRF-Token', coordCsrf)
        .send({
          classSectionId: sec6A.id,
          subjectId: subjSci.id,
          teacherId: sec6A.classTeacherId!,
          dayOfWeek: 'TUESDAY',
          periodNumber: 4,
          startTime: '11:00',
          endTime: '11:45',
          roomNumber: 'lab-101',
        })
        .expect(409);

      // Substitution flow for teacher leave (assign teacher2 [sec6A classTeacher] for sec5A's TUESDAY P4 where teacher2 is free)
      const subRes = await coordAgent
        .post('/api/v1/academics/substitutions')
        .set('X-CSRF-Token', coordCsrf)
        .send({
          timetableSlotId: createdSlotId,
          date: '2026-08-18',
          substituteTeacherId: sec6A.classTeacherId!,
          reason: 'Approved medical leave',
        })
        .expect(201);
      const subId = subRes.body.id as string;

      try {
        // Parent of Grade 5-A can view their child's substitution
        const parentSubs = await parentAgent.get('/api/v1/academics/substitutions').expect(200);
        expect((parentSubs.body as Array<{ id: string }>).some((s) => s.id === subId)).toBe(true);

        // Busy-teacher conflict on substitution: teacher2 (sec6A) already teaches MONDAY Period 2 in 5-A!
        const monP1_5A = parentSlots.find((s) => s.dayOfWeek === 'MONDAY' && s.periodNumber === 1)!;
        await coordAgent
          .post('/api/v1/academics/substitutions')
          .set('X-CSRF-Token', coordCsrf)
          .send({
            timetableSlotId: monP1_5A.id,
            date: '2026-08-17',
            substituteTeacherId: sec6A.classTeacherId!, // teaches MONDAY P1 in sec6A!
            reason: 'Conflict check',
          })
          .expect(409);

        // Block timetable edits & substitutions when academic year is closed
        await principalAgent
          .patch(`/api/v1/academics/years/${sec5A.academicYearId}`)
          .set('X-CSRF-Token', prinCsrf)
          .send({ isClosed: true })
          .expect(200);

        await coordAgent
          .post('/api/v1/academics/timetable')
          .set('X-CSRF-Token', coordCsrf)
          .send({
            classSectionId: sec5A.id,
            subjectId: subjSci.id,
            teacherId: sec5A.classTeacherId!,
            dayOfWeek: 'WEDNESDAY',
            periodNumber: 5,
            startTime: '12:00',
            endTime: '12:45',
          })
          .expect(400);

        await coordAgent
          .post('/api/v1/academics/substitutions')
          .set('X-CSRF-Token', coordCsrf)
          .send({
            timetableSlotId: createdSlotId,
            date: '2026-08-19',
            substituteTeacherId: sec6A.classTeacherId!,
            reason: 'Closed year test',
          })
          .expect(400);
      } finally {
        await principalAgent
          .patch(`/api/v1/academics/years/${sec5A.academicYearId}`)
          .set('X-CSRF-Token', prinCsrf)
          .send({ isClosed: false })
          .expect(200);

        await coordAgent
          .delete(`/api/v1/academics/substitutions/${subId}`)
          .set('X-CSRF-Token', coordCsrf)
          .expect(200);
      }
    } finally {
      await coordAgent
        .delete(`/api/v1/academics/timetable/${createdSlotId}`)
        .set('X-CSRF-Token', coordCsrf)
        .expect(200);
    }
  });

  it('enforces invite provisioning + forced MFA, immediate offboarding token revocation + reassignment flags, salary audit logs, TeacherDirectory sync, and CSV sanitization', async () => {
    const { agent: principalAgent, csrf: prinCsrf } = await loginAs(
      'principal@school.local',
      'DemoPass!2026',
      true,
    );
    const { agent: superAdminAgent } = await loginAs(
      'superadmin@school.local',
      'DemoPass!2026',
      true,
    );
    const { agent: accountantAgent } = await loginAs('accountant@school.local', 'DemoPass!2026', true);
    const { agent: coordAgent } = await loginAs('coordinator@school.local');
    const { agent: teacher1Agent } = await loginAs('teacher@school.local');
    const { agent: librarianAgent } = await loginAs('librarian@school.local');
    const { agent: admissionsAgent } = await loginAs('admissions@school.local');
    const { agent: parentAgent } = await loginAs('parent@school.local');
    const { agent: studentAgent } = await loginAs('student@school.local');

    // Wrong-role access check
    await admissionsAgent.get('/api/v1/staff').expect(403);
    await parentAgent.get('/api/v1/staff').expect(403);
    await studentAgent.get('/api/v1/staff').expect(403);

    const t1List = await teacher1Agent.get('/api/v1/staff').expect(200);
    expect(t1List.body.items).toHaveLength(1);
    const t1Id = t1List.body.items[0].id as string;

    const libList = await librarianAgent.get('/api/v1/staff').expect(200);
    expect(libList.body.items).toHaveLength(1);
    const libId = libList.body.items[0].id as string;

    const allStaff = await coordAgent.get('/api/v1/staff').expect(200);
    const emp2 = (allStaff.body.items as Array<{ id: string; employeeCode: string }>).find(
      (s) => s.employeeCode === 'EMP-1002',
    )!;

    // Salary / sensitive access check across every role
    await teacher1Agent.get(`/api/v1/staff/${t1Id}/sensitive`).expect(200);
    await teacher1Agent.get(`/api/v1/staff/${emp2.id}/sensitive`).expect(403);
    await librarianAgent.get(`/api/v1/staff/${libId}/sensitive`).expect(200);
    await librarianAgent.get(`/api/v1/staff/${t1Id}/sensitive`).expect(403);
    await coordAgent.get(`/api/v1/staff/${t1Id}/sensitive`).expect(403);
    await superAdminAgent.get(`/api/v1/staff/${t1Id}/sensitive`).expect(200);
    await principalAgent.get(`/api/v1/staff/${t1Id}/sensitive`).expect(200);
    await accountantAgent.get(`/api/v1/staff/${t1Id}/sensitive`).expect(200);

    // 1. Privileged role provisioning via invite link -> forces MFA enrollment
    const accEmail = `invited_acc_${Date.now()}@school.local`;
    const accStaffRes = await principalAgent
      .post('/api/v1/staff')
      .set('X-CSRF-Token', prinCsrf)
      .send({
        email: accEmail,
        firstName: 'Invited',
        lastName: 'Accountant',
        roleCode: 'ACCOUNTANT',
        employeeCode: `EMP-ACC-${Date.now()}`,
        designation: 'Junior Accountant',
        joiningDate: '2026-07-01',
        monthlySalary: 52000,
      })
      .expect(201);
    expect(accStaffRes.body.inviteSent).toBe(true);
    expect(accStaffRes.body.mfaEnrollmentRequired).toBe(true);

    const outboxAfterAcc = await mailTransport.getSandboxOutbox();
    const accInviteMsg = outboxAfterAcc.find((m) => m.to === accEmail)!;
    expect(accInviteMsg).toBeDefined();
    const accToken = new URLSearchParams(accInviteMsg.text.split('?')[1]!.split(' ')[0]).get('token')!;

    try {
      // Wrong email cannot consume an email-bound invite token (400), and token remains valid for right email
      const csrfAgent = request.agent(app.getHttpServer());
      const csrf = (await csrfAgent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken as string;
      await csrfAgent
        .post('/api/v1/auth/accept-invite')
        .set('X-CSRF-Token', csrf)
        .send({ email: 'other@school.local', token: accToken, password: 'InvitedAcc!2026' })
        .expect(400);

      // Accept invite & set password with matching email; token is single-use
      const acceptRes = await csrfAgent
        .post('/api/v1/auth/accept-invite')
        .set('X-CSRF-Token', csrf)
        .send({ email: accEmail, token: accToken, password: 'InvitedAcc!2026' })
        .expect(200);
      expect(acceptRes.body.mfaEnrollmentRequired).toBe(true);

      await csrfAgent
        .post('/api/v1/auth/accept-invite')
        .set('X-CSRF-Token', csrf)
        .send({ email: accEmail, token: accToken, password: 'InvitedAcc!2026' })
        .expect(400);

      // Expired invite token is rejected (400)
      await prisma.userInviteToken.updateMany({
        where: { userId: accStaffRes.body.userId },
        data: { usedAt: null, expiresAt: new Date(Date.now() - 60_000) },
      });
      await csrfAgent
        .post('/api/v1/auth/accept-invite')
        .set('X-CSRF-Token', csrf)
        .send({ email: accEmail, token: accToken, password: 'InvitedAcc!2026' })
        .expect(400);

      // Login returns MFA_ENROLLMENT_REQUIRED and restricted token blocks /fees/structures until MFA enrolled
      const invAccLogin = await csrfAgent
        .post('/api/v1/auth/login')
        .set('X-CSRF-Token', csrf)
        .send({ email: accEmail, password: 'InvitedAcc!2026' })
        .expect(200);
      expect(invAccLogin.body.status).toBe('MFA_ENROLLMENT_REQUIRED');
      await csrfAgent.get('/api/v1/fees/structures').expect(403);

      const mfaSetup = await csrfAgent
        .post('/api/v1/auth/mfa/setup')
        .set('X-CSRF-Token', csrf)
        .expect(201);
      const totpCode = generateSync({ secret: mfaSetup.body.secret as string });
      await csrfAgent
        .post('/api/v1/auth/mfa/enable')
        .set('X-CSRF-Token', csrf)
        .send({ token: totpCode })
        .expect(200);

      // After completing MFA setup, full Accountant routes work
      await csrfAgent.get('/api/v1/fees/structures').expect(200);
    } finally {
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.SUPER_ADMIN] },
        async (tx) => {
          await tx.staffProfile.deleteMany({ where: { id: accStaffRes.body.id } });
          await tx.user.deleteMany({ where: { id: accStaffRes.body.userId } });
          await tx.teacherDirectory.deleteMany({ where: { id: accStaffRes.body.id } });
        },
      );
    }

    // 2. Teacher invite + TeacherDirectory sync + CSV formula injection sanitization + Offboarding session revocation
    const tEmail = `invited_teacher_${Date.now()}@school.local`;
    const createdT = await principalAgent
      .post('/api/v1/staff')
      .set('X-CSRF-Token', prinCsrf)
      .send({
        email: tEmail,
        firstName: `=cmd|'/C calc'!A0`,
        lastName: '+FormulaLast',
        roleCode: 'TEACHER',
        employeeCode: `-EMP${Date.now()}`,
        department: '@Dept',
        designation: 'Visiting Teacher',
        joiningDate: '2026-07-01',
        govId: 'DEMO-PAN-OFF99',
        bankAccount: 'DEMO-BANK-OFF99',
        monthlySalary: 49500,
      })
      .expect(201);
    const newStaffId = createdT.body.id as string;
    const newUserId = createdT.body.userId as string;

    const outboxAfterT = await mailTransport.getSandboxOutbox();
    const tInviteMsg = outboxAfterT.find((m) => m.to === tEmail)!;
    const tToken = new URLSearchParams(tInviteMsg.text.split('?')[1]!.split(' ')[0]).get('token')!;

    try {
      // CSV export neutralizes =, +, -, @ cells
      const csvRes = await superAdminAgent.get('/api/v1/staff/export').expect(200);
      expect(csvRes.text).toContain(`"'=cmd|'/C calc'!A0"`);
      expect(csvRes.text).toContain(`"'+FormulaLast"`);
      expect(csvRes.text).toContain(`"'-EMP`);
      expect(csvRes.text).toContain(`"'@Dept"`);

      // Verify TeacherDirectory sync on create + update
      const td1 = await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.PRINCIPAL] },
        (tx) => tx.teacherDirectory.findUnique({ where: { id: newStaffId } }),
      );
      expect(td1?.displayName).toBe(`=cmd|'/C calc'!A0 +FormulaLast`);

      await principalAgent
        .patch(`/api/v1/staff/${newStaffId}`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ firstName: 'Nandini', lastName: 'Joshi' })
        .expect(200);

      const td2 = await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.PRINCIPAL] },
        (tx) => tx.teacherDirectory.findUnique({ where: { id: newStaffId } }),
      );
      expect(td2?.displayName).toBe('Nandini Joshi');

      // Assign teacher to Grade 5-A's extra subject slot or verify reassignment flag
      const sectionsRes = await coordAgent.get('/api/v1/academics/class-sections').expect(200);
      const sec6A = (sectionsRes.body as Array<{ id: string; gradeLevel: { code: string } }>).find(
        (s) => s.gradeLevel.code === 'GRADE_6',
      )!;
      const subjectsRes = await coordAgent.get('/api/v1/academics/subjects').expect(200);
      const subjSci = (subjectsRes.body as Array<{ id: string; code: string }>).find(
        (s) => s.code === 'SCI',
      )!;
      await principalAgent
        .post(`/api/v1/academics/class-sections/${sec6A.id}/subject-teachers`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ subjectId: subjSci.id, staffProfileId: newStaffId })
        .expect(201);

      // Accept invite & establish active teacher session
      const tCsrfAgent = request.agent(app.getHttpServer());
      const tCsrf = (await tCsrfAgent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken as string;
      await tCsrfAgent
        .post('/api/v1/auth/accept-invite')
        .set('X-CSRF-Token', tCsrf)
        .send({ email: tEmail, token: tToken, password: 'TeacherStrong!2026' })
        .expect(200);

      await tCsrfAgent
        .post('/api/v1/auth/login')
        .set('X-CSRF-Token', tCsrf)
        .send({ email: tEmail, password: 'TeacherStrong!2026' })
        .expect(200);

      await tCsrfAgent.get('/api/v1/staff').expect(200);

      // Offboard teacher -> revokes all sessions/tokens immediately, flags assignment, deletes TeacherDirectory
      const offboardRes = await principalAgent
        .post(`/api/v1/staff/${newStaffId}/offboard`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ reason: 'End of contract term' })
        .expect(201);
      expect(offboardRes.body.revokedSessions).toBeGreaterThanOrEqual(1);
      expect(offboardRes.body.flaggedAssignments.subjectAssignmentIds.length).toBeGreaterThanOrEqual(
        1,
      );

      // Previously active access cookie AND refresh token are IMMEDIATELY rejected
      await tCsrfAgent.get('/api/v1/staff').expect(401);
      await tCsrfAgent
        .post('/api/v1/auth/refresh')
        .set('X-CSRF-Token', tCsrf)
        .expect(401);

      // Verify TeacherDirectory cleared & ClassSubjectTeacher flagged for reassignment
      const td3 = await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.PRINCIPAL] },
        (tx) => tx.teacherDirectory.findUnique({ where: { id: newStaffId } }),
      );
      expect(td3).toBeNull();

      const updatedSections = await coordAgent.get('/api/v1/academics/class-sections').expect(200);
      const sec6AAfter = (
        updatedSections.body as Array<{
          id: string;
          subjectTeachers: Array<{ staffProfileId: string; reassignmentRequired: boolean }>;
        }>
      ).find((s) => s.id === sec6A.id)!;
      const flagged = sec6AAfter.subjectTeachers.find((st) => st.staffProfileId === newStaffId)!;
      expect(flagged.reassignmentRequired).toBe(true);
    } finally {
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.SUPER_ADMIN] },
        async (tx) => {
          await tx.classSubjectTeacher.deleteMany({ where: { staffProfileId: newStaffId } });
          await tx.staffProfile.deleteMany({ where: { id: newStaffId } });
          await tx.user.deleteMany({ where: { id: newUserId } });
          await tx.teacherDirectory.deleteMany({ where: { id: newStaffId } });
        },
      );
    }

    const staffAudits = await superAdminAgent
      .get('/api/v1/audit-logs?resource=staff&limit=30')
      .expect(200);
    const staffActions = (staffAudits.body.items as Array<{ action: string }>).map((a) => a.action);
    expect(staffActions).toContain('STAFF_SENSITIVE_ACCESS');
    expect(staffActions).toContain('STAFF_SENSITIVE_ACCESS_DENIED');
    expect(staffActions).toContain('STAFF_CREATED');
    expect(staffActions).toContain('STAFF_OFFBOARDED');
    expect(staffActions).toContain('STAFF_DIRECTORY_EXPORTED');
  });
});
