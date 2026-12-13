import { BadRequestException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ACTIONS, ERROR_CODES, RESOURCES, ROLE_CODES, SCOPES } from '@sms/shared';
import type { Job } from 'bullmq';
import { Prisma } from '@prisma/client';
import { createHmac } from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AppEnv } from '../../common/config/env.config';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { FeeReceiptPdfService } from './fee-receipt-pdf.service';
import { FeesReconciliationProcessor, FeesReconciliationService } from './fees-reconciliation.service';
import { FeesController } from './fees.controller';
import { FeesService } from './fees.service';
import { RazorpayService } from './razorpay.service';

async function expectFeesErrorCode(
  promiseOrFn: Promise<unknown> | (() => unknown),
  Ctor: new (...args: never[]) => { getResponse: () => unknown },
  code: string,
) {
  let caught: unknown;
  try {
    if (typeof promiseOrFn === 'function') {
      await promiseOrFn();
    } else {
      await promiseOrFn;
    }
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Ctor);
  expect((caught as { getResponse: () => unknown }).getResponse()).toMatchObject({ code });
}

describe('FeesService & FeesReconciliationService Unit Tests', () => {
  const config = {
    get: (key: string) => {
      if (key === 'RAZORPAY_KEY_ID') return 'rzp_test_placeholder';
      if (key === 'RAZORPAY_KEY_SECRET') return 'test_key_secret';
      if (key === 'RAZORPAY_WEBHOOK_SECRET') return 'test_webhook_secret';
      if (key === 'ENCRYPTION_ACTIVE_KID') return 'k1';
      if (key === 'ENCRYPTION_KEYS_JSON') return '{"k1":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}';
      if (key === 'BLIND_INDEX_HMAC_SECRET') return 'test_hmac_secret';
      return '';
    },
  } as unknown as ConfigService<AppEnv, true>;

  const crypto = new CryptoService(config);
  const razorpay = new RazorpayService(config);

  const accountantActor: AuthenticatedUser = {
    userId: 'acc-1',
    email: 'accountant@school.local',
    sessionId: 's1',
    roleCodes: [ROLE_CODES.ACCOUNTANT],
    permissions: [
      { resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.READ, scope: SCOPES.ALL },
      { resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.CREATE, scope: SCOPES.ALL },
      { resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.MANAGE, scope: SCOPES.ALL },
    ],
    mfaVerified: true,
    tokenPurpose: 'access',
  };

  const parentActor: AuthenticatedUser = {
    userId: 'parent-1',
    email: 'parent@school.local',
    sessionId: 's2',
    roleCodes: [ROLE_CODES.PARENT],
    permissions: [
      { resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.READ, scope: SCOPES.OWN_CHILDREN },
      { resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.CREATE, scope: SCOPES.OWN_CHILDREN },
    ],
    mfaVerified: true,
    tokenPurpose: 'access',
  };

  const studentActor: AuthenticatedUser = {
    userId: 'stu-1',
    email: 'student@school.local',
    sessionId: 's3',
    roleCodes: [ROLE_CODES.STUDENT],
    permissions: [{ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.READ, scope: SCOPES.OWN }],
    mfaVerified: true,
    tokenPurpose: 'access',
  };

  const makeFeesService = () => {
    const feesRepo = {
      listFeeStructures: vi.fn().mockResolvedValue([]),
      createFeeStructure: vi.fn().mockResolvedValue({ id: 'fs-1' }),
      findFeeStructureWithItems: vi.fn(),
      createInvoice: vi.fn(),
      listInvoices: vi.fn().mockResolvedValue([]),
      findInvoiceById: vi.fn(),
      findPaymentByIdempotencyKey: vi.fn(),
      createPendingRazorpayPayment: vi.fn(),
      processWebhookEventAtomic: vi.fn(),
      recordSucceededManualPayment: vi.fn(),
      voidInvoice: vi.fn(),
      createAdjustmentRequest: vi.fn(),
      findAdjustmentRequest: vi.fn(),
      decideAdjustmentRequest: vi.fn(),
      listReconciliationExceptions: vi.fn().mockResolvedValue([]),
      resolveReconciliationException: vi.fn(),
      findReceiptDetail: vi.fn(),
    };
    const receiptPdf = new FeeReceiptPdfService();
    const audit = { log: vi.fn().mockResolvedValue(undefined) };
    const settings = { getMakerCheckerThreshold: vi.fn().mockResolvedValue({ amountInr: 1000 }) };
    const notificationsQueue = { add: vi.fn().mockResolvedValue(undefined) };

    const service = new FeesService(
      feesRepo as never,
      razorpay,
      receiptPdf,
      crypto,
      audit as never,
      settings as never,
      notificationsQueue as never,
    );

    return { service, feesRepo, audit, settings, notificationsQueue };
  };

  it('handles fee structures, invoice math/validation, and scoped listings', async () => {
    const { service, feesRepo, audit } = makeFeesService();

    expect(await service.listFeeStructures()).toEqual([]);
    await expect(
      service.createFeeStructure(accountantActor, { name: 'Term 1' } as never, { requestId: 'r-fs' }),
    ).resolves.toEqual({ id: 'fs-1' });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'FEE_STRUCTURE_CREATED',
        resource: RESOURCES.FEE_STRUCTURES,
        resourceId: 'fs-1',
        status: 'SUCCESS',
      }),
    );

    feesRepo.findFeeStructureWithItems.mockResolvedValueOnce(null);
    await expectFeesErrorCode(
      service.createInvoice(accountantActor, { feeStructureId: 'missing', discountAmount: 0 } as never, {}),
      NotFoundException,
      ERROR_CODES.NOT_FOUND,
    );

    feesRepo.findFeeStructureWithItems.mockResolvedValueOnce({
      id: 'fs-1',
      academicYearId: 'ay-1',
      items: [{ id: 'opt-1', name: 'Bus', amount: 1000, isOptional: true }],
    });
    await expectFeesErrorCode(
      service.createInvoice(accountantActor, { feeStructureId: 'fs-1', discountAmount: 0 } as never, {}),
      BadRequestException,
      ERROR_CODES.VALIDATION_ERROR,
    );

    feesRepo.findFeeStructureWithItems.mockResolvedValueOnce({
      id: 'fs-1',
      academicYearId: 'ay-1',
      items: [{ id: 'i-1', name: 'Tuition', amount: 500, isOptional: false }],
    });
    await expectFeesErrorCode(
      service.createInvoice(accountantActor, { feeStructureId: 'fs-1', discountAmount: 501 } as never, {}),
      BadRequestException,
      ERROR_CODES.VALIDATION_ERROR,
    );

    // Selected optional item excluded/included math: mandatory (500) + selected optional (200), unselected optional (1000) skipped
    feesRepo.findFeeStructureWithItems.mockResolvedValueOnce({
      id: 'fs-1',
      academicYearId: 'ay-1',
      items: [
        { id: 'i-1', name: 'Tuition', amount: 500, isOptional: false },
        { id: 'opt-1', name: 'Lab', amount: 200, isOptional: true },
        { id: 'opt-2', name: 'Bus', amount: 1000, isOptional: true },
      ],
    });
    feesRepo.createInvoice.mockResolvedValueOnce({ id: 'inv-1', invoiceNumber: 'INV-2026-0001' });
    await expect(
      service.createInvoice(
        accountantActor,
        {
          feeStructureId: 'fs-1',
          studentId: 'stu-1',
          dueDate: '2026-07-01',
          discountAmount: 50,
          optionalItemIds: ['opt-1'],
        } as never,
        {},
      ),
    ).resolves.toEqual({ id: 'inv-1', invoiceNumber: 'INV-2026-0001' });
    expect(feesRepo.createInvoice).toHaveBeenCalledWith(
      { userId: accountantActor.userId, roleCodes: accountantActor.roleCodes },
      expect.objectContaining({
        subtotal: 700,
        discountAmount: 50,
        totalAmount: 650,
        lineItems: [
          { description: 'Tuition', amount: 500 },
          { description: 'Lab', amount: 200 },
        ],
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'INVOICE_CREATED',
        resourceId: 'inv-1',
        metadata: { invoiceNumber: expect.stringMatching(/^INV-\d{4}-[0-9A-F]{6}$/), totalAmount: 650 },
      }),
    );

    await service.listInvoices(accountantActor);
    expect(feesRepo.listInvoices).toHaveBeenLastCalledWith(
      { userId: accountantActor.userId, roleCodes: accountantActor.roleCodes },
      {},
    );
    await service.listInvoices(parentActor);
    expect(feesRepo.listInvoices).toHaveBeenLastCalledWith(
      { userId: parentActor.userId, roleCodes: parentActor.roleCodes },
      {
        student: { guardians: { some: { deletedAt: null, guardian: { userId: parentActor.userId } } } },
      },
    );
    await service.listInvoices(studentActor);
    expect(feesRepo.listInvoices).toHaveBeenLastCalledWith(
      { userId: studentActor.userId, roleCodes: studentActor.roleCodes },
      { student: { userId: studentActor.userId } },
    );
    await expectFeesErrorCode(
      service.listInvoices({
        ...studentActor,
        permissions: [{ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.CREATE, scope: SCOPES.ALL }],
      }),
      ForbiddenException,
      ERROR_CODES.FORBIDDEN,
    );
  });

  it('validates Razorpay order creation/idempotency, checkout signature, and webhook atomic processing', async () => {
    const { service, feesRepo, audit, notificationsQueue } = makeFeesService();

    feesRepo.findInvoiceById.mockResolvedValueOnce(null);
    await expectFeesErrorCode(
      service.createRazorpayOrder(accountantActor, 'missing', { idempotencyKey: 'k1' }, {}),
      NotFoundException,
      ERROR_CODES.NOT_FOUND,
    );

    feesRepo.findInvoiceById.mockResolvedValue({
      id: 'inv-1',
      invoiceNumber: 'INV-1',
      studentId: 'stu-1',
      status: 'ISSUED',
      totalAmount: 1000,
      paidAmount: 0,
    });
    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce({
      id: 'pay-other',
      invoiceId: 'inv-2',
      razorpayOrderId: 'ord-other',
      amount: 1000,
    });
    await expectFeesErrorCode(
      service.createRazorpayOrder(accountantActor, 'inv-1', { idempotencyKey: 'k1' }, {}),
      BadRequestException,
      ERROR_CODES.CONFLICT,
    );

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce({
      id: 'pay-same',
      invoiceId: 'inv-1',
      razorpayOrderId: 'ord-same',
      amount: 1000,
    });
    const replay = await service.createRazorpayOrder(accountantActor, 'inv-1', { idempotencyKey: 'k1' }, {});
    expect(replay).toMatchObject({
      paymentId: 'pay-same',
      orderId: 'ord-same',
      amountPaise: 100_000,
      currency: 'INR',
      mode: 'test',
      idempotentReplay: true,
    });

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1', status: 'PAID' });
    await expectFeesErrorCode(
      service.createRazorpayOrder(accountantActor, 'inv-1', { idempotencyKey: 'k2' }, {}),
      BadRequestException,
      ERROR_CODES.VALIDATION_ERROR,
    );

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1', status: 'VOID' });
    await expectFeesErrorCode(
      service.createRazorpayOrder(accountantActor, 'inv-1', { idempotencyKey: 'k2b' }, {}),
      BadRequestException,
      ERROR_CODES.VALIDATION_ERROR,
    );

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({
      id: 'inv-1',
      status: 'ISSUED',
      totalAmount: 1000,
      paidAmount: 1000,
    });
    await expectFeesErrorCode(
      service.createRazorpayOrder(accountantActor, 'inv-1', { idempotencyKey: 'k3' }, {}),
      BadRequestException,
      ERROR_CODES.VALIDATION_ERROR,
    );

    // Full happy path order creation (remaining 350.50 -> 35050 paise)
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
      feesRepo.findInvoiceById.mockResolvedValueOnce({
        id: 'inv-1',
        invoiceNumber: 'INV-1',
        studentId: 'stu-1',
        status: 'ISSUED',
        totalAmount: 1000.5,
        paidAmount: 650,
      });
      feesRepo.createPendingRazorpayPayment.mockResolvedValueOnce({ id: 'pay-new' });
      const createdOrder = await service.createRazorpayOrder(
        accountantActor,
        'inv-1',
        { idempotencyKey: 'k-happy' },
        { requestId: 'r-ord' },
      );
      expect(createdOrder).toMatchObject({
        paymentId: 'pay-new',
        amountPaise: 35050,
        currency: 'INR',
        keyId: 'rzp_test_placeholder',
        mode: 'test',
        idempotentReplay: false,
        expiresAt: new Date(1_700_000_000_000 + 30 * 60_000),
      });
      expect(feesRepo.createPendingRazorpayPayment).toHaveBeenCalledWith(
        { userId: accountantActor.userId, roleCodes: accountantActor.roleCodes },
        expect.objectContaining({
          invoiceId: 'inv-1',
          amount: 350.5,
          idempotencyKey: 'k-happy',
        }),
      );
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'RAZORPAY_ORDER_CREATED',
          resourceId: 'pay-new',
          metadata: expect.objectContaining({ invoiceId: 'inv-1', amountPaise: 35050 }),
        }),
      );
    } finally {
      nowSpy.mockRestore();
    }

    // Concurrent duplicate idempotency key winning P2002 race returns idempotentReplay
    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({
      id: 'inv-1',
      invoiceNumber: 'INV-1',
      studentId: 'stu-1',
      status: 'ISSUED',
      totalAmount: 1000,
      paidAmount: 0,
    });
    feesRepo.createPendingRazorpayPayment.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );
    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce({
      id: 'pay-race',
      invoiceId: 'inv-1',
      razorpayOrderId: 'order_race',
      amount: 1000,
    });
    await expect(
      service.createRazorpayOrder(
        accountantActor,
        'inv-1',
        { idempotencyKey: 'k-race' },
        { requestId: 'r-race' },
      ),
    ).resolves.toMatchObject({
      paymentId: 'pay-race',
      orderId: 'order_race',
      amountPaise: 100000,
      currency: 'INR',
      mode: 'test',
      idempotentReplay: true,
    });
    expect(feesRepo.findPaymentByIdempotencyKey).toHaveBeenLastCalledWith(
      { userId: accountantActor.userId, roleCodes: accountantActor.roleCodes },
      'k-race',
    );

    // Concurrent P2002 race where re-read still yields null rethrows
    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({
      id: 'inv-1',
      invoiceNumber: 'INV-1',
      studentId: 'stu-1',
      status: 'ISSUED',
      totalAmount: 1000,
      paidAmount: 0,
    });
    const p2002Missing = new Prisma.PrismaClientKnownRequestError('Unique constraint', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });
    feesRepo.createPendingRazorpayPayment.mockRejectedValueOnce(p2002Missing);
    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    await expect(
      service.createRazorpayOrder(
        accountantActor,
        'inv-1',
        { idempotencyKey: 'k-race-null' },
        { requestId: 'r-race-null' },
      ),
    ).rejects.toBe(p2002Missing);

    // Non-P2002 Prisma error or plain object with code P2002 must rethrow without re-reading
    const p2003Err = new Prisma.PrismaClientKnownRequestError('FK constraint', {
      code: 'P2003',
      clientVersion: '6.19.3',
    });
    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({
      id: 'inv-1',
      invoiceNumber: 'INV-1',
      studentId: 'stu-1',
      status: 'ISSUED',
      totalAmount: 1000,
      paidAmount: 0,
    });
    feesRepo.createPendingRazorpayPayment.mockRejectedValueOnce(p2003Err);
    await expect(
      service.createRazorpayOrder(
        accountantActor,
        'inv-1',
        { idempotencyKey: 'k-p2003' },
        { requestId: 'r-p2003' },
      ),
    ).rejects.toBe(p2003Err);

    const nonPrismaP2002 = Object.assign(new Error('not prisma'), { code: 'P2002' });
    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({
      id: 'inv-1',
      invoiceNumber: 'INV-1',
      studentId: 'stu-1',
      status: 'ISSUED',
      totalAmount: 1000,
      paidAmount: 0,
    });
    feesRepo.createPendingRazorpayPayment.mockRejectedValueOnce(nonPrismaP2002);
    await expect(
      service.createRazorpayOrder(
        accountantActor,
        'inv-1',
        { idempotencyKey: 'k-plain' },
        { requestId: 'r-plain' },
      ),
    ).rejects.toBe(nonPrismaP2002);

    // Concurrent P2002 race where the winning key belongs to another invoice rejects
    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({
      id: 'inv-1',
      invoiceNumber: 'INV-1',
      studentId: 'stu-1',
      status: 'ISSUED',
      totalAmount: 1000,
      paidAmount: 0,
    });
    feesRepo.createPendingRazorpayPayment.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );
    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce({
      id: 'pay-other',
      invoiceId: 'inv-other',
      razorpayOrderId: 'order_other',
      amount: 1000,
    });
    await expect(
      service.createRazorpayOrder(
        accountantActor,
        'inv-1',
        { idempotencyKey: 'k-race-other' },
        { requestId: 'r-race-other' },
      ),
    ).rejects.toMatchObject({ response: { code: 'CONFLICT' } });

    const checkoutSig = createHmac('sha256', 'test_key_secret').update('ord_1|pay_1').digest('hex');
    expect(
      service.verifyCheckoutSignature({
        razorpayOrderId: 'ord_1',
        razorpayPaymentId: 'pay_1',
        razorpaySignature: checkoutSig,
      }).verified,
    ).toBe(true);
    await expectFeesErrorCode(
      () =>
        service.verifyCheckoutSignature({
          razorpayOrderId: 'ord_1',
          razorpayPaymentId: 'pay_1',
          razorpaySignature: 'bad',
        }),
      UnauthorizedException,
      ERROR_CODES.UNAUTHORIZED,
    );

    // Invalid webhook signature -> UNAUTHORIZED + audit log
    await expectFeesErrorCode(
      service.handleRazorpayWebhook(Buffer.from('{}'), 'invalid-sig', undefined, {}),
      UnauthorizedException,
      ERROR_CODES.UNAUTHORIZED,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'RAZORPAY_WEBHOOK_INVALID_SIGNATURE', status: 'DENIED' }),
    );

    const badWebhookPayload = Buffer.from(JSON.stringify({ payload: {} }));
    const badSig = createHmac('sha256', 'test_webhook_secret').update(badWebhookPayload).digest('hex');
    await expectFeesErrorCode(
      service.handleRazorpayWebhook(badWebhookPayload, badSig, undefined, {}),
      BadRequestException,
      ERROR_CODES.VALIDATION_ERROR,
    );

    const ignoredPayload = Buffer.from(JSON.stringify({ event: 'subscription.charged' }));
    const ignoredSig = createHmac('sha256', 'test_webhook_secret').update(ignoredPayload).digest('hex');
    expect(await service.handleRazorpayWebhook(ignoredPayload, ignoredSig, undefined, {})).toEqual({
      status: 'IGNORED',
      eventType: 'subscription.charged',
    });

    // Captured webhook
    const capturedPayload = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_rzp_1', order_id: 'ord_1', amount: 50000 } } },
      }),
    );
    const capturedSig = createHmac('sha256', 'test_webhook_secret').update(capturedPayload).digest('hex');
    feesRepo.processWebhookEventAtomic.mockResolvedValueOnce({
      status: 'CAPTURED',
      payment: { id: 'pay-db-1' },
    });
    await service.handleRazorpayWebhook(capturedPayload, capturedSig, undefined, {});
    expect(feesRepo.processWebhookEventAtomic).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'payment.captured:pay_rzp_1',
        eventType: 'payment.captured',
        razorpayOrderId: 'ord_1',
        razorpayPaymentId: 'pay_rzp_1',
        amountPaise: 50000,
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'FEE_PAYMENT_CAPTURED',
        resourceId: 'pay-db-1',
        status: 'SUCCESS',
      }),
    );

    // Reconciliation exception -> notification + audit log
    const mismatchPayload = Buffer.from(
      JSON.stringify({
        event: 'order.paid',
        payload: { order: { entity: { id: 'ord_m1' } } },
      }),
    );
    const mismatchSig = createHmac('sha256', 'test_webhook_secret').update(mismatchPayload).digest('hex');
    feesRepo.processWebhookEventAtomic.mockResolvedValueOnce({
      status: 'RECONCILIATION_EXCEPTION',
      exceptionId: 'exc-99',
    });
    await service.handleRazorpayWebhook(mismatchPayload, mismatchSig, '  evt-hdr-1 ', {});
    expect(notificationsQueue.add).toHaveBeenCalledWith('reconciliation-exception-alert', {
      exceptionId: 'exc-99',
      eventType: 'order.paid',
      orderId: 'ord_m1',
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'FEE_RECONCILIATION_EXCEPTION',
        resourceId: 'exc-99',
        metadata: { eventType: 'order.paid', eventId: 'evt-hdr-1', exceptionId: 'exc-99' },
      }),
    );

    // Refund processed -> audit creditNote
    const refundPayload = Buffer.from(
      JSON.stringify({
        event: 'refund.processed',
        payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_rzp_1', amount: 25000 } } },
      }),
    );
    const refundSig = createHmac('sha256', 'test_webhook_secret').update(refundPayload).digest('hex');
    feesRepo.processWebhookEventAtomic.mockResolvedValueOnce({
      status: 'REFUND_PROCESSED',
      creditNote: { id: 'cn-1', creditNoteNumber: 'CN-2026-0001' },
      invoiceId: 'inv-1',
    });
    await service.handleRazorpayWebhook(refundPayload, refundSig, undefined, {});
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'FEE_REFUND_PROCESSED',
        resourceId: 'cn-1',
        metadata: { creditNoteNumber: 'CN-2026-0001', invoiceId: 'inv-1' },
      }),
    );

    // Failed webhook with hash fallback eventId & error_description
    const failPayload = Buffer.from(
      JSON.stringify({
        event: 'payment.failed',
        payload: { payment: { entity: { order_id: 'ord_fail', error_description: 'Insufficient funds' } } },
      }),
    );
    const failSig = createHmac('sha256', 'test_webhook_secret').update(failPayload).digest('hex');
    feesRepo.processWebhookEventAtomic.mockResolvedValueOnce({ status: 'FAILED' });
    await service.handleRazorpayWebhook(failPayload, failSig, undefined, {});
    expect(feesRepo.processWebhookEventAtomic).toHaveBeenLastCalledWith(
      expect.objectContaining({
        eventId: expect.stringMatching(/^hash:/),
        eventType: 'payment.failed',
        failureReason: 'Insufficient funds',
      }),
    );
  });

  it('handles manual payment, voiding, adjustment maker-checker, exception resolution, and receipt PDFs', async () => {
    const { service, feesRepo, audit } = makeFeesService();

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce({ id: 'existing-pay' });
    expect(
      await service.recordManualPayment(
        accountantActor,
        'inv-1',
        { amount: 500, method: 'CASH', idempotencyKey: 'mp-1' },
        {},
      ),
    ).toEqual({ id: 'existing-pay' });

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce(null);
    await expectFeesErrorCode(
      service.recordManualPayment(
        accountantActor,
        'inv-1',
        { amount: 500, method: 'CASH', idempotencyKey: 'mp-2' },
        {},
      ),
      NotFoundException,
      ERROR_CODES.NOT_FOUND,
    );

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1', status: 'VOID', totalAmount: 1000, paidAmount: 0 });
    await expectFeesErrorCode(
      service.recordManualPayment(
        accountantActor,
        'inv-1',
        { amount: 500, method: 'CASH', idempotencyKey: 'mp-3' },
        {},
      ),
      BadRequestException,
      ERROR_CODES.VALIDATION_ERROR,
    );

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1', status: 'ISSUED', totalAmount: 1000, paidAmount: 800 });
    await expectFeesErrorCode(
      service.recordManualPayment(
        accountantActor,
        'inv-1',
        { amount: 201, method: 'CASH', idempotencyKey: 'mp-4' },
        {},
      ),
      BadRequestException,
      ERROR_CODES.VALIDATION_ERROR,
    );

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1', status: 'ISSUED', totalAmount: 1000, paidAmount: 500 });
    feesRepo.recordSucceededManualPayment.mockResolvedValueOnce({ id: 'pay-manual', receipt: { receiptNumber: 'REC-1' } });
    await service.recordManualPayment(
      accountantActor,
      'inv-1',
      { amount: 500, method: 'CASH', idempotencyKey: 'mp-5' },
      {},
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'MANUAL_FEE_PAYMENT_RECORDED',
        resourceId: 'pay-manual',
        metadata: expect.objectContaining({ invoiceId: 'inv-1', amount: 500, receiptNumber: 'REC-1' }),
      }),
    );

    feesRepo.findInvoiceById.mockResolvedValueOnce(null);
    await expectFeesErrorCode(
      service.voidInvoice(accountantActor, 'inv-1', { reason: 'Dup' }, {}),
      NotFoundException,
      ERROR_CODES.NOT_FOUND,
    );
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1', paidAmount: 100 });
    await expectFeesErrorCode(
      service.voidInvoice(accountantActor, 'inv-1', { reason: 'Dup' }, {}),
      BadRequestException,
      ERROR_CODES.VALIDATION_ERROR,
    );
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1', paidAmount: 0 });
    feesRepo.voidInvoice.mockResolvedValueOnce({ id: 'inv-1', status: 'VOID' });
    expect(await service.voidInvoice(accountantActor, 'inv-1', { reason: 'Entered twice' }, {})).toEqual({
      id: 'inv-1',
      status: 'VOID',
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'INVOICE_VOIDED', metadata: { reason: 'Entered twice' } }),
    );

    feesRepo.findInvoiceById.mockResolvedValueOnce(null);
    await expectFeesErrorCode(
      service.createAdjustment(accountantActor, { invoiceId: 'inv-1', type: 'WAIVER', amount: 500, reason: 'Scholarship' }, {}),
      NotFoundException,
      ERROR_CODES.NOT_FOUND,
    );

    // At threshold (1000 <= 1000) -> autoApprove = true
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1' });
    feesRepo.createAdjustmentRequest.mockResolvedValueOnce({
      applied: true,
      request: { id: 'adj-auto' },
      creditNote: { creditNoteNumber: 'CN-AUTO-1' },
    });
    await service.createAdjustment(
      accountantActor,
      { invoiceId: 'inv-1', type: 'WAIVER', amount: 1000, reason: 'At cap' },
      {},
    );
    expect(feesRepo.createAdjustmentRequest).toHaveBeenLastCalledWith(
      { userId: accountantActor.userId, roleCodes: accountantActor.roleCodes },
      expect.any(Object),
      true,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'FEE_ADJUSTMENT_APPLIED',
        metadata: expect.objectContaining({ creditNoteNumber: 'CN-AUTO-1', threshold: 1000 }),
      }),
    );

    // Over threshold or forceMakerChecker -> autoApprove = false
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1' });
    feesRepo.createAdjustmentRequest.mockResolvedValueOnce({
      applied: false,
      request: { id: 'adj-pend' },
    });
    await service.createAdjustment(
      accountantActor,
      { invoiceId: 'inv-1', type: 'WAIVER', amount: 500, reason: 'Library fine waiver' },
      {},
      { forceMakerChecker: true },
    );
    expect(feesRepo.createAdjustmentRequest).toHaveBeenLastCalledWith(
      expect.any(Object),
      expect.any(Object),
      false,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'FEE_ADJUSTMENT_REQUESTED', resourceId: 'adj-pend' }),
    );

    feesRepo.findAdjustmentRequest.mockResolvedValueOnce(null);
    await expectFeesErrorCode(
      service.decideAdjustment(accountantActor, 'adj-1', { decision: 'APPROVE' }, {}),
      NotFoundException,
      ERROR_CODES.NOT_FOUND,
    );

    feesRepo.findAdjustmentRequest.mockResolvedValueOnce({ id: 'adj-1', status: 'APPROVED' });
    await expectFeesErrorCode(
      service.decideAdjustment(accountantActor, 'adj-1', { decision: 'APPROVE' }, {}),
      BadRequestException,
      ERROR_CODES.CONFLICT,
    );

    feesRepo.findAdjustmentRequest.mockResolvedValueOnce({
      id: 'adj-1',
      status: 'PENDING',
      requestedById: accountantActor.userId,
    });
    await expectFeesErrorCode(
      service.decideAdjustment(accountantActor, 'adj-1', { decision: 'APPROVE' }, {}),
      ForbiddenException,
      ERROR_CODES.FORBIDDEN,
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'MAKER_CHECKER_SELF_APPROVAL_BLOCKED', status: 'DENIED' }),
    );

    feesRepo.findAdjustmentRequest.mockResolvedValueOnce({
      id: 'adj-1',
      status: 'PENDING',
      requestedById: 'other-maker',
    });
    feesRepo.decideAdjustmentRequest.mockResolvedValueOnce({ creditNote: { creditNoteNumber: 'CN-1' } });
    await service.decideAdjustment(accountantActor, 'adj-1', { decision: 'APPROVE', decisionNotes: 'OK' }, {});
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'FEE_ADJUSTMENT_APPROVED' }),
    );

    feesRepo.findAdjustmentRequest.mockResolvedValueOnce({
      id: 'adj-2',
      status: 'PENDING',
      requestedById: 'other-maker',
    });
    feesRepo.decideAdjustmentRequest.mockResolvedValueOnce({ creditNote: null });
    await service.decideAdjustment(accountantActor, 'adj-2', { decision: 'REJECT', decisionNotes: 'Denied' }, {});
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'FEE_ADJUSTMENT_REJECTED' }),
    );

    expect(await service.listReconciliationExceptions(accountantActor, 'OPEN')).toEqual([]);
    feesRepo.resolveReconciliationException.mockResolvedValueOnce(null);
    await expectFeesErrorCode(
      service.resolveReconciliationException(accountantActor, 'missing', { resolutionNotes: 'Fixed' }, {}),
      NotFoundException,
      ERROR_CODES.NOT_FOUND,
    );
    feesRepo.resolveReconciliationException.mockResolvedValueOnce({ id: 'exc-1', status: 'RESOLVED' });
    await service.resolveReconciliationException(accountantActor, 'exc-1', { resolutionNotes: 'Settled' }, {});
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'RECONCILIATION_EXCEPTION_RESOLVED',
        metadata: { resolutionNotes: 'Settled' },
      }),
    );

    feesRepo.findReceiptDetail.mockResolvedValueOnce(null);
    await expectFeesErrorCode(
      service.generateReceiptPdf(accountantActor, 'missing'),
      NotFoundException,
      ERROR_CODES.NOT_FOUND,
    );
    feesRepo.findReceiptDetail.mockResolvedValueOnce({
      receiptNumber: 'REC-2026-00010',
      issuedAt: new Date('2026-06-01T00:00:00Z'),
      payment: {
        amount: 2500,
        currency: 'INR',
        method: 'UPI',
        transactionRef: 'tx-1',
        invoice: {
          invoiceNumber: 'INV-10',
          student: { firstName: 'Riya', lastName: 'Sen', admissionNumber: 'ADM-10' },
        },
      },
    });
    const pdf = await service.generateReceiptPdf(accountantActor, 'rec-10');
    expect(pdf.fileName).toBe('REC-2026-00010.pdf');
    expect(pdf.buffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });

  it('executes reconciliation sweep for captured, exception, fetch error, and expired orders', async () => {
    const oldExpired = new Date(Date.now() - 20 * 60_000);
    const feesRepo = {
      listStalePendingRazorpayPayments: vi.fn().mockResolvedValue([
        { id: 'p-missing-ord', razorpayOrderId: null },
        { id: 'p-captured', razorpayOrderId: 'ord-cap', expiresAt: new Date() },
        { id: 'p-expired', razorpayOrderId: 'ord-exp', expiresAt: oldExpired },
      ]),
      processWebhookEventAtomic: vi
        .fn()
        .mockResolvedValue({ status: 'RECONCILIATION_EXCEPTION', exceptionId: 'exc-9' }),
      expirePendingPayment: vi.fn().mockResolvedValue({ count: 1 }),
    };
    const rzpMock = {
      fetchOrderPayments: vi
        .fn()
        .mockResolvedValueOnce([{ id: 'pay_cap', status: 'captured', amount: 150000 }])
        .mockRejectedValueOnce(new Error('network blip'))
        .mockResolvedValueOnce([{ id: 'pay_cap', status: 'captured', amount: 150000 }])
        .mockRejectedValueOnce(new Error('network blip')),
    };
    const audit = { log: vi.fn().mockResolvedValue(undefined) };
    const notifQueue = { add: vi.fn().mockResolvedValue(undefined) };

    const recService = new FeesReconciliationService(
      feesRepo as never,
      rzpMock as never,
      audit as never,
      notifQueue as never,
    );
    const summary = await recService.reconcilePendingPayments(5);
    expect(summary).toEqual({ scanned: 3, captured: 1, expired: 1 });
    expect(notifQueue.add).toHaveBeenCalledTimes(1);

    const recQueue = { upsertJobScheduler: vi.fn().mockResolvedValue(undefined) };
    const processor = new FeesReconciliationProcessor(recQueue as never, recService);
    await expect(processor.process({} as Job)).resolves.toEqual({ scanned: 3, captured: 1, expired: 1 });

    const { service } = makeFeesService();
    const controller = new FeesController(service, recService);
    expect(() =>
      controller.handleRazorpayWebhook({ headers: {} } as never, 'sig', undefined),
    ).toThrow(BadRequestException);

    const checkoutSig2 = createHmac('sha256', 'test_key_secret').update('o2|p2').digest('hex');
    expect(
      controller.verifyCheckout({
        razorpayOrderId: 'o2',
        razorpayPaymentId: 'p2',
        razorpaySignature: checkoutSig2,
      }),
    ).toHaveProperty('verified', true);

    const sendMock = vi.fn();
    const setHeaderMock = vi.fn();
    vi.spyOn(service, 'generateReceiptPdf').mockResolvedValueOnce({
      fileName: 'REC-1.pdf',
      buffer: Buffer.from('%PDF-1.4'),
    });
    await controller.downloadReceipt(accountantActor, 'rec-1', {
      setHeader: setHeaderMock,
      send: sendMock,
    } as never);
    expect(setHeaderMock).toHaveBeenCalledWith('Content-Type', 'application/pdf');
    expect(sendMock).toHaveBeenCalled();
  });
});
