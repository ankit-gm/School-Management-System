import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import type { AppEnv } from '../../common/config/env.config';

export interface RazorpayOrderResult {
  orderId: string;
  amountPaise: number;
  currency: 'INR';
  keyId: string;
  mode: 'test';
}

export interface RazorpayFetchedPayment {
  id: string;
  order_id: string;
  amount: number;
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
}

@Injectable()
export class RazorpayService {
  private readonly keyId: string;
  private readonly keySecret: string;
  private readonly webhookSecret: string;

  constructor(config: ConfigService<AppEnv, true>) {
    this.keyId = config.get('RAZORPAY_KEY_ID', { infer: true });
    this.keySecret = config.get('RAZORPAY_KEY_SECRET', { infer: true });
    this.webhookSecret = config.get('RAZORPAY_WEBHOOK_SECRET', { infer: true });

    if (this.keyId.startsWith('rzp_live_')) {
      throw new Error('Live Razorpay keys are blocked; only Razorpay test mode is enabled');
    }
    if (this.webhookSecret === this.keySecret) {
      throw new Error('RAZORPAY_WEBHOOK_SECRET must be separate from RAZORPAY_KEY_SECRET');
    }
  }

  async createTestOrder(
    amountPaise: number,
    receipt: string,
    notes: Record<string, string>,
  ): Promise<RazorpayOrderResult> {
    if (this.keyId === 'rzp_test_placeholder') {
      return {
        orderId: `order_test_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
        amountPaise,
        currency: 'INR',
        keyId: this.keyId,
        mode: 'test',
      };
    }

    const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt,
        notes,
      }),
    });

    if (!res.ok) {
      throw new Error(`Razorpay test order creation failed (${res.status})`);
    }
    const body = (await res.json()) as { id: string; amount: number };
    return {
      orderId: body.id,
      amountPaise: body.amount,
      currency: 'INR',
      keyId: this.keyId,
      mode: 'test',
    };
  }

  async fetchOrderPayments(orderId: string): Promise<RazorpayFetchedPayment[]> {
    if (this.keyId === 'rzp_test_placeholder') {
      return [];
    }

    const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    const res = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}/payments`, {
      headers: { Authorization: `Basic ${auth}` },
    });
    if (!res.ok) {
      throw new Error(`Razorpay order payments fetch failed (${res.status})`);
    }
    const body = (await res.json()) as { items?: RazorpayFetchedPayment[] };
    return body.items ?? [];
  }

  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
    if (!signatureHeader) return false;
    const expected = createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex');
    const bufA = Buffer.from(expected, 'utf8');
    const bufB = Buffer.from(signatureHeader.trim(), 'utf8');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }

  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string): boolean {
    const expected = createHmac('sha256', this.keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
    const bufA = Buffer.from(expected, 'utf8');
    const bufB = Buffer.from(signature.trim(), 'utf8');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }
}
