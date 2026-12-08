import { BadRequestException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ACTIONS, RESOURCES, ROLE_CODES, SCOPES } from '@sms/shared';
import type { Job } from 'bullmq';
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

  it('handles fee structures, invoice validation errors, and scoped listings', async () => {
    const { service, feesRepo } = makeFeesService();

    expect(await service.listFeeStructures()).toEqual([]);
    await expect(
      service.createFeeStructure(accountantActor, { name: 'Term 1' } as never, {}),
    ).resolves.toEqual({ id: 'fs-1' });

    feesRepo.findFeeStructureWithItems.mockResolvedValueOnce(null);
    await expect(
      service.createInvoice(accountantActor, { feeStructureId: 'missing', discountAmount: 0 } as never, {}),
    ).rejects.toThrow(NotFoundException);

    feesRepo.findFeeStructureWithItems.mockResolvedValueOnce({
      id: 'fs-1',
      academicYearId: 'ay-1',
      items: [{ id: 'opt-1', name: 'Bus', amount: 1000, isOptional: true }],
    });
    await expect(
      service.createInvoice(accountantActor, { feeStructureId: 'fs-1', discountAmount: 0 } as never, {}),
    ).rejects.toThrow(BadRequestException);

    feesRepo.findFeeStructureWithItems.mockResolvedValueOnce({
      id: 'fs-1',
      academicYearId: 'ay-1',
      items: [{ id: 'i-1', name: 'Tuition', amount: 500, isOptional: false }],
    });
    await expect(
      service.createInvoice(accountantActor, { feeStructureId: 'fs-1', discountAmount: 600 } as never, {}),
    ).rejects.toThrow(BadRequestException);

    feesRepo.findFeeStructureWithItems.mockResolvedValueOnce({
      id: 'fs-1',
      academicYearId: 'ay-1',
      items: [{ id: 'i-1', name: 'Tuition', amount: 500, isOptional: false }],
    });
    feesRepo.createInvoice.mockResolvedValueOnce({ id: 'inv-1' });
    await expect(
      service.createInvoice(
        accountantActor,
        { feeStructureId: 'fs-1', studentId: 'stu-1', dueDate: '2026-07-01', discountAmount: 50 } as never,
        {},
      ),
    ).resolves.toEqual({ id: 'inv-1' });

    await service.listInvoices(parentActor);
    await service.listInvoices(studentActor);
    await expect(
      service.listInvoices({ ...studentActor, permissions: [] }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('validates Razorpay order idempotency, invoice status, checkout signature, and webhook allowlist', async () => {
    const { service, feesRepo } = makeFeesService();

    feesRepo.findInvoiceById.mockResolvedValueOnce(null);
    await expect(
      service.createRazorpayOrder(accountantActor, 'missing', { idempotencyKey: 'k1' }, {}),
    ).rejects.toThrow(NotFoundException);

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
    await expect(
      service.createRazorpayOrder(accountantActor, 'inv-1', { idempotencyKey: 'k1' }, {}),
    ).rejects.toThrow(BadRequestException);

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce({
      id: 'pay-same',
      invoiceId: 'inv-1',
      razorpayOrderId: 'ord-same',
      amount: 1000,
    });
    const replay = await service.createRazorpayOrder(accountantActor, 'inv-1', { idempotencyKey: 'k1' }, {});
    expect(replay.idempotentReplay).toBe(true);

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1', status: 'PAID' });
    await expect(
      service.createRazorpayOrder(accountantActor, 'inv-1', { idempotencyKey: 'k2' }, {}),
    ).rejects.toThrow(BadRequestException);

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({
      id: 'inv-1',
      status: 'ISSUED',
      totalAmount: 1000,
      paidAmount: 1000,
    });
    await expect(
      service.createRazorpayOrder(accountantActor, 'inv-1', { idempotencyKey: 'k3' }, {}),
    ).rejects.toThrow(BadRequestException);

    const checkoutSig = createHmac('sha256', 'test_key_secret').update('ord_1|pay_1').digest('hex');
    expect(
      service.verifyCheckoutSignature({
        razorpayOrderId: 'ord_1',
        razorpayPaymentId: 'pay_1',
        razorpaySignature: checkoutSig,
      }).verified,
    ).toBe(true);
    expect(() =>
      service.verifyCheckoutSignature({
        razorpayOrderId: 'ord_1',
        razorpayPaymentId: 'pay_1',
        razorpaySignature: 'bad',
      }),
    ).toThrow(UnauthorizedException);

    const badWebhookPayload = Buffer.from(JSON.stringify({ payload: {} }));
    const badSig = createHmac('sha256', 'test_webhook_secret').update(badWebhookPayload).digest('hex');
    await expect(service.handleRazorpayWebhook(badWebhookPayload, badSig, undefined, {})).rejects.toThrow(
      BadRequestException,
    );

    const ignoredPayload = Buffer.from(JSON.stringify({ event: 'subscription.charged' }));
    const ignoredSig = createHmac('sha256', 'test_webhook_secret').update(ignoredPayload).digest('hex');
    expect(await service.handleRazorpayWebhook(ignoredPayload, ignoredSig, undefined, {})).toEqual({
      status: 'IGNORED',
      eventType: 'subscription.charged',
    });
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
    await expect(
      service.recordManualPayment(
        accountantActor,
        'inv-1',
        { amount: 500, method: 'CASH', idempotencyKey: 'mp-2' },
        {},
      ),
    ).rejects.toThrow(NotFoundException);

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1', status: 'VOID', totalAmount: 1000, paidAmount: 0 });
    await expect(
      service.recordManualPayment(
        accountantActor,
        'inv-1',
        { amount: 500, method: 'CASH', idempotencyKey: 'mp-3' },
        {},
      ),
    ).rejects.toThrow(BadRequestException);

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1', status: 'ISSUED', totalAmount: 1000, paidAmount: 800 });
    await expect(
      service.recordManualPayment(
        accountantActor,
        'inv-1',
        { amount: 500, method: 'CASH', idempotencyKey: 'mp-4' },
        {},
      ),
    ).rejects.toThrow(BadRequestException);

    feesRepo.findPaymentByIdempotencyKey.mockResolvedValueOnce(null);
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1', status: 'ISSUED', totalAmount: 1000, paidAmount: 0 });
    feesRepo.recordSucceededManualPayment.mockResolvedValueOnce({ id: 'pay-manual', receipt: { receiptNumber: 'REC-1' } });
    await service.recordManualPayment(
      accountantActor,
      'inv-1',
      { amount: 500, method: 'CASH', idempotencyKey: 'mp-5' },
      {},
    );

    feesRepo.findInvoiceById.mockResolvedValueOnce(null);
    await expect(service.voidInvoice(accountantActor, 'inv-1', { reason: 'Dup' }, {})).rejects.toThrow(
      NotFoundException,
    );
    feesRepo.findInvoiceById.mockResolvedValueOnce({ id: 'inv-1', paidAmount: 100 });
    await expect(service.voidInvoice(accountantActor, 'inv-1', { reason: 'Dup' }, {})).rejects.toThrow(
      BadRequestException,
    );

    feesRepo.findInvoiceById.mockResolvedValueOnce(null);
    await expect(
      service.createAdjustment(accountantActor, { invoiceId: 'inv-1', type: 'WAIVER', amount: 500, reason: 'Scholarship' }, {}),
    ).rejects.toThrow(NotFoundException);

    feesRepo.findAdjustmentRequest.mockResolvedValueOnce(null);
    await expect(
      service.decideAdjustment(accountantActor, 'adj-1', { decision: 'APPROVE' }, {}),
    ).rejects.toThrow(NotFoundException);

    feesRepo.findAdjustmentRequest.mockResolvedValueOnce({ id: 'adj-1', status: 'APPROVED' });
    await expect(
      service.decideAdjustment(accountantActor, 'adj-1', { decision: 'APPROVE' }, {}),
    ).rejects.toThrow(BadRequestException);

    feesRepo.findAdjustmentRequest.mockResolvedValueOnce({
      id: 'adj-1',
      status: 'PENDING',
      requestedById: accountantActor.userId,
    });
    await expect(
      service.decideAdjustment(accountantActor, 'adj-1', { decision: 'APPROVE' }, {}),
    ).rejects.toThrow(ForbiddenException);

    feesRepo.findAdjustmentRequest.mockResolvedValueOnce({
      id: 'adj-1',
      status: 'PENDING',
      requestedById: 'other-maker',
    });
    feesRepo.decideAdjustmentRequest.mockResolvedValueOnce({ creditNote: { creditNoteNumber: 'CN-1' } });
    await service.decideAdjustment(accountantActor, 'adj-1', { decision: 'APPROVE', decisionNotes: 'OK' }, {});

    expect(await service.listReconciliationExceptions(accountantActor, 'OPEN')).toEqual([]);
    feesRepo.resolveReconciliationException.mockResolvedValueOnce(null);
    await expect(
      service.resolveReconciliationException(accountantActor, 'missing', { resolutionNotes: 'Fixed' }, {}),
    ).rejects.toThrow(NotFoundException);
    feesRepo.resolveReconciliationException.mockResolvedValueOnce({ id: 'exc-1', status: 'RESOLVED' });
    await service.resolveReconciliationException(accountantActor, 'exc-1', { resolutionNotes: 'Settled' }, {});

    feesRepo.findReceiptDetail.mockResolvedValueOnce(null);
    await expect(service.generateReceiptPdf(accountantActor, 'missing')).rejects.toThrow(NotFoundException);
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
    expect(audit.log).toHaveBeenCalled();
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
