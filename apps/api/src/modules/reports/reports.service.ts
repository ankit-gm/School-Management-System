import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ERROR_CODES,
  RESOURCES,
  ROLE_CODES,
  toCsvString,
  type CreateReportExportJobInput,
  type ReportKey,
  type RunReportQueryInput,
} from '@sms/shared';
import type { Queue } from 'bullmq';
import { randomUUID } from 'crypto';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { StorageService } from '../../common/storage/storage.service';
import { AuditService } from '../audit/audit.service';
import {
  REPORT_CATALOG,
  ReportsRepository,
  SMALL_GROUP_THRESHOLD,
} from './reports.repository';

export interface ReportsRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

const REPORT_EXPORT_LINK_TTL_SECONDS = 300;

@Injectable()
export class ReportsService {
  constructor(
    private readonly repo: ReportsRepository,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    @InjectQueue('reports-export') private readonly exportQueue: Queue,
  ) {}

  getCatalogForActor(actor: AuthenticatedUser) {
    return Object.values(REPORT_CATALOG)
      .filter((def) => actor.roleCodes.some((r) => def.allowedRoles.includes(r)))
      .map((def) => ({
        key: def.key,
        title: def.title,
        description: def.description,
        smallGroupThreshold: def.smallGroupThreshold,
        columns: def.columns,
      }));
  }

  private async authorizeReportAccess(
    actor: AuthenticatedUser,
    reportKey: ReportKey,
    classSectionId: string | undefined,
    meta: ReportsRequestMeta,
  ): Promise<void> {
    const def = REPORT_CATALOG[reportKey];
    const hasAllowedRole = actor.roleCodes.some((r) => def.allowedRoles.includes(r));
    if (!hasAllowedRole) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'REPORT_ACCESS_DENIED',
        resource: RESOURCES.REPORTS_ANALYTICS,
        resourceId: reportKey,
        status: 'DENIED',
        ...meta,
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: `Role is not permitted to access fixed report '${reportKey}'`,
      });
    }

    // Teachers are strictly scoped to their own assigned classes (prevent probing unassigned classSectionId)
    const isAdminAcademic =
      actor.roleCodes.includes(ROLE_CODES.PRINCIPAL) ||
      actor.roleCodes.includes(ROLE_CODES.ACADEMIC_COORDINATOR);
    if (!isAdminAcademic && actor.roleCodes.includes(ROLE_CODES.TEACHER) && classSectionId) {
      const assigned = actor.staffProfileId
        ? await this.repo.isTeacherAssignedToClassSection(
            { userId: actor.userId, roleCodes: actor.roleCodes },
            actor.staffProfileId,
            classSectionId,
          )
        : false;
      if (!assigned) {
        await this.audit.log({
          actorUserId: actor.userId,
          actorEmail: actor.email,
          actorRole: actor.roleCodes.join(','),
          action: 'REPORT_CROSS_SCOPE_DENIED',
          resource: RESOURCES.REPORTS_ANALYTICS,
          resourceId: classSectionId,
          status: 'DENIED',
          ...meta,
        });
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Teachers may only query reports for assigned class sections',
        });
      }
    }
  }

  async runReport(
    actor: AuthenticatedUser,
    query: RunReportQueryInput,
    meta: ReportsRequestMeta,
  ) {
    await this.authorizeReportAccess(actor, query.reportKey, query.classSectionId, meta);
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    const startedAt = Date.now();
    const res = await this.repo.executeCatalogReport(rlsActor, query);
    const durationMs = Date.now() - startedAt;

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'REPORT_VIEWED',
      resource: RESOURCES.REPORTS_ANALYTICS,
      resourceId: query.reportKey,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        rowCount: res.rowCount,
        truncated: res.truncated,
        durationMs,
        smallGroupThreshold: SMALL_GROUP_THRESHOLD,
      },
    });

    return {
      reportKey: query.reportKey,
      smallGroupThreshold: SMALL_GROUP_THRESHOLD,
      durationMs,
      ...res,
    };
  }

  async exportReportCsv(
    actor: AuthenticatedUser,
    query: RunReportQueryInput,
    meta: ReportsRequestMeta,
  ) {
    await this.authorizeReportAccess(actor, query.reportKey, query.classSectionId, meta);
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    const res = await this.repo.executeCatalogReport(rlsActor, query);

    const csv = toCsvString(
      [...res.columns],
      res.rows.map((r) => res.columns.map((c) => r[c] ?? '')),
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'REPORT_CSV_EXPORTED',
      resource: RESOURCES.REPORTS_ANALYTICS,
      resourceId: query.reportKey,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        rowCount: res.rowCount,
        truncated: res.truncated,
        sensitiveFieldsExcluded: true,
      },
    });

    return {
      fileName: `report-${query.reportKey.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`,
      csv,
      rowCount: res.rowCount,
    };
  }

  async enqueueExportJob(
    actor: AuthenticatedUser,
    input: CreateReportExportJobInput,
    meta: ReportsRequestMeta,
  ) {
    await this.authorizeReportAccess(actor, input.reportKey, input.classSectionId, meta);
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };

    const jobRecord = await this.repo.createExportJobRecord(rlsActor, {
      reportKey: input.reportKey,
      format: input.format,
      filters: input as unknown as Prisma.InputJsonValue,
    });

    await this.exportQueue
      .add('reports-export-generate', {
        jobId: jobRecord.id,
        actorUserId: actor.userId,
        actorRoleCodes: actor.roleCodes,
        query: {
          reportKey: input.reportKey,
          academicYearId: input.academicYearId,
          classSectionId: input.classSectionId,
          fromDate: input.fromDate,
          toDate: input.toDate,
          limit: Math.min(input.limit, 1000),
        },
        format: input.format,
      })
      .catch(() => undefined);

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'REPORT_EXPORT_JOB_QUEUED',
      resource: RESOURCES.REPORTS_ANALYTICS,
      resourceId: jobRecord.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { reportKey: input.reportKey, format: input.format },
    });

    return jobRecord;
  }

  /**
   * Executes queued export strictly under the requesting user's own RLS identity
   * (never a system context).
   */
  async processAsyncExportJob(payload: {
    jobId: string;
    actorUserId: string;
    actorRoleCodes: string[];
    query: RunReportQueryInput;
    format: 'CSV' | 'JSON';
  }) {
    const callerRls = { userId: payload.actorUserId, roleCodes: payload.actorRoleCodes };
    const result = await this.repo.executeCatalogReport(callerRls, payload.query);
    const ext = payload.format === 'JSON' ? 'json' : 'csv';
    const objectKey = `reports-exports/${payload.actorUserId}/${randomUUID()}.${ext}`;
    const expiresAt = new Date(Date.now() + REPORT_EXPORT_LINK_TTL_SECONDS * 1000);

    const updated = await this.repo.completeExportJobRecord(callerRls, payload.jobId, {
      objectKey,
      rowCount: result.rowCount,
      expiresAt,
    });

    await this.audit.log({
      actorUserId: payload.actorUserId,
      actorRole: payload.actorRoleCodes.join(','),
      action: 'REPORT_EXPORT_JOB_COMPLETED',
      resource: RESOURCES.REPORTS_ANALYTICS,
      resourceId: payload.jobId,
      status: 'SUCCESS',
      metadata: { reportKey: payload.query.reportKey, rowCount: result.rowCount },
    });

    return updated;
  }

  listMyExportJobs(actor: AuthenticatedUser) {
    return this.repo.listMyExportJobs({ userId: actor.userId, roleCodes: actor.roleCodes });
  }

  async getExportJobDownloadUrl(
    actor: AuthenticatedUser,
    jobId: string,
    meta: ReportsRequestMeta,
  ) {
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    const job = await this.repo.findMyExportJobById(rlsActor, jobId);
    if (!job) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Report export job not found',
      });
    }
    if (job.status !== 'COMPLETED' || !job.objectKey || !job.expiresAt) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Report export job is not ready for download',
      });
    }
    if (job.expiresAt <= new Date()) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Expiring report export link has expired; queue a new export job',
      });
    }

    const remainingSeconds = Math.max(
      10,
      Math.floor((job.expiresAt.getTime() - Date.now()) / 1000),
    );
    const ext = job.format === 'JSON' ? 'json' : 'csv';
    const downloadUrl = await this.storage.getPresignedDownloadUrl(job.objectKey, {
      downloadFileName: `report-${job.reportKey.toLowerCase()}.${ext}`,
      expiresInSeconds: remainingSeconds,
    });
    await this.repo.markExportJobDownloaded(rlsActor, jobId);

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'REPORT_EXPORT_JOB_DOWNLOADED',
      resource: RESOURCES.REPORTS_ANALYTICS,
      resourceId: jobId,
      status: 'SUCCESS',
      ...meta,
    });

    return {
      downloadUrl,
      expiresAt: job.expiresAt.toISOString(),
      expiresInSeconds: remainingSeconds,
    };
  }
}
