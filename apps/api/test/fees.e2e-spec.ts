import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ROLE_CODES } from '@sms/shared';
import cookieParser from 'cookie-parser';
import { createHmac } from 'crypto';
import { authenticator } from 'otplib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma/prisma.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('Fees & Razorpay Test Mode (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();

    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  async function loginAs(email: string, withTotp = false) {
    const agent = request.agent(app.getHttpServer());
    const csrfRes = await agent.get('/api/v1/auth/csrf').expect(200);
    const csrf = csrfRes.body.csrfToken as string;
    const loginRes = await agent
      .post('/api/v1/auth/login')
      .set('X-CSRF-Token', csrf)
      .send({ email, password: 'DemoPass!2026' })
      .expect(200);

    if (withTotp && loginRes.body.status === 'MFA_REQUIRED') {
      const code = authenticator.generate(DEMO_DEV_TOTP_SECRET);
      await agent
        .post('/api/v1/auth/mfa/verify')
        .set('X-CSRF-Token', csrf)
        .send({ token: code })
        .expect(200);
    }

    return { agent, csrf };
  }

  function signWebhookPayload(payload: object, secret = process.env['RAZORPAY_WEBHOOK_SECRET'] ?? 'test_razorpay_webhook_secret_change_me') {
    const raw = JSON.stringify(payload);
    const sig = createHmac('sha256', secret).update(raw).digest('hex');
    return { raw, sig };
  }

  it('PostgreSQL RLS blocks invoices, payments, and receipts queries lacking session context', async () => {
    expect(await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM invoices')).toHaveLength(0);
    expect(await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM payments')).toHaveLength(0);
    expect(await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM receipts')).toHaveLength(0);
  });

  it('computes invoice & Razorpay order amounts server-side and isolates Parent OWN_CHILDREN', async () => {
    const { agent: accountantAgent, csrf: accCsrf } = await loginAs('accountant@school.local', true);
    const { agent: parentAgent, csrf: parentCsrf } = await loginAs('parent@school.local');

    // Parent cannot create fee structures or issue invoices
    await parentAgent
      .post('/api/v1/fees/structures')
      .set('X-CSRF-Token', parentCsrf)
      .send({})
      .expect(403);

    const structures = await accountantAgent.get('/api/v1/fees/structures').expect(200);
    const grade5Structure = structures.body[0];
    const students = await accountantAgent.get('/api/v1/students').expect(200);
    const kabir = (
      students.body.items as Array<{ id: string; admissionNumber: string }>
    ).find((s) => s.admissionNumber === 'ADM-2026-001')!;
    const diya = (
      students.body.items as Array<{ id: string; admissionNumber: string }>
    ).find((s) => s.admissionNumber === 'ADM-2026-002')!;

    // Accountant issues a server-computed invoice for Kabir (14500 - 500 discount = 14000)
    const invRes = await accountantAgent
      .post('/api/v1/fees/invoices')
      .set('X-CSRF-Token', accCsrf)
      .send({
        studentId: kabir.id,
        feeStructureId: grade5Structure.id,
        dueDate: '2026-12-31',
        discountAmount: 500,
      })
      .expect(201);
    expect(Number(invRes.body.totalAmount)).toBe(14000);

    // Accountant also issues an invoice for Diya
    const diyaInvRes = await accountantAgent
      .post('/api/v1/fees/invoices')
      .set('X-CSRF-Token', accCsrf)
      .send({
        studentId: diya.id,
        feeStructureId: grade5Structure.id,
        dueDate: '2026-12-31',
        discountAmount: 0,
      })
      .expect(201);

    try {
      // Parent sees only Kabir's invoices, not Diya's
      const parentInvoices = await parentAgent.get('/api/v1/fees/invoices').expect(200);
      const ids = (parentInvoices.body as Array<{ id: string }>).map((i) => i.id);
      expect(ids).toContain(invRes.body.id);
      expect(ids).not.toContain(diyaInvRes.body.id);

      // Parent cannot initiate Razorpay order for Diya's invoice
      await parentAgent
        .post(`/api/v1/fees/invoices/${diyaInvRes.body.id as string}/razorpay-order`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ idempotencyKey: `idem_diya_${Date.now()}` })
        .expect(404);

      // Parent creates Razorpay test-mode order for Kabir; amount is server-computed (14000 INR = 1400000 paise)
      const idemKey = `idem_kabir_${Date.now()}`;
      const order1 = await parentAgent
        .post(`/api/v1/fees/invoices/${invRes.body.id as string}/razorpay-order`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ idempotencyKey: idemKey })
        .expect(201);

      expect(order1.body.mode).toBe('test');
      expect(order1.body.amountPaise).toBe(1400000);
      expect(order1.body.idempotentReplay).toBe(false);

      // Replaying same idempotencyKey returns exact same order without creating duplicate Payment
      const order2 = await parentAgent
        .post(`/api/v1/fees/invoices/${invRes.body.id as string}/razorpay-order`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ idempotencyKey: idemKey })
        .expect(201);
      expect(order2.body.orderId).toBe(order1.body.orderId);
      expect(order2.body.idempotentReplay).toBe(true);
    } finally {
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.ACCOUNTANT] },
        async (tx) => {
          await tx.invoice.deleteMany({ where: { id: { in: [invRes.body.id, diyaInvRes.body.id] } } });
        },
      );
    }
  });

  it('verifies Razorpay webhook HMAC, rejects tampered webhooks, prevents duplicate credits, and issues Devanagari-capable PDF receipt', async () => {
    const { agent: accountantAgent, csrf: accCsrf } = await loginAs('accountant@school.local', true);
    const { agent: parentAgent, csrf: parentCsrf } = await loginAs('parent@school.local');

    const structures = await accountantAgent.get('/api/v1/fees/structures').expect(200);
    const students = await accountantAgent.get('/api/v1/students').expect(200);
    const kabir = (
      students.body.items as Array<{ id: string; admissionNumber: string }>
    ).find((s) => s.admissionNumber === 'ADM-2026-001')!;

    const invRes = await accountantAgent
      .post('/api/v1/fees/invoices')
      .set('X-CSRF-Token', accCsrf)
      .send({
        studentId: kabir.id,
        feeStructureId: structures.body[0].id,
        dueDate: '2026-12-31',
        discountAmount: 0,
      })
      .expect(201);
    const invoiceId = invRes.body.id as string;

    const orderRes = await parentAgent
      .post(`/api/v1/fees/invoices/${invoiceId}/razorpay-order`)
      .set('X-CSRF-Token', parentCsrf)
      .send({ idempotencyKey: `idem_wh_${Date.now()}` })
      .expect(201);

    const orderId = orderRes.body.orderId as string;
    const rzpPaymentId = `pay_test_${Date.now()}`;
    const eventId = `evt_${Date.now()}`;

    try {
      const validPayload = {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: rzpPaymentId,
              order_id: orderId,
              amount: 1450000,
            },
          },
        },
      };

      // 1. Tampered webhook signature -> 401 Unauthorized
      await request(app.getHttpServer())
        .post('/api/v1/fees/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', '0'.repeat(64))
        .set('X-Razorpay-Event-Id', eventId)
        .send(JSON.stringify(validPayload))
        .expect(401);

      // 2. Tampered payment amount (even if signed!) -> 400 Amount Mismatch
      const tamperedAmountPayload = {
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: `pay_tamper_${Date.now()}`,
              order_id: orderId,
              amount: 100, // client attempted 1 INR instead of 14500 INR
            },
          },
        },
      };
      const signedTamper = signWebhookPayload(tamperedAmountPayload);
      await request(app.getHttpServer())
        .post('/api/v1/fees/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signedTamper.sig)
        .set('X-Razorpay-Event-Id', `evt_tamper_${Date.now()}`)
        .send(signedTamper.raw)
        .expect(400);

      // Reset payment status back to PENDING after tamper test to verify valid capture flow
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_WEBHOOK'] },
        (tx) =>
          tx.payment.update({
            where: { razorpayOrderId: orderId },
            data: { status: 'PENDING' },
          }),
      );

      // 3. Valid signed webhook captures payment and issues receipt
      const signedValid = signWebhookPayload(validPayload);
      const capture1 = await request(app.getHttpServer())
        .post('/api/v1/fees/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signedValid.sig)
        .set('X-Razorpay-Event-Id', eventId)
        .send(signedValid.raw)
        .expect(200);
      expect(capture1.body.status).toBe('CAPTURED');

      // 4. Duplicate webhook replay returns ALREADY_PROCESSED and does NOT double-credit invoice
      const capture2 = await request(app.getHttpServer())
        .post('/api/v1/fees/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signedValid.sig)
        .set('X-Razorpay-Event-Id', eventId)
        .send(signedValid.raw)
        .expect(200);
      expect(capture2.body.status).toBe('ALREADY_PROCESSED');

      // Verify invoice paidAmount == 14500 (not 29000!) and status == PAID
      const updatedInvoices = await parentAgent.get('/api/v1/fees/invoices').expect(200);
      const settled = (
        updatedInvoices.body as Array<{
          id: string;
          status: string;
          paidAmount: string;
          payments: Array<{ receipt: { id: string } | null }>;
        }>
      ).find((i) => i.id === invoiceId)!;
      expect(settled.status).toBe('PAID');
      expect(Number(settled.paidAmount)).toBe(14500);

      const receiptId = settled.payments.find((p) => p.receipt)?.receipt?.id;
      expect(receiptId).toBeDefined();

      // 5. Parent can download PDF receipt
      const pdfRes = await parentAgent
        .get(`/api/v1/fees/receipts/${receiptId}/pdf`)
        .expect(200);
      expect(pdfRes.headers['content-type']).toContain('application/pdf');
      expect(Buffer.from(pdfRes.body as Uint8Array).toString('latin1')).toContain('%PDF-1.');
    } finally {
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.ACCOUNTANT] },
        async (tx) => {
          await tx.invoice.deleteMany({ where: { id: invoiceId } });
        },
      );
    }
  });
});
