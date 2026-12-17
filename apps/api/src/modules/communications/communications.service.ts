import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import {
  ACTIONS,
  containsCrLfOrNull,
  ERROR_CODES,
  renderSafeTemplate,
  RESOURCES,
  ROLE_CODES,
  SCOPES,
  type AnnouncementCategoryValue,
  type ApproveAnnouncementInput,
  type CreateAnnouncementInput,
  type PaginationQuery,
  type Scope,
  type SendParentMessageInput,
  type UpdateNotificationPreferencesInput,
} from '@sms/shared';
import type { Queue } from 'bullmq';
import type { AppEnv } from '../../common/config/env.config';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { MailTransportService } from '../../common/mail/mail-transport.service';
import { RedisService } from '../../common/redis/redis.service';
import { AuditService } from '../audit/audit.service';
import { CommunicationsRepository } from './communications.repository';

export interface CommunicationsRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

const MANDATORY_CATEGORIES: ReadonlySet<AnnouncementCategoryValue> = new Set([
  'FEE_MANDATORY',
  'SAFETY_MANDATORY',
  'EMERGENCY',
]);

const SENDER_RATE_LIMIT_PER_MINUTE = 10;

@Injectable()
export class CommunicationsService {
  private readonly retentionDays: number;
  private readonly commWebhookSecret: string;

  constructor(
    private readonly repo: CommunicationsRepository,
    private readonly audit: AuditService,
    private readonly mail: MailTransportService,
    private readonly redis: RedisService,
    config: ConfigService<AppEnv, true>,
    @InjectQueue('notifications') private readonly notificationsQueue: Queue,
  ) {
    this.retentionDays = config.get('MESSAGE_RETENTION_DAYS', { infer: true });
    this.commWebhookSecret = config.get('COMM_WEBHOOK_SECRET', { infer: true });
  }

  private async verifyDeliveryWebhookSignature(
    rawBody: Buffer,
    signatureHeader: string | undefined,
  ): Promise<void> {
    const providedHex = (signatureHeader ?? '').trim().replace(/^sha256=/i, '').toLowerCase();
    const expectedHex = createHmac('sha256', this.commWebhookSecret)
      .update(rawBody)
      .digest('hex')
      .toLowerCase();

    const providedBuf = Buffer.from(providedHex, 'utf8');
    const expectedBuf = Buffer.from(expectedHex, 'utf8');
    if (
      providedBuf.length === 0 ||
      providedBuf.length !== expectedBuf.length ||
      !timingSafeEqual(providedBuf, expectedBuf)
    ) {
      await this.audit
        .log({
          action: 'COMM_DELIVERY_CALLBACK_REJECTED',
          resource: RESOURCES.ANNOUNCEMENTS,
          status: 'DENIED',
          metadata: { reason: 'invalid_hmac_signature' },
        })
        .catch(() => undefined);
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid delivery callback signature',
      });
    }
  }

  async handleDeliveryCallbackRaw(
    rawBody: Buffer,
    signatureHeader: string | undefined,
    schema: {
      safeParse: (input: unknown) =>
        | { success: true; data: { providerMessageId: string; event: 'DELIVERED' | 'FAILED' | 'BOUNCED'; reasonCode?: string } }
        | { success: false };
    },
  ): Promise<{ received: true; updatedCount: number; status: 'SENT' | 'FAILED' }> {
    await this.verifyDeliveryWebhookSignature(rawBody, signatureHeader);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid JSON payload for delivery callback',
      });
    }
    const validated = schema.safeParse(parsedJson);
    if (!validated.success) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Invalid delivery callback schema',
      });
    }

    return this.applyDeliveryCallbackStatus(validated.data);
  }

  async handleDeliveryCallback(
    rawBody: Buffer,
    signatureHeader: string | undefined,
    payload: {
      providerMessageId: string;
      event: 'DELIVERED' | 'FAILED' | 'BOUNCED';
      reasonCode?: string;
    },
  ): Promise<{ received: true; updatedCount: number; status: 'SENT' | 'FAILED' }> {
    await this.verifyDeliveryWebhookSignature(rawBody, signatureHeader);
    return this.applyDeliveryCallbackStatus(payload);
  }

  private async applyDeliveryCallbackStatus(payload: {
    providerMessageId: string;
    event: 'DELIVERED' | 'FAILED' | 'BOUNCED';
    reasonCode?: string;
  }): Promise<{ received: true; updatedCount: number; status: 'SENT' | 'FAILED' }> {
    const mappedStatus: 'SENT' | 'FAILED' = payload.event === 'DELIVERED' ? 'SENT' : 'FAILED';
    const updatedCount = await this.repo.updateDeliveryStatusByProviderMessageId(
      payload.providerMessageId,
      mappedStatus,
    );

    await this.audit.log({
      action: 'COMM_DELIVERY_CALLBACK_PROCESSED',
      resource: RESOURCES.ANNOUNCEMENTS,
      resourceId: payload.providerMessageId,
      status: 'SUCCESS',
      metadata: {
        event: payload.event,
        mappedStatus,
        updatedCount,
        ...(payload.reasonCode ? { reasonCode: payload.reasonCode } : {}),
      },
    });

    return { received: true, updatedCount, status: mappedStatus };
  }

  listAnnouncements(actor: AuthenticatedUser, query?: Partial<PaginationQuery>) {
    return this.repo.listAnnouncements({ userId: actor.userId, roleCodes: actor.roleCodes }, query);
  }

  async createAnnouncement(
    actor: AuthenticatedUser,
    input: CreateAnnouncementInput,
    meta: CommunicationsRequestMeta,
  ) {
    const scope = this.resolveAnnouncementScope(actor, ACTIONS.CREATE);
    const rlsActor = { userId: actor.userId, roleCodes: actor.roleCodes };

    // Reject CR/LF/NUL both in raw subject and after template variable substitution
    const rawInterpolatedTitle = input.title.replace(
      /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
      (_match, key: string) => {
        const val = input.templateVariables?.[key];
        return val === undefined || val === null ? '' : String(val);
      },
    );
    if (containsCrLfOrNull(input.title) || containsCrLfOrNull(rawInterpolatedTitle)) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'COMMUNICATIONS_HEADER_INJECTION_BLOCKED',
        resource: RESOURCES.ANNOUNCEMENTS,
        status: 'DENIED',
        ...meta,
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Subject header cannot contain CR, LF, or NUL characters',
      });
    }

    if (input.isEmergency) {
      if (!actor.roleCodes.includes(ROLE_CODES.PRINCIPAL)) {
        await this.audit.log({
          actorUserId: actor.userId,
          actorEmail: actor.email,
          actorRole: actor.roleCodes.join(','),
          action: 'COMMUNICATIONS_EMERGENCY_FORBIDDEN',
          resource: RESOURCES.ANNOUNCEMENTS,
          status: 'DENIED',
          ...meta,
        });
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Only Principal is authorized to send emergency broadcasts',
        });
      }
      if (!input.emergencyReason || input.emergencyReason.trim().length < 5) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Emergency broadcast requires an emergencyReason',
        });
      }
    } else {
      await this.enforceSenderRateLimit(actor, meta);
    }

    let effectiveAudienceRoles = [...input.audienceRoles];
    let routedStudentAudienceToGuardians = false;

    if (scope === SCOPES.OWN_CLASSES) {
      if (input.isBroadcast || input.isEmergency || !input.targetClassSectionId) {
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
          message: 'Teachers may only message parents/guardians of their own assigned classes',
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

      const disallowedRoles = effectiveAudienceRoles.filter(
        (r) => r !== 'PARENT' && r !== 'STUDENT',
      );
      if (disallowedRoles.length > 0) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN,
          message: 'Teachers may only address PARENT or STUDENT audiences in assigned classes',
        });
      }

      if (effectiveAudienceRoles.includes('STUDENT')) {
        const directAllowed = await this.repo.isTeacherDirectStudentMessagingEnabled(rlsActor);
        if (!directAllowed) {
          effectiveAudienceRoles = Array.from(
            new Set(effectiveAudienceRoles.filter((r) => r !== 'STUDENT').concat('PARENT')),
          );
          routedStudentAudienceToGuardians = true;
        }
      }
    }

    const safeTitle = renderSafeTemplate(input.title, input.templateVariables);
    const safeBody = renderSafeTemplate(input.bodyTemplate, input.templateVariables);
    const category: AnnouncementCategoryValue = input.isEmergency
      ? 'EMERGENCY'
      : input.category ?? 'GENERAL';
    const isEmergency = Boolean(input.isEmergency);
    const requiresApproval = !isEmergency && (input.isBroadcast || !input.targetClassSectionId);
    const expiresAt = new Date(Date.now() + this.retentionDays * 86_400_000);

    const announcement = await this.repo.createAnnouncement(rlsActor, {
      title: safeTitle,
      body: safeBody,
      audienceRoles: effectiveAudienceRoles,
      targetClassSectionId: input.targetClassSectionId,
      channels: input.channels,
      category,
      status: requiresApproval ? 'PENDING_APPROVAL' : 'PUBLISHED',
      isBroadcast: requiresApproval || isEmergency,
      isEmergency,
      emergencyReason: input.emergencyReason,
      expiresAt,
    });

    let dispatchedCount = 0;
    if (!requiresApproval) {
      dispatchedCount = await this.dispatchAnnouncementNotifications(
        rlsActor,
        announcement.id,
        safeTitle,
        safeBody,
        effectiveAudienceRoles,
        input.targetClassSectionId ?? null,
        input.channels,
        category,
        expiresAt,
      );
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: isEmergency
        ? 'COMMUNICATIONS_EMERGENCY_BROADCAST'
        : requiresApproval
          ? 'ANNOUNCEMENT_SUBMITTED_FOR_APPROVAL'
          : 'ANNOUNCEMENT_PUBLISHED',
      resource: RESOURCES.ANNOUNCEMENTS,
      resourceId: announcement.id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        isBroadcast: requiresApproval || isEmergency,
        isEmergency,
        emergencyReason: input.emergencyReason,
        category,
        routedStudentAudienceToGuardians,
        channelCount: input.channels.length,
        recipientCount: dispatchedCount,
      },
    });

    return {
      ...announcement,
      routedStudentAudienceToGuardians,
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
        category: input.category ?? 'ACADEMIC',
        isBroadcast: false,
        isEmergency: false,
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
      const expiresAt =
        res.updated.expiresAt ?? new Date(Date.now() + this.retentionDays * 86_400_000);
      dispatchedCount = await this.dispatchAnnouncementNotifications(
        rlsActor,
        res.updated.id,
        res.updated.title,
        res.updated.body,
        roles,
        res.updated.targetClassSectionId,
        channels,
        res.updated.category as AnnouncementCategoryValue,
        expiresAt,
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

  listMyNotifications(actor: AuthenticatedUser, query?: Partial<PaginationQuery>) {
    return this.repo.listMyNotifications({ userId: actor.userId, roleCodes: actor.roleCodes }, query);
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

  getMyPreferences(actor: AuthenticatedUser) {
    return this.repo.getMyPreferences({ userId: actor.userId, roleCodes: actor.roleCodes });
  }

  async updateMyPreferences(
    actor: AuthenticatedUser,
    input: UpdateNotificationPreferencesInput,
    meta: CommunicationsRequestMeta,
  ) {
    const pref = await this.repo.upsertMyPreferences(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input,
    );
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'COMMUNICATIONS_PREFERENCES_UPDATED',
      resource: RESOURCES.ANNOUNCEMENTS,
      resourceId: actor.userId,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        allowNonEssentialEmail: pref.allowNonEssentialEmail,
        allowNonEssentialSms: pref.allowNonEssentialSms,
      },
    });
    return pref;
  }

  private async enforceSenderRateLimit(
    actor: AuthenticatedUser,
    meta: CommunicationsRequestMeta,
  ): Promise<void> {
    const key = `comm:sender-rate:${actor.userId}`;
    const client = this.redis.getClient();
    const count = await client.incr(key);
    if (count === 1) {
      await client.expire(key, 60);
    }
    if (count > SENDER_RATE_LIMIT_PER_MINUTE) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'COMMUNICATIONS_SENDER_RATE_LIMITED',
        resource: RESOURCES.ANNOUNCEMENTS,
        status: 'DENIED',
        ...meta,
      });
      throw new HttpException(
        {
          code: ERROR_CODES.RATE_LIMITED,
          message: 'Per-sender messaging rate limit exceeded; please retry later',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async dispatchAnnouncementNotifications(
    actor: { userId: string; roleCodes: string[] },
    announcementId: string,
    title: string,
    body: string,
    audienceRoles: string[],
    targetClassSectionId: string | null,
    channels: ('IN_APP' | 'EMAIL' | 'SMS')[],
    category: AnnouncementCategoryValue,
    expiresAt: Date,
  ): Promise<number> {
    const recipients = await this.repo.resolveRecipients(
      actor,
      audienceRoles,
      targetClassSectionId,
    );
    const isMandatory = MANDATORY_CATEGORIES.has(category);

    const notificationRows: Array<{
      announcementId: string;
      recipientUserId: string;
      channel: 'IN_APP' | 'EMAIL' | 'SMS';
      title: string;
      body: string;
      deliveryStatus: 'QUEUED' | 'SENT';
      expiresAt: Date;
    }> = [];

    for (const r of recipients) {
      for (const ch of channels) {
        if (!isMandatory) {
          if (ch === 'EMAIL' && !r.allowNonEssentialEmail) continue;
          if (ch === 'SMS' && !r.allowNonEssentialSms) continue;
        }
        notificationRows.push({
          announcementId,
          recipientUserId: r.userId,
          channel: ch,
          title,
          body,
          deliveryStatus: ch === 'IN_APP' ? 'SENT' : 'QUEUED',
          expiresAt,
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
        .add(
          'communications-dispatch',
          {
            notificationId: notif.id,
            recipientEmail: rec?.email ?? null,
            recipientHasPhone: Boolean(rec?.phone),
            channel: notif.channel,
            title,
            body,
          },
          {
            attempts: 4,
            backoff: { type: 'exponential', delay: 5000 },
            removeOnComplete: 500,
            removeOnFail: 500,
          },
        )
        .catch(() => undefined);
    }

    return created.length;
  }

  private resolveAnnouncementScope(actor: AuthenticatedUser, action: 'create' | 'read'): Scope {
    const matching = actor.permissions.filter(
      (p) => p.resource === RESOURCES.ANNOUNCEMENTS && p.action === action,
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
