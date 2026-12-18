import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ACTIONS,
  ERROR_CODES,
  RESOURCES,
  SCOPES,
  type CreateFeeAdjustmentInput,
  type CreateFeeStructureInput,
  type CreateInvoiceInput,
  type CreateRazorpayOrderInput,
  type DecideFeeAdjustmentInput,
  type PaginationQuery,
  type RecordManualPaymentInput,
  type ResolveReconciliationExceptionInput,
  type Scope,
  type VerifyRazorpayCheckoutInput,
  type VoidInvoiceInput,
} from '@sms/shared';
import type { Queue } from 'bullmq';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { CryptoService } from '../../common/crypto/crypto.service';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { FeeReceiptPdfService } from './fee-receipt-pdf.service';
import { FeesRepository } from './fees.repository';
import { RazorpayService } from './razorpay.service';

const razorpayWebhookAllowlistSchema = z
  .object({
    event: z.string().min(1),
    payload: z
      .object({
        payment: z
          .object({
            entity: z
              .object({
                id: z.string().optional(),
                order_id: z.string().optional(),
                amount: z.number().optional(),
                error_description: z.string().max(240).optional(),
              })
              .strip(),
          })
          .strip()
          .optional(),
        order: z
          .object({
            entity: z.object({ id: z.string().optional() }).strip(),
          })
          .strip()
          .optional(),
        refund: z
          .object({
            entity: z
              .object({
                id: z.string().optional(),
                payment_id: z.string().optional(),
                amount: z.number().optional(),
              })
              .strip(),
          })
          .strip()
          .optional(),
      })
      .strip()
      .optional(),
  })
  .strip();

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
    private readonly settings: SettingsService,
    @InjectQueue('notifications') private readonly notificationsQueue: Queue,
  ) {}

  listFeeStructures(query?: Partial<PaginationQuery>) {
    return query ? this.feesRepo.listFeeStructures(query) : this.feesRepo.listFeeStructures();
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

  async listInvoices(actor: AuthenticatedUser, query?: Partial<PaginationQuery>) {
    const scope = this.resolveScope(actor, ACTIONS.READ);
    const scopeWhere = this.buildInvoiceScopeWhere(actor, scope);
    return query
      ? this.feesRepo.listInvoices({ userId: actor.userId, roleCodes: actor.roleCodes }, scopeWhere, query)
      : this.feesRepo.listInvoices({ userId: actor.userId, roleCodes: actor.roleCodes }, scopeWhere);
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

    const expiresAt = new Date(Date.now() + 30 * 60_000);
    let payment: Awaited<ReturnType<FeesRepository['createPendingRazorpayPayment']>>;
    try {
      payment = await this.feesRepo.createPendingRazorpayPayment(
        { userId: actor.userId, roleCodes: actor.roleCodes },
        {
          invoiceId: invoice.id,
          amount: remainingDue,
          razorpayOrderId: order.orderId,
          idempotencyKey: input.idempotencyKey,
          expiresAt,
          recordedById: actor.userId,
        },
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const replayed = await this.feesRepo.findPaymentByIdempotencyKey(
          { userId: actor.userId, roleCodes: actor.roleCodes },
          input.idempotencyKey,
        );
        if (replayed) {
          if (replayed.invoiceId !== invoiceId) {
            throw new BadRequestException({
              code: ERROR_CODES.CONFLICT,
              message: 'Idempotency key already used for a different invoice',
            });
          }
          return {
            paymentId: replayed.id,
            orderId: replayed.razorpayOrderId,
            amountPaise: Math.round(Number(replayed.amount) * 100),
            currency: 'INR',
            mode: 'test' as const,
            idempotentReplay: true,
          };
        }
      }
      throw err;
    }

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
      expiresAt,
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

    const parsedJson = JSON.parse(rawBody.toString('utf8')) as unknown;
    const parsedAllowlist = razorpayWebhookAllowlistSchema.safeParse(parsedJson);
    if (!parsedAllowlist.success) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Malformed Razorpay webhook payload',
      });
    }
    const payload = parsedAllowlist.data;

    const eventType = payload.event;
    const paymentEntity = payload.payload?.payment?.entity;
    const orderEntity = payload.payload?.order?.entity;
    const refundEntity = payload.payload?.refund?.entity;

    const payloadHash = this.crypto.sha256(rawBody.toString('utf8'));
    const eventId =
      eventIdHeader?.trim() ||
      (refundEntity?.id
        ? `${eventType}:${refundEntity.id}`
        : paymentEntity?.id
          ? `${eventType}:${paymentEntity.id}`
          : orderEntity?.id
            ? `${eventType}:${orderEntity.id}`
            : `hash:${payloadHash}`);

    const resolvedOrderId = paymentEntity?.order_id ?? orderEntity?.id;
    const resolvedPaymentId = refundEntity?.payment_id ?? paymentEntity?.id;
    const resolvedAmountPaise = refundEntity?.amount ?? paymentEntity?.amount;

    const supported = new Set([
      'payment.captured',
      'order.paid',
      'payment.failed',
      'order.expired',
      'refund.processed',
    ]);
    if (!supported.has(eventType)) {
      return { status: 'IGNORED', eventType };
    }

    const result = await this.feesRepo.processWebhookEventAtomic({
      eventId,
      eventType,
      payloadHash,
      razorpayOrderId: resolvedOrderId,
      razorpayPaymentId: resolvedPaymentId,
      amountPaise: resolvedAmountPaise,
      failureReason: paymentEntity?.error_description,
    });

    if (result.status === 'RECONCILIATION_EXCEPTION') {
      await this.notificationsQueue
        .add('reconciliation-exception-alert', {
          exceptionId: result.exceptionId,
          eventType,
          orderId: resolvedOrderId,
        })
        .catch(() => undefined);
    }

    if (result.status === 'CAPTURED' || result.status === 'RECONCILIATION_EXCEPTION') {
      await this.audit.log({
        action:
          result.status === 'RECONCILIATION_EXCEPTION'
            ? 'FEE_RECONCILIATION_EXCEPTION'
            : 'FEE_PAYMENT_CAPTURED',
        resource: RESOURCES.INVOICES_PAYMENTS,
        resourceId: 'payment' in result && result.payment ? result.payment.id : result.exceptionId,
        status: 'SUCCESS',
        ...meta,
        metadata: {
          eventType,
          eventId,
          ...('exceptionId' in result ? { exceptionId: result.exceptionId } : {}),
        },
      });
    } else if (result.status === 'REFUND_PROCESSED') {
      await this.audit.log({
        action: 'FEE_REFUND_PROCESSED',
        resource: RESOURCES.INVOICES_PAYMENTS,
        resourceId: result.creditNote.id,
        status: 'SUCCESS',
        ...meta,
        metadata: { creditNoteNumber: result.creditNote.creditNoteNumber, invoiceId: result.invoiceId },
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
    if (existing) return existing;

    const invoice = await this.feesRepo.findInvoiceById(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      invoiceId,
      {},
    );
    if (!invoice) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Invoice not found' });
    }
    if (invoice.status === 'VOID') {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Cannot record payment against a void invoice',
      });
    }

    const remaining = Number(invoice.totalAmount) - Number(invoice.paidAmount);
    if (input.amount > remaining) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: `Payment amount (${input.amount}) exceeds remaining balance (${remaining})`,
      });
    }

    const payment = await this.feesRepo.recordSucceededManualPayment(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      {
        invoiceId,
        amount: input.amount,
        method: input.method,
        transactionRef: input.transactionRef,
        idempotencyKey: input.idempotencyKey,
        recordedById: actor.userId,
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
      metadata: {
        invoiceId,
        amount: input.amount,
        method: input.method,
        receiptNumber: payment.receipt?.receiptNumber,
      },
    });

    return payment;
  }

  async voidInvoice(
    actor: AuthenticatedUser,
    invoiceId: string,
    input: VoidInvoiceInput,
    meta: FeesRequestMeta,
  ) {
    const invoice = await this.feesRepo.findInvoiceById(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      invoiceId,
      {},
    );
    if (!invoice) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Invoice not found' });
    }
    if (Number(invoice.paidAmount) > 0) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Cannot void an invoice with captured payments; issue a refund/credit note instead',
      });
    }

    const updated = await this.feesRepo.voidInvoice(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      invoiceId,
      input.reason,
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'INVOICE_VOIDED',
      resource: RESOURCES.INVOICES_PAYMENTS,
      resourceId: invoiceId,
      status: 'SUCCESS',
      ...meta,
      metadata: { reason: input.reason },
    });

    return updated;
  }

  async createAdjustment(
    actor: AuthenticatedUser,
    input: CreateFeeAdjustmentInput,
    meta: FeesRequestMeta,
    options?: { forceMakerChecker?: boolean },
  ) {
    const invoice = await this.feesRepo.findInvoiceById(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input.invoiceId,
      {},
    );
    if (!invoice) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Invoice not found' });
    }

    const { amountInr: threshold } = await this.settings.getMakerCheckerThreshold({
      userId: actor.userId,
      roleCodes: actor.roleCodes,
    });
    const autoApprove = !options?.forceMakerChecker && input.amount <= threshold;
    const outcome = await this.feesRepo.createAdjustmentRequest(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      input,
      autoApprove,
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: outcome.applied ? 'FEE_ADJUSTMENT_APPLIED' : 'FEE_ADJUSTMENT_REQUESTED',
      resource: RESOURCES.INVOICES_PAYMENTS,
      resourceId: outcome.request.id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        type: input.type,
        amount: input.amount,
        reason: input.reason,
        threshold,
        ...(outcome.applied && outcome.creditNote
          ? { creditNoteNumber: outcome.creditNote.creditNoteNumber }
          : {}),
      },
    });

    return outcome;
  }

  async decideAdjustment(
    actor: AuthenticatedUser,
    requestId: string,
    input: DecideFeeAdjustmentInput,
    meta: FeesRequestMeta,
  ) {
    const existing = await this.feesRepo.findAdjustmentRequest(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      requestId,
    );
    if (!existing) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Adjustment request not found',
      });
    }
    if (existing.status !== 'PENDING') {
      throw new BadRequestException({
        code: ERROR_CODES.CONFLICT,
        message: `Adjustment request is already ${existing.status}`,
      });
    }

    // Maker-Checker separation of duties: maker cannot self-approve
    if (existing.requestedById === actor.userId) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'MAKER_CHECKER_SELF_APPROVAL_BLOCKED',
        resource: RESOURCES.INVOICES_PAYMENTS,
        resourceId: requestId,
        status: 'DENIED',
        ...meta,
      });
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN,
        message: 'Maker cannot approve or reject their own adjustment request',
      });
    }

    const result = await this.feesRepo.decideAdjustmentRequest(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      requestId,
      input.decision,
      input.decisionNotes,
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action:
        input.decision === 'APPROVE' ? 'FEE_ADJUSTMENT_APPROVED' : 'FEE_ADJUSTMENT_REJECTED',
      resource: RESOURCES.INVOICES_PAYMENTS,
      resourceId: requestId,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        decision: input.decision,
        decisionNotes: input.decisionNotes,
        ...(result?.creditNote
          ? { creditNoteNumber: result.creditNote.creditNoteNumber }
          : {}),
      },
    });

    return result;
  }

  listReconciliationExceptions(
    actor: AuthenticatedUser,
    status?: 'OPEN' | 'RESOLVED',
    query?: Partial<PaginationQuery>,
  ) {
    return query
      ? this.feesRepo.listReconciliationExceptions(
          { userId: actor.userId, roleCodes: actor.roleCodes },
          status,
          query,
        )
      : this.feesRepo.listReconciliationExceptions(
          { userId: actor.userId, roleCodes: actor.roleCodes },
          status,
        );
  }

  async resolveReconciliationException(
    actor: AuthenticatedUser,
    id: string,
    input: ResolveReconciliationExceptionInput,
    meta: FeesRequestMeta,
  ) {
    const resolved = await this.feesRepo.resolveReconciliationException(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      id,
      input.resolutionNotes,
    );
    if (!resolved) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Reconciliation exception not found',
      });
    }
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'RECONCILIATION_EXCEPTION_RESOLVED',
      resource: RESOURCES.INVOICES_PAYMENTS,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { resolutionNotes: input.resolutionNotes },
    });
    return resolved;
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
        if (actor.childStudentIds) {
          return { studentId: { in: actor.childStudentIds } };
        }
        if (actor.guardianId) {
          return {
            student: {
              guardians: { some: { deletedAt: null, guardianId: actor.guardianId } },
            },
          };
        }
        return {
          student: {
            guardians: { some: { deletedAt: null, guardian: { userId: actor.userId } } },
          },
        };
      case SCOPES.OWN:
      case SCOPES.OWN_CLASSES:
        return actor.studentId
          ? { studentId: actor.studentId }
          : { student: { userId: actor.userId } };
    }
  }
}
