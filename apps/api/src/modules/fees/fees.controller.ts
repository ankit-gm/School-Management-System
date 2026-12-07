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
  Req,
  Res,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ACTIONS,
  createFeeStructureSchema,
  createInvoiceSchema,
  createRazorpayOrderSchema,
  ERROR_CODES,
  recordManualPaymentSchema,
  RESOURCES,
  verifyRazorpayCheckoutSchema,
  type CreateFeeStructureInput,
  type CreateInvoiceInput,
  type CreateRazorpayOrderInput,
  type RecordManualPaymentInput,
  type VerifyRazorpayCheckoutInput,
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
import { FeesService } from './fees.service';

@ApiTags('Fees & Razorpay')
@Controller('fees')
export class FeesController {
  constructor(private readonly feesService: FeesService) {}

  @Get('structures')
  @CheckPolicies({ resource: RESOURCES.FEE_STRUCTURES, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List active fee structures' })
  listFeeStructures() {
    return this.feesService.listFeeStructures();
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
  listInvoices(@CurrentUser() actor: AuthenticatedUser) {
    return this.feesService.listInvoices(actor);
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

  @Post('invoices/:id/razorpay-order')
  @CheckPolicies({ resource: RESOURCES.INVOICES_PAYMENTS, action: ACTIONS.CREATE })
  @ApiOperation({
    summary: 'Create idempotent Razorpay test-mode order using server-computed remaining balance',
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
  @ApiOperation({ summary: 'Razorpay webhook receiver with raw-body HMAC-SHA256 verification & idempotency' })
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
