import { z } from 'zod';
import { containsCrLfOrNull } from '../utils/template.util';

export const contentStatusEnum = z.enum([
  'DRAFT',
  'IN_REVIEW',
  'APPROVED_SCHEDULED',
  'PUBLISHED',
  'UNPUBLISHED',
]);

export const pageTypeEnum = z.enum([
  'ABOUT',
  'ACADEMICS',
  'ADMISSIONS_INFO',
  'FACILITIES',
  'PRIVACY',
  'TERMS',
  'ACCESSIBILITY',
  'CUSTOM',
]);

export const newsCategoryEnum = z.enum([
  'ACHIEVEMENT',
  'CAMPUS',
  'ACADEMIC',
  'SPORTS',
  'COMMUNITY',
]);

export const eventCategoryEnum = z.enum([
  'ACADEMIC',
  'CULTURAL',
  'SPORTS',
  'HOLIDAY',
  'ADMISSIONS',
]);

export const noticeCategoryEnum = z.enum([
  'GENERAL',
  'ADMISSIONS',
  'EXAM',
  'HOLIDAY',
  'TENDER',
  'SAFETY',
]);

export const gallerySubjectTypeEnum = z.enum([
  'ANONYMOUS_GROUP',
  'CAMPUS_EVENT',
  'IDENTIFIABLE_STUDENT',
  'CONSENTED_STAFF',
]);

export const downloadCategoryEnum = z.enum([
  'PROSPECTUS',
  'CALENDAR',
  'FEE_SCHEDULE',
  'DISCLOSURE',
  'FORM',
  'SYLLABUS',
]);

export const employmentTypeEnum = z.enum(['FULL_TIME', 'PART_TIME', 'CONTRACT']);

export const mediaAssetKindEnum = z.enum(['IMAGE', 'PDF']);

export const mediaScanStatusEnum = z.enum(['PENDING', 'CLEAN', 'QUARANTINED']);

export const contentEntityTypeEnum = z.enum([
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
]);

export const contactStatusEnum = z.enum(['NEW', 'IN_PROGRESS', 'RESOLVED', 'SPAM']);

export const careerApplicationStatusEnum = z.enum(['NEW', 'SHORTLISTED', 'REJECTED', 'HIRED']);

export const publicMediaVariantEnum = z.enum([
  '320w.webp',
  '640w.webp',
  '1280w.webp',
  '640w.jpg',
  'og.jpg',
]);

export const publicLocaleEnum = z.enum(['en', 'hi']);

const slugRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const safeSlugSchema = z
  .string()
  .trim()
  .min(2)
  .max(100)
  .regex(slugRegex, 'Slug must use lowercase alphanumeric segments separated by hyphens');

const noCrLfString = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !containsCrLfOrNull(v), 'Invalid control characters');

const safeHttpsUrlSchema = z
  .string()
  .trim()
  .url()
  .max(500)
  .refine((v) => v.startsWith('https://'), 'External URL must use https://');

// Public Read Queries (bounded pagination & search)
export const publicListQuerySchema = z.object({
  locale: publicLocaleEnum.default('en'),
  page: z.coerce.number().int().min(1).max(100).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
  category: z.string().trim().max(40).optional(),
});

export const publicEventsQuerySchema = z.object({
  locale: publicLocaleEnum.default('en'),
  page: z.coerce.number().int().min(1).max(100).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  category: eventCategoryEnum.optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

export const publicSearchQuerySchema = z.object({
  q: z.string().trim().min(2).max(80),
  locale: publicLocaleEnum.default('en'),
  limit: z.coerce.number().int().min(1).max(20).default(12),
});

// CMS Write / Update Schemas
export const upsertSiteSettingsSchema = z.object({
  schoolNameEn: noCrLfString(2, 160),
  schoolNameHi: noCrLfString(2, 160),
  taglineEn: noCrLfString(2, 240),
  taglineHi: noCrLfString(2, 240),
  boardAffiliationPlaceholder: noCrLfString(2, 200),
  udiseCodePlaceholder: noCrLfString(2, 80),
  addressEn: z.string().trim().min(5).max(400),
  addressHi: z.string().trim().min(5).max(400),
  officialPhone: noCrLfString(6, 32),
  officialEmail: z.string().trim().email().max(160),
  admissionsEmail: z.string().trim().email().max(160),
  grievanceOfficerName: noCrLfString(2, 120),
  grievanceOfficerEmail: z.string().trim().email().max(160),
  grievanceOfficerPhone: noCrLfString(6, 32),
  mapLinkUrl: safeHttpsUrlSchema.optional().nullable(),
  socialLinksJson: z
    .record(z.enum(['youtube', 'instagram', 'linkedin', 'x', 'facebook']), safeHttpsUrlSchema)
    .optional(),
  logoMediaId: z.string().uuid().optional().nullable(),
});

export const upsertPageSchema = z.object({
  slug: safeSlugSchema,
  pageType: pageTypeEnum,
  titleEn: noCrLfString(2, 180),
  titleHi: noCrLfString(2, 180),
  summaryEn: z.string().trim().max(500).optional(),
  summaryHi: z.string().trim().max(500).optional(),
  bodyEn: z.string().trim().min(1).max(32_000),
  bodyHi: z.string().trim().min(1).max(32_000),
  seoTitleEn: noCrLfString(2, 160).optional(),
  seoTitleHi: noCrLfString(2, 160).optional(),
  seoDescEn: z.string().trim().max(320).optional(),
  seoDescHi: z.string().trim().max(320).optional(),
});

export const upsertNewsSchema = z.object({
  slug: safeSlugSchema,
  category: newsCategoryEnum,
  titleEn: noCrLfString(2, 180),
  titleHi: noCrLfString(2, 180),
  excerptEn: z.string().trim().min(2).max(500),
  excerptHi: z.string().trim().min(2).max(500),
  bodyEn: z.string().trim().min(1).max(32_000),
  bodyHi: z.string().trim().min(1).max(32_000),
  coverMediaId: z.string().uuid().optional().nullable(),
  containsIdentifiableMinor: z.boolean().default(false),
  taggedStudentIds: z.array(z.string().uuid()).max(30).default([]),
});

export const upsertEventSchema = z.object({
  slug: safeSlugSchema,
  category: eventCategoryEnum,
  titleEn: noCrLfString(2, 180),
  titleHi: noCrLfString(2, 180),
  descriptionEn: z.string().trim().min(2).max(16_000),
  descriptionHi: z.string().trim().min(2).max(16_000),
  locationEn: noCrLfString(2, 200),
  locationHi: noCrLfString(2, 200),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  isAllDay: z.boolean().default(false),
});

export const upsertNoticeSchema = z.object({
  slug: safeSlugSchema,
  noticeNumber: noCrLfString(2, 60),
  category: noticeCategoryEnum,
  titleEn: noCrLfString(2, 180),
  titleHi: noCrLfString(2, 180),
  bodyEn: z.string().trim().min(2).max(16_000),
  bodyHi: z.string().trim().min(2).max(16_000),
  attachmentDownloadId: z.string().uuid().optional().nullable(),
});

export const upsertGalleryAlbumSchema = z.object({
  slug: safeSlugSchema,
  titleEn: noCrLfString(2, 160),
  titleHi: noCrLfString(2, 160),
  descriptionEn: z.string().trim().max(1000).optional(),
  descriptionHi: z.string().trim().max(1000).optional(),
  eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  coverMediaId: z.string().uuid().optional().nullable(),
});

export const upsertGalleryItemSchema = z.object({
  albumId: z.string().uuid(),
  mediaAssetId: z.string().uuid(),
  captionEn: z.string().trim().min(2).max(300),
  captionHi: z.string().trim().min(2).max(300),
  subjectType: gallerySubjectTypeEnum.default('ANONYMOUS_GROUP'),
  containsIdentifiableMinor: z.boolean().default(false),
  taggedStudentIds: z.array(z.string().uuid()).max(30).default([]),
  sortOrder: z.coerce.number().int().min(0).max(500).default(0),
});

export const upsertDownloadSchema = z.object({
  slug: safeSlugSchema,
  category: downloadCategoryEnum,
  titleEn: noCrLfString(2, 180),
  titleHi: noCrLfString(2, 180),
  descriptionEn: z.string().trim().max(800).optional(),
  descriptionHi: z.string().trim().max(800).optional(),
  academicYearLabel: noCrLfString(2, 40),
  mediaAssetId: z.string().uuid(),
});

export const upsertStaffDirectorySchema = z.object({
  slug: safeSlugSchema,
  staffProfileId: z.string().uuid().optional().nullable(),
  displayNameEn: noCrLfString(2, 140),
  displayNameHi: noCrLfString(2, 140),
  roleTitleEn: noCrLfString(2, 140),
  roleTitleHi: noCrLfString(2, 140),
  departmentEn: noCrLfString(2, 120),
  departmentHi: noCrLfString(2, 120),
  bioEn: z.string().trim().min(2).max(2000),
  bioHi: z.string().trim().min(2).max(2000),
  officialEmail: z.string().trim().email().max(160),
  photoMediaId: z.string().uuid().optional().nullable(),
  staffConsentGranted: z.literal(true, {
    error: 'Explicit staff consent is required before adding to the public directory',
  }),
  sortOrder: z.coerce.number().int().min(0).max(500).default(0),
});

export const upsertTestimonialSchema = z.object({
  publicCode: safeSlugSchema,
  quoteEn: z.string().trim().min(10).max(1000),
  quoteHi: z.string().trim().min(10).max(1000),
  attributionName: noCrLfString(2, 120),
  attributionRoleEn: noCrLfString(2, 120),
  attributionRoleHi: noCrLfString(2, 120),
  consentRecorded: z.literal(true, {
    error: 'Recorded consent is required before publishing testimonials',
  }),
  sortOrder: z.coerce.number().int().min(0).max(500).default(0),
});

export const upsertJobPostingSchema = z.object({
  slug: safeSlugSchema,
  titleEn: noCrLfString(2, 180),
  titleHi: noCrLfString(2, 180),
  departmentEn: noCrLfString(2, 120),
  departmentHi: noCrLfString(2, 120),
  employmentType: employmentTypeEnum,
  summaryEn: z.string().trim().min(5).max(500),
  summaryHi: z.string().trim().min(5).max(500),
  descriptionEn: z.string().trim().min(10).max(16_000),
  descriptionHi: z.string().trim().min(10).max(16_000),
  closingDate: z.string().datetime(),
});

// Media upload schemas (images & PDFs; SVG strictly forbidden)
export const presignPublicMediaSchema = z.object({
  assetKind: mediaAssetKindEnum,
  fileName: noCrLfString(1, 180),
  declaredMimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  sizeBytes: z.coerce.number().int().min(64).max(15 * 1024 * 1024),
  altEn: noCrLfString(2, 300),
  altHi: noCrLfString(2, 300),
});

export const finalizePublicMediaSchema = z.object({
  contentBase64: z.string().min(8).max(21_000_000).optional(),
});

// Workflow actions
export const submitContentSchema = z.object({
  changeNote: noCrLfString(3, 300).optional(),
  acknowledgePiiReview: z.boolean().default(false),
});

export const publishContentSchema = z.object({
  publishAt: z.string().datetime().optional(),
  unpublishAt: z.string().datetime().optional(),
  changeNote: noCrLfString(3, 300).optional(),
  acknowledgePiiReview: z.boolean().default(false),
});

export const rejectContentSchema = z.object({
  reason: noCrLfString(5, 400),
});

export const emergencyPublishNoticeSchema = z.object({
  emergencyReason: noCrLfString(10, 400),
  unpublishAt: z.string().datetime().optional(),
  acknowledgePiiReview: z.boolean().default(false),
});

export const rollbackContentSchema = z.object({
  versionNumber: z.coerce.number().int().min(1),
  changeNote: noCrLfString(5, 300),
  immediatePublish: z.boolean().default(false),
});

// Public Contact & Careers Forms
export const publicContactSubmitSchema = z.object({
  senderName: noCrLfString(2, 120),
  senderEmail: z.string().trim().email().max(160),
  senderPhone: noCrLfString(7, 24).optional(),
  subject: noCrLfString(3, 180),
  message: z.string().trim().min(10).max(3000),
  locale: publicLocaleEnum.default('en'),
  websiteUrl: z.string().max(120).optional(), // honeypot (must stay empty)
  captchaChallengeId: z.string().trim().min(8).max(128),
  captchaAnswer: z.string().trim().min(1).max(32),
  captchaSignature: z.string().trim().min(16).max(128),
});

export const publicCareerApplySchema = z.object({
  jobPostingSlug: safeSlugSchema,
  applicantName: noCrLfString(2, 120),
  applicantEmail: z.string().trim().email().max(160),
  applicantPhone: noCrLfString(7, 24),
  coverNote: z.string().trim().min(10).max(3000),
  resumeFileName: noCrLfString(1, 180),
  resumeMimeType: z.enum(['application/pdf']),
  resumeBase64: z.string().min(16).max(7_000_000),
  consentAccepted: z.literal(true, {
    error: 'Consent is required to process your career application',
  }),
  websiteUrl: z.string().max(120).optional(), // honeypot (must stay empty)
  captchaChallengeId: z.string().trim().min(8).max(128),
  captchaAnswer: z.string().trim().min(1).max(32),
  captchaSignature: z.string().trim().min(16).max(128),
});

export const updateContactInboxSchema = z.object({
  status: contactStatusEnum,
  internalNotes: z.string().trim().max(1000).optional(),
});

export const updateCareerApplicationSchema = z.object({
  status: careerApplicationStatusEnum,
  internalNotes: z.string().trim().max(1000).optional(),
});

export type ContentStatusValue = z.infer<typeof contentStatusEnum>;
export type ContentEntityTypeValue = z.infer<typeof contentEntityTypeEnum>;
export type PublicMediaVariant = z.infer<typeof publicMediaVariantEnum>;
export type PublicListQuery = z.infer<typeof publicListQuerySchema>;
export type PublicEventsQuery = z.infer<typeof publicEventsQuerySchema>;
export type PublicSearchQuery = z.infer<typeof publicSearchQuerySchema>;
export type UpsertSiteSettingsInput = z.infer<typeof upsertSiteSettingsSchema>;
export type UpsertPageInput = z.infer<typeof upsertPageSchema>;
export type UpsertNewsInput = z.infer<typeof upsertNewsSchema>;
export type UpsertEventInput = z.infer<typeof upsertEventSchema>;
export type UpsertNoticeInput = z.infer<typeof upsertNoticeSchema>;
export type UpsertGalleryAlbumInput = z.infer<typeof upsertGalleryAlbumSchema>;
export type UpsertGalleryItemInput = z.infer<typeof upsertGalleryItemSchema>;
export type UpsertDownloadInput = z.infer<typeof upsertDownloadSchema>;
export type UpsertStaffDirectoryInput = z.infer<typeof upsertStaffDirectorySchema>;
export type UpsertTestimonialInput = z.infer<typeof upsertTestimonialSchema>;
export type UpsertJobPostingInput = z.infer<typeof upsertJobPostingSchema>;
export type PresignPublicMediaInput = z.infer<typeof presignPublicMediaSchema>;
export type FinalizePublicMediaInput = z.infer<typeof finalizePublicMediaSchema>;
export type SubmitContentInput = z.infer<typeof submitContentSchema>;
export type PublishContentInput = z.infer<typeof publishContentSchema>;
export type RejectContentInput = z.infer<typeof rejectContentSchema>;
export type EmergencyPublishNoticeInput = z.infer<typeof emergencyPublishNoticeSchema>;
export type RollbackContentInput = z.infer<typeof rollbackContentSchema>;
export type PublicContactSubmitInput = z.infer<typeof publicContactSubmitSchema>;
export type PublicCareerApplyInput = z.infer<typeof publicCareerApplySchema>;
export type UpdateContactInboxInput = z.infer<typeof updateContactInboxSchema>;
export type UpdateCareerApplicationInput = z.infer<typeof updateCareerApplicationSchema>;
