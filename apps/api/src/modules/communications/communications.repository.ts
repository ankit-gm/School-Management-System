import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { resolvePaginationParams, type AnnouncementCategoryValue, type PaginationQuery } from '@sms/shared';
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

  async isTeacherDirectStudentMessagingEnabled(actor: RlsActorContext): Promise<boolean> {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const row = await tx.schoolSetting.findUnique({
        where: { key: 'TEACHER_DIRECT_STUDENT_MESSAGING_ENABLED' },
      });
      if (!row || typeof row.value !== 'object' || row.value === null) {
        return false;
      }
      return (row.value as { enabled?: boolean }).enabled === true;
    });
  }

  listAnnouncements(actor: RlsActorContext, pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.announcement.findMany({
        where: { deletedAt: null },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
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
      category: AnnouncementCategoryValue;
      status: 'PENDING_APPROVAL' | 'PUBLISHED';
      isBroadcast: boolean;
      isEmergency: boolean;
      emergencyReason?: string;
      expiresAt: Date;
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
          category: data.category,
          status: data.status,
          isBroadcast: data.isBroadcast,
          isEmergency: data.isEmergency,
          emergencyReason: data.emergencyReason ?? null,
          expiresAt: data.expiresAt,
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
  ): Promise<
    Array<{
      userId: string;
      email: string | null;
      phone: string | null;
      allowNonEssentialEmail: boolean;
      allowNonEssentialSms: boolean;
    }>
  > {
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
      } else {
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
      }

      const userIds = Array.from(recipientsMap.keys());
      const prefs =
        userIds.length > 0
          ? await tx.notificationPreference.findMany({
              where: { userId: { in: userIds } },
            })
          : [];
      const prefMap = new Map(prefs.map((p) => [p.userId, p]));

      return Array.from(recipientsMap.values()).map((r) => {
        const pref = prefMap.get(r.userId);
        return {
          ...r,
          allowNonEssentialEmail: pref ? pref.allowNonEssentialEmail : true,
          allowNonEssentialSms: pref ? pref.allowNonEssentialSms : true,
        };
      });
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
      expiresAt: Date;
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
      expiresAt: item.expiresAt,
    }));
    return this.prisma.withRlsContext(actor, async (tx) => {
      await tx.notification.createMany({ data: rows });
      return rows;
    });
  }

  listMyNotifications(actor: RlsActorContext, pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.notification.findMany({
        where: { recipientUserId: actor.userId },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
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
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_NOTIF_WORKER'] },
      (tx) =>
        tx.notification.updateMany({
          where: { id: notificationId },
          data: { deliveryStatus: 'SENT', providerMessageId },
        }),
    );
  }

  async markNotificationFailed(notificationId: string) {
    await this.prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_NOTIF_WORKER'] },
      (tx) =>
        tx.notification.updateMany({
          where: { id: notificationId },
          data: { deliveryStatus: 'FAILED' },
        }),
    );
  }

  async updateDeliveryStatusByProviderMessageId(
    providerMessageId: string,
    deliveryStatus: 'SENT' | 'DELIVERED' | 'FAILED',
  ): Promise<number> {
    const allowedPrevious =
      deliveryStatus === 'SENT' ? (['QUEUED'] as const) : (['QUEUED', 'SENT'] as const);

    return this.prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_NOTIF_WORKER'] },
      async (tx) => {
        const res = await tx.notification.updateMany({
          where: {
            providerMessageId,
            deliveryStatus: { in: [...allowedPrevious] },
          },
          data: { deliveryStatus },
        });
        return res.count;
      },
    );
  }

  async findNotificationRecipientPhone(notificationId: string): Promise<string | null> {
    return this.prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_NOTIF_WORKER'] },
      async (tx) => {
        const row = await tx.notification.findUnique({
          where: { id: notificationId },
          select: {
            recipientUser: {
              select: {
                phone: true,
                guardian: { select: { phone: true } },
              },
            },
          },
        });
        return row?.recipientUser?.guardian?.phone ?? row?.recipientUser?.phone ?? null;
      },
    );
  }

  async getMyPreferences(actor: RlsActorContext) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const pref = await tx.notificationPreference.findUnique({
        where: { userId: actor.userId },
      });
      return (
        pref ?? {
          userId: actor.userId,
          allowNonEssentialEmail: true,
          allowNonEssentialSms: true,
        }
      );
    });
  }

  async upsertMyPreferences(
    actor: RlsActorContext,
    input: { allowNonEssentialEmail?: boolean; allowNonEssentialSms?: boolean },
  ) {
    return this.prisma.withRlsContext(actor, (tx) =>
      tx.notificationPreference.upsert({
        where: { userId: actor.userId },
        update: {
          ...(input.allowNonEssentialEmail !== undefined
            ? { allowNonEssentialEmail: input.allowNonEssentialEmail }
            : {}),
          ...(input.allowNonEssentialSms !== undefined
            ? { allowNonEssentialSms: input.allowNonEssentialSms }
            : {}),
        },
        create: {
          userId: actor.userId,
          allowNonEssentialEmail: input.allowNonEssentialEmail ?? true,
          allowNonEssentialSms: input.allowNonEssentialSms ?? true,
        },
      }),
    );
  }
}
