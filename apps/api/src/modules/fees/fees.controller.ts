import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  ACTIONS,
  createFeeAdjustmentSchema,
  createFeeStructureSchema,
  createInvoiceSchema,
  createRazorpayOrderSchema,
  decideFeeAdjustmentSchema,
  ERROR_CODES,
  paginationQuerySchema,
  recordManualPaymentSchema,
  resolveReconciliationExceptionSchema,
  RESOURCES,
  verifyRazorpayCheckoutSchema,
  voidInvoiceSchema,
  type CreateFeeAdjustmentInput,
  type CreateFeeStructureInput,
  type CreateInvoiceInput,
  type CreateRazorpayOrderInput,
  type DecideFeeAdjustmentInput,
  type PaginationQuery,
  type RecordManualPaymentInput,
  type ResolveReconciliationExceptionInput,
  type VerifyRazorpayCheckoutInput,
  type VoidInvoiceInput,
} from '@sms/shared';
import type { Request, Response } from 'express';
import {
  CheckPolicies,
  CurrentUser,
  Public,
  SkipCsrf,
  SkipPolicyCheck,
  type AuthenticatedUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { z } from 'zod';
import { FeesReconciliationService } from './fees-reconciliation.service';
import { FeesService } from './fees.service';

const listReconciliationQuerySchema = paginationQuerySchema.extend({
  status: z.enum(['OPEN', 'RESOLVED']).optional(),
});

@ApiTags('Fees & Razorpay')
@Controller('fees')
export class FeesController {
  constructor(
    private readonly feesService: FeesService,
    private readonly reconciliationService: FeesReconciliationService,
  ) {}

  @Get('structures')
  @CheckPolicies({ resource: RESOURCES.FEE_STRUCTURES, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List active fee structures' })
  listFeeStructures(@Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery) {
    return this.feesService.listFeeStructures(query);
  }

  @Post('structures')
  @CheckPolicies({ resource: RESOURCES.FEE_STRUCTURES, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Create a fee structure with line items (Accountant)' })
  createFeeStructure(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createFeeStructureSchema)) body: CreateFeeStructureInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.feesService.createFeeStructure(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('invoices')
  @CheckPolicies({ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List fee invoices within caller RBAC/RLS scope' })
  listInvoices(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery,
  ) {
    return this.feesService.listInvoices(actor, query);
  }

  @Post('invoices')
  @CheckPolicies(
    { resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.CREATE },
    { resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.MANAGE },
  )
  @ApiOperation({ summary: 'Issue a fee invoice with server-computed totals (Accountant)' })
  createInvoice(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createInvoiceSchema)) body: CreateInvoiceInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.feesService.createInvoice(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('invoices/:id/void')
  @CheckPolicies({ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.MANAGE })
  @ApiOperation({ summary: 'Void an unpaid invoice with mandatory audit-logged reason' })
  voidInvoice(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) invoiceId: string,
    @Body(new ZodValidationPipe(voidInvoiceSchema)) body: VoidInvoiceInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.feesService.voidInvoice(actor, invoiceId, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('invoices/:id/razorpay-order')
  @CheckPolicies({ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.CREATE })
  @Throttle({ default: { limit: process.env['NODE_ENV'] === 'test' ? 200 : 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Rate-limited Razorpay test-mode order creation with server-computed balance',
  })
  createRazorpayOrder(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) invoiceId: string,
    @Body(new ZodValidationPipe(createRazorpayOrderSchema)) body: CreateRazorpayOrderInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.feesService.createRazorpayOrder(actor, invoiceId, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('razorpay/verify-checkout')
  @CheckPolicies({ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.CREATE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify Razorpay checkout HMAC signature before webhook settlement' })
  verifyCheckout(
    @Body(new ZodValidationPipe(verifyRazorpayCheckoutSchema)) body: VerifyRazorpayCheckoutInput,
  ) {
    return this.feesService.verifyCheckoutSignature(body);
  }

  @Post('webhooks/razorpay')
  @Public()
  @SkipPolicyCheck()
  @SkipCsrf()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Razorpay webhook receiver: HMAC verification, atomic unique-constraint idempotency, partial/overpayment/refund/expiry',
  })
  handleRazorpayWebhook(
    @Req() req: RawBodyRequest<Request> & { requestId?: string },
    @Headers('x-razorpay-signature') signature: string | undefined,
    @Headers('x-razorpay-event-id') eventId: string | undefined,
  ) {
    if (!req.rawBody) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Raw request body is required for webhook signature verification',
      });
    }
    return this.feesService.handleRazorpayWebhook(req.rawBody, signature, eventId, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('invoices/:id/payments/manual')
  @CheckPolicies({ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.MANAGE })
  @ApiOperation({ summary: 'Record cash/UPI/card/bank transfer payment (Accountant)' })
  recordManualPayment(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) invoiceId: string,
    @Body(new ZodValidationPipe(recordManualPaymentSchema)) body: RecordManualPaymentInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.feesService.recordManualPayment(actor, invoiceId, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('adjustments')
  @CheckPolicies({ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.MANAGE })
  @ApiOperation({ summary: 'Request or auto-apply waiver, concession, or refund (Maker)' })
  createAdjustment(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createFeeAdjustmentSchema)) body: CreateFeeAdjustmentInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.feesService.createAdjustment(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('adjustments/:id/decide')
  @CheckPolicies({ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.APPROVE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve or reject pending fee adjustment (Checker != Maker)' })
  decideAdjustment(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(decideFeeAdjustmentSchema)) body: DecideFeeAdjustmentInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.feesService.decideAdjustment(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('reconciliation-exceptions')
  @CheckPolicies({ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.APPROVE })
  @ApiOperation({ summary: 'List fee reconciliation exceptions (filterable by status)' })
  listReconciliationExceptions(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(listReconciliationQuerySchema))
    query?: z.infer<typeof listReconciliationQuerySchema>,
  ) {
    return this.feesService.listReconciliationExceptions(actor, query?.status, query);
  }

  @Post('reconciliation-exceptions/:id/resolve')
  @CheckPolicies({ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.MANAGE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve a reconciliation exception with mandatory audit-logged notes' })
  resolveReconciliationException(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(resolveReconciliationExceptionSchema))
    body: ResolveReconciliationExceptionInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.feesService.resolveReconciliationException(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('reconciliation/run')
  @CheckPolicies({ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.MANAGE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Trigger Razorpay pending order reconciliation & expiry sweep' })
  runReconciliation() {
    return this.reconciliationService.reconcilePendingPayments();
  }

  @Get('receipts/:receiptId/pdf')
  @CheckPolicies({ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Download PDF receipt for a completed fee payment' })
  async downloadReceipt(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('receiptId', ParseUUIDPipe) receiptId: string,
    @Res() res: Response,
  ) {
    const { fileName, buffer } = await this.feesService.generateReceiptPdf(actor, receiptId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  }
}
