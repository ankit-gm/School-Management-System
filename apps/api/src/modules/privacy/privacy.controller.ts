import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ACTIONS,
  createDsarSchema,
  executeDsarSchema,
  RESOURCES,
  runRetentionSchema,
  verifyDsarIdentitySchema,
  withdrawConsentSchema,
  type CreateDsarInput,
  type ExecuteDsarInput,
  type RunRetentionInput,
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
  listDsar(@CurrentUser() actor: AuthenticatedUser) {
    return this.privacyService.listDsarRequests(actor);
  }

  @Post('dsar')
  @CheckPolicies({ resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Create DSAR export or erasure request (self or linked children)' })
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

  @Post('dsar/:id/execute')
  @CheckPolicies({ resource: RESOURCES.PRIVACY_DSAR, action: ACTIONS.MANAGE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Execute verified DSAR export (expiring attachment URL) or erasure (anonymization + statutory retention exceptions)',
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
  @ApiOperation({ summary: 'Get expiring signed attachment URL for a completed DSAR export' })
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
  listConsents(@CurrentUser() actor: AuthenticatedUser) {
    return this.privacyService.listConsents(actor);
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
  @ApiOperation({ summary: 'Run scheduled retention cleanup manually (with dryRun support)' })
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
