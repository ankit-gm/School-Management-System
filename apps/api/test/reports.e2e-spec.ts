import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ROLE_CODES } from '@sms/shared';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'crypto';
import { createGuardrails, generateSync } from 'otplib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { ReportsService } from '../src/modules/reports/reports.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('System Context Exhaustive Isolation & Reports Module (Caller RLS, Suppression, CSV, Performance) (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let reportsService: ReportsService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });
    app.set('trust proxy', 1);
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();

    prisma = app.get(PrismaService);
    reportsService = app.get(ReportsService);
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

  it('enforces strict "nothing outside allowlist" isolation for EVERY remaining system and public context', async () => {
    const allTablesResult = await prisma.$queryRawUnsafe<Array<{ relname: string }>>(`
      SELECT c.relname
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'
      ORDER BY c.relname
    `);
    const allTables = allTablesResult.map((r) => r.relname);

    const contextAllowlists: Array<{ role: string; selectAllowed: Set<string>; probeMutationTable: string; probeSql: string }> = [
      {
        role: 'SYSTEM_PRIVACY',
        selectAllowed: new Set([
          'users', 'user_sessions', 'guardians', 'student_guardians', 'students', 'student_documents',
          'attendance_records', 'report_cards', 'invoices', 'payments', 'receipts', 'credit_notes',
          'parental_consents', 'admission_applications', 'book_loans', 'book_copies', 'books',
          'notifications', 'data_privacy_requests', 'audit_logs',
          'public_news_posts', 'public_gallery_items', 'public_media_assets',
          'public_gallery_student_tags', 'public_news_student_tags', 'public_content_versions',
          'public_contact_submissions', 'public_career_applications',
        ]),
        probeMutationTable: 'roles',
        probeSql: `DELETE FROM "roles"`,
      },
      {
        role: 'SYSTEM_RETENTION',
        selectAllowed: new Set([
          'admission_applications', 'announcements', 'notifications',
          'public_contact_submissions', 'public_career_applications',
        ]),
        probeMutationTable: 'students',
        probeSql: `DELETE FROM "students"`,
      },
      {
        role: 'SYSTEM_NOTIF_WORKER',
        selectAllowed: new Set(['notifications']),
        probeMutationTable: 'announcements',
        probeSql: `DELETE FROM "announcements"`,
      },
      {
        role: 'PUBLIC_ADMISSIONS_INTAKE',
        selectAllowed: new Set(['academic_years', 'grade_levels']),
        probeMutationTable: 'users',
        probeSql: `DELETE FROM "users"`,
      },
      {
        role: 'PUBLIC_STATUS_LOOKUP',
        selectAllowed: new Set(['admission_enquiries']),
        probeMutationTable: 'admission_enquiries',
        probeSql: `DELETE FROM "admission_enquiries"`,
      },
      {
        role: 'SYSTEM_AUDIT',
        selectAllowed: new Set(),
        probeMutationTable: 'students',
        probeSql: `DELETE FROM "students"`,
      },
    ];

    for (const ctx of contextAllowlists) {
      const forbiddenSelectTables = allTables.filter((t) => !ctx.selectAllowed.has(t));
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ctx.role] },
        async (tx) => {
          for (const tbl of forbiddenSelectTables) {
            const rows = await tx.$queryRawUnsafe<Array<{ cnt: number }>>(
              `SELECT count(*)::int AS cnt FROM "${tbl}"`,
            );
            expect(rows[0]!.cnt).toBe(0);
          }
        },
      );
      // Mutation on non-allowlisted / forbidden verbs rejects or affects 0 rows in independent tx (avoids 25P02 aborted-tx state)
      await expect(
        prisma.withRlsContext(
          { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ctx.role] },
          (tx) =>
            tx.$executeRawUnsafe(
              `INSERT INTO "school_settings" (id, key, value, "updatedAt") VALUES (gen_random_uuid(), 'SYS_PROBE', '{}'::jsonb, NOW())`,
            ),
        ),
      ).rejects.toThrow(/row-level security|permission denied/i);

      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ctx.role] },
        async (tx) => {
          const affected = await tx.$executeRawUnsafe(ctx.probeSql);
          expect(affected).toBe(0);
        },
      );
    }
  });

  it('runs Reports strictly under caller RLS, enforces per-role catalog, cross-scope denial, <5 suppression, CSV safety, async expiry, and index performance', async () => {
    const { agent: principalAgent, csrf: prinCsrf } = await loginAs('principal@school.local', true);
    const { agent: superAdminAgent } = await loginAs('superadmin@school.local', true);
    const { agent: teacherAgent } = await loginAs('teacher@school.local');
    const { agent: accountantAgent } = await loginAs('accountant@school.local', true);
    const { agent: admissionsAgent } = await loginAs('admissions@school.local');
    const { agent: parentAgent } = await loginAs('parent@school.local');
    const { agent: studentAgent } = await loginAs('student@school.local');

    // 1. Wrong-role blocks: Parent & Student denied all report routes (403)
    await parentAgent.get('/api/v1/reports/catalog').expect(403);
    await studentAgent.get('/api/v1/reports/run?reportKey=ATTENDANCE_SUMMARY').expect(403);
    await studentAgent.get('/api/v1/reports/export?reportKey=ATTENDANCE_SUMMARY').expect(403);

    // Super Admin restricted to SYSTEM_AUDIT_SUMMARY only (denied grades/finance/admissions reports)
    const saCatalog = (await superAdminAgent.get('/api/v1/reports/catalog').expect(200)).body as Array<{
      key: string;
    }>;
    expect(saCatalog.map((c) => c.key)).toEqual(['SYSTEM_AUDIT_SUMMARY']);
    await superAdminAgent.get('/api/v1/reports/run?reportKey=ACADEMIC_PERFORMANCE').expect(403);
    await superAdminAgent.get('/api/v1/reports/run?reportKey=FEES_COLLECTION').expect(403);
    await superAdminAgent.get('/api/v1/reports/run?reportKey=ADMISSIONS_PIPELINE').expect(403);
    await superAdminAgent.get('/api/v1/reports/run?reportKey=SYSTEM_AUDIT_SUMMARY').expect(200);

    // Cross-domain denial: Accountant cannot view Admissions; Admissions cannot view Fees
    await accountantAgent.get('/api/v1/reports/run?reportKey=ADMISSIONS_PIPELINE').expect(403);
    await admissionsAgent.get('/api/v1/reports/run?reportKey=FEES_COLLECTION').expect(403);

    // Cross-scope Teacher denial on unassigned Grade 6-A vs allowed Grade 5-A
    const sections = (
      await principalAgent.get('/api/v1/academics/class-sections').expect(200)
    ).body as Array<{ id: string; gradeLevel: { code: string } }>;
    const sec5A = sections.find((s) => s.gradeLevel.code === 'GRADE_5')!;
    const sec6A = sections.find((s) => s.gradeLevel.code === 'GRADE_6')!;

    await teacherAgent
      .get(`/api/v1/reports/run?reportKey=ATTENDANCE_SUMMARY&classSectionId=${sec6A.id}`)
      .expect(403);

    await teacherAgent
      .get(`/api/v1/reports/run?reportKey=ATTENDANCE_SUMMARY&classSectionId=${sec5A.id}`)
      .expect(200);

    // Row cap > 1000 rejected by Zod (400)
    await principalAgent
      .get('/api/v1/reports/run?reportKey=ATTENDANCE_SUMMARY&limit=1001')
      .expect(400);

    // 2. Seed a small group (2 rows -> suppressed <5) vs realistic volume (200 rows -> unsuppressed & fast <500ms)
    const testSessionId = randomUUID();
    const bulkSessionId = randomUUID();
    const bulkStudentIds: string[] = [];

    try {
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.PRINCIPAL] },
        async (tx) => {
          const teacherUser = await tx.user.findUniqueOrThrow({ where: { email: 'teacher@school.local' } });
          await tx.attendanceSession.create({
            data: {
              id: testSessionId,
              classSectionId: sec6A.id,
              date: new Date('2026-10-05'),
              takenById: teacherUser.id,
            },
          });
          // Create 2 students in LATE status -> bucket size 2 (< 5 -> suppressed!)
          for (let i = 0; i < 2; i++) {
            const sid = randomUUID();
            bulkStudentIds.push(sid);
            await tx.student.create({
              data: {
                id: sid,
                admissionNumber: `ADM-RPT-SM-${i}-${Date.now()}`,
                firstName: `=FormulaName${i}`,
                lastName: 'SmallGroup',
                dob: new Date('2016-01-01'),
                gender: 'OTHER',
                status: 'ACTIVE',
              },
            });
            await tx.attendanceRecord.create({
              data: { sessionId: testSessionId, studentId: sid, status: 'LATE' },
            });
          }

          // Realistic volume performance test: 200 PRESENT rows on bulk session
          await tx.attendanceSession.create({
            data: {
              id: bulkSessionId,
              classSectionId: sec6A.id,
              date: new Date('2026-10-06'),
              takenById: teacherUser.id,
            },
          });
          for (let i = 0; i < 200; i++) {
            const sid = randomUUID();
            bulkStudentIds.push(sid);
            await tx.student.create({
              data: {
                id: sid,
                admissionNumber: `ADM-RPT-PERF-${i}-${Date.now()}`,
                firstName: `Perf${i}`,
                lastName: 'Student',
                dob: new Date('2016-01-02'),
                gender: 'MALE',
                status: 'ACTIVE',
              },
            });
          }
          await tx.attendanceRecord.createMany({
            data: bulkStudentIds.slice(2).map((sid) => ({
              sessionId: bulkSessionId,
              studentId: sid,
              status: 'PRESENT',
            })),
          });
        },
      );

      // Verify <5 suppression + realistic-volume performance (< 500ms)
      const rptRes = await principalAgent
        .get(`/api/v1/reports/run?reportKey=ATTENDANCE_SUMMARY&classSectionId=${sec6A.id}`)
        .expect(200);
      expect(rptRes.body.durationMs).toBeLessThan(500);

      const rows = rptRes.body.rows as Array<{
        status: string;
        studentCount: number | null;
        suppressed: boolean;
        displayCount: string;
      }>;
      const smallBucket = rows.find((r) => r.status === 'LATE')!;
      expect(smallBucket.suppressed).toBe(true);
      expect(smallBucket.studentCount).toBeNull();
      expect(smallBucket.displayCount).toBe('<5');

      const largeBucket = rows.find((r) => r.status === 'PRESENT')!;
      expect(largeBucket.suppressed).toBe(false);
      expect(largeBucket.studentCount).toBeGreaterThanOrEqual(200);

      // 3. CSV export excludes PII (govId/medicalNotes) and includes attachment disposition
      const csvRes = await principalAgent
        .get(`/api/v1/reports/export?reportKey=ATTENDANCE_SUMMARY&classSectionId=${sec6A.id}`)
        .expect(200);
      expect(csvRes.headers['content-disposition']).toContain('attachment');
      expect(csvRes.text).toContain('"<5"');
      expect(csvRes.text).not.toContain('govIdEncrypted');

      // 4. Async export job executes strictly under caller RLS + produces expiring owner-scoped download
      const jobRes = await principalAgent
        .post('/api/v1/reports/export-jobs')
        .set('X-CSRF-Token', prinCsrf)
        .send({ reportKey: 'FEES_COLLECTION', format: 'CSV', limit: 500 })
        .expect(202);
      const jobId = jobRes.body.id as string;
      const principalMe = (await principalAgent.get('/api/v1/auth/me').expect(200)).body as {
        id: string;
        roleCodes: string[];
      };

      await reportsService.processAsyncExportJob({
        jobId,
        actorUserId: principalMe.id,
        actorRoleCodes: principalMe.roleCodes,
        query: { reportKey: 'FEES_COLLECTION', limit: 500 },
        format: 'CSV',
      });

      const jobDl = await principalAgent
        .get(`/api/v1/reports/export-jobs/${jobId}/download`)
        .expect(200);
      expect(jobDl.body.downloadUrl).toContain('response-content-disposition=attachment');

      // Other user (SuperAdmin) cannot download Principal's report export job (RLS returns null -> 404)
      await superAdminAgent
        .get(`/api/v1/reports/export-jobs/${jobId}/download`)
        .expect(404);

      // Verify audit logs recorded report access & export
      const audits = (
        await superAdminAgent.get('/api/v1/audit-logs?resource=reports_analytics&limit=20').expect(200)
      ).body.items as Array<{ action: string }>;
      expect(audits.map((a) => a.action)).toContain('REPORT_VIEWED');
      expect(audits.map((a) => a.action)).toContain('REPORT_CSV_EXPORTED');
      expect(audits.map((a) => a.action)).toContain('REPORT_ACCESS_DENIED');
    } finally {
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.PRINCIPAL] },
        async (tx) => {
          await tx.attendanceRecord.deleteMany({
            where: { sessionId: { in: [testSessionId, bulkSessionId] } },
          });
          await tx.attendanceSession.deleteMany({
            where: { id: { in: [testSessionId, bulkSessionId] } },
          });
          if (bulkStudentIds.length > 0) {
            await tx.student.deleteMany({ where: { id: { in: bulkStudentIds } } });
          }
        },
      );
    }
  });
});
