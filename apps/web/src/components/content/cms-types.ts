import type { ContentEntityTypeValue, ContentStatusValue } from '@sms/shared';

export type CmsTab = ContentEntityTypeValue | 'MEDIA';

export interface MediaAssetDto {
  id: string;
  publicKey: string;
  assetKind: 'IMAGE' | 'PDF';
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  altEn: string;
  altHi: string;
  containsIdentifiableMinor: boolean;
  scanStatus: 'PENDING' | 'CLEAN' | 'QUARANTINED';
  isPubliclyServable: boolean;
  createdAt: string;
}

export interface CmsEntityRecord {
  id: string;
  status: ContentStatusValue;
  version: number;
  authorId: string;
  lastEditedById: string;
  submittedById: string | null;
  publishedById: string | null;
  publishedAt: string | null;
  publishAt: string | null;
  unpublishAt: string | null;
  unpublishedReason?: string | null;
  createdAt: string;
  updatedAt: string;
  slug?: string;
  publicCode?: string;
  titleEn?: string;
  titleHi?: string;
  captionEn?: string;
  captionHi?: string;
  displayNameEn?: string;
  displayNameHi?: string;
  attributionName?: string;
  schoolNameEn?: string;
  schoolNameHi?: string;
  noticeNumber?: string;
  consentStatus?: 'ANONYMOUS_GROUP' | 'CONSENTED' | 'MISSING_TAGS' | 'WITHDRAWN_OR_MISSING';
  taggedStudentIds?: string[];
  [key: string]: unknown;
}

export interface ContentVersionRecord {
  id: string;
  entityType: ContentEntityTypeValue;
  entityId: string;
  versionNumber: number;
  action: string;
  snapshotJson: Record<string, unknown>;
  changeNote: string | null;
  actorUserId: string;
  createdAt: string;
}

export interface PiiScanMatch {
  category: string;
  maskedHint: string;
}

export const CMS_ENTITY_ENDPOINT_MAP: Record<ContentEntityTypeValue, string> = {
  SITE_SETTINGS: '/content/site-settings',
  PAGE: '/content/pages',
  NEWS: '/content/news',
  EVENT: '/content/events',
  NOTICE: '/content/notices',
  GALLERY_ALBUM: '/content/gallery/albums',
  GALLERY_ITEM: '/content/gallery/items',
  DOWNLOAD: '/content/downloads',
  STAFF_DIRECTORY: '/content/staff-directory',
  TESTIMONIAL: '/content/testimonials',
  JOB_POSTING: '/content/job-postings',
};

export const ALL_CMS_TABS: CmsTab[] = [
  'SITE_SETTINGS',
  'PAGE',
  'NEWS',
  'EVENT',
  'NOTICE',
  'GALLERY_ALBUM',
  'GALLERY_ITEM',
  'DOWNLOAD',
  'STAFF_DIRECTORY',
  'TESTIMONIAL',
  'JOB_POSTING',
  'MEDIA',
];

export function statusBadgeTone(
  status: ContentStatusValue,
): 'default' | 'warning' | 'danger' | 'success' {
  switch (status) {
    case 'PUBLISHED':
      return 'success';
    case 'IN_REVIEW':
    case 'APPROVED_SCHEDULED':
      return 'warning';
    case 'UNPUBLISHED':
      return 'danger';
    default:
      return 'default';
  }
}

export function consentBadgeTone(
  consentStatus: CmsEntityRecord['consentStatus'],
): 'default' | 'warning' | 'danger' | 'success' {
  switch (consentStatus) {
    case 'CONSENTED':
      return 'success';
    case 'WITHDRAWN_OR_MISSING':
      return 'danger';
    case 'MISSING_TAGS':
      return 'warning';
    default:
      return 'default';
  }
}

export function getEntityDisplayTitle(item: CmsEntityRecord, locale: string): string {
  const isHi = locale === 'hi';
  return (
    (isHi ? item.titleHi : item.titleEn) ??
    item.titleEn ??
    (isHi ? item.captionHi : item.captionEn) ??
    item.captionEn ??
    (isHi ? item.displayNameHi : item.displayNameEn) ??
    item.displayNameEn ??
    (isHi ? item.schoolNameHi : item.schoolNameEn) ??
    item.schoolNameEn ??
    item.attributionName ??
    item.slug ??
    item.publicCode ??
    item.id
  );
}
