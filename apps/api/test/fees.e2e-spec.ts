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
import { FeesReconciliationService } from '../src/modules/fees/fees-reconciliation.service';

const DEMO_DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

describe('Fees, Razorpay Hardening, Maker-Checker, Credit Notes & RLS (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let reconciliationService: FeesReconciliationService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();

    prisma = app.get(PrismaService);
    reconciliationService = app.get(FeesReconciliationService);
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

  function signWebhookPayload(
    payload: object,
    secret = process.env['RAZORPAY_WEBHOOK_SECRET'] ?? 'test_razorpay_webhook_secret_change_me',
  ) {
    const raw = JSON.stringify(payload);
    const sig = createHmac('sha256', secret).update(raw).digest('hex');
    return { raw, sig };
  }

  async function createTestInvoice(amountDiscount = 0) {
    const { agent: accountantAgent, csrf: accCsrf } = await loginAs('accountant@school.local', true);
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
        discountAmount: amountDiscount,
      })
      .expect(201);

    return { invoiceId: invRes.body.id as string, accountantAgent, accCsrf };
  }

  async function cleanupInvoice(invoiceId: string) {
    await prisma.withRlsContext(
      { userId: '00000000-0000-0000-0000-000000000000', roleCodes: [ROLE_CODES.ACCOUNTANT] },
      async (tx) => {
        await tx.reconciliationException.deleteMany({ where: { invoiceId } });
        await tx.invoice.deleteMany({ where: { id: invoiceId } });
      },
    );
  }

  it('PostgreSQL RLS blocks fee tables without context and prevents edits/deletes on receipts & credit_notes', async () => {
    expect(await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM invoices')).toHaveLength(0);
    expect(await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM payments')).toHaveLength(0);
    expect(await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM receipts')).toHaveLength(0);
    expect(await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM credit_notes')).toHaveLength(0);
    expect(
      await prisma.$queryRawUnsafe<unknown[]>('SELECT id FROM fee_adjustment_requests'),
    ).toHaveLength(0);

    await expect(prisma.$executeRawUnsafe('DELETE FROM receipts')).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe('DELETE FROM credit_notes')).rejects.toThrow();
  });

  it('handles concurrent duplicate webhooks and payment.captured + order.paid in single atomic transaction', async () => {
    const { invoiceId } = await createTestInvoice(0);
    const { agent: parentAgent, csrf: parentCsrf } = await loginAs('parent@school.local');

    try {
      const orderRes = await parentAgent
        .post(`/api/v1/fees/invoices/${invoiceId}/razorpay-order`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ idempotencyKey: `idem_conc_${Date.now()}` })
        .expect(201);
      const orderId = orderRes.body.orderId as string;
      const rzpPayId = `pay_conc_${Date.now()}`;
      const eventId = `evt_conc_${Date.now()}`;

      // Tampered signature must still return 401
      await request(app.getHttpServer())
        .post('/api/v1/fees/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', 'f'.repeat(64))
        .send(JSON.stringify({ event: 'payment.captured' }))
        .expect(401);

      const capturedPayload = signWebhookPayload({
        event: 'payment.captured',
        payload: { payment: { entity: { id: rzpPayId, order_id: orderId, amount: 1450000 } } },
      });

      // Concurrent duplicate delivery via Promise.all
      const [r1, r2] = await Promise.all([
        request(app.getHttpServer())
          .post('/api/v1/fees/webhooks/razorpay')
          .set('Content-Type', 'application/json')
          .set('X-Razorpay-Signature', capturedPayload.sig)
          .set('X-Razorpay-Event-Id', eventId)
          .send(capturedPayload.raw)
          .expect(200),
        request(app.getHttpServer())
          .post('/api/v1/fees/webhooks/razorpay')
          .set('Content-Type', 'application/json')
          .set('X-Razorpay-Signature', capturedPayload.sig)
          .set('X-Razorpay-Event-Id', eventId)
          .send(capturedPayload.raw)
          .expect(200),
      ]);

      const statuses = [r1.body.status, r2.body.status].sort();
      expect(statuses).toEqual(['ALREADY_PROCESSED', 'CAPTURED']);

      // order.paid arrives later with a DIFFERENT eventId for the SAME payment -> ALREADY_PROCESSED
      const orderPaidPayload = signWebhookPayload({
        event: 'order.paid',
        payload: {
          payment: { entity: { id: rzpPayId, order_id: orderId, amount: 1450000 } },
          order: { entity: { id: orderId } },
        },
      });
      const orderPaidRes = await request(app.getHttpServer())
        .post('/api/v1/fees/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', orderPaidPayload.sig)
        .set('X-Razorpay-Event-Id', `evt_order_paid_${Date.now()}`)
        .send(orderPaidPayload.raw)
        .expect(200);
      expect(orderPaidRes.body.status).toBe('ALREADY_PROCESSED');

      // Verify single credit & gapless FY receipt format (RCPT-FY26-27-xxxxxx)
      const invoicesRes = await parentAgent.get('/api/v1/fees/invoices').expect(200);
      const settled = (
        invoicesRes.body as Array<{
          id: string;
          paidAmount: string;
          status: string;
          payments: Array<{ receipt: { id: string; receiptNumber: string } | null }>;
        }>
      ).find((i) => i.id === invoiceId)!;
      expect(settled.status).toBe('PAID');
      expect(Number(settled.paidAmount)).toBe(14500);
      expect(settled.payments).toHaveLength(1);
      expect(settled.payments[0]!.receipt!.receiptNumber).toMatch(/^RCPT-FY\d{2}-\d{2}-\d{6}$/);
    } finally {
      await cleanupInvoice(invoiceId);
    }
  });

  it('records valid-signature post-order concession overpayment & amount mismatch as reconciliation exceptions with 200 OK', async () => {
    const { invoiceId, accountantAgent, accCsrf } = await createTestInvoice(0);
    const { agent: principalAgent, csrf: prinCsrf } = await loginAs('principal@school.local', true);
    const { agent: parentAgent, csrf: parentCsrf } = await loginAs('parent@school.local');

    try {
      // 1. Order created for 14500 INR
      const orderRes = await parentAgent
        .post(`/api/v1/fees/invoices/${invoiceId}/razorpay-order`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ idempotencyKey: `idem_conc_post_${Date.now()}` })
        .expect(201);
      const orderId = orderRes.body.orderId as string;

      // 2. Post-order concession of 2000 INR approved via Maker-Checker -> totalAmount becomes 12500
      const makerRes = await accountantAgent
        .post('/api/v1/fees/adjustments')
        .set('X-CSRF-Token', accCsrf)
        .send({
          invoiceId,
          type: 'CONCESSION',
          amount: 2000,
          reason: 'Sibling scholarship approved post-order',
        })
        .expect(201);
      expect(makerRes.body.applied).toBe(false);
      const adjId = makerRes.body.request.id as string;

      // Maker cannot self-approve
      await accountantAgent
        .post(`/api/v1/fees/adjustments/${adjId}/decide`)
        .set('X-CSRF-Token', accCsrf)
        .send({ decision: 'APPROVE' })
        .expect(403);

      // Principal (Checker != Maker) approves -> CreditNote issued, totalAmount becomes 12500
      const checkerRes = await principalAgent
        .post(`/api/v1/fees/adjustments/${adjId}/decide`)
        .set('X-CSRF-Token', prinCsrf)
        .send({ decision: 'APPROVE', decisionNotes: 'Verified sibling enrollment' })
        .expect(200);
      expect(checkerRes.body.creditNote.creditNoteNumber).toMatch(/^CN-FY\d{2}-\d{2}-\d{6}$/);

      // 3. Valid signed webhook arrives for original 1450000 paise -> returns 200 OK + RECONCILIATION_EXCEPTION
      const validPayload = signWebhookPayload({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: { id: `pay_over_${Date.now()}`, order_id: orderId, amount: 1450000 },
          },
        },
      });
      const whRes = await request(app.getHttpServer())
        .post('/api/v1/fees/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', validPayload.sig)
        .set('X-Razorpay-Event-Id', `evt_over_${Date.now()}`)
        .send(validPayload.raw)
        .expect(200);
      expect(whRes.body.status).toBe('RECONCILIATION_EXCEPTION');

      const exList = await accountantAgent
        .get('/api/v1/fees/reconciliation-exceptions')
        .expect(200);
      const ex = (exList.body as Array<{ invoiceId: string; type: string; receivedAmount: string }>).find(
        (e) => e.invoiceId === invoiceId,
      )!;
      expect(ex.type).toBe('OVERPAYMENT');
      expect(Number(ex.receivedAmount)).toBe(14500);
    } finally {
      await cleanupInvoice(invoiceId);
    }
  });

  it('handles partial payment, payment.failed, order.expired, refund.processed, void reasons, and BullMQ reconciliation sweep', async () => {
    const { invoiceId, accountantAgent, accCsrf } = await createTestInvoice(0);
    const { agent: parentAgent, csrf: parentCsrf } = await loginAs('parent@school.local');

    try {
      // 1. Order 1 fails via payment.failed webhook
      const ord1 = await parentAgent
        .post(`/api/v1/fees/invoices/${invoiceId}/razorpay-order`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ idempotencyKey: `idem_fail_${Date.now()}` })
        .expect(201);

      const failWh = signWebhookPayload({
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: `pay_fail_${Date.now()}`,
              order_id: ord1.body.orderId,
              error_description: 'Insufficient funds',
            },
          },
        },
      });
      const failRes = await request(app.getHttpServer())
        .post('/api/v1/fees/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', failWh.sig)
        .set('X-Razorpay-Event-Id', `evt_fail_${Date.now()}`)
        .send(failWh.raw)
        .expect(200);
      expect(failRes.body.status).toBe('FAILED_RECORDED');

      // 2. Order 2 expires via order.expired webhook
      const ord2 = await parentAgent
        .post(`/api/v1/fees/invoices/${invoiceId}/razorpay-order`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ idempotencyKey: `idem_exp_${Date.now()}` })
        .expect(201);
      const expWh = signWebhookPayload({
        event: 'order.expired',
        payload: { order: { entity: { id: ord2.body.orderId } } },
      });
      const expRes = await request(app.getHttpServer())
        .post('/api/v1/fees/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', expWh.sig)
        .set('X-Razorpay-Event-Id', `evt_exp_${Date.now()}`)
        .send(expWh.raw)
        .expect(200);
      expect(expRes.body.status).toBe('ORDER_EXPIRED');

      // 3. Order 3 captures partial payment (5000 INR = 500000 paise) -> PARTIALLY_PAID -> then refund.processed
      const ord3 = await parentAgent
        .post(`/api/v1/fees/invoices/${invoiceId}/razorpay-order`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ idempotencyKey: `idem_part_${Date.now()}` })
        .expect(201);
      const partPayId = `pay_part_${Date.now()}`;
      const partWh = signWebhookPayload({
        event: 'payment.captured',
        payload: {
          payment: { entity: { id: partPayId, order_id: ord3.body.orderId, amount: 500000 } },
        },
      });
      const partRes = await request(app.getHttpServer())
        .post('/api/v1/fees/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', partWh.sig)
        .set('X-Razorpay-Event-Id', `evt_part_${Date.now()}`)
        .send(partWh.raw)
        .expect(200);
      expect(partRes.body.status).toBe('RECONCILIATION_EXCEPTION'); // gateway partial vs full order triggers reconciliation flag

      // Refund processed restores paidAmount to 0 and issues CreditNote
      const refWh = signWebhookPayload({
        event: 'refund.processed',
        payload: { refund: { entity: { id: `rfnd_${Date.now()}`, payment_id: partPayId, amount: 500000 } } },
      });
      const refRes = await request(app.getHttpServer())
        .post('/api/v1/fees/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', refWh.sig)
        .set('X-Razorpay-Event-Id', `evt_ref_${Date.now()}`)
        .send(refWh.raw)
        .expect(200);
      expect(refRes.body.status).toBe('REFUND_PROCESSED');
      expect(refRes.body.creditNote.creditNoteNumber).toMatch(/^CN-FY\d{2}-\d{2}-\d{6}$/);

      // 4. Stale PENDING order swept by BullMQ reconciliation job
      const ord4 = await parentAgent
        .post(`/api/v1/fees/invoices/${invoiceId}/razorpay-order`)
        .set('X-CSRF-Token', parentCsrf)
        .send({ idempotencyKey: `idem_sweep_${Date.now()}` })
        .expect(201);
      await prisma.withRlsContext(
        { userId: '00000000-0000-0000-0000-000000000000', roleCodes: ['SYSTEM_WEBHOOK'] },
        (tx) =>
          tx.payment.update({
            where: { id: ord4.body.paymentId },
            data: { expiresAt: new Date(Date.now() - 60_000) },
          }),
      );
      const sweepRes = await reconciliationService.reconcilePendingPayments();
      expect(sweepRes.expired).toBeGreaterThanOrEqual(1);

      // 5. Void unpaid invoice requires reason
      await accountantAgent
        .post(`/api/v1/fees/invoices/${invoiceId}/void`)
        .set('X-CSRF-Token', accCsrf)
        .send({ reason: 'bad' })
        .expect(400);
      const voidRes = await accountantAgent
        .post(`/api/v1/fees/invoices/${invoiceId}/void`)
        .set('X-CSRF-Token', accCsrf)
        .send({ reason: 'Duplicate term billing cancelled' })
        .expect(201);
      expect(voidRes.body.status).toBe('VOID');
    } finally {
      await cleanupInvoice(invoiceId);
    }
  });
});
