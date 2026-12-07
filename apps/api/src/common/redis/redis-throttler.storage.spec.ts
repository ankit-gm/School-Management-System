import { describe, expect, it } from 'vitest';
import { RedisThrottlerStorage } from './redis-throttler.storage';
import type { RedisService } from './redis.service';

describe('RedisThrottlerStorage', () => {
  it('tracks hits in Redis and enforces blockDuration when limit is exceeded', async () => {
    const store = new Map<string, { val: string; exp?: number }>();
    const mockClient = {
      pttl: async (k: string) => {
        const entry = store.get(k);
        if (!entry) return -2;
        if (!entry.exp) return -1;
        return Math.max(1, entry.exp - Date.now());
      },
      incr: async (k: string) => {
        const prev = Number(store.get(k)?.val ?? '0');
        const next = prev + 1;
        store.set(k, { val: String(next), exp: store.get(k)?.exp });
        return next;
      },
      pexpire: async (k: string, ms: number) => {
        const entry = store.get(k);
        if (entry) entry.exp = Date.now() + ms;
        return 1;
      },
      set: async (k: string, val: string, _px: string, ms: number) => {
        store.set(k, { val, exp: Date.now() + ms });
        return 'OK';
      },
    };

    const storage = new RedisThrottlerStorage({
      getClient: () => mockClient,
    } as unknown as RedisService);

    const r1 = await storage.increment('ip1', 60_000, 2, 30_000, 'default');
    expect(r1.totalHits).toBe(1);
    expect(r1.isBlocked).toBe(false);

    const r2 = await storage.increment('ip1', 60_000, 2, 30_000, 'default');
    expect(r2.totalHits).toBe(2);
    expect(r2.isBlocked).toBe(false);

    const r3 = await storage.increment('ip1', 60_000, 2, 30_000, 'default');
    expect(r3.totalHits).toBe(3);
    expect(r3.isBlocked).toBe(true);
    expect(r3.timeToBlockExpire).toBe(30);
  });
});
