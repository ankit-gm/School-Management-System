import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ROLE_CODES } from '@sms/shared';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'crypto';
import { createGuardrails, generateSync } from 'otplib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { RedisService } from '../src/common/redis/redis.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('Privacy (Grace Period, Dual Approval, Legal Hold, Single-Use Exports, Retention) & Library (Unique Invoicing, Maker-Checker Waivers, Concurrency) (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let redis: RedisService;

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
    redis = app.get(RedisService);
  });

  async function clearPrivacyRateKeys() {
    const keys = [
      ...(await redis.getClient().keys('privacy:dsar-rate:*')),
      ...(await redis.getClient().keys('throttle:*')),
    ];
    if (keys.length > 0) await redis.getClient().del(...keys);
  }

  afterAll(async () => {
    await clearPrivacyRateKeys();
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

  it('enforces DSAR single-use export, unlinked-child block, rate limiting, legal hold, grace period, second approver, anonymisation manifest, and confirmed retention', async () => {
    await clearPrivacyRateKeys();
    const { agent: parentAgent, csrf: parentCsrf } = await loginAs('parent@school.local');
    const { agent: principalAgent, csrf: prinCsrf } = await loginAs('principal@school.local', true);
    const { agent: accountantAgent, csrf: accCsrf } = await loginAs('accountant@school.local', true);
    const { agent: superAdminAgent, csrf: saCsrf } = await loginAs('superadmin@school.local', true);

    const tempEmail = `dsar.hard.${Date.now()}@school.local`;
    const tempUserId = randomUUID();
    const tempStudentId = randomUUID();
    const passwordHash = await argon2.hash('TempPass!2026', { type: argon2.argon2id });

    const studentRole = await prisma.role.findUniqueOrThrow({ where: { code: ROLE_CODES.STUDENT } });
    const year = await prisma.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const feeStruct = await prisma.feeStructure.findFirstOrThrow({ where: { deletedAt: null } });
    const grade = await prisma.gradeLevel.findFirstOrThrow({ where: { deletedAt: null } });

    await prisma.user.create({
      data: {
        id: tempUserId,
        email: tempEmail,
        passwordHash,
        firstName: 'Kavya',
        lastName: 'HoldTest',
        status: 'ACTIVE',
        userRoles: { create: [{ roleId: studentRole.id }] },
      },
    });

    await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.PRINCIPAL] },
      async (tx) => {
        await tx.student.create({
          data: {
            id: tempStudentId,
            userId: tempUserId,
            admissionNumber: `ADM-HOLD-${Date.now()}`,
            firstName: 'Kavya',
            lastName: 'HoldTest',
            dob: new Date('2015-03-14'),
            gender: 'FEMALE',
            healthAlert: 'Asthma Inhaler',
            status: 'ACTIVE',
          },
        });
      },
    );

    const invRes = await accountantAgent
      .post('/api/v1/fees/invoices')
      .set('X-CSRF-Token', accCsrf)
      .send({
        studentId: tempStudentId,
        feeStructureId: feeStruct.id,
        dueDate: '2026-12-31',
      })
      .expect(201);
    const invId = invRes.body.id as string;

    await accountantAgent
      .post(`/api/v1/fees/invoices/${invId}/payments/manual`)
      .set('X-CSRF-Token', accCsrf)
      .send({
        amount: Number(invRes.body.totalAmount),
        method: 'CASH',
        idempotencyKey: `dsar-pay-${Date.now()}`,
      })
      .expect(201);

    const rejectedAppId = randomUUID();
    await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.ADMISSIONS] },
      async (tx) => {
        await tx.admissionApplication.create({
          data: {
            id: rejectedAppId,
            applicationNumber: `APP-OLD-${Date.now()}`,
            academicYearId: year.id,
            targetGradeId: grade.id,
            applicantFirstName: 'Old',
            applicantLastName: 'Rejected',
            dob: new Date('2016-01-01'),
            gender: 'MALE',
            guardianFirstName: 'G',
            guardianLastName: 'One',
            guardianPhone: '+91-9900011223',
            guardianRelationship: 'FATHER',
            dedupKey: `dedup-old-${Date.now()}`,
            status: 'REJECTED',
            updatedAt: new Date(Date.now() - 120 * 86_400_000),
          },
        });
      },
    );

    try {
      // 1. Guardian cannot request EXPORT/ERASURE or consent withdrawal for an unlinked child (403)
      await parentAgent
        .post('/api/v1/privacy/dsar')
        .set('X-CSRF-Token', parentCsrf)
        .send({ type: 'EXPORT', targetStudentId: tempStudentId, reason: 'Unlinked child attempt' })
        .expect(403);

      await parentAgent
        .post('/api/v1/privacy/consents/withdraw')
        .set('X-CSRF-Token', parentCsrf)
        .send({
          studentId: tempStudentId,
          purpose: 'MEDIA_COMMUNICATION',
          reason: 'Unlinked child consent withdrawal attempt',
        })
        .expect(403);

      // 2. Single-use export containing strictly linked child data
      const myStudents = (await parentAgent.get('/api/v1/students').expect(200)).body as {
        items: Array<{ id: string }>;
      };
      const linkedChildId = myStudents.items[0]!.id;

      const exportDsar = await parentAgent
        .post('/api/v1/privacy/dsar')
        .set('X-CSRF-Token', parentCsrf)
        .send({ type: 'EXPORT', targetStudentId: linkedChildId, reason: 'DPDP export verification' })
        .expect(201);
      const exportId = exportDsar.body.id as string;

      await parentAgent
        .post(`/api/v1/privacy/dsar/${exportId}/verify-identity`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ password: 'DemoPass!2026' })
        .expect(200);

      await principalAgent
        .post(`/api/v1/privacy/dsar/${exportId}/execute`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ decision: 'COMPLETE' })
        .expect(200);

      // First download succeeds and returns strictly subject's own student data
      const dl1 = await parentAgent
        .get(`/api/v1/privacy/dsar/${exportId}/export-download`)
        .expect(200);
      expect(dl1.body.singleUseConsumed).toBe(true);
      expect(dl1.body.exportBundle.subjectStudentId).toBe(linkedChildId);
      expect(dl1.body.exportBundle.student.id).toBe(linkedChildId);

      // Second download of same single-use export is blocked (400)
      await parentAgent
        .get(`/api/v1/privacy/dsar/${exportId}/export-download`)
        .expect(400);

      // 3. DSAR Rate limiting on repeated requests (> 5 in window returns 429)
      let hitDsarRateLimit = false;
      for (let i = 0; i < 6; i++) {
        const r = await parentAgent
          .post('/api/v1/privacy/dsar')
          .set('X-CSRF-Token', parentCsrf)
          .send({ type: 'EXPORT', targetStudentId: linkedChildId, reason: `Rate check ${i}` });
        if (r.status === 429) {
          hitDsarRateLimit = true;
          break;
        }
      }
      expect(hitDsarRateLimit).toBe(true);

      // 4. Legal Hold -> Grace Period -> Second Approver -> Anonymisation Manifest
      const tempAgent = request.agent(app.getHttpServer());
      const tCsrf = (await tempAgent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken as string;
      await tempAgent
        .post('/api/v1/auth/login')
        .set('X-CSRF-Token', tCsrf)
        .send({ email: tempEmail, password: 'TempPass!2026' })
        .expect(200);

      const eraseDsar = await tempAgent
        .post('/api/v1/privacy/dsar')
        .set('X-CSRF-Token', tCsrf)
        .send({
          type: 'ERASURE',
          targetStudentId: tempStudentId,
          reason: 'Transferring out of school, requesting full DPDP erasure',
        })
        .expect(201);
      const eraseId = eraseDsar.body.id as string;

      await tempAgent
        .post(`/api/v1/privacy/dsar/${eraseId}/verify-identity`)
        .set('X-CSRF-Token', tCsrf)
        .send({ password: 'TempPass!2026' })
        .expect(200);

      // Activate legal hold on student -> blocks APPROVE_ERASURE (409)
      await principalAgent
        .post(`/api/v1/privacy/students/${tempStudentId}/legal-hold`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ legalHold: true, legalHoldReason: 'Ongoing fee dispute audit' })
        .expect(200);

      await principalAgent
        .post(`/api/v1/privacy/dsar/${eraseId}/execute`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ decision: 'APPROVE_ERASURE' })
        .expect(409);

      // Clear legal hold -> Principal starts grace period
      await principalAgent
        .post(`/api/v1/privacy/students/${tempStudentId}/legal-hold`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ legalHold: false })
        .expect(200);

      const graceRes = await principalAgent
        .post(`/api/v1/privacy/dsar/${eraseId}/execute`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ decision: 'APPROVE_ERASURE' })
        .expect(200);
      expect(graceRes.body.request.status).toBe('GRACE_PERIOD');

      // Second approver cannot execute BEFORE grace period elapses (409)
      await superAdminAgent
        .post(`/api/v1/privacy/dsar/${eraseId}/execute`)
        .set('X-CSRF-Token', saCsrf)
        .send({ decision: 'COMPLETE' })
        .expect(409);

      // Advance scheduledFor to elapsed in test DB
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.SUPER_ADMIN] },
        (tx) =>
          tx.dataPrivacyRequest.update({
            where: { id: eraseId },
            data: { scheduledFor: new Date(Date.now() - 60_000) },
          }),
      );

      // First approver (Principal) CANNOT act as second approver -> 403
      await principalAgent
        .post(`/api/v1/privacy/dsar/${eraseId}/execute`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ decision: 'COMPLETE' })
        .expect(403);

      // Distinct second approver (Super Admin) completes anonymization and records manifest
      const execErase = await superAdminAgent
        .post(`/api/v1/privacy/dsar/${eraseId}/execute`)
        .set('X-CSRF-Token', saCsrf)
        .send({ decision: 'COMPLETE' })
        .expect(200);
      expect(execErase.body.request.status).toBe('COMPLETED');
      expect(execErase.body.request.anonymisationManifest.counts.scrubbedStudents).toBe(1);
      expect(execErase.body.request.anonymisationManifest.counts.scrubbedUsers).toBe(1);
      expect(execErase.body.request.retentionExceptions.preservedInvoices).toBeGreaterThanOrEqual(1);
      expect(execErase.body.request.retentionExceptions.preservedReceipts).toBeGreaterThanOrEqual(1);

      // 5. Retention defaults to dryRun=true; { dryRun: false } without confirmExecution=true is blocked (400)
      const defaultDry = await superAdminAgent
        .post('/api/v1/privacy/retention/run')
        .set('X-CSRF-Token', saCsrf)
        .send({})
        .expect(200);
      expect(defaultDry.body.dryRun).toBe(true);
      expect(defaultDry.body.deletedApplications).toBeGreaterThanOrEqual(1);

      await superAdminAgent
        .post('/api/v1/privacy/retention/run')
        .set('X-CSRF-Token', saCsrf)
        .send({ dryRun: false })
        .expect(400);

      const confirmedRun = await superAdminAgent
        .post('/api/v1/privacy/retention/run')
        .set('X-CSRF-Token', saCsrf)
        .send({ dryRun: false, confirmExecution: true, rejectedApplicationDays: 90 })
        .expect(200);
      expect(confirmedRun.body.dryRun).toBe(false);
      expect(confirmedRun.body.approvedByEmail).toBe('superadmin@school.local');
      expect(confirmedRun.body.deletedApplications).toBeGreaterThanOrEqual(1);
    } finally {
      await clearPrivacyRateKeys();
      await prisma.withRlsContext(
        {
          userId: '00000000-0000-0000-0000-000000000000',
          roleCodes: [ROLE_CODES.PRINCIPAL, 'SYSTEM_RETENTION'],
        },
        async (tx) => {
          await tx.admissionApplication.deleteMany({ where: { id: rejectedAppId } });
        },
      );
    }
  });

  it('enforces Library concurrent last-copy checkout lock, double-invoicing uniqueness, and Maker-Checker fine waivers', async () => {
    const { agent: librarianAgent, csrf: libCsrf } = await loginAs('librarian@school.local');
    const { agent: teacherAgent } = await loginAs('teacher@school.local');
    const { agent: parentAgent } = await loginAs('parent@school.local');
    const { agent: studentAgent } = await loginAs('student@school.local');
    const { agent: accountantAgent, csrf: accCsrf } = await loginAs('accountant@school.local', true);

    const bookRes = await librarianAgent
      .post('/api/v1/library/books')
      .set('X-CSRF-Token', libCsrf)
      .send({ title: 'Concurrent Book Test', author: 'L. Lamport' })
      .expect(201);
    const bookId = bookRes.body.id as string;

    const copyRes = await librarianAgent
      .post('/api/v1/library/copies')
      .set('X-CSRF-Token', libCsrf)
      .send({ bookId, barcode: `BC-CONC-${Date.now()}`, condition: 'NEW' })
      .expect(201);
    const copyId = copyRes.body.id as string;

    const studentMe = (await studentAgent.get('/api/v1/auth/me').expect(200)).body as { id: string };
    const teacherMe = (await teacherAgent.get('/api/v1/auth/me').expect(200)).body as { id: string };

    // 1. Concurrent last-copy checkout race test: strictly ONE 201 and ONE 409
    const [checkoutA, checkoutB] = await Promise.all([
      librarianAgent
        .post('/api/v1/library/loans')
        .set('X-CSRF-Token', libCsrf)
        .send({ bookCopyId: copyId, borrowerUserId: studentMe.id, dueDays: 14 }),
      librarianAgent
        .post('/api/v1/library/loans')
        .set('X-CSRF-Token', libCsrf)
        .send({ bookCopyId: copyId, borrowerUserId: teacherMe.id, dueDays: 14 }),
    ]);

    const statuses = [checkoutA.status, checkoutB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const winnerLoan = (checkoutA.status === 201 ? checkoutA.body : checkoutB.body) as {
      id: string;
      borrowerUserId: string;
    };

    // Ensure loan borrower is student for subsequent fine-invoicing / parent visibility
    if (winnerLoan.borrowerUserId !== studentMe.id) {
      await librarianAgent
        .post(`/api/v1/library/loans/${winnerLoan.id}/return`)
        .set('X-CSRF-Token', libCsrf)
        .send({ condition: 'GOOD' })
        .expect(200);
    }

    const stuLoanRes =
      winnerLoan.borrowerUserId === studentMe.id
        ? { body: winnerLoan }
        : await librarianAgent
            .post('/api/v1/library/loans')
            .set('X-CSRF-Token', libCsrf)
            .send({ bookCopyId: copyId, borrowerUserId: studentMe.id, dueDays: 14 })
            .expect(201);

    const loanId = stuLoanRes.body.id as string;
    const parentLoans = (await parentAgent.get('/api/v1/library/loans').expect(200)).body as Array<{
      id: string;
    }>;
    expect(parentLoans.some((l) => l.id === loanId)).toBe(true);

    // 2. Return copy with damaged fine -> direct zeroing blocked (400) -> concurrent double-invoicing test
    const retRes = await librarianAgent
      .post(`/api/v1/library/loans/${loanId}/return`)
      .set('X-CSRF-Token', libCsrf)
      .send({ condition: 'DAMAGED', fineAmount: 200, reason: 'Water damaged pages' })
      .expect(200);
    const fineId = retRes.body.fine.id as string;

    await librarianAgent
      .patch(`/api/v1/library/fines/${fineId}`)
      .set('X-CSRF-Token', libCsrf)
      .send({ amount: 0, reason: 'Try direct zeroing bypass' })
      .expect(400);

    // Concurrent double-invoice race test -> DB unique constraint + atomic updateMany guarantee strictly 1 Invoice!
    const [invA, invB] = await Promise.all([
      librarianAgent
        .post(`/api/v1/library/fines/${fineId}/invoice`)
        .set('X-CSRF-Token', libCsrf)
        .send({ dueDate: '2026-12-31' }),
      librarianAgent
        .post(`/api/v1/library/fines/${fineId}/invoice`)
        .set('X-CSRF-Token', libCsrf)
        .send({ dueDate: '2026-12-31' }),
    ]);
    expect([invA.status, invB.status].sort((a, b) => a - b)).toEqual([201, 409]);

    // 3. Waiver routed strictly through Fees Maker-Checker (FeeAdjustmentRequest)
    const waiveReqRes = await librarianAgent
      .post(`/api/v1/library/fines/${fineId}/waive-request`)
      .set('X-CSRF-Token', libCsrf)
      .send({ reason: 'Student submitted replacement copy verified by library' })
      .expect(201);
    const adjId = waiveReqRes.body.adjustmentRequest.id as string;
    expect(waiveReqRes.body.adjustmentRequest.status).toBe('PENDING');

    // Librarian lacks invoices_payments:manage/approve -> 403
    await librarianAgent
      .post(`/api/v1/fees/adjustments/${adjId}/decide`)
      .set('X-CSRF-Token', libCsrf)
      .send({ decision: 'APPROVE' })
      .expect(403);

    // Accountant (distinct checker) approves -> CreditNote issued & LibraryFine marked WAIVED
    const decided = await accountantAgent
      .post(`/api/v1/fees/adjustments/${adjId}/decide`)
      .set('X-CSRF-Token', accCsrf)
      .send({ decision: 'APPROVE', decisionNotes: 'Verified replacement receipt' })
      .expect(200);
    expect(decided.body.creditNote.creditNoteNumber).toMatch(/^CN-FY/);

    const finesList = (await librarianAgent.get('/api/v1/library/fines').expect(200)).body as Array<{
      id: string;
      status: string;
      waivedReason: string | null;
    }>;
    const waivedFine = finesList.find((f) => f.id === fineId)!;
    expect(waivedFine.status).toBe('WAIVED');
    expect(waivedFine.waivedReason).toContain('replacement copy');

    // Cleanup non-immutable test catalog records
    await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.LIBRARIAN] },
      async (tx) => {
        await tx.libraryFine.deleteMany({ where: { id: fineId } });
        await tx.bookLoan.deleteMany({ where: { id: winnerLoan.id } });
        if (loanId !== winnerLoan.id) {
          await tx.bookLoan.deleteMany({ where: { id: loanId } });
        }
        await tx.bookCopy.deleteMany({ where: { id: copyId } });
        await tx.book.deleteMany({ where: { id: bookId } });
      },
    );
  });
});
