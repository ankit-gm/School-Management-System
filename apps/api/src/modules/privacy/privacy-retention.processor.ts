import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job } from 'bullmq';
import type { AppEnv } from '../../common/config/env.config';
import { PrivacyService } from './privacy.service';

export interface RetentionJobPayload {
  dryRun?: boolean;
  confirmExecution?: boolean;
  rejectedApplicationDays?: number;
  messageRetentionDays?: number;
}

@Processor('privacy-retention')
@Injectable()
export class PrivacyRetentionProcessor extends WorkerHost {
  constructor(
    private readonly privacyService: PrivacyService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {
    super();
  }

  async process(job: Job<RetentionJobPayload>) {
    const rejectedDays =
      job.data?.rejectedApplicationDays ??
      this.config.get('REJECTED_APPLICATION_RETENTION_DAYS', { infer: true }) ??
      90;
    const messageDays =
      job.data?.messageRetentionDays ??
      this.config.get('MESSAGE_RETENTION_DAYS', { infer: true }) ??
      180;

    const contactDays = this.config.get('CONTACT_INBOX_RETENTION_DAYS', { infer: true }) ?? 180;
    const careerDays = this.config.get('CAREER_INBOX_RETENTION_DAYS', { infer: true }) ?? 365;

    // Scheduled jobs default strictly to dryRun=true unless executed via explicit admin approval
    return this.privacyService.runRetention(
      null,
      {
        dryRun: true,
        confirmExecution: false,
        rejectedApplicationDays: rejectedDays,
        messageRetentionDays: messageDays,
        contactInboxDays: contactDays,
        careerInboxDays: careerDays,
      },
      { requestId: `retention-job:${job.id ?? 'scheduled'}` },
    );
  }
}
