import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ROLE_CODES } from '@sms/shared';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'crypto';
import { authenticator } from 'otplib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('Privacy (DPDP DSAR, Consent Withdrawal & Retention) & Library (Fee-Routed Fines) (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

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

  it('PostgreSQL FORCE RLS denies Privacy & Library tables without session context and under SYSTEM_WEBHOOK', async () => {
    for (const tbl of [
      'data_privacy_requests',
      'books',
      'book_copies',
      'book_loans',
      'library_fines',
    ]) {
      expect(await prisma.$queryRawUnsafe<unknown[]>(`SELECT id FROM "${tbl}"`)).toHaveLength(0);
    }

    await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_WEBHOOK'] },
      async (tx) => {
        expect(await tx.dataPrivacyRequest.findMany()).toHaveLength(0);
        expect(await tx.book.findMany()).toHaveLength(0);
        expect(await tx.bookCopy.findMany()).toHaveLength(0);
        expect(await tx.bookLoan.findMany()).toHaveLength(0);
        expect(await tx.libraryFine.findMany()).toHaveLength(0);
      },
    );
  });

  it('enforces DSAR identity check, signed export attachment URL, anonymization keeping statutory invoices/receipts/audits, consent withdrawal, and retention cleanup', async () => {
    const { agent: parentAgent, csrf: parentCsrf } = await loginAs('parent@school.local');
    const { agent: principalAgent, csrf: prinCsrf } = await loginAs('principal@school.local', true);
    const { agent: accountantAgent, csrf: accCsrf } = await loginAs('accountant@school.local', true);
    const { agent: superAdminAgent, csrf: saCsrf } = await loginAs('superadmin@school.local', true);

    // Create disposable temporary student + user + invoice + receipt + rejected application to verify anonymization & retention safely
    const tempEmail = `dsar.temp.${Date.now()}@school.local`;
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
        firstName: 'Asha',
        lastName: 'Disposable',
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
            admissionNumber: `ADM-DSAR-${Date.now()}`,
            firstName: 'Asha',
            lastName: 'Disposable',
            dob: new Date('2015-03-14'),
            gender: 'FEMALE',
            healthAlert: 'Peanut Allergy',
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

    // Rejected old application for retention test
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
      // 1. Cross-child / cross-user negative check: Parent cannot submit DSAR for unrelated tempStudentId -> 403
      await parentAgent
        .post('/api/v1/privacy/dsar')
        .set('X-CSRF-Token', parentCsrf)
        .send({
          type: 'EXPORT',
          targetStudentId: tempStudentId,
          reason: 'Attempting cross-child export',
        })
        .expect(403);

      // Parent CAN submit EXPORT DSAR for own linked child & must verify identity before admin executes
      const parentMe = await parentAgent.get('/api/v1/auth/me').expect(200);
      const myStudents = (await parentAgent.get('/api/v1/students').expect(200)).body as {
        items: Array<{ id: string }>;
      };
      const linkedChildId = myStudents.items[0]!.id;

      const exportDsar = await parentAgent
        .post('/api/v1/privacy/dsar')
        .set('X-CSRF-Token', parentCsrf)
        .send({
          type: 'EXPORT',
          targetStudentId: linkedChildId,
          reason: 'DPDP annual personal data export check',
        })
        .expect(201);
      const exportId = exportDsar.body.id as string;

      // Executing BEFORE verify-identity is rejected (400)
      await principalAgent
        .post(`/api/v1/privacy/dsar/${exportId}/execute`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ decision: 'COMPLETE' })
        .expect(400);

      // Wrong password fails identity verification (401)
      await parentAgent
        .post(`/api/v1/privacy/dsar/${exportId}/verify-identity`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ password: 'WrongPassword!1' })
        .expect(401);

      await parentAgent
        .post(`/api/v1/privacy/dsar/${exportId}/verify-identity`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ password: 'DemoPass!2026' })
        .expect(200);

      // Parent cannot execute DSAR themselves (403)
      await parentAgent
        .post(`/api/v1/privacy/dsar/${exportId}/execute`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ decision: 'COMPLETE' })
        .expect(403);

      const execExport = await principalAgent
        .post(`/api/v1/privacy/dsar/${exportId}/execute`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ decision: 'COMPLETE' })
        .expect(200);
      expect(execExport.body.downloadUrl).toContain('response-content-disposition=attachment');

      const dlCheck = await parentAgent
        .get(`/api/v1/privacy/dsar/${exportId}/export-download`)
        .expect(200);
      expect(dlCheck.body.downloadUrl).toContain('dsar-export-');

      // 2. Consent withdrawal workflow: Parent withdraws MEDIA_COMMUNICATION for linked child -> updates consent & disables non-essential comms
      const withdrawRes = await parentAgent
        .post('/api/v1/privacy/consents/withdraw')
        .set('X-CSRF-Token', parentCsrf)
        .send({
          studentId: linkedChildId,
          purpose: 'MEDIA_COMMUNICATION',
          reason: 'Opting out of promotional school emails and SMS',
        })
        .expect(200);
      expect(withdrawRes.body.withdrawnRecord.status).toBe('WITHDRAWN');
      expect(withdrawRes.body.disabledNonEssentialCommsForGuardians).toBeGreaterThanOrEqual(1);

      // Re-enable parent prefs cleanly so future tests aren't affected
      await parentAgent
        .patch('/api/v1/communications/preferences')
        .set('X-CSRF-Token', parentCsrf)
        .send({ allowNonEssentialEmail: true, allowNonEssentialSms: true })
        .expect(200);

      // 3. Erasure as anonymization on temp student -> anonymizes PII, preserves statutory Invoice/Payment/Receipt & AuditLog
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
          reason: 'Transferring out of school, requesting DPDP erasure',
        })
        .expect(201);

      await tempAgent
        .post(`/api/v1/privacy/dsar/${eraseDsar.body.id}/verify-identity`)
        .set('X-CSRF-Token', tCsrf)
        .send({ password: 'TempPass!2026' })
        .expect(200);

      const execErase = await superAdminAgent
        .post(`/api/v1/privacy/dsar/${eraseDsar.body.id}/execute`)
        .set('X-CSRF-Token', saCsrf)
        .send({ decision: 'COMPLETE' })
        .expect(200);

      const exceptions = execErase.body.request.retentionExceptions as {
        preservedInvoices: number;
        preservedPayments: number;
        preservedReceipts: number;
        preservedAuditLogs: number;
      };
      expect(exceptions.preservedInvoices).toBeGreaterThanOrEqual(1);
      expect(exceptions.preservedPayments).toBeGreaterThanOrEqual(1);
      expect(exceptions.preservedReceipts).toBeGreaterThanOrEqual(1);

      // Confirm student row anonymized while invoice/receipt still exist cleanly
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.ACCOUNTANT] },
        async (tx) => {
          const erasedStudent = await tx.student.findUnique({ where: { id: tempStudentId } });
          expect(erasedStudent?.firstName).toBe('Anonymized');
          expect(erasedStudent?.healthAlert).toBeNull();
          const inv = await tx.invoice.findUnique({
            where: { id: invId },
            include: { payments: { include: { receipt: true } } },
          });
          expect(inv?.status).toBe('PAID');
          expect(inv?.payments[0]?.receipt?.receiptNumber).toMatch(/^RCPT-FY/);
        },
      );

      // 4. Retention job: dryRun reports >=1 abandoned rejected application, actual run deletes it & logs audit
      const dryRes = await superAdminAgent
        .post('/api/v1/privacy/retention/run')
        .set('X-CSRF-Token', saCsrf)
        .send({ dryRun: true, rejectedApplicationDays: 90, messageRetentionDays: 180 })
        .expect(200);
      expect(dryRes.body.dryRun).toBe(true);
      expect(dryRes.body.deletedApplications).toBeGreaterThanOrEqual(1);

      const runRes = await superAdminAgent
        .post('/api/v1/privacy/retention/run')
        .set('X-CSRF-Token', saCsrf)
        .send({ dryRun: false, rejectedApplicationDays: 90, messageRetentionDays: 180 })
        .expect(200);
      expect(runRes.body.deletedApplications).toBeGreaterThanOrEqual(1);

      expect(parentMe.body.id).toBeTruthy();
    } finally {
      await prisma.withRlsContext(
        {
          userId: '00000000-0000-0000-0000-000000000000',
          roleCodes: [ROLE_CODES.PRINCIPAL, 'SYSTEM_RETENTION'],
        },
        async (tx) => {
          // Statutory invoices/payments/receipts & anonymized student remain immutable for audit/tax retention
          await tx.admissionApplication.deleteMany({ where: { id: rejectedAppId } });
        },
      );
    }
  });

  it('enforces Library RBAC, owner/parent-scoped circulation, reasoned & audited fine edits, and routes all payments strictly through Fees invoices', async () => {
    const { agent: librarianAgent, csrf: libCsrf } = await loginAs('librarian@school.local');
    const { agent: teacherAgent, csrf: tCsrf } = await loginAs('teacher@school.local');
    const { agent: parentAgent } = await loginAs('parent@school.local');
    const { agent: studentAgent } = await loginAs('student@school.local');
    const { agent: accountantAgent, csrf: accCsrf } = await loginAs('accountant@school.local', true);
    const { agent: superAdminAgent } = await loginAs('superadmin@school.local', true);

    // 1. Non-Librarian cannot add books/copies or edit fines (403)
    await teacherAgent
      .post('/api/v1/library/books')
      .set('X-CSRF-Token', tCsrf)
      .send({ title: 'Unauthorized Book', author: 'Nobody' })
      .expect(403);

    const bookRes = await librarianAgent
      .post('/api/v1/library/books')
      .set('X-CSRF-Token', libCsrf)
      .send({
        isbn: `978-${Date.now().toString().slice(-10)}`,
        title: 'Security Engineering Essentials',
        author: 'R. Anderson',
        category: 'Computer Science',
      })
      .expect(201);
    const bookId = bookRes.body.id as string;

    const copyRes = await librarianAgent
      .post('/api/v1/library/copies')
      .set('X-CSRF-Token', libCsrf)
      .send({ bookId, barcode: `BC-${Date.now()}`, condition: 'NEW' })
      .expect(201);
    const copyId = copyRes.body.id as string;

    const studentMe = (await studentAgent.get('/api/v1/auth/me').expect(200)).body as { id: string };
    const teacherMe = (await teacherAgent.get('/api/v1/auth/me').expect(200)).body as { id: string };

    // 2. Issue book to Student and verify concurrent/double issue of same copy blocked (409)
    const loanRes = await librarianAgent
      .post('/api/v1/library/loans')
      .set('X-CSRF-Token', libCsrf)
      .send({ bookCopyId: copyId, borrowerUserId: studentMe.id, dueDays: 14 })
      .expect(201);
    const loanId = loanRes.body.id as string;

    await librarianAgent
      .post('/api/v1/library/loans')
      .set('X-CSRF-Token', libCsrf)
      .send({ bookCopyId: copyId, borrowerUserId: teacherMe.id, dueDays: 7 })
      .expect(409);

    // Scope isolation: Student & linked Parent see the student's loan; Teacher (not borrower) does NOT!
    const studentLoans = (await studentAgent.get('/api/v1/library/loans').expect(200)) as { body: Array<{ id: string }> };
    const parentLoans = (await parentAgent.get('/api/v1/library/loans').expect(200)) as { body: Array<{ id: string }> };
    const teacherLoans = (await teacherAgent.get('/api/v1/library/loans').expect(200)) as { body: Array<{ id: string }> };
    expect(studentLoans.body.some((l) => l.id === loanId)).toBe(true);
    expect(parentLoans.body.some((l) => l.id === loanId)).toBe(true);
    expect(teacherLoans.body.some((l) => l.id === loanId)).toBe(false);

    // 3. Return damaged/overdue copy with fine -> reason required to edit fine -> route fine into Fees Invoice -> pay via Fees
    const retRes = await librarianAgent
      .post(`/api/v1/library/loans/${loanId}/return`)
      .set('X-CSRF-Token', libCsrf)
      .send({
        condition: 'DAMAGED',
        fineAmount: 250,
        reason: 'Damaged spine upon return',
      })
      .expect(200);
    const fineId = retRes.body.fine.id as string;

    // Editing fine without reason fails (400); with reason succeeds & audit logs
    await librarianAgent
      .patch(`/api/v1/library/fines/${fineId}`)
      .set('X-CSRF-Token', libCsrf)
      .send({ amount: 150 })
      .expect(400);

    const editedFine = await librarianAgent
      .patch(`/api/v1/library/fines/${fineId}`)
      .set('X-CSRF-Token', libCsrf)
      .send({ amount: 150, reason: 'Reduced fine to repair cost after inspection' })
      .expect(200);
    expect(Number(editedFine.body.amount)).toBe(150);

    // Route fine strictly into Fees Invoice (no standalone /library/fines/:id/pay path!)
    const fineInvRes = await librarianAgent
      .post(`/api/v1/library/fines/${fineId}/invoice`)
      .set('X-CSRF-Token', libCsrf)
      .send({ dueDate: '2026-12-31' })
      .expect(201);
    const fineInvoiceId = fineInvRes.body.invoice.id as string;
    expect(Number(fineInvRes.body.invoice.totalAmount)).toBe(150);

    // Cannot edit fine directly once invoiced in Fees (409)
    await librarianAgent
      .patch(`/api/v1/library/fines/${fineId}`)
      .set('X-CSRF-Token', libCsrf)
      .send({ waive: true, reason: 'Attempt bypass after invoicing' })
      .expect(409);

    // Pay fine invoice strictly through Fees -> generates gapless receipt RCPT-FY...
    const payRes = await accountantAgent
      .post(`/api/v1/fees/invoices/${fineInvoiceId}/payments/manual`)
      .set('X-CSRF-Token', accCsrf)
      .send({ amount: 150, method: 'UPI', idempotencyKey: `lib-pay-${Date.now()}` })
      .expect(201);
    expect(payRes.body.receipt.receiptNumber).toMatch(/^RCPT-FY/);

    // Verify library fine reports effectiveStatus === 'PAID'
    const finesList = (await librarianAgent.get('/api/v1/library/fines').expect(200)).body as Array<{
      id: string;
      effectiveStatus: string;
    }>;
    expect(finesList.find((f) => f.id === fineId)?.effectiveStatus).toBe('PAID');

    // Audit trail contains fine edit + invoice routing
    const audits = (
      await superAdminAgent.get('/api/v1/audit-logs?resource=library_circulation&limit=20').expect(200)
    ).body.items as Array<{ action: string }>;
    expect(audits.map((a) => a.action)).toContain('LIBRARY_FINE_EDITED');
    expect(audits.map((a) => a.action)).toContain('LIBRARY_FINE_ROUTED_TO_FEES_INVOICE');

    // Cleanup non-immutable test library records (Fees receipts remain append-only)
    await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.LIBRARIAN] },
      async (tx) => {
        await tx.libraryFine.deleteMany({ where: { id: fineId } });
        await tx.bookLoan.deleteMany({ where: { id: loanId } });
        await tx.bookCopy.deleteMany({ where: { id: copyId } });
        await tx.book.deleteMany({ where: { id: bookId } });
      },
    );
  });
});
