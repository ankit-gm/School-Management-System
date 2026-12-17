import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';
import { AttendanceRepository } from '../src/modules/attendance/attendance.repository';
import { ExamsRepository } from '../src/modules/exams/exams.repository';

describe('Concurrent Idempotency & Batch SQL Upsert Integration (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let attendanceRepo: AttendanceRepository;
  let examsRepo: ExamsRepository;

  const createdPaymentKeys: string[] = [];
  let createdInvoiceId: string | null = null;
  let createdExamId: string | null = null;
  let createdSessionId: string | null = null;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();

    prisma = app.get(PrismaService);
    attendanceRepo = app.get(AttendanceRepository);
    examsRepo = app.get(ExamsRepository);
  });

  afterAll(async () => {
    await prisma.withRlsContext(
      {
        userId: randomUUID(),
        roleCodes: ['SUPER_ADMIN', 'PRINCIPAL', 'ACCOUNTANT', 'ACADEMIC_COORDINATOR'],
      },
      async (tx) => {
        if (createdPaymentKeys.length > 0) {
          await tx.payment.deleteMany({ where: { idempotencyKey: { in: createdPaymentKeys } } });
        }
        if (createdInvoiceId) {
          await tx.invoiceLineItem.deleteMany({ where: { invoiceId: createdInvoiceId } });
          await tx.invoice.deleteMany({ where: { id: createdInvoiceId } });
        }
        if (createdSessionId) {
          await tx.attendanceRecord.deleteMany({ where: { sessionId: createdSessionId } });
          await tx.attendanceSession.deleteMany({ where: { id: createdSessionId } });
        }
        if (createdExamId) {
          await tx.reportCard.deleteMany({ where: { examId: createdExamId } });
          await tx.examResult.deleteMany({
            where: { examSubject: { examId: createdExamId } },
          });
          await tx.examSubject.deleteMany({ where: { examId: createdExamId } });
          await tx.exam.deleteMany({ where: { id: createdExamId } });
        }
      },
    );
    await app.close();
  });

  it('handles concurrent duplicate Razorpay order idempotencyKey without 500 errors and stores a single payment row', async () => {
    // Create a clean ISSUED invoice for parent@school.local's child so test is independent of prior invoice state
    const inv = await prisma.withRlsContext(
      { userId: randomUUID(), roleCodes: ['ACCOUNTANT', 'PRINCIPAL'] },
      async (tx) => {
        const parentUser = await tx.user.findUniqueOrThrow({
          where: { email: 'parent@school.local' },
          include: {
            guardian: {
              include: {
                students: { where: { deletedAt: null }, take: 1 },
              },
            },
          },
        });
        const studentId = parentUser.guardian!.students[0]!.studentId;
        const year = await tx.academicYear.findFirstOrThrow({ where: { deletedAt: null } });
        const feeStructure = await tx.feeStructure.findFirstOrThrow({ where: { deletedAt: null } });
        return tx.invoice.create({
          data: {
            invoiceNumber: `INV-CONC-${randomUUID().slice(0, 8)}`,
            studentId,
            academicYearId: year.id,
            feeStructureId: feeStructure.id,
            dueDate: new Date('2099-03-31T00:00:00.000Z'),
            subtotal: 1500,
            discountAmount: 0,
            totalAmount: 1500,
            paidAmount: 0,
            status: 'ISSUED',
            lineItems: {
              create: {
                description: 'Concurrent Idempotency Test Fee',
                amount: 1500,
              },
            },
          },
        });
      },
    );
    createdInvoiceId = inv.id;

    const agent = request.agent(app.getHttpServer());
    const csrf = ((await agent.get('/api/v1/auth/csrf').expect(200)).body as { csrfToken: string })
      .csrfToken;
    await agent
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', csrf)
      .send({ email: 'parent@school.local', password: 'DemoPass!2026' })
      .expect(200);

    const sharedKey = `conc-idem-${randomUUID()}`;
    createdPaymentKeys.push(sharedKey);

    const responses = await Promise.all(
      Array.from({ length: 6 }, () =>
        agent
          .post(`/api/v1/fees/invoices/${inv.id}/razorpay-order`)
          .set('X-CSRF-Token', csrf)
          .send({ idempotencyKey: sharedKey }),
      ),
    );

    expect(responses.every((r) => r.status === 201)).toBe(true);
    const paymentIds = new Set(responses.map((r) => (r.body as { paymentId: string }).paymentId));
    expect(paymentIds.size).toBe(1);

    const dbCount = await prisma.withRlsContext(
      { userId: randomUUID(), roleCodes: ['ACCOUNTANT'] },
      (tx) => tx.payment.count({ where: { idempotencyKey: sharedKey } }),
    );
    expect(dbCount).toBe(1);
  });

  it('executes batch attendance ON CONFLICT upsert idempotently and filters absent alert joins', async () => {
    const setup = await prisma.withRlsContext(
      { userId: randomUUID(), roleCodes: ['PRINCIPAL', 'TEACHER'] },
      async (tx) => {
        const teacher = await tx.user.findUniqueOrThrow({ where: { email: 'teacher@school.local' } });
        const section = await tx.classSection.findFirstOrThrow({
          where: { deletedAt: null },
        });
        const students = await tx.student.findMany({
          where: { deletedAt: null },
          take: 2,
          select: { id: true },
        });
        return {
          teacherId: teacher.id,
          sectionId: section.id,
          studentIds: students.map((s) => s.id),
        };
      },
    );
    expect(setup.studentIds.length).toBeGreaterThanOrEqual(2);

    const testDate = '2099-01-15';
    const actor = { userId: setup.teacherId, roleCodes: ['PRINCIPAL', 'TEACHER'] };

    // 1. All PRESENT -> skips 4-table guardian query, absentRecords empty
    const first = await attendanceRepo.upsertBulkAttendance(actor, {
      classSectionId: setup.sectionId,
      date: testDate,
      periodNumber: 9,
      entries: setup.studentIds.map((studentId) => ({ studentId, status: 'PRESENT' as const })),
    });
    createdSessionId = first.session.id;
    expect(first.markedCount).toBe(setup.studentIds.length);
    expect(first.absentRecords).toEqual([]);

    // 2. Re-upsert flipping first student to ABSENT -> updates in-place with zero duplicate rows
    const second = await attendanceRepo.upsertBulkAttendance(actor, {
      classSectionId: setup.sectionId,
      date: testDate,
      periodNumber: 9,
      entries: setup.studentIds.map((studentId, idx) => ({
        studentId,
        status: idx === 0 ? ('ABSENT' as const) : ('LATE' as const),
        remarks: idx === 0 ? 'Batch update test' : undefined,
      })),
    });
    expect(second.session.id).toBe(first.session.id);
    expect(second.markedCount).toBe(setup.studentIds.length);
    expect(second.absentRecords).toHaveLength(1);
    expect(second.absentRecords[0]?.studentId).toBe(setup.studentIds[0]);

    const rowCount = await prisma.withRlsContext(actor, (tx) =>
      tx.attendanceRecord.count({ where: { sessionId: first.session.id } }),
    );
    expect(rowCount).toBe(setup.studentIds.length);
  });

  it('executes batch exam mark upserts and chunked report card recomputation cleanly', async () => {
    const setup = await prisma.withRlsContext(
      { userId: randomUUID(), roleCodes: ['PRINCIPAL', 'ACADEMIC_COORDINATOR'] },
      async (tx) => {
        const principal = await tx.user.findUniqueOrThrow({ where: { email: 'principal@school.local' } });
        const term = await tx.term.findFirstOrThrow({
          include: { academicYear: true },
        });
        const section = await tx.classSection.findFirstOrThrow({
          where: { academicYearId: term.academicYearId, deletedAt: null },
        });
        const students = await tx.student.findMany({
          where: { deletedAt: null },
          take: 2,
          select: { id: true },
        });
        const subject = await tx.subject.findFirstOrThrow({ where: { deletedAt: null } });
        const exam = await tx.exam.create({
          data: {
            name: `Batch Test Exam ${randomUUID().slice(0, 6)}`,
            type: 'UNIT_TEST',
            termId: term.id,
            startDate: new Date('2099-02-01T00:00:00.000Z'),
            endDate: new Date('2099-02-05T00:00:00.000Z'),
            subjects: {
              create: {
                classSectionId: section.id,
                subjectId: subject.id,
                maxMarks: 100,
                passingMarks: 35,
                examDate: new Date('2099-02-02T00:00:00.000Z'),
              },
            },
          },
          include: { subjects: true },
        });
        return {
          principalId: principal.id,
          examId: exam.id,
          examSubjectId: exam.subjects[0]!.id,
          studentIds: students.map((s) => s.id),
        };
      },
    );
    createdExamId = setup.examId;

    const actor = { userId: setup.principalId, roleCodes: ['PRINCIPAL'] };
    const computeGrade = (m: number, max: number, status: 'GRADED' | 'ABSENT' | 'EXEMPT') => {
      if (status !== 'GRADED') return status;
      return max > 0 && (m / max) * 100 >= 90 ? 'A+' : 'B';
    };

    await examsRepo.upsertResults(
      actor,
      {
        examSubjectId: setup.examSubjectId,
        entries: setup.studentIds.map((studentId, idx) => ({
          studentId,
          marksObtained: idx === 0 ? 95 : 70,
          status: 'GRADED' as const,
        })),
      },
      computeGrade,
      100,
    );

    // Re-upsert updating first student's score before publishing
    const updatedResults = await examsRepo.upsertResults(
      actor,
      {
        examSubjectId: setup.examSubjectId,
        entries: setup.studentIds.map((studentId, idx) => ({
          studentId,
          marksObtained: idx === 0 ? 98 : 72,
          status: 'GRADED' as const,
        })),
      },
      computeGrade,
      100,
    );
    expect(updatedResults).toHaveLength(setup.studentIds.length);
    expect(Number(updatedResults.find((r) => r.studentId === setup.studentIds[0])?.marksObtained)).toBe(98);

    const boundaries = [
      { minPercentage: 90, grade: 'A+' },
      { minPercentage: 50, grade: 'B' },
      { minPercentage: 0, grade: 'F' },
    ];
    const published = await examsRepo.publishExamAndGenerateReportCards(
      actor,
      setup.examId,
      boundaries,
      (m, max, s) => computeGrade(m, max, s),
    );
    expect(published?.reportCardCount).toBe(setup.studentIds.length);
  });
});
