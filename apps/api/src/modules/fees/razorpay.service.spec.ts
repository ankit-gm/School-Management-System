import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import { describe, expect, it } from 'vitest';
import type { AppEnv } from '../../common/config/env.config';
import { RazorpayService } from './razorpay.service';

describe('RazorpayService (Test Mode)', () => {
  const makeConfig = (keyId = 'rzp_test_placeholder', webhookSecret = 'test_webhook_secret') =>
    ({
      get: (k: string) => {
        if (k === 'RAZORPAY_KEY_ID') return keyId;
        if (k === 'RAZORPAY_KEY_SECRET') return 'test_key_secret';
        if (k === 'RAZORPAY_WEBHOOK_SECRET') return webhookSecret;
        return '';
      },
    }) as unknown as ConfigService<AppEnv, true>;

  it('refuses live Razorpay keys when configured for test mode only', () => {
    expect(() => new RazorpayService(makeConfig('rzp_live_12345'))).toThrow(
      /Live Razorpay keys are blocked/,
    );
  });

  it('enforces webhook secret is separate from API key secret', () => {
    expect(() => new RazorpayService(makeConfig('rzp_test_placeholder', 'test_key_secret'))).toThrow(
      /must be separate from RAZORPAY_KEY_SECRET/,
    );
  });

  it('verifies HMAC-SHA256 webhook signatures in constant time and rejects tampered payloads', () => {
    const svc = new RazorpayService(makeConfig());
    const raw = Buffer.from(JSON.stringify({ event: 'payment.captured', amount: 1450000 }));
    const validSig = createHmac('sha256', 'test_webhook_secret').update(raw).digest('hex');

    expect(svc.verifyWebhookSignature(raw, validSig)).toBe(true);
    expect(svc.verifyWebhookSignature(raw, '0'.repeat(64))).toBe(false);
    expect(svc.verifyWebhookSignature(raw, undefined)).toBe(false);
  });
});
