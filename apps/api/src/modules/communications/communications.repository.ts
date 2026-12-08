import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class CommunicationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async isTeacherAssignedToClassSection(
    actor: RlsActorContext,
    staffProfileId: string,
    classSectionId: string,
  ): Promise<boolean> {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const match = await tx.classSection.findFirst({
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
      return Boolean(match);
    });
  }

  listAnnouncements(actor: RlsActorContext) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.announcement.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
      }),
    );
  }

  findAnnouncementById(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.announcement.findFirst({ where: { id, deletedAt: null } }),
    );
  }

  createAnnouncement(
    actor: RlsActorContext,
    data: {
      title: string;
      body: string;
      audienceRoles: string[];
      targetClassSectionId?: string;
      channels: ('IN_APP' | 'EMAIL' | 'SMS')[];
      status: 'PENDING_APPROVAL' | 'PUBLISHED';
      isBroadcast: boolean;
    },
  ) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.announcement.create({
        data: {
          title: data.title,
          body: data.body,
          audienceRoles: data.audienceRoles as Prisma.InputJsonValue,
          targetClassSectionId: data.targetClassSectionId ?? null,
          channels: data.channels as Prisma.InputJsonValue,
          status: data.status,
          isBroadcast: data.isBroadcast,
          createdById: actor.userId,
          publishedAt: data.status === 'PUBLISHED' ? new Date() : null,
        },
      }),
    );
  }

  async approveOrRejectAnnouncement(
    actor: RlsActorContext,
    id: string,
    decision: 'APPROVE' | 'REJECT',
    rejectionReason?: string,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.announcement.findFirst({ where: { id, deletedAt: null } });
      if (!existing) return null;
      if (existing.status !== 'PENDING_APPROVAL') return { alreadyDecided: true as const };

      const updated = await tx.announcement.update({
        where: { id },
        data:
          decision === 'APPROVE'
            ? {
                status: 'PUBLISHED',
                approvedById: actor.userId,
                approvedAt: new Date(),
                publishedAt: new Date(),
              }
            : {
                status: 'REJECTED',
                approvedById: actor.userId,
                approvedAt: new Date(),
                rejectionReason: rejectionReason ?? 'Rejected by approver',
              },
      });
      return { updated };
    });
  }

  async resolveRecipients(
    actor: RlsActorContext,
    audienceRoles: string[],
    targetClassSectionId?: string | null,
  ): Promise<Array<{ userId: string; email: string | null; phone: string | null }>> {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const recipientsMap = new Map<
        string,
        { userId: string; email: string | null; phone: string | null }
      >();

      if (targetClassSectionId) {
        if (audienceRoles.includes('PARENT')) {
          const guardians = await tx.guardian.findMany({
            where: {
              deletedAt: null,
              userId: { not: null },
              students: {
                some: {
                  deletedAt: null,
                  student: {
                    deletedAt: null,
                    enrollments: {
                      some: {
                        classSectionId: targetClassSectionId,
                        status: 'ACTIVE',
                        deletedAt: null,
                      },
                    },
                  },
                },
              },
            },
            include: { user: { select: { id: true, email: true, phone: true, status: true } } },
          });
          for (const g of guardians) {
            if (g.user && g.user.status === 'ACTIVE') {
              recipientsMap.set(g.user.id, {
                userId: g.user.id,
                email: g.user.email,
                phone: g.phone ?? g.user.phone,
              });
            }
          }
        }

        if (audienceRoles.includes('STUDENT')) {
          const students = await tx.student.findMany({
            where: {
              deletedAt: null,
              userId: { not: null },
              enrollments: {
                some: {
                  classSectionId: targetClassSectionId,
                  status: 'ACTIVE',
                  deletedAt: null,
                },
              },
            },
            include: { user: { select: { id: true, email: true, phone: true, status: true } } },
          });
          for (const s of students) {
            if (s.user && s.user.status === 'ACTIVE') {
              recipientsMap.set(s.user.id, {
                userId: s.user.id,
                email: s.user.email,
                phone: s.user.phone,
              });
            }
          }
        }
        return Array.from(recipientsMap.values());
      }

      const users = await tx.user.findMany({
        where: {
          deletedAt: null,
          status: 'ACTIVE',
          userRoles: { some: { role: { code: { in: audienceRoles }, deletedAt: null } } },
        },
        select: { id: true, email: true, phone: true },
      });
      for (const u of users) {
        recipientsMap.set(u.id, { userId: u.id, email: u.email, phone: u.phone });
      }
      return Array.from(recipientsMap.values());
    });
  }

  async createNotifications(
    actor: RlsActorContext,
    items: Array<{
      announcementId?: string;
      recipientUserId: string;
      channel: 'IN_APP' | 'EMAIL' | 'SMS';
      title: string;
      body: string;
      deliveryStatus: 'QUEUED' | 'SENT';
    }>,
  ) {
    if (items.length === 0) return [];
    const rows = items.map((item) => ({
      id: randomUUID(),
      announcementId: item.announcementId ?? null,
      recipientUserId: item.recipientUserId,
      channel: item.channel,
      title: item.title,
      body: item.body,
      deliveryStatus: item.deliveryStatus,
    }));
    return this.prisma.withRlsContext(actor, async (tx) => {
      // Use createMany (no RETURNING) so senders cannot SELECT other users' notifications under strict RLS
      await tx.notification.createMany({ data: rows });
      return rows;
    });
  }

  listMyNotifications(actor: RlsActorContext) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.notification.findMany({
        where: { recipientUserId: actor.userId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    );
  }

  async markNotificationRead(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.notification.findUnique({ where: { id } });
      if (!existing || existing.recipientUserId !== actor.userId) return null;
      return tx.notification.update({
        where: { id },
        data: { readAt: existing.readAt ?? new Date() },
      });
    });
  }

  async markNotificationDelivered(notificationId: string, providerMessageId: string) {
    await this.prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SUPER_ADMIN'] },
      (tx) =>
        tx.notification.updateMany({
          where: { id: notificationId },
          data: { deliveryStatus: 'SENT', providerMessageId },
        }),
    );
  }
}
