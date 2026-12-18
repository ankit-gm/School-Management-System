import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  resolvePaginationParams,
  type CreateFeeAdjustmentInput,
  type CreateFeeStructureInput,
  type PaginationQuery,
} from '@sms/shared';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class FeesRepository {
  constructor(private readonly prisma: PrismaService) {}

  private getFinancialYearLabel(date = new Date()): string {
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth(); // 0-indexed: April = 3
    const startYear = month >= 3 ? year : year - 1;
    const endShort = String((startYear + 1) % 100).padStart(2, '0');
    return `FY${String(startYear % 100).padStart(2, '0')}-${endShort}`;
  }

  async nextGaplessSequence(
    tx: Prisma.TransactionClient,
    prefix: 'RCPT' | 'CN',
    date = new Date(),
  ): Promise<string> {
    const fy = this.getFinancialYearLabel(date);
    const rows = await tx.$queryRaw<{ lastNumber: number }[]>`
      INSERT INTO financial_sequences (id, prefix, "financialYear", "lastNumber")
      VALUES (gen_random_uuid(), ${prefix}, ${fy}, 1)
      ON CONFLICT (prefix, "financialYear")
      DO UPDATE SET "lastNumber" = financial_sequences."lastNumber" + 1
      RETURNING "lastNumber"
    `;
    const seq = rows[0]!.lastNumber;
    return `${prefix}-${fy}-${String(seq).padStart(6, '0')}`;
  }

  listFeeStructures(pagination?: Partial<PaginationQuery>) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.feeStructure.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'desc' },
      skip,
      take,
      include: {
        academicYear: { select: { id: true, name: true } },
        gradeLevel: { select: { id: true, name: true } },
        items: true,
      },
    });
  }

  createFeeStructure(input: CreateFeeStructureInput) {
    return this.prisma.feeStructure.create({
      data: {
        academicYearId: input.academicYearId,
        gradeLevelId: input.gradeLevelId,
        name: input.name,
        frequency: input.frequency,
        items: {
          create: input.items.map((i) => ({
            name: i.name,
            amount: i.amount,
            isOptional: i.isOptional,
          })),
        },
      },
      include: { items: true },
    });
  }

  findFeeStructureWithItems(id: string) {
    return this.prisma.feeStructure.findFirst({
      where: { id, deletedAt: null, isActive: true },
      include: { items: true },
    });
  }

  async createInvoice(
    actor: RlsActorContext,
    data: {
      invoiceNumber: string;
      studentId: string;
      academicYearId: string;
      feeStructureId: string;
      dueDate: Date;
      subtotal: number;
      discountAmount: number;
      totalAmount: number;
      lineItems: { description: string; amount: number }[];
    },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.invoice.create({
        data: {
          invoiceNumber: data.invoiceNumber,
          studentId: data.studentId,
          academicYearId: data.academicYearId,
          feeStructureId: data.feeStructureId,
          dueDate: data.dueDate,
          subtotal: data.subtotal,
          discountAmount: data.discountAmount,
          totalAmount: data.totalAmount,
          paidAmount: 0,
          status: 'ISSUED',
          lineItems: { create: data.lineItems },
        },
        include: {
          lineItems: true,
          student: { select: { id: true, admissionNumber: true, firstName: true, lastName: true } },
        },
      });
    });
  }

  async listInvoices(
    actor: RlsActorContext,
    scopeWhere: Prisma.InvoiceWhereInput,
    pagination?: Partial<PaginationQuery>,
  ) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.invoice.findMany({
        where: { AND: [scopeWhere, { deletedAt: null }] },
        orderBy: [{ createdAt: 'desc' }],
        skip,
        take,
        include: {
          student: { select: { id: true, admissionNumber: true, firstName: true, lastName: true } },
          lineItems: true,
          creditNotes: { orderBy: { issuedAt: 'desc' } },
          payments: {
            orderBy: { createdAt: 'desc' },
            include: { receipt: true },
          },
        },
      });
    });
  }

  async findInvoiceById(
    actor: RlsActorContext,
    invoiceId: string,
    scopeWhere: Prisma.InvoiceWhereInput,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.invoice.findFirst({
        where: { AND: [scopeWhere, { id: invoiceId, deletedAt: null }] },
        include: {
          student: { select: { id: true, admissionNumber: true, firstName: true, lastName: true } },
          payments: { include: { receipt: true } },
          creditNotes: true,
        },
      });
    });
  }

  async findPaymentByIdempotencyKey(actor: RlsActorContext, idempotencyKey: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.payment.findUnique({
        where: { idempotencyKey },
        include: { receipt: true },
      });
    });
  }

  async createPendingRazorpayPayment(
    actor: RlsActorContext,
    data: {
      invoiceId: string;
      amount: number;
      razorpayOrderId: string;
      idempotencyKey: string;
      expiresAt: Date;
      recordedById: string;
    },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.payment.create({
        data: {
          invoiceId: data.invoiceId,
          amount: data.amount,
          currency: 'INR',
          method: 'RAZORPAY',
          razorpayOrderId: data.razorpayOrderId,
          idempotencyKey: data.idempotencyKey,
          expiresAt: data.expiresAt,
          status: 'PENDING',
          recordedById: data.recordedById,
        },
      });
    });
  }

  async recordSucceededManualPayment(
    actor: RlsActorContext,
    data: {
      invoiceId: string;
      amount: number;
      method: 'CASH' | 'CARD' | 'UPI' | 'BANK_TRANSFER';
      transactionRef?: string;
      idempotencyKey: string;
      recordedById: string;
    },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const invoice = await tx.invoice.findFirstOrThrow({
        where: { id: data.invoiceId, deletedAt: null },
      });
      const receiptNumber = await this.nextGaplessSequence(tx, 'RCPT');

      const payment = await tx.payment.create({
        data: {
          invoiceId: data.invoiceId,
          amount: data.amount,
          currency: 'INR',
          method: data.method,
          idempotencyKey: data.idempotencyKey,
          transactionRef: data.transactionRef ?? null,
          status: 'SUCCEEDED',
          paidAt: new Date(),
          recordedById: data.recordedById,
          receipt: { create: { receiptNumber } },
        },
        include: { receipt: true },
      });

      const newPaid = Number((Number(invoice.paidAmount) + data.amount).toFixed(2));
      const newStatus = newPaid >= Number(invoice.totalAmount) ? 'PAID' : 'PARTIALLY_PAID';
      await tx.invoice.update({
        where: { id: invoice.id },
        data: { paidAmount: newPaid, status: newStatus },
      });

      return payment;
    });
  }

  /**
   * Single atomic transaction relying on DB unique constraints (`payment_webhook_events.eventId`
   * and `payments.razorpayPaymentId`) with no check-then-insert race.
   */
  async processWebhookEventAtomic(params: {
    eventId: string;
    eventType: string;
    payloadHash: string;
    razorpayOrderId?: string;
    razorpayPaymentId?: string;
    amountPaise?: number;
    failureReason?: string;
  }) {
    const webhookActor: RlsActorContext = {
      userId: '00000000-0000-0000-0000-000000000000',
      roleCodes: ['SYSTEM_WEBHOOK'],
    };

    try {
      return await this.prisma.withRlsContext(webhookActor, async (tx) => {
        // 1. Atomic idempotency insert — concurrent duplicate deliveries collide on unique eventId (P2002)
        await tx.paymentWebhookEvent.create({
          data: {
            eventId: params.eventId,
            eventType: params.eventType,
            payloadHash: params.payloadHash,
            status: 'PROCESSED',
          },
        });

        if (params.eventType === 'payment.captured' || params.eventType === 'order.paid') {
          return this.handleCaptureAtomicTx(tx, {
            razorpayOrderId: params.razorpayOrderId!,
            razorpayPaymentId: params.razorpayPaymentId!,
            amountPaise: params.amountPaise ?? 0,
          });
        }

        if (params.eventType === 'payment.failed' && params.razorpayOrderId) {
          const res = await tx.payment.updateMany({
            where: { razorpayOrderId: params.razorpayOrderId, status: 'PENDING' },
            data: {
              status: 'FAILED',
              failureReason: params.failureReason ?? 'PAYMENT_FAILED',
            },
          });
          return { status: 'FAILED_RECORDED' as const, updatedCount: res.count };
        }

        if (params.eventType === 'order.expired' && params.razorpayOrderId) {
          const res = await tx.payment.updateMany({
            where: { razorpayOrderId: params.razorpayOrderId, status: 'PENDING' },
            data: { status: 'FAILED', failureReason: 'ORDER_EXPIRED' },
          });
          return { status: 'ORDER_EXPIRED' as const, updatedCount: res.count };
        }

        if (params.eventType === 'refund.processed' && params.razorpayPaymentId) {
          return this.handleRefundAtomicTx(tx, {
            razorpayPaymentId: params.razorpayPaymentId,
            refundPaise: params.amountPaise ?? 0,
          });
        }

        return { status: 'IGNORED' as const };
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return { status: 'ALREADY_PROCESSED' as const };
      }
      throw err;
    }
  }

  private async handleCaptureAtomicTx(
    tx: Prisma.TransactionClient,
    params: { razorpayOrderId: string; razorpayPaymentId: string; amountPaise: number },
  ) {
    const receivedInr = Number((params.amountPaise / 100).toFixed(2));

    // Atomic state transition: only PENDING/FAILED transitions to SUCCEEDED once
    const transitioned = await tx.payment.updateMany({
      where: {
        razorpayOrderId: params.razorpayOrderId,
        status: { in: ['PENDING', 'FAILED'] },
      },
      data: {
        status: 'SUCCEEDED',
        razorpayPaymentId: params.razorpayPaymentId,
        transactionRef: params.razorpayPaymentId,
        paidAt: new Date(),
      },
    });

    if (transitioned.count === 0) {
      const existing = await tx.payment.findUnique({
        where: { razorpayOrderId: params.razorpayOrderId },
      });
      if (existing && existing.status === 'SUCCEEDED') {
        // e.g., order.paid arrived after payment.captured (or concurrent delivery)
        return { status: 'ALREADY_PROCESSED' as const };
      }

      const ex = await tx.reconciliationException.create({
        data: {
          type: 'ORDER_NOT_FOUND',
          razorpayOrderId: params.razorpayOrderId,
          razorpayPaymentId: params.razorpayPaymentId,
          expectedAmount: 0,
          receivedAmount: receivedInr,
          notes: 'Webhook received for unknown Razorpay order',
        },
      });
      return { status: 'RECONCILIATION_EXCEPTION' as const, exceptionId: ex.id };
    }

    const payment = await tx.payment.findUniqueOrThrow({
      where: { razorpayOrderId: params.razorpayOrderId },
      include: { invoice: true, receipt: true },
    });

    const expectedOrderPaise = Math.round(Number(payment.amount) * 100);
    const remainingDue = Math.max(
      0,
      Number((Number(payment.invoice.totalAmount) - Number(payment.invoice.paidAmount)).toFixed(2)),
    );

    const isOrderAmountMismatch = params.amountPaise !== expectedOrderPaise;
    const isOverpayment = receivedInr > remainingDue;

    const receiptNumber = await this.nextGaplessSequence(tx, 'RCPT');
    const updatedPayment = await tx.payment.update({
      where: { id: payment.id },
      data: {
        amount: receivedInr,
        receipt: payment.receipt ? undefined : { create: { receiptNumber } },
      },
      include: { receipt: true },
    });

    const newPaid = Number((Number(payment.invoice.paidAmount) + receivedInr).toFixed(2));
    const excessCredit = isOverpayment ? Number((receivedInr - remainingDue).toFixed(2)) : 0;
    const newInvoiceStatus =
      newPaid >= Number(payment.invoice.totalAmount) ? 'PAID' : 'PARTIALLY_PAID';

    await tx.invoice.update({
      where: { id: payment.invoiceId },
      data: {
        paidAmount: newPaid,
        excessCredit: Number((Number(payment.invoice.excessCredit) + excessCredit).toFixed(2)),
        status: newInvoiceStatus,
      },
    });

    if (isOrderAmountMismatch || isOverpayment) {
      const ex = await tx.reconciliationException.create({
        data: {
          type: isOverpayment ? 'OVERPAYMENT' : 'AMOUNT_MISMATCH',
          invoiceId: payment.invoiceId,
          paymentId: payment.id,
          razorpayOrderId: params.razorpayOrderId,
          razorpayPaymentId: params.razorpayPaymentId,
          expectedAmount: Math.min(Number(payment.amount), remainingDue),
          receivedAmount: receivedInr,
          notes: isOverpayment
            ? `Received INR ${receivedInr} exceeding remaining balance INR ${remainingDue} (e.g. post-order concession or overpayment)`
            : `Gateway amount INR ${receivedInr} differs from order amount INR ${Number(payment.amount)}`,
        },
      });
      return {
        status: 'RECONCILIATION_EXCEPTION' as const,
        exceptionId: ex.id,
        payment: updatedPayment,
        invoiceId: payment.invoiceId,
      };
    }

    return {
      status: 'CAPTURED' as const,
      partial: receivedInr < remainingDue,
      payment: updatedPayment,
      invoiceId: payment.invoiceId,
    };
  }

  private async handleRefundAtomicTx(
    tx: Prisma.TransactionClient,
    params: { razorpayPaymentId: string; refundPaise: number },
  ) {
    const payment = await tx.payment.findUnique({
      where: { razorpayPaymentId: params.razorpayPaymentId },
      include: { invoice: true },
    });
    if (!payment) {
      return { status: 'IGNORED' as const };
    }

    const refundInr = Number((params.refundPaise / 100).toFixed(2));
    const totalRefunded = Number((Number(payment.refundedAmount) + refundInr).toFixed(2));
    const newPayStatus = totalRefunded >= Number(payment.amount) ? 'REFUNDED' : payment.status;

    await tx.payment.update({
      where: { id: payment.id },
      data: { refundedAmount: totalRefunded, status: newPayStatus },
    });

    const newPaid = Math.max(0, Number((Number(payment.invoice.paidAmount) - refundInr).toFixed(2)));
    const newInvStatus =
      newPaid === 0
        ? 'ISSUED'
        : newPaid >= Number(payment.invoice.totalAmount)
          ? 'PAID'
          : 'PARTIALLY_PAID';

    await tx.invoice.update({
      where: { id: payment.invoiceId },
      data: { paidAmount: newPaid, status: newInvStatus },
    });

    const creditNoteNumber = await this.nextGaplessSequence(tx, 'CN');
    const cn = await tx.creditNote.create({
      data: {
        creditNoteNumber,
        invoiceId: payment.invoiceId,
        paymentId: payment.id,
        amount: refundInr,
        reason: `Razorpay refund processed (${params.razorpayPaymentId})`,
      },
    });

    return {
      status: 'REFUND_PROCESSED' as const,
      creditNote: cn,
      invoiceId: payment.invoiceId,
    };
  }

  async voidInvoice(
    actor: RlsActorContext,
    invoiceId: string,
    reason: string,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const invoice = await tx.invoice.findFirst({
        where: { id: invoiceId, deletedAt: null },
      });
      if (!invoice) return null;
      return tx.invoice.update({
        where: { id: invoiceId },
        data: {
          status: 'VOID',
          voidReason: reason,
          voidedById: actor.userId,
          voidedAt: new Date(),
        },
      });
    });
  }

  async createAdjustmentRequest(
    actor: RlsActorContext,
    input: CreateFeeAdjustmentInput,
    autoApprove: boolean,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      if (!autoApprove) {
        const req = await tx.feeAdjustmentRequest.create({
          data: {
            invoiceId: input.invoiceId,
            paymentId: input.paymentId ?? null,
            type: input.type,
            amount: input.amount,
            reason: input.reason,
            status: 'PENDING',
            requestedById: actor.userId,
          },
        });
        return { applied: false as const, request: req };
      }

      const req = await tx.feeAdjustmentRequest.create({
        data: {
          invoiceId: input.invoiceId,
          paymentId: input.paymentId ?? null,
          type: input.type,
          amount: input.amount,
          reason: input.reason,
          status: 'APPROVED',
          requestedById: actor.userId,
          approvedById: actor.userId,
          decisionNotes: 'Auto-approved below maker-checker threshold',
          decidedAt: new Date(),
        },
      });
      const creditNote = await this.applyAdjustmentTx(tx, req);
      return { applied: true as const, request: req, creditNote };
    });
  }

  async findAdjustmentRequest(actor: RlsActorContext, id: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.feeAdjustmentRequest.findUnique({ where: { id } });
    });
  }

  async decideAdjustmentRequest(
    actor: RlsActorContext,
    id: string,
    decision: 'APPROVE' | 'REJECT',
    decisionNotes?: string,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const req = await tx.feeAdjustmentRequest.findUnique({ where: { id } });
      if (!req) return null;

      const updated = await tx.feeAdjustmentRequest.update({
        where: { id },
        data: {
          status: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
          approvedById: actor.userId,
          decisionNotes: decisionNotes ?? null,
          decidedAt: new Date(),
        },
      });

      if (decision === 'REJECT') {
        return { request: updated, creditNote: null };
      }

      const creditNote = await this.applyAdjustmentTx(tx, updated);
      return { request: updated, creditNote };
    });
  }

  private async applyAdjustmentTx(
    tx: Prisma.TransactionClient,
    req: {
      invoiceId: string;
      paymentId: string | null;
      type: 'WAIVER' | 'CONCESSION' | 'REFUND';
      amount: Prisma.Decimal;
      reason: string;
      approvedById: string | null;
    },
  ) {
    const invoice = await tx.invoice.findFirstOrThrow({
      where: { id: req.invoiceId, deletedAt: null },
    });
    const amt = Number(req.amount);

    const creditNoteNumber = await this.nextGaplessSequence(tx, 'CN');
    const cn = await tx.creditNote.create({
      data: {
        creditNoteNumber,
        invoiceId: req.invoiceId,
        paymentId: req.paymentId,
        amount: amt,
        reason: `${req.type}: ${req.reason}`,
        issuedById: req.approvedById,
      },
    });

    if (req.type === 'REFUND') {
      const newPaid = Math.max(0, Number((Number(invoice.paidAmount) - amt).toFixed(2)));
      const newStatus =
        newPaid === 0
          ? 'ISSUED'
          : newPaid >= Number(invoice.totalAmount)
            ? 'PAID'
            : 'PARTIALLY_PAID';
      await tx.invoice.update({
        where: { id: invoice.id },
        data: { paidAmount: newPaid, status: newStatus },
      });
      if (req.paymentId) {
        const pay = await tx.payment.findUnique({ where: { id: req.paymentId } });
        if (pay) {
          const refunded = Number((Number(pay.refundedAmount) + amt).toFixed(2));
          await tx.payment.update({
            where: { id: pay.id },
            data: {
              refundedAmount: refunded,
              status: refunded >= Number(pay.amount) ? 'REFUNDED' : pay.status,
            },
          });
        }
      }
    } else {
      // WAIVER / CONCESSION reduces effective totalAmount via creditApplied (never edits line items)
      const newTotal = Math.max(0, Number((Number(invoice.totalAmount) - amt).toFixed(2)));
      const newCreditApplied = Number((Number(invoice.creditApplied) + amt).toFixed(2));
      const newStatus =
        Number(invoice.paidAmount) >= newTotal
          ? 'PAID'
          : Number(invoice.paidAmount) > 0
            ? 'PARTIALLY_PAID'
            : invoice.status;
      await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          creditApplied: newCreditApplied,
          totalAmount: newTotal,
          status: newStatus,
        },
      });
      if (req.type === 'WAIVER' && invoice.libraryFineId) {
        await tx.libraryFine.updateMany({
          where: { id: invoice.libraryFineId, status: { in: ['UNPAID', 'INVOICED'] } },
          data: {
            status: 'WAIVED',
            waivedReason: req.reason,
            editedById: req.approvedById,
          },
        });
      }
    }

    return cn;
  }

  async listReconciliationExceptions(
    actor: RlsActorContext,
    status?: 'OPEN' | 'RESOLVED',
    pagination?: Partial<PaginationQuery>,
  ) {
    const { take, skip } = resolvePaginationParams(pagination, 50, 100);
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.reconciliationException.findMany({
        where: status ? { status } : undefined,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      });
    });
  }

  async resolveReconciliationException(
    actor: RlsActorContext,
    id: string,
    resolutionNotes: string,
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const existing = await tx.reconciliationException.findUnique({ where: { id } });
      if (!existing) return null;
      return tx.reconciliationException.update({
        where: { id },
        data: {
          status: 'RESOLVED',
          resolvedById: actor.userId,
          resolutionNotes,
          resolvedAt: new Date(),
        },
      });
    });
  }

  async listStalePendingRazorpayPayments(now: Date, graceMinutes = 5) {
    const webhookActor: RlsActorContext = {
      userId: '00000000-0000-0000-0000-000000000000',
      roleCodes: ['SYSTEM_WEBHOOK'],
    };
    const expiryCutoff = new Date(now.getTime() - graceMinutes * 60_000);
    return this.prisma.withRlsContext(webhookActor, async (tx) => {
      return tx.payment.findMany({
        where: {
          method: 'RAZORPAY',
          status: 'PENDING',
          razorpayOrderId: { not: null },
          OR: [
            { expiresAt: { lte: expiryCutoff } },
            {
              expiresAt: null,
              createdAt: { lte: new Date(now.getTime() - (15 + graceMinutes) * 60_000) },
            },
          ],
        },
        take: 100,
      });
    });
  }

  async expirePendingPayment(paymentId: string) {
    const webhookActor: RlsActorContext = {
      userId: '00000000-0000-0000-0000-000000000000',
      roleCodes: ['SYSTEM_WEBHOOK'],
    };
    return this.prisma.withRlsContext(webhookActor, async (tx) => {
      return tx.payment.updateMany({
        where: { id: paymentId, status: 'PENDING' },
        data: { status: 'FAILED', failureReason: 'ORDER_EXPIRED' },
      });
    });
  }

  async countOpenReconciliationExceptions(): Promise<number> {
    const webhookActor: RlsActorContext = {
      userId: '00000000-0000-0000-0000-000000000000',
      roleCodes: ['SYSTEM_WEBHOOK'],
    };
    return this.prisma.withRlsContext(webhookActor, (tx) =>
      tx.reconciliationException.count({ where: { status: 'OPEN' } }),
    );
  }

  async findReceiptDetail(actor: RlsActorContext, receiptId: string) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.receipt.findUnique({
        where: { id: receiptId },
        include: {
          payment: {
            include: {
              invoice: {
                include: {
                  student: {
                    select: { admissionNumber: true, firstName: true, lastName: true },
                  },
                },
              },
            },
          },
        },
      });
    });
  }
}
