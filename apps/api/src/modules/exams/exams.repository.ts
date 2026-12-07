import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CreateExamInput, UpsertExamResultsInput } from '@sms/shared';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class ExamsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listExams(
    actor: RlsActorContext,
    params: { termId?: string; classSectionId?: string; publishedOnly: boolean },
  ) {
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
    computeGrade: (marks: number, maxMarks: number, isAbsent: boolean) => string,
    maxMarks: number,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const results = [];
      for (const entry of input.entries) {
        const gradeLetter = computeGrade(entry.marksObtained, maxMarks, entry.isAbsent);
        const rec = await tx.examResult.upsert({
          where: {
            examSubjectId_studentId: {
              examSubjectId: input.examSubjectId,
              studentId: entry.studentId,
            },
          },
          update: {
            marksObtained: entry.isAbsent ? 0 : entry.marksObtained,
            isAbsent: entry.isAbsent,
            gradeLetter,
            teacherRemarks: entry.teacherRemarks ?? null,
            enteredById: actor.userId,
          },
          create: {
            examSubjectId: input.examSubjectId,
            studentId: entry.studentId,
            marksObtained: entry.isAbsent ? 0 : entry.marksObtained,
            isAbsent: entry.isAbsent,
            gradeLetter,
            teacherRemarks: entry.teacherRemarks ?? null,
            enteredById: actor.userId,
          },
        });
        results.push(rec);
      }
      return results;
    });
  }

  async listResultsForExam(
    actor: RlsActorContext,
    examId: string,
    scopeWhere: Prisma.ExamResultWhereInput,
    publishedOnly: boolean,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.examResult.findMany({
        where: {
          ...scopeWhere,
          examSubject: {
            examId,
            ...(publishedOnly ? { exam: { publishedAt: { not: null } } } : {}),
          },
        },
        orderBy: [{ student: { firstName: 'asc' } }],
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
    computeGrade: (marks: number, maxMarks: number, isAbsent: boolean) => string,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const now = new Date();
      const exam = await tx.exam.update({
        where: { id: examId },
        data: { publishedAt: now },
        include: {
          subjects: {
            include: {
              results: true,
            },
          },
        },
      });

      const byStudent = new Map<string, { total: number; max: number }>();
      for (const es of exam.subjects) {
        for (const res of es.results) {
          const prev = byStudent.get(res.studentId) ?? { total: 0, max: 0 };
          prev.total += Number(res.marksObtained);
          prev.max += es.maxMarks;
          byStudent.set(res.studentId, prev);
        }
      }

      const sorted = [...byStudent.entries()]
        .map(([studentId, totals]) => {
          const pct = totals.max > 0 ? (totals.total / totals.max) * 100 : 0;
          return {
            studentId,
            totalMarks: totals.total,
            maxTotalMarks: totals.max,
            percentage: Number(pct.toFixed(2)),
            overallGrade: computeGrade(totals.total, totals.max || 1, false),
          };
        })
        .sort((a, b) => b.percentage - a.percentage);

      const cards = [];
      for (let i = 0; i < sorted.length; i++) {
        const s = sorted[i]!;
        const card = await tx.reportCard.upsert({
          where: { examId_studentId: { examId, studentId: s.studentId } },
          update: {
            totalMarks: s.totalMarks,
            maxTotalMarks: s.maxTotalMarks,
            percentage: s.percentage,
            overallGrade: s.overallGrade,
            rank: i + 1,
            publishedAt: now,
            generatedAt: now,
          },
          create: {
            examId,
            studentId: s.studentId,
            totalMarks: s.totalMarks,
            maxTotalMarks: s.maxTotalMarks,
            percentage: s.percentage,
            overallGrade: s.overallGrade,
            rank: i + 1,
            publishedAt: now,
          },
        });
        cards.push(card);
      }

      return { examId: exam.id, publishedAt: now, reportCardCount: cards.length };
    });
  }

  async listReportCards(
    actor: RlsActorContext,
    examId: string,
    scopeWhere: Prisma.ReportCardWhereInput,
    publishedOnly: boolean,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.reportCard.findMany({
        where: {
          examId,
          ...scopeWhere,
          ...(publishedOnly ? { publishedAt: { not: null } } : {}),
        },
        orderBy: [{ rank: 'asc' }],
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
          examId,
          studentId,
          ...scopeWhere,
          ...(publishedOnly ? { publishedAt: { not: null } } : {}),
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
