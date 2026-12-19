-- 1. Enums for Public Website CMS & Public Inbox
CREATE TYPE "ContentStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'APPROVED_SCHEDULED', 'PUBLISHED', 'UNPUBLISHED');
CREATE TYPE "PageType" AS ENUM ('ABOUT', 'ACADEMICS', 'ADMISSIONS_INFO', 'FACILITIES', 'PRIVACY', 'TERMS', 'ACCESSIBILITY', 'CUSTOM');
CREATE TYPE "NewsCategory" AS ENUM ('ACHIEVEMENT', 'CAMPUS', 'ACADEMIC', 'SPORTS', 'COMMUNITY');
CREATE TYPE "EventCategory" AS ENUM ('ACADEMIC', 'CULTURAL', 'SPORTS', 'HOLIDAY', 'ADMISSIONS');
CREATE TYPE "NoticeCategory" AS ENUM ('GENERAL', 'ADMISSIONS', 'EXAM', 'HOLIDAY', 'TENDER', 'SAFETY');
CREATE TYPE "GallerySubjectType" AS ENUM ('ANONYMOUS_GROUP', 'CAMPUS_EVENT', 'IDENTIFIABLE_STUDENT', 'CONSENTED_STAFF');
CREATE TYPE "DownloadCategory" AS ENUM ('PROSPECTUS', 'CALENDAR', 'FEE_SCHEDULE', 'DISCLOSURE', 'FORM', 'SYLLABUS');
CREATE TYPE "EmploymentType" AS ENUM ('FULL_TIME', 'PART_TIME', 'CONTRACT');
CREATE TYPE "MediaAssetKind" AS ENUM ('IMAGE', 'PDF');
CREATE TYPE "MediaScanStatus" AS ENUM ('PENDING', 'CLEAN', 'QUARANTINED');
CREATE TYPE "ContentEntityType" AS ENUM ('SITE_SETTINGS', 'PAGE', 'NEWS', 'EVENT', 'NOTICE', 'GALLERY_ALBUM', 'GALLERY_ITEM', 'DOWNLOAD', 'STAFF_DIRECTORY', 'TESTIMONIAL', 'JOB_POSTING');
CREATE TYPE "ContentVersionAction" AS ENUM ('CREATE', 'UPDATE', 'SUBMIT', 'REJECT', 'PUBLISH', 'SCHEDULE', 'EMERGENCY_PUBLISH', 'UNPUBLISH', 'ROLLBACK', 'CONSENT_AUTO_UNPUBLISH');
CREATE TYPE "ContactStatus" AS ENUM ('NEW', 'IN_PROGRESS', 'RESOLVED', 'SPAM');
CREATE TYPE "CareerApplicationStatus" AS ENUM ('NEW', 'SHORTLISTED', 'REJECTED', 'HIRED');

-- 2. Dedicated Public CMS & Public Inbox Tables (all strictly separate from core student/HR/fee tables)
CREATE TABLE "public_media_assets" (
    "id" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "assetKind" "MediaAssetKind" NOT NULL,
    "originalObjectKey" TEXT NOT NULL,
    "variantsJson" JSONB,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "altEn" TEXT NOT NULL,
    "altHi" TEXT NOT NULL,
    "containsIdentifiableMinor" BOOLEAN NOT NULL DEFAULT false,
    "scanStatus" "MediaScanStatus" NOT NULL DEFAULT 'PENDING',
    "isPubliclyServable" BOOLEAN NOT NULL DEFAULT false,
    "uploadedById" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_media_assets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_site_settings" (
    "id" TEXT NOT NULL,
    "schoolNameEn" TEXT NOT NULL,
    "schoolNameHi" TEXT NOT NULL,
    "taglineEn" TEXT NOT NULL,
    "taglineHi" TEXT NOT NULL,
    "boardAffiliationPlaceholder" TEXT NOT NULL,
    "udiseCodePlaceholder" TEXT NOT NULL,
    "addressEn" TEXT NOT NULL,
    "addressHi" TEXT NOT NULL,
    "officialPhone" TEXT NOT NULL,
    "officialEmail" TEXT NOT NULL,
    "admissionsEmail" TEXT NOT NULL,
    "grievanceOfficerName" TEXT NOT NULL,
    "grievanceOfficerEmail" TEXT NOT NULL,
    "grievanceOfficerPhone" TEXT NOT NULL,
    "mapLinkUrl" TEXT,
    "socialLinksJson" JSONB,
    "logoMediaId" TEXT,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMP(3),
    "unpublishAt" TIMESTAMP(3),
    "authorId" TEXT NOT NULL,
    "lastEditedById" TEXT NOT NULL,
    "submittedById" TEXT,
    "publishedById" TEXT,
    "publishedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_site_settings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_pages" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "pageType" "PageType" NOT NULL,
    "titleEn" TEXT NOT NULL,
    "titleHi" TEXT NOT NULL,
    "summaryEn" TEXT,
    "summaryHi" TEXT,
    "bodyEn" TEXT NOT NULL,
    "bodyHi" TEXT NOT NULL,
    "seoTitleEn" TEXT,
    "seoTitleHi" TEXT,
    "seoDescEn" TEXT,
    "seoDescHi" TEXT,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMP(3),
    "unpublishAt" TIMESTAMP(3),
    "authorId" TEXT NOT NULL,
    "lastEditedById" TEXT NOT NULL,
    "submittedById" TEXT,
    "publishedById" TEXT,
    "publishedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_pages_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_news_posts" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "category" "NewsCategory" NOT NULL,
    "titleEn" TEXT NOT NULL,
    "titleHi" TEXT NOT NULL,
    "excerptEn" TEXT NOT NULL,
    "excerptHi" TEXT NOT NULL,
    "bodyEn" TEXT NOT NULL,
    "bodyHi" TEXT NOT NULL,
    "coverMediaId" TEXT,
    "containsIdentifiableMinor" BOOLEAN NOT NULL DEFAULT false,
    "unpublishedReason" TEXT,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMP(3),
    "unpublishAt" TIMESTAMP(3),
    "authorId" TEXT NOT NULL,
    "lastEditedById" TEXT NOT NULL,
    "submittedById" TEXT,
    "publishedById" TEXT,
    "publishedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_news_posts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_events" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "category" "EventCategory" NOT NULL,
    "titleEn" TEXT NOT NULL,
    "titleHi" TEXT NOT NULL,
    "descriptionEn" TEXT NOT NULL,
    "descriptionHi" TEXT NOT NULL,
    "locationEn" TEXT NOT NULL,
    "locationHi" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "isAllDay" BOOLEAN NOT NULL DEFAULT false,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMP(3),
    "unpublishAt" TIMESTAMP(3),
    "authorId" TEXT NOT NULL,
    "lastEditedById" TEXT NOT NULL,
    "submittedById" TEXT,
    "publishedById" TEXT,
    "publishedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_notices" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "noticeNumber" TEXT NOT NULL,
    "category" "NoticeCategory" NOT NULL,
    "titleEn" TEXT NOT NULL,
    "titleHi" TEXT NOT NULL,
    "bodyEn" TEXT NOT NULL,
    "bodyHi" TEXT NOT NULL,
    "attachmentDownloadId" TEXT,
    "isEmergency" BOOLEAN NOT NULL DEFAULT false,
    "emergencyReason" TEXT,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMP(3),
    "unpublishAt" TIMESTAMP(3),
    "authorId" TEXT NOT NULL,
    "lastEditedById" TEXT NOT NULL,
    "submittedById" TEXT,
    "publishedById" TEXT,
    "publishedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_notices_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_gallery_albums" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "titleHi" TEXT NOT NULL,
    "descriptionEn" TEXT,
    "descriptionHi" TEXT,
    "eventDate" DATE NOT NULL,
    "coverMediaId" TEXT,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMP(3),
    "unpublishAt" TIMESTAMP(3),
    "authorId" TEXT NOT NULL,
    "lastEditedById" TEXT NOT NULL,
    "submittedById" TEXT,
    "publishedById" TEXT,
    "publishedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_gallery_albums_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_gallery_items" (
    "id" TEXT NOT NULL,
    "albumId" TEXT NOT NULL,
    "mediaAssetId" TEXT NOT NULL,
    "captionEn" TEXT NOT NULL,
    "captionHi" TEXT NOT NULL,
    "subjectType" "GallerySubjectType" NOT NULL DEFAULT 'ANONYMOUS_GROUP',
    "containsIdentifiableMinor" BOOLEAN NOT NULL DEFAULT false,
    "unpublishedReason" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMP(3),
    "unpublishAt" TIMESTAMP(3),
    "authorId" TEXT NOT NULL,
    "lastEditedById" TEXT NOT NULL,
    "submittedById" TEXT,
    "publishedById" TEXT,
    "publishedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_gallery_items_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_gallery_student_tags" (
    "id" TEXT NOT NULL,
    "galleryItemId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "taggedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "public_gallery_student_tags_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_news_student_tags" (
    "id" TEXT NOT NULL,
    "newsPostId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "taggedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "public_news_student_tags_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_downloads" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "category" "DownloadCategory" NOT NULL,
    "titleEn" TEXT NOT NULL,
    "titleHi" TEXT NOT NULL,
    "descriptionEn" TEXT,
    "descriptionHi" TEXT,
    "academicYearLabel" TEXT NOT NULL,
    "mediaAssetId" TEXT NOT NULL,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMP(3),
    "unpublishAt" TIMESTAMP(3),
    "authorId" TEXT NOT NULL,
    "lastEditedById" TEXT NOT NULL,
    "submittedById" TEXT,
    "publishedById" TEXT,
    "publishedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_downloads_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_staff_directory" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "staffProfileId" TEXT,
    "displayNameEn" TEXT NOT NULL,
    "displayNameHi" TEXT NOT NULL,
    "roleTitleEn" TEXT NOT NULL,
    "roleTitleHi" TEXT NOT NULL,
    "departmentEn" TEXT NOT NULL,
    "departmentHi" TEXT NOT NULL,
    "bioEn" TEXT NOT NULL,
    "bioHi" TEXT NOT NULL,
    "officialEmail" TEXT NOT NULL,
    "photoMediaId" TEXT,
    "staffConsentGranted" BOOLEAN NOT NULL DEFAULT false,
    "consentRecordedAt" TIMESTAMP(3),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMP(3),
    "unpublishAt" TIMESTAMP(3),
    "authorId" TEXT NOT NULL,
    "lastEditedById" TEXT NOT NULL,
    "submittedById" TEXT,
    "publishedById" TEXT,
    "publishedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_staff_directory_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_testimonials" (
    "id" TEXT NOT NULL,
    "publicCode" TEXT NOT NULL,
    "quoteEn" TEXT NOT NULL,
    "quoteHi" TEXT NOT NULL,
    "attributionName" TEXT NOT NULL,
    "attributionRoleEn" TEXT NOT NULL,
    "attributionRoleHi" TEXT NOT NULL,
    "consentRecorded" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMP(3),
    "unpublishAt" TIMESTAMP(3),
    "authorId" TEXT NOT NULL,
    "lastEditedById" TEXT NOT NULL,
    "submittedById" TEXT,
    "publishedById" TEXT,
    "publishedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_testimonials_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_job_postings" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "titleEn" TEXT NOT NULL,
    "titleHi" TEXT NOT NULL,
    "departmentEn" TEXT NOT NULL,
    "departmentHi" TEXT NOT NULL,
    "employmentType" "EmploymentType" NOT NULL,
    "summaryEn" TEXT NOT NULL,
    "summaryHi" TEXT NOT NULL,
    "descriptionEn" TEXT NOT NULL,
    "descriptionHi" TEXT NOT NULL,
    "closingDate" TIMESTAMP(3) NOT NULL,
    "status" "ContentStatus" NOT NULL DEFAULT 'DRAFT',
    "publishAt" TIMESTAMP(3),
    "unpublishAt" TIMESTAMP(3),
    "authorId" TEXT NOT NULL,
    "lastEditedById" TEXT NOT NULL,
    "submittedById" TEXT,
    "publishedById" TEXT,
    "publishedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_job_postings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_content_versions" (
    "id" TEXT NOT NULL,
    "entityType" "ContentEntityType" NOT NULL,
    "entityId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "action" "ContentVersionAction" NOT NULL,
    "snapshotJson" JSONB NOT NULL,
    "changeNote" TEXT,
    "actorUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "public_content_versions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_contact_submissions" (
    "id" TEXT NOT NULL,
    "ticketNumber" TEXT NOT NULL,
    "senderName" TEXT NOT NULL,
    "senderEmail" TEXT NOT NULL,
    "senderPhone" TEXT,
    "subject" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "status" "ContactStatus" NOT NULL DEFAULT 'NEW',
    "assignedToId" TEXT,
    "internalNotes" TEXT,
    "ipHash" TEXT,
    "retentionExpiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "public_contact_submissions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public_career_applications" (
    "id" TEXT NOT NULL,
    "applicationCode" TEXT NOT NULL,
    "jobPostingId" TEXT NOT NULL,
    "applicantName" TEXT NOT NULL,
    "applicantEmail" TEXT NOT NULL,
    "applicantPhone" TEXT NOT NULL,
    "coverNote" TEXT NOT NULL,
    "resumeObjectKey" TEXT NOT NULL,
    "resumeFileName" TEXT NOT NULL,
    "resumeMimeType" TEXT NOT NULL,
    "resumeSizeBytes" INTEGER NOT NULL,
    "resumeSha256" TEXT NOT NULL,
    "status" "CareerApplicationStatus" NOT NULL DEFAULT 'NEW',
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "internalNotes" TEXT,
    "ipHash" TEXT,
    "retentionExpiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "public_career_applications_pkey" PRIMARY KEY ("id")
);

-- 3. Indexes & Foreign Keys
CREATE UNIQUE INDEX "public_media_assets_publicKey_key" ON "public_media_assets"("publicKey");
CREATE INDEX "public_media_assets_isPubliclyServable_deletedAt_idx" ON "public_media_assets"("isPubliclyServable", "deletedAt");
CREATE INDEX "public_site_settings_status_deletedAt_idx" ON "public_site_settings"("status", "deletedAt");
CREATE UNIQUE INDEX "public_pages_slug_key" ON "public_pages"("slug");
CREATE INDEX "public_pages_status_deletedAt_publishAt_idx" ON "public_pages"("status", "deletedAt", "publishAt");
CREATE UNIQUE INDEX "public_news_posts_slug_key" ON "public_news_posts"("slug");
CREATE INDEX "public_news_posts_status_deletedAt_publishAt_idx" ON "public_news_posts"("status", "deletedAt", "publishAt");
CREATE UNIQUE INDEX "public_events_slug_key" ON "public_events"("slug");
CREATE INDEX "public_events_status_deletedAt_startsAt_idx" ON "public_events"("status", "deletedAt", "startsAt");
CREATE UNIQUE INDEX "public_notices_slug_key" ON "public_notices"("slug");
CREATE INDEX "public_notices_status_deletedAt_publishAt_idx" ON "public_notices"("status", "deletedAt", "publishAt");
CREATE UNIQUE INDEX "public_gallery_albums_slug_key" ON "public_gallery_albums"("slug");
CREATE INDEX "public_gallery_albums_status_deletedAt_eventDate_idx" ON "public_gallery_albums"("status", "deletedAt", "eventDate");
CREATE INDEX "public_gallery_items_albumId_status_deletedAt_sortOrder_idx" ON "public_gallery_items"("albumId", "status", "deletedAt", "sortOrder");
CREATE INDEX "public_gallery_student_tags_studentId_idx" ON "public_gallery_student_tags"("studentId");
CREATE UNIQUE INDEX "public_gallery_student_tags_galleryItemId_studentId_key" ON "public_gallery_student_tags"("galleryItemId", "studentId");
CREATE INDEX "public_news_student_tags_studentId_idx" ON "public_news_student_tags"("studentId");
CREATE UNIQUE INDEX "public_news_student_tags_newsPostId_studentId_key" ON "public_news_student_tags"("newsPostId", "studentId");
CREATE UNIQUE INDEX "public_downloads_slug_key" ON "public_downloads"("slug");
CREATE INDEX "public_downloads_status_deletedAt_category_idx" ON "public_downloads"("status", "deletedAt", "category");
CREATE UNIQUE INDEX "public_staff_directory_slug_key" ON "public_staff_directory"("slug");
CREATE INDEX "public_staff_directory_status_deletedAt_staffConsentGranted_idx" ON "public_staff_directory"("status", "deletedAt", "staffConsentGranted", "sortOrder");
CREATE UNIQUE INDEX "public_testimonials_publicCode_key" ON "public_testimonials"("publicCode");
CREATE INDEX "public_testimonials_status_deletedAt_sortOrder_idx" ON "public_testimonials"("status", "deletedAt", "sortOrder");
CREATE UNIQUE INDEX "public_job_postings_slug_key" ON "public_job_postings"("slug");
CREATE INDEX "public_job_postings_status_deletedAt_closingDate_idx" ON "public_job_postings"("status", "deletedAt", "closingDate");
CREATE INDEX "public_content_versions_entityType_entityId_createdAt_idx" ON "public_content_versions"("entityType", "entityId", "createdAt" DESC);
CREATE UNIQUE INDEX "public_content_versions_entityType_entityId_versionNumber_key" ON "public_content_versions"("entityType", "entityId", "versionNumber");
CREATE UNIQUE INDEX "public_contact_submissions_ticketNumber_key" ON "public_contact_submissions"("ticketNumber");
CREATE INDEX "public_contact_submissions_status_deletedAt_createdAt_idx" ON "public_contact_submissions"("status", "deletedAt", "createdAt" DESC);
CREATE INDEX "public_contact_submissions_retentionExpiresAt_idx" ON "public_contact_submissions"("retentionExpiresAt");
CREATE INDEX "public_contact_submissions_senderEmail_idx" ON "public_contact_submissions"("senderEmail");
CREATE UNIQUE INDEX "public_career_applications_applicationCode_key" ON "public_career_applications"("applicationCode");
CREATE INDEX "public_career_applications_jobPostingId_status_deletedAt_idx" ON "public_career_applications"("jobPostingId", "status", "deletedAt");
CREATE INDEX "public_career_applications_retentionExpiresAt_idx" ON "public_career_applications"("retentionExpiresAt");
CREATE INDEX "public_career_applications_applicantEmail_idx" ON "public_career_applications"("applicantEmail");

ALTER TABLE "public_site_settings" ADD CONSTRAINT "public_site_settings_logoMediaId_fkey" FOREIGN KEY ("logoMediaId") REFERENCES "public_media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "public_news_posts" ADD CONSTRAINT "public_news_posts_coverMediaId_fkey" FOREIGN KEY ("coverMediaId") REFERENCES "public_media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "public_notices" ADD CONSTRAINT "public_notices_attachmentDownloadId_fkey" FOREIGN KEY ("attachmentDownloadId") REFERENCES "public_downloads"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "public_gallery_albums" ADD CONSTRAINT "public_gallery_albums_coverMediaId_fkey" FOREIGN KEY ("coverMediaId") REFERENCES "public_media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "public_gallery_items" ADD CONSTRAINT "public_gallery_items_albumId_fkey" FOREIGN KEY ("albumId") REFERENCES "public_gallery_albums"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public_gallery_items" ADD CONSTRAINT "public_gallery_items_mediaAssetId_fkey" FOREIGN KEY ("mediaAssetId") REFERENCES "public_media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "public_gallery_student_tags" ADD CONSTRAINT "public_gallery_student_tags_galleryItemId_fkey" FOREIGN KEY ("galleryItemId") REFERENCES "public_gallery_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public_gallery_student_tags" ADD CONSTRAINT "public_gallery_student_tags_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public_news_student_tags" ADD CONSTRAINT "public_news_student_tags_newsPostId_fkey" FOREIGN KEY ("newsPostId") REFERENCES "public_news_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public_news_student_tags" ADD CONSTRAINT "public_news_student_tags_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public_downloads" ADD CONSTRAINT "public_downloads_mediaAssetId_fkey" FOREIGN KEY ("mediaAssetId") REFERENCES "public_media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "public_staff_directory" ADD CONSTRAINT "public_staff_directory_staffProfileId_fkey" FOREIGN KEY ("staffProfileId") REFERENCES "staff_profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "public_staff_directory" ADD CONSTRAINT "public_staff_directory_photoMediaId_fkey" FOREIGN KEY ("photoMediaId") REFERENCES "public_media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "public_career_applications" ADD CONSTRAINT "public_career_applications_jobPostingId_fkey" FOREIGN KEY ("jobPostingId") REFERENCES "public_job_postings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 4. Runtime Grants & Immutability for sms_app
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  "public_media_assets",
  "public_site_settings",
  "public_pages",
  "public_news_posts",
  "public_events",
  "public_notices",
  "public_gallery_albums",
  "public_gallery_items",
  "public_gallery_student_tags",
  "public_news_student_tags",
  "public_downloads",
  "public_staff_directory",
  "public_testimonials",
  "public_job_postings",
  "public_contact_submissions",
  "public_career_applications"
TO sms_app;

GRANT SELECT, INSERT ON TABLE "public_content_versions" TO sms_app;
REVOKE UPDATE, DELETE ON TABLE "public_content_versions" FROM sms_app;

-- 5. Enable & FORCE ROW LEVEL SECURITY on all 17 new tables
ALTER TABLE "public_media_assets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_media_assets" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_site_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_site_settings" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_pages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_pages" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_news_posts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_news_posts" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_events" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_notices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_notices" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_gallery_albums" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_gallery_albums" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_gallery_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_gallery_items" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_gallery_student_tags" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_gallery_student_tags" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_news_student_tags" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_news_student_tags" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_downloads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_downloads" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_staff_directory" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_staff_directory" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_testimonials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_testimonials" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_job_postings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_job_postings" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_content_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_content_versions" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_contact_submissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_contact_submissions" FORCE ROW LEVEL SECURITY;
ALTER TABLE "public_career_applications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_career_applications" FORCE ROW LEVEL SECURITY;

-- 6. Register new system/public contexts in sms_has_any_system_context()
CREATE OR REPLACE FUNCTION public.sms_has_any_system_context() RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    sms_has_any_role(ARRAY[
      'SYSTEM_WEBHOOK',
      'SYSTEM_PRIVACY',
      'SYSTEM_RETENTION',
      'SYSTEM_NOTIF_WORKER',
      'SYSTEM_AUDIT',
      'PUBLIC_ADMISSIONS_INTAKE',
      'PUBLIC_STATUS_LOOKUP',
      'PUBLIC_CONTENT',
      'PUBLIC_INBOX_INTAKE',
      'SYSTEM_CONTENT_SCHEDULER',
      'SYSTEM_CONTENT_PII_SCAN'
    ]),
    false
  );
$$;

-- Allow SYSTEM_CONTENT_PII_SCAN read-only access strictly to students, grade_levels, class_sections for publish-time PII screening
DROP POLICY IF EXISTS restrict_sys_select ON "students";
CREATE POLICY restrict_sys_select ON "students" AS RESTRICTIVE FOR SELECT
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY','SYSTEM_CONTENT_PII_SCAN']));

CREATE POLICY students_pii_scan_select_policy ON "students" FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_CONTENT_PII_SCAN']));

DROP POLICY IF EXISTS restrict_sys_select ON "grade_levels";
CREATE POLICY restrict_sys_select ON "grade_levels" AS RESTRICTIVE FOR SELECT
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['PUBLIC_ADMISSIONS_INTAKE','SYSTEM_CONTENT_PII_SCAN']));

DROP POLICY IF EXISTS restrict_sys_select ON "class_sections";
CREATE POLICY restrict_sys_select ON "class_sections" AS RESTRICTIVE FOR SELECT
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_CONTENT_PII_SCAN']));

-- 7. Baseline AS RESTRICTIVE isolation policies across all 17 new tables
DO $$
DECLARE
  tbl text;
  new_tables text[] := ARRAY[
    'public_media_assets',
    'public_site_settings',
    'public_pages',
    'public_news_posts',
    'public_events',
    'public_notices',
    'public_gallery_albums',
    'public_gallery_items',
    'public_gallery_student_tags',
    'public_news_student_tags',
    'public_downloads',
    'public_staff_directory',
    'public_testimonials',
    'public_job_postings',
    'public_content_versions',
    'public_contact_submissions',
    'public_career_applications'
  ];
BEGIN
  FOREACH tbl IN ARRAY new_tables LOOP
    EXECUTE format('CREATE POLICY restrict_sys_select ON %I AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context())', tbl);
    EXECUTE format('CREATE POLICY restrict_sys_insert ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (NOT sms_has_any_system_context())', tbl);
    EXECUTE format('CREATE POLICY restrict_sys_update ON %I AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context()) WITH CHECK (NOT sms_has_any_system_context())', tbl);
    EXECUTE format('CREATE POLICY restrict_sys_delete ON %I AS RESTRICTIVE FOR DELETE USING (NOT sms_has_any_system_context())', tbl);
  END LOOP;
END $$;

-- 8. Customise AS RESTRICTIVE allowlists per table for PUBLIC_CONTENT, PUBLIC_INBOX_INTAKE, SYSTEM_CONTENT_SCHEDULER, SYSTEM_PRIVACY, SYSTEM_RETENTION

-- Publishable CMS tables: PUBLIC_CONTENT (SELECT only) + SYSTEM_CONTENT_SCHEDULER (SELECT + UPDATE)
DO $$
DECLARE
  tbl text;
  sched_tables text[] := ARRAY[
    'public_site_settings',
    'public_pages',
    'public_events',
    'public_notices',
    'public_gallery_albums',
    'public_downloads',
    'public_staff_directory',
    'public_testimonials'
  ];
BEGIN
  FOREACH tbl IN ARRAY sched_tables LOOP
    EXECUTE format('DROP POLICY restrict_sys_select ON %I', tbl);
    EXECUTE format('DROP POLICY restrict_sys_update ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY restrict_sys_select ON %I AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY[''PUBLIC_CONTENT'',''SYSTEM_CONTENT_SCHEDULER'']))',
      tbl
    );
    EXECUTE format(
      'CREATE POLICY restrict_sys_update ON %I AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY[''SYSTEM_CONTENT_SCHEDULER''])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY[''SYSTEM_CONTENT_SCHEDULER'']))',
      tbl
    );
  END LOOP;
END $$;

-- public_news_posts & public_gallery_items: PUBLIC_CONTENT (SELECT) + SYSTEM_CONTENT_SCHEDULER (SELECT/UPDATE) + SYSTEM_PRIVACY (SELECT/UPDATE for erasure/consent withdrawal)
DROP POLICY restrict_sys_select ON "public_news_posts";
DROP POLICY restrict_sys_update ON "public_news_posts";
CREATE POLICY restrict_sys_select ON "public_news_posts" AS RESTRICTIVE FOR SELECT
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['PUBLIC_CONTENT','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_update ON "public_news_posts" AS RESTRICTIVE FOR UPDATE
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY']))
  WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "public_gallery_items";
DROP POLICY restrict_sys_update ON "public_gallery_items";
CREATE POLICY restrict_sys_select ON "public_gallery_items" AS RESTRICTIVE FOR SELECT
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['PUBLIC_CONTENT','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_update ON "public_gallery_items" AS RESTRICTIVE FOR UPDATE
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY']))
  WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY']));

-- public_media_assets: PUBLIC_CONTENT (SELECT) + SYSTEM_PRIVACY (SELECT/UPDATE to mark unservable on erasure/withdrawal)
DROP POLICY restrict_sys_select ON "public_media_assets";
DROP POLICY restrict_sys_update ON "public_media_assets";
CREATE POLICY restrict_sys_select ON "public_media_assets" AS RESTRICTIVE FOR SELECT
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['PUBLIC_CONTENT','SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_update ON "public_media_assets" AS RESTRICTIVE FOR UPDATE
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']))
  WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

-- public_job_postings: PUBLIC_CONTENT + PUBLIC_INBOX_INTAKE (SELECT for FK validation) + SYSTEM_CONTENT_SCHEDULER (SELECT/UPDATE)
DROP POLICY restrict_sys_select ON "public_job_postings";
DROP POLICY restrict_sys_update ON "public_job_postings";
CREATE POLICY restrict_sys_select ON "public_job_postings" AS RESTRICTIVE FOR SELECT
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['PUBLIC_CONTENT','PUBLIC_INBOX_INTAKE','SYSTEM_CONTENT_SCHEDULER']));
CREATE POLICY restrict_sys_update ON "public_job_postings" AS RESTRICTIVE FOR UPDATE
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_CONTENT_SCHEDULER']))
  WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_CONTENT_SCHEDULER']));

-- Private tag tables: SYSTEM_PRIVACY (SELECT/DELETE)
DROP POLICY restrict_sys_select ON "public_gallery_student_tags";
DROP POLICY restrict_sys_delete ON "public_gallery_student_tags";
CREATE POLICY restrict_sys_select ON "public_gallery_student_tags" AS RESTRICTIVE FOR SELECT
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_delete ON "public_gallery_student_tags" AS RESTRICTIVE FOR DELETE
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "public_news_student_tags";
DROP POLICY restrict_sys_delete ON "public_news_student_tags";
CREATE POLICY restrict_sys_select ON "public_news_student_tags" AS RESTRICTIVE FOR SELECT
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_delete ON "public_news_student_tags" AS RESTRICTIVE FOR DELETE
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

-- Version history: SYSTEM_PRIVACY (SELECT/INSERT) + SYSTEM_CONTENT_SCHEDULER (INSERT)
DROP POLICY restrict_sys_select ON "public_content_versions";
DROP POLICY restrict_sys_insert ON "public_content_versions";
CREATE POLICY restrict_sys_select ON "public_content_versions" AS RESTRICTIVE FOR SELECT
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_insert ON "public_content_versions" AS RESTRICTIVE FOR INSERT
  WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY','SYSTEM_CONTENT_SCHEDULER']));

-- Public Inbox: PUBLIC_INBOX_INTAKE (INSERT-only, no SELECT/RETURNING) + SYSTEM_PRIVACY (SELECT/UPDATE) + SYSTEM_RETENTION (SELECT/DELETE)
DROP POLICY restrict_sys_select ON "public_contact_submissions";
DROP POLICY restrict_sys_insert ON "public_contact_submissions";
DROP POLICY restrict_sys_update ON "public_contact_submissions";
DROP POLICY restrict_sys_delete ON "public_contact_submissions";
CREATE POLICY restrict_sys_select ON "public_contact_submissions" AS RESTRICTIVE FOR SELECT
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY','SYSTEM_RETENTION']));
CREATE POLICY restrict_sys_insert ON "public_contact_submissions" AS RESTRICTIVE FOR INSERT
  WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['PUBLIC_INBOX_INTAKE']));
CREATE POLICY restrict_sys_update ON "public_contact_submissions" AS RESTRICTIVE FOR UPDATE
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']))
  WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_delete ON "public_contact_submissions" AS RESTRICTIVE FOR DELETE
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_RETENTION']));

DROP POLICY restrict_sys_select ON "public_career_applications";
DROP POLICY restrict_sys_insert ON "public_career_applications";
DROP POLICY restrict_sys_update ON "public_career_applications";
DROP POLICY restrict_sys_delete ON "public_career_applications";
CREATE POLICY restrict_sys_select ON "public_career_applications" AS RESTRICTIVE FOR SELECT
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY','SYSTEM_RETENTION']));
CREATE POLICY restrict_sys_insert ON "public_career_applications" AS RESTRICTIVE FOR INSERT
  WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['PUBLIC_INBOX_INTAKE']));
CREATE POLICY restrict_sys_update ON "public_career_applications" AS RESTRICTIVE FOR UPDATE
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']))
  WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_delete ON "public_career_applications" AS RESTRICTIVE FOR DELETE
  USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_RETENTION']));

-- 9. Permissive Row-Level Policies

-- 9.1 Generic publishable tables (CMS roles manage; PUBLIC_CONTENT reads published only; scheduler transitions)
DO $$
DECLARE
  tbl text;
  pub_tables text[] := ARRAY[
    'public_site_settings',
    'public_pages',
    'public_events',
    'public_notices',
    'public_gallery_albums',
    'public_downloads',
    'public_testimonials'
  ];
BEGIN
  FOREACH tbl IN ARRAY pub_tables LOOP
    EXECUTE format(
      'CREATE POLICY %I_public_select_policy ON %I FOR SELECT USING (
        sms_current_user_id() IS NOT NULL AND (
          (sms_has_any_role(ARRAY[''PUBLIC_CONTENT'']) AND status = ''PUBLISHED''::"ContentStatus" AND "deletedAt" IS NULL AND ("publishAt" IS NULL OR "publishAt" <= NOW()) AND ("unpublishAt" IS NULL OR "unpublishAt" > NOW()))
          OR sms_has_any_role(ARRAY[''CONTENT_EDITOR'',''PRINCIPAL'',''SUPER_ADMIN'',''SYSTEM_CONTENT_SCHEDULER''])
        )
      )',
      tbl, tbl
    );
    EXECUTE format(
      'CREATE POLICY %I_cms_insert_policy ON %I FOR INSERT WITH CHECK (
        sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY[''CONTENT_EDITOR'',''PRINCIPAL'',''SUPER_ADMIN''])
      )',
      tbl, tbl
    );
    EXECUTE format(
      'CREATE POLICY %I_cms_update_policy ON %I FOR UPDATE USING (
        sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY[''CONTENT_EDITOR'',''PRINCIPAL'',''SUPER_ADMIN'',''SYSTEM_CONTENT_SCHEDULER''])
      ) WITH CHECK (
        sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY[''CONTENT_EDITOR'',''PRINCIPAL'',''SUPER_ADMIN'',''SYSTEM_CONTENT_SCHEDULER''])
      )',
      tbl, tbl
    );
    EXECUTE format(
      'CREATE POLICY %I_cms_delete_policy ON %I FOR DELETE USING (
        sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY[''PRINCIPAL'',''SUPER_ADMIN''])
      )',
      tbl, tbl
    );
  END LOOP;
END $$;

-- 9.2 public_staff_directory (requires staffConsentGranted = true for PUBLIC_CONTENT)
CREATE POLICY public_staff_directory_public_select_policy ON "public_staff_directory" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND (
    (sms_has_any_role(ARRAY['PUBLIC_CONTENT']) AND status = 'PUBLISHED'::"ContentStatus" AND "deletedAt" IS NULL AND "staffConsentGranted" = true AND ("publishAt" IS NULL OR "publishAt" <= NOW()) AND ("unpublishAt" IS NULL OR "unpublishAt" > NOW()))
    OR sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER'])
  )
);
CREATE POLICY public_staff_directory_cms_insert_policy ON "public_staff_directory" FOR INSERT WITH CHECK (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN'])
);
CREATE POLICY public_staff_directory_cms_update_policy ON "public_staff_directory" FOR UPDATE
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER']))
  WITH CHECK (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER']));
CREATE POLICY public_staff_directory_cms_delete_policy ON "public_staff_directory" FOR DELETE USING (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SUPER_ADMIN'])
);

-- 9.3 public_job_postings (also readable by PUBLIC_INBOX_INTAKE for FK check)
CREATE POLICY public_job_postings_public_select_policy ON "public_job_postings" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND (
    (sms_has_any_role(ARRAY['PUBLIC_CONTENT','PUBLIC_INBOX_INTAKE']) AND status = 'PUBLISHED'::"ContentStatus" AND "deletedAt" IS NULL AND ("publishAt" IS NULL OR "publishAt" <= NOW()) AND ("unpublishAt" IS NULL OR "unpublishAt" > NOW()))
    OR sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','ADMISSIONS'])
  )
);
CREATE POLICY public_job_postings_cms_insert_policy ON "public_job_postings" FOR INSERT WITH CHECK (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN'])
);
CREATE POLICY public_job_postings_cms_update_policy ON "public_job_postings" FOR UPDATE
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER']))
  WITH CHECK (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER']));
CREATE POLICY public_job_postings_cms_delete_policy ON "public_job_postings" FOR DELETE USING (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SUPER_ADMIN'])
);

-- 9.4 public_news_posts & public_gallery_items (plus PARENT synchronous withdrawal on tagged own children & SYSTEM_PRIVACY)
CREATE POLICY public_news_posts_select_policy ON "public_news_posts" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND (
    (sms_has_any_role(ARRAY['PUBLIC_CONTENT']) AND status = 'PUBLISHED'::"ContentStatus" AND "deletedAt" IS NULL AND ("publishAt" IS NULL OR "publishAt" <= NOW()) AND ("unpublishAt" IS NULL OR "unpublishAt" > NOW()))
    OR sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND EXISTS (
      SELECT 1 FROM "public_news_student_tags" t
      WHERE t."newsPostId" = "public_news_posts"."id"
        AND t."studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
    ))
  )
);
CREATE POLICY public_news_posts_insert_policy ON "public_news_posts" FOR INSERT WITH CHECK (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN'])
);
CREATE POLICY public_news_posts_update_policy ON "public_news_posts" FOR UPDATE USING (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND EXISTS (
      SELECT 1 FROM "public_news_student_tags" t
      WHERE t."newsPostId" = "public_news_posts"."id"
        AND t."studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
    ))
  )
) WITH CHECK (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND status = 'UNPUBLISHED'::"ContentStatus")
  )
);
CREATE POLICY public_news_posts_delete_policy ON "public_news_posts" FOR DELETE USING (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SUPER_ADMIN'])
);

CREATE POLICY public_gallery_items_select_policy ON "public_gallery_items" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND (
    (sms_has_any_role(ARRAY['PUBLIC_CONTENT']) AND status = 'PUBLISHED'::"ContentStatus" AND "deletedAt" IS NULL AND ("publishAt" IS NULL OR "publishAt" <= NOW()) AND ("unpublishAt" IS NULL OR "unpublishAt" > NOW()))
    OR sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND EXISTS (
      SELECT 1 FROM "public_gallery_student_tags" t
      WHERE t."galleryItemId" = "public_gallery_items"."id"
        AND t."studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
    ))
  )
);
CREATE POLICY public_gallery_items_insert_policy ON "public_gallery_items" FOR INSERT WITH CHECK (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN'])
);
CREATE POLICY public_gallery_items_update_policy ON "public_gallery_items" FOR UPDATE USING (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND EXISTS (
      SELECT 1 FROM "public_gallery_student_tags" t
      WHERE t."galleryItemId" = "public_gallery_items"."id"
        AND t."studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
    ))
  )
) WITH CHECK (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND status = 'UNPUBLISHED'::"ContentStatus")
  )
);
CREATE POLICY public_gallery_items_delete_policy ON "public_gallery_items" FOR DELETE USING (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SUPER_ADMIN'])
);

-- 9.5 public_media_assets
CREATE POLICY public_media_assets_select_policy ON "public_media_assets" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND (
    (sms_has_any_role(ARRAY['PUBLIC_CONTENT']) AND "isPubliclyServable" = true AND "deletedAt" IS NULL AND "scanStatus" = 'CLEAN'::"MediaScanStatus")
    OR sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND (
      EXISTS (
        SELECT 1 FROM "public_gallery_items" gi
        JOIN "public_gallery_student_tags" t ON t."galleryItemId" = gi."id"
        WHERE gi."mediaAssetId" = "public_media_assets"."id"
          AND t."studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
      )
      OR EXISTS (
        SELECT 1 FROM "public_news_posts" np
        JOIN "public_news_student_tags" t ON t."newsPostId" = np."id"
        WHERE np."coverMediaId" = "public_media_assets"."id"
          AND t."studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
      )
    ))
  )
);
CREATE POLICY public_media_assets_insert_policy ON "public_media_assets" FOR INSERT WITH CHECK (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN'])
);
CREATE POLICY public_media_assets_update_policy ON "public_media_assets" FOR UPDATE USING (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND (
      EXISTS (
        SELECT 1 FROM "public_gallery_items" gi
        JOIN "public_gallery_student_tags" t ON t."galleryItemId" = gi."id"
        WHERE gi."mediaAssetId" = "public_media_assets"."id"
          AND t."studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
      )
      OR EXISTS (
        SELECT 1 FROM "public_news_posts" np
        JOIN "public_news_student_tags" t ON t."newsPostId" = np."id"
        WHERE np."coverMediaId" = "public_media_assets"."id"
          AND t."studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
      )
    ))
  )
) WITH CHECK (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND "isPubliclyServable" = false)
  )
);
CREATE POLICY public_media_assets_delete_policy ON "public_media_assets" FOR DELETE USING (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SUPER_ADMIN'])
);

-- 9.6 Student consent tag join tables (PUBLIC_CONTENT completely denied)
CREATE POLICY public_gallery_student_tags_select_policy ON "public_gallery_student_tags" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND "studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[]))
  )
);
CREATE POLICY public_gallery_student_tags_write_policy ON "public_gallery_student_tags" FOR INSERT WITH CHECK (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN'])
);
CREATE POLICY public_gallery_student_tags_delete_policy ON "public_gallery_student_tags" FOR DELETE USING (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY'])
);

CREATE POLICY public_news_student_tags_select_policy ON "public_news_student_tags" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND "studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[]))
  )
);
CREATE POLICY public_news_student_tags_write_policy ON "public_news_student_tags" FOR INSERT WITH CHECK (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN'])
);
CREATE POLICY public_news_student_tags_delete_policy ON "public_news_student_tags" FOR DELETE USING (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY'])
);

-- 9.7 Immutable content version log (UPDATE/DELETE revoked from sms_app; PUBLIC_CONTENT denied)
CREATE POLICY public_content_versions_select_policy ON "public_content_versions" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY'])
);
CREATE POLICY public_content_versions_insert_policy ON "public_content_versions" FOR INSERT WITH CHECK (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','PARENT','SYSTEM_PRIVACY','SYSTEM_CONTENT_SCHEDULER'])
);

-- 9.8 Public Contact & Career Inbox (PUBLIC_INBOX_INTAKE INSERT-only; named-role triage + SYSTEM_PRIVACY + SYSTEM_RETENTION)
CREATE POLICY public_contact_submissions_insert_policy ON "public_contact_submissions" FOR INSERT WITH CHECK (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PUBLIC_INBOX_INTAKE','PRINCIPAL','SUPER_ADMIN'])
);
CREATE POLICY public_contact_submissions_select_policy ON "public_contact_submissions" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY','SYSTEM_RETENTION'])
);
CREATE POLICY public_contact_submissions_update_policy ON "public_contact_submissions" FOR UPDATE
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY']))
  WITH CHECK (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY']));
CREATE POLICY public_contact_submissions_delete_policy ON "public_contact_submissions" FOR DELETE USING (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SYSTEM_RETENTION'])
);

CREATE POLICY public_career_applications_insert_policy ON "public_career_applications" FOR INSERT WITH CHECK (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PUBLIC_INBOX_INTAKE','PRINCIPAL','SUPER_ADMIN'])
);
CREATE POLICY public_career_applications_select_policy ON "public_career_applications" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SUPER_ADMIN','ADMISSIONS','SYSTEM_PRIVACY','SYSTEM_RETENTION'])
);
CREATE POLICY public_career_applications_update_policy ON "public_career_applications" FOR UPDATE
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SUPER_ADMIN','ADMISSIONS','SYSTEM_PRIVACY']))
  WITH CHECK (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SUPER_ADMIN','ADMISSIONS','SYSTEM_PRIVACY']));
CREATE POLICY public_career_applications_delete_policy ON "public_career_applications" FOR DELETE USING (
  sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['PRINCIPAL','SYSTEM_RETENTION'])
);

-- 10. Idempotent RBAC role/permission provisioning (safe for production migrate deploy without seed.ts)
INSERT INTO "roles" ("id", "code", "name", "description", "isSystem", "mfaRequired", "createdAt", "updatedAt")
VALUES (
  '00000000-0000-4000-9000-000000000010',
  'CONTENT_EDITOR',
  'Content Editor',
  'Drafts and submits bilingual public website content and media for review (cannot self-publish or access student/HR/inbox PII).',
  true,
  true,
  NOW(),
  NOW()
)
ON CONFLICT ("code") DO UPDATE SET
  "name" = EXCLUDED."name",
  "description" = EXCLUDED."description",
  "mfaRequired" = true,
  "updatedAt" = NOW();

INSERT INTO "permissions" ("id", "resource", "action", "scope", "description", "createdAt")
VALUES
  ('00000000-0000-4000-9100-000000000001', 'content', 'create', 'ALL', 'Create public website drafts', NOW()),
  ('00000000-0000-4000-9100-000000000002', 'content', 'read', 'ALL', 'Read public website drafts and version history', NOW()),
  ('00000000-0000-4000-9100-000000000003', 'content', 'update', 'ALL', 'Update and submit public website drafts', NOW()),
  ('00000000-0000-4000-9100-000000000004', 'content', 'publish', 'ALL', 'Publish, schedule, unpublish, or rollback public website content', NOW()),
  ('00000000-0000-4000-9100-000000000005', 'content', 'delete', 'ALL', 'Soft-delete public website content', NOW()),
  ('00000000-0000-4000-9100-000000000006', 'content', 'manage', 'ALL', 'Manage public website governance and overrides', NOW()),
  ('00000000-0000-4000-9100-000000000011', 'public_inbox', 'read', 'ALL', 'Read public contact and career inbox submissions', NOW()),
  ('00000000-0000-4000-9100-000000000012', 'public_inbox', 'update', 'ALL', 'Triage public contact and career inbox submissions', NOW()),
  ('00000000-0000-4000-9100-000000000013', 'public_inbox', 'delete', 'ALL', 'Delete public contact and career inbox submissions', NOW()),
  ('00000000-0000-4000-9100-000000000014', 'public_inbox', 'manage', 'ALL', 'Manage public inbox retention and triage', NOW())
ON CONFLICT ("resource", "action", "scope") DO NOTHING;

-- Assign baseline grants for CONTENT_EDITOR and new content/public_inbox grants for SUPER_ADMIN, PRINCIPAL, ADMISSIONS
INSERT INTO "role_permissions" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid()::text, r.id, p.id, NOW()
FROM "roles" r
JOIN "permissions" p ON (
  (r.code = 'CONTENT_EDITOR' AND (
    (p.resource = 'school_settings' AND p.action = 'read' AND p.scope = 'ALL') OR
    (p.resource = 'users' AND p.action = 'read' AND p.scope = 'OWN') OR
    (p.resource = 'academic_setup' AND p.action = 'read' AND p.scope = 'ALL') OR
    (p.resource = 'staff' AND p.action = 'read' AND p.scope = 'OWN') OR
    (p.resource = 'content' AND p.action IN ('create','read','update') AND p.scope = 'ALL') OR
    (p.resource = 'privacy_dsar' AND p.action IN ('create','read') AND p.scope = 'OWN')
  ))
  OR (r.code = 'SUPER_ADMIN' AND (
    (p.resource = 'content' AND p.action IN ('create','read','update','publish','delete','manage') AND p.scope = 'ALL') OR
    (p.resource = 'public_inbox' AND p.action IN ('read','manage') AND p.scope = 'ALL')
  ))
  OR (r.code = 'PRINCIPAL' AND (
    (p.resource = 'content' AND p.action IN ('create','read','update','publish','delete','manage') AND p.scope = 'ALL') OR
    (p.resource = 'public_inbox' AND p.action IN ('read','update','delete','manage') AND p.scope = 'ALL')
  ))
  OR (r.code = 'ADMISSIONS' AND (
    (p.resource = 'public_inbox' AND p.action IN ('read','update') AND p.scope = 'ALL')
  ))
)
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

-- 11. Full-text search GIN indexes for public search endpoint
CREATE INDEX "public_pages_fts_idx" ON "public_pages" USING GIN (
  to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("summaryEn",'') || ' ' || coalesce("summaryHi",'') || ' ' || coalesce("bodyEn",'') || ' ' || coalesce("bodyHi",''))
);
CREATE INDEX "public_news_posts_fts_idx" ON "public_news_posts" USING GIN (
  to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("excerptEn",'') || ' ' || coalesce("excerptHi",'') || ' ' || coalesce("bodyEn",'') || ' ' || coalesce("bodyHi",''))
);
CREATE INDEX "public_events_fts_idx" ON "public_events" USING GIN (
  to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("descriptionEn",'') || ' ' || coalesce("descriptionHi",''))
);
CREATE INDEX "public_notices_fts_idx" ON "public_notices" USING GIN (
  to_tsvector('simple', coalesce("noticeNumber",'') || ' ' || coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("bodyEn",'') || ' ' || coalesce("bodyHi",''))
);
CREATE INDEX "public_downloads_fts_idx" ON "public_downloads" USING GIN (
  to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("descriptionEn",'') || ' ' || coalesce("descriptionHi",''))
);
CREATE INDEX "public_job_postings_fts_idx" ON "public_job_postings" USING GIN (
  to_tsvector('simple', coalesce("titleEn",'') || ' ' || coalesce("titleHi",'') || ' ' || coalesce("summaryEn",'') || ' ' || coalesce("summaryHi",'') || ' ' || coalesce("descriptionEn",'') || ' ' || coalesce("descriptionHi",''))
);
