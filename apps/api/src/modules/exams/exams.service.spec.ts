import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ACTIONS, RESOURCES, ROLE_CODES, SCOPES } from '@sms/shared';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { ExamsController } from './exams.controller';
import { ExamsRepository } from './exams.repository';
import { ExamsService } from './exams.service';
import { ReportCardPdfService } from './report-card-pdf.service';

describe('ExamsService, ExamsRepository & ExamsController Unit Tests', () => {
  const principalActor: AuthenticatedUser = {
    userId: 'prin-1',
    email: 'principal@school.local',
    sessionId: 's1',
    roleCodes: [ROLE_CODES.PRINCIPAL],
    permissions: [
      { resource: RESOURCES.EXAMS, action: ACTIONS.READ, scope: SCOPES.ALL },
      { resource: RESOURCES.EXAMS, action: ACTIONS.CREATE, scope: SCOPES.ALL },
      { resource: RESOURCES.EXAMS, action: ACTIONS.MANAGE, scope: SCOPES.ALL },
      { resource: RESOURCES.GRADES, action: ACTIONS.READ, scope: SCOPES.ALL },
      { resource: RESOURCES.GRADES, action: ACTIONS.CREATE, scope: SCOPES.ALL },
      { resource: RESOURCES.GRADES, action: ACTIONS.MANAGE, scope: SCOPES.ALL },
      { resource: RESOURCES.GRADES, action: ACTIONS.EXPORT, scope: SCOPES.ALL },
    ],
    mfaVerified: true,
    tokenPurpose: 'access',
  };

  const superAdminActor: AuthenticatedUser = {
    userId: 'sa-1',
    email: 'sa@school.local',
    sessionId: 's2',
    roleCodes: [ROLE_CODES.SUPER_ADMIN],
    permissions: [
      { resource: RESOURCES.GRADES, action: ACTIONS.READ, scope: SCOPES.ALL },
      { resource: RESOURCES.GRADES, action: ACTIONS.CREATE, scope: SCOPES.ALL },
      { resource: RESOURCES.GRADES, action: ACTIONS.MANAGE, scope: SCOPES.ALL },
      { resource: RESOURCES.GRADES, action: ACTIONS.EXPORT, scope: SCOPES.ALL },
    ],
    mfaVerified: true,
    tokenPurpose: 'access',
  };

  const teacherActor: AuthenticatedUser = {
    userId: 'teach-1',
    email: 'teacher@school.local',
    sessionId: 's3',
    staffProfileId: 'staff-1',
    roleCodes: [ROLE_CODES.TEACHER],
    permissions: [
      { resource: RESOURCES.EXAMS, action: ACTIONS.READ, scope: SCOPES.ALL },
      { resource: RESOURCES.GRADES, action: ACTIONS.READ, scope: SCOPES.OWN_CLASSES },
      { resource: RESOURCES.GRADES, action: ACTIONS.CREATE, scope: SCOPES.OWN_CLASSES },
    ],
    mfaVerified: true,
    tokenPurpose: 'access',
  };

  const parentActor: AuthenticatedUser = {
    userId: 'par-1',
    email: 'parent@school.local',
    sessionId: 's4',
    roleCodes: [ROLE_CODES.PARENT],
    permissions: [
      { resource: RESOURCES.EXAMS, action: ACTIONS.READ, scope: SCOPES.OWN_CHILDREN },
      { resource: RESOURCES.GRADES, action: ACTIONS.READ, scope: SCOPES.OWN_CHILDREN },
      { resource: RESOURCES.GRADES, action: ACTIONS.EXPORT, scope: SCOPES.OWN_CHILDREN },
    ],
    mfaVerified: true,
    tokenPurpose: 'access',
  };

  const studentActor: AuthenticatedUser = {
    userId: 'stu-1',
    email: 'student@school.local',
    sessionId: 's5',
    roleCodes: [ROLE_CODES.STUDENT],
    permissions: [
      { resource: RESOURCES.EXAMS, action: ACTIONS.READ, scope: SCOPES.OWN },
      { resource: RESOURCES.GRADES, action: ACTIONS.READ, scope: SCOPES.OWN },
      { resource: RESOURCES.GRADES, action: ACTIONS.EXPORT, scope: SCOPES.OWN },
    ],
    mfaVerified: true,
    tokenPurpose: 'access',
  };

  const makeService = () => {
    const repo = {
      getActiveGradeBoundaries: vi.fn().mockResolvedValue([
        { minPercentage: 90, grade: 'A+' },
        { minPercentage: 50, grade: 'B' },
      ]),
      upsertGradeScale: vi.fn().mockResolvedValue({ id: 'gs-1' }),
      listExams: vi.fn().mockResolvedValue([]),
      createExam: vi.fn().mockResolvedValue({ id: 'ex-1' }),
      findExamSubject: vi.fn(),
      upsertResults: vi.fn().mockResolvedValue([{ id: 'res-1' }]),
      reviseResultAndRecalculate: vi.fn(),
      listResultsForExam: vi.fn().mockResolvedValue([]),
      publishExamAndGenerateReportCards: vi.fn().mockResolvedValue({ examId: 'ex-1', reportCardCount: 2 }),
      listReportCards: vi.fn().mockResolvedValue([]),
      findReportCardDetail: vi.fn(),
    };
    const pdf = new ReportCardPdfService();
    const audit = { log: vi.fn().mockResolvedValue(undefined) };
    const service = new ExamsService(repo as never, pdf, audit as never);
    return { service, repo, audit };
  };

  it('covers grade scale, list/create exam, and scope permission checks', async () => {
    const { service, repo } = makeService();
    const ctrl = new ExamsController(service);
    const req = { ip: '127.0.0.1', headers: { 'user-agent': 'vitest' }, requestId: 'req-1' } as never;

    await expect(ctrl.getGradeScale()).resolves.toEqual({
      boundaries: [
        { minPercentage: 90, grade: 'A+' },
        { minPercentage: 50, grade: 'B' },
      ],
    });
    await expect(
      ctrl.updateGradeScale(principalActor, { name: 'Custom', boundaries: [{ minPercentage: 90, grade: 'A' }] }, req),
    ).resolves.toEqual({ id: 'gs-1' });
    await ctrl.listExams(studentActor, { page: 1, limit: 50 });
    expect(repo.listExams).toHaveBeenCalledWith(
      { userId: studentActor.userId, roleCodes: studentActor.roleCodes },
      { page: 1, limit: 50, publishedOnly: true },
    );
    await expect(ctrl.createExam(principalActor, { name: 'Mid' } as never, req)).resolves.toEqual({ id: 'ex-1' });

    const noPermActor: AuthenticatedUser = { ...studentActor, permissions: [] };
    await expect(service.listExams(noPermActor, { page: 1, limit: 50 })).rejects.toThrow(ForbiddenException);
  });

  it('enforces break-glass justification, publish lock, subject teacher check, and marks bounds', async () => {
    const { service, repo, audit } = makeService();

    // Super admin break-glass rejected when missing/short
    await expect(service.listResults(superAdminActor, 'ex-1', { justification: 'short' })).rejects.toThrow(
      BadRequestException,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SUPER_ADMIN_BREAK_GLASS_REJECTED', status: 'DENIED' }),
    );

    // Super admin accepted with valid justification on listResults & listReportCards
    await service.listResults(superAdminActor, 'ex-1', { justification: 'Audit check approved by Board' });
    await service.listReportCards(superAdminActor, 'ex-1', { justification: 'Audit check approved by Board' });

    // Teacher missing examSubject -> 404
    repo.findExamSubject.mockResolvedValueOnce(null);
    await expect(
      service.upsertResults(teacherActor, { examSubjectId: 'es-1', entries: [] }, {}),
    ).rejects.toThrow(NotFoundException);

    // Published exam -> 403
    repo.findExamSubject.mockResolvedValueOnce({ id: 'es-1', exam: { publishedAt: new Date() } });
    await expect(
      service.upsertResults(teacherActor, { examSubjectId: 'es-1', entries: [] }, {}),
    ).rejects.toThrow(ForbiddenException);

    // Unassigned teacher -> 403
    repo.findExamSubject.mockResolvedValueOnce({
      id: 'es-1',
      subjectId: 'sub-1',
      maxMarks: 100,
      exam: { publishedAt: null },
      classSection: { subjectTeachers: [{ staffProfileId: 'other-staff', subjectId: 'sub-1' }] },
    });
    await expect(
      service.upsertResults(teacherActor, { examSubjectId: 'es-1', entries: [] }, {}),
    ).rejects.toThrow(ForbiddenException);

    // Marks exceeding maxMarks -> 400
    repo.findExamSubject.mockResolvedValueOnce({
      id: 'es-1',
      subjectId: 'sub-1',
      maxMarks: 50,
      exam: { publishedAt: null },
      classSection: { subjectTeachers: [{ staffProfileId: 'staff-1', subjectId: 'sub-1' }] },
    });
    await expect(
      service.upsertResults(
        teacherActor,
        {
          examSubjectId: 'es-1',
          entries: [{ studentId: 's-1', marksObtained: 60, status: 'GRADED', isAbsent: false }],
        },
        {},
      ),
    ).rejects.toThrow(BadRequestException);

    // Valid SuperAdmin upsertResults testing ABSENT, EXEMPT, GRADED=F, and maxMarks=0 calculator
    repo.findExamSubject.mockResolvedValueOnce({
      id: 'es-1',
      subjectId: 'sub-1',
      maxMarks: 0,
      exam: { publishedAt: null },
      classSection: { subjectTeachers: [] },
    });
    repo.upsertResults.mockImplementationOnce(async (_actor, _input, calc, max) => {
      expect(calc(0, max, 'ABSENT')).toBe('AB');
      expect(calc(0, max, 'EXEMPT')).toBe('EX');
      expect(calc(10, 0, 'GRADED')).toBe('F');
      return [{ id: 'r1' }];
    });
    await expect(
      service.upsertResults(
        superAdminActor,
        {
          examSubjectId: 'es-1',
          entries: [{ studentId: 's-1', marksObtained: 0, isAbsent: true } as never],
        },
        { justification: 'Super admin emergency data entry' },
      ),
    ).resolves.toEqual({ examSubjectId: 'es-1', savedCount: 1 });
  });

  it('covers reviseResult, publishExam, scoped PDF export, and controller responses', async () => {
    const { service, repo } = makeService();
    const ctrl = new ExamsController(service);
    const req = { ip: '127.0.0.1', headers: {}, requestId: 'req-2' } as never;

    repo.reviseResultAndRecalculate.mockResolvedValueOnce(null);
    await expect(
      service.reviseResult(principalActor, 'res-missing', {
        marksObtained: 80,
        status: 'GRADED',
        reason: 'recheck',
      }, {}),
    ).rejects.toThrow(NotFoundException);

    repo.reviseResultAndRecalculate.mockResolvedValueOnce({
      existing: { marksObtained: 70, status: 'GRADED', gradeLetter: 'B', teacherRemarks: null, examSubject: { maxMarks: 50 } },
      updated: { marksObtained: 60, status: 'GRADED', gradeLetter: 'A' },
    });
    await expect(
      service.reviseResult(principalActor, 'res-1', {
        marksObtained: 60,
        status: 'GRADED',
        reason: 'exceeds max',
      }, {}),
    ).rejects.toThrow(BadRequestException);

    repo.reviseResultAndRecalculate.mockResolvedValueOnce({
      existing: { marksObtained: 70, status: 'GRADED', gradeLetter: 'B', teacherRemarks: 'old', examSubject: { maxMarks: 100 } },
      updated: { marksObtained: 95, status: 'GRADED', gradeLetter: 'A+', teacherRemarks: 'good' },
    });
    await expect(
      ctrl.reviseResult(
        superAdminActor,
        'res-1',
        { marksObtained: 95, status: 'GRADED', reason: 'totalling fix', justification: 'Board approved audit fix' },
        undefined,
        req,
      ),
    ).resolves.toMatchObject({ gradeLetter: 'A+' });

    await expect(ctrl.publishExam(principalActor, 'ex-1', req)).resolves.toEqual({
      examId: 'ex-1',
      reportCardCount: 2,
    });
    await expect(ctrl.listResults(teacherActor, 'ex-1', undefined, req)).resolves.toEqual([]);
    await expect(ctrl.listResults(studentActor, 'ex-1', undefined, req)).resolves.toEqual([]);
    await expect(ctrl.listResults(parentActor, 'ex-1', undefined, req)).resolves.toEqual([]);
    await expect(ctrl.listReportCards(teacherActor, 'ex-1', undefined, req)).resolves.toEqual([]);
    await expect(ctrl.listReportCards(parentActor, 'ex-1', undefined, req)).resolves.toEqual([]);
    await expect(ctrl.upsertResults(teacherActor, { examSubjectId: 'es-1', entries: [] }, undefined, req)).rejects.toThrow();

    // PDF not found
    repo.findReportCardDetail.mockResolvedValueOnce(null);
    await expect(service.generateReportCardPdf(parentActor, 'ex-1', 'stu-1', {})).rejects.toThrow(
      NotFoundException,
    );

    // PDF with no active enrollment, no rank, no remarks
    repo.findReportCardDetail.mockResolvedValueOnce({
      card: {
        id: 'rc-1',
        totalMarks: 0,
        maxTotalMarks: 0,
        percentage: 0,
        overallGrade: 'EX',
        rank: null,
        principalRemarks: null,
        publishedAt: null,
        exam: { name: 'Finals', term: { academicYear: { name: '2026-27' } } },
        student: { admissionNumber: 'ADM-01', firstName: 'Riya', lastName: 'Sharma', enrollments: [] },
      },
      results: [
        {
          marksObtained: 0,
          status: 'EXEMPT',
          gradeLetter: 'EX',
          teacherRemarks: null,
          examSubject: { maxMarks: 100, subject: { name: 'Art' } },
        },
      ],
    });
    const sent = { setHeader: vi.fn(), send: vi.fn() };
    await ctrl.downloadReportCardPdf(
      superAdminActor,
      'ex-1',
      'stu-1',
      'Verified board grievance check',
      req,
      sent as never,
    );
    expect(sent.setHeader).toHaveBeenCalledWith('Content-Type', 'application/pdf');
    expect(sent.send).toHaveBeenCalled();

    // PDF with active enrollment, rank, remarks, superAdmin omitted
    repo.findReportCardDetail.mockResolvedValueOnce({
      card: {
        id: 'rc-2',
        totalMarks: 95,
        maxTotalMarks: 100,
        percentage: 95,
        overallGrade: 'A+',
        rank: 1,
        principalRemarks: 'Well done',
        publishedAt: new Date('2026-08-01'),
        exam: { name: 'Finals', term: { academicYear: { name: '2026-27' } } },
        student: {
          admissionNumber: 'ADM-02',
          firstName: 'Aarav',
          lastName: 'Verma',
          enrollments: [{ classSection: { name: 'A', gradeLevel: { name: 'Class 5' } } }],
        },
      },
      results: [],
    });
    const out = await service.generateReportCardPdf(studentActor, 'ex-1', 'stu-1', {});
    expect(out.fileName).toBe('report-card-ADM-02.pdf');
    expect(out.buffer.subarray(0, 4).toString('utf8')).toBe('%PDF');
  });

  it('covers ExamsRepository conditional query and snapshot branches', async () => {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      exam: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: 'ex-1' }), update: vi.fn().mockResolvedValue({ id: 'ex-1' }) },
      examSubject: { findUnique: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
      examResult: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn().mockResolvedValue({ id: 'r1' }), update: vi.fn().mockResolvedValue({ id: 'r1' }), findMany: vi.fn().mockResolvedValue([]) },
      reportCard: { upsert: vi.fn().mockResolvedValue({ id: 'rc1' }), findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
    };
    const prisma = {
      gradeScale: { findFirst: vi.fn().mockResolvedValue(null), upsert: vi.fn().mockResolvedValue({ id: 'gs1' }) },
      withRlsContext: vi.fn(async (_a, fn: (c: typeof tx) => unknown) => fn(tx)),
    };
    const repo = new ExamsRepository(prisma as never);

    expect((await repo.getActiveGradeBoundaries()).length).toBeGreaterThan(0);
    prisma.gradeScale.findFirst.mockResolvedValueOnce({
      boundaries: [{ minPercentage: 50, grade: 'C' }, { minPercentage: 90, grade: 'A+' }],
    });
    expect((await repo.getActiveGradeBoundaries())[0]!.grade).toBe('A+');

    await repo.listExams({ userId: 'u', roleCodes: ['TEACHER'] }, { termId: 't1', classSectionId: 'c1', publishedOnly: true });
    await repo.listExams({ userId: 'u', roleCodes: ['TEACHER'] }, { publishedOnly: false });
    await repo.createExam({ userId: 'u', roleCodes: ['PRINCIPAL'] }, { termId: 't1', name: 'E', type: 'MID_TERM', startDate: '2026-07-01', endDate: '2026-07-02' });
    await repo.createExam({ userId: 'u', roleCodes: ['PRINCIPAL'] }, {
      termId: 't1',
      name: 'E2',
      type: 'MID_TERM',
      startDate: '2026-07-01',
      endDate: '2026-07-02',
      subjects: [{ classSectionId: 'cs-1', subjectId: 'sub-1', maxMarks: 100, passingMarks: 35, examDate: '2026-07-01' }],
    });
    await repo.upsertGradeScale('Scale', [{ minPercentage: 50, grade: 'C' }, { minPercentage: 90, grade: 'A+' }]);
    await repo.findExamSubject({ userId: 'u', roleCodes: ['TEACHER'] }, 'es-1');
    await repo.upsertResults(
      { userId: 'u', roleCodes: ['TEACHER'] },
      {
        examSubjectId: 'es-1',
        entries: [
          { studentId: 's1', marksObtained: 80, status: 'GRADED', isAbsent: false, teacherRemarks: 'ok' },
          { studentId: 's2', marksObtained: 0, isAbsent: true } as never,
        ],
      },
      () => 'A',
      100,
    );
    await repo.listResultsForExam({ userId: 'u', roleCodes: ['PARENT'] }, 'ex-1', {}, true);
    await repo.listResultsForExam({ userId: 'u', roleCodes: ['TEACHER'] }, 'ex-1', {}, false);
    await repo.listReportCards({ userId: 'u', roleCodes: ['TEACHER'] }, 'ex-1', {}, false);

    expect(await repo.reviseResultAndRecalculate(
      { userId: 'u', roleCodes: ['PRINCIPAL'] },
      'missing',
      { marksObtained: 10, status: 'GRADED', reason: 'r' },
      () => () => 'F',
      [],
    )).toBeNull();

    // Revise with published exam and array snapshot & teacherRemarks defined
    tx.examResult.findUnique.mockResolvedValueOnce({
      id: 'r1',
      examSubject: { examId: 'ex-1', maxMarks: 100, exam: { publishedAt: new Date(), gradeScaleSnapshot: [{ minPercentage: 90, grade: 'A+' }] } },
    });
    tx.examSubject.findMany.mockResolvedValueOnce([
      { maxMarks: 100, results: [{ studentId: 's-1', marksObtained: 95, status: 'GRADED' }] },
    ]);
    await repo.reviseResultAndRecalculate(
      { userId: 'u', roleCodes: ['PRINCIPAL'] },
      'r1',
      { marksObtained: 95, status: 'GRADED', reason: 'recheck', teacherRemarks: 'Updated' },
      () => () => 'A+',
      [],
    );

    // findReportCardDetail non-null
    tx.reportCard.findFirst.mockResolvedValueOnce({ id: 'rc-1' });
    await expect(
      repo.findReportCardDetail({ userId: 'u', roleCodes: ['PARENT'] }, 'ex-1', 's1', {}, true),
    ).resolves.toMatchObject({ card: { id: 'rc-1' } });

    // Revise with unpublished exam and non-array snapshot fallback, status ABSENT & teacherRemarks undefined
    tx.examResult.findUnique.mockResolvedValueOnce({
      id: 'r1',
      examSubject: { examId: 'ex-1', maxMarks: 100, exam: { publishedAt: null, gradeScaleSnapshot: null } },
    });
    await repo.reviseResultAndRecalculate(
      { userId: 'u', roleCodes: ['PRINCIPAL'] },
      'r1',
      { marksObtained: 0, status: 'ABSENT', reason: 'absent update' },
      () => () => 'AB',
      [{ minPercentage: 0, grade: 'F' }],
    );

    // Publish with all-EXEMPT student & 0 maxMarks edge case
    tx.examSubject.findMany.mockResolvedValueOnce([
      { maxMarks: 100, results: [{ studentId: 's-exempt', marksObtained: 0, status: 'EXEMPT' }] },
      { maxMarks: 0, results: [{ studentId: 's-zero', marksObtained: 0, status: 'GRADED' }] },
    ]);
    const pub = await repo.publishExamAndGenerateReportCards(
      { userId: 'u', roleCodes: ['PRINCIPAL'] },
      'ex-1',
      [],
      () => 'A',
    );
    expect(pub.reportCardCount).toBe(2);

    await repo.listReportCards({ userId: 'u', roleCodes: ['PARENT'] }, 'ex-1', {}, true);
    expect(await repo.findReportCardDetail({ userId: 'u', roleCodes: ['PARENT'] }, 'ex-1', 's1', {}, true)).toBeNull();
  });
});
