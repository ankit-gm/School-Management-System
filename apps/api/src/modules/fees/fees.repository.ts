import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CreateFeeStructureInput } from '@sms/shared';
import { PrismaService, type RlsActorContext } from '../../common/prisma/prisma.service';

@Injectable()
export class FeesRepository {
  constructor(private readonly prisma: PrismaService) {}

  listFeeStructures() {
    return this.prisma.feeStructure.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'desc' },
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
          lineItems: {
            create: data.lineItems,
          },
        },
        include: {
          lineItems: true,
          student: { select: { id: true, admissionNumber: true, firstName: true, lastName: true } },
        },
      });
    });
  }

  async listInvoices(actor: RlsActorContext, scopeWhere: Prisma.InvoiceWhereInput) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      return tx.invoice.findMany({
        where: { deletedAt: null, ...scopeWhere },
        orderBy: [{ createdAt: 'desc' }],
        include: {
          student: { select: { id: true, admissionNumber: true, firstName: true, lastName: true } },
          lineItems: true,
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
        where: { id: invoiceId, deletedAt: null, ...scopeWhere },
        include: {
          student: { select: { id: true, admissionNumber: true, firstName: true, lastName: true } },
          payments: { include: { receipt: true } },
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
      receiptNumber: string;
    },
  ) {
    return this.prisma.withRlsContext(actor, async (tx) => {
      const invoice = await tx.invoice.findFirstOrThrow({
        where: { id: data.invoiceId, deletedAt: null },
      });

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
          receipt: {
            create: { receiptNumber: data.receiptNumber },
          },
        },
        include: { receipt: true },
      });

      const newPaid = Number(invoice.paidAmount) + data.amount;
      const newStatus = newPaid >= Number(invoice.totalAmount) ? 'PAID' : 'PARTIALLY_PAID';
      await tx.invoice.update({
        where: { id: invoice.id },
        data: { paidAmount: newPaid, status: newStatus },
      });

      return payment;
    });
  }

  async processRazorpayCaptureWebhook(params: {
    eventId: string;
    eventType: string;
    payloadHash: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    amountPaise: number;
    receiptNumber: string;
  }) {
    const webhookActor: RlsActorContext = {
      userId: '00000000-0000-0000-0000-000000000000',
      roleCodes: ['SYSTEM_WEBHOOK'],
    };

    return this.prisma.withRlsContext(webhookActor, async (tx) => {
      const existingEvent = await tx.paymentWebhookEvent.findUnique({
        where: { eventId: params.eventId },
      });
      if (existingEvent) {
        return { status: 'ALREADY_PROCESSED' as const };
      }

      const payment = await tx.payment.findUnique({
        where: { razorpayOrderId: params.razorpayOrderId },
        include: { invoice: true, receipt: true },
      });

      if (!payment) {
        await tx.paymentWebhookEvent.create({
          data: {
            eventId: params.eventId,
            eventType: params.eventType,
            payloadHash: params.payloadHash,
            status: 'IGNORED',
          },
        });
        return { status: 'ORDER_NOT_FOUND' as const };
      }

      const expectedPaise = Math.round(Number(payment.amount) * 100);
      if (params.amountPaise !== expectedPaise) {
        await tx.paymentWebhookEvent.create({
          data: {
            eventId: params.eventId,
            eventType: params.eventType,
            payloadHash: params.payloadHash,
            status: 'FAILED',
          },
        });
        await tx.payment.update({
          where: { id: payment.id },
          data: { status: 'FAILED' },
        });
        return {
          status: 'AMOUNT_MISMATCH' as const,
          expectedPaise,
          receivedPaise: params.amountPaise,
          paymentId: payment.id,
        };
      }

      await tx.paymentWebhookEvent.create({
        data: {
          eventId: params.eventId,
          eventType: params.eventType,
          payloadHash: params.payloadHash,
          status: 'PROCESSED',
        },
      });

      if (payment.status === 'SUCCEEDED') {
        return { status: 'ALREADY_PROCESSED' as const };
      }

      const updatedPayment = await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: 'SUCCEEDED',
          razorpayPaymentId: params.razorpayPaymentId,
          transactionRef: params.razorpayPaymentId,
          paidAt: new Date(),
          receipt: payment.receipt
            ? undefined
            : { create: { receiptNumber: params.receiptNumber } },
        },
        include: { receipt: true },
      });

      const newPaid = Number(payment.invoice.paidAmount) + Number(payment.amount);
      const newInvoiceStatus =
        newPaid >= Number(payment.invoice.totalAmount) ? 'PAID' : 'PARTIALLY_PAID';

      await tx.invoice.update({
        where: { id: payment.invoiceId },
        data: { paidAmount: newPaid, status: newInvoiceStatus },
      });

      return {
        status: 'CAPTURED' as const,
        payment: updatedPayment,
        invoiceId: payment.invoiceId,
      };
    });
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
