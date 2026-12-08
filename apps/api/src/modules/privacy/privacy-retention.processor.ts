import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job } from 'bullmq';
import type { AppEnv } from '../../common/config/env.config';
import { PrivacyService } from './privacy.service';

export interface RetentionJobPayload {
  dryRun?: boolean;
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

    return this.privacyService.runRetention(
      null,
      {
        dryRun: job.data?.dryRun ?? false,
        rejectedApplicationDays: rejectedDays,
        messageRetentionDays: messageDays,
      },
      { requestId: `retention-job:${job.id ?? 'manual'}` },
    );
  }
}
