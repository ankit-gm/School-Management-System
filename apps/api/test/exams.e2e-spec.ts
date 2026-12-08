import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ACTIONS, RESOURCES, ROLE_CODES, SCOPES } from '@sms/shared';
import cookieParser from 'cookie-parser';
import { createGuardrails, generateSync } from 'otplib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('Exams, Publication Gating, Revisions, Break-Glass & RLS (e2e)', () => {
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

    return { agent, csrf };
  }

  it('PostgreSQL RLS blocks exam_results and report_cards queries lacking context and hides unpublished exams from parents', async () => {
    const noCtxResults = await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM exam_results');
    const noCtxCards = await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM report_cards');
    expect(noCtxResults).toHaveLength(0);
    expect(noCtxCards).toHaveLength(0);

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

  it('enforces publication gating and blocks Parent requesting another child PDF', async () => {
    const { agent: principalAgent } = await loginAs('principal@school.local', true);
    const allExamsRes = await principalAgent.get('/api/v1/exams').expect(200);
    const allExams = allExamsRes.body as Array<{ id: string; name: string; publishedAt: string | null }>;

    const publishedExam = allExams.find((e) => e.publishedAt !== null)!;
    const draftExam = allExams.find((e) => e.publishedAt === null)!;

    // Teacher sees draft marks for own class 5-A
    const { agent: teacherAgent } = await loginAs('teacher@school.local');
    const teacherDraftRes = await teacherAgent
      .get(`/api/v1/exams/${draftExam.id}/results`)
      .expect(200);
    expect(teacherDraftRes.body).toHaveLength(1);
    expect(Number(teacherDraftRes.body[0].marksObtained)).toBe(79);

    // Parent only sees published exam, receives [] for draft, and cannot download draft PDF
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

    // Parent CAN download own child's published PDF (PDFKit + Noto Sans)
    const pdfRes = await parentAgent
      .get(`/api/v1/exams/${publishedExam.id}/report-cards/${kabirId}/pdf`)
      .expect(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(Buffer.from(pdfRes.body as Uint8Array).toString('latin1')).toContain('%PDF-1.');

    // Negative test: Parent requesting ANOTHER child's (ADM-2026-002) report card PDF is denied (404)
    const allStudents = await principalAgent.get('/api/v1/students').expect(200);
    const diyaId = (
      allStudents.body.items as Array<{ id: string; admissionNumber: string }>
    ).find((s) => s.admissionNumber === 'ADM-2026-002')!.id;

    await parentAgent
      .get(`/api/v1/exams/${publishedExam.id}/report-cards/${diyaId}/pdf`)
      .expect(404);
  });

  it('blocks Teacher from entering marks for an unassigned subject in their own class and locks marks after publish', async () => {
    const { agent: principalAgent } = await loginAs('principal@school.local', true);
    const examsRes = await principalAgent.get('/api/v1/exams').expect(200);
    const exams = examsRes.body as Array<{
      id: string;
      publishedAt: string | null;
      subjects: Array<{
        id: string;
        subject: { code: string };
        classSection: { gradeLevel: { code: string } };
      }>;
    }>;

    const publishedExam = exams.find((e) => e.publishedAt !== null)!;
    const draftExam = exams.find((e) => e.publishedAt === null)!;

    const pubSubject5ASci = publishedExam.subjects.find(
      (s) => s.classSection.gradeLevel.code === 'GRADE_5' && s.subject.code === 'SCI',
    )!;
    const draftSubject5AMath = draftExam.subjects.find(
      (s) => s.classSection.gradeLevel.code === 'GRADE_5' && s.subject.code === 'MATH',
    )!;
    const draftSubject5ASci = draftExam.subjects.find(
      (s) => s.classSection.gradeLevel.code === 'GRADE_5' && s.subject.code === 'SCI',
    )!;

    const { agent: teacherAgent, csrf: teacherCsrf } = await loginAs('teacher@school.local');
    const teacherStudents = await teacherAgent.get('/api/v1/students').expect(200);
    const kabirId = teacherStudents.body.items[0].id as string;

    // Negative test: Teacher 1 is homeroom of 5-A, but NOT assigned to MATH in 5-A -> 403 Forbidden
    await teacherAgent
      .post('/api/v1/exams/results/bulk')
      .set('X-CSRF-Token', teacherCsrf)
      .send({
        examSubjectId: draftSubject5AMath.id,
        entries: [{ studentId: kabirId, marksObtained: 80, status: 'GRADED' }],
      })
      .expect(403);

    // Published exam marks are locked against bulk overwrite -> 403 Forbidden
    await teacherAgent
      .post('/api/v1/exams/results/bulk')
      .set('X-CSRF-Token', teacherCsrf)
      .send({
        examSubjectId: pubSubject5ASci.id,
        entries: [{ studentId: kabirId, marksObtained: 99, status: 'GRADED' }],
      })
      .expect(403);

    // Exceeding maxMarks blocked on draft exam
    await teacherAgent
      .post('/api/v1/exams/results/bulk')
      .set('X-CSRF-Token', teacherCsrf)
      .send({
        examSubjectId: draftSubject5ASci.id,
        entries: [{ studentId: kabirId, marksObtained: 105, status: 'GRADED' }],
      })
      .expect(400);
  });

  it('supports audited revision of locked published marks with old/new values and reason', async () => {
    const { agent: coordAgent, csrf: coordCsrf } = await loginAs('coordinator@school.local');
    const { agent: teacherAgent, csrf: teacherCsrf } = await loginAs('teacher@school.local');
    const { agent: superAgent } = await loginAs('superadmin@school.local', true);

    const examsRes = await coordAgent.get('/api/v1/exams').expect(200);
    const publishedExam = (
      examsRes.body as Array<{ id: string; publishedAt: string | null }>
    ).find((e) => e.publishedAt !== null)!;

    const resultsRes = await coordAgent.get(`/api/v1/exams/${publishedExam.id}/results`).expect(200);
    const kabirResult = (
      resultsRes.body as Array<{
        id: string;
        marksObtained: string;
        student: { admissionNumber: string };
      }>
    ).find((r) => r.student.admissionNumber === 'ADM-2026-001')!;

    // Teacher cannot revise published marks
    await teacherAgent
      .post(`/api/v1/exams/results/${kabirResult.id}/revise`)
      .set('X-CSRF-Token', teacherCsrf)
      .send({ marksObtained: 95, status: 'GRADED', reason: 'Attempted unauthorized change' })
      .expect(403);

    // Coordinator revises with mandatory reason -> updates marks + report card + audit log
    try {
      await coordAgent
        .post(`/api/v1/exams/results/${kabirResult.id}/revise`)
        .set('X-CSRF-Token', coordCsrf)
        .send({
          marksObtained: 91.5,
          status: 'GRADED',
          teacherRemarks: 'Re-evaluation approved',
          reason: 'Answer sheet re-totaling added 3.5 marks',
        })
        .expect(201);

      const cardsAfter = await coordAgent
        .get(`/api/v1/exams/${publishedExam.id}/report-cards`)
        .expect(200);
      const kabirCard = (
        cardsAfter.body as Array<{
          totalMarks: string;
          overallGrade: string;
          student: { admissionNumber: string };
        }>
      ).find((c) => c.student.admissionNumber === 'ADM-2026-001')!;
      expect(Number(kabirCard.totalMarks)).toBe(91.5);
      expect(kabirCard.overallGrade).toBe('A+');

      const auditRes = await superAgent
        .get(`/api/v1/audit-logs?resource=${RESOURCES.GRADES}&page=1&limit=50`)
        .expect(200);
      const revLog = (
        auditRes.body.items as Array<{
          action: string;
          metadata: { reason?: string; oldValue?: { marksObtained: number }; newValue?: { marksObtained: number } };
        }>
      ).find((l) => l.action === 'EXAM_RESULT_REVISED');
      expect(revLog).toBeDefined();
      expect(revLog!.metadata.reason).toBe('Answer sheet re-totaling added 3.5 marks');
      expect(revLog!.metadata.oldValue?.marksObtained).toBe(88);
      expect(revLog!.metadata.newValue?.marksObtained).toBe(91.5);
    } finally {
      // Restore original seeded value
      await coordAgent
        .post(`/api/v1/exams/results/${kabirResult.id}/revise`)
        .set('X-CSRF-Token', coordCsrf)
        .send({
          marksObtained: 88,
          status: 'GRADED',
          teacherRemarks: 'Strong lab work and conceptual clarity.',
          reason: 'Restore demo baseline after test',
        })
        .expect(201);
    }
  });

  it('requires break-glass justification for SUPER_ADMIN grade access and logs it in audit_logs', async () => {
    const { agent: superAgent, csrf } = await loginAs('superadmin@school.local', true);
    const { agent: principalAgent } = await loginAs('principal@school.local', true);
    const examsRes = await principalAgent.get('/api/v1/exams').expect(200);
    const examId = examsRes.body[0].id as string;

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
      // Missing justification -> 400 Bad Request
      await superAgent.get(`/api/v1/exams/${examId}/results`).expect(400);

      // Query-string justification is NOT accepted (prevents proxy/access log leakage)
      await superAgent
        .get(`/api/v1/exams/${examId}/results?justification=Ticket+SEC-402+query+leak+attempt`)
        .expect(400);

      // Valid break-glass justification via header -> 200 OK + stored in audit_logs
      const justificationText = 'Ticket SEC-402: investigating reported grade sync anomaly';
      await superAgent
        .get(`/api/v1/exams/${examId}/results`)
        .set('X-Break-Glass-Justification', justificationText)
        .expect(200);

      const auditRes = await superAgent.get('/api/v1/audit-logs?page=1&limit=15').expect(200);
      const breakGlassLog = (
        auditRes.body.items as Array<{ action: string; metadata?: { justification?: string } }>
      ).find((i) => i.action === 'SUPER_ADMIN_GRADE_DATA_ACCESS');
      expect(breakGlassLog).toBeDefined();
      expect(breakGlassLog!.metadata?.justification).toBe(justificationText);
    } finally {
      await superAgent
        .put(`/api/v1/roles/${superRole.id}/permissions`)
        .set('X-CSRF-Token', csrf)
        .send({ grants: originalGrants })
        .expect(200);
    }
  });

  it('supports Decimal marks, EXEMPT/ABSENT/0-GRADED distinction, and configurable grade boundaries', async () => {
    const { agent: coordAgent, csrf: coordCsrf } = await loginAs('coordinator@school.local');
    const { agent: principalAgent } = await loginAs('principal@school.local', true);

    const allExams = await principalAgent.get('/api/v1/exams').expect(200);
    const termId = allExams.body[0].termId as string;
    const subjSci5A = allExams.body[0].subjects.find(
      (s: { classSection: { gradeLevel: { code: string } }; subject: { code: string } }) =>
        s.classSection.gradeLevel.code === 'GRADE_5' && s.subject.code === 'SCI',
    );
    const subjMath5A = (
      await prisma.subject.findUniqueOrThrow({ where: { code: 'MATH' } })
    ).id;

    // Configure custom grade boundaries (85+ = A+)
    await coordAgent
      .put('/api/v1/exams/grade-scale')
      .set('X-CSRF-Token', coordCsrf)
      .send({
        name: 'Default School Scale',
        boundaries: [
          { minPercentage: 85, grade: 'A+' },
          { minPercentage: 70, grade: 'A' },
          { minPercentage: 35, grade: 'P' },
          { minPercentage: 0, grade: 'F' },
        ],
      })
      .expect(200);

    const createdRes = await coordAgent
      .post('/api/v1/exams')
      .set('X-CSRF-Token', coordCsrf)
      .send({
        termId,
        name: `Decimal & Exempt Test ${Date.now()}`,
        type: 'UNIT_TEST',
        startDate: '2026-12-15',
        endDate: '2026-12-16',
        subjects: [
          {
            classSectionId: subjSci5A.classSectionId,
            subjectId: subjSci5A.subjectId,
            maxMarks: 50,
            passingMarks: 18,
            examDate: '2026-12-15',
          },
          {
            classSectionId: subjSci5A.classSectionId,
            subjectId: subjMath5A,
            maxMarks: 50,
            passingMarks: 18,
            examDate: '2026-12-16',
          },
        ],
      })
      .expect(201);

    const newExamId = createdRes.body.id as string;
    const sciPaperId = createdRes.body.subjects[0].id as string;
    const mathPaperId = createdRes.body.subjects[1].id as string;

    const { agent: parentAgent } = await loginAs('parent@school.local');
    const parentStudents = await parentAgent.get('/api/v1/students').expect(200);
    const kabirId = parentStudents.body.items[0].id as string;

    try {
      // Teacher 1 enters Decimal mark 43.5/50 (87%) on Science
      const { agent: teacher1, csrf: t1Csrf } = await loginAs('teacher@school.local');
      await teacher1
        .post('/api/v1/exams/results/bulk')
        .set('X-CSRF-Token', t1Csrf)
        .send({
          examSubjectId: sciPaperId,
          entries: [{ studentId: kabirId, marksObtained: 43.5, status: 'GRADED' }],
        })
        .expect(201);

      // Teacher 2 marks EXEMPT on Math (excluded from maxTotalMarks denominator)
      const { agent: teacher2, csrf: t2Csrf } = await loginAs('teacher2@school.local');
      await teacher2
        .post('/api/v1/exams/results/bulk')
        .set('X-CSRF-Token', t2Csrf)
        .send({
          examSubjectId: mathPaperId,
          entries: [{ studentId: kabirId, marksObtained: 0, status: 'EXEMPT' }],
        })
        .expect(201);

      await coordAgent
        .post(`/api/v1/exams/${newExamId}/publish`)
        .set('X-CSRF-Token', coordCsrf)
        .expect(201);

      const cards = await parentAgent.get(`/api/v1/exams/${newExamId}/report-cards`).expect(200);
      expect(cards.body).toHaveLength(1);
      // 43.5 out of 50 (EXEMPT Math excluded) = 87.00% -> A+ under custom boundary (85+)
      expect(Number(cards.body[0].totalMarks)).toBe(43.5);
      expect(Number(cards.body[0].maxTotalMarks)).toBe(50);
      expect(Number(cards.body[0].percentage)).toBe(87);
      expect(cards.body[0].overallGrade).toBe('A+');

      // Snapshot test: changing GradeScale AFTER publish does NOT alter published report card,
      // AND revising marks on that exam still uses the exam's snapshotted grade scale!
      await coordAgent
        .put('/api/v1/exams/grade-scale')
        .set('X-CSRF-Token', coordCsrf)
        .send({
          name: 'Default School Scale',
          boundaries: [
            { minPercentage: 95, grade: 'S' },
            { minPercentage: 0, grade: 'P' },
          ],
        })
        .expect(200);

      const cardsAfterScaleEdit = await parentAgent
        .get(`/api/v1/exams/${newExamId}/report-cards`)
        .expect(200);
      expect(cardsAfterScaleEdit.body[0].overallGrade).toBe('A+');

      const resultsForExam = await coordAgent
        .get(`/api/v1/exams/${newExamId}/results`)
        .expect(200);
      const sciResultId = (
        resultsForExam.body as Array<{ id: string; status: string }>
      ).find((r) => r.status === 'GRADED')!.id;

      // Revising 43.5 -> 44.0 (88%) uses snapshotted boundary (85+ = A+), NOT new scale (P)
      await coordAgent
        .post(`/api/v1/exams/results/${sciResultId}/revise`)
        .set('X-CSRF-Token', coordCsrf)
        .send({
          marksObtained: 44,
          status: 'GRADED',
          reason: 'Verify grade scale snapshot on published revision',
        })
        .expect(201);

      const cardsAfterRevision = await parentAgent
        .get(`/api/v1/exams/${newExamId}/report-cards`)
        .expect(200);
      expect(cardsAfterRevision.body[0].overallGrade).toBe('A+');
    } finally {
      await prisma.exam.delete({ where: { id: newExamId } });
      await coordAgent
        .put('/api/v1/exams/grade-scale')
        .set('X-CSRF-Token', coordCsrf)
        .send({
          name: 'Default School Scale',
          boundaries: [
            { minPercentage: 90, grade: 'A+' },
            { minPercentage: 80, grade: 'A' },
            { minPercentage: 70, grade: 'B+' },
            { minPercentage: 60, grade: 'B' },
            { minPercentage: 50, grade: 'C' },
            { minPercentage: 35, grade: 'D' },
            { minPercentage: 0, grade: 'F' },
          ],
        })
        .expect(200);
    }
  });
});
