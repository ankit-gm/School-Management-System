import { Injectable } from '@nestjs/common';
import {
  resolvePaginationParams,
  sanitizeRichTextHtml,
  type PublicEventsQuery,
  type PublicListQuery,
  type PublicSearchQuery,
} from '@sms/shared';
import type { RlsActorContext } from '../../common/prisma/prisma.service';
import { PublicPrismaService } from '../../common/prisma/public-prisma.service';

const PUBLIC_CONTENT_ACTOR: RlsActorContext = {
  userId: '00000000-0000-0000-0000-000000000000',
  roleCodes: ['PUBLIC_CONTENT'],
};

function mediaUrl(publicKey: string | null | undefined, variant = '640w.webp'): string | null {
  return publicKey ? `/api/v1/public-content/media/${publicKey}/${variant}` : null;
}

@Injectable()
export class PublicContentRepository {
  constructor(private readonly publicPrisma: PublicPrismaService) {}

  async getSiteSettings(locale: 'en' | 'hi') {
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const row = await tx.publicSiteSetting.findFirst({
        where: { status: 'PUBLISHED', deletedAt: null },
        orderBy: { publishedAt: 'desc' },
        select: {
          schoolNameEn: true,
          schoolNameHi: true,
          taglineEn: true,
          taglineHi: true,
          boardAffiliationPlaceholder: true,
          udiseCodePlaceholder: true,
          addressEn: true,
          addressHi: true,
          officialPhone: true,
          officialEmail: true,
          admissionsEmail: true,
          grievanceOfficerName: true,
          grievanceOfficerEmail: true,
          grievanceOfficerPhone: true,
          mapLinkUrl: true,
          socialLinksJson: true,
          publishedAt: true,
          logoMedia: {
            select: {
              publicKey: true,
              altEn: true,
              altHi: true,
              isPubliclyServable: true,
            },
          },
        },
      });
      if (!row) return null;

      return {
        schoolName: locale === 'hi' ? row.schoolNameHi : row.schoolNameEn,
        schoolNameEn: row.schoolNameEn,
        schoolNameHi: row.schoolNameHi,
        tagline: locale === 'hi' ? row.taglineHi : row.taglineEn,
        taglineEn: row.taglineEn,
        taglineHi: row.taglineHi,
        boardAffiliation: row.boardAffiliationPlaceholder,
        udiseCode: row.udiseCodePlaceholder,
        address: locale === 'hi' ? row.addressHi : row.addressEn,
        addressEn: row.addressEn,
        addressHi: row.addressHi,
        officialPhone: row.officialPhone,
        officialEmail: row.officialEmail,
        admissionsEmail: row.admissionsEmail,
        grievanceOfficer: {
          name: row.grievanceOfficerName,
          email: row.grievanceOfficerEmail,
          phone: row.grievanceOfficerPhone,
        },
        mapLinkUrl: row.mapLinkUrl,
        socialLinks: row.socialLinksJson ?? {},
        logo:
          row.logoMedia?.isPubliclyServable
            ? {
                url: mediaUrl(row.logoMedia.publicKey, '320w.webp'),
                alt: locale === 'hi' ? row.logoMedia.altHi : row.logoMedia.altEn,
              }
            : null,
        publishedAt: row.publishedAt?.toISOString() ?? null,
      };
    });
  }

  async getPageBySlug(slug: string, locale: 'en' | 'hi') {
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const row = await tx.publicPage.findFirst({
        where: { slug, status: 'PUBLISHED', deletedAt: null },
        select: {
          slug: true,
          pageType: true,
          titleEn: true,
          titleHi: true,
          summaryEn: true,
          summaryHi: true,
          bodyEn: true,
          bodyHi: true,
          seoTitleEn: true,
          seoTitleHi: true,
          seoDescEn: true,
          seoDescHi: true,
          publishedAt: true,
        },
      });
      if (!row) return null;
      return {
        slug: row.slug,
        pageType: row.pageType,
        title: locale === 'hi' ? row.titleHi : row.titleEn,
        summary: locale === 'hi' ? row.summaryHi : row.summaryEn,
        bodyHtml: sanitizeRichTextHtml(locale === 'hi' ? row.bodyHi : row.bodyEn),
        seoTitle: (locale === 'hi' ? row.seoTitleHi : row.seoTitleEn) ?? (locale === 'hi' ? row.titleHi : row.titleEn),
        seoDescription: (locale === 'hi' ? row.seoDescHi : row.seoDescEn) ?? (locale === 'hi' ? row.summaryHi : row.summaryEn),
        publishedAt: row.publishedAt?.toISOString() ?? null,
      };
    });
  }

  async listNews(query: Partial<PublicListQuery>) {
    const locale = query.locale ?? 'en';
    const { take, skip, page } = resolvePaginationParams(query, 12, 24);
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const where = {
        status: 'PUBLISHED' as const,
        deletedAt: null,
        ...(query.category ? { category: query.category as never } : {}),
      };
      const [items, total] = await Promise.all([
        tx.publicNewsPost.findMany({
          where,
          orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
          skip,
          take,
          select: {
            slug: true,
            category: true,
            titleEn: true,
            titleHi: true,
            excerptEn: true,
            excerptHi: true,
            publishedAt: true,
            coverMedia: {
              select: {
                publicKey: true,
                altEn: true,
                altHi: true,
                isPubliclyServable: true,
              },
            },
          },
        }),
        tx.publicNewsPost.count({ where }),
      ]);
      return {
        items: items.map((r) => ({
          slug: r.slug,
          category: r.category,
          title: locale === 'hi' ? r.titleHi : r.titleEn,
          excerpt: locale === 'hi' ? r.excerptHi : r.excerptEn,
          publishedAt: r.publishedAt?.toISOString() ?? null,
          coverImage: r.coverMedia?.isPubliclyServable
            ? {
                url: mediaUrl(r.coverMedia.publicKey, '640w.webp'),
                alt: locale === 'hi' ? r.coverMedia.altHi : r.coverMedia.altEn,
              }
            : null,
        })),
        page,
        limit: take,
        total,
      };
    });
  }

  async getNewsBySlug(slug: string, locale: 'en' | 'hi') {
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const row = await tx.publicNewsPost.findFirst({
        where: { slug, status: 'PUBLISHED', deletedAt: null },
        select: {
          slug: true,
          category: true,
          titleEn: true,
          titleHi: true,
          excerptEn: true,
          excerptHi: true,
          bodyEn: true,
          bodyHi: true,
          publishedAt: true,
          coverMedia: {
            select: {
              publicKey: true,
              altEn: true,
              altHi: true,
              isPubliclyServable: true,
            },
          },
        },
      });
      if (!row) return null;
      return {
        slug: row.slug,
        category: row.category,
        title: locale === 'hi' ? row.titleHi : row.titleEn,
        excerpt: locale === 'hi' ? row.excerptHi : row.excerptEn,
        bodyHtml: sanitizeRichTextHtml(locale === 'hi' ? row.bodyHi : row.bodyEn),
        publishedAt: row.publishedAt?.toISOString() ?? null,
        coverImage: row.coverMedia?.isPubliclyServable
          ? {
              url: mediaUrl(row.coverMedia.publicKey, '1280w.webp'),
              ogUrl: mediaUrl(row.coverMedia.publicKey, 'og.jpg'),
              alt: locale === 'hi' ? row.coverMedia.altHi : row.coverMedia.altEn,
            }
          : null,
      };
    });
  }

  async listEvents(query: Partial<PublicEventsQuery>) {
    const locale = query.locale ?? 'en';
    const { take, skip, page } = resolvePaginationParams(query, 20, 50);
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const where = {
        status: 'PUBLISHED' as const,
        deletedAt: null,
        ...(query.category ? { category: query.category } : {}),
        ...(query.from || query.to
          ? {
              startsAt: {
                ...(query.from ? { gte: new Date(query.from) } : {}),
                ...(query.to ? { lte: new Date(query.to) } : {}),
              },
            }
          : {}),
      };
      const [items, total] = await Promise.all([
        tx.publicEvent.findMany({
          where,
          orderBy: { startsAt: 'asc' },
          skip,
          take,
          select: {
            slug: true,
            category: true,
            titleEn: true,
            titleHi: true,
            descriptionEn: true,
            descriptionHi: true,
            locationEn: true,
            locationHi: true,
            startsAt: true,
            endsAt: true,
            isAllDay: true,
          },
        }),
        tx.publicEvent.count({ where }),
      ]);
      return {
        items: items.map((r) => ({
          slug: r.slug,
          category: r.category,
          title: locale === 'hi' ? r.titleHi : r.titleEn,
          descriptionHtml: sanitizeRichTextHtml(locale === 'hi' ? r.descriptionHi : r.descriptionEn),
          location: locale === 'hi' ? r.locationHi : r.locationEn,
          startsAt: r.startsAt.toISOString(),
          endsAt: r.endsAt.toISOString(),
          isAllDay: r.isAllDay,
        })),
        page,
        limit: take,
        total,
      };
    });
  }

  async listNotices(query: Partial<PublicListQuery>) {
    const locale = query.locale ?? 'en';
    const { take, skip, page } = resolvePaginationParams(query, 20, 50);
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const where = {
        status: 'PUBLISHED' as const,
        deletedAt: null,
        ...(query.category ? { category: query.category as never } : {}),
      };
      const [items, total] = await Promise.all([
        tx.publicNotice.findMany({
          where,
          orderBy: [{ isEmergency: 'desc' }, { publishedAt: 'desc' }],
          skip,
          take,
          select: {
            slug: true,
            noticeNumber: true,
            category: true,
            titleEn: true,
            titleHi: true,
            bodyEn: true,
            bodyHi: true,
            isEmergency: true,
            publishedAt: true,
            attachmentDownload: {
              select: {
                slug: true,
                titleEn: true,
                titleHi: true,
                status: true,
                deletedAt: true,
              },
            },
          },
        }),
        tx.publicNotice.count({ where }),
      ]);
      return {
        items: items.map((r) => ({
          slug: r.slug,
          noticeNumber: r.noticeNumber,
          category: r.category,
          title: locale === 'hi' ? r.titleHi : r.titleEn,
          bodyHtml: sanitizeRichTextHtml(locale === 'hi' ? r.bodyHi : r.bodyEn),
          isEmergency: r.isEmergency,
          publishedAt: r.publishedAt?.toISOString() ?? null,
          attachment:
            r.attachmentDownload &&
            r.attachmentDownload.status === 'PUBLISHED' &&
            r.attachmentDownload.deletedAt === null
              ? {
                  slug: r.attachmentDownload.slug,
                  title:
                    locale === 'hi' ? r.attachmentDownload.titleHi : r.attachmentDownload.titleEn,
                  downloadUrl: `/api/v1/public-content/downloads/${r.attachmentDownload.slug}/file`,
                }
              : null,
        })),
        page,
        limit: take,
        total,
      };
    });
  }

  async listGalleryAlbums(query: Partial<PublicListQuery>) {
    const locale = query.locale ?? 'en';
    const { take, skip, page } = resolvePaginationParams(query, 12, 24);
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const where = { status: 'PUBLISHED' as const, deletedAt: null };
      const [items, total] = await Promise.all([
        tx.publicGalleryAlbum.findMany({
          where,
          orderBy: { eventDate: 'desc' },
          skip,
          take,
          select: {
            slug: true,
            titleEn: true,
            titleHi: true,
            descriptionEn: true,
            descriptionHi: true,
            eventDate: true,
            coverMedia: {
              select: { publicKey: true, altEn: true, altHi: true, isPubliclyServable: true },
            },
            _count: {
              select: {
                items: {
                  where: { status: 'PUBLISHED', deletedAt: null },
                },
              },
            },
          },
        }),
        tx.publicGalleryAlbum.count({ where }),
      ]);
      return {
        items: items.map((r) => ({
          slug: r.slug,
          title: locale === 'hi' ? r.titleHi : r.titleEn,
          description: locale === 'hi' ? r.descriptionHi : r.descriptionEn,
          eventDate: r.eventDate.toISOString().slice(0, 10),
          itemCount: r._count.items,
          coverImage: r.coverMedia?.isPubliclyServable
            ? {
                url: mediaUrl(r.coverMedia.publicKey, '640w.webp'),
                alt: locale === 'hi' ? r.coverMedia.altHi : r.coverMedia.altEn,
              }
            : null,
        })),
        page,
        limit: take,
        total,
      };
    });
  }

  async getGalleryAlbumBySlug(slug: string, locale: 'en' | 'hi') {
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const album = await tx.publicGalleryAlbum.findFirst({
        where: { slug, status: 'PUBLISHED', deletedAt: null },
        select: {
          slug: true,
          titleEn: true,
          titleHi: true,
          descriptionEn: true,
          descriptionHi: true,
          eventDate: true,
          items: {
            where: { status: 'PUBLISHED', deletedAt: null },
            orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
            take: 60,
            select: {
              captionEn: true,
              captionHi: true,
              subjectType: true,
              mediaAsset: {
                select: {
                  publicKey: true,
                  altEn: true,
                  altHi: true,
                  width: true,
                  height: true,
                  isPubliclyServable: true,
                },
              },
            },
          },
        },
      });
      if (!album) return null;
      return {
        slug: album.slug,
        title: locale === 'hi' ? album.titleHi : album.titleEn,
        description: locale === 'hi' ? album.descriptionHi : album.descriptionEn,
        eventDate: album.eventDate.toISOString().slice(0, 10),
        items: album.items
          .filter((item) => item.mediaAsset.isPubliclyServable)
          .map((item) => ({
            caption: locale === 'hi' ? item.captionHi : item.captionEn,
            subjectType: item.subjectType,
            alt: locale === 'hi' ? item.mediaAsset.altHi : item.mediaAsset.altEn,
            width: item.mediaAsset.width,
            height: item.mediaAsset.height,
            src320w: mediaUrl(item.mediaAsset.publicKey, '320w.webp'),
            src640w: mediaUrl(item.mediaAsset.publicKey, '640w.webp'),
            src1280w: mediaUrl(item.mediaAsset.publicKey, '1280w.webp'),
            fallbackUrl: mediaUrl(item.mediaAsset.publicKey, '640w.jpg'),
          })),
      };
    });
  }

  async listDownloads(query: Partial<PublicListQuery>) {
    const locale = query.locale ?? 'en';
    const { take, skip, page } = resolvePaginationParams(query, 20, 50);
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const where = {
        status: 'PUBLISHED' as const,
        deletedAt: null,
        ...(query.category ? { category: query.category as never } : {}),
      };
      const [items, total] = await Promise.all([
        tx.publicDownload.findMany({
          where,
          orderBy: [{ academicYearLabel: 'desc' }, { publishedAt: 'desc' }],
          skip,
          take,
          select: {
            slug: true,
            category: true,
            titleEn: true,
            titleHi: true,
            descriptionEn: true,
            descriptionHi: true,
            academicYearLabel: true,
            publishedAt: true,
            mediaAsset: {
              select: { sizeBytes: true, mimeType: true, isPubliclyServable: true },
            },
          },
        }),
        tx.publicDownload.count({ where }),
      ]);
      return {
        items: items
          .filter((r) => r.mediaAsset.isPubliclyServable)
          .map((r) => ({
            slug: r.slug,
            category: r.category,
            title: locale === 'hi' ? r.titleHi : r.titleEn,
            description: locale === 'hi' ? r.descriptionHi : r.descriptionEn,
            academicYearLabel: r.academicYearLabel,
            sizeBytes: r.mediaAsset.sizeBytes,
            mimeType: r.mediaAsset.mimeType,
            downloadUrl: `/api/v1/public-content/downloads/${r.slug}/file`,
            publishedAt: r.publishedAt?.toISOString() ?? null,
          })),
        page,
        limit: take,
        total,
      };
    });
  }

  async findDownloadAsset(slug: string) {
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const row = await tx.publicDownload.findFirst({
        where: { slug, status: 'PUBLISHED', deletedAt: null },
        select: {
          slug: true,
          mediaAsset: {
            select: {
              originalObjectKey: true,
              mimeType: true,
              isPubliclyServable: true,
              scanStatus: true,
              deletedAt: true,
            },
          },
        },
      });
      if (
        !row ||
        !row.mediaAsset.isPubliclyServable ||
        row.mediaAsset.scanStatus !== 'CLEAN' ||
        row.mediaAsset.deletedAt !== null
      ) {
        return null;
      }
      return {
        slug: row.slug,
        objectKey: row.mediaAsset.originalObjectKey,
        mimeType: row.mediaAsset.mimeType,
      };
    });
  }

  async listStaffDirectory(query: Partial<PublicListQuery>) {
    const locale = query.locale ?? 'en';
    const { take, skip, page } = resolvePaginationParams(query, 24, 50);
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const where = {
        status: 'PUBLISHED' as const,
        deletedAt: null,
        staffConsentGranted: true,
      };
      const [items, total] = await Promise.all([
        tx.publicStaffDirectory.findMany({
          where,
          orderBy: [{ sortOrder: 'asc' }, { displayNameEn: 'asc' }],
          skip,
          take,
          select: {
            slug: true,
            displayNameEn: true,
            displayNameHi: true,
            roleTitleEn: true,
            roleTitleHi: true,
            departmentEn: true,
            departmentHi: true,
            bioEn: true,
            bioHi: true,
            officialEmail: true,
            photoMedia: {
              select: { publicKey: true, altEn: true, altHi: true, isPubliclyServable: true },
            },
          },
        }),
        tx.publicStaffDirectory.count({ where }),
      ]);
      return {
        items: items.map((r) => ({
          slug: r.slug,
          displayName: locale === 'hi' ? r.displayNameHi : r.displayNameEn,
          roleTitle: locale === 'hi' ? r.roleTitleHi : r.roleTitleEn,
          department: locale === 'hi' ? r.departmentHi : r.departmentEn,
          bio: locale === 'hi' ? r.bioHi : r.bioEn,
          officialEmail: r.officialEmail,
          photo: r.photoMedia?.isPubliclyServable
            ? {
                url: mediaUrl(r.photoMedia.publicKey, '320w.webp'),
                alt: locale === 'hi' ? r.photoMedia.altHi : r.photoMedia.altEn,
              }
            : null,
        })),
        page,
        limit: take,
        total,
      };
    });
  }

  async listTestimonials(query: Partial<PublicListQuery>) {
    const locale = query.locale ?? 'en';
    const { take, skip, page } = resolvePaginationParams(query, 12, 24);
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const where = {
        status: 'PUBLISHED' as const,
        deletedAt: null,
        consentRecorded: true,
      };
      const [items, total] = await Promise.all([
        tx.publicTestimonial.findMany({
          where,
          orderBy: [{ sortOrder: 'asc' }, { publishedAt: 'desc' }],
          skip,
          take,
          select: {
            publicCode: true,
            quoteEn: true,
            quoteHi: true,
            attributionName: true,
            attributionRoleEn: true,
            attributionRoleHi: true,
          },
        }),
        tx.publicTestimonial.count({ where }),
      ]);
      return {
        items: items.map((r) => ({
          publicCode: r.publicCode,
          quote: locale === 'hi' ? r.quoteHi : r.quoteEn,
          attributionName: r.attributionName,
          attributionRole: locale === 'hi' ? r.attributionRoleHi : r.attributionRoleEn,
        })),
        page,
        limit: take,
        total,
      };
    });
  }

  async listCareers(query: Partial<PublicListQuery>) {
    const locale = query.locale ?? 'en';
    const { take, skip, page } = resolvePaginationParams(query, 20, 50);
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const where = {
        status: 'PUBLISHED' as const,
        deletedAt: null,
      };
      const [items, total] = await Promise.all([
        tx.publicJobPosting.findMany({
          where,
          orderBy: { closingDate: 'asc' },
          skip,
          take,
          select: {
            slug: true,
            titleEn: true,
            titleHi: true,
            departmentEn: true,
            departmentHi: true,
            employmentType: true,
            summaryEn: true,
            summaryHi: true,
            descriptionEn: true,
            descriptionHi: true,
            closingDate: true,
          },
        }),
        tx.publicJobPosting.count({ where }),
      ]);
      return {
        items: items.map((r) => ({
          slug: r.slug,
          title: locale === 'hi' ? r.titleHi : r.titleEn,
          department: locale === 'hi' ? r.departmentHi : r.departmentEn,
          employmentType: r.employmentType,
          summary: locale === 'hi' ? r.summaryHi : r.summaryEn,
          descriptionHtml: sanitizeRichTextHtml(locale === 'hi' ? r.descriptionHi : r.descriptionEn),
          closingDate: r.closingDate.toISOString(),
        })),
        page,
        limit: take,
        total,
      };
    });
  }

  async searchPublished(query: PublicSearchQuery) {
    const locale = query.locale ?? 'en';
    const limit = Math.min(20, Math.max(1, query.limit ?? 12));
    const q = query.q.trim();

    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{
          kind: string;
          slug: string;
          title_en: string;
          title_hi: string;
          snippet_en: string | null;
          snippet_hi: string | null;
          rank: number;
        }>
      >`
        WITH q AS (SELECT plainto_tsquery('simple', ${q}) AS tsq)
        SELECT kind, slug, title_en, title_hi, snippet_en, snippet_hi, rank FROM (
          SELECT 'page'::text AS kind, slug, "titleEn" AS title_en, "titleHi" AS title_hi, "summaryEn" AS snippet_en, "summaryHi" AS snippet_hi,
            ts_rank(to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("summaryEn",'') || ' ' || coalesce("summaryHi",'') || ' ' || coalesce("bodyEn",'') || ' ' || coalesce("bodyHi",'')), q.tsq) AS rank
          FROM public_pages, q
          WHERE to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("summaryEn",'') || ' ' || coalesce("summaryHi",'') || ' ' || coalesce("bodyEn",'') || ' ' || coalesce("bodyHi",'')) @@ q.tsq
          UNION ALL
          SELECT 'news'::text, slug, "titleEn", "titleHi", "excerptEn", "excerptHi",
            ts_rank(to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("excerptEn",'') || ' ' || coalesce("excerptHi",'') || ' ' || coalesce("bodyEn",'') || ' ' || coalesce("bodyHi",'')), q.tsq)
          FROM public_news_posts, q
          WHERE to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("excerptEn",'') || ' ' || coalesce("excerptHi",'') || ' ' || coalesce("bodyEn",'') || ' ' || coalesce("bodyHi",'')) @@ q.tsq
          UNION ALL
          SELECT 'event'::text, slug, "titleEn", "titleHi", "locationEn", "locationHi",
            ts_rank(to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("descriptionEn",'') || ' ' || coalesce("descriptionHi",'')), q.tsq)
          FROM public_events, q
          WHERE to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("descriptionEn",'') || ' ' || coalesce("descriptionHi",'')) @@ q.tsq
          UNION ALL
          SELECT 'notice'::text, slug, "titleEn", "titleHi", "noticeNumber", "noticeNumber",
            ts_rank(to_tsvector('simple', coalesce("noticeNumber",'') || ' ' || coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("bodyEn",'') || ' ' || coalesce("bodyHi",'')), q.tsq)
          FROM public_notices, q
          WHERE to_tsvector('simple', coalesce("noticeNumber",'') || ' ' || coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("bodyEn",'') || ' ' || coalesce("bodyHi",'')) @@ q.tsq
          UNION ALL
          SELECT 'download'::text, slug, "titleEn", "titleHi", "descriptionEn", "descriptionHi",
            ts_rank(to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("descriptionEn",'') || ' ' || coalesce("descriptionHi",'')), q.tsq)
          FROM public_downloads, q
          WHERE to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("descriptionEn",'') || ' ' || coalesce("descriptionHi",'')) @@ q.tsq
          UNION ALL
          SELECT 'career'::text, slug, "titleEn", "titleHi", "summaryEn", "summaryHi",
            ts_rank(to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("summaryEn",'') || ' ' || coalesce("summaryHi",'') || ' ' || coalesce("descriptionEn",'') || ' ' || coalesce("descriptionHi",'')), q.tsq)
          FROM public_job_postings, q
          WHERE to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("summaryEn",'') || ' ' || coalesce("summaryHi",'') || ' ' || coalesce("descriptionEn",'') || ' ' || coalesce("descriptionHi",'')) @@ q.tsq
        ) combined
        ORDER BY rank DESC
        LIMIT ${limit}
      `;

      return {
        query: q,
        items: rows.map((r) => ({
          kind: r.kind,
          slug: r.slug,
          title: locale === 'hi' ? r.title_hi : r.title_en,
          snippet: locale === 'hi' ? r.snippet_hi : r.snippet_en,
        })),
      };
    });
  }

  async findPublicMediaByKey(publicKey: string) {
    return this.publicPrisma.withRlsContext(PUBLIC_CONTENT_ACTOR, async (tx) => {
      return tx.publicMediaAsset.findFirst({
        where: {
          publicKey,
          isPubliclyServable: true,
          scanStatus: 'CLEAN',
          deletedAt: null,
        },
        select: {
          publicKey: true,
          assetKind: true,
          variantsJson: true,
          containsIdentifiableMinor: true,
        },
      });
    });
  }
}
