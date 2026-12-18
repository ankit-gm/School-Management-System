import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { MailTransportService } from '../../common/mail/mail-transport.service';
import { RedisService } from '../../common/redis/redis.service';
import { SmsTransportService } from '../../common/sms/sms-transport.service';
import { CommunicationsRepository } from './communications.repository';

export const NOTIFICATIONS_DLQ_KEY = 'notifications:dlq';

export interface NotificationDispatchJob {
  notificationId: string;
  recipientEmail?: string | null;
  recipientHasPhone?: boolean;
  recipientPhone?: string | null;
  channel: 'IN_APP' | 'EMAIL' | 'SMS';
  title: string;
  body: string;
}

@Processor('notifications')
@Injectable()
export class NotificationsProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationsProcessor.name);

  constructor(
    private readonly mail: MailTransportService,
    private readonly sms: SmsTransportService,
    private readonly redis: RedisService,
    private readonly repo: CommunicationsRepository,
  ) {
    super();
  }

  /**
   * Dispatches notification jobs via configured Email (TLS SMTP / HTTPS API / dev sandbox)
   * or India TRAI DLT SMS adapters. Rethrows on transient transport failures so BullMQ retries,
   * then dead-letters exhausted jobs in handleFailedJob. Never logs message bodies or phone numbers.
   */
  async process(job: Job<NotificationDispatchJob>): Promise<{ delivered: boolean }> {
    if (job.name !== 'communications-dispatch') {
      return { delivered: true };
    }

    const { notificationId, channel, recipientEmail, recipientPhone, title, body } = job.data;

    if (channel === 'EMAIL' && recipientEmail) {
      const res = await this.mail.sendMail({
        to: recipientEmail,
        subject: title,
        text: body,
      });
      await this.repo.markNotificationDelivered(notificationId, res.providerMessageId);
      return { delivered: true };
    }

    if (channel === 'SMS') {
      const targetPhone =
        recipientPhone ??
        (typeof this.repo.findNotificationRecipientPhone === 'function'
          ? await this.repo.findNotificationRecipientPhone(notificationId)
          : null);
      if (!targetPhone) {
        await this.repo.markNotificationFailed(notificationId);
        return { delivered: false };
      }

      const res = await this.sms.sendSms({
        toPhone: targetPhone,
        purpose: 'NOTICE',
        variables: { var1: title, var2: body },
        renderedText: `${title}: ${body}`,
        correlationId: notificationId,
      });
      await this.repo.markNotificationDelivered(notificationId, res.providerMessageId);
      return { delivered: true };
    }

    await this.repo.markNotificationDelivered(notificationId, `in-app:${notificationId}`);
    return { delivered: true };
  }

  @OnWorkerEvent('failed')
  async handleFailedJob(
    job: Job<NotificationDispatchJob> | undefined,
    err: Error,
  ): Promise<void> {
    if (!job || job.name !== 'communications-dispatch') return;

    const maxAttempts = job.opts.attempts ?? 1;
    if (job.attemptsMade < maxAttempts) {
      this.logger.warn({
        notificationId: job.data.notificationId,
        channel: job.data.channel,
        attempt: job.attemptsMade,
        maxAttempts,
        msg: 'Notification delivery attempt failed; retry scheduled',
      });
      return;
    }

    await this.repo.markNotificationFailed(job.data.notificationId).catch(() => undefined);
    const dlqEntry = JSON.stringify({
      notificationId: job.data.notificationId,
      channel: job.data.channel,
      attemptsMade: job.attemptsMade,
      errorClass: err.name || 'Error',
      failedAt: new Date().toISOString(),
    });
    const client = this.redis.getClient();
    await client.lpush(NOTIFICATIONS_DLQ_KEY, dlqEntry).catch(() => undefined);
    await client.ltrim(NOTIFICATIONS_DLQ_KEY, 0, 999).catch(() => undefined);

    this.logger.error({
      notificationId: job.data.notificationId,
      channel: job.data.channel,
      attemptsMade: job.attemptsMade,
      errorClass: err.name || 'Error',
      msg: 'Notification moved to dead-letter list after exhausting retries',
    });
  }
}
