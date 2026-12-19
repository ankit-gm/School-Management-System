import { Injectable } from '@nestjs/common';
import {
  resolvePaginationParams,
  type PaginationQuery,
  type UpdateCareerApplicationInput,
  type UpdateContactInboxInput,
} from '@sms/shared';
import { randomUUID } from 'crypto';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';
import { PublicPrismaService } from '../../common/prisma/public-prisma.service';

const PUBLIC_INBOX_ACTOR: RlsActorContext = {
  userId: '00000000-0000-0000-0000-000000000000',
  roleCodes: ['PUBLIC_INBOX_INTAKE'],
};

@Injectable()
export class PublicInboxRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publicPrisma: PublicPrismaService,
  ) {}

  async createContactSubmission(params: {
    ticketNumber: string;
    senderName: string;
    senderEmail: string;
    senderPhone?: string;
    subject: string;
    message: string;
    locale: 'en' | 'hi';
    ipHash: string | null;
    retentionExpiresAt: Date;
  }): Promise<{ ticketNumber: string }> {
    const id = randomUUID();
    const now = new Date();
    await this.publicPrisma.withRlsContext(PUBLIC_INBOX_ACTOR, async (tx) => {
      // PUBLIC_INBOX_INTAKE intentionally holds INSERT-only permission without SELECT/RETURNING
      await tx.$executeRaw`
        INSERT INTO "public_contact_submissions" (
          "id", "ticketNumber", "senderName", "senderEmail", "senderPhone",
          "subject", "message", "locale", "status", "ipHash",
          "retentionExpiresAt", "createdAt", "updatedAt"
        ) VALUES (
          ${id}, ${params.ticketNumber}, ${params.senderName}, ${params.senderEmail.toLowerCase()},
          ${params.senderPhone ?? null}, ${params.subject}, ${params.message},
          ${params.locale}, 'NEW'::"ContactStatus", ${params.ipHash},
          ${params.retentionExpiresAt}, ${now}, ${now}
        )
      `;
    });
    return { ticketNumber: params.ticketNumber };
  }

  async createCareerApplication(params: {
    jobPostingSlug: string;
    applicationCode: string;
    applicantName: string;
    applicantEmail: string;
    applicantPhone: string;
    coverNote: string;
    resumeObjectKey: string;
    resumeFileName: string;
    resumeMimeType: string;
    resumeSizeBytes: number;
    resumeSha256: string;
    ipHash: string | null;
    retentionExpiresAt: Date;
  }): Promise<{ ok: true; applicationCode: string } | { jobNotFoundOrClosed: true }> {
    const id = randomUUID();
    const now = new Date();

    return this.publicPrisma.withRlsContext(PUBLIC_INBOX_ACTOR, async (tx) => {
      const posting = await tx.publicJobPosting.findFirst({
        where: {
          slug: params.jobPostingSlug,
          status: 'PUBLISHED',
          deletedAt: null,
          closingDate: { gte: now },
        },
        select: { id: true },
      });
      if (!posting) {
        return { jobNotFoundOrClosed: true as const };
      }

      // PUBLIC_INBOX_INTAKE intentionally holds INSERT-only permission without SELECT/RETURNING
      await tx.$executeRaw`
        INSERT INTO "public_career_applications" (
          "id", "applicationCode", "jobPostingId", "applicantName", "applicantEmail",
          "applicantPhone", "coverNote", "resumeObjectKey", "resumeFileName",
          "resumeMimeType", "resumeSizeBytes", "resumeSha256", "status",
          "ipHash", "retentionExpiresAt", "createdAt", "updatedAt"
        ) VALUES (
          ${id}, ${params.applicationCode}, ${posting.id}, ${params.applicantName},
          ${params.applicantEmail.toLowerCase()}, ${params.applicantPhone}, ${params.coverNote},
          ${params.resumeObjectKey}, ${params.resumeFileName}, ${params.resumeMimeType},
          ${params.resumeSizeBytes}, ${params.resumeSha256}, 'NEW'::"CareerApplicationStatus",
          ${params.ipHash}, ${params.retentionExpiresAt}, ${now}, ${now}
        )
      `;

      return { ok: true as const, applicationCode: params.applicationCode };
    });
  }

  listContactSubmissions(actor: RlsActorContext, query?: Partial<PaginationQuery>) {
    const { take, skip, page } = resolvePaginationParams(query, 25, 100);
    return this.prisma.withRlsContext(actor, async (tx) => {
      const where = { deletedAt: null };
      const [items, total] = await Promise.all([
        tx.publicContactSubmission.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take,
        }),
        tx.publicContactSubmission.count({ where }),
      ]);
      return { items, page, limit: take, total };
    });
  }

  async updateContactSubmission(
    actor: RlsActorContext,
    id: string,
    input: UpdateContactInboxInput,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.publicContactSubmission.findFirst({
        where: { id, deletedAt: null },
        select: { id: true },
      });
      if (!existing) return null;
      return tx.publicContactSubmission.update({
        where: { id },
        data: {
          status: input.status,
          assignedToId: actor.userId,
          ...(input.internalNotes !== undefined ? { internalNotes: input.internalNotes } : {}),
        },
      });
    });
  }

  listCareerApplications(actor: RlsActorContext, query?: Partial<PaginationQuery>) {
    const { take, skip, page } = resolvePaginationParams(query, 25, 100);
    return this.prisma.withRlsContext(actor, async (tx) => {
      const where = { deletedAt: null };
      const [items, total] = await Promise.all([
        tx.publicCareerApplication.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take,
          include: {
            jobPosting: { select: { id: true, slug: true, titleEn: true, titleHi: true } },
          },
        }),
        tx.publicCareerApplication.count({ where }),
      ]);
      return { items, page, limit: take, total };
    });
  }

  async updateCareerApplication(
    actor: RlsActorContext,
    id: string,
    input: UpdateCareerApplicationInput,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.publicCareerApplication.findFirst({
        where: { id, deletedAt: null },
        select: { id: true },
      });
      if (!existing) return null;
      return tx.publicCareerApplication.update({
        where: { id },
        data: {
          status: input.status,
          reviewedById: actor.userId,
          reviewedAt: new Date(),
          ...(input.internalNotes !== undefined ? { internalNotes: input.internalNotes } : {}),
        },
      });
    });
  }

  findCareerResumeMeta(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.publicCareerApplication.findFirst({
        where: { id, deletedAt: null },
        select: {
          id: true,
          applicationCode: true,
          resumeObjectKey: true,
          resumeFileName: true,
        },
      }),
    );
  }
}
