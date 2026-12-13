import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  ACTIONS,
  createDsarSchema,
  executeDsarSchema,
  paginationQuerySchema,
  RESOURCES,
  runRetentionSchema,
  setStudentLegalHoldSchema,
  verifyDsarIdentitySchema,
  withdrawConsentSchema,
  type CreateDsarInput,
  type ExecuteDsarInput,
  type PaginationQuery,
  type RunRetentionInput,
  type SetStudentLegalHoldInput,
  type VerifyDsarIdentityInput,
  type WithdrawConsentInput,
} from '@sms/shared';
import type { Request } from 'express';
import {
  CheckPolicies,
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PrivacyService } from './privacy.service';

@ApiTags('Privacy & DPDP')
@Controller('privacy')
export class PrivacyController {
  constructor(private readonly privacyService: PrivacyService) {}

  @Get('dsar')
  @CheckPolicies({ resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List DSAR export/erasure requests visible in caller scope' })
  listDsar(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery,
  ) {
    return this.privacyService.listDsarRequests(actor, query);
  }

  @Post('dsar')
  @CheckPolicies({ resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.CREATE })
  @Throttle({ default: { limit: process.env['NODE_ENV'] === 'test' ? 30 : 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Create DSAR export or erasure request (rate-limited, self or linked children)' })
  createDsar(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createDsarSchema)) body: CreateDsarInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.privacyService.createDsarRequest(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('dsar/:id/verify-identity')
  @CheckPolicies({ resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.CREATE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Re-verify identity via password or TOTP before DSAR execution' })
  verifyIdentity(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(verifyDsarIdentitySchema)) body: VerifyDsarIdentityInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.privacyService.verifyDsarIdentity(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('students/:studentId/legal-hold')
  @CheckPolicies({ resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.MANAGE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set or clear a legal hold blocking student DPDP erasure' })
  setLegalHold(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('studentId', ParseUUIDPipe) studentId: string,
    @Body(new ZodValidationPipe(setStudentLegalHoldSchema)) body: SetStudentLegalHoldInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.privacyService.setStudentLegalHold(actor, studentId, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('dsar/:id/execute')
  @CheckPolicies({ resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.MANAGE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Execute DSAR export, initiate erasure grace period (APPROVE_ERASURE), or complete dual-approved erasure (COMPLETE)',
  })
  executeDsar(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(executeDsarSchema)) body: ExecuteDsarInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.privacyService.executeDsar(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('dsar/:id/export-download')
  @CheckPolicies({ resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Single-use expiring signed export download for completed DSAR' })
  getExportDownloadUrl(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.privacyService.getExportDownloadUrl(actor, id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('consents')
  @CheckPolicies({ resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List DPDP parental consents in caller scope' })
  listConsents(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query?: PaginationQuery,
  ) {
    return this.privacyService.listConsents(actor, query);
  }

  @Post('consents/withdraw')
  @CheckPolicies({ resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.CREATE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Withdraw parental consent for a purpose (Parent/Guardian or Admin)' })
  withdrawConsent(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(withdrawConsentSchema)) body: WithdrawConsentInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.privacyService.withdrawConsent(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('retention/run')
  @CheckPolicies({ resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.MANAGE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Run retention job (defaults dryRun=true; deletion requires confirmExecution=true and records approver)',
  })
  runRetention(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(runRetentionSchema)) body: RunRetentionInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.privacyService.runRetention(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }
}
