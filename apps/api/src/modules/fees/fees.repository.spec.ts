import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { FeesRepository } from './fees.repository';

describe('FeesRepository Unit Tests', () => {
  const actor = { userId: 'acc-1', roleCodes: ['ACCOUNTANT'] };

  const makeMockPrisma = () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ lastNumber: 7 }]),
      feeStructure: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: 'fs-1' }),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      invoice: {
        create: vi.fn().mockResolvedValue({ id: 'inv-1' }),
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue(null),
        findFirstOrThrow: vi.fn().mockResolvedValue({
          id: 'inv-1',
          totalAmount: 1000,
          paidAmount: 0,
          creditApplied: 0,
          excessCredit: 0,
          status: 'ISSUED',
          libraryFineId: null,
        }),
        update: vi.fn().mockResolvedValue({ id: 'inv-1' }),
      },
      payment: {
        findUnique: vi.fn().mockResolvedValue(null),
        findUniqueOrThrow: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: 'pay-1' }),
        update: vi.fn().mockResolvedValue({ id: 'pay-1' }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      paymentWebhookEvent: {
        create: vi.fn().mockResolvedValue({ id: 'we-1' }),
      },
      reconciliationException: {
        create: vi.fn().mockResolvedValue({ id: 'ex-1' }),
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue(null),
        update: vi.fn().mockResolvedValue({ id: 'ex-1', status: 'RESOLVED' }),
      },
      feeAdjustmentRequest: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'adj-1', ...data })),
        findUnique: vi.fn().mockResolvedValue(null),
        update: vi.fn(),
      },
      creditNote: {
        create: vi.fn().mockResolvedValue({ id: 'cn-1', creditNoteNumber: 'CN-FY26-27-000007' }),
      },
      libraryFine: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      receipt: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
    };

    const prisma = {
      feeStructure: tx.feeStructure,
      withRlsContext: vi.fn(async (_ctx, fn: (c: typeof tx) => unknown) => fn(tx)),
    };

    return { prisma, tx };
  };

  it('computes FY prefix across pre-April and April+ dates in nextGaplessSequence', async () => {
    const { prisma, tx } = makeMockPrisma();
    const repo = new FeesRepository(prisma as never);

    await expect(
      repo.nextGaplessSequence(tx as never, 'RCPT', new Date('2026-02-15T00:00:00Z')),
    ).resolves.toBe('RCPT-FY25-26-000007');
    await expect(
      repo.nextGaplessSequence(tx as never, 'CN', new Date('2026-04-01T00:00:00Z')),
    ).resolves.toBe('CN-FY26-27-000007');
    expect(await repo.listFeeStructures()).toEqual([]);
    await expect(
      repo.createFeeStructure({
        academicYearId: 'ay-1',
        gradeLevelId: 'gl-1',
        name: 'T1',
        frequency: 'ANNUAL',
        items: [{ name: 'Tuition', amount: 1000, isOptional: false }],
      }),
    ).resolves.toEqual({ id: 'fs-1' });
    expect(await repo.findFeeStructureWithItems('fs-1')).toBeNull();
  });

  it('covers invoice, manual payment, and webhook atomic edge cases', async () => {
    const { prisma, tx } = makeMockPrisma();
    const repo = new FeesRepository(prisma as never);

    await expect(
      repo.recordSucceededManualPayment(actor, {
        invoiceId: 'inv-1',
        amount: 400,
        method: 'CASH',
        idempotencyKey: 'idem-1',
        recordedById: 'acc-1',
      }),
    ).resolves.toEqual({ id: 'pay-1' });

    await expect(
      repo.recordSucceededManualPayment(actor, {
        invoiceId: 'inv-1',
        amount: 1200,
        method: 'UPI',
        transactionRef: 'upi-123',
        idempotencyKey: 'idem-2',
        recordedById: 'acc-1',
      }),
    ).resolves.toEqual({ id: 'pay-1' });

    // Unknown eventType
    await expect(
      repo.processWebhookEventAtomic({
        eventId: 'ev-unknown',
        eventType: 'subscription.charged',
        payloadHash: 'h1',
      }),
    ).resolves.toEqual({ status: 'IGNORED' });

    // payment.failed without orderId and with orderId
    await expect(
      repo.processWebhookEventAtomic({
        eventId: 'ev-fail-no-order',
        eventType: 'payment.failed',
        payloadHash: 'h2',
      }),
    ).resolves.toEqual({ status: 'IGNORED' });
    await expect(
      repo.processWebhookEventAtomic({
        eventId: 'ev-fail',
        eventType: 'payment.failed',
        payloadHash: 'h3',
        razorpayOrderId: 'ord-1',
      }),
    ).resolves.toEqual({ status: 'FAILED_RECORDED', updatedCount: 1 });

    // order.expired with/without orderId
    await expect(
      repo.processWebhookEventAtomic({
        eventId: 'ev-exp-no-order',
        eventType: 'order.expired',
        payloadHash: 'h4',
      }),
    ).resolves.toEqual({ status: 'IGNORED' });
    await expect(
      repo.processWebhookEventAtomic({
        eventId: 'ev-exp',
        eventType: 'order.expired',
        payloadHash: 'h5',
        razorpayOrderId: 'ord-1',
      }),
    ).resolves.toEqual({ status: 'ORDER_EXPIRED', updatedCount: 1 });

    // Duplicate eventId (P2002) returns ALREADY_PROCESSED, non-P2002 rethrows
    tx.paymentWebhookEvent.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '6.19.3' }),
    );
    await expect(
      repo.processWebhookEventAtomic({ eventId: 'dup', eventType: 'order.paid', payloadHash: 'h6' }),
    ).resolves.toEqual({ status: 'ALREADY_PROCESSED' });

    tx.paymentWebhookEvent.create.mockRejectedValueOnce(new Error('db failure'));
    await expect(
      repo.processWebhookEventAtomic({ eventId: 'err', eventType: 'order.paid', payloadHash: 'h7' }),
    ).rejects.toThrow('db failure');
  });

  it('covers capture mismatch, overpayment, unknown order, already succeeded, and refund branches', async () => {
    const { prisma, tx } = makeMockPrisma();
    const repo = new FeesRepository(prisma as never);

    // transition count === 0 & already SUCCEEDED
    tx.payment.updateMany.mockResolvedValueOnce({ count: 0 });
    tx.payment.findUnique.mockResolvedValueOnce({ id: 'p-1', status: 'SUCCEEDED' });
    await expect(
      repo.processWebhookEventAtomic({
        eventId: 'cap-1',
        eventType: 'payment.captured',
        payloadHash: 'h1',
        razorpayOrderId: 'ord-1',
        razorpayPaymentId: 'pay_1',
        amountPaise: 10000,
      }),
    ).resolves.toEqual({ status: 'ALREADY_PROCESSED' });

    // transition count === 0 & order missing -> ORDER_NOT_FOUND reconciliation exception
    tx.payment.updateMany.mockResolvedValueOnce({ count: 0 });
    tx.payment.findUnique.mockResolvedValueOnce(null);
    await expect(
      repo.processWebhookEventAtomic({
        eventId: 'cap-2',
        eventType: 'order.paid',
        payloadHash: 'h2',
        razorpayOrderId: 'ord-missing',
        razorpayPaymentId: 'pay_2',
      }),
    ).resolves.toEqual({ status: 'RECONCILIATION_EXCEPTION', exceptionId: 'ex-1' });

    // Capture with existing receipt & overpayment
    tx.payment.updateMany.mockResolvedValueOnce({ count: 1 });
    tx.payment.findUniqueOrThrow.mockResolvedValueOnce({
      id: 'p-3',
      invoiceId: 'inv-1',
      amount: 1000,
      receipt: { id: 'rc-1' },
      invoice: { totalAmount: 1000, paidAmount: 500, excessCredit: 0 },
    });
    tx.payment.update.mockResolvedValueOnce({ id: 'p-3', receipt: { id: 'rc-1' } });
    const overRes = await repo.processWebhookEventAtomic({
      eventId: 'cap-3',
      eventType: 'payment.captured',
      payloadHash: 'h3',
      razorpayOrderId: 'ord-3',
      razorpayPaymentId: 'pay_3',
      amountPaise: 100000,
    });
    expect(overRes).toMatchObject({ status: 'RECONCILIATION_EXCEPTION', exceptionId: 'ex-1' });

    // Capture with order amount mismatch (gateway < order, not overpayment)
    tx.payment.updateMany.mockResolvedValueOnce({ count: 1 });
    tx.payment.findUniqueOrThrow.mockResolvedValueOnce({
      id: 'p-4',
      invoiceId: 'inv-1',
      amount: 1000,
      receipt: null,
      invoice: { totalAmount: 1000, paidAmount: 0, excessCredit: 0 },
    });
    tx.payment.update.mockResolvedValueOnce({ id: 'p-4', receipt: { id: 'rc-2' } });
    const mismatchRes = await repo.processWebhookEventAtomic({
      eventId: 'cap-4',
      eventType: 'payment.captured',
      payloadHash: 'h4',
      razorpayOrderId: 'ord-4',
      razorpayPaymentId: 'pay_4',
      amountPaise: 40000,
    });
    expect(mismatchRes).toMatchObject({ status: 'RECONCILIATION_EXCEPTION', exceptionId: 'ex-1' });

    // refund.processed unknown vs partial vs full refund
    tx.payment.findUnique.mockResolvedValueOnce(null);
    await expect(
      repo.processWebhookEventAtomic({
        eventId: 'ref-1',
        eventType: 'refund.processed',
        payloadHash: 'h5',
        razorpayPaymentId: 'pay-missing',
      }),
    ).resolves.toEqual({ status: 'IGNORED' });

    tx.payment.findUnique.mockResolvedValueOnce({
      id: 'p-5',
      invoiceId: 'inv-1',
      amount: 1000,
      refundedAmount: 0,
      status: 'SUCCEEDED',
      invoice: { paidAmount: 1000, totalAmount: 1000 },
    });
    await expect(
      repo.processWebhookEventAtomic({
        eventId: 'ref-2',
        eventType: 'refund.processed',
        payloadHash: 'h6',
        razorpayPaymentId: 'pay_5',
        amountPaise: 40000,
      }),
    ).resolves.toMatchObject({ status: 'REFUND_PROCESSED' });

    tx.payment.findUnique.mockResolvedValueOnce({
      id: 'p-6',
      invoiceId: 'inv-1',
      amount: 1000,
      refundedAmount: 500,
      status: 'SUCCEEDED',
      invoice: { paidAmount: 1000, totalAmount: 800 },
    });
    await expect(
      repo.processWebhookEventAtomic({
        eventId: 'ref-3',
        eventType: 'refund.processed',
        payloadHash: 'h7',
        razorpayPaymentId: 'pay_6',
        amountPaise: 10000,
      }),
    ).resolves.toMatchObject({ status: 'REFUND_PROCESSED' });
  });

  it('covers adjustments, void, reconciliations, stale expiry, and receipt lookups', async () => {
    const { prisma, tx } = makeMockPrisma();
    const repo = new FeesRepository(prisma as never);

    expect(await repo.voidInvoice(actor, 'missing', 'typo')).toBeNull();
    tx.invoice.findFirst.mockResolvedValueOnce({ id: 'inv-1' });
    await expect(repo.voidInvoice(actor, 'inv-1', 'duplicate')).resolves.toEqual({ id: 'inv-1' });

    // decideAdjustmentRequest not found / REJECT / APPROVE REFUND & WAIVER
    expect(await repo.decideAdjustmentRequest(actor, 'missing', 'APPROVE')).toBeNull();

    tx.feeAdjustmentRequest.findUnique.mockResolvedValueOnce({ id: 'adj-1' });
    tx.feeAdjustmentRequest.update.mockResolvedValueOnce({ id: 'adj-1', status: 'REJECTED' });
    await expect(repo.decideAdjustmentRequest(actor, 'adj-1', 'REJECT')).resolves.toEqual({
      request: { id: 'adj-1', status: 'REJECTED' },
      creditNote: null,
    });

    // APPROVE REFUND with and without paymentId & different paid amounts
    tx.feeAdjustmentRequest.findUnique.mockResolvedValueOnce({ id: 'adj-2' });
    tx.feeAdjustmentRequest.update.mockResolvedValueOnce({
      id: 'adj-2',
      invoiceId: 'inv-1',
      paymentId: 'pay-1',
      type: 'REFUND',
      amount: new Prisma.Decimal(400),
      reason: 'duplicate',
      approvedById: 'acc-1',
    });
    tx.invoice.findFirstOrThrow.mockResolvedValueOnce({
      id: 'inv-1',
      paidAmount: 1000,
      totalAmount: 500,
      creditApplied: 0,
      status: 'PAID',
    });
    tx.payment.findUnique.mockResolvedValueOnce({
      id: 'pay-1',
      amount: 1000,
      refundedAmount: 0,
      status: 'SUCCEEDED',
    });
    await expect(repo.decideAdjustmentRequest(actor, 'adj-2', 'APPROVE', 'ok')).resolves.toMatchObject({
      creditNote: { id: 'cn-1' },
    });

    // Auto-approved WAIVER on linked library fine -> PAID status branch
    tx.invoice.findFirstOrThrow.mockResolvedValueOnce({
      id: 'inv-lib',
      paidAmount: 100,
      totalAmount: 150,
      creditApplied: 0,
      status: 'PARTIALLY_PAID',
      libraryFineId: 'fine-1',
    });
    await repo.createAdjustmentRequest(
      actor,
      { invoiceId: 'inv-lib', type: 'WAIVER', amount: 50, reason: 'lost book found' },
      true,
    );
    expect(tx.libraryFine.updateMany).toHaveBeenCalled();

    // Auto-approved CONCESSION leaving partial paid / unpaid statuses
    tx.invoice.findFirstOrThrow.mockResolvedValueOnce({
      id: 'inv-c1',
      paidAmount: 0,
      totalAmount: 1000,
      creditApplied: 0,
      status: 'ISSUED',
      libraryFineId: null,
    });
    await repo.createAdjustmentRequest(
      actor,
      { invoiceId: 'inv-c1', type: 'CONCESSION', amount: 200, reason: 'sibling discount' },
      true,
    );

    tx.invoice.findFirstOrThrow.mockResolvedValueOnce({
      id: 'inv-c2',
      paidAmount: 200,
      totalAmount: 1000,
      creditApplied: 0,
      status: 'PARTIALLY_PAID',
      libraryFineId: null,
    });
    await repo.createAdjustmentRequest(
      actor,
      { invoiceId: 'inv-c2', type: 'CONCESSION', amount: 200, reason: 'sibling' },
      true,
    );

    // Non-auto-approved adjustment request + findAdjustmentRequest + listInvoices + findInvoiceById + idempotencyKey + createPendingRazorpayPayment + createInvoice
    await repo.createInvoice(actor, {
      invoiceNumber: 'INV-001',
      studentId: 'stu-1',
      academicYearId: 'ay-1',
      feeStructureId: 'fs-1',
      dueDate: new Date('2026-08-01'),
      subtotal: 1000,
      discountAmount: 0,
      totalAmount: 1000,
      lineItems: [{ description: 'Tuition', amount: 1000 }],
    });
    await repo.listInvoices(actor, {});
    await repo.findInvoiceById(actor, 'inv-1', {});
    await repo.findPaymentByIdempotencyKey(actor, 'idem-key');
    await repo.createPendingRazorpayPayment(actor, {
      invoiceId: 'inv-1',
      amount: 500,
      razorpayOrderId: 'ord-new',
      idempotencyKey: 'idem-new',
      expiresAt: new Date(Date.now() + 900_000),
      recordedById: 'acc-1',
    });
    await repo.createAdjustmentRequest(
      actor,
      { invoiceId: 'inv-c2', type: 'WAIVER', amount: 5000, reason: 'large waiver' },
      false,
    );
    await repo.findAdjustmentRequest(actor, 'adj-1');

    // REFUND decision without paymentId and zero paidAmount edge cases
    tx.feeAdjustmentRequest.findUnique.mockResolvedValueOnce({ id: 'adj-3' });
    tx.feeAdjustmentRequest.update.mockResolvedValueOnce({
      id: 'adj-3',
      invoiceId: 'inv-3',
      paymentId: null,
      type: 'REFUND',
      amount: new Prisma.Decimal(200),
      reason: 'cash refund',
      approvedById: 'acc-1',
    });
    tx.invoice.findFirstOrThrow.mockResolvedValueOnce({
      id: 'inv-3',
      paidAmount: 200,
      totalAmount: 500,
      creditApplied: 0,
      status: 'PARTIALLY_PAID',
    });
    await repo.decideAdjustmentRequest(actor, 'adj-3', 'APPROVE');

    // REFUND leaving PARTIALLY_PAID vs PAID
    tx.feeAdjustmentRequest.findUnique.mockResolvedValueOnce({ id: 'adj-4' });
    tx.feeAdjustmentRequest.update.mockResolvedValueOnce({
      id: 'adj-4',
      invoiceId: 'inv-4',
      paymentId: 'pay-missing',
      type: 'REFUND',
      amount: new Prisma.Decimal(100),
      reason: 'partial refund',
      approvedById: 'acc-1',
    });
    tx.invoice.findFirstOrThrow.mockResolvedValueOnce({
      id: 'inv-4',
      paidAmount: 300,
      totalAmount: 500,
      creditApplied: 0,
      status: 'PARTIALLY_PAID',
    });
    tx.payment.findUnique.mockResolvedValueOnce(null);
    await repo.decideAdjustmentRequest(actor, 'adj-4', 'APPROVE');

    // Reconciliation, stale pending, expiry, receipt
    expect(await repo.listReconciliationExceptions(actor)).toEqual([]);
    expect(await repo.listReconciliationExceptions(actor, 'OPEN')).toEqual([]);
    expect(await repo.resolveReconciliationException(actor, 'missing', 'notes')).toBeNull();
    tx.reconciliationException.findUnique.mockResolvedValueOnce({ id: 'ex-1' });
    await expect(repo.resolveReconciliationException(actor, 'ex-1', 'fixed')).resolves.toMatchObject({
      status: 'RESOLVED',
    });

    expect(await repo.listStalePendingRazorpayPayments(new Date(), undefined)).toEqual([]);
    await expect(repo.expirePendingPayment('p-1')).resolves.toEqual({ count: 1 });
    expect(await repo.findReceiptDetail(actor, 'rc-missing')).toBeNull();
  });
});
