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
import {
  ACTIONS,
  approveAnnouncementSchema,
  createAnnouncementSchema,
  RESOURCES,
  sendParentMessageSchema,
  type ApproveAnnouncementInput,
  type CreateAnnouncementInput,
  type SendParentMessageInput,
} from '@sms/shared';
import type { Request } from 'express';
import {
  CheckPolicies,
  CurrentUser,
  SkipPolicyCheck,
  type AuthenticatedUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { CommunicationsService } from './communications.service';

@ApiTags('Communications & Notifications')
@Controller('communications')
export class CommunicationsController {
  constructor(private readonly commService: CommunicationsService) {}

  @Get('announcements')
  @CheckPolicies({ resource: RESOURCES.ANNOUNCEMENTS, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List announcements visible within caller RLS & scope' })
  listAnnouncements(@CurrentUser() actor: AuthenticatedUser) {
    return this.commService.listAnnouncements(actor);
  }

  @Post('announcements')
  @CheckPolicies({ resource: RESOURCES.ANNOUNCEMENTS, action: ACTIONS.CREATE })
  @ApiOperation({
    summary:
      'Create announcement (school-wide broadcasts require approval; teachers scoped strictly to OWN_CLASSES)',
  })
  createAnnouncement(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(createAnnouncementSchema)) body: CreateAnnouncementInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.commService.createAnnouncement(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('parent-message')
  @CheckPolicies({ resource: RESOURCES.ANNOUNCEMENTS, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Send class-scoped message strictly to parents of caller assigned class' })
  sendParentMessage(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(sendParentMessageSchema)) body: SendParentMessageInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.commService.sendTeacherParentMessage(actor, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Post('announcements/:id/approve')
  @CheckPolicies({ resource: RESOURCES.ANNOUNCEMENTS, action: ACTIONS.APPROVE })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve or reject a pending school-wide broadcast (Maker != Checker)' })
  approveBroadcast(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(approveAnnouncementSchema)) body: ApproveAnnouncementInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.commService.approveBroadcast(actor, id, body, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    });
  }

  @Get('notifications')
  @SkipPolicyCheck()
  @ApiOperation({ summary: 'List own in-app notifications' })
  listMyNotifications(@CurrentUser() actor: AuthenticatedUser) {
    return this.commService.listMyNotifications(actor);
  }

  @Patch('notifications/:id/read')
  @SkipPolicyCheck()
  @ApiOperation({ summary: 'Mark own notification as read' })
  markRead(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.commService.markRead(actor, id);
  }
}
