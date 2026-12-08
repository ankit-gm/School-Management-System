import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';
import { MailTransportService } from '../../common/mail/mail-transport.service';
import { RedisService } from '../../common/redis/redis.service';
import { CommunicationsRepository } from './communications.repository';

const SANDBOX_SMS_OUTBOX_KEY = 'sandbox:sms:outbox';

export interface NotificationDispatchJob {
  notificationId: string;
  recipientEmail?: string | null;
  recipientHasPhone?: boolean;
  channel: 'IN_APP' | 'EMAIL' | 'SMS';
  title: string;
  body: string;
}

@Processor('notifications')
@Injectable()
export class NotificationsProcessor extends WorkerHost {
  constructor(
    private readonly mail: MailTransportService,
    private readonly redis: RedisService,
    private readonly repo: CommunicationsRepository,
  ) {
    super();
  }

  /**
   * Dispatches notification jobs strictly via sandbox providers (Mailpit SMTP / SMS sandbox buffer).
   * Never logs message bodies or phone numbers.
   */
  async process(job: Job<NotificationDispatchJob>): Promise<{ delivered: boolean }> {
    if (job.name !== 'communications-dispatch') {
      return { delivered: true };
    }

    const { notificationId, channel, recipientEmail, title, body } = job.data;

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
      // Strictly sandbox SMS provider until TRAI DLT PE/Template IDs are configured for production
      const providerMessageId = `sandbox-sms:${Date.now()}`;
      const client = this.redis.getClient();
      await client.lpush(
        SANDBOX_SMS_OUTBOX_KEY,
        JSON.stringify({ notificationId, provider: 'SANDBOX_SMS', sentAt: new Date().toISOString() }),
      );
      await client.ltrim(SANDBOX_SMS_OUTBOX_KEY, 0, 99);
      await this.repo.markNotificationDelivered(notificationId, providerMessageId);
      return { delivered: true };
    }

    await this.repo.markNotificationDelivered(notificationId, `in-app:${notificationId}`);
    return { delivered: true };
  }
}
