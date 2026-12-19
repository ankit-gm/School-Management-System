import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { createHmac, randomBytes } from 'crypto';
import { RedisService } from '../../common/redis/redis.service';

export const PUBLIC_CONTENT_PURGE_QUEUE = 'public-content-purge';
export const PUBLIC_CONTENT_CACHE_VERSION_KEY = 'public-content:cache-version';

export interface PurgeRequestPayload {
  paths: string[];
  reason: string;
  triggeredByUserId?: string;
  requestId?: string;
}

export function signRevalidationPayload(
  secret: string,
  timestampSeconds: number,
  nonce: string,
  rawBody: string,
): string {
  return createHmac('sha256', secret)
    .update(`${timestampSeconds}.${nonce}.${rawBody}`)
    .digest('hex');
}

export function buildRevalidationRequestHeaders(secret: string, rawBody: string): {
  timestamp: string;
  nonce: string;
  signature: string;
} {
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = randomBytes(16).toString('hex');
  const signature = signRevalidationPayload(secret, timestamp, nonce, rawBody);
  return {
    timestamp: String(timestamp),
    nonce,
    signature,
  };
}

@Injectable()
export class PublicContentPurgeService {
  private readonly logger = new Logger(PublicContentPurgeService.name);

  constructor(
    @InjectQueue(PUBLIC_CONTENT_PURGE_QUEUE) private readonly purgeQueue: Queue,
    private readonly redis: RedisService,
  ) {}

  /**
   * Synchronously bumps the Redis cache namespace version so public API responses
   * never serve stale Redis-cached DTOs, and asynchronously enqueues the CDN/ISR
   * revalidation webhook job with exponential retries.
   */
  async requestPurge(payload: PurgeRequestPayload): Promise<{ cacheInvalidated: boolean; jobQueued: boolean }> {
    let cacheInvalidated = false;
    try {
      await this.redis.getClient().incr(PUBLIC_CONTENT_CACHE_VERSION_KEY);
      cacheInvalidated = true;
    } catch (err) {
      this.logger.warn(`Failed to bump public-content Redis cache version: ${(err as Error).message}`);
    }

    let jobQueued = false;
    try {
      await this.purgeQueue.add(
        'revalidate-paths',
        payload,
        {
          attempts: 5,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: 50,
          removeOnFail: 200,
        },
      );
      jobQueued = true;
    } catch (err) {
      this.logger.error(`Failed to enqueue public-content purge job: ${(err as Error).message}`);
    }

    return { cacheInvalidated, jobQueued };
  }
}
