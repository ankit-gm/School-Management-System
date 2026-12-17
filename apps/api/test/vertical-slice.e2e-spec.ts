import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ACTIONS, RESOURCES, ROLE_CODES, SCOPES } from '@sms/shared';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import { createGuardrails, generateSync } from 'otplib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { registerRootProbes } from '../src/common/health/register-root-probes';
import { PrismaService } from '../src/common/prisma/prisma.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('Vertical Slice Security, RBAC, MFA & PostgreSQL RLS (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    registerRootProbes(app);
    app.use(cookieParser());
    await app.init();

    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function getCsrf(agent: ReturnType<typeof request.agent>) {
    const res = await agent.get('/api/v1/auth/csrf').expect(200);
    return res.body.csrfToken as string;
  }

  async function loginAs(email: string, withTotp = false) {
    const agent = request.agent(app.getHttpServer());
    const csrf = await getCsrf(agent);
    const loginRes = await agent
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', csrf)
      .send({ email, password: 'DemoPass!2026' })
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

    return { agent, csrf, loginRes };
  }

  it('PostgreSQL RLS denies queries lacking session context (app.user_id)', async () => {
    // 1. Direct query as sms_app without SET LOCAL app.user_id returns 0 rows
    const rows = await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM students');
    expect(rows).toHaveLength(0);

    // 2. Direct INSERT without session context fails with RLS policy violation (42501)
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO students (id, "admissionNumber", "firstName", "lastName", dob, gender, "updatedAt")
         VALUES (gen_random_uuid(), 'RLS-FAIL-1', 'Test', 'User', '2015-01-01', 'MALE', NOW())`,
      ),
    ).rejects.toThrow();

    // 3. Direct UPDATE/DELETE on audit_logs by sms_app is denied by DB privileges
    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM audit_logs`),
    ).rejects.toThrow();
  });

  it('rejects mutating requests missing CSRF token or with invalid Origin', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'teacher@school.local', password: 'DemoPass!2026' })
      .expect(403);

    const agent = request.agent(app.getHttpServer());
    const csrf = await getCsrf(agent);
    await agent
      .post('/api/v1/auth/login')
      .set('Origin', 'https://evil-attacker.example')
      .set('X-CSRF-Token', csrf)
      .send({ email: 'teacher@school.local', password: 'DemoPass!2026' })
      .expect(403);
  });

  it('enforces mandatory MFA for SUPER_ADMIN, PRINCIPAL, and ACCOUNTANT', async () => {
    for (const email of [
      'superadmin@school.local',
      'principal@school.local',
      'accountant@school.local',
    ]) {
      const { agent, loginRes } = await loginAs(email, false);
      expect(loginRes.body.status).toBe('MFA_REQUIRED');
      await agent.get('/api/v1/auth/me').expect(403);
    }

    // Verify un-enrolled ACCOUNTANT hits MFA_ENROLLMENT_REQUIRED and can enroll
    const accountantRole = await prisma.role.findUniqueOrThrow({
      where: { code: ROLE_CODES.ACCOUNTANT },
    });
    const hash = await argon2.hash('DemoPass!2026', { type: argon2.argon2id });
    const tempEmail = `mfa-enroll-${Date.now()}@school.local`;
    const tempUser = await prisma.user.create({
      data: {
        email: tempEmail,
        firstName: 'Temp',
        lastName: 'Accountant',
        passwordHash: hash,
        mfaEnabled: false,
      },
    });
    await prisma.userRole.create({
      data: { userId: tempUser.id, roleId: accountantRole.id },
    });

    try {
      const { agent, csrf, loginRes } = await loginAs(tempEmail, false);
      expect(loginRes.body.status).toBe('MFA_ENROLLMENT_REQUIRED');
      await agent.get('/api/v1/students').expect(403);

      const setupRes = await agent
        .post('/api/v1/auth/mfa/setup')
        .set('X-CSRF-Token', csrf)
        .expect(201);
      const code = generateSync({ secret: setupRes.body.secret as string });
      const enableRes = await agent
        .post('/api/v1/auth/mfa/enable')
        .set('X-CSRF-Token', csrf)
        .send({ token: code })
        .expect(200);
      expect(enableRes.body.backupCodes).toHaveLength(10);

      await agent.get('/api/v1/students').expect(200);
    } finally {
      await prisma.user.delete({ where: { id: tempUser.id } });
    }
  });

  it('restricts SUPER_ADMIN from sensitive student data by default and audit-logs explicit access', async () => {
    const { agent: superAgent, csrf } = await loginAs('superadmin@school.local', true);
    const studentsRes = await superAgent.get('/api/v1/students').expect(200);
    const targetStudentId = (
      studentsRes.body.items as Array<{ id: string; admissionNumber: string }>
    ).find((s) => s.admissionNumber === 'ADM-2026-001')!.id;

    // Denied by default
    await superAgent.get(`/api/v1/students/${targetStudentId}/sensitive`).expect(403);

    // Super Admin cannot remove immutable baseline grant
    const rolesRes = await superAgent.get('/api/v1/roles').expect(200);
    const superRole = (rolesRes.body as Array<{ id: string; code: string; grants: unknown[] }>).find(
      (r) => r.code === ROLE_CODES.SUPER_ADMIN,
    )!;
    await superAgent
      .put(`/api/v1/roles/${superRole.id}/permissions`)
      .set('X-CSRF-Token', csrf)
      .send({ grants: [] })
      .expect(400);

    // Explicit grant enables sensitive read AND emits high-severity audit log
    const originalGrants = superRole.grants;
    await superAgent
      .put(`/api/v1/roles/${superRole.id}/permissions`)
      .set('X-CSRF-Token', csrf)
      .send({
        grants: [
          ...originalGrants,
          { resource: RESOURCES.STUDENTS_SENSITIVE, action: ACTIONS.READ, scope: SCOPES.ALL },
        ],
      })
      .expect(200);

    try {
      await superAgent.get(`/api/v1/students/${targetStudentId}/sensitive`).expect(400);

      const sensitiveRes = await superAgent
        .get(`/api/v1/students/${targetStudentId}/sensitive`)
        .set('X-Break-Glass-Justification', 'Ticket SEC-101: verifying guardian ID mismatch')
        .expect(200);
      expect(sensitiveRes.body.govId).toBe('XXXX-XXXX-1234');

      const auditRes = await superAgent.get('/api/v1/audit-logs?page=1&limit=10').expect(200);
      const actions = (auditRes.body.items as Array<{ action: string }>).map((i) => i.action);
      expect(actions).toContain('SUPER_ADMIN_SENSITIVE_DATA_ACCESS');
    } finally {
      await superAgent
        .put(`/api/v1/roles/${superRole.id}/permissions`)
        .set('X-CSRF-Token', csrf)
        .send({ grants: originalGrants })
        .expect(200);
    }
  });

  it('scopes Teacher to OWN_CLASSES, exposes healthAlert, and blocks cross-class attendance', async () => {
    const { agent: principalAgent } = await loginAs('principal@school.local', true);
    const allSections = await principalAgent.get('/api/v1/students/class-sections').expect(200);
    const section5A = (allSections.body as Array<{ id: string; gradeLevel: { code: string } }>).find(
      (s) => s.gradeLevel.code === 'GRADE_5',
    )!;
    const section6A = (allSections.body as Array<{ id: string; gradeLevel: { code: string } }>).find(
      (s) => s.gradeLevel.code === 'GRADE_6',
    )!;

    const { agent: teacherAgent, csrf: teacherCsrf } = await loginAs('teacher@school.local');
    const teacherStudents = await teacherAgent.get('/api/v1/students').expect(200);
    expect(teacherStudents.body.items).toHaveLength(1);
    expect(teacherStudents.body.items[0].admissionNumber).toBe('ADM-2026-001');
    expect(teacherStudents.body.items[0].healthAlert).toContain('peanut allergy');

    const student1Id = teacherStudents.body.items[0].id as string;
    // Teacher cannot read encrypted govt ID / full medical notes
    await teacherAgent.get(`/api/v1/students/${student1Id}/sensitive`).expect(403);

    // Teacher can mark attendance for own class 5-A
    await teacherAgent
      .post('/api/v1/attendance/bulk')
      .set('X-CSRF-Token', teacherCsrf)
      .send({
        classSectionId: section5A.id,
        date: '2026-12-07',
        entries: [{ studentId: student1Id, status: 'PRESENT' }],
      })
      .expect(201);

    // Teacher is blocked from marking attendance for 6-A
    await teacherAgent
      .post('/api/v1/attendance/bulk')
      .set('X-CSRF-Token', teacherCsrf)
      .send({
        classSectionId: section6A.id,
        date: '2026-12-07',
        entries: [{ studentId: student1Id, status: 'PRESENT' }],
      })
      .expect(403);
  });

  it('scopes Parent to OWN_CHILDREN and detects refresh token reuse', async () => {
    const { agent: parentAgent, csrf: parentCsrf } = await loginAs('parent@school.local');
    const parentStudents = await parentAgent.get('/api/v1/students').expect(200);
    expect(parentStudents.body.items).toHaveLength(1);
    expect(parentStudents.body.items[0].admissionNumber).toBe('ADM-2026-001');

    // Capture first refresh cookie from /auth/refresh test
    const refreshAgent = request.agent(app.getHttpServer());
    const csrf1 = await getCsrf(refreshAgent);
    const loginRes = await refreshAgent
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', csrf1)
      .send({ email: 'parent@school.local', password: 'DemoPass!2026' })
      .expect(200);

    const rawSetCookie = loginRes.headers['set-cookie'];
    const setCookies = Array.isArray(rawSetCookie)
      ? rawSetCookie
      : rawSetCookie
        ? [rawSetCookie]
        : [];
    const initialRefreshCookie = setCookies.find((c) => c.startsWith('sms_refresh='))!.split(';')[0]!;

    // First valid rotation succeeds
    await refreshAgent.post('/api/v1/auth/refresh').set('X-CSRF-Token', csrf1).expect(200);

    // Replaying the old refresh cookie triggers TOKEN_REUSE_DETECTED (401)
    const replayRes = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', [`sms_csrf=${csrf1}`, initialRefreshCookie])
      .set('X-CSRF-Token', csrf1)
      .expect(401);
    expect(replayRes.body.code).toBe('TOKEN_REUSE_DETECTED');

    // Also verify parent still cannot mark attendance
    await parentAgent
      .post('/api/v1/attendance/bulk')
      .set('X-CSRF-Token', parentCsrf)
      .send({
        classSectionId: '11111111-1111-1111-1111-111111111111',
        date: '2026-12-07',
        entries: [{ studentId: parentStudents.body.items[0].id, status: 'PRESENT' }],
      })
      .expect(403);
  });

  it('blocks privilege escalation via role/permission edits and audit-logs attempts', async () => {
    const { agent: principalAgent, csrf: principalCsrf } = await loginAs(
      'principal@school.local',
      true,
    );
    const { agent: superAgent } = await loginAs('superadmin@school.local', true);

    const rolesRes = await superAgent.get('/api/v1/roles').expect(200);
    const roles = rolesRes.body as Array<{ id: string; code: string }>;
    const superRole = roles.find((r) => r.code === ROLE_CODES.SUPER_ADMIN)!;
    const teacherRole = roles.find((r) => r.code === ROLE_CODES.TEACHER)!;

    // 1. Principal attempting to grant themselves roles_permissions:manage via PUT /roles/:id/permissions is blocked & audit-logged
    await principalAgent
      .put(`/api/v1/roles/${teacherRole.id}/permissions`)
      .set('X-CSRF-Token', principalCsrf)
      .send({
        grants: [
          { resource: RESOURCES.ROLES_PERMISSIONS, action: ACTIONS.MANAGE, scope: SCOPES.ALL },
        ],
      })
      .expect(403);

    // 2. Principal attempting to assign SUPER_ADMIN role to a user is blocked & audit-logged
    const principalMe = await principalAgent.get('/api/v1/auth/me').expect(200);
    await principalAgent
      .put(`/api/v1/roles/users/${principalMe.body.id as string}`)
      .set('X-CSRF-Token', principalCsrf)
      .send({ roleIds: [superRole.id] })
      .expect(403);

    // 3. Even a delegated role with users:manage cannot escalate another user to SUPER_ADMIN
    const { agent: superCsrfAgent, csrf: superCsrf } = await loginAs(
      'superadmin@school.local',
      true,
    );
    const coordinatorRole = roles.find((r) => r.code === ROLE_CODES.ACADEMIC_COORDINATOR)!;
    const coordBefore = (rolesRes.body as Array<{ id: string; grants: unknown[] }>).find(
      (r) => r.id === coordinatorRole.id,
    )!;
    await superCsrfAgent
      .put(`/api/v1/roles/${coordinatorRole.id}/permissions`)
      .set('X-CSRF-Token', superCsrf)
      .send({
        grants: [
          ...(coordBefore.grants as Array<{ resource: string; action: string; scope: string }>),
          { resource: RESOURCES.USERS, action: ACTIONS.MANAGE, scope: SCOPES.ALL },
        ],
      })
      .expect(200);

    try {
      const { agent: coordAgent, csrf: coordCsrf } = await loginAs('coordinator@school.local');
      const teacherUser = await prisma.user.findUniqueOrThrow({
        where: { email: 'teacher@school.local' },
      });
      await coordAgent
        .put(`/api/v1/roles/users/${teacherUser.id}`)
        .set('X-CSRF-Token', coordCsrf)
        .send({ roleIds: [superRole.id] })
        .expect(403);

      const auditRes = await superAgent
        .get('/api/v1/audit-logs?resource=roles_permissions&page=1&limit=50')
        .expect(200);
      const blockedLogs = (
        auditRes.body.items as Array<{ action: string; status: string }>
      ).filter((l) => l.action === 'PRIVILEGE_ESCALATION_BLOCKED' && l.status === 'DENIED');
      expect(blockedLogs.length).toBeGreaterThanOrEqual(3);
    } finally {
      await superCsrfAgent
        .put(`/api/v1/roles/${coordinatorRole.id}/permissions`)
        .set('X-CSRF-Token', superCsrf)
        .send({ grants: coordBefore.grants })
        .expect(200);
    }
  });

  it('serves /health, /ready, /metrics and /api/v1/health/{live,ready,metrics} with live Postgres & Redis checks', async () => {
    const server = app.getHttpServer();

    const liveRoot = await request(server).get('/health').expect(200);
    expect(liveRoot.body.status).toBe('ok');

    const readyRoot = await request(server).get('/ready').expect(200);
    expect(readyRoot.body).toEqual({ status: 'ready', db: 'up', redis: 'PONG' });

    const apiReady = await request(server).get('/api/v1/health/ready').expect(200);
    expect(apiReady.body).toEqual({ status: 'ready', db: 'up', redis: 'PONG' });

    const metricsRoot = await request(server).get('/metrics').expect(200);
    expect(metricsRoot.headers['content-type']).toContain('text/plain');
    expect(metricsRoot.text).toContain('sms_db_pool_active_connections');
    expect(metricsRoot.text).toContain('sms_bullmq_queue_waiting{queue="notifications"}');
    expect(metricsRoot.text).toContain('sms_reconciliation_exceptions_open');

    const apiMetrics = await request(server).get('/api/v1/health/metrics').expect(200);
    expect(apiMetrics.text).toContain('sms_http_5xx_responses_total');
  });
});
