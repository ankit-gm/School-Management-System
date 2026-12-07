import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  ACTIONS,
  ERROR_CODES,
  RESOURCES,
  SCOPES,
  type CreateFeeStructureInput,
  type CreateInvoiceInput,
  type CreateRazorpayOrderInput,
  type RecordManualPaymentInput,
  type Scope,
  type VerifyRazorpayCheckoutInput,
} from '@sms/shared';
import { randomUUID } from 'crypto';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { AuditService } from '../audit/audit.service';
import { FeeReceiptPdfService } from './fee-receipt-pdf.service';
import { FeesRepository } from './fees.repository';
import { RazorpayService } from './razorpay.service';

export interface FeesRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

@Injectable()
export class FeesService {
  constructor(
    private readonly feesRepo: FeesRepository,
    private readonly razorpay: RazorpayService,
    private readonly receiptPdf: FeeReceiptPdfService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
  ) {}

  listFeeStructures() {
    return this.feesRepo.listFeeStructures();
  }

  async createFeeStructure(
    actor: AuthenticatedUser,
    input: CreateFeeStructureInput,
    meta: FeesRequestMeta,
  ) {
    const created = await this.feesRepo.createFeeStructure(input);
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'FEE_STRUCTURE_CREATED',
      resource: RESOURCES.FEE_STRUCTURES,
      resourceId: created.id,
      status: 'SUCCESS',
      ...meta,
    });
    return created;
  }

  async createInvoice(actor: AuthenticatedUser, input: CreateInvoiceInput, meta: FeesRequestMeta) {
    const feeStructure = await this.feesRepo.findFeeStructureWithItems(input.feeStructureId);
    if (!feeStructure) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Active fee structure not found',
      });
    }

    const selectedOptional = new Set(input.optionalItemIds ?? []);
    const lineItems = feeStructure.items
      .filter((item) => !item.isOptional || selectedOptional.has(item.id))
      .map((item) => ({ description: item.name, amount: Number(item.amount) }));

    if (lineItems.length === 0) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Invoice must contain at least one fee line item',
      });
    }

    const subtotal = Number(lineItems.reduce((sum, l) => sum + l.amount, 0).toFixed(2));
    if (input.discountAmount > subtotal) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Discount cannot exceed invoice subtotal',
      });
    }

    const totalAmount = Number((subtotal - input.discountAmount).toFixed(2));
    const invoiceNumber = `INV-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;

    const invoice = await this.feesRepo.createInvoice(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      {
        invoiceNumber,
        studentId: input.studentId,
        academicYearId: feeStructure.academicYearId,
        feeStructureId: feeStructure.id,
        dueDate: new Date(`${input.dueDate}T00:00:00.000Z`),
        subtotal,
        discountAmount: input.discountAmount,
        totalAmount,
        lineItems,
      },
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'INVOICE_CREATED',
      resource: RESOURCES.INVOICES_PAYMENTS,
      resourceId: invoice.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { invoiceNumber, totalAmount },
    });

    return invoice;
  }

  async listInvoices(actor: AuthenticatedUser) {
    const scope = this.resolveScope(actor, ACTIONS.READ);
    const scopeWhere = this.buildInvoiceScopeWhere(actor, scope);
    return this.feesRepo.listInvoices(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      scopeWhere,
    );
  }

  async createRazorpayOrder(
    actor: AuthenticatedUser,
    invoiceId: string,
    input: CreateRazorpayOrderInput,
    meta: FeesRequestMeta,
  ) {
    const scope = this.resolveScope(actor, ACTIONS.CREATE);
    const scopeWhere = this.buildInvoiceScopeWhere(actor, scope);
    const invoice = await this.feesRepo.findInvoiceById(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      invoiceId,
      scopeWhere,
    );
    if (!invoice) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Invoice not found' });
    }

    // Idempotency: return existing payment/order if same idempotencyKey was already processed
    const existingPayment = await this.feesRepo.findPaymentByIdempotencyKey(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input.idempotencyKey,
    );
    if (existingPayment) {
      if (existingPayment.invoiceId !== invoiceId) {
        throw new BadRequestException({
          code: ERROR_CODES.CONFLICT,
          message: 'Idempotency key already used for a different invoice',
        });
      }
      return {
        paymentId: existingPayment.id,
        orderId: existingPayment.razorpayOrderId,
        amountPaise: Math.round(Number(existingPayment.amount) * 100),
        currency: 'INR',
        mode: 'test' as const,
        idempotentReplay: true,
      };
    }

    if (invoice.status === 'VOID' || invoice.status === 'PAID') {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Invoice is already ${invoice.status}`,
      });
    }

    // Server-computed due amount (never trusts client amounts)
    const remainingDue = Number((Number(invoice.totalAmount) - Number(invoice.paidAmount)).toFixed(2));
    if (remainingDue <= 0) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'No remaining balance due on invoice',
      });
    }
    const amountPaise = Math.round(remainingDue * 100);

    const order = await this.razorpay.createTestOrder(amountPaise, invoice.invoiceNumber, {
      invoiceId: invoice.id,
      studentId: invoice.studentId,
    });

    const payment = await this.feesRepo.createPendingRazorpayPayment(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      {
        invoiceId: invoice.id,
        amount: remainingDue,
        razorpayOrderId: order.orderId,
        idempotencyKey: input.idempotencyKey,
        recordedById: actor.userId,
      },
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'RAZORPAY_ORDER_CREATED',
      resource: RESOURCES.INVOICES_PAYMENTS,
      resourceId: payment.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { invoiceId, orderId: order.orderId, amountPaise },
    });

    return {
      paymentId: payment.id,
      orderId: order.orderId,
      amountPaise: order.amountPaise,
      currency: order.currency,
      keyId: order.keyId,
      mode: order.mode,
      idempotentReplay: false,
    };
  }

  verifyCheckoutSignature(input: VerifyRazorpayCheckoutInput) {
    const valid = this.razorpay.verifyCheckoutSignature(
      input.razorpayOrderId,
      input.razorpayPaymentId,
      input.razorpaySignature,
    );
    if (!valid) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid Razorpay checkout signature',
      });
    }
    return { verified: true, message: 'Checkout signature valid; awaiting webhook settlement' };
  }

  async handleRazorpayWebhook(
    rawBody: Buffer,
    signatureHeader: string | undefined,
    eventIdHeader: string | undefined,
    meta: FeesRequestMeta,
  ) {
    if (!this.razorpay.verifyWebhookSignature(rawBody, signatureHeader)) {
      await this.audit.log({
        action: 'RAZORPAY_WEBHOOK_INVALID_SIGNATURE',
        resource: RESOURCES.INVOICES_PAYMENTS,
        status: 'DENIED',
        ...meta,
      });
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: 'Invalid Razorpay webhook signature',
      });
    }

    const payload = JSON.parse(rawBody.toString('utf8')) as {
      event?: string;
      payload?: {
        payment?: {
          entity?: {
            id?: string;
            order_id?: string;
            amount?: number;
          };
        };
      };
    };

    const eventType = payload.event ?? 'unknown';
    const paymentEntity = payload.payload?.payment?.entity;
    const payloadHash = this.crypto.sha256(rawBody.toString('utf8'));
    const eventId =
      eventIdHeader?.trim() ||
      (paymentEntity?.id ? `${eventType}:${paymentEntity.id}` : `hash:${payloadHash}`);

    if (eventType !== 'payment.captured' || !paymentEntity?.order_id || !paymentEntity.id) {
      return { status: 'IGNORED', eventType };
    }

    const receiptNumber = `RCPT-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const result = await this.feesRepo.processRazorpayCaptureWebhook({
      eventId,
      eventType,
      payloadHash,
      razorpayOrderId: paymentEntity.order_id,
      razorpayPaymentId: paymentEntity.id,
      amountPaise: Number(paymentEntity.amount ?? 0),
      receiptNumber,
    });

    if (result.status === 'AMOUNT_MISMATCH') {
      await this.audit.log({
        action: 'RAZORPAY_WEBHOOK_AMOUNT_MISMATCH',
        resource: RESOURCES.INVOICES_PAYMENTS,
        resourceId: result.paymentId,
        status: 'DENIED',
        ...meta,
        metadata: { expectedPaise: result.expectedPaise, receivedPaise: result.receivedPaise },
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Webhook payment amount does not match server-computed order amount',
      });
    }

    if (result.status === 'CAPTURED') {
      await this.audit.log({
        action: 'FEE_PAYMENT_CAPTURED',
        resource: RESOURCES.INVOICES_PAYMENTS,
        resourceId: result.payment.id,
        status: 'SUCCESS',
        ...meta,
        metadata: {
          invoiceId: result.invoiceId,
          receiptNumber: result.payment.receipt?.receiptNumber,
          razorpayPaymentId: paymentEntity.id,
        },
      });
    }

    return result;
  }

  async recordManualPayment(
    actor: AuthenticatedUser,
    invoiceId: string,
    input: RecordManualPaymentInput,
    meta: FeesRequestMeta,
  ) {
    const existing = await this.feesRepo.findPaymentByIdempotencyKey(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input.idempotencyKey,
    );
    if (existing) {
      return existing;
    }

    const invoice = await this.feesRepo.findInvoiceById(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      invoiceId,
      {},
    );
    if (!invoice) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Invoice not found' });
    }

    const remaining = Number(invoice.totalAmount) - Number(invoice.paidAmount);
    if (input.amount > remaining) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Payment amount (${input.amount}) exceeds remaining balance (${remaining})`,
      });
    }

    const receiptNumber = `RCPT-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const payment = await this.feesRepo.recordSucceededManualPayment(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      {
        invoiceId,
        amount: input.amount,
        method: input.method,
        transactionRef: input.transactionRef,
        idempotencyKey: input.idempotencyKey,
        recordedById: actor.userId,
        receiptNumber,
      },
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'MANUAL_FEE_PAYMENT_RECORDED',
      resource: RESOURCES.INVOICES_PAYMENTS,
      resourceId: payment.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { invoiceId, amount: input.amount, method: input.method, receiptNumber },
    });

    return payment;
  }

  async generateReceiptPdf(actor: AuthenticatedUser, receiptId: string) {
    const receipt = await this.feesRepo.findReceiptDetail(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      receiptId,
    );
    if (!receipt) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Receipt not found' });
    }

    const s = receipt.payment.invoice.student;
    const buffer = await this.receiptPdf.generatePdf({
      schoolName: 'School Management System',
      receiptNumber: receipt.receiptNumber,
      invoiceNumber: receipt.payment.invoice.invoiceNumber,
      studentName: `${s.firstName} ${s.lastName}`,
      admissionNumber: s.admissionNumber,
      amount: Number(receipt.payment.amount),
      currency: receipt.payment.currency,
      method: receipt.payment.method,
      transactionRef: receipt.payment.transactionRef,
      issuedAt: receipt.issuedAt,
    });

    return { fileName: `${receipt.receiptNumber}.pdf`, buffer };
  }

  private resolveScope(actor: AuthenticatedUser, action: string): Scope {
    const matching = actor.permissions.filter(
      (p) => p.resource === RESOURCES.INVOICES_PAYMENTS && p.action === action,
    );
    if (matching.length === 0) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: `Missing permission invoices_payments:${action}`,
      });
    }
    if (matching.some((m) => m.scope === SCOPES.ALL)) return SCOPES.ALL;
    if (matching.some((m) => m.scope === SCOPES.OWN_CHILDREN)) return SCOPES.OWN_CHILDREN;
    return SCOPES.OWN;
  }

  private buildInvoiceScopeWhere(actor: AuthenticatedUser, scope: Scope): Prisma.InvoiceWhereInput {
    switch (scope) {
      case SCOPES.ALL:
        return {};
      case SCOPES.OWN_CHILDREN:
        return {
          student: {
            guardians: { some: { deletedAt: null, guardian: { userId: actor.userId } } },
          },
        };
      case SCOPES.OWN:
      case SCOPES.OWN_CLASSES:
        return { student: { userId: actor.userId } };
    }
  }
}
