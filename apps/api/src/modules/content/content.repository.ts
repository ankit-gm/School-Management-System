import { Injectable } from '@nestjs/common';
import type { ContentEntityType, ContentVersionAction, Prisma } from '@prisma/client';
import {
  resolvePaginationParams,
  type PaginationQuery,
} from '@sms/shared';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';
import type { PiiScanReferenceData } from './content-pii-scanner.service';

const SYSTEM_PII_SCAN_ACTOR: RlsActorContext = {
  userId: '00000000-0000-0000-0000-000000000000',
  roleCodes: ['SYSTEM_CONTENT_PII_SCAN'],
};

const SYSTEM_CONSENT_CHECK_ACTOR: RlsActorContext = {
  userId: '00000000-0000-0000-0000-000000000000',
  roleCodes: ['SYSTEM_PRIVACY'],
};

const SYSTEM_SCHEDULER_ACTOR: RlsActorContext = {
  userId: '00000000-0000-0000-0000-000000000000',
  roleCodes: ['SYSTEM_CONTENT_SCHEDULER'],
};

@Injectable()
export class ContentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async getPiiScanReferenceData(): Promise<PiiScanReferenceData> {
    return this.prisma.withRlsContext(SYSTEM_PII_SCAN_ACTOR, async (tx) => {
      // Narrow zero-arg SECURITY DEFINER function returning ONLY student names & class labels
      const rows = await tx.$queryRaw<Array<{ kind: string; label: string }>>`
        SELECT kind, label FROM public.sms_content_pii_scan_terms()
      `;

      const students: PiiScanReferenceData['students'] = [];
      const classPatterns = new Set<string>();

      for (const row of rows) {
        if (row.kind === 'STUDENT_NAME') {
          const parts = row.label.trim().split(/\s+/);
          const firstName = parts[0] ?? '';
          const lastName = parts.slice(1).join(' ');
          if (firstName || lastName) {
            students.push({ firstName, lastName, admissionNumber: '' });
          }
        } else if (row.kind === 'CLASS_SECTION') {
          const [rawGradeName = '', rawGradeCode = '', rawSectionName = ''] = row.label.split('|');
          const gName = rawGradeName.trim();
          const sName = rawSectionName.trim();
          if (gName && sName) {
            classPatterns.add(`${gName}-${sName}`);
            classPatterns.add(`${gName} ${sName}`);
            classPatterns.add(`${gName}${sName}`);
          }
          const numMatch = /(\d+)/.exec(gName) ?? /(\d+)/.exec(rawGradeCode);
          if (numMatch && sName) {
            const num = numMatch[1]!;
            classPatterns.add(`Class ${num}-${sName}`);
            classPatterns.add(`Class ${num} ${sName}`);
            classPatterns.add(`Class ${num}${sName}`);
          }
        }
      }

      return {
        students,
        classPatterns: [...classPatterns],
      };
    });
  }

  async verifyStudentsMediaConsent(studentIds: string[]): Promise<{
    allConsented: boolean;
    missingCount: number;
  }> {
    const consentedSet = await this.getConsentedStudentIdSet(studentIds);
    const unique = [...new Set(studentIds)];
    const missingCount = unique.filter((id) => !consentedSet.has(id)).length;
    return {
      allConsented: missingCount === 0,
      missingCount,
    };
  }

  async getConsentedStudentIdSet(studentIds: string[]): Promise<Set<string>> {
    const unique = [...new Set(studentIds)];
    if (unique.length === 0) {
      return new Set<string>();
    }

    return this.prisma.withRlsContext(SYSTEM_CONSENT_CHECK_ACTOR, async (tx) => {
      const activeStudents = await tx.student.findMany({
        where: { id: { in: unique }, deletedAt: null },
        select: { id: true },
      });
      const activeSet = new Set(activeStudents.map((s) => s.id));
      if (activeSet.size === 0) {
        return new Set<string>();
      }

      const consents = await tx.parentalConsent.findMany({
        where: {
          studentId: { in: [...activeSet] },
          purpose: 'MEDIA_COMMUNICATION',
          status: 'GRANTED',
          withdrawnAt: null,
        },
        select: { studentId: true },
      });
      return new Set(consents.map((c) => c.studentId));
    });
  }

  async appendVersionTx(
    tx: Prisma.TransactionClient,
    params: {
      entityType: ContentEntityType;
      entityId: string;
      versionNumber: number;
      action: ContentVersionAction;
      snapshotJson: unknown;
      changeNote?: string;
      actorUserId: string;
    },
  ) {
    return tx.publicContentVersion.create({
      data: {
        entityType: params.entityType,
        entityId: params.entityId,
        versionNumber: params.versionNumber,
        action: params.action,
        snapshotJson: params.snapshotJson as Prisma.InputJsonValue,
        changeNote: params.changeNote ?? null,
        actorUserId: params.actorUserId,
      },
    });
  }

  withActorTx<T>(actor: RlsActorContext, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.withRlsContext(actor, fn);
  }

  listVersions(
    actor: RlsActorContext,
    entityType: ContentEntityType,
    entityId: string,
    query?: Partial<PaginationQuery>,
  ) {
    const { take, skip, page } = resolvePaginationParams(query, 25, 100);
    return this.prisma.withRlsContext(actor, async (tx) => {
      const where = { entityType, entityId };
      const [items, total] = await Promise.all([
        tx.publicContentVersion.findMany({
          where,
          orderBy: { versionNumber: 'desc' },
          skip,
          take,
        }),
        tx.publicContentVersion.count({ where }),
      ]);
      return { items, page, limit: take, total };
    });
  }

  /**
   * Transitions APPROVED_SCHEDULED -> PUBLISHED (publishAt <= now) and
   * PUBLISHED -> UNPUBLISHED (unpublishAt <= now) under SYSTEM_CONTENT_SCHEDULER.
   */
  async runScheduledTransitions(): Promise<{
    publishedCount: number;
    unpublishedCount: number;
    affectedTypes: string[];
  }> {
    const now = new Date();
    return this.prisma.withRlsContext(SYSTEM_SCHEDULER_ACTOR, async (tx) => {
      let publishedCount = 0;
      let unpublishedCount = 0;
      const affectedTypes: string[] = [];

      const runTable = async (
        entityType: ContentEntityType,
        findPublishDue: () => Promise<Array<{ id: string; version: number }>>,
        markPublished: (id: string, nextVersion: number) => Promise<unknown>,
        findUnpublishDue: () => Promise<Array<{ id: string; version: number }>>,
        markUnpublished: (id: string, nextVersion: number) => Promise<unknown>,
      ) => {
        const toPublish = await findPublishDue();
        for (const row of toPublish) {
          const nextVer = row.version + 1;
          const updated = await markPublished(row.id, nextVer);
          await this.appendVersionTx(tx, {
            entityType,
            entityId: row.id,
            versionNumber: nextVer,
            action: 'PUBLISH',
            snapshotJson: updated,
            changeNote: 'Scheduled publication activated',
            actorUserId: SYSTEM_SCHEDULER_ACTOR.userId,
          });
          publishedCount++;
          affectedTypes.push(entityType);
        }

        const toUnpublish = await findUnpublishDue();
        for (const row of toUnpublish) {
          const nextVer = row.version + 1;
          const updated = await markUnpublished(row.id, nextVer);
          await this.appendVersionTx(tx, {
            entityType,
            entityId: row.id,
            versionNumber: nextVer,
            action: 'UNPUBLISH',
            snapshotJson: updated,
            changeNote: 'Scheduled unpublish window reached',
            actorUserId: SYSTEM_SCHEDULER_ACTOR.userId,
          });
          unpublishedCount++;
          affectedTypes.push(entityType);
        }
      };

      await runTable(
        'PAGE',
        () =>
          tx.publicPage.findMany({
            where: { status: 'APPROVED_SCHEDULED', deletedAt: null, publishAt: { lte: now } },
            select: { id: true, version: true },
          }),
        (id, version) =>
          tx.publicPage.update({
            where: { id },
            data: { status: 'PUBLISHED', publishedAt: now, version },
          }),
        () =>
          tx.publicPage.findMany({
            where: { status: 'PUBLISHED', deletedAt: null, unpublishAt: { lte: now } },
            select: { id: true, version: true },
          }),
        (id, version) =>
          tx.publicPage.update({
            where: { id },
            data: { status: 'UNPUBLISHED', version },
          }),
      );

      await runTable(
        'NEWS',
        () =>
          tx.publicNewsPost.findMany({
            where: { status: 'APPROVED_SCHEDULED', deletedAt: null, publishAt: { lte: now } },
            select: { id: true, version: true },
          }),
        (id, version) =>
          tx.publicNewsPost.update({
            where: { id },
            data: { status: 'PUBLISHED', publishedAt: now, version },
          }),
        () =>
          tx.publicNewsPost.findMany({
            where: { status: 'PUBLISHED', deletedAt: null, unpublishAt: { lte: now } },
            select: { id: true, version: true },
          }),
        (id, version) =>
          tx.publicNewsPost.update({
            where: { id },
            data: { status: 'UNPUBLISHED', version },
          }),
      );

      await runTable(
        'EVENT',
        () =>
          tx.publicEvent.findMany({
            where: { status: 'APPROVED_SCHEDULED', deletedAt: null, publishAt: { lte: now } },
            select: { id: true, version: true },
          }),
        (id, version) =>
          tx.publicEvent.update({
            where: { id },
            data: { status: 'PUBLISHED', publishedAt: now, version },
          }),
        () =>
          tx.publicEvent.findMany({
            where: { status: 'PUBLISHED', deletedAt: null, unpublishAt: { lte: now } },
            select: { id: true, version: true },
          }),
        (id, version) =>
          tx.publicEvent.update({
            where: { id },
            data: { status: 'UNPUBLISHED', version },
          }),
      );

      await runTable(
        'NOTICE',
        () =>
          tx.publicNotice.findMany({
            where: { status: 'APPROVED_SCHEDULED', deletedAt: null, publishAt: { lte: now } },
            select: { id: true, version: true },
          }),
        (id, version) =>
          tx.publicNotice.update({
            where: { id },
            data: { status: 'PUBLISHED', publishedAt: now, version },
          }),
        () =>
          tx.publicNotice.findMany({
            where: { status: 'PUBLISHED', deletedAt: null, unpublishAt: { lte: now } },
            select: { id: true, version: true },
          }),
        (id, version) =>
          tx.publicNotice.update({
            where: { id },
            data: { status: 'UNPUBLISHED', version },
          }),
      );

      await runTable(
        'JOB_POSTING',
        () =>
          tx.publicJobPosting.findMany({
            where: { status: 'APPROVED_SCHEDULED', deletedAt: null, publishAt: { lte: now } },
            select: { id: true, version: true },
          }),
        (id, version) =>
          tx.publicJobPosting.update({
            where: { id },
            data: { status: 'PUBLISHED', publishedAt: now, version },
          }),
        () =>
          tx.publicJobPosting.findMany({
            where: { status: 'PUBLISHED', deletedAt: null, unpublishAt: { lte: now } },
            select: { id: true, version: true },
          }),
        (id, version) =>
          tx.publicJobPosting.update({
            where: { id },
            data: { status: 'UNPUBLISHED', version },
          }),
      );

      return {
        publishedCount,
        unpublishedCount,
        affectedTypes: [...new Set(affectedTypes)],
      };
    });
  }
}
