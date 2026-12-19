import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { RESOURCES } from '@sms/shared';
import type { Job, Queue } from 'bullmq';
import { AuditService } from '../audit/audit.service';
import { PublicContentPurgeService } from '../public-content/public-content-purge.service';
import { ContentRepository } from './content.repository';

export const CONTENT_SCHEDULER_QUEUE = 'content-scheduler';

@Processor(CONTENT_SCHEDULER_QUEUE)
@Injectable()
export class ContentSchedulerProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(ContentSchedulerProcessor.name);

  constructor(
    @InjectQueue(CONTENT_SCHEDULER_QUEUE) private readonly schedulerQueue: Queue,
    private readonly repo: ContentRepository,
    private readonly purgeService: PublicContentPurgeService,
    private readonly audit: AuditService,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    if (process.env['NODE_ENV'] === 'test') {
      return;
    }
    try {
      await this.schedulerQueue.upsertJobScheduler(
        'content-scheduler-minute-tick',
        { pattern: '* * * * *' },
        { name: 'tick-scheduled-content', data: {} },
      );
    } catch (err) {
      this.logger.warn(`Failed to register repeatable content scheduler job: ${(err as Error).message}`);
    }
  }

  async process(_job: Job): Promise<{ publishedCount: number; unpublishedCount: number }> {
    const res = await this.repo.runScheduledTransitions();
    if (res.publishedCount > 0 || res.unpublishedCount > 0) {
      await this.purgeService.requestPurge({
        paths: ['/en', '/hi', '/en/news', '/hi/news', '/en/notices', '/hi/notices', '/en/careers', '/hi/careers'],
        reason: 'scheduled_content_transition',
      });
      await this.audit.log({
        action: 'PUBLIC_CONTENT_SCHEDULED_TRANSITION',
        resource: RESOURCES.CONTENT,
        status: 'SUCCESS',
        metadata: res,
      });
    }
    return { publishedCount: res.publishedCount, unpublishedCount: res.unpublishedCount };
  }
}
