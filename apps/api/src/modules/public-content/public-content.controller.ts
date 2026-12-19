import {
  Controller,
  Get,
  HttpStatus,
  Param,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  publicEventsQuerySchema,
  publicListQuerySchema,
  publicLocaleEnum,
  publicMediaVariantEnum,
  publicSearchQuerySchema,
  type PublicEventsQuery,
  type PublicListQuery,
  type PublicMediaVariant,
  type PublicSearchQuery,
} from '@sms/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public, SkipPolicyCheck } from '../../common/decorators/auth.decorators';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PublicContentService, type CachedPayload } from './public-content.service';

const slugParamSchema = z.string().trim().min(2).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const localeQuerySchema = z.object({
  locale: publicLocaleEnum.default('en'),
});

@ApiTags('Public Content')
@Controller('public-content')
@Public()
@SkipPolicyCheck()
@Throttle({ public: { ttl: 60_000, limit: process.env['NODE_ENV'] === 'test' ? 1000 : 90 } })
export class PublicContentController {
  constructor(private readonly service: PublicContentService) {}

  private sendCachedJson<T>(
    req: Request,
    res: Response,
    payload: CachedPayload<T>,
    cacheControl = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
  ) {
    res.removeHeader('Set-Cookie');
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('ETag', payload.etag);
    res.setHeader('Vary', 'Accept-Language, Accept-Encoding');
    if (req.headers['if-none-match'] === payload.etag) {
      res.status(HttpStatus.NOT_MODIFIED).end();
      return;
    }
    res.status(HttpStatus.OK).json(payload.data);
  }

  @Get('site-settings')
  @ApiOperation({ summary: 'Get published bilingual site settings (allowlisted DTO)' })
  async getSiteSettings(
    @Query(new ZodValidationPipe(localeQuerySchema)) query: { locale: 'en' | 'hi' },
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.getSiteSettings(query.locale);
    this.sendCachedJson(req, res, payload);
  }

  @Get('pages/:slug')
  @ApiOperation({ summary: 'Get published CMS page by slug' })
  async getPage(
    @Param('slug', new ZodValidationPipe(slugParamSchema)) slug: string,
    @Query(new ZodValidationPipe(localeQuerySchema)) query: { locale: 'en' | 'hi' },
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.getPageBySlug(slug, query.locale);
    this.sendCachedJson(req, res, payload);
  }

  @Get('news')
  @ApiOperation({ summary: 'List published news articles (paginated, allowlisted)' })
  async listNews(
    @Query(new ZodValidationPipe(publicListQuerySchema)) query: PublicListQuery,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.listNews(query);
    this.sendCachedJson(req, res, payload);
  }

  @Get('news/:slug')
  @ApiOperation({ summary: 'Get published news article detail by slug' })
  async getNewsBySlug(
    @Param('slug', new ZodValidationPipe(slugParamSchema)) slug: string,
    @Query(new ZodValidationPipe(localeQuerySchema)) query: { locale: 'en' | 'hi' },
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.getNewsBySlug(slug, query.locale);
    this.sendCachedJson(req, res, payload);
  }

  @Get('events')
  @ApiOperation({ summary: 'List published calendar events' })
  async listEvents(
    @Query(new ZodValidationPipe(publicEventsQuerySchema)) query: PublicEventsQuery,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.listEvents(query);
    this.sendCachedJson(req, res, payload);
  }

  @Get('notices')
  @ApiOperation({ summary: 'List published public notices and circulars' })
  async listNotices(
    @Query(new ZodValidationPipe(publicListQuerySchema)) query: PublicListQuery,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.listNotices(query);
    this.sendCachedJson(
      req,
      res,
      payload,
      'public, max-age=30, s-maxage=120, stale-while-revalidate=300',
    );
  }

  @Get('gallery/albums')
  @ApiOperation({ summary: 'List published gallery albums' })
  async listGalleryAlbums(
    @Query(new ZodValidationPipe(publicListQuerySchema)) query: PublicListQuery,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.listGalleryAlbums(query);
    this.sendCachedJson(req, res, payload);
  }

  @Get('gallery/albums/:slug')
  @ApiOperation({ summary: 'Get published gallery album and consent-cleared items' })
  async getGalleryAlbum(
    @Param('slug', new ZodValidationPipe(slugParamSchema)) slug: string,
    @Query(new ZodValidationPipe(localeQuerySchema)) query: { locale: 'en' | 'hi' },
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.getGalleryAlbumBySlug(slug, query.locale);
    this.sendCachedJson(
      req,
      res,
      payload,
      'public, max-age=30, s-maxage=60, must-revalidate',
    );
  }

  @Get('downloads')
  @ApiOperation({ summary: 'List published public downloads (prospectus, calendar, disclosures)' })
  async listDownloads(
    @Query(new ZodValidationPipe(publicListQuerySchema)) query: PublicListQuery,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.listDownloads(query);
    this.sendCachedJson(req, res, payload);
  }

  @Get('downloads/:slug/file')
  @ApiOperation({ summary: 'Stream sanitized PDF download for published asset' })
  async downloadFile(
    @Param('slug', new ZodValidationPipe(slugParamSchema)) slug: string,
    @Res() res: Response,
  ) {
    const file = await this.service.getDownloadFile(slug);
    res.removeHeader('Set-Cookie');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=900');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.status(HttpStatus.OK).send(file.buffer);
  }

  @Get('staff-directory')
  @ApiOperation({ summary: 'List consented public staff directory entries (official contacts only)' })
  async listStaffDirectory(
    @Query(new ZodValidationPipe(publicListQuerySchema)) query: PublicListQuery,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.listStaffDirectory(query);
    this.sendCachedJson(
      req,
      res,
      payload,
      'public, max-age=120, s-maxage=600, stale-while-revalidate=600',
    );
  }

  @Get('testimonials')
  @ApiOperation({ summary: 'List published consented testimonials' })
  async listTestimonials(
    @Query(new ZodValidationPipe(publicListQuerySchema)) query: PublicListQuery,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.listTestimonials(query);
    this.sendCachedJson(
      req,
      res,
      payload,
      'public, max-age=120, s-maxage=600, stale-while-revalidate=600',
    );
  }

  @Get('careers')
  @ApiOperation({ summary: 'List published open job postings' })
  async listCareers(
    @Query(new ZodValidationPipe(publicListQuerySchema)) query: PublicListQuery,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.listCareers(query);
    this.sendCachedJson(req, res, payload);
  }

  @Get('search')
  @ApiOperation({ summary: 'Full-text search strictly over published public content' })
  async search(
    @Query(new ZodValidationPipe(publicSearchQuerySchema)) query: PublicSearchQuery,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const payload = await this.service.search(query);
    this.sendCachedJson(req, res, payload, 'public, max-age=30, s-maxage=60');
  }

  @Get('media/:publicKey/:variant')
  @ApiOperation({ summary: 'Serve EXIF-stripped responsive public media variant' })
  async getMediaVariant(
    @Param(
      'publicKey',
      new ZodValidationPipe(z.string().trim().min(3).max(80).regex(/^[a-z0-9][a-z0-9_-]*$/)),
    )
    publicKey: string,
    @Param('variant', new ZodValidationPipe(publicMediaVariantEnum)) variant: PublicMediaVariant,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const media = await this.service.getMediaVariant(publicKey, variant);
    const cacheControl = media.containsIdentifiableMinor
      ? 'public, max-age=30, s-maxage=60, must-revalidate'
      : 'public, max-age=3600, s-maxage=86400';

    res.removeHeader('Set-Cookie');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Type', media.mimeType);
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('ETag', media.etag);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (req.headers['if-none-match'] === media.etag) {
      res.status(HttpStatus.NOT_MODIFIED).end();
      return;
    }
    res.status(HttpStatus.OK).send(media.buffer);
  }
}
