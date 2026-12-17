import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  resolvePaginationParams,
  type CreateExamInput,
  type GradeBoundary,
  type PaginationQuery,
  type ResultStatus,
  type ReviseExamResultInput,
  type UpsertExamResultsInput,
} from '@sms/shared';
import { randomUUID } from 'crypto';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

export const DEFAULT_GRADE_BOUNDARIES: GradeBoundary[] = [
  { minPercentage: 90, grade: 'A+' },
  { minPercentage: 80, grade: 'A' },
  { minPercentage: 70, grade: 'B+' },
  { minPercentage: 60, grade: 'B' },
  { minPercentage: 50, grade: 'C' },
  { minPercentage: 35, grade: 'D' },
  { minPercentage: 0, grade: 'F' },
];

@Injectable()
export class ExamsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async getActiveGradeBoundaries(): Promise<GradeBoundary[]> {
    const scale = await this.prisma.gradeScale.findFirst({
      where: { isDefault: true },
      orderBy: { updatedAt: 'desc' },
    });
    if (!scale || !Array.isArray(scale.boundaries)) {
      return DEFAULT_GRADE_BOUNDARIES;
    }
    return [...(scale.boundaries as unknown as GradeBoundary[])].sort(
      (a, b) => b.minPercentage - a.minPercentage,
    );
  }

  async upsertGradeScale(name: string, boundaries: GradeBoundary[]) {
    const sorted = [...boundaries].sort((a, b) => b.minPercentage - a.minPercentage);
    return this.prisma.gradeScale.upsert({
      where: { name },
      update: { boundaries: sorted as unknown as Prisma.InputJsonValue, isDefault: true },
      create: { name, boundaries: sorted as unknown as Prisma.InputJsonValue, isDefault: true },
    });
  }

  async listExams(
    actor: RlsActorContext,
    params: { termId?: string; classSectionId?: string; publishedOnly: boolean; page?: number; limit?: number },
  ) {
    const { take, skip } = resolvePaginationParams(params, 20, 100);
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.exam.findMany({
        where: {
          deletedAt: null,
          ...(params.termId ? { termId: params.termId } : {}),
          ...(params.publishedOnly ? { publishedAt: { not: null } } : {}),
          ...(params.classSectionId
            ? { subjects: { some: { classSectionId: params.classSectionId } } }
            : {}),
        },
        orderBy: [{ startDate: 'desc' }],
        skip,
        take,
        include: {
          term: { include: { academicYear: true } },
          subjects: {
            include: {
              subject: true,
              classSection: { include: { gradeLevel: true } },
            },
          },
        },
      });
    });
  }

  async createExam(actor: RlsActorContext, input: CreateExamInput) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.exam.create({
        data: {
          termId: input.termId,
          name: input.name,
          type: input.type,
          startDate: new Date(`${input.startDate}T00:00:00.000Z`),
          endDate: new Date(`${input.endDate}T00:00:00.000Z`),
          ...(input.subjects && input.subjects.length > 0
            ? {
                subjects: {
                  create: input.subjects.map((s) => ({
                    classSectionId: s.classSectionId,
                    subjectId: s.subjectId,
                    maxMarks: s.maxMarks,
                    passingMarks: s.passingMarks,
                    examDate: new Date(`${s.examDate}T00:00:00.000Z`),
                  })),
                },
              }
            : {}),
        },
        include: {
          subjects: { include: { subject: true, classSection: { include: { gradeLevel: true } } } },
        },
      });
    });
  }

  async findExamSubject(actor: RlsActorContext, examSubjectId: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.examSubject.findUnique({
        where: { id: examSubjectId },
        include: {
          exam: true,
          classSection: { include: { subjectTeachers: { where: { deletedAt: null } } } },
        },
      });
    });
  }

  async upsertResults(
    actor: RlsActorContext,
    input: UpsertExamResultsInput,
    computeGrade: (marks: number, maxMarks: number, status: ResultStatus) => string,
    maxMarks: number,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const prepared = input.entries.map((entry) => {
        const status: ResultStatus = entry.status ?? (entry.isAbsent ? 'ABSENT' : 'GRADED');
        const marks = status === 'GRADED' ? entry.marksObtained : 0;
        const gradeLetter = computeGrade(marks, maxMarks, status);
        return {
          id: randomUUID(),
          studentId: entry.studentId,
          marks,
          status,
          isAbsent: status === 'ABSENT',
          gradeLetter,
          teacherRemarks: entry.teacherRemarks ?? null,
        };
      });

      if (prepared.length > 0) {
        await tx.$executeRaw`
          INSERT INTO exam_results (
            "id", "examSubjectId", "studentId", "marksObtained", "status",
            "isAbsent", "gradeLetter", "teacherRemarks", "enteredById", "createdAt", "updatedAt"
          )
          VALUES ${Prisma.join(
            prepared.map(
              (r) => Prisma.sql`(
                ${r.id}, ${input.examSubjectId}, ${r.studentId}, ${r.marks},
                ${r.status}::"ResultStatus", ${r.isAbsent}, ${r.gradeLetter},
                ${r.teacherRemarks}, ${actor.userId}, NOW(), NOW()
              )`,
            ),
          )}
          ON CONFLICT ("examSubjectId", "studentId")
          DO UPDATE SET
            "marksObtained" = EXCLUDED."marksObtained",
            "status" = EXCLUDED."status",
            "isAbsent" = EXCLUDED."isAbsent",
            "gradeLetter" = EXCLUDED."gradeLetter",
            "teacherRemarks" = EXCLUDED."teacherRemarks",
            "enteredById" = EXCLUDED."enteredById",
            "updatedAt" = NOW()
        `;
      }

      return tx.examResult.findMany({
        where: {
          examSubjectId: input.examSubjectId,
          studentId: { in: prepared.map((r) => r.studentId) },
        },
      });
    });
  }

  async reviseResultAndRecalculate(
    actor: RlsActorContext,
    resultId: string,
    input: ReviseExamResultInput,
    makeCalculator: (boundaries: GradeBoundary[]) => (marks: number, maxMarks: number, status: ResultStatus) => string,
    fallbackBoundaries: GradeBoundary[],
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.examResult.findUnique({
        where: { id: resultId },
        include: { examSubject: { include: { exam: true } } },
      });
      if (!existing) return null;

      const snapshot = Array.isArray(existing.examSubject.exam.gradeScaleSnapshot)
        ? (existing.examSubject.exam.gradeScaleSnapshot as unknown as GradeBoundary[])
        : fallbackBoundaries;
      const computeGrade = makeCalculator(snapshot);

      const marks = input.status === 'GRADED' ? input.marksObtained : 0;
      const gradeLetter = computeGrade(marks, existing.examSubject.maxMarks, input.status);

      const updated = await tx.examResult.update({
        where: { id: resultId },
        data: {
          marksObtained: marks,
          status: input.status,
          isAbsent: input.status === 'ABSENT',
          gradeLetter,
          ...(input.teacherRemarks !== undefined ? { teacherRemarks: input.teacherRemarks } : {}),
          enteredById: actor.userId,
        },
      });

      if (existing.examSubject.exam.publishedAt) {
        await this.recomputeExamReportCardsTx(
          tx,
          existing.examSubject.examId,
          existing.examSubject.exam.publishedAt,
          snapshot,
          computeGrade,
        );
      }

      return { existing, updated };
    });
  }

  async listResultsForExam(
    actor: RlsActorContext,
    examId: string,
    scopeWhere: Prisma.ExamResultWhereInput,
    publishedOnly: boolean,
    pagination?: Partial<PaginationQuery>,
  ) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.examResult.findMany({
        where: {
          AND: [
            scopeWhere,
            {
              examSubject: {
                examId,
                ...(publishedOnly ? { exam: { publishedAt: { not: null } } } : {}),
              },
            },
          ],
        },
        orderBy: [{ student: { firstName: 'asc' } }],
        skip,
        take,
        include: {
          student: { select: { id: true, admissionNumber: true, firstName: true, lastName: true } },
          examSubject: {
            include: {
              exam: { select: { id: true, name: true, publishedAt: true } },
              subject: { select: { id: true, code: true, name: true } },
              classSection: { include: { gradeLevel: true } },
            },
          },
        },
      });
    });
  }

  async publishExamAndGenerateReportCards(
    actor: RlsActorContext,
    examId: string,
    boundariesSnapshot: GradeBoundary[],
    computeGrade: (marks: number, maxMarks: number, status: ResultStatus) => string,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const now = new Date();
      const exam = await tx.exam.update({
        where: { id: examId },
        data: {
          publishedAt: now,
          gradeScaleSnapshot: boundariesSnapshot as unknown as Prisma.InputJsonValue,
        },
      });

      const reportCardCount = await this.recomputeExamReportCardsTx(
        tx,
        examId,
        now,
        boundariesSnapshot,
        computeGrade,
      );
      return { examId: exam.id, publishedAt: now, reportCardCount };
    });
  }

  private async recomputeExamReportCardsTx(
    tx: Prisma.TransactionClient,
    examId: string,
    publishedAt: Date,
    boundariesSnapshot: GradeBoundary[],
    computeGrade: (marks: number, maxMarks: number, status: ResultStatus) => string,
  ): Promise<number> {
    const subjects = await tx.examSubject.findMany({
      where: { examId },
      include: { results: true },
    });

    const byStudent = new Map<string, { total: number; max: number; hasNonExempt: boolean }>();
    for (const es of subjects) {
      for (const res of es.results) {
        const prev = byStudent.get(res.studentId) ?? { total: 0, max: 0, hasNonExempt: false };
        if (res.status !== 'EXEMPT') {
          prev.total += Number(res.marksObtained);
          prev.max += es.maxMarks;
          prev.hasNonExempt = true;
        }
        byStudent.set(res.studentId, prev);
      }
    }

    const sorted = [...byStudent.entries()]
      .map(([studentId, totals]) => {
        const pct = totals.max > 0 ? (totals.total / totals.max) * 100 : 0;
        const overallGrade = totals.hasNonExempt
          ? computeGrade(totals.total, totals.max || 1, 'GRADED')
          : 'EX';
        return {
          studentId,
          totalMarks: totals.total,
          maxTotalMarks: totals.max,
          percentage: Number(pct.toFixed(2)),
          overallGrade,
        };
      })
      .sort((a, b) => b.percentage - a.percentage);

    const snapshotJson = JSON.stringify(boundariesSnapshot);
    const BATCH_SIZE = 500;
    for (let offset = 0; offset < sorted.length; offset += BATCH_SIZE) {
      const chunk = sorted.slice(offset, offset + BATCH_SIZE);
      await tx.$executeRaw`
        INSERT INTO report_cards (
          "id", "examId", "studentId", "totalMarks", "maxTotalMarks",
          "percentage", "overallGrade", "rank", "gradeScaleSnapshot",
          "publishedAt", "generatedAt", "createdAt", "updatedAt"
        )
        VALUES ${Prisma.join(
          chunk.map(
            (s, idx) => Prisma.sql`(
              ${randomUUID()}, ${examId}, ${s.studentId}, ${s.totalMarks}, ${s.maxTotalMarks},
              ${s.percentage}, ${s.overallGrade}, ${offset + idx + 1}, ${snapshotJson}::jsonb,
              ${publishedAt}, NOW(), NOW(), NOW()
            )`,
          ),
        )}
        ON CONFLICT ("examId", "studentId")
        DO UPDATE SET
          "totalMarks" = EXCLUDED."totalMarks",
          "maxTotalMarks" = EXCLUDED."maxTotalMarks",
          "percentage" = EXCLUDED."percentage",
          "overallGrade" = EXCLUDED."overallGrade",
          "rank" = EXCLUDED."rank",
          "gradeScaleSnapshot" = EXCLUDED."gradeScaleSnapshot",
          "publishedAt" = EXCLUDED."publishedAt",
          "generatedAt" = NOW(),
          "updatedAt" = NOW()
      `;
    }

    return sorted.length;
  }

  async listReportCards(
    actor: RlsActorContext,
    examId: string,
    scopeWhere: Prisma.ReportCardWhereInput,
    publishedOnly: boolean,
    pagination?: Partial<PaginationQuery>,
  ) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.reportCard.findMany({
        where: {
          AND: [
            scopeWhere,
            {
              examId,
              ...(publishedOnly ? { publishedAt: { not: null } } : {}),
            },
          ],
        },
        orderBy: [{ rank: 'asc' }],
        skip,
        take,
        include: {
          student: {
            select: {
              id: true,
              admissionNumber: true,
              firstName: true,
              lastName: true,
              enrollments: {
                where: { deletedAt: null, status: 'ACTIVE' },
                include: { classSection: { include: { gradeLevel: true, academicYear: true } } },
              },
            },
          },
          exam: { select: { id: true, name: true, publishedAt: true } },
        },
      });
    });
  }

  async findReportCardDetail(
    actor: RlsActorContext,
    examId: string,
    studentId: string,
    scopeWhere: Prisma.ReportCardWhereInput,
    publishedOnly: boolean,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const card = await tx.reportCard.findFirst({
        where: {
          AND: [
            scopeWhere,
            {
              examId,
              studentId,
              ...(publishedOnly ? { publishedAt: { not: null } } : {}),
            },
          ],
        },
        include: {
          exam: { include: { term: { include: { academicYear: true } } } },
          student: {
            include: {
              enrollments: {
                where: { deletedAt: null, status: 'ACTIVE' },
                include: { classSection: { include: { gradeLevel: true } } },
              },
            },
          },
        },
      });
      if (!card) return null;

      const results = await tx.examResult.findMany({
        where: {
          studentId,
          examSubject: { examId },
        },
        include: {
          examSubject: { include: { subject: true } },
        },
      });

      return { card, results };
    });
  }
}
