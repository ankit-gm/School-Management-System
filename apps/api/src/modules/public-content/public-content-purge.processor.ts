import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RESOURCES } from '@sms/shared';
import type { Job } from 'bullmq';
import type { AppEnv } from '../../common/config/env.config';
import { MetricsService } from '../../common/metrics/metrics.service';
import { validateExternalHttpsUrl } from '../../common/security/ssrf-url';
import { AuditService } from '../audit/audit.service';
import {
  buildRevalidationRequestHeaders,
  PUBLIC_CONTENT_PURGE_QUEUE,
  type PurgeRequestPayload,
} from './public-content-purge.service';

@Processor(PUBLIC_CONTENT_PURGE_QUEUE)
export class PublicContentPurgeProcessor extends WorkerHost {
  private readonly logger = new Logger(PublicContentPurgeProcessor.name);

  constructor(
    private readonly config: ConfigService<AppEnv, true>,
    private readonly metrics: MetricsService,
    private readonly audit: AuditService,
  ) {
    super();
  }

  async process(job: Job<PurgeRequestPayload>): Promise<{ skipped?: boolean; revalidated?: boolean }> {
    const revalidateUrl = this.config.get('SITE_REVALIDATE_URL', { infer: true });
    if (!revalidateUrl) {
      return { skipped: true };
    }

    const nodeEnv = this.config.get('NODE_ENV', { infer: true });
    if (nodeEnv === 'production') {
      validateExternalHttpsUrl(revalidateUrl, 'SITE_REVALIDATE_URL');
    }

    const secret = this.config.get('SITE_REVALIDATION_SECRET', { infer: true });
    if (!secret) {
      throw new Error('SITE_REVALIDATION_SECRET is required when SITE_REVALIDATE_URL is configured');
    }

    const rawBody = JSON.stringify({
      paths: job.data.paths,
      reason: job.data.reason,
    });
    const headers = buildRevalidationRequestHeaders(secret, rawBody);

    const res = await fetch(revalidateUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Revalidate-Timestamp': headers.timestamp,
        'X-Revalidate-Nonce': headers.nonce,
        'X-Revalidate-Signature': headers.signature,
      },
      body: rawBody,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      throw new Error(`Revalidation callback failed with status ${res.status}`);
    }

    const parsed = (await res.json().catch(() => null)) as { revalidated?: boolean } | null;
    if (!parsed?.revalidated) {
      throw new Error('Revalidation callback did not return takedown confirmation { revalidated: true }');
    }

    return { revalidated: true };
  }

  @OnWorkerEvent('failed')
  async onFailed(job: Job<PurgeRequestPayload> | undefined, error: Error): Promise<void> {
    this.metrics.incPublicPurgeFailure();
    this.logger.error(
      `Public content purge failed (attempt ${job?.attemptsMade ?? 0}): ${error.message}`,
    );
    try {
      await this.audit.log({
        actorUserId: job?.data?.triggeredByUserId,
        action: 'PUBLIC_CONTENT_PURGE_FAILED',
        resource: RESOURCES.CONTENT,
        status: 'ERROR',
        requestId: job?.data?.requestId,
        metadata: {
          reason: job?.data?.reason,
          pathsCount: job?.data?.paths?.length ?? 0,
          attemptsMade: job?.attemptsMade ?? 0,
          error: error.message.slice(0, 200),
        },
      });
    } catch {
      // Never mask original worker failure
    }
  }
}
