import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ACTIONS,
  ERROR_CODES,
  RESOURCES,
  ROLE_CODES,
  SCOPES,
  type CreateExamInput,
  type GradeBoundary,
  type ListExamsQuery,
  type ResultStatus,
  type ReviseExamResultInput,
  type Scope,
  type UpdateGradeScaleInput,
  type UpsertExamResultsInput,
} from '@sms/shared';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { AuditService } from '../audit/audit.service';
import { ExamsRepository } from './exams.repository';
import { ReportCardPdfService } from './report-card-pdf.service';

export interface ExamRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
  justification?: string;
}

@Injectable()
export class ExamsService {
  constructor(
    private readonly examsRepo: ExamsRepository,
    private readonly pdfService: ReportCardPdfService,
    private readonly audit: AuditService,
  ) {}

  async getGradeScale() {
    const boundaries = await this.examsRepo.getActiveGradeBoundaries();
    return { boundaries };
  }

  async updateGradeScale(
    actor: AuthenticatedUser,
    input: UpdateGradeScaleInput,
    meta: ExamRequestMeta,
  ) {
    const scale = await this.examsRepo.upsertGradeScale(input.name, input.boundaries);
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'GRADE_SCALE_UPDATED',
      resource: RESOURCES.EXAMS,
      resourceId: scale.id,
      status: 'SUCCESS',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      metadata: { boundaries: input.boundaries },
    });
    return scale;
  }

  async listExams(actor: AuthenticatedUser, query: ListExamsQuery) {
    const scope = this.resolveScope(actor, RESOURCES.EXAMS, ACTIONS.READ);
    const publishedOnly = scope === SCOPES.OWN || scope === SCOPES.OWN_CHILDREN;
    return this.examsRepo.listExams(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      { ...query, publishedOnly },
    );
  }

  async createExam(actor: AuthenticatedUser, input: CreateExamInput, meta: ExamRequestMeta) {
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
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
    });
    return exam;
  }

  async upsertResults(
    actor: AuthenticatedUser,
    input: UpsertExamResultsInput,
    meta: ExamRequestMeta,
  ) {
    const scope = this.resolveScope(actor, RESOURCES.GRADES, ACTIONS.CREATE);
    const justification = await this.enforceSuperAdminBreakGlass(actor, input.examSubjectId, meta);

    const examSubject = await this.examsRepo.findExamSubject(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input.examSubjectId,
    );
    if (!examSubject) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Exam subject not found' });
    }

    if (examSubject.exam.publishedAt !== null) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Exam is published; marks are locked and require an audited revision',
      });
    }

    if (scope === SCOPES.OWN_CLASSES) {
      const assignedForSubject = examSubject.classSection.subjectTeachers.some(
        (st) => st.staffProfileId === actor.staffProfileId && st.subjectId === examSubject.subjectId,
      );
      if (!assignedForSubject) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'You are not assigned to teach this subject in this class section',
        });
      }
    }

    for (const entry of input.entries) {
      const status = entry.status ?? (entry.isAbsent ? 'ABSENT' : 'GRADED');
      if (status === 'GRADED' && entry.marksObtained > examSubject.maxMarks) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: `Marks obtained (${entry.marksObtained}) cannot exceed maxMarks (${examSubject.maxMarks})`,
        });
      }
    }

    const boundaries = await this.examsRepo.getActiveGradeBoundaries();
    const saved = await this.examsRepo.upsertResults(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input,
      this.makeGradeCalculator(boundaries),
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
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      metadata: { count: saved.length, ...(justification ? { justification } : {}) },
    });

    return { examSubjectId: examSubject.id, savedCount: saved.length };
  }

  async reviseResult(
    actor: AuthenticatedUser,
    resultId: string,
    input: ReviseExamResultInput,
    meta: ExamRequestMeta,
  ) {
    const justification = await this.enforceSuperAdminBreakGlass(actor, resultId, meta);
    const boundaries = await this.examsRepo.getActiveGradeBoundaries();
    const outcome = await this.examsRepo.reviseResultAndRecalculate(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      resultId,
      input,
      this.makeGradeCalculator,
      boundaries,
    );
    if (!outcome) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Exam result not found' });
    }

    if (input.status === 'GRADED' && input.marksObtained > outcome.existing.examSubject.maxMarks) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Marks cannot exceed subject maxMarks',
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'EXAM_RESULT_REVISED',
      resource: RESOURCES.GRADES,
      resourceId: resultId,
      status: 'SUCCESS',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      metadata: {
        reason: input.reason,
        ...(justification ? { justification } : {}),
        oldValue: {
          marksObtained: Number(outcome.existing.marksObtained),
          status: outcome.existing.status,
          gradeLetter: outcome.existing.gradeLetter,
          teacherRemarks: outcome.existing.teacherRemarks,
        },
        newValue: {
          marksObtained: Number(outcome.updated.marksObtained),
          status: outcome.updated.status,
          gradeLetter: outcome.updated.gradeLetter,
          teacherRemarks: outcome.updated.teacherRemarks,
        },
      },
    });

    return outcome.updated;
  }

  async listResults(
    actor: AuthenticatedUser,
    examId: string,
    meta: ExamRequestMeta,
    pagination?: { page?: number; limit?: number },
  ) {
    const scope = this.resolveScope(actor, RESOURCES.GRADES, ACTIONS.READ);
    const justification = await this.enforceSuperAdminBreakGlass(actor, examId, meta);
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
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        metadata: { justification },
      });
    }

    return this.examsRepo.listResultsForExam(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      examId,
      scopeWhere,
      publishedOnly,
      pagination,
    );
  }

  async publishExam(actor: AuthenticatedUser, examId: string, meta: ExamRequestMeta) {
    const boundaries = await this.examsRepo.getActiveGradeBoundaries();
    const result = await this.examsRepo.publishExamAndGenerateReportCards(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      examId,
      boundaries,
      this.makeGradeCalculator(boundaries),
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'EXAM_PUBLISHED',
      resource: RESOURCES.GRADES,
      resourceId: examId,
      status: 'SUCCESS',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      metadata: { reportCardCount: result.reportCardCount },
    });

    return result;
  }

  async listReportCards(
    actor: AuthenticatedUser,
    examId: string,
    meta: ExamRequestMeta,
    pagination?: { page?: number; limit?: number },
  ) {
    const scope = this.resolveScope(actor, RESOURCES.GRADES, ACTIONS.READ);
    const justification = await this.enforceSuperAdminBreakGlass(actor, examId, meta);
    const publishedOnly = scope === SCOPES.OWN || scope === SCOPES.OWN_CHILDREN;
    const scopeWhere = this.buildReportCardScopeWhere(actor, scope);

    if (actor.roleCodes.includes(ROLE_CODES.SUPER_ADMIN)) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'SUPER_ADMIN_GRADE_DATA_ACCESS',
        resource: RESOURCES.GRADES,
        resourceId: examId,
        status: 'SUCCESS',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        metadata: { justification },
      });
    }

    return this.examsRepo.listReportCards(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      examId,
      scopeWhere,
      publishedOnly,
      pagination,
    );
  }

  async generateReportCardPdf(
    actor: AuthenticatedUser,
    examId: string,
    studentId: string,
    meta: ExamRequestMeta,
  ) {
    const scope = this.resolveScope(actor, RESOURCES.GRADES, ACTIONS.EXPORT);
    const justification = await this.enforceSuperAdminBreakGlass(actor, examId, meta);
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
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      metadata: { examId, studentId, ...(justification ? { justification } : {}) },
    });

    const enrollment = detail.card.student.enrollments[0];
    const className = enrollment
      ? `${enrollment.classSection.gradeLevel.name} - ${enrollment.classSection.name}`
      : 'Unassigned';

    const buffer = await this.pdfService.generatePdf({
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
        status: r.status,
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

  private async enforceSuperAdminBreakGlass(
    actor: AuthenticatedUser,
    resourceId: string,
    meta: ExamRequestMeta,
  ): Promise<string | undefined> {
    if (!actor.roleCodes.includes(ROLE_CODES.SUPER_ADMIN)) {
      return undefined;
    }
    const justification = meta.justification?.trim() ?? '';
    if (justification.length < 10) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'SUPER_ADMIN_BREAK_GLASS_REJECTED',
        resource: RESOURCES.GRADES,
        resourceId,
        status: 'DENIED',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        metadata: { reason: 'missing_or_short_justification' },
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Break-glass Super Admin grade access requires a justification (min 10 chars)',
      });
    }
    return justification;
  }

  private makeGradeCalculator =
    (boundaries: GradeBoundary[]) =>
    (marks: number, maxMarks: number, status: ResultStatus): string => {
      if (status === 'ABSENT') return 'AB';
      if (status === 'EXEMPT') return 'EX';
      const pct = maxMarks > 0 ? (marks / maxMarks) * 100 : 0;
      for (const b of boundaries) {
        if (pct >= b.minPercentage) return b.grade;
      }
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
        if (actor.childStudentIds) {
          return { studentId: { in: actor.childStudentIds } };
        }
        return {
          student: {
            guardians: {
              some: {
                deletedAt: null,
                ...(actor.guardianId ? { guardianId: actor.guardianId } : { guardian: { userId: actor.userId } }),
              },
            },
          },
        };
      case SCOPES.OWN:
        return actor.studentId
          ? { studentId: actor.studentId }
          : { student: { userId: actor.userId } };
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
        if (actor.childStudentIds) {
          return { studentId: { in: actor.childStudentIds } };
        }
        return {
          student: {
            guardians: {
              some: {
                deletedAt: null,
                ...(actor.guardianId ? { guardianId: actor.guardianId } : { guardian: { userId: actor.userId } }),
              },
            },
          },
        };
      case SCOPES.OWN:
        return actor.studentId
          ? { studentId: actor.studentId }
          : { student: { userId: actor.userId } };
    }
  }
}
