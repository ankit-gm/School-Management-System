import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ACTIONS,
  ERROR_CODES,
  escapeHtml,
  renderSafeTemplate,
  RESOURCES,
  SCOPES,
  type ApproveAnnouncementInput,
  type CreateAnnouncementInput,
  type Scope,
  type SendParentMessageInput,
} from '@sms/shared';
import type { Queue } from 'bullmq';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { MailTransportService } from '../../common/mail/mail-transport.service';
import { AuditService } from '../audit/audit.service';
import { CommunicationsRepository } from './communications.repository';

export interface CommunicationsRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

@Injectable()
export class CommunicationsService {
  constructor(
    private readonly repo: CommunicationsRepository,
    private readonly audit: AuditService,
    private readonly mail: MailTransportService,
    @InjectQueue('notifications') private readonly notificationsQueue: Queue,
  ) {}

  listAnnouncements(actor: AuthenticatedUser) {
    return this.repo.listAnnouncements({ userId: actor.userId, roleCodes: actor.roleCodes });
  }

  async createAnnouncement(
    actor: AuthenticatedUser,
    input: CreateAnnouncementInput,
    meta: CommunicationsRequestMeta,
  ) {
    const scope = this.resolveAnnouncementScope(actor, ACTIONS.CREATE);
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };

    if (scope === SCOPES.OWN_CLASSES) {
      if (input.isBroadcast || !input.targetClassSectionId) {
        await this.audit.log({
          actorUserId: actor.userId,
          actorEmail: actor.email,
          actorRole: actor.roleCodes.join(','),
          action: 'COMMUNICATIONS_BROADCAST_FORBIDDEN',
          resource: RESOURCES.ANNOUNCEMENTS,
          status: 'DENIED',
          ...meta,
        });
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Teachers may only message parents/students of their own assigned classes',
        });
      }

      if (!actor.staffProfileId) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Teacher staff profile required',
        });
      }

      const assigned = await this.repo.isTeacherAssignedToClassSection(
        rlsActor,
        actor.staffProfileId,
        input.targetClassSectionId,
      );
      if (!assigned) {
        await this.audit.log({
          actorUserId: actor.userId,
          actorEmail: actor.email,
          actorRole: actor.roleCodes.join(','),
          action: 'COMMUNICATIONS_CROSS_CLASS_DENIED',
          resource: RESOURCES.ANNOUNCEMENTS,
          resourceId: input.targetClassSectionId,
          status: 'DENIED',
          ...meta,
        });
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'You are not assigned to this class section',
        });
      }

      const disallowedRoles = input.audienceRoles.filter(
        (r) => r !== 'PARENT' && r !== 'STUDENT',
      );
      if (disallowedRoles.length > 0) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Teachers may only address PARENT or STUDENT audiences in assigned classes',
        });
      }
    }

    const safeTitle = escapeHtml(input.title);
    const safeBody = renderSafeTemplate(input.bodyTemplate, input.templateVariables);
    const requiresApproval = input.isBroadcast || !input.targetClassSectionId;

    const announcement = await this.repo.createAnnouncement(rlsActor, {
      title: safeTitle,
      body: safeBody,
      audienceRoles: input.audienceRoles,
      targetClassSectionId: input.targetClassSectionId,
      channels: input.channels,
      status: requiresApproval ? 'PENDING_APPROVAL' : 'PUBLISHED',
      isBroadcast: requiresApproval,
    });

    let dispatchedCount = 0;
    if (!requiresApproval) {
      dispatchedCount = await this.dispatchAnnouncementNotifications(
        rlsActor,
        announcement.id,
        safeTitle,
        safeBody,
        input.audienceRoles,
        input.targetClassSectionId ?? null,
        input.channels,
      );
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: requiresApproval ? 'ANNOUNCEMENT_SUBMITTED_FOR_APPROVAL' : 'ANNOUNCEMENT_PUBLISHED',
      resource: RESOURCES.ANNOUNCEMENTS,
      resourceId: announcement.id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        isBroadcast: requiresApproval,
        channelCount: input.channels.length,
        recipientCount: dispatchedCount,
      },
    });

    return {
      ...announcement,
      dispatchedCount,
    };
  }

  async sendTeacherParentMessage(
    actor: AuthenticatedUser,
    input: SendParentMessageInput,
    meta: CommunicationsRequestMeta,
  ) {
    return this.createAnnouncement(
      actor,
      {
        title: input.title,
        bodyTemplate: input.bodyTemplate,
        templateVariables: input.templateVariables,
        audienceRoles: ['PARENT'],
        targetClassSectionId: input.classSectionId,
        channels: input.channels,
        isBroadcast: false,
      },
      meta,
    );
  }

  async approveBroadcast(
    actor: AuthenticatedUser,
    id: string,
    input: ApproveAnnouncementInput,
    meta: CommunicationsRequestMeta,
  ) {
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };
    const existing = await this.repo.findAnnouncementById(rlsActor, id);
    if (!existing) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Announcement not found' });
    }

    if (existing.createdById === actor.userId) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'BROADCAST_SELF_APPROVAL_DENIED',
        resource: RESOURCES.ANNOUNCEMENTS,
        resourceId: id,
        status: 'DENIED',
        ...meta,
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Maker-Checker enforcement: creator cannot approve their own broadcast',
      });
    }

    if (input.decision === 'REJECT' && !input.rejectionReason) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Rejection reason is required',
      });
    }

    const res = await this.repo.approveOrRejectAnnouncement(
      rlsActor,
      id,
      input.decision,
      input.rejectionReason,
    );
    if (!res) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Announcement not found' });
    }
    if ('alreadyDecided' in res) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: 'Announcement has already been decided',
      });
    }

    let dispatchedCount = 0;
    if (input.decision === 'APPROVE') {
      const roles = res.updated.audienceRoles as string[];
      const channels = res.updated.channels as ('IN_APP' | 'EMAIL' | 'SMS')[];
      dispatchedCount = await this.dispatchAnnouncementNotifications(
        rlsActor,
        res.updated.id,
        res.updated.title,
        res.updated.body,
        roles,
        res.updated.targetClassSectionId,
        channels,
      );
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: input.decision === 'APPROVE' ? 'BROADCAST_APPROVED' : 'BROADCAST_REJECTED',
      resource: RESOURCES.ANNOUNCEMENTS,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        decision: input.decision,
        recipientCount: dispatchedCount,
      },
    });

    return { announcement: res.updated, dispatchedCount };
  }

  listMyNotifications(actor: AuthenticatedUser) {
    return this.repo.listMyNotifications({ userId: actor.userId, roleCodes: actor.roleCodes });
  }

  async markRead(actor: AuthenticatedUser, notificationId: string) {
    const updated = await this.repo.markNotificationRead(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      notificationId,
    );
    if (!updated) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Notification not found or owned by another user',
      });
    }
    return updated;
  }

  private async dispatchAnnouncementNotifications(
    actor: { userId: string; roleCodes: string[] },
    announcementId: string,
    title: string,
    body: string,
    audienceRoles: string[],
    targetClassSectionId: string | null,
    channels: ('IN_APP' | 'EMAIL' | 'SMS')[],
  ): Promise<number> {
    const recipients = await this.repo.resolveRecipients(
      actor,
      audienceRoles,
      targetClassSectionId,
    );

    const notificationRows: Array<{
      announcementId: string;
      recipientUserId: string;
      channel: 'IN_APP' | 'EMAIL' | 'SMS';
      title: string;
      body: string;
      deliveryStatus: 'QUEUED' | 'SENT';
    }> = [];

    for (const r of recipients) {
      for (const ch of channels) {
        notificationRows.push({
          announcementId,
          recipientUserId: r.userId,
          channel: ch,
          title,
          body,
          deliveryStatus: ch === 'IN_APP' ? 'SENT' : 'QUEUED',
        });
      }
    }

    const created = await this.repo.createNotifications(actor, notificationRows);
    const recipientByUser = new Map(recipients.map((r) => [r.userId, r]));

    for (const notif of created) {
      const rec = recipientByUser.get(notif.recipientUserId);
      if (notif.channel === 'EMAIL' && rec?.email) {
        await this.mail
          .sendMail({ to: rec.email, subject: title, text: body })
          .catch(() => undefined);
      }
      await this.notificationsQueue
        .add('communications-dispatch', {
          notificationId: notif.id,
          recipientEmail: rec?.email ?? null,
          recipientHasPhone: Boolean(rec?.phone),
          channel: notif.channel,
          title,
          body,
        })
        .catch(() => undefined);
    }

    return created.length;
  }

  private resolveAnnouncementScope(actor: AuthenticatedUser, action: 'create' | 'read'): Scope {
    const matching = actor.permissions.filter(
      (p) =>
        p.resource === RESOURCES.ANNOUNCEMENTS &&
        (p.action === action || p.action === ACTIONS.MANAGE),
    );
    if (matching.length === 0) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: `Missing announcements:${action} permission`,
      });
    }
    if (matching.some((m) => m.scope === SCOPES.ALL)) return SCOPES.ALL;
    if (matching.some((m) => m.scope === SCOPES.OWN_CLASSES)) return SCOPES.OWN_CLASSES;
    if (matching.some((m) => m.scope === SCOPES.OWN_CHILDREN)) return SCOPES.OWN_CHILDREN;
    return SCOPES.OWN;
  }
}
