import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppEnv } from '../../common/config/env.config';
import { RazorpayService } from './razorpay.service';

describe('RazorpayService (Test Mode)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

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

  it('creates synthetic orders in placeholder mode and verifies HMAC-SHA256 signatures', async () => {
    const svc = new RazorpayService(makeConfig());
    const order = await svc.createTestOrder(145000, 'INV-1', { invoiceId: 'inv-1' });
    expect(order.orderId).toMatch(/^order_test_/);
    expect(await svc.fetchOrderPayments(order.orderId)).toEqual([]);

    const raw = Buffer.from(JSON.stringify({ event: 'payment.captured', amount: 1450000 }));
    const validSig = createHmac('sha256', 'test_webhook_secret').update(raw).digest('hex');

    expect(svc.verifyWebhookSignature(raw, validSig)).toBe(true);
    expect(svc.verifyWebhookSignature(raw, '0'.repeat(64))).toBe(false);
    expect(svc.verifyWebhookSignature(raw, 'short')).toBe(false);
    expect(svc.verifyWebhookSignature(raw, undefined)).toBe(false);

    const checkoutSig = createHmac('sha256', 'test_key_secret')
      .update('order_1|pay_1')
      .digest('hex');
    expect(svc.verifyCheckoutSignature('order_1', 'pay_1', checkoutSig)).toBe(true);
    expect(svc.verifyCheckoutSignature('order_1', 'pay_1', 'bad')).toBe(false);
  });

  it('calls Razorpay REST test endpoints when non-placeholder test key is configured and handles errors', async () => {
    const svc = new RazorpayService(makeConfig('rzp_test_realkey123'));

    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: 'order_rzp_99', amount: 50000 }),
    }) as never;
    const order = await svc.createTestOrder(50000, 'INV-99', { invoiceId: 'inv-99' });
    expect(order.orderId).toBe('order_rzp_99');

    global.fetch = vi.fn().mockResolvedValueOnce({ ok: false, status: 502 }) as never;
    await expect(svc.createTestOrder(50000, 'INV-99', {})).rejects.toThrow(/502/);

    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [{ id: 'pay_99', order_id: 'order_rzp_99', amount: 50000, status: 'captured' }] }),
    }) as never;
    const payments = await svc.fetchOrderPayments('order_rzp_99');
    expect(payments).toHaveLength(1);

    global.fetch = vi.fn().mockResolvedValueOnce({ ok: false, status: 500 }) as never;
    await expect(svc.fetchOrderPayments('order_rzp_99')).rejects.toThrow(/500/);
  });
});
