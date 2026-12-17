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

  const makeConfig = (keyId = 'rzp_test_placeholder', webhookSecret = 'test_webhook_secret') => {
    const get = vi.fn((k: string) => {
      if (k === 'RAZORPAY_KEY_ID') return keyId;
      if (k === 'RAZORPAY_KEY_SECRET') return 'test_key_secret';
      if (k === 'RAZORPAY_WEBHOOK_SECRET') return webhookSecret;
      return '';
    });
    return { get } as unknown as ConfigService<AppEnv, true> & { get: ReturnType<typeof vi.fn> };
  };

  it('reads config keys with { infer: true }, refuses live keys, and rejects shared secrets', () => {
    const cfg = makeConfig('rzp_test_placeholder');
    new RazorpayService(cfg);
    expect(cfg.get).toHaveBeenCalledWith('RAZORPAY_KEY_ID', { infer: true });
    expect(cfg.get).toHaveBeenCalledWith('RAZORPAY_KEY_SECRET', { infer: true });
    expect(cfg.get).toHaveBeenCalledWith('RAZORPAY_WEBHOOK_SECRET', { infer: true });

    expect(() => new RazorpayService(makeConfig('rzp_live_12345'))).toThrow(
      /Live Razorpay keys are blocked/,
    );
    expect(() => new RazorpayService(makeConfig('rzp_test_placeholder', 'test_key_secret'))).toThrow(
      /must be separate from RAZORPAY_KEY_SECRET/,
    );
  });

  it('creates synthetic orders in placeholder mode and verifies HMAC-SHA256 signatures cleanly', async () => {
    const svc = new RazorpayService(makeConfig());
    const order = await svc.createTestOrder(145000, 'INV-1', { invoiceId: 'inv-1' });
    expect(order).toEqual({
      orderId: expect.stringMatching(/^order_test_[0-9a-f]{14}$/),
      amountPaise: 145000,
      currency: 'INR',
      keyId: 'rzp_test_placeholder',
      mode: 'test',
    });
    expect(order.orderId).not.toContain('-');
    expect(await svc.fetchOrderPayments(order.orderId)).toEqual([]);

    const raw = Buffer.from(JSON.stringify({ event: 'payment.captured', amount: 1450000 }));
    const validSig = createHmac('sha256', 'test_webhook_secret').update(raw).digest('hex');

    expect(svc.verifyWebhookSignature(raw, validSig)).toBe(true);
    expect(svc.verifyWebhookSignature(raw, `  ${validSig}  `)).toBe(true);
    expect(svc.verifyWebhookSignature(raw, '0'.repeat(64))).toBe(false);
    expect(svc.verifyWebhookSignature(raw, 'short')).toBe(false);
    expect(svc.verifyWebhookSignature(raw, undefined)).toBe(false);
    expect(svc.verifyWebhookSignature(raw, '')).toBe(false);

    const checkoutSig = createHmac('sha256', 'test_key_secret')
      .update('order_1|pay_1')
      .digest('hex');
    expect(svc.verifyCheckoutSignature('order_1', 'pay_1', checkoutSig)).toBe(true);
    expect(svc.verifyCheckoutSignature('order_1', 'pay_1', ` ${checkoutSig} `)).toBe(true);
    expect(svc.verifyCheckoutSignature('order_1', 'pay_1', 'bad')).toBe(false);
    expect(svc.verifyCheckoutSignature('order_1', 'pay_1', '0'.repeat(64))).toBe(false);
  });

  it('calls Razorpay REST test endpoints with Basic auth, encoded orderId, exact JSON body, and handles empty/error responses', async () => {
    const svc = new RazorpayService(makeConfig('rzp_test_realkey123'));
    const expectedAuth = `Basic ${Buffer.from('rzp_test_realkey123:test_key_secret').toString('base64')}`;

    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: 'order_rzp_99', amount: 50000 }),
    });
    global.fetch = fetchMock as never;

    const order = await svc.createTestOrder(50000, 'INV-99', { invoiceId: 'inv-99' });
    expect(order).toEqual({
      orderId: 'order_rzp_99',
      amountPaise: 50000,
      currency: 'INR',
      keyId: 'rzp_test_realkey123',
      mode: 'test',
    });
    expect(fetchMock).toHaveBeenCalledWith('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: expectedAuth,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: 50000,
        currency: 'INR',
        receipt: 'INV-99',
        notes: { invoiceId: 'inv-99' },
      }),
    });

    global.fetch = vi.fn().mockResolvedValueOnce({ ok: false, status: 502 }) as never;
    await expect(svc.createTestOrder(50000, 'INV-99', {})).rejects.toThrow(
      'Razorpay test order creation failed (502)',
    );

    const fetchPaymentsMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [{ id: 'pay_99', order_id: 'order/99', amount: 50000, status: 'captured' }] }),
    });
    global.fetch = fetchPaymentsMock as never;
    const payments = await svc.fetchOrderPayments('order/99');
    expect(payments).toHaveLength(1);
    expect(fetchPaymentsMock).toHaveBeenCalledWith(
      'https://api.razorpay.com/v1/orders/order%2F99/payments',
      { headers: { Authorization: expectedAuth } },
    );

    // Missing items defaults cleanly to empty array
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({}),
    }) as never;
    expect(await svc.fetchOrderPayments('order_empty')).toEqual([]);

    global.fetch = vi.fn().mockResolvedValueOnce({ ok: false, status: 500 }) as never;
    await expect(svc.fetchOrderPayments('order_rzp_99')).rejects.toThrow(
      'Razorpay order payments fetch failed (500)',
    );
  });
});
