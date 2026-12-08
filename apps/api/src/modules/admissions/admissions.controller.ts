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
  publicEnquirySchema,
  RESOURCES,
  reviewApplicationSchema,
  type AdmissionUploadInput,
  type ConvertApplicationInput,
  type CreateApplicationInput,
  type PublicEnquiryInput,
  type ReviewApplicationInput,
} from '@sms/shared';
import type { Request } from 'express';
import { z } from 'zod';
import {
  CheckPolicies,
  CurrentUser,
  Public,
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
  @ApiOperation({ summary: 'Generate short-lived CAPTCHA challenge for public enquiry form' })
  getCaptcha() {
    return this.admissionsService.generateCaptchaChallenge();
  }

  @Post('public/enquiry')
  @Public()
  @SkipPolicyCheck()
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: process.env['NODE_ENV'] === 'test' ? 10 : 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Submit public admission enquiry (CAPTCHA + DPDP consent + rate-limited)' })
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

  @Get('enquiries')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List admission enquiries (Admissions/Principal/Coordinator/Accountant)' })
  listEnquiries(@CurrentUser() actor: AuthenticatedUser) {
    return this.admissionsService.listEnquiries(actor);
  }

  @Patch('enquiries/:id/status')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.UPDATE })
  @ApiOperation({ summary: 'Update enquiry workflow status' })
  updateEnquiryStatus(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateEnquiryStatusSchema)) body: { status: 'NEW' | 'CONTACTED' | 'CONVERTED' | 'CLOSED' },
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
  listApplications(@CurrentUser() actor: AuthenticatedUser) {
    return this.admissionsService.listApplications(actor);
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

  @Post('applications/:id/documents')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Upload admission document with MIME, size, and magic-byte validation' })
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

  @Post('applications/:id/review')
  @CheckPolicies({ resource: RESOURCES.ADMISSIONS, action: ACTIONS.MANAGE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Review, approve, or reject an admission application' })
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
