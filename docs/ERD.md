# Entity-Relationship Diagram (ERD) & Data Model

## 1. Core Design Conventions

- **Primary Keys:** UUIDv4 (`id String @id @default(uuid())`).
- **Timestamps & Soft Deletes:** Domain tables include `createdAt`, `updatedAt`, and `deletedAt DateTime?` (plus `deletedById String?`) unless immutable (`AuditLog`, `Payment`, `Receipt`, `AttendanceRecord` audit trail).
- **Sensitive Field Encryption:** Columns suffixed with `Encrypted` store `v1:<kid>:<iv>:<tag>:<ciphertext>` (AES-256-GCM). Never indexed or returned in list endpoints without explicit permission.
- **Immutability:** `audit_logs` has database-level permissions/triggers blocking `UPDATE` and `DELETE`.

---

## 2. Mermaid ERD

```mermaid
erDiagram
    User ||--o{ UserRole : has
    Role ||--o{ UserRole : assigned_to
    Role ||--o{ RolePermission : grants
    Permission ||--o{ RolePermission : granted_by
    User ||--o{ UserSession : owns
    User ||--o{ AuditLog : performs

    User ||--o| StaffProfile : has
    User ||--o| Student : is_student
    User ||--o| Guardian : is_guardian

    AcademicYear ||--o{ Term : contains
    AcademicYear ||--o{ ClassSection : schedules
    GradeLevel ||--o{ ClassSection : groups
    ClassSection }o--o| StaffProfile : class_teacher
    ClassSection ||--o{ ClassSubjectTeacher : teaches
    Subject ||--o{ ClassSubjectTeacher : taught_in
    StaffProfile ||--o{ ClassSubjectTeacher : assigned_teacher

    Student ||--o{ StudentGuardian : linked_to
    Guardian ||--o{ StudentGuardian : cares_for
    Student ||--o{ StudentDocument : owns
    Student ||--o{ StudentEnrollment : enrolled_in
    ClassSection ||--o{ StudentEnrollment : contains

    AdmissionEnquiry ||--o| AdmissionApplication : converts_to
    AdmissionApplication }o--o| Student : onboards

    ClassSection ||--o{ AttendanceSession : records
    AttendanceSession ||--o{ AttendanceRecord : contains
    Student ||--o{ AttendanceRecord : marked_in

    ClassSection ||--o{ TimetableSlot : has_slots
    Subject ||--o{ TimetableSlot : scheduled_for
    StaffProfile ||--o{ TimetableSlot : taught_by

    Term ||--o{ Exam : schedules
    Exam ||--o{ ExamSubject : tests
    Subject ||--o{ ExamSubject : examined_in
    ExamSubject ||--o{ ExamResult : scores
    Student ||--o{ ExamResult : earns
    Exam ||--o{ ReportCard : generates
    Student ||--o{ ReportCard : receives

    AcademicYear ||--o{ FeeStructure : defines
    GradeLevel ||--o{ FeeStructure : applies_to
    FeeStructure ||--o{ FeeItem : includes
    Student ||--o{ Invoice : billed_to
    FeeStructure ||--o{ Invoice : based_on
    Invoice ||--o{ InvoiceLineItem : itemizes
    Invoice ||--o{ Payment : settled_by
    Payment ||--|| Receipt : issues

    Book ||--o{ BookCopy : has_copies
    BookCopy ||--o{ BookLoan : loaned_as
    User ||--o{ BookLoan : borrows
    BookLoan ||--o| LibraryFine : incurs

    User ||--o{ Announcement : publishes
    User ||--o{ Notification : receives

    PublicMediaAsset ||--o{ PublicNewsPost : cover_for
    PublicMediaAsset ||--o{ PublicGalleryAlbum : cover_for
    PublicMediaAsset ||--o{ PublicGalleryItem : renders
    PublicMediaAsset ||--o{ PublicDownload : attaches
    PublicMediaAsset ||--o{ PublicStaffDirectory : portrait_for
    PublicGalleryAlbum ||--o{ PublicGalleryItem : contains
    PublicGalleryItem ||--o{ PublicGalleryStudentTag : tags_student
    Student ||--o{ PublicGalleryStudentTag : consented_in
    PublicNewsPost ||--o{ PublicNewsStudentTag : tags_student
    Student ||--o{ PublicNewsStudentTag : consented_in
    PublicDownload ||--o{ PublicNotice : attached_to
    StaffProfile ||--o| PublicStaffDirectory : optional_profile_link
    PublicJobPosting ||--o{ PublicCareerApplication : receives
```

---

## 3. Domain Tables & Key Columns

### A. Identity, RBAC & Audit
- **`users`**: `id`, `email` (unique, lowercased), `phone`, `passwordHash` (Argon2id), `firstName`, `lastName`, `locale` (`en` | `hi`), `status` (`ACTIVE` | `SUSPENDED` | `LOCKED`), `mfaEnabled`, `totpSecretEncrypted`, `mfaBackupCodesHash` (JSON array), `failedLoginCount`, `lockedUntil`, `lastLoginAt`, `deletedAt`.
- **`roles`**: `id`, `code` (unique, e.g. `SUPER_ADMIN`), `name`, `description`, `isSystem` (boolean — prevents deletion of built-in roles), `mfaRequired` (boolean — true for `SUPER_ADMIN`, `PRINCIPAL`, `ACCOUNTANT`), `deletedAt`.
- **`permissions`**: `id`, `resource` (e.g. `students`), `action` (`create` | `read` | `update` | `delete` | `export` | `manage`), `scope` (`ALL` | `OWN_CLASSES` | `OWN_CHILDREN` | `OWN`), `description`. Unique `(resource, action, scope)`.
- **`role_permissions`**: `id`, `roleId`, `permissionId`, `createdAt`. Unique `(roleId, permissionId)`.
- **`user_roles`**: `id`, `userId`, `roleId`, `assignedById`, `createdAt`. Unique `(userId, roleId)`.
- **`user_sessions`**: `id`, `userId`, `familyId`, `refreshTokenHash`, `ipAddress`, `userAgent`, `expiresAt`, `revokedAt`, `replacedById`, `createdAt`.
- **`audit_logs`** (append-only): `id`, `actorUserId`, `actorEmail`, `actorRole`, `action` (`AUTH_LOGIN`, `ROLE_PERMISSION_UPDATED`, `STUDENT_READ_SENSITIVE`, etc.), `resource`, `resourceId`, `status` (`SUCCESS` | `DENIED` | `ERROR`), `ipAddress`, `userAgent`, `requestId`, `metadata` (JSONB — sanitized, never stores secrets), `createdAt`.

### B. Academics & Timetable
- **`academic_years`**: `id`, `name` (e.g. `2026-2027`), `startDate`, `endDate`, `isCurrent`, `deletedAt`.
- **`terms`**: `id`, `academicYearId`, `name` (`Term 1`, `Term 2`), `startDate`, `endDate`, `deletedAt`.
- **`grade_levels`**: `id`, `code` (`GRADE_1`..`GRADE_12`), `name`, `sortOrder`, `deletedAt`.
- **`class_sections`**: `id`, `academicYearId`, `gradeLevelId`, `name` (`A`, `B`), `capacity`, `classTeacherId` (FK `staff_profiles`), `roomNumber`, `deletedAt`.
- **`subjects`**: `id`, `code` (unique), `name`, `department`, `isElective`, `deletedAt`.
- **`class_subject_teachers`**: `id`, `classSectionId`, `subjectId`, `staffProfileId`, `deletedAt`. Unique `(classSectionId, subjectId)`.
- **`timetable_slots`**: `id`, `academicYearId`, `classSectionId`, `subjectId`, `teacherId` (FK `staff_profiles`), `dayOfWeek` (`MONDAY`..`SATURDAY`), `periodNumber` (`1..12`), `startTime`, `endTime`, `roomNumber`, `deletedAt` with partial unique class, teacher, and room conflict indexes; blocked when `academic_years.isClosed = true`. *(RLS enabled)*
- **`timetable_substitutions`**: `id`, `timetableSlotId`, `date`, `originalTeacherId`, `substituteTeacherId`, `reason`, `status` (`ASSIGNED` | `CANCELLED`). *(RLS enabled)*

### C. Students, Guardians & Staff
- **`students`**: `id`, `admissionNumber` (unique), `userId` (optional FK `users`), `firstName`, `lastName`, `dob`, `gender`, `bloodGroup`, `healthAlert` (limited non-diagnostic emergency safety notice readable by Teachers), `govIdEncrypted`, `govIdHmac` (blind index), `medicalNotesEncrypted`, `address`, `photoKey`, `status` (`ACTIVE` | `GRADUATED` | `TRANSFERRED` | `WITHDRAWN`), `deletedAt`. *(RLS enabled)*
- **`parental_consents`** *(DPDP Act Section 9)*: `id`, `studentId`, `guardianId`, `purpose` (`CORE_EDUCATION` | `HEALTH_EMERGENCY` | `MEDIA_COMMUNICATION`), `consentVersion`, `status` (`GRANTED` | `WITHDRAWN`), `verifiedMethod` (`SIGNED_FORM` | `OTP_VERIFIED` | `DIGILOCKER`), `ipAddress`, `grantedAt`, `withdrawnAt`, `createdAt`. *(RLS enabled)*
- **`guardians`**: `id`, `userId` (optional FK `users`), `firstName`, `lastName`, `phone`, `email`, `occupation`, `govIdEncrypted`, `address`, `deletedAt`.
- **`student_guardians`**: `id`, `studentId`, `guardianId`, `relationship` (`MOTHER` | `FATHER` | `GUARDIAN`), `isPrimary`, `canPickUp`, `deletedAt`. Unique `(studentId, guardianId)`.
- **`student_enrollments`**: `id`, `studentId`, `academicYearId`, `classSectionId`, `rollNumber`, `enrolledAt`, `status` (`ACTIVE` | `PROMOTED` | `TRANSFERRED`), `deletedAt`.
- **`student_documents`**: `id`, `studentId`, `type` (`BIRTH_CERT` | `TRANSFER_CERT` | `ID_PROOF` | `MEDICAL` | `OTHER`), `fileName`, `mimeType`, `sizeBytes`, `objectKey`, `uploadedById`, `deletedAt`. *(RLS enabled)*
- **`staff_profiles`**: `id`, `employeeCode` (unique), `userId` (unique FK `users`), `department`, `designation`, `joiningDate`, `qualification`, `govIdEncrypted`, `bankAccountEncrypted`, `salaryEncrypted`, `status` (`ACTIVE` | `ON_LEAVE` | `RESIGNED`), `deletedAt`. *(RLS enabled)*
- **`teacher_directory`**: `id` (`StaffProfile.id`), `displayName` — strictly display-name-only teaching directory for timetable/class views, synchronized on staff create/update/offboard. *(RLS enabled)*
- **`user_invite_tokens`**: `id`, `userId`, `tokenHash` (unique), `expiresAt`, `usedAt`, `createdById` — expiring single-use onboarding tokens (no default passwords). *(RLS enabled)*

### D. Admissions
- **`admission_enquiries`**: `id`, `enquiryNumber` (unique), `applicantName`, `guardianName`, `guardianPhone`, `guardianEmail`, `targetGradeId`, `academicYearId`, `source`, `status` (`NEW` | `CONTACTED` | `CONVERTED` | `CLOSED`), `consentGranted`, `consentVersion`, `consentIpAddress`, `consentRecordedAt`, `deletedAt`. *(RLS enabled — `PUBLIC_ADMISSIONS_INTAKE` insert-only)*
- **`admission_applications`**: `id`, `applicationNumber` (unique), `enquiryId`, `academicYearId`, `targetGradeId`, `applicantFirstName`, `applicantLastName`, `dob`, `gender`, `guardianFirstName`, `guardianLastName`, `guardianPhone`, `guardianEmail`, `guardianRelationship`, `govIdEncrypted`, `govIdHmac`, `dedupKey` (unique), `status` (`DRAFT` | `SUBMITTED` | `UNDER_REVIEW` | `APPROVED` | `REJECTED` | `ENROLLED`), `reviewedById`, `reviewedAt`, `decisionNotes`, `onboardedStudentId` (unique), `deletedAt`. *(RLS enabled)*
- **`admission_documents`**: `id`, `applicationId`, `type`, `fileName`, `mimeType`, `sizeBytes`, `objectKey`, `sha256`, `uploadedByIp`, `deletedAt`. *(RLS enabled)*

### E. Attendance
- **`attendance_sessions`**: `id`, `classSectionId`, `date`, `periodNumber` (nullable — `null` = daily attendance), `takenById` (FK `users`), `finalizedAt`, `createdAt`. Unique `(classSectionId, date, periodNumber)`.
- **`attendance_records`**: `id`, `sessionId`, `studentId`, `status` (`PRESENT` | `ABSENT` | `LATE` | `EXCUSED`), `remarks`, `notifiedParentAt`, `createdAt`, `updatedAt`. Unique `(sessionId, studentId)`. *(RLS enabled)*

### F. Exams, Grading & Report Cards
- **`exams`**: `id`, `termId`, `name` (`Mid-Term 2026`), `type` (`UNIT_TEST` | `MID_TERM` | `FINAL`), `startDate`, `endDate`, `publishedAt`, `deletedAt`.
- **`exam_subjects`**: `id`, `examId`, `classSectionId`, `subjectId`, `maxMarks`, `passingMarks`, `examDate`.
- **`exam_results`**: `id`, `examSubjectId`, `studentId`, `marksObtained` (Decimal), `gradeLetter`, `teacherRemarks`, `isAbsent`, `enteredById`, `updatedAt`. Unique `(examSubjectId, studentId)`. *(RLS enabled)*
- **`report_cards`**: `id`, `examId`, `studentId`, `totalMarks`, `percentage`, `overallGrade`, `rank`, `principalRemarks`, `pdfObjectKey`, `generatedAt`, `publishedAt`. Unique `(examId, studentId)`. *(RLS enabled)*

### G. Fees & Accounting
- **`fee_structures`**: `id`, `academicYearId`, `gradeLevelId`, `name`, `frequency` (`MONTHLY` | `QUARTERLY` | `ANNUAL` | `ONE_TIME`), `isActive`, `deletedAt`.
- **`fee_items`**: `id`, `feeStructureId`, `name` (`Tuition`, `Transport`, `Lab`), `amount` (Decimal 12,2), `isOptional`.
- **`invoices`**: `id`, `invoiceNumber` (unique), `studentId`, `academicYearId`, `feeStructureId`, `dueDate`, `subtotal`, `discountAmount`, `lateFeeAmount`, `totalAmount`, `paidAmount`, `status` (`DRAFT` | `ISSUED` | `PARTIALLY_PAID` | `PAID` | `OVERDUE` | `VOID`), `deletedAt`. *(RLS enabled)*
- **`invoice_line_items`**: `id`, `invoiceId`, `description`, `amount`.
- **`payments`**: `id`, `invoiceId`, `amount`, `method` (`CASH` | `CARD` | `UPI` | `BANK_TRANSFER` | `RAZORPAY`), `razorpayOrderId` (unique nullable), `razorpayPaymentId` (unique nullable), `idempotencyKey` (unique), `transactionRef`, `status` (`PENDING` | `SUCCEEDED` | `FAILED` | `REFUNDED`), `paidAt`, `recordedById`. *(RLS enabled)*
- **`payment_webhook_events`**: `id`, `provider` (`RAZORPAY`), `eventId` (unique — webhook replay & idempotency guard), `eventType`, `payloadHash`, `processedAt`, `status` (`PROCESSED` | `IGNORED` | `FAILED`), `createdAt`.
- **`receipts`**: `id`, `receiptNumber` (unique), `paymentId` (unique), `pdfObjectKey`, `issuedAt`.

### H. Library & Reports
- **`books`**: `id`, `isbn`, `title`, `author`, `publisher`, `category`, `shelfLocation`, `deletedAt`. *(FORCE RLS + `AS RESTRICTIVE`)*
- **`book_copies`**: `id`, `bookId`, `barcode` (unique), `condition` (`NEW` | `GOOD` | `FAIR` | `DAMAGED`), `status` (`AVAILABLE` | `LOANED` | `LOST` | `MAINTENANCE`), `deletedAt`. *(FORCE RLS + `AS RESTRICTIVE`)*
- **`book_loans`**: `id`, `bookCopyId`, `borrowerUserId`, `issuedById`, `issuedAt`, `dueAt`, `returnedAt`, `returnedToId`. *(FORCE RLS: `LIBRARIAN`/`PRINCIPAL`/`ACCOUNTANT` all, `STUDENT` `OWN`, `PARENT` `OWN_CHILDREN`; indexed on `(dueAt, returnedAt)`)*
- **`library_fines`**: `id`, `bookLoanId` (unique), `studentId`, `amount`, `status` (`UNPAID` | `INVOICED` | `PAID` | `WAIVED`), `invoiceId` (unique, paired with `invoices.libraryFineId` unique constraint preventing double-invoicing — all payments & waivers route strictly via Fees / Maker-Checker), `reason`, `editedById`, `waivedReason`. *(FORCE RLS)*
- **`report_export_jobs`**: `id`, `reportKey`, `format`, `requestedById`, `actorRoleCodes`, `filters` (JSON), `status` (`QUEUED` | `COMPLETED` | `FAILED`), `objectKey`, `rowCount`, `expiresAt`, `downloadedAt`, `completedAt`, `createdAt`. *(FORCE RLS strictly `"requestedById" = sms_current_user_id()`; runs under requester RLS, never a system context)*

### I. Communications, Admissions & Privacy
- **`announcements`**: `id`, `title`, `body` (HTML-escaped), `audienceRoles` (JSONB array), `targetClassSectionId`, `channels` (JSONB array), `category` (`GENERAL` | `ACADEMIC` | `FEE_MANDATORY` | `SAFETY_MANDATORY` | `EMERGENCY`), `status` (`PENDING_APPROVAL` | `PUBLISHED` | `REJECTED`), `isBroadcast`, `isEmergency`, `emergencyReason`, `expiresAt`, `createdById`, `approvedById`, `approvedAt`, `rejectionReason`, `publishedAt`, `deletedAt`. *(FORCE RLS)*
- **`notifications`**: `id`, `announcementId`, `recipientUserId`, `channel` (`IN_APP` | `EMAIL` | `SMS`), `title`, `body`, `readAt`, `deliveryStatus` (`QUEUED` | `SENT` | `FAILED`), `providerMessageId`, `expiresAt`, `createdAt`. *(Strict recipient-only `FORCE RLS`: `"recipientUserId" = sms_current_user_id()`; `SYSTEM_NOTIF_WORKER` update-only)*
- **`notification_preferences`**: `id`, `userId` (unique), `allowNonEssentialEmail`, `allowNonEssentialSms`, `updatedAt`. *(FORCE RLS)*
- **`data_privacy_requests`**: `id`, `targetUserId`, `targetStudentId`, `requestedById`, `type` (`EXPORT` | `ERASURE`), `status` (`PENDING` | `IDENTITY_VERIFIED` | `GRACE_PERIOD` | `PROCESSING` | `COMPLETED` | `REJECTED`), `reason`, `verificationMethod`, `identityVerifiedAt`, `scheduledFor`, `legalHoldCheckedAt`, `legalHoldActive`, `legalHoldReason`, `exportObjectKey`, `exportExpiresAt`, `exportDownloadedAt`, `retentionExceptions`, `anonymisationManifest`, `processedById`, `approvedById`, `approvedAt`, `decisionNotes`, `completedAt`, `createdAt`. *(FORCE RLS)*

### J. Public Website CMS & Public Inbox *(Phase A Design — Target for Phase B Migration)*

All 17 tables below enforce `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`. Public read access is granted strictly to `PUBLIC_CONTENT` (`SELECT` only on the 12 publishable tables where `status = 'PUBLISHED'`, `deletedAt IS NULL`, `publishAt <= NOW()`, and `staffConsentGranted = true`; consent withdrawal synchronously sets `status = 'UNPUBLISHED'` inside the withdrawal transaction). Public form intake uses `PUBLIC_INBOX_INTAKE` (`INSERT` only on contact/career submissions without `RETURNING`).

- **`public_site_settings`**: `id`, `schoolNameEn`, `schoolNameHi`, `taglineEn`, `taglineHi`, `boardAffiliationPlaceholder`, `udiseCodePlaceholder`, `addressEn`, `addressHi`, `officialPhone`, `officialEmail`, `admissionsEmail`, `grievanceOfficerName`, `grievanceOfficerEmail`, `grievanceOfficerPhone`, `mapLinkUrl`, `socialLinksJson`, `logoMediaId`, `status` (`DRAFT` | `IN_REVIEW` | `APPROVED_SCHEDULED` | `PUBLISHED` | `UNPUBLISHED`), `authorId`, `lastEditedById`, `submittedById`, `publishedById`, `publishedAt`, `version`, `createdAt`, `updatedAt`. *(FORCE RLS)*
- **`public_pages`**: `id`, `slug` (unique), `pageType` (`ABOUT` | `ACADEMICS` | `ADMISSIONS_INFO` | `FACILITIES` | `PRIVACY` | `TERMS` | `ACCESSIBILITY` | `CUSTOM`), `titleEn`, `titleHi`, `summaryEn`, `summaryHi`, `bodyEn` (sanitized structured/markdown), `bodyHi`, `seoTitleEn`, `seoTitleHi`, `seoDescEn`, `seoDescHi`, `status`, `publishAt`, `unpublishAt`, `authorId`, `lastEditedById`, `submittedById`, `publishedById`, `publishedAt`, `version`, `deletedAt`, `deletedById`, `createdAt`, `updatedAt`. *(FORCE RLS)*
- **`public_news_posts`**: `id`, `slug` (unique), `category` (`ACHIEVEMENT` | `CAMPUS` | `ACADEMIC` | `SPORTS` | `COMMUNITY`), `titleEn`, `titleHi`, `excerptEn`, `excerptHi`, `bodyEn`, `bodyHi`, `coverMediaId` (FK `public_media_assets`), `containsIdentifiableMinor`, `unpublishedReason` (set synchronously to `PARENTAL_CONSENT_WITHDRAWN` on withdrawal), `status`, `publishAt`, `unpublishAt`, `authorId`, `lastEditedById`, `submittedById`, `publishedById`, `publishedAt`, `version`, `deletedAt`, `deletedById`, `createdAt`, `updatedAt`. *(FORCE RLS + GIN FTS index)*
- **`public_events`**: `id`, `slug` (unique), `titleEn`, `titleHi`, `descriptionEn`, `descriptionHi`, `locationEn`, `locationHi`, `category` (`ACADEMIC` | `CULTURAL` | `SPORTS` | `HOLIDAY` | `ADMISSIONS`), `startsAt`, `endsAt`, `isAllDay`, `status`, `publishAt`, `unpublishAt`, `authorId`, `lastEditedById`, `submittedById`, `publishedById`, `publishedAt`, `version`, `deletedAt`, `deletedById`, `createdAt`, `updatedAt`. *(FORCE RLS + GIN FTS index)*
- **`public_notices`**: `id`, `slug` (unique), `noticeNumber`, `category` (`GENERAL` | `ADMISSIONS` | `EXAM` | `HOLIDAY` | `TENDER` | `SAFETY`), `titleEn`, `titleHi`, `bodyEn`, `bodyHi`, `attachmentDownloadId` (optional FK `public_downloads`), `isEmergency` (Principal-only fast-path), `emergencyReason`, `status`, `publishAt`, `unpublishAt`, `authorId`, `lastEditedById`, `submittedById`, `publishedById`, `publishedAt`, `version`, `deletedAt`, `deletedById`, `createdAt`, `updatedAt`. *(FORCE RLS + GIN FTS index)*
- **`public_gallery_albums`**: `id`, `slug` (unique), `titleEn`, `titleHi`, `descriptionEn`, `descriptionHi`, `eventDate`, `coverMediaId` (FK `public_media_assets`), `status`, `publishAt`, `unpublishAt`, `authorId`, `lastEditedById`, `submittedById`, `publishedById`, `publishedAt`, `version`, `deletedAt`, `deletedById`, `createdAt`, `updatedAt`. *(FORCE RLS)*
- **`public_gallery_items`**: `id`, `albumId` (FK `public_gallery_albums`), `mediaAssetId` (FK `public_media_assets`), `captionEn`, `captionHi`, `subjectType` (`ANONYMOUS_GROUP` | `CAMPUS_EVENT` | `IDENTIFIABLE_STUDENT` | `CONSENTED_STAFF`), `containsIdentifiableMinor` (default `false`), `unpublishedReason` (set synchronously to `PARENTAL_CONSENT_WITHDRAWN` on withdrawal), `sortOrder`, `status`, `publishAt`, `unpublishAt`, `authorId`, `lastEditedById`, `submittedById`, `publishedById`, `publishedAt`, `version`, `deletedAt`, `deletedById`, `createdAt`, `updatedAt`. *(FORCE RLS)*
- **`public_gallery_student_tags`**: `id`, `galleryItemId` (FK `public_gallery_items`), `studentId` (FK `students`), `taggedById`, `createdAt`. Unique `(galleryItemId, studentId)`. *(FORCE RLS — strictly internal CMS/privacy only; `PUBLIC_CONTENT` denied)*
- **`public_news_student_tags`**: `id`, `newsPostId` (FK `public_news_posts`), `studentId` (FK `students`), `taggedById`, `createdAt`. Unique `(newsPostId, studentId)`. *(FORCE RLS — strictly internal CMS/privacy only; `PUBLIC_CONTENT` denied)*
- **`public_downloads`**: `id`, `slug` (unique), `category` (`PROSPECTUS` | `CALENDAR` | `FEE_SCHEDULE` | `DISCLOSURE` | `FORM` | `SYLLABUS`), `titleEn`, `titleHi`, `descriptionEn`, `descriptionHi`, `academicYearLabel`, `mediaAssetId` (FK `public_media_assets`), `status`, `publishAt`, `unpublishAt`, `authorId`, `lastEditedById`, `submittedById`, `publishedById`, `publishedAt`, `version`, `deletedAt`, `deletedById`, `createdAt`, `updatedAt`. *(FORCE RLS + GIN FTS index)*
- **`public_staff_directory`**: `id`, `slug` (unique), `staffProfileId` (optional FK `staff_profiles` — never exposed in public DTO), `displayNameEn`, `displayNameHi`, `roleTitleEn`, `roleTitleHi`, `departmentEn`, `departmentHi`, `bioEn`, `bioHi`, `officialEmail` (role-based school alias only), `photoMediaId` (optional FK `public_media_assets`), `staffConsentGranted`, `consentRecordedAt`, `sortOrder`, `status`, `publishAt`, `unpublishAt`, `authorId`, `lastEditedById`, `submittedById`, `publishedById`, `publishedAt`, `version`, `deletedAt`, `deletedById`, `createdAt`, `updatedAt`. *(FORCE RLS)*
- **`public_testimonials`**: `id`, `publicCode` (unique), `quoteEn`, `quoteHi`, `attributionName`, `attributionRoleEn`, `attributionRoleHi`, `consentRecorded`, `sortOrder`, `status`, `publishAt`, `unpublishAt`, `authorId`, `lastEditedById`, `submittedById`, `publishedById`, `publishedAt`, `version`, `deletedAt`, `deletedById`, `createdAt`, `updatedAt`. *(FORCE RLS)*
- **`public_job_postings`**: `id`, `slug` (unique), `titleEn`, `titleHi`, `departmentEn`, `departmentHi`, `employmentType` (`FULL_TIME` | `PART_TIME` | `CONTRACT`), `summaryEn`, `summaryHi`, `descriptionEn`, `descriptionHi`, `closingDate`, `status`, `publishAt`, `unpublishAt`, `authorId`, `lastEditedById`, `submittedById`, `publishedById`, `publishedAt`, `version`, `deletedAt`, `deletedById`, `createdAt`, `updatedAt`. *(FORCE RLS + GIN FTS index)*
- **`public_media_assets`**: `id`, `publicKey` (unique opaque slug for CDN URL), `assetKind` (`IMAGE` | `PDF`), `originalObjectKey` (private `sms-documents` key), `variantsJson` (generated responsive WebP/JPEG public keys), `mimeType`, `sizeBytes`, `sha256`, `width`, `height`, `altEn`, `altHi`, `scanStatus` (`PENDING` | `CLEAN` | `QUARANTINED`), `isPubliclyServable`, `uploadedById`, `deletedAt`, `deletedById`, `createdAt`, `updatedAt`. *(FORCE RLS)*
- **`public_content_versions`**: `id`, `entityType` (`SITE_SETTINGS` | `PAGE` | `NEWS` | `EVENT` | `NOTICE` | `GALLERY_ALBUM` | `GALLERY_ITEM` | `DOWNLOAD` | `STAFF_DIRECTORY` | `TESTIMONIAL` | `JOB_POSTING`), `entityId`, `versionNumber`, `action` (`CREATE` | `UPDATE` | `SUBMIT` | `REJECT` | `PUBLISH` | `EMERGENCY_PUBLISH` | `UNPUBLISH` | `ROLLBACK` | `CONSENT_AUTO_UNPUBLISH`), `snapshotJson`, `changeNote`, `actorUserId`, `createdAt`. Unique `(entityType, entityId, versionNumber)`. *(FORCE RLS + `REVOKE UPDATE, DELETE` from `sms_app`; `PUBLIC_CONTENT` denied)*
- **`public_contact_submissions`**: `id`, `ticketNumber` (unique), `senderName`, `senderEmail`, `senderPhone`, `subject`, `message`, `locale`, `status` (`NEW` | `IN_PROGRESS` | `RESOLVED` | `SPAM`), `assignedToId`, `internalNotes`, `ipHash`, `retentionExpiresAt`, `createdAt`, `updatedAt`, `deletedAt`. *(FORCE RLS; `PUBLIC_INBOX_INTAKE` insert-only)*
- **`public_career_applications`**: `id`, `applicationCode` (unique), `jobPostingId` (FK `public_job_postings`), `applicantName`, `applicantEmail`, `applicantPhone`, `coverNote`, `resumeObjectKey` (private S3 key), `resumeFileName`, `resumeMimeType`, `resumeSizeBytes`, `resumeSha256`, `status` (`NEW` | `SHORTLISTED` | `REJECTED` | `HIRED`), `reviewedById`, `reviewedAt`, `internalNotes`, `ipHash`, `retentionExpiresAt`, `createdAt`, `updatedAt`, `deletedAt`. *(FORCE RLS; `PUBLIC_INBOX_INTAKE` insert-only)*
