import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ACTIONS,
  RESOURCES,
  updateMakerCheckerThresholdSchema,
  type UpdateMakerCheckerThresholdInput,
} from '@sms/shared';
import type { Request } from 'express';
import { CheckPolicies, CurrentUser, type AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { SettingsService } from './settings.service';

@ApiTags('School Settings')
@Controller('settings')
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get('maker-checker-threshold')
  @CheckPolicies({ resource: RESOURCES.SCHOOL_SETTINGS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'Get DB-configured maker-checker approval threshold (INR)' })
  getMakerCheckerThreshold(@CurrentUser() actor: AuthenticatedUser) {
    return this.settingsService.getMakerCheckerThreshold({
      userId: actor.userId,
      roleCodes: actor.roleCodes,
    });
  }

  @Put('maker-checker-threshold')
  @CheckPolicies({ resource: RESOURCES.SCHOOL_SETTINGS, action: ACTIONS.UPDATE })
  @ApiOperation({
    summary: 'Update maker-checker approval threshold (Super Admin / Principal only, audit-logged)',
  })
  updateMakerCheckerThreshold(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(updateMakerCheckerThresholdSchema))
    body: UpdateMakerCheckerThresholdInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.settingsService.updateMakerCheckerThreshold(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }
}
