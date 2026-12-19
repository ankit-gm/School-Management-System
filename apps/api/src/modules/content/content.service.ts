import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ContentEntityType, ContentStatus, Prisma } from '@prisma/client';
import {
  ERROR_CODES,
  RESOURCES,
  ROLE_CODES,
  resolvePaginationParams,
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
import { createHash, randomUUID } from 'crypto';
import type { AuthenticatedUser } from '../../common/decorators/auth.decorators';
import { MalwareScannerService } from '../../common/security/malware-scanner.service';
import {
  generatePublicImageVariants,
  matchesUploadMagicBytes,
  stripUploadMetadata,
} from '../../common/security/metadata-stripper';
import { validateExternalHttpsUrl } from '../../common/security/ssrf-url';
import { StorageService } from '../../common/storage/storage.service';
import { AuditService } from '../audit/audit.service';
import { PublicContentPurgeService } from '../public-content/public-content-purge.service';
import {
  assertCanPublishStatus,
  assertCanRejectReview,
  assertCanSubmitForReview,
  assertEntityConsentBeforePublish,
  assertIdentifiableMinorConsentGate,
  assertMakerCheckerSeparation,
  assertMfaVerifiedForCms,
  assertPrincipalEmergencyAuthority,
  resolvePublishScheduleWindow,
} from './content-policy';
import { sanitizeAndVerifyCmsHtml } from './content-sanitizer';
import { ContentPiiScannerService } from './content-pii-scanner.service';
import { ContentRepository } from './content.repository';

export interface ContentRequestMeta {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

const PERSONAL_PHONE_RE = /(?:\+?\d[\d\s-]{7,}\d)/;

interface WorkflowRecord {
  id: string;
  status: ContentStatus;
  version: number;
  authorId: string;
  lastEditedById: string;
  submittedById: string | null;
  publishedById: string | null;
  [key: string]: unknown;
}

@Injectable()
export class ContentService {
  constructor(
    private readonly repo: ContentRepository,
    private readonly piiScanner: ContentPiiScannerService,
    private readonly malwareScanner: MalwareScannerService,
    private readonly storage: StorageService,
    private readonly purgeService: PublicContentPurgeService,
    private readonly audit: AuditService,
  ) {}

  private assertMfaVerified(actor: AuthenticatedUser): void {
    assertMfaVerifiedForCms(actor);
  }

  private assertNotSelfApproval(actor: AuthenticatedUser, record: WorkflowRecord): void {
    assertMakerCheckerSeparation(actor, record);
  }

  private async verifyTaggedConsentTx(
    tx: Prisma.TransactionClient,
    entityType: ContentEntityType,
    id: string,
    containsIdentifiableMinor: boolean,
  ): Promise<void> {
    if (entityType !== 'NEWS' && entityType !== 'GALLERY_ITEM') return;
    const tags =
      entityType === 'NEWS'
        ? await tx.publicNewsStudentTag.findMany({ where: { newsPostId: id }, select: { studentId: true } })
        : await tx.publicGalleryStudentTag.findMany({ where: { galleryItemId: id }, select: { studentId: true } });
    const studentIds = tags.map((t) => t.studentId);
    const consentCheck =
      studentIds.length > 0 ? await this.repo.verifyStudentsMediaConsent(studentIds) : undefined;
    assertIdentifiableMinorConsentGate({
      containsIdentifiableMinor,
      taggedStudentIds: studentIds,
      consentCheck,
    });
  }

  private async runPiiCheckOrThrow(
    actor: AuthenticatedUser,
    texts: Array<string | null | undefined>,
    acknowledgePiiReview: boolean,
    meta: ContentRequestMeta,
    entityType: string,
    entityId?: string,
  ): Promise<void> {
    const refData = await this.repo.getPiiScanReferenceData();
    const scan = this.piiScanner.scanTexts(texts, refData);
    if (!scan.matched) return;

    const isPrincipal = actor.roleCodes.includes(ROLE_CODES.PRINCIPAL);
    if (isPrincipal && acknowledgePiiReview) {
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PUBLIC_CONTENT_PII_REVIEW_OVERRIDDEN',
        resource: RESOURCES.CONTENT,
        resourceId: entityId,
        status: 'SUCCESS',
        ...meta,
        metadata: {
          entityType,
          matchCount: scan.matches.length,
          categories: [...new Set(scan.matches.map((m) => m.category))],
        },
      });
      return;
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_CONTENT_PII_SCAN_BLOCKED',
      resource: RESOURCES.CONTENT,
      resourceId: entityId,
      status: 'DENIED',
      ...meta,
      metadata: {
        entityType,
        matchCount: scan.matches.length,
        categories: [...new Set(scan.matches.map((m) => m.category))],
      },
    });

    throw new UnprocessableEntityException({
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Content matched student names, admission numbers, or class-section references and requires review',
      details: {
        matches: scan.matches,
      },
    });
  }

  private async assertMediaReadyTx(tx: Prisma.TransactionClient, mediaId: string | null | undefined) {
    if (!mediaId) return;
    const asset = await tx.publicMediaAsset.findFirst({
      where: { id: mediaId, deletedAt: null },
      select: { id: true, scanStatus: true },
    });
    if (!asset) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Referenced media asset does not exist',
      });
    }
    if (asset.scanStatus !== 'CLEAN') {
      throw new UnprocessableEntityException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Referenced media asset has not passed malware scan finalization',
      });
    }
  }

  private async markMediaServableTx(tx: Prisma.TransactionClient, mediaIds: Array<string | null | undefined>) {
    const cleanIds = mediaIds.filter((id): id is string => Boolean(id));
    if (cleanIds.length === 0) return;
    await tx.publicMediaAsset.updateMany({
      where: { id: { in: cleanIds }, scanStatus: 'CLEAN', deletedAt: null },
      data: { isPubliclyServable: true },
    });
  }

  private purgePathsForEntity(entityType: ContentEntityType): string[] {
    switch (entityType) {
      case 'SITE_SETTINGS':
        return ['/en', '/hi', '/en/contact', '/hi/contact', '/en/privacy', '/hi/privacy'];
      case 'PAGE':
        return ['/en', '/hi', '/en/about', '/hi/about', '/en/academics', '/hi/academics', '/en/facilities', '/hi/facilities', '/en/admissions', '/hi/admissions', '/en/privacy', '/hi/privacy', '/en/terms', '/hi/terms', '/en/accessibility', '/hi/accessibility'];
      case 'NEWS':
        return ['/en', '/hi', '/en/news', '/hi/news'];
      case 'EVENT':
        return ['/en', '/hi', '/en/news', '/hi/news'];
      case 'NOTICE':
        return ['/en', '/hi', '/en/notices', '/hi/notices'];
      case 'GALLERY_ALBUM':
      case 'GALLERY_ITEM':
        return ['/en', '/hi', '/en/gallery', '/hi/gallery'];
      case 'DOWNLOAD':
        return ['/en/downloads', '/hi/downloads', '/en/admissions', '/hi/admissions'];
      case 'STAFF_DIRECTORY':
        return ['/en/about', '/hi/about'];
      case 'TESTIMONIAL':
        return ['/en', '/hi'];
      case 'JOB_POSTING':
        return ['/en/careers', '/hi/careers'];
    }
  }

  // --------------------------------------------------------------------------
  // Media Upload & Finalization
  // --------------------------------------------------------------------------

  async presignMedia(
    actor: AuthenticatedUser,
    input: PresignPublicMediaInput,
    meta: ContentRequestMeta,
  ) {
    this.assertMfaVerified(actor);

    if (input.assetKind === 'IMAGE' && input.declaredMimeType === 'application/pdf') {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'IMAGE assets cannot use application/pdf MIME type',
      });
    }
    if (input.assetKind === 'PDF' && input.declaredMimeType !== 'application/pdf') {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'PDF assets must use application/pdf MIME type',
      });
    }
    if (input.assetKind === 'IMAGE' && input.sizeBytes > 5 * 1024 * 1024) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Public images must not exceed 5 MB',
      });
    }

    const id = randomUUID();
    const publicKey = `media-${id.slice(0, 12)}`;
    const ext =
      input.declaredMimeType === 'application/pdf'
        ? 'pdf'
        : input.declaredMimeType === 'image/png'
          ? 'png'
          : input.declaredMimeType === 'image/webp'
            ? 'webp'
            : 'jpg';
    const originalObjectKey = `private/public-media-originals/${id}.${ext}`;

    const asset = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      (tx) =>
        tx.publicMediaAsset.create({
          data: {
            id,
            publicKey,
            assetKind: input.assetKind,
            originalObjectKey,
            mimeType: input.declaredMimeType,
            sizeBytes: input.sizeBytes,
            sha256: 'pending',
            altEn: input.altEn,
            altHi: input.altHi,
            scanStatus: 'PENDING',
            isPubliclyServable: false,
            uploadedById: actor.userId,
          },
        }),
    );

    const uploadUrl = await this.storage.getPresignedUploadUrl(
      originalObjectKey,
      input.declaredMimeType,
      input.sizeBytes,
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_MEDIA_PRESIGNED',
      resource: RESOURCES.CONTENT,
      resourceId: asset.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { assetKind: input.assetKind, mimeType: input.declaredMimeType },
    });

    return {
      asset,
      uploadUrl,
      expiresInSeconds: 300,
    };
  }

  async finalizeMedia(
    actor: AuthenticatedUser,
    mediaId: string,
    input: FinalizePublicMediaInput,
    meta: ContentRequestMeta,
  ) {
    this.assertMfaVerified(actor);

    const asset = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      (tx) =>
        tx.publicMediaAsset.findFirst({
          where: { id: mediaId, deletedAt: null },
        }),
    );
    if (!asset) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Media asset not found' });
    }

    const rawBuffer = input.contentBase64
      ? Buffer.from(input.contentBase64, 'base64')
      : await this.storage.getObjectBuffer(asset.originalObjectKey);

    if (rawBuffer.length === 0 || rawBuffer.length > 15 * 1024 * 1024) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Uploaded media file is empty or exceeds maximum allowed size',
      });
    }

    if (!matchesUploadMagicBytes(rawBuffer, asset.mimeType)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Uploaded file magic bytes do not match declared MIME type',
      });
    }

    const scanResult = await this.malwareScanner.scanBuffer(rawBuffer, asset.originalObjectKey);
    if (!scanResult.clean) {
      await this.repo.withActorTx(
        { userId: actor.userId, roleCodes: actor.roleCodes },
        (tx) =>
          tx.publicMediaAsset.update({
            where: { id: asset.id },
            data: { scanStatus: 'QUARANTINED', isPubliclyServable: false },
          }),
      );
      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: 'PUBLIC_MEDIA_MALWARE_QUARANTINED',
        resource: RESOURCES.CONTENT,
        resourceId: asset.id,
        status: 'DENIED',
        ...meta,
        metadata: { engine: scanResult.engine, signature: scanResult.signature },
      });
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Uploaded file failed malware scan and was quarantined',
      });
    }

    const strippedOriginal = await stripUploadMetadata(rawBuffer, asset.mimeType);
    const sha256 = createHash('sha256').update(strippedOriginal).digest('hex');
    await this.storage.putObjectBuffer(asset.originalObjectKey, strippedOriginal, asset.mimeType);

    let width: number | null = null;
    let height: number | null = null;
    let variantsJson: Record<string, { objectKey: string; mimeType: string }> | null = null;

    if (asset.assetKind === 'IMAGE') {
      const generated = await generatePublicImageVariants(strippedOriginal);
      width = generated.width;
      height = generated.height;
      variantsJson = {};
      for (const [variantName, data] of Object.entries(generated.variants)) {
        const variantKey = `public-variants/${asset.publicKey}/${variantName}`;
        await this.storage.putObjectBuffer(variantKey, data.buffer, data.mimeType);
        variantsJson[variantName] = { objectKey: variantKey, mimeType: data.mimeType };
      }
    }

    const updated = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      (tx) =>
        tx.publicMediaAsset.update({
          where: { id: asset.id },
          data: {
            sha256,
            sizeBytes: strippedOriginal.length,
            width,
            height,
            variantsJson: (variantsJson ?? undefined) as Prisma.InputJsonValue | undefined,
            scanStatus: 'CLEAN',
          },
        }),
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_MEDIA_FINALIZED',
      resource: RESOURCES.CONTENT,
      resourceId: asset.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { assetKind: asset.assetKind, sha256 },
    });

    return updated;
  }

  listMedia(actor: AuthenticatedUser, query?: Partial<PaginationQuery>) {
    const { take, skip, page } = resolvePaginationParams(query, 25, 100);
    return this.repo.withActorTx({ userId: actor.userId, roleCodes: actor.roleCodes }, async (tx) => {
      const where = { deletedAt: null };
      const [items, total] = await Promise.all([
        tx.publicMediaAsset.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take,
        }),
        tx.publicMediaAsset.count({ where }),
      ]);
      return { items, page, limit: take, total };
    });
  }

  // --------------------------------------------------------------------------
  // CMS Entity List / Get / Upsert
  // --------------------------------------------------------------------------

  private async enrichMinorConsentRows<T extends Record<string, unknown>>(
    entityType: ContentEntityType,
    rows: T[],
  ): Promise<T[]> {
    if (entityType !== 'GALLERY_ITEM' && entityType !== 'NEWS') {
      return rows;
    }
    const allTagIds = rows.flatMap((row) => {
      const tags = (row.studentTags as Array<{ studentId: string }> | undefined) ?? [];
      return tags.map((t) => t.studentId);
    });
    const consentedSet = await this.repo.getConsentedStudentIdSet(allTagIds);
    return rows.map((row) => {
      const tags = (row.studentTags as Array<{ studentId: string }> | undefined) ?? [];
      const taggedStudentIds = tags.map((t) => t.studentId);
      const containsMinor = Boolean(row.containsIdentifiableMinor);
      let consentStatus: 'ANONYMOUS_GROUP' | 'CONSENTED' | 'MISSING_TAGS' | 'WITHDRAWN_OR_MISSING' =
        'ANONYMOUS_GROUP';
      if (containsMinor || taggedStudentIds.length > 0) {
        if (taggedStudentIds.length === 0) {
          consentStatus = 'MISSING_TAGS';
        } else if (taggedStudentIds.every((id) => consentedSet.has(id))) {
          consentStatus = 'CONSENTED';
        } else {
          consentStatus = 'WITHDRAWN_OR_MISSING';
        }
      }
      return {
        ...row,
        taggedStudentIds,
        consentStatus,
      };
    });
  }

  async listEntities(
    actor: AuthenticatedUser,
    entityType: ContentEntityType,
    query?: Partial<PaginationQuery>,
  ) {
    const { take, skip, page } = resolvePaginationParams(query, 25, 100);
    const { items, total } = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        const delegate = this.getDelegate(tx, entityType);
        const where = { deletedAt: null };
        const includeTags =
          entityType === 'GALLERY_ITEM' || entityType === 'NEWS'
            ? { include: { studentTags: { select: { studentId: true } } } }
            : {};
        const [rows, count] = await Promise.all([
          delegate.findMany({ where, orderBy: { updatedAt: 'desc' }, skip, take, ...includeTags }),
          delegate.count({ where }),
        ]);
        return { items: rows as Array<Record<string, unknown>>, total: count };
      },
    );
    const enriched = await this.enrichMinorConsentRows(entityType, items);
    return { items: enriched, page, limit: take, total };
  }

  async getEntity(
    actor: AuthenticatedUser,
    entityType: ContentEntityType,
    id: string,
  ): Promise<WorkflowRecord> {
    const row = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        const delegate = this.getDelegate(tx, entityType);
        const includeTags =
          entityType === 'GALLERY_ITEM' || entityType === 'NEWS'
            ? { include: { studentTags: { select: { studentId: true } } } }
            : {};
        return delegate.findFirst({ where: { id, deletedAt: null }, ...includeTags });
      },
    );
    if (!row) {
      throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Content item not found' });
    }
    const [enriched] = await this.enrichMinorConsentRows(entityType, [
      row as WorkflowRecord,
    ]);
    return enriched!;
  }

  async upsertSiteSettings(
    actor: AuthenticatedUser,
    input: UpsertSiteSettingsInput,
    meta: ContentRequestMeta,
    id?: string,
  ) {
    this.assertMfaVerified(actor);
    if (input.mapLinkUrl) {
      validateExternalHttpsUrl(input.mapLinkUrl, 'mapLinkUrl');
    }
    if (input.socialLinksJson) {
      for (const [k, url] of Object.entries(input.socialLinksJson)) {
        if (url) validateExternalHttpsUrl(url, `socialLinksJson.${k}`);
      }
    }

    const res = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        await this.assertMediaReadyTx(tx, input.logoMediaId);
        const existing = id
          ? await tx.publicSiteSetting.findFirst({ where: { id, deletedAt: null } })
          : await tx.publicSiteSetting.findFirst({
              where: { deletedAt: null },
              orderBy: { createdAt: 'desc' },
            });

        const data = {
          ...input,
          socialLinksJson: (input.socialLinksJson ?? {}) as Prisma.InputJsonValue,
          status: 'DRAFT' as const,
          lastEditedById: actor.userId,
          submittedById: null,
        };

        if (existing) {
          const nextVer = existing.version + 1;
          const updated = await tx.publicSiteSetting.update({
            where: { id: existing.id },
            data: { ...data, version: nextVer },
          });
          await this.repo.appendVersionTx(tx, {
            entityType: 'SITE_SETTINGS',
            entityId: updated.id,
            versionNumber: nextVer,
            action: 'UPDATE',
            snapshotJson: updated,
            actorUserId: actor.userId,
          });
          return { record: updated, created: false };
        }

        const created = await tx.publicSiteSetting.create({
          data: {
            ...data,
            authorId: actor.userId,
            version: 1,
          },
        });
        await this.repo.appendVersionTx(tx, {
          entityType: 'SITE_SETTINGS',
          entityId: created.id,
          versionNumber: 1,
          action: 'CREATE',
          snapshotJson: created,
          actorUserId: actor.userId,
        });
        return { record: created, created: true };
      },
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: res.created ? 'PUBLIC_CONTENT_CREATED' : 'PUBLIC_CONTENT_UPDATED',
      resource: RESOURCES.CONTENT,
      resourceId: res.record.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { entityType: 'SITE_SETTINGS', version: res.record.version },
    });

    return res.record;
  }

  async savePage(
    actor: AuthenticatedUser,
    input: UpsertPageInput,
    meta: ContentRequestMeta,
    id?: string,
  ) {
    this.assertMfaVerified(actor);
    const sanitized = {
      ...input,
      bodyEn: sanitizeAndVerifyCmsHtml(input.bodyEn),
      bodyHi: sanitizeAndVerifyCmsHtml(input.bodyHi),
    };
    return this.saveSimpleEntity(actor, 'PAGE', sanitized, meta, id);
  }

  async saveNews(
    actor: AuthenticatedUser,
    input: UpsertNewsInput,
    meta: ContentRequestMeta,
    id?: string,
  ) {
    this.assertMfaVerified(actor);

    if (input.containsIdentifiableMinor && input.taggedStudentIds.length === 0) {
      assertIdentifiableMinorConsentGate({
        containsIdentifiableMinor: true,
        taggedStudentIds: input.taggedStudentIds,
      });
    }
    if (input.taggedStudentIds.length > 0) {
      const consent = await this.repo.verifyStudentsMediaConsent(input.taggedStudentIds);
      assertIdentifiableMinorConsentGate({
        containsIdentifiableMinor: input.containsIdentifiableMinor,
        taggedStudentIds: input.taggedStudentIds,
        consentCheck: consent,
      });
    }

    const { taggedStudentIds, ...rest } = input;
    const sanitized = {
      ...rest,
      bodyEn: sanitizeAndVerifyCmsHtml(rest.bodyEn),
      bodyHi: sanitizeAndVerifyCmsHtml(rest.bodyHi),
      unpublishedReason: null,
    };

    const res = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        await this.assertMediaReadyTx(tx, sanitized.coverMediaId);
        if (sanitized.coverMediaId && (sanitized.containsIdentifiableMinor || taggedStudentIds.length > 0)) {
          await tx.publicMediaAsset.update({
            where: { id: sanitized.coverMediaId },
            data: { containsIdentifiableMinor: true },
          });
        }
        const saved = await this.saveRecordTx(tx, 'NEWS', sanitized, actor.userId, id);
        await tx.publicNewsStudentTag.deleteMany({ where: { newsPostId: saved.record.id } });
        if (taggedStudentIds.length > 0) {
          await tx.publicNewsStudentTag.createMany({
            data: [...new Set(taggedStudentIds)].map((studentId) => ({
              newsPostId: saved.record.id,
              studentId,
              taggedById: actor.userId,
            })),
          });
        }
        return saved;
      },
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: res.created ? 'PUBLIC_CONTENT_CREATED' : 'PUBLIC_CONTENT_UPDATED',
      resource: RESOURCES.CONTENT,
      resourceId: res.record.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { entityType: 'NEWS', version: res.record.version, taggedCount: taggedStudentIds.length },
    });

    return res.record;
  }

  async saveEvent(
    actor: AuthenticatedUser,
    input: UpsertEventInput,
    meta: ContentRequestMeta,
    id?: string,
  ) {
    this.assertMfaVerified(actor);
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt < startsAt) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Event end time cannot precede start time',
      });
    }
    const sanitized = {
      ...input,
      startsAt,
      endsAt,
      descriptionEn: sanitizeAndVerifyCmsHtml(input.descriptionEn),
      descriptionHi: sanitizeAndVerifyCmsHtml(input.descriptionHi),
    };
    return this.saveSimpleEntity(actor, 'EVENT', sanitized, meta, id);
  }

  async saveNotice(
    actor: AuthenticatedUser,
    input: UpsertNoticeInput,
    meta: ContentRequestMeta,
    id?: string,
  ) {
    this.assertMfaVerified(actor);
    const sanitized = {
      ...input,
      bodyEn: sanitizeAndVerifyCmsHtml(input.bodyEn),
      bodyHi: sanitizeAndVerifyCmsHtml(input.bodyHi),
    };
    return this.saveSimpleEntity(actor, 'NOTICE', sanitized, meta, id);
  }

  async saveGalleryAlbum(
    actor: AuthenticatedUser,
    input: UpsertGalleryAlbumInput,
    meta: ContentRequestMeta,
    id?: string,
  ) {
    this.assertMfaVerified(actor);
    const data = {
      ...input,
      eventDate: new Date(`${input.eventDate}T00:00:00.000Z`),
    };
    const res = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        await this.assertMediaReadyTx(tx, data.coverMediaId);
        return this.saveRecordTx(tx, 'GALLERY_ALBUM', data, actor.userId, id);
      },
    );
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: res.created ? 'PUBLIC_CONTENT_CREATED' : 'PUBLIC_CONTENT_UPDATED',
      resource: RESOURCES.CONTENT,
      resourceId: res.record.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { entityType: 'GALLERY_ALBUM', version: res.record.version },
    });
    return res.record;
  }

  async saveGalleryItem(
    actor: AuthenticatedUser,
    input: UpsertGalleryItemInput,
    meta: ContentRequestMeta,
    id?: string,
  ) {
    this.assertMfaVerified(actor);

    const requiresStudentTags =
      input.containsIdentifiableMinor || input.subjectType === 'IDENTIFIABLE_STUDENT';
    const consentCheck =
      input.taggedStudentIds.length > 0
        ? await this.repo.verifyStudentsMediaConsent(input.taggedStudentIds)
        : undefined;
    assertIdentifiableMinorConsentGate({
      containsIdentifiableMinor: requiresStudentTags,
      taggedStudentIds: input.taggedStudentIds,
      consentCheck,
    });

    const { taggedStudentIds, ...rest } = input;
    const data = {
      ...rest,
      containsIdentifiableMinor: requiresStudentTags,
      unpublishedReason: null,
    };

    const res = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        await this.assertMediaReadyTx(tx, data.mediaAssetId);
        if (requiresStudentTags) {
          await tx.publicMediaAsset.update({
            where: { id: data.mediaAssetId },
            data: { containsIdentifiableMinor: true },
          });
        }
        const saved = await this.saveRecordTx(tx, 'GALLERY_ITEM', data, actor.userId, id);
        await tx.publicGalleryStudentTag.deleteMany({ where: { galleryItemId: saved.record.id } });
        if (taggedStudentIds.length > 0) {
          await tx.publicGalleryStudentTag.createMany({
            data: [...new Set(taggedStudentIds)].map((studentId) => ({
              galleryItemId: saved.record.id,
              studentId,
              taggedById: actor.userId,
            })),
          });
        }
        return saved;
      },
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: res.created ? 'PUBLIC_CONTENT_CREATED' : 'PUBLIC_CONTENT_UPDATED',
      resource: RESOURCES.CONTENT,
      resourceId: res.record.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { entityType: 'GALLERY_ITEM', version: res.record.version, taggedCount: taggedStudentIds.length },
    });

    return res.record;
  }

  async saveDownload(
    actor: AuthenticatedUser,
    input: UpsertDownloadInput,
    meta: ContentRequestMeta,
    id?: string,
  ) {
    this.assertMfaVerified(actor);
    const res = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        await this.assertMediaReadyTx(tx, input.mediaAssetId);
        return this.saveRecordTx(tx, 'DOWNLOAD', input, actor.userId, id);
      },
    );
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: res.created ? 'PUBLIC_CONTENT_CREATED' : 'PUBLIC_CONTENT_UPDATED',
      resource: RESOURCES.CONTENT,
      resourceId: res.record.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { entityType: 'DOWNLOAD', version: res.record.version },
    });
    return res.record;
  }

  async saveStaffDirectory(
    actor: AuthenticatedUser,
    input: UpsertStaffDirectoryInput,
    meta: ContentRequestMeta,
    id?: string,
  ) {
    this.assertMfaVerified(actor);
    if (PERSONAL_PHONE_RE.test(input.bioEn) || PERSONAL_PHONE_RE.test(input.bioHi)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Staff directory bios must not contain personal phone numbers',
      });
    }
    const data = {
      ...input,
      officialEmail: input.officialEmail.toLowerCase(),
      consentRecordedAt: new Date(),
    };
    const res = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        await this.assertMediaReadyTx(tx, data.photoMediaId);
        return this.saveRecordTx(tx, 'STAFF_DIRECTORY', data, actor.userId, id);
      },
    );
    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: res.created ? 'PUBLIC_CONTENT_CREATED' : 'PUBLIC_CONTENT_UPDATED',
      resource: RESOURCES.CONTENT,
      resourceId: res.record.id,
      status: 'SUCCESS',
      ...meta,
      metadata: { entityType: 'STAFF_DIRECTORY', version: res.record.version },
    });
    return res.record;
  }

  saveTestimonial(
    actor: AuthenticatedUser,
    input: UpsertTestimonialInput,
    meta: ContentRequestMeta,
    id?: string,
  ) {
    this.assertMfaVerified(actor);
    return this.saveSimpleEntity(actor, 'TESTIMONIAL', input, meta, id);
  }

  saveJobPosting(
    actor: AuthenticatedUser,
    input: UpsertJobPostingInput,
    meta: ContentRequestMeta,
    id?: string,
  ) {
    this.assertMfaVerified(actor);
    const sanitized = {
      ...input,
      closingDate: new Date(input.closingDate),
      descriptionEn: sanitizeAndVerifyCmsHtml(input.descriptionEn),
      descriptionHi: sanitizeAndVerifyCmsHtml(input.descriptionHi),
    };
    return this.saveSimpleEntity(actor, 'JOB_POSTING', sanitized, meta, id);
  }

  // --------------------------------------------------------------------------
  // Workflow Transitions (Submit, Reject, Publish, Emergency Notice, Unpublish, Rollback, Delete)
  // --------------------------------------------------------------------------

  async submitForReview(
    actor: AuthenticatedUser,
    entityType: ContentEntityType,
    id: string,
    input: SubmitContentInput,
    meta: ContentRequestMeta,
  ) {
    this.assertMfaVerified(actor);
    const existing = await this.getEntity(actor, entityType, id);
    assertCanSubmitForReview(existing.status);
    await this.runPiiCheckOrThrow(
      actor,
      this.extractScannableStrings(entityType, existing),
      input.acknowledgePiiReview,
      meta,
      entityType,
      id,
    );

    const updated = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        await this.verifyTaggedConsentTx(
          tx,
          entityType,
          id,
          Boolean(existing['containsIdentifiableMinor']),
        );

        const delegate = this.getDelegate(tx, entityType);
        const nextVer = existing.version + 1;
        const row = await delegate.update({
          where: { id },
          data: {
            status: 'IN_REVIEW',
            submittedById: actor.userId,
            version: nextVer,
          },
        });
        await this.repo.appendVersionTx(tx, {
          entityType,
          entityId: id,
          versionNumber: nextVer,
          action: 'SUBMIT',
          snapshotJson: row,
          changeNote: input.changeNote,
          actorUserId: actor.userId,
        });
        return row;
      },
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_CONTENT_SUBMITTED',
      resource: RESOURCES.CONTENT,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { entityType, version: updated.version },
    });

    return updated;
  }

  async rejectSubmission(
    actor: AuthenticatedUser,
    entityType: ContentEntityType,
    id: string,
    input: RejectContentInput,
    meta: ContentRequestMeta,
  ) {
    this.assertMfaVerified(actor);
    const existing = await this.getEntity(actor, entityType, id);
    assertCanRejectReview(existing.status);

    const updated = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        const delegate = this.getDelegate(tx, entityType);
        const nextVer = existing.version + 1;
        const row = await delegate.update({
          where: { id },
          data: { status: 'DRAFT', version: nextVer },
        });
        await this.repo.appendVersionTx(tx, {
          entityType,
          entityId: id,
          versionNumber: nextVer,
          action: 'REJECT',
          snapshotJson: row,
          changeNote: input.reason,
          actorUserId: actor.userId,
        });
        return row;
      },
    );

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_CONTENT_REJECTED',
      resource: RESOURCES.CONTENT,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { entityType, reason: input.reason },
    });

    return updated;
  }

  async publishEntity(
    actor: AuthenticatedUser,
    entityType: ContentEntityType,
    id: string,
    input: PublishContentInput,
    meta: ContentRequestMeta,
  ) {
    this.assertMfaVerified(actor);
    const existing = await this.getEntity(actor, entityType, id);
    assertCanPublishStatus(existing.status);
    this.assertNotSelfApproval(actor, existing);

    await this.runPiiCheckOrThrow(
      actor,
      this.extractScannableStrings(entityType, existing),
      input.acknowledgePiiReview,
      meta,
      entityType,
      id,
    );

    const now = new Date();
    const { publishAt, unpublishAt, isScheduled, targetStatus } = resolvePublishScheduleWindow(
      input.publishAt,
      input.unpublishAt,
      now,
    );

    const updated = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        await this.verifyTaggedConsentTx(
          tx,
          entityType,
          id,
          Boolean(existing['containsIdentifiableMinor']),
        );
        assertEntityConsentBeforePublish({
          entityType,
          staffConsentGranted: existing['staffConsentGranted'],
          consentRecorded: existing['consentRecorded'],
        });

        await this.markMediaServableTx(tx, [
          existing['logoMediaId'] as string | undefined,
          existing['coverMediaId'] as string | undefined,
          existing['mediaAssetId'] as string | undefined,
          existing['photoMediaId'] as string | undefined,
        ]);

        const delegate = this.getDelegate(tx, entityType);
        const nextVer = existing.version + 1;
        const row = await delegate.update({
          where: { id },
          data: {
            status: targetStatus,
            publishAt,
            unpublishAt,
            publishedById: actor.userId,
            publishedAt: isScheduled ? null : now,
            version: nextVer,
          },
        });
        await this.repo.appendVersionTx(tx, {
          entityType,
          entityId: id,
          versionNumber: nextVer,
          action: isScheduled ? 'SCHEDULE' : 'PUBLISH',
          snapshotJson: row,
          changeNote: input.changeNote,
          actorUserId: actor.userId,
        });
        return row;
      },
    );

    if (!isScheduled) {
      await this.purgeService.requestPurge({
        paths: this.purgePathsForEntity(entityType),
        reason: `publish:${entityType}`,
        triggeredByUserId: actor.userId,
        requestId: meta.requestId,
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: isScheduled ? 'PUBLIC_CONTENT_SCHEDULED' : 'PUBLIC_CONTENT_PUBLISHED',
      resource: RESOURCES.CONTENT,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { entityType, version: updated.version, publishAt: publishAt.toISOString() },
    });

    return updated;
  }

  async emergencyPublishNotice(
    actor: AuthenticatedUser,
    id: string,
    input: EmergencyPublishNoticeInput,
    meta: ContentRequestMeta,
  ) {
    this.assertMfaVerified(actor);
    assertPrincipalEmergencyAuthority(actor.roleCodes);

    const existing = await this.getEntity(actor, 'NOTICE', id);
    await this.runPiiCheckOrThrow(
      actor,
      this.extractScannableStrings('NOTICE', existing),
      input.acknowledgePiiReview,
      meta,
      'NOTICE',
      id,
    );

    const now = new Date();
    const updated = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        const nextVer = existing.version + 1;
        const row = await tx.publicNotice.update({
          where: { id },
          data: {
            isEmergency: true,
            emergencyReason: input.emergencyReason,
            status: 'PUBLISHED',
            publishAt: now,
            unpublishAt: input.unpublishAt ? new Date(input.unpublishAt) : null,
            publishedById: actor.userId,
            publishedAt: now,
            version: nextVer,
          },
        });
        await this.repo.appendVersionTx(tx, {
          entityType: 'NOTICE',
          entityId: id,
          versionNumber: nextVer,
          action: 'EMERGENCY_PUBLISH',
          snapshotJson: row,
          changeNote: input.emergencyReason,
          actorUserId: actor.userId,
        });
        return row;
      },
    );

    await this.purgeService.requestPurge({
      paths: this.purgePathsForEntity('NOTICE'),
      reason: 'emergency_notice_publish',
      triggeredByUserId: actor.userId,
      requestId: meta.requestId,
    });

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_CONTENT_EMERGENCY_PUBLISHED',
      resource: RESOURCES.CONTENT,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { emergencyReason: input.emergencyReason, version: updated.version },
    });

    return updated;
  }

  async unpublishEntity(
    actor: AuthenticatedUser,
    entityType: ContentEntityType,
    id: string,
    reason: string,
    meta: ContentRequestMeta,
  ) {
    this.assertMfaVerified(actor);
    const existing = await this.getEntity(actor, entityType, id);
    const updated = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        const delegate = this.getDelegate(tx, entityType);
        const nextVer = existing.version + 1;
        const row = await delegate.update({
          where: { id },
          data: {
            status: 'UNPUBLISHED',
            version: nextVer,
          },
        });
        await this.repo.appendVersionTx(tx, {
          entityType,
          entityId: id,
          versionNumber: nextVer,
          action: 'UNPUBLISH',
          snapshotJson: row,
          changeNote: reason,
          actorUserId: actor.userId,
        });
        return row;
      },
    );

    await this.purgeService.requestPurge({
      paths: this.purgePathsForEntity(entityType),
      reason: `unpublish:${entityType}`,
      triggeredByUserId: actor.userId,
      requestId: meta.requestId,
    });

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_CONTENT_UNPUBLISHED',
      resource: RESOURCES.CONTENT,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { entityType, reason, version: updated.version },
    });

    return updated;
  }

  async rollbackEntity(
    actor: AuthenticatedUser,
    entityType: ContentEntityType,
    id: string,
    input: RollbackContentInput,
    meta: ContentRequestMeta,
  ) {
    this.assertMfaVerified(actor);
    const existing = await this.getEntity(actor, entityType, id);

    const targetVersion = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      (tx) =>
        tx.publicContentVersion.findUnique({
          where: {
            entityType_entityId_versionNumber: {
              entityType,
              entityId: id,
              versionNumber: input.versionNumber,
            },
          },
        }),
    );

    if (!targetVersion) {
      throw new NotFoundException({
        code: ERROR_CODES.NOT_FOUND,
        message: `Version ${input.versionNumber} not found for ${entityType}`,
      });
    }

    if (input.immediatePublish && !actor.roleCodes.includes(ROLE_CODES.PRINCIPAL)) {
      this.assertNotSelfApproval(actor, existing);
    }

    const snap = targetVersion.snapshotJson as Record<string, unknown>;
    const restoredFields = this.pickRestorableFields(entityType, snap);
    const now = new Date();
    const targetStatus: ContentStatus = input.immediatePublish ? 'PUBLISHED' : 'DRAFT';

    const updated = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        const delegate = this.getDelegate(tx, entityType);
        const nextVer = existing.version + 1;
        const row = await delegate.update({
          where: { id },
          data: {
            ...restoredFields,
            status: targetStatus,
            lastEditedById: actor.userId,
            ...(input.immediatePublish
              ? { publishedById: actor.userId, publishedAt: now }
              : { submittedById: null }),
            version: nextVer,
          },
        });
        await this.repo.appendVersionTx(tx, {
          entityType,
          entityId: id,
          versionNumber: nextVer,
          action: 'ROLLBACK',
          snapshotJson: row,
          changeNote: `Rollback to v${input.versionNumber}: ${input.changeNote}`,
          actorUserId: actor.userId,
        });
        return row;
      },
    );

    if (input.immediatePublish || existing.status === 'PUBLISHED') {
      await this.purgeService.requestPurge({
        paths: this.purgePathsForEntity(entityType),
        reason: `rollback:${entityType}:v${input.versionNumber}`,
        triggeredByUserId: actor.userId,
        requestId: meta.requestId,
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_CONTENT_ROLLBACK',
      resource: RESOURCES.CONTENT,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: {
        entityType,
        restoredVersion: input.versionNumber,
        newVersion: updated.version,
        immediatePublish: input.immediatePublish,
      },
    });

    return updated;
  }

  async softDeleteEntity(
    actor: AuthenticatedUser,
    entityType: ContentEntityType,
    id: string,
    meta: ContentRequestMeta,
  ) {
    this.assertMfaVerified(actor);
    const existing = await this.getEntity(actor, entityType, id);
    const now = new Date();
    const updated = await this.repo.withActorTx(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      async (tx) => {
        const delegate = this.getDelegate(tx, entityType);
        const nextVer = existing.version + 1;
        const row = await delegate.update({
          where: { id },
          data: {
            status: 'UNPUBLISHED',
            deletedAt: now,
            deletedById: actor.userId,
            version: nextVer,
          },
        });
        await this.repo.appendVersionTx(tx, {
          entityType,
          entityId: id,
          versionNumber: nextVer,
          action: 'UNPUBLISH',
          snapshotJson: row,
          changeNote: 'Soft deleted',
          actorUserId: actor.userId,
        });
        return row;
      },
    );

    if (existing.status === 'PUBLISHED') {
      await this.purgeService.requestPurge({
        paths: this.purgePathsForEntity(entityType),
        reason: `delete:${entityType}`,
        triggeredByUserId: actor.userId,
        requestId: meta.requestId,
      });
    }

    await this.audit.log({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorRole: actor.roleCodes.join(','),
      action: 'PUBLIC_CONTENT_DELETED',
      resource: RESOURCES.CONTENT,
      resourceId: id,
      status: 'SUCCESS',
      ...meta,
      metadata: { entityType },
    });

    return updated;
  }

  listVersions(
    actor: AuthenticatedUser,
    entityType: ContentEntityType,
    id: string,
    query?: Partial<PaginationQuery>,
  ) {
    return this.repo.listVersions(
      { userId: actor.userId, roleCodes: actor.roleCodes },
      entityType,
      id,
      query,
    );
  }

  // --------------------------------------------------------------------------
  // Internal helpers
  // --------------------------------------------------------------------------

  private async saveSimpleEntity(
    actor: AuthenticatedUser,
    entityType: ContentEntityType,
    data: Record<string, unknown>,
    meta: ContentRequestMeta,
    id?: string,
  ) {
    try {
      const res = await this.repo.withActorTx(
        { userId: actor.userId, roleCodes: actor.roleCodes },
        (tx) => this.saveRecordTx(tx, entityType, data, actor.userId, id),
      );

      await this.audit.log({
        actorUserId: actor.userId,
        actorEmail: actor.email,
        actorRole: actor.roleCodes.join(','),
        action: res.created ? 'PUBLIC_CONTENT_CREATED' : 'PUBLIC_CONTENT_UPDATED',
        resource: RESOURCES.CONTENT,
        resourceId: res.record.id,
        status: 'SUCCESS',
        ...meta,
        metadata: { entityType, version: res.record.version },
      });

      return res.record;
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') {
        throw new ConflictException({
          code: ERROR_CODES.CONFLICT,
          message: 'A content entry with this slug or code already exists',
        });
      }
      throw err;
    }
  }

  private async saveRecordTx(
    tx: Prisma.TransactionClient,
    entityType: ContentEntityType,
    data: Record<string, unknown>,
    actorUserId: string,
    id?: string,
  ): Promise<{ record: WorkflowRecord; created: boolean }> {
    const delegate = this.getDelegate(tx, entityType);
    if (id) {
      const existing = await delegate.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new NotFoundException({ code: ERROR_CODES.NOT_FOUND, message: 'Content item not found' });
      }
      const nextVer = existing.version + 1;
      const updated = await delegate.update({
        where: { id },
        data: {
          ...data,
          status: 'DRAFT',
          lastEditedById: actorUserId,
          submittedById: null,
          version: nextVer,
        },
      });
      await this.repo.appendVersionTx(tx, {
        entityType,
        entityId: updated.id,
        versionNumber: nextVer,
        action: 'UPDATE',
        snapshotJson: updated,
        actorUserId,
      });
      return { record: updated, created: false };
    }

    const created = await delegate.create({
      data: {
        ...data,
        status: 'DRAFT',
        authorId: actorUserId,
        lastEditedById: actorUserId,
        version: 1,
      },
    });
    await this.repo.appendVersionTx(tx, {
      entityType,
      entityId: created.id,
      versionNumber: 1,
      action: 'CREATE',
      snapshotJson: created,
      actorUserId,
    });
    return { record: created, created: true };
  }

  private getDelegate(tx: Prisma.TransactionClient, entityType: ContentEntityType): {
    findMany: (args: Record<string, unknown>) => Promise<WorkflowRecord[]>;
    findFirst: (args: Record<string, unknown>) => Promise<WorkflowRecord | null>;
    count: (args: Record<string, unknown>) => Promise<number>;
    create: (args: Record<string, unknown>) => Promise<WorkflowRecord>;
    update: (args: Record<string, unknown>) => Promise<WorkflowRecord>;
  } {
    const map: Record<ContentEntityType, unknown> = {
      SITE_SETTINGS: tx.publicSiteSetting,
      PAGE: tx.publicPage,
      NEWS: tx.publicNewsPost,
      EVENT: tx.publicEvent,
      NOTICE: tx.publicNotice,
      GALLERY_ALBUM: tx.publicGalleryAlbum,
      GALLERY_ITEM: tx.publicGalleryItem,
      DOWNLOAD: tx.publicDownload,
      STAFF_DIRECTORY: tx.publicStaffDirectory,
      TESTIMONIAL: tx.publicTestimonial,
      JOB_POSTING: tx.publicJobPosting,
    };
    return map[entityType] as never;
  }

  private extractScannableStrings(
    _entityType: ContentEntityType,
    record: Record<string, unknown>,
  ): Array<string | null | undefined> {
    const keys = [
      'titleEn',
      'titleHi',
      'summaryEn',
      'summaryHi',
      'excerptEn',
      'excerptHi',
      'bodyEn',
      'bodyHi',
      'descriptionEn',
      'descriptionHi',
      'captionEn',
      'captionHi',
      'quoteEn',
      'quoteHi',
      'attributionName',
      'seoTitleEn',
      'seoTitleHi',
      'seoDescEn',
      'seoDescHi',
    ];
    return keys.map((k) => (typeof record[k] === 'string' ? (record[k] as string) : null));
  }

  private pickRestorableFields(
    entityType: ContentEntityType,
    snap: Record<string, unknown>,
  ): Record<string, unknown> {
    const byType: Record<ContentEntityType, string[]> = {
      SITE_SETTINGS: [
        'schoolNameEn', 'schoolNameHi', 'taglineEn', 'taglineHi',
        'boardAffiliationPlaceholder', 'udiseCodePlaceholder', 'addressEn', 'addressHi',
        'officialPhone', 'officialEmail', 'admissionsEmail',
        'grievanceOfficerName', 'grievanceOfficerEmail', 'grievanceOfficerPhone',
        'mapLinkUrl', 'socialLinksJson', 'logoMediaId',
      ],
      PAGE: ['slug', 'pageType', 'titleEn', 'titleHi', 'summaryEn', 'summaryHi', 'bodyEn', 'bodyHi', 'seoTitleEn', 'seoTitleHi', 'seoDescEn', 'seoDescHi'],
      NEWS: ['slug', 'category', 'titleEn', 'titleHi', 'excerptEn', 'excerptHi', 'bodyEn', 'bodyHi', 'coverMediaId', 'containsIdentifiableMinor'],
      EVENT: ['slug', 'category', 'titleEn', 'titleHi', 'descriptionEn', 'descriptionHi', 'locationEn', 'locationHi', 'startsAt', 'endsAt', 'isAllDay'],
      NOTICE: ['slug', 'noticeNumber', 'category', 'titleEn', 'titleHi', 'bodyEn', 'bodyHi', 'attachmentDownloadId'],
      GALLERY_ALBUM: ['slug', 'titleEn', 'titleHi', 'descriptionEn', 'descriptionHi', 'eventDate', 'coverMediaId'],
      GALLERY_ITEM: ['albumId', 'mediaAssetId', 'captionEn', 'captionHi', 'subjectType', 'containsIdentifiableMinor', 'sortOrder'],
      DOWNLOAD: ['slug', 'category', 'titleEn', 'titleHi', 'descriptionEn', 'descriptionHi', 'academicYearLabel', 'mediaAssetId'],
      STAFF_DIRECTORY: ['slug', 'staffProfileId', 'displayNameEn', 'displayNameHi', 'roleTitleEn', 'roleTitleHi', 'departmentEn', 'departmentHi', 'bioEn', 'bioHi', 'officialEmail', 'photoMediaId', 'staffConsentGranted', 'sortOrder'],
      TESTIMONIAL: ['publicCode', 'quoteEn', 'quoteHi', 'attributionName', 'attributionRoleEn', 'attributionRoleHi', 'consentRecorded', 'sortOrder'],
      JOB_POSTING: ['slug', 'titleEn', 'titleHi', 'departmentEn', 'departmentHi', 'employmentType', 'summaryEn', 'summaryHi', 'descriptionEn', 'descriptionHi', 'closingDate'],
    };
    const out: Record<string, unknown> = {};
    for (const key of byType[entityType]) {
      if (snap[key] !== undefined) {
        out[key] = snap[key];
      }
    }
    return out;
  }
}
