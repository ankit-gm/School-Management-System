import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ACTIONS,
  ERROR_CODES,
  RESOURCES,
  ROLE_CODES,
  SCOPES,
  type CreateExamInput,
  type ListExamsQuery,
  type Scope,
  type UpsertExamResultsInput,
} from '@sms/shared';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { AuditService } from '../audit/audit.service';
import { ExamsRepository } from './exams.repository';
import { ReportCardPdfService } from './report-card-pdf.service';

@Injectable()
export class ExamsService {
  constructor(
    private readonly examsRepo: ExamsRepository,
    private readonly pdfService: ReportCardPdfService,
    private readonly audit: AuditService,
  ) {}

  async listExams(actor: AuthenticatedUser, query: ListExamsQuery) {
    const scope = this.resolveScope(actor, RESOURCES.EXAMS, ACTIONS.READ);
    const publishedOnly = scope === SCOPES.OWN || scope === SCOPES.OWN_CHILDREN;
    return this.examsRepo.listExams(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      { ...query, publishedOnly },
    );
  }

  async createExam(
    actor: AuthenticatedUser,
    input: CreateExamInput,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    const exam = await this.examsRepo.createExam(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input,
    );
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'EXAM_CREATED',
      resource: RESOURCES.EXAMS,
      resourceId: exam.id,
      status: 'SUCCESS',
      ...meta,
    });
    return exam;
  }

  async upsertResults(
    actor: AuthenticatedUser,
    input: UpsertExamResultsInput,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    const scope = this.resolveScope(actor, RESOURCES.GRADES, ACTIONS.CREATE);
    const examSubject = await this.examsRepo.findExamSubject(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input.examSubjectId,
    );
    if (!examSubject) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Exam subject not found' });
    }

    if (scope === SCOPES.OWN_CLASSES) {
      const isAssigned =
        examSubject.classSection.classTeacherId === actor.staffProfileId ||
        examSubject.classSection.subjectTeachers.some(
          (st) => st.staffProfileId === actor.staffProfileId,
        );
      if (!isAssigned) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'You are not assigned to enter marks for this class section',
        });
      }
    }

    for (const entry of input.entries) {
      if (!entry.isAbsent && entry.marksObtained > examSubject.maxMarks) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: `Marks obtained (${entry.marksObtained}) cannot exceed maxMarks (${examSubject.maxMarks})`,
        });
      }
    }

    const saved = await this.examsRepo.upsertResults(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input,
      this.computeGradeLetter,
      examSubject.maxMarks,
    );

    const isSuperAdmin = actor.roleCodes.includes(ROLE_CODES.SUPER_ADMIN);
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: isSuperAdmin ? 'SUPER_ADMIN_GRADE_DATA_ACCESS' : 'GRADES_ENTERED',
      resource: RESOURCES.GRADES,
      resourceId: examSubject.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { count: saved.length },
    });

    return { examSubjectId: examSubject.id, savedCount: saved.length };
  }

  async listResults(
    actor: AuthenticatedUser,
    examId: string,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    const scope = this.resolveScope(actor, RESOURCES.GRADES, ACTIONS.READ);
    const publishedOnly = scope === SCOPES.OWN || scope === SCOPES.OWN_CHILDREN;
    const scopeWhere = this.buildResultScopeWhere(actor, scope);

    if (actor.roleCodes.includes(ROLE_CODES.SUPER_ADMIN)) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'SUPER_ADMIN_GRADE_DATA_ACCESS',
        resource: RESOURCES.GRADES,
        resourceId: examId,
        status: 'SUCCESS',
        ...meta,
      });
    }

    return this.examsRepo.listResultsForExam(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      examId,
      scopeWhere,
      publishedOnly,
    );
  }

  async publishExam(
    actor: AuthenticatedUser,
    examId: string,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    const result = await this.examsRepo.publishExamAndGenerateReportCards(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      examId,
      this.computeGradeLetter,
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'EXAM_PUBLISHED',
      resource: RESOURCES.GRADES,
      resourceId: examId,
      status: 'SUCCESS',
      ...meta,
      metadata: { reportCardCount: result.reportCardCount },
    });

    return result;
  }

  async listReportCards(actor: AuthenticatedUser, examId: string) {
    const scope = this.resolveScope(actor, RESOURCES.GRADES, ACTIONS.READ);
    const publishedOnly = scope === SCOPES.OWN || scope === SCOPES.OWN_CHILDREN;
    const scopeWhere = this.buildReportCardScopeWhere(actor, scope);
    return this.examsRepo.listReportCards(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      examId,
      scopeWhere,
      publishedOnly,
    );
  }

  async generateReportCardPdf(
    actor: AuthenticatedUser,
    examId: string,
    studentId: string,
    meta: { ipAddress?: string; userAgent?: string; requestId?: string },
  ) {
    const scope = this.resolveScope(actor, RESOURCES.GRADES, ACTIONS.EXPORT);
    const publishedOnly = scope === SCOPES.OWN || scope === SCOPES.OWN_CHILDREN;
    const scopeWhere = this.buildReportCardScopeWhere(actor, scope);

    const detail = await this.examsRepo.findReportCardDetail(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      examId,
      studentId,
      scopeWhere,
      publishedOnly,
    );

    if (!detail) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Published report card not found for this student/exam',
      });
    }

    const isSuperAdmin = actor.roleCodes.includes(ROLE_CODES.SUPER_ADMIN);
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: isSuperAdmin ? 'SUPER_ADMIN_GRADE_DATA_ACCESS' : 'REPORT_CARD_EXPORTED',
      resource: RESOURCES.GRADES,
      resourceId: detail.card.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { examId, studentId },
    });

    const enrollment = detail.card.student.enrollments[0];
    const className = enrollment
      ? `${enrollment.classSection.gradeLevel.name} - ${enrollment.classSection.name}`
      : 'Unassigned';

    const buffer = this.pdfService.generatePdf({
      schoolName: 'School Management System',
      examName: detail.card.exam.name,
      academicYear: detail.card.exam.term.academicYear.name,
      studentName: `${detail.card.student.firstName} ${detail.card.student.lastName}`,
      admissionNumber: detail.card.student.admissionNumber,
      className,
      subjects: detail.results.map((r) => ({
        subjectName: r.examSubject.subject.name,
        marksObtained: Number(r.marksObtained),
        maxMarks: r.examSubject.maxMarks,
        gradeLetter: r.gradeLetter,
        remarks: r.teacherRemarks,
      })),
      totalMarks: Number(detail.card.totalMarks),
      maxTotalMarks: Number(detail.card.maxTotalMarks),
      percentage: Number(detail.card.percentage),
      overallGrade: detail.card.overallGrade,
      rank: detail.card.rank,
      principalRemarks: detail.card.principalRemarks,
      publishedAt: detail.card.publishedAt ?? new Date(),
    });

    return {
      fileName: `report-card-${detail.card.student.admissionNumber}.pdf`,
      buffer,
    };
  }

  private computeGradeLetter = (marks: number, maxMarks: number, isAbsent: boolean): string => {
    if (isAbsent) return 'AB';
    const pct = maxMarks > 0 ? (marks / maxMarks) * 100 : 0;
    if (pct >= 90) return 'A+';
    if (pct >= 80) return 'A';
    if (pct >= 70) return 'B+';
    if (pct >= 60) return 'B';
    if (pct >= 50) return 'C';
    if (pct >= 35) return 'D';
    return 'F';
  };

  private resolveScope(actor: AuthenticatedUser, resource: string, action: string): Scope {
    const matching = actor.permissions.filter((p) => p.resource === resource && p.action === action);
    if (matching.length === 0) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: `Missing permission ${resource}:${action}`,
      });
    }
    if (matching.some((m) => m.scope === SCOPES.ALL)) return SCOPES.ALL;
    if (matching.some((m) => m.scope === SCOPES.OWN_CLASSES)) return SCOPES.OWN_CLASSES;
    if (matching.some((m) => m.scope === SCOPES.OWN_CHILDREN)) return SCOPES.OWN_CHILDREN;
    return SCOPES.OWN;
  }

  private buildResultScopeWhere(actor: AuthenticatedUser, scope: Scope): Prisma.ExamResultWhereInput {
    switch (scope) {
      case SCOPES.ALL:
        return {};
      case SCOPES.OWN_CLASSES:
        return {
          examSubject: {
            classSection: {
              OR: [
                { classTeacherId: actor.staffProfileId ?? '__none__' },
                {
                  subjectTeachers: {
                    some: { staffProfileId: actor.staffProfileId ?? '__none__', deletedAt: null },
                  },
                },
              ],
            },
          },
        };
      case SCOPES.OWN_CHILDREN:
        return {
          student: {
            guardians: { some: { deletedAt: null, guardian: { userId: actor.userId } } },
          },
        };
      case SCOPES.OWN:
        return { student: { userId: actor.userId } };
    }
  }

  private buildReportCardScopeWhere(
    actor: AuthenticatedUser,
    scope: Scope,
  ): Prisma.ReportCardWhereInput {
    switch (scope) {
      case SCOPES.ALL:
        return {};
      case SCOPES.OWN_CLASSES:
        return {
          student: {
            enrollments: {
              some: {
                deletedAt: null,
                classSection: {
                  OR: [
                    { classTeacherId: actor.staffProfileId ?? '__none__' },
                    {
                      subjectTeachers: {
                        some: { staffProfileId: actor.staffProfileId ?? '__none__', deletedAt: null },
                      },
                    },
                  ],
                },
              },
            },
          },
        };
      case SCOPES.OWN_CHILDREN:
        return {
          student: {
            guardians: { some: { deletedAt: null, guardian: { userId: actor.userId } } },
          },
        };
      case SCOPES.OWN:
        return { student: { userId: actor.userId } };
    }
  }
}
