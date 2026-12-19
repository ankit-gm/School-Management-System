import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  ACTIONS,
  admissionUploadSchema,
  convertApplicationSchema,
  createApplicationSchema,
  enquiryStatusEnum,
  otpRequestSchema,
  otpVerifySchema,
  paginationQuerySchema,
  publicEnquirySchema,
  publicStatusLookupSchema,
  RESOURCES,
  reviewApplicationSchema,
  submitApplicationGovIdSchema,
  type AdmissionUploadInput,
  type ConvertApplicationInput,
  type CreateApplicationInput,
  type OtpRequestInput,
  type OtpVerifyInput,
  type PaginationQuery,
  type PublicEnquiryInput,
  type PublicStatusLookupInput,
  type ReviewApplicationInput,
  type SubmitApplicationGovIdInput,
} from '@sms/shared';
import type { Request } from 'express';
import { z } from 'zod';
import {
  CheckPolicies,
  CurrentUser,
  Public,
  SkipCsrf,
  SkipPolicyCheck,
  type AuthenticatedUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AdmissionsService } from './admissions.service';

const updateEnquiryStatusSchema = z.object({ status: enquiryStatusEnum });

@ApiTags('Admissions')
@Controller('admissions')
export class AdmissionsController {
  constructor(private readonly admissionsService: AdmissionsService) {}

  @Get('public/captcha')
  @Public()
  @SkipPolicyCheck()
  @Throttle({ default: { limit: process.env['NODE_ENV'] === 'test' ? 200 : 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Generate short-lived CAPTCHA challenge via pluggable provider' })
  getCaptcha() {
    return this.admissionsService.generateCaptchaChallenge();
  }

  @Post('public/otp/request')
  @Public()
  @SkipPolicyCheck()
  @SkipCsrf()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: process.env['NODE_ENV'] === 'test' ? 20 : 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Request guardian phone/email OTP before DPDP consent submission' })
  requestConsentOtp(
    @Body(new ZodValidationPipe(otpRequestSchema)) body: OtpRequestInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.admissionsService.requestConsentOtp(body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('public/otp/verify')
  @Public()
  @SkipPolicyCheck()
  @SkipCsrf()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: process.env['NODE_ENV'] === 'test' ? 30 : 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Verify guardian OTP and mint single-use consent verification token' })
  verifyConsentOtp(
    @Body(new ZodValidationPipe(otpVerifySchema)) body: OtpVerifyInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.admissionsService.verifyConsentOtp(body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('public/enquiry')
  @Public()
  @SkipPolicyCheck()
  @SkipCsrf()
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: process.env['NODE_ENV'] === 'test' ? 10 : 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Submit public admission enquiry (CAPTCHA + OTP-verified consent + rate limit)' })
  submitPublicEnquiry(
    @Body(new ZodValidationPipe(publicEnquirySchema)) body: PublicEnquiryInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.admissionsService.submitPublicEnquiry(body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('public/status')
  @Public()
  @SkipPolicyCheck()
  @SkipCsrf()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: process.env['NODE_ENV'] === 'test' ? 20 : 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Non-enumerable admission enquiry status lookup using reference + second factor' })
  lookupPublicStatus(
    @Body(new ZodValidationPipe(publicStatusLookupSchema)) body: PublicStatusLookupInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.admissionsService.lookupPublicStatus(body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('enquiries')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List admission enquiries (Admissions/Principal/Coordinator/Accountant)' })
  listEnquiries(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery,
  ) {
    return this.admissionsService.listEnquiries(actor, query);
  }

  @Patch('enquiries/:id/status')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.UPDATE })
  @ApiOperation({ summary: 'Update enquiry workflow status' })
  updateEnquiryStatus(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateEnquiryStatusSchema))
    body: { status: 'NEW' | 'CONTACTED' | 'CONVERTED' | 'CLOSED' },
    @Req() req: Request & { requestId?: string },
  ) {
    return this.admissionsService.updateEnquiryStatus(actor, id, body.status, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('applications')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List admission applications' })
  listApplications(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery,
  ) {
    return this.admissionsService.listApplications(actor, query);
  }

  @Post('applications')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Create deduplicated admission application with consent metadata' })
  createApplication(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createApplicationSchema)) body: CreateApplicationInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.admissionsService.createApplication(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('applications/:id/gov-id')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.UPDATE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Collect government ID post-shortlist (SHORTLISTED or APPROVED only)' })
  submitGovId(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(submitApplicationGovIdSchema)) body: SubmitApplicationGovIdInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.admissionsService.submitApplicationGovId(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('applications/:id/documents')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.CREATE })
  @ApiOperation({
    summary: 'Upload admission document with magic-byte, malware scan, metadata strip, and cap enforcement',
  })
  uploadDocument(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(admissionUploadSchema)) body: AdmissionUploadInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.admissionsService.uploadApplicationDocument(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('applications/:id/documents/:docId/download')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Get expiring signed attachment URL for an admission document' })
  downloadDocument(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('docId', ParseUUIDPipe) docId: string,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.admissionsService.getDocumentDownloadUrl(actor, id, docId, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('applications/:id/review')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.MANAGE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Review, shortlist, approve (Principal only), or reject an application' })
  reviewApplication(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(reviewApplicationSchema)) body: ReviewApplicationInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.admissionsService.reviewApplication(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('applications/:id/convert')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.MANAGE })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Transactionally convert approved application into enrolled Student + Guardian' })
  convertApplication(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(convertApplicationSchema)) body: ConvertApplicationInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.admissionsService.convertApplication(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }
}
