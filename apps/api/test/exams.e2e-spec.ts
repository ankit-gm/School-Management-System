import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ACTIONS, RESOURCES, ROLE_CODES, SCOPES } from '@sms/shared';
import cookieParser from 'cookie-parser';
import { authenticator } from 'otplib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('Exams, Publication Gating, PDF Report Cards & RLS (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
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

  it('PostgreSQL RLS blocks exam_results and report_cards queries lacking context and hides unpublished exams from parents', async () => {
    // 1. Without session context, sms_app sees 0 rows
    const noCtxResults = await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM exam_results');
    const noCtxCards = await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM report_cards');
    expect(noCtxResults).toHaveLength(0);
    expect(noCtxCards).toHaveLength(0);

    // 2. With PARENT context set at DB level, only published exam results for own child are visible
    const parentUser = await prisma.user.findUniqueOrThrow({
      where: { email: 'parent@school.local' },
    });
    const parentRows = await prisma.withRlsContext(
      { userId: parentUser.id, roleCodes: [ROLE_CODES.PARENT] },
      (tx) =>
        tx.examResult.findMany({
          include: { examSubject: { include: { exam: true } } },
        }),
    );
    expect(parentRows.length).toBeGreaterThan(0);
    expect(parentRows.every((r) => r.examSubject.exam.publishedAt !== null)).toBe(true);
  });

  it('enforces publication gating for Parent and Student while allowing Teacher/Principal draft access', async () => {
    const { agent: principalAgent } = await loginAs('principal@school.local', true);
    const allExamsRes = await principalAgent.get('/api/v1/exams').expect(200);
    const allExams = allExamsRes.body as Array<{ id: string; name: string; publishedAt: string | null }>;

    const publishedExam = allExams.find((e) => e.publishedAt !== null)!;
    const draftExam = allExams.find((e) => e.publishedAt === null)!;
    expect(publishedExam).toBeDefined();
    expect(draftExam).toBeDefined();

    // Teacher sees draft marks for own class 5-A
    const { agent: teacherAgent } = await loginAs('teacher@school.local');
    const teacherDraftRes = await teacherAgent
      .get(`/api/v1/exams/${draftExam.id}/results`)
      .expect(200);
    expect(teacherDraftRes.body).toHaveLength(1);
    expect(Number(teacherDraftRes.body[0].marksObtained)).toBe(79);

    // Parent only sees published exam in /exams, receives [] for draft results, and cannot download draft PDF
    const { agent: parentAgent } = await loginAs('parent@school.local');
    const parentExams = await parentAgent.get('/api/v1/exams').expect(200);
    expect((parentExams.body as Array<{ id: string }>).some((e) => e.id === draftExam.id)).toBe(false);
    expect((parentExams.body as Array<{ id: string }>).some((e) => e.id === publishedExam.id)).toBe(true);

    const parentDraftResults = await parentAgent
      .get(`/api/v1/exams/${draftExam.id}/results`)
      .expect(200);
    expect(parentDraftResults.body).toHaveLength(0);

    const parentStudents = await parentAgent.get('/api/v1/students').expect(200);
    const kabirId = parentStudents.body.items[0].id as string;

    await parentAgent
      .get(`/api/v1/exams/${draftExam.id}/report-cards/${kabirId}/pdf`)
      .expect(404);

    // Parent CAN download published report card PDF
    const pdfRes = await parentAgent
      .get(`/api/v1/exams/${publishedExam.id}/report-cards/${kabirId}/pdf`)
      .expect(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(Buffer.from(pdfRes.body as Uint8Array).toString('utf8')).toContain('%PDF-1.4');

    // Student also only sees published exam and own published results
    const { agent: studentAgent } = await loginAs('student@school.local');
    const studentDraftResults = await studentAgent
      .get(`/api/v1/exams/${draftExam.id}/results`)
      .expect(200);
    expect(studentDraftResults.body).toHaveLength(0);

    const studentPubResults = await studentAgent
      .get(`/api/v1/exams/${publishedExam.id}/results`)
      .expect(200);
    expect(studentPubResults.body).toHaveLength(1);
    expect(Number(studentPubResults.body[0].marksObtained)).toBe(88);
  });

  it('enforces Teacher OWN_CLASSES marks restriction, maxMarks validation, and publish permission', async () => {
    const { agent: principalAgent } = await loginAs('principal@school.local', true);
    const examsRes = await principalAgent.get('/api/v1/exams').expect(200);
    const publishedExam = (
      examsRes.body as Array<{
        id: string;
        publishedAt: string | null;
        subjects: Array<{ id: string; classSection: { gradeLevel: { code: string } } }>;
      }>
    ).find((e) => e.publishedAt !== null)!;

    const subject5A = publishedExam.subjects.find(
      (s) => s.classSection.gradeLevel.code === 'GRADE_5',
    )!;
    const subject6A = publishedExam.subjects.find(
      (s) => s.classSection.gradeLevel.code === 'GRADE_6',
    )!;

    const { agent: teacherAgent, csrf: teacherCsrf } = await loginAs('teacher@school.local');
    const teacherStudents = await teacherAgent.get('/api/v1/students').expect(200);
    const kabirId = teacherStudents.body.items[0].id as string;

    // Cross-class marks entry blocked
    await teacherAgent
      .post('/api/v1/exams/results/bulk')
      .set('X-CSRF-Token', teacherCsrf)
      .send({
        examSubjectId: subject6A.id,
        entries: [{ studentId: kabirId, marksObtained: 80, isAbsent: false }],
      })
      .expect(403);

    // Exceeding maxMarks blocked
    await teacherAgent
      .post('/api/v1/exams/results/bulk')
      .set('X-CSRF-Token', teacherCsrf)
      .send({
        examSubjectId: subject5A.id,
        entries: [{ studentId: kabirId, marksObtained: 105, isAbsent: false }],
      })
      .expect(400);

    // Teacher cannot publish exams
    await teacherAgent
      .post(`/api/v1/exams/${publishedExam.id}/publish`)
      .set('X-CSRF-Token', teacherCsrf)
      .expect(403);
  });

  it('denies SUPER_ADMIN grades access by default and audit-logs explicit break-glass grant', async () => {
    const { agent: superAgent, csrf } = await loginAs('superadmin@school.local', true);
    const { agent: principalAgent } = await loginAs('principal@school.local', true);
    const examsRes = await principalAgent.get('/api/v1/exams').expect(200);
    const examId = examsRes.body[0].id as string;

    // Denied by default
    await superAgent.get(`/api/v1/exams/${examId}/results`).expect(403);

    const rolesRes = await superAgent.get('/api/v1/roles').expect(200);
    const superRole = (rolesRes.body as Array<{ id: string; code: string; grants: unknown[] }>).find(
      (r) => r.code === ROLE_CODES.SUPER_ADMIN,
    )!;
    const originalGrants = superRole.grants;

    await superAgent
      .put(`/api/v1/roles/${superRole.id}/permissions`)
      .set('X-CSRF-Token', csrf)
      .send({
        grants: [
          ...originalGrants,
          { resource: RESOURCES.GRADES, action: ACTIONS.READ, scope: SCOPES.ALL },
        ],
      })
      .expect(200);

    try {
      await superAgent.get(`/api/v1/exams/${examId}/results`).expect(200);

      const auditRes = await superAgent.get('/api/v1/audit-logs?page=1&limit=15').expect(200);
      const actions = (auditRes.body.items as Array<{ action: string }>).map((i) => i.action);
      expect(actions).toContain('SUPER_ADMIN_GRADE_DATA_ACCESS');
    } finally {
      await superAgent
        .put(`/api/v1/roles/${superRole.id}/permissions`)
        .set('X-CSRF-Token', csrf)
        .send({ grants: originalGrants })
        .expect(200);
    }
  });

  it('publishes a newly created exam and immediately exposes report cards to Parent', async () => {
    const { agent: coordAgent, csrf: coordCsrf } = await loginAs('coordinator@school.local');
    const { agent: principalAgent } = await loginAs('principal@school.local', true);

    const allExams = await principalAgent.get('/api/v1/exams').expect(200);
    const termId = allExams.body[0].termId as string;
    const sampleSubject = allExams.body[0].subjects.find(
      (s: { classSection: { gradeLevel: { code: string } } }) =>
        s.classSection.gradeLevel.code === 'GRADE_5',
    );

    const createdRes = await coordAgent
      .post('/api/v1/exams')
      .set('X-CSRF-Token', coordCsrf)
      .send({
        termId,
        name: `Unit Test ${Date.now()}`,
        type: 'UNIT_TEST',
        startDate: '2026-12-15',
        endDate: '2026-12-16',
        subjects: [
          {
            classSectionId: sampleSubject.classSectionId,
            subjectId: sampleSubject.subjectId,
            maxMarks: 50,
            passingMarks: 18,
            examDate: '2026-12-15',
          },
        ],
      })
      .expect(201);

    const newExamId = createdRes.body.id as string;
    const newExamSubjectId = createdRes.body.subjects[0].id as string;

    const { agent: parentAgent } = await loginAs('parent@school.local');
    const parentStudents = await parentAgent.get('/api/v1/students').expect(200);
    const kabirId = parentStudents.body.items[0].id as string;

    const { agent: teacherAgent, csrf: teacherCsrf } = await loginAs('teacher@school.local');
    await teacherAgent
      .post('/api/v1/exams/results/bulk')
      .set('X-CSRF-Token', teacherCsrf)
      .send({
        examSubjectId: newExamSubjectId,
        entries: [{ studentId: kabirId, marksObtained: 46, isAbsent: false }],
      })
      .expect(201);

    // Still hidden from Parent before publish
    const beforePublish = await parentAgent.get(`/api/v1/exams/${newExamId}/report-cards`).expect(200);
    expect(beforePublish.body).toHaveLength(0);

    // Coordinator publishes exam
    await coordAgent
      .post(`/api/v1/exams/${newExamId}/publish`)
      .set('X-CSRF-Token', coordCsrf)
      .expect(201);

    // Now visible to Parent with computed percentage (92%) and grade A+
    const afterPublish = await parentAgent.get(`/api/v1/exams/${newExamId}/report-cards`).expect(200);
    expect(afterPublish.body).toHaveLength(1);
    expect(Number(afterPublish.body[0].percentage)).toBe(92);
    expect(afterPublish.body[0].overallGrade).toBe('A+');

    // Cleanup created test exam
    await prisma.exam.delete({ where: { id: newExamId } });
  });
});
