import {
  Body,
  CanActivate,
  Controller,
  Delete,
  ExecutionContext,
  ForbiddenException,
  Get,
  Injectable,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ACTIONS,
  contentEntityTypeEnum,
  emergencyPublishNoticeSchema,
  finalizePublicMediaSchema,
  paginationQuerySchema,
  presignPublicMediaSchema,
  publishContentSchema,
  rejectContentSchema,
  RESOURCES,
  rollbackContentSchema,
  ROLE_CODES,
  submitContentSchema,
  upsertDownloadSchema,
  upsertEventSchema,
  upsertGalleryAlbumSchema,
  upsertGalleryItemSchema,
  upsertJobPostingSchema,
  upsertNewsSchema,
  upsertNoticeSchema,
  upsertPageSchema,
  upsertSiteSettingsSchema,
  upsertStaffDirectorySchema,
  upsertTestimonialSchema,
  type ContentEntityTypeValue,
  type EmergencyPublishNoticeInput,
  type FinalizePublicMediaInput,
  type PaginationQuery,
  type PresignPublicMediaInput,
  type PublishContentInput,
  type RejectContentInput,
  type RollbackContentInput,
  type SubmitContentInput,
  type UpsertDownloadInput,
  type UpsertEventInput,
  type UpsertGalleryAlbumInput,
  type UpsertGalleryItemInput,
  type UpsertJobPostingInput,
  type UpsertNewsInput,
  type UpsertNoticeInput,
  type UpsertPageInput,
  type UpsertSiteSettingsInput,
  type UpsertStaffDirectoryInput,
  type UpsertTestimonialInput,
} from '@sms/shared';
import type { Request } from 'express';
import { z } from 'zod';
import {
  CheckPolicies,
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ContentService } from './content.service';

@Injectable()
class PrincipalOnlyEmergencyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    if (!req.user?.roleCodes?.includes(ROLE_CODES.PRINCIPAL)) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Emergency public notice publication is restricted strictly to Principal',
      });
    }
    return true;
  }
}

const unpublishBodySchema = z.object({
  reason: z.string().trim().min(3).max(300).default('Unpublished by authorized staff'),
});

@ApiTags('Public Website CMS')
@Controller('content')
export class ContentController {
  constructor(private readonly service: ContentService) {}

  private meta(req: Request & { requestId?: string }) {
    return {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
      requestId: req.requestId,
    };
  }

  // Media upload pipeline
  @Get('media')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.READ })
  @ApiOperation({ summary: 'List public media assets and scan status' })
  listMedia(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query: PaginationQuery,
  ) {
    return this.service.listMedia(actor, query);
  }

  @Post('media/presign')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Presign private S3 upload URL for public image/PDF media' })
  presignMedia(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(presignPublicMediaSchema)) body: PresignPublicMediaInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.presignMedia(actor, body, this.meta(req));
  }

  @Post('media/:id/finalize')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.CREATE })
  @ApiOperation({ summary: 'Run magic-byte, ClamAV, EXIF/PDF strip, and responsive variants on uploaded media' })
  finalizeMedia(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(finalizePublicMediaSchema)) body: FinalizePublicMediaInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.finalizeMedia(actor, id, body, this.meta(req));
  }

  // Site settings
  @Put('site-settings')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.UPDATE })
  @ApiOperation({ summary: 'Create or update draft site settings' })
  upsertSiteSettings(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertSiteSettingsSchema)) body: UpsertSiteSettingsInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.upsertSiteSettings(actor, body, this.meta(req));
  }

  // Typed creation / update endpoints
  @Post('pages')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.CREATE })
  createPage(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertPageSchema)) body: UpsertPageInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.savePage(actor, body, this.meta(req));
  }

  @Put('pages/:id')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.UPDATE })
  updatePage(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(upsertPageSchema)) body: UpsertPageInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.savePage(actor, body, this.meta(req), id);
  }

  @Post('news')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.CREATE })
  createNews(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertNewsSchema)) body: UpsertNewsInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveNews(actor, body, this.meta(req));
  }

  @Put('news/:id')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.UPDATE })
  updateNews(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(upsertNewsSchema)) body: UpsertNewsInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveNews(actor, body, this.meta(req), id);
  }

  @Post('events')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.CREATE })
  createEvent(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertEventSchema)) body: UpsertEventInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveEvent(actor, body, this.meta(req));
  }

  @Put('events/:id')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.UPDATE })
  updateEvent(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(upsertEventSchema)) body: UpsertEventInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveEvent(actor, body, this.meta(req), id);
  }

  @Post('notices')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.CREATE })
  createNotice(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertNoticeSchema)) body: UpsertNoticeInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveNotice(actor, body, this.meta(req));
  }

  @Put('notices/:id')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.UPDATE })
  updateNotice(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(upsertNoticeSchema)) body: UpsertNoticeInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveNotice(actor, body, this.meta(req), id);
  }

  @Post('notices/:id/emergency-publish')
  @UseGuards(PrincipalOnlyEmergencyGuard)
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.PUBLISH })
  @ApiOperation({ summary: 'Principal-only emergency notice publication with mandatory reason and audit' })
  emergencyPublishNotice(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(emergencyPublishNoticeSchema)) body: EmergencyPublishNoticeInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.emergencyPublishNotice(actor, id, body, this.meta(req));
  }

  @Post('gallery/albums')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.CREATE })
  createGalleryAlbum(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertGalleryAlbumSchema)) body: UpsertGalleryAlbumInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveGalleryAlbum(actor, body, this.meta(req));
  }

  @Put('gallery/albums/:id')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.UPDATE })
  updateGalleryAlbum(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(upsertGalleryAlbumSchema)) body: UpsertGalleryAlbumInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveGalleryAlbum(actor, body, this.meta(req), id);
  }

  @Post('gallery/items')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.CREATE })
  createGalleryItem(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertGalleryItemSchema)) body: UpsertGalleryItemInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveGalleryItem(actor, body, this.meta(req));
  }

  @Put('gallery/items/:id')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.UPDATE })
  updateGalleryItem(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(upsertGalleryItemSchema)) body: UpsertGalleryItemInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveGalleryItem(actor, body, this.meta(req), id);
  }

  @Post('downloads')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.CREATE })
  createDownload(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertDownloadSchema)) body: UpsertDownloadInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveDownload(actor, body, this.meta(req));
  }

  @Put('downloads/:id')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.UPDATE })
  updateDownload(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(upsertDownloadSchema)) body: UpsertDownloadInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveDownload(actor, body, this.meta(req), id);
  }

  @Post('staff-directory')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.CREATE })
  createStaffDirectory(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertStaffDirectorySchema)) body: UpsertStaffDirectoryInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveStaffDirectory(actor, body, this.meta(req));
  }

  @Put('staff-directory/:id')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.UPDATE })
  updateStaffDirectory(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(upsertStaffDirectorySchema)) body: UpsertStaffDirectoryInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveStaffDirectory(actor, body, this.meta(req), id);
  }

  @Post('testimonials')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.CREATE })
  createTestimonial(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertTestimonialSchema)) body: UpsertTestimonialInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveTestimonial(actor, body, this.meta(req));
  }

  @Put('testimonials/:id')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.UPDATE })
  updateTestimonial(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(upsertTestimonialSchema)) body: UpsertTestimonialInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveTestimonial(actor, body, this.meta(req), id);
  }

  @Post('job-postings')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.CREATE })
  createJobPosting(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(new ZodValidationPipe(upsertJobPostingSchema)) body: UpsertJobPostingInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveJobPosting(actor, body, this.meta(req));
  }

  @Put('job-postings/:id')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.UPDATE })
  updateJobPosting(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(upsertJobPostingSchema)) body: UpsertJobPostingInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.saveJobPosting(actor, body, this.meta(req), id);
  }

  // Generic workflow, listing, versioning, and rollback endpoints (must be registered after static paths)
  @Get('entities/:entityType')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.READ })
  listEntities(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('entityType', new ZodValidationPipe(contentEntityTypeEnum)) entityType: ContentEntityTypeValue,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query: PaginationQuery,
  ) {
    return this.service.listEntities(actor, entityType, query);
  }

  @Get('entities/:entityType/:id')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.READ })
  getEntity(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('entityType', new ZodValidationPipe(contentEntityTypeEnum)) entityType: ContentEntityTypeValue,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.getEntity(actor, entityType, id);
  }

  @Get('entities/:entityType/:id/versions')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.READ })
  listVersions(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('entityType', new ZodValidationPipe(contentEntityTypeEnum)) entityType: ContentEntityTypeValue,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodValidationPipe(paginationQuerySchema)) query: PaginationQuery,
  ) {
    return this.service.listVersions(actor, entityType, id, query);
  }

  @Post('entities/:entityType/:id/submit')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.UPDATE })
  submitForReview(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('entityType', new ZodValidationPipe(contentEntityTypeEnum)) entityType: ContentEntityTypeValue,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(submitContentSchema)) body: SubmitContentInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.submitForReview(actor, entityType, id, body, this.meta(req));
  }

  @Post('entities/:entityType/:id/reject')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.PUBLISH })
  rejectSubmission(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('entityType', new ZodValidationPipe(contentEntityTypeEnum)) entityType: ContentEntityTypeValue,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(rejectContentSchema)) body: RejectContentInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.rejectSubmission(actor, entityType, id, body, this.meta(req));
  }

  @Post('entities/:entityType/:id/publish')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.PUBLISH })
  publishEntity(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('entityType', new ZodValidationPipe(contentEntityTypeEnum)) entityType: ContentEntityTypeValue,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(publishContentSchema)) body: PublishContentInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.publishEntity(actor, entityType, id, body, this.meta(req));
  }

  @Post('entities/:entityType/:id/unpublish')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.PUBLISH })
  unpublishEntity(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('entityType', new ZodValidationPipe(contentEntityTypeEnum)) entityType: ContentEntityTypeValue,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(unpublishBodySchema)) body: { reason: string },
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.unpublishEntity(actor, entityType, id, body.reason, this.meta(req));
  }

  @Post('entities/:entityType/:id/rollback')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.PUBLISH })
  rollbackEntity(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('entityType', new ZodValidationPipe(contentEntityTypeEnum)) entityType: ContentEntityTypeValue,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(rollbackContentSchema)) body: RollbackContentInput,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.rollbackEntity(actor, entityType, id, body, this.meta(req));
  }

  @Delete('entities/:entityType/:id')
  @CheckPolicies({ resource: RESOURCES.CONTENT, action: ACTIONS.DELETE })
  softDeleteEntity(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('entityType', new ZodValidationPipe(contentEntityTypeEnum)) entityType: ContentEntityTypeValue,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request & { requestId?: string },
  ) {
    return this.service.softDeleteEntity(actor, entityType, id, this.meta(req));
  }
}
