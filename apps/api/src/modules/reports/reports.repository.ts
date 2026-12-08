import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ROLE_CODES, type ReportKey, type RunReportQueryInput } from '@sms/shared';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

export interface CatalogReportDefinition {
  key: ReportKey;
  title: string;
  description: string;
  allowedRoles: readonly string[];
  smallGroupThreshold: number;
  columns: readonly string[];
}

export const SMALL_GROUP_THRESHOLD = 5;

export const REPORT_CATALOG: Record<ReportKey, CatalogReportDefinition> = {
  ATTENDANCE_SUMMARY: {
    key: 'ATTENDANCE_SUMMARY',
    title: 'Attendance Summary by Class & Status',
    description: 'Aggregated attendance counts per class section and status with <5 small-group suppression.',
    allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER],
    smallGroupThreshold: SMALL_GROUP_THRESHOLD,
    columns: ['classSection', 'status', 'studentCount', 'suppressed', 'displayCount'],
  },
  ACADEMIC_PERFORMANCE: {
    key: 'ACADEMIC_PERFORMANCE',
    title: 'Published Exam Performance Summary',
    description: 'Aggregated published exam scores by section, subject, and grade letter with <5 suppression.',
    allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACADEMIC_COORDINATOR, ROLE_CODES.TEACHER],
    smallGroupThreshold: SMALL_GROUP_THRESHOLD,
    columns: ['examName', 'classSection', 'subjectName', 'gradeLetter', 'studentCount', 'avgMarks', 'suppressed', 'displayCount'],
  },
  FEES_COLLECTION: {
    key: 'FEES_COLLECTION',
    title: 'Fee Invoices & Collections Summary',
    description: 'Aggregated billed, collected, and outstanding fee balances grouped by academic year and invoice status.',
    allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ACCOUNTANT],
    smallGroupThreshold: SMALL_GROUP_THRESHOLD,
    columns: ['academicYear', 'status', 'invoiceCount', 'billedTotal', 'paidTotal', 'outstandingTotal'],
  },
  ADMISSIONS_PIPELINE: {
    key: 'ADMISSIONS_PIPELINE',
    title: 'Admissions Funnel & Conversion Summary',
    description: 'Aggregated admissions applications grouped by grade level and stage with <5 suppression.',
    allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.ADMISSIONS],
    smallGroupThreshold: SMALL_GROUP_THRESHOLD,
    columns: ['academicYear', 'gradeLevel', 'status', 'applicationCount', 'suppressed', 'displayCount'],
  },
  LIBRARY_CIRCULATION: {
    key: 'LIBRARY_CIRCULATION',
    title: 'Library Circulation & Fine Routing Summary',
    description: 'Aggregated active/returned/overdue loans and library fine settlement totals by status.',
    allowedRoles: [ROLE_CODES.PRINCIPAL, ROLE_CODES.LIBRARIAN, ROLE_CODES.ACCOUNTANT],
    smallGroupThreshold: SMALL_GROUP_THRESHOLD,
    columns: ['metricType', 'status', 'recordCount', 'totalAmount'],
  },
  SYSTEM_AUDIT_SUMMARY: {
    key: 'SYSTEM_AUDIT_SUMMARY',
    title: 'System Security & Audit Summary',
    description: 'Aggregated security and authorization audit events grouped by resource, action, and outcome.',
    allowedRoles: [ROLE_CODES.SUPER_ADMIN, ROLE_CODES.PRINCIPAL],
    smallGroupThreshold: SMALL_GROUP_THRESHOLD,
    columns: ['resource', 'action', 'status', 'eventCount'],
  },
};

function suppressSmallCount(count: number, threshold = SMALL_GROUP_THRESHOLD) {
  const suppressed = count > 0 && count < threshold;
  return {
    suppressed,
    count: suppressed ? null : count,
    displayCount: suppressed ? `<${threshold}` : String(count),
  };
}

@Injectable()
export class ReportsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async isTeacherAssignedToClassSection(
    actor: RlsActorContext,
    staffProfileId: string,
    classSectionId: string,
  ): Promise<boolean> {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const found = await tx.classSection.findFirst({
        where: {
          id: classSectionId,
          deletedAt: null,
          OR: [
            { classTeacherId: staffProfileId },
            { subjectTeachers: { some: { staffProfileId, deletedAt: null } } },
          ],
        },
        select: { id: true },
      });
      return Boolean(found);
    });
  }

  /**
   * Executes every report strictly inside the caller's own PostgreSQL RLS context.
   * Never uses any SYSTEM_* context.
   */
  async executeCatalogReport(
    actor: RlsActorContext,
    query: RunReportQueryInput,
  ): Promise<{
    columns: readonly string[];
    rows: Array<Record<string, string | number | boolean | null>>;
    rowCount: number;
    truncated: boolean;
  }> {
    const def = REPORT_CATALOG[query.reportKey];
    const limit = Math.min(query.limit ?? 200, 1000);
    const fromDate = query.fromDate ? new Date(`${query.fromDate}T00:00:00.000Z`) : undefined;
    const toDate = query.toDate ? new Date(`${query.toDate}T23:59:59.999Z`) : undefined;

    return this.prisma.withRlsContext(actor, async (tx) => {
      let rows: Array<Record<string, string | number | boolean | null>> = [];

      if (query.reportKey === 'ATTENDANCE_SUMMARY') {
        const records = await tx.attendanceRecord.findMany({
          where: {
            session: {
              ...(query.classSectionId ? { classSectionId: query.classSectionId } : {}),
              ...(query.academicYearId
                ? { classSection: { academicYearId: query.academicYearId } }
                : {}),
              ...(fromDate || toDate
                ? {
                    date: {
                      ...(fromDate ? { gte: fromDate } : {}),
                      ...(toDate ? { lte: toDate } : {}),
                    },
                  }
                : {}),
            },
          },
          select: {
            status: true,
            session: {
              select: {
                classSection: {
                  select: { name: true, gradeLevel: { select: { name: true } } },
                },
              },
            },
          },
          take: limit * 5,
        });

        const buckets = new Map<string, { classSection: string; status: string; count: number }>();
        for (const r of records) {
          const csLabel = `${r.session.classSection.gradeLevel.name} ${r.session.classSection.name}`;
          const key = `${csLabel}|${r.status}`;
          const prev = buckets.get(key) ?? { classSection: csLabel, status: r.status, count: 0 };
          prev.count += 1;
          buckets.set(key, prev);
        }

        rows = Array.from(buckets.values()).map((b) => {
          const sup = suppressSmallCount(b.count);
          return {
            classSection: b.classSection,
            status: b.status,
            studentCount: sup.count,
            suppressed: sup.suppressed,
            displayCount: sup.displayCount,
          };
        });
      } else if (query.reportKey === 'ACADEMIC_PERFORMANCE') {
        const results = await tx.examResult.findMany({
          where: {
            examSubject: {
              exam: { publishedAt: { not: null }, deletedAt: null },
              ...(query.classSectionId ? { classSectionId: query.classSectionId } : {}),
              ...(query.academicYearId
                ? { classSection: { academicYearId: query.academicYearId } }
                : {}),
            },
          },
          select: {
            marksObtained: true,
            gradeLetter: true,
            examSubject: {
              select: {
                exam: { select: { name: true } },
                subject: { select: { name: true } },
                classSection: {
                  select: { name: true, gradeLevel: { select: { name: true } } },
                },
              },
            },
          },
          take: limit * 5,
        });

        const buckets = new Map<
          string,
          {
            examName: string;
            classSection: string;
            subjectName: string;
            gradeLetter: string;
            count: number;
            sumMarks: number;
          }
        >();
        for (const r of results) {
          const cs = `${r.examSubject.classSection.gradeLevel.name} ${r.examSubject.classSection.name}`;
          const key = `${r.examSubject.exam.name}|${cs}|${r.examSubject.subject.name}|${r.gradeLetter}`;
          const prev = buckets.get(key) ?? {
            examName: r.examSubject.exam.name,
            classSection: cs,
            subjectName: r.examSubject.subject.name,
            gradeLetter: r.gradeLetter,
            count: 0,
            sumMarks: 0,
          };
          prev.count += 1;
          prev.sumMarks += Number(r.marksObtained);
          buckets.set(key, prev);
        }

        rows = Array.from(buckets.values()).map((b) => {
          const sup = suppressSmallCount(b.count);
          return {
            examName: b.examName,
            classSection: b.classSection,
            subjectName: b.subjectName,
            gradeLetter: b.gradeLetter,
            studentCount: sup.count,
            avgMarks: sup.suppressed ? null : Number((b.sumMarks / b.count).toFixed(2)),
            suppressed: sup.suppressed,
            displayCount: sup.displayCount,
          };
        });
      } else if (query.reportKey === 'FEES_COLLECTION') {
        const invoices = await tx.invoice.findMany({
          where: {
            deletedAt: null,
            ...(query.academicYearId ? { academicYearId: query.academicYearId } : {}),
            ...(fromDate || toDate
              ? {
                  dueDate: {
                    ...(fromDate ? { gte: fromDate } : {}),
                    ...(toDate ? { lte: toDate } : {}),
                  },
                }
              : {}),
          },
          select: {
            status: true,
            totalAmount: true,
            paidAmount: true,
            academicYear: { select: { name: true } },
          },
          take: limit * 5,
        });

        const buckets = new Map<
          string,
          { academicYear: string; status: string; invoiceCount: number; billedTotal: number; paidTotal: number }
        >();
        for (const inv of invoices) {
          const key = `${inv.academicYear.name}|${inv.status}`;
          const prev = buckets.get(key) ?? {
            academicYear: inv.academicYear.name,
            status: inv.status,
            invoiceCount: 0,
            billedTotal: 0,
            paidTotal: 0,
          };
          prev.invoiceCount += 1;
          prev.billedTotal += Number(inv.totalAmount);
          prev.paidTotal += Number(inv.paidAmount);
          buckets.set(key, prev);
        }

        rows = Array.from(buckets.values()).map((b) => ({
          academicYear: b.academicYear,
          status: b.status,
          invoiceCount: b.invoiceCount,
          billedTotal: Number(b.billedTotal.toFixed(2)),
          paidTotal: Number(b.paidTotal.toFixed(2)),
          outstandingTotal: Number(Math.max(0, b.billedTotal - b.paidTotal).toFixed(2)),
        }));
      } else if (query.reportKey === 'ADMISSIONS_PIPELINE') {
        const apps = await tx.admissionApplication.findMany({
          where: {
            deletedAt: null,
            ...(query.academicYearId ? { academicYearId: query.academicYearId } : {}),
            ...(fromDate || toDate
              ? {
                  createdAt: {
                    ...(fromDate ? { gte: fromDate } : {}),
                    ...(toDate ? { lte: toDate } : {}),
                  },
                }
              : {}),
          },
          select: {
            status: true,
            academicYear: { select: { name: true } },
            targetGrade: { select: { name: true } },
          },
          take: limit * 5,
        });

        const buckets = new Map<
          string,
          { academicYear: string; gradeLevel: string; status: string; count: number }
        >();
        for (const a of apps) {
          const key = `${a.academicYear.name}|${a.targetGrade.name}|${a.status}`;
          const prev = buckets.get(key) ?? {
            academicYear: a.academicYear.name,
            gradeLevel: a.targetGrade.name,
            status: a.status,
            count: 0,
          };
          prev.count += 1;
          buckets.set(key, prev);
        }

        rows = Array.from(buckets.values()).map((b) => {
          const sup = suppressSmallCount(b.count);
          return {
            academicYear: b.academicYear,
            gradeLevel: b.gradeLevel,
            status: b.status,
            applicationCount: sup.count,
            suppressed: sup.suppressed,
            displayCount: sup.displayCount,
          };
        });
      } else if (query.reportKey === 'LIBRARY_CIRCULATION') {
        const [loans, fines] = await Promise.all([
          tx.bookLoan.findMany({
            select: { dueAt: true, returnedAt: true },
            take: limit * 5,
          }),
          tx.libraryFine.findMany({
            select: { status: true, amount: true },
            take: limit * 5,
          }),
        ]);

        const now = new Date();
        let activeLoans = 0;
        let overdueLoans = 0;
        let returnedLoans = 0;
        for (const l of loans) {
          if (l.returnedAt) returnedLoans += 1;
          else if (l.dueAt < now) overdueLoans += 1;
          else activeLoans += 1;
        }

        rows = [
          { metricType: 'LOANS', status: 'ACTIVE', recordCount: activeLoans, totalAmount: 0 },
          { metricType: 'LOANS', status: 'OVERDUE', recordCount: overdueLoans, totalAmount: 0 },
          { metricType: 'LOANS', status: 'RETURNED', recordCount: returnedLoans, totalAmount: 0 },
        ];

        const fineBuckets = new Map<string, { count: number; total: number }>();
        for (const f of fines) {
          const prev = fineBuckets.get(f.status) ?? { count: 0, total: 0 };
          prev.count += 1;
          prev.total += Number(f.amount);
          fineBuckets.set(f.status, prev);
        }
        for (const [status, stats] of fineBuckets.entries()) {
          rows.push({
            metricType: 'FINES',
            status,
            recordCount: stats.count,
            totalAmount: Number(stats.total.toFixed(2)),
          });
        }
      } else if (query.reportKey === 'SYSTEM_AUDIT_SUMMARY') {
        const logs = await tx.auditLog.findMany({
          where:
            fromDate || toDate
              ? {
                  createdAt: {
                    ...(fromDate ? { gte: fromDate } : {}),
                    ...(toDate ? { lte: toDate } : {}),
                  },
                }
              : undefined,
          select: { resource: true, action: true, status: true },
          take: limit * 5,
        });

        const buckets = new Map<string, { resource: string; action: string; status: string; count: number }>();
        for (const l of logs) {
          const key = `${l.resource}|${l.action}|${l.status}`;
          const prev = buckets.get(key) ?? {
            resource: l.resource,
            action: l.action,
            status: l.status,
            count: 0,
          };
          prev.count += 1;
          buckets.set(key, prev);
        }

        rows = Array.from(buckets.values()).map((b) => ({
          resource: b.resource,
          action: b.action,
          status: b.status,
          eventCount: b.count,
        }));
      }

      const truncated = rows.length > limit;
      const cappedRows = rows.slice(0, limit);
      return {
        columns: def.columns,
        rows: cappedRows,
        rowCount: cappedRows.length,
        truncated,
      };
    });
  }

  createExportJobRecord(
    actor: RlsActorContext,
    data: { reportKey: string; format: string; filters: Prisma.InputJsonValue },
  ) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.reportExportJob.create({
        data: {
          reportKey: data.reportKey,
          format: data.format,
          requestedById: actor.userId,
          actorRoleCodes: actor.roleCodes.join(','),
          filters: data.filters,
          status: 'QUEUED',
        },
      }),
    );
  }

  completeExportJobRecord(
    actor: RlsActorContext,
    jobId: string,
    data: { objectKey: string; rowCount: number; expiresAt: Date },
  ) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.reportExportJob.update({
        where: { id: jobId },
        data: {
          status: 'COMPLETED',
          objectKey: data.objectKey,
          rowCount: data.rowCount,
          expiresAt: data.expiresAt,
          completedAt: new Date(),
        },
      }),
    );
  }

  listMyExportJobs(actor: RlsActorContext) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.reportExportJob.findMany({
        where: { requestedById: actor.userId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    );
  }

  findMyExportJobById(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.reportExportJob.findFirst({
        where: { id, requestedById: actor.userId },
      }),
    );
  }

  markExportJobDownloaded(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.reportExportJob.update({
        where: { id },
        data: { downloadedAt: new Date() },
      }),
    );
  }
}
