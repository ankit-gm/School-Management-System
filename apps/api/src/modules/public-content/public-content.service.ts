import { Injectable, NotFoundException } from '@nestjs/common';
import {
  ERROR_CODES,
  type PublicEventsQuery,
  type PublicListQuery,
  type PublicMediaVariant,
  type PublicSearchQuery,
} from '@sms/shared';
import { createHash } from 'crypto';
import { RedisService } from '../../common/redis/redis.service';
import { StorageService } from '../../common/storage/storage.service';
import { PUBLIC_CONTENT_CACHE_VERSION_KEY } from './public-content-purge.service';
import { PublicContentRepository } from './public-content.repository';

export interface CachedPayload<T> {
  data: T;
  etag: string;
}

@Injectable()
export class PublicContentService {
  constructor(
    private readonly repo: PublicContentRepository,
    private readonly redis: RedisService,
    private readonly storage: StorageService,
  ) {}

  private computeEtag(payload: unknown): string {
    const hash = createHash('sha256')
      .update(JSON.stringify(payload))
      .digest('base64url')
      .slice(0, 24);
    return `"${hash}"`;
  }

  private async getCacheVersion(): Promise<string> {
    try {
      const v = await this.redis.getClient().get(PUBLIC_CONTENT_CACHE_VERSION_KEY);
      return v ?? '0';
    } catch {
      return '0';
    }
  }

  private async cached<T>(
    cacheKeySuffix: string,
    ttlSeconds: number,
    loader: () => Promise<T>,
  ): Promise<CachedPayload<T>> {
    const version = await this.getCacheVersion();
    const key = `public-content:v${version}:${cacheKeySuffix}`;
    const client = this.redis.getClient();

    try {
      const hit = await client.get(key);
      if (hit) {
        return JSON.parse(hit) as CachedPayload<T>;
      }
    } catch {
      // Fall back directly to DB if Redis cache read fails
    }

    const data = await loader();
    const wrapped: CachedPayload<T> = {
      data,
      etag: this.computeEtag(data),
    };

    try {
      await client.set(key, JSON.stringify(wrapped), 'EX', ttlSeconds);
    } catch {
      // Non-fatal cache write error
    }

    return wrapped;
  }

  async getSiteSettings(locale: 'en' | 'hi') {
    const res = await this.cached(`site-settings:${locale}`, 60, () =>
      this.repo.getSiteSettings(locale),
    );
    if (!res.data) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Published site settings not found',
      });
    }
    return res;
  }

  async getPageBySlug(slug: string, locale: 'en' | 'hi') {
    const res = await this.cached(`page:${slug}:${locale}`, 60, () =>
      this.repo.getPageBySlug(slug, locale),
    );
    if (!res.data) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Page not found',
      });
    }
    return res;
  }

  listNews(query: PublicListQuery) {
    const key = `news:list:${query.locale}:${query.page}:${query.limit}:${query.category ?? ''}`;
    return this.cached(key, 60, () => this.repo.listNews(query));
  }

  async getNewsBySlug(slug: string, locale: 'en' | 'hi') {
    const res = await this.cached(`news:detail:${slug}:${locale}`, 60, () =>
      this.repo.getNewsBySlug(slug, locale),
    );
    if (!res.data) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'News article not found',
      });
    }
    return res;
  }

  listEvents(query: PublicEventsQuery) {
    const key = `events:${query.locale}:${query.page}:${query.limit}:${query.category ?? ''}:${query.from ?? ''}:${query.to ?? ''}`;
    return this.cached(key, 60, () => this.repo.listEvents(query));
  }

  listNotices(query: PublicListQuery) {
    const key = `notices:${query.locale}:${query.page}:${query.limit}:${query.category ?? ''}`;
    return this.cached(key, 30, () => this.repo.listNotices(query));
  }

  listGalleryAlbums(query: PublicListQuery) {
    const key = `gallery:albums:${query.locale}:${query.page}:${query.limit}`;
    return this.cached(key, 60, () => this.repo.listGalleryAlbums(query));
  }

  async getGalleryAlbumBySlug(slug: string, locale: 'en' | 'hi') {
    const res = await this.cached(`gallery:album:${slug}:${locale}`, 60, () =>
      this.repo.getGalleryAlbumBySlug(slug, locale),
    );
    if (!res.data) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Gallery album not found',
      });
    }
    return res;
  }

  listDownloads(query: PublicListQuery) {
    const key = `downloads:${query.locale}:${query.page}:${query.limit}:${query.category ?? ''}`;
    return this.cached(key, 60, () => this.repo.listDownloads(query));
  }

  async getDownloadFile(slug: string): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
    const asset = await this.repo.findDownloadAsset(slug);
    if (!asset) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Published download not found',
      });
    }
    const buffer = await this.storage.getObjectBuffer(asset.objectKey);
    const safeSlug = slug.replace(/[^\w-]/g, '_');
    return {
      buffer,
      mimeType: asset.mimeType,
      fileName: `${safeSlug}.pdf`,
    };
  }

  listStaffDirectory(query: PublicListQuery) {
    const key = `staff:${query.locale}:${query.page}:${query.limit}`;
    return this.cached(key, 120, () => this.repo.listStaffDirectory(query));
  }

  listTestimonials(query: PublicListQuery) {
    const key = `testimonials:${query.locale}:${query.page}:${query.limit}`;
    return this.cached(key, 120, () => this.repo.listTestimonials(query));
  }

  listCareers(query: PublicListQuery) {
    const key = `careers:${query.locale}:${query.page}:${query.limit}`;
    return this.cached(key, 60, () => this.repo.listCareers(query));
  }

  search(query: PublicSearchQuery) {
    const key = `search:${query.locale}:${query.limit}:${createHash('sha256').update(query.q.toLowerCase()).digest('hex').slice(0, 16)}`;
    return this.cached(key, 30, () => this.repo.searchPublished(query));
  }

  async getMediaVariant(
    publicKey: string,
    variant: PublicMediaVariant,
  ): Promise<{
    buffer: Buffer;
    mimeType: string;
    containsIdentifiableMinor: boolean;
    etag: string;
  }> {
    const asset = await this.repo.findPublicMediaByKey(publicKey);
    if (!asset || asset.assetKind !== 'IMAGE') {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Public media asset not found',
      });
    }
    const variants = (asset.variantsJson ?? {}) as Record<
      string,
      { objectKey?: string; mimeType?: string }
    >;
    const selected = variants[variant];
    if (!selected?.objectKey) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: 'Requested media variant not found',
      });
    }
    const buffer = await this.storage.getObjectBuffer(selected.objectKey);
    return {
      buffer,
      mimeType: selected.mimeType ?? (variant.endsWith('.webp') ? 'image/webp' : 'image/jpeg'),
      containsIdentifiableMinor: asset.containsIdentifiableMinor,
      etag: this.computeEtag(`${publicKey}:${variant}:${buffer.length}`),
    };
  }
}
