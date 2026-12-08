-- Enum additions & new models for Admissions/Communications hardening, Privacy, and Library

ALTER TYPE "ApplicationStatus" ADD VALUE IF NOT EXISTS 'SHORTLISTED';

CREATE TYPE "AnnouncementCategory" AS ENUM ('GENERAL', 'ACADEMIC', 'FEE_MANDATORY', 'SAFETY_MANDATORY', 'EMERGENCY');
CREATE TYPE "DsarType" AS ENUM ('EXPORT', 'ERASURE');
CREATE TYPE "DsarStatus" AS ENUM ('PENDING', 'IDENTITY_VERIFIED', 'PROCESSING', 'COMPLETED', 'REJECTED');
CREATE TYPE "BookCopyCondition" AS ENUM ('NEW', 'GOOD', 'FAIR', 'DAMAGED');
CREATE TYPE "BookCopyStatus" AS ENUM ('AVAILABLE', 'LOANED', 'LOST', 'MAINTENANCE');
CREATE TYPE "LibraryFineStatus" AS ENUM ('UNPAID', 'INVOICED', 'PAID', 'WAIVED');

ALTER TABLE "admission_enquiries"
  ADD COLUMN "consentVerifiedMethod" "ConsentVerificationMethod",
  ADD COLUMN "consentVerifiedAt" TIMESTAMP(3);

ALTER TABLE "announcements"
  ADD COLUMN "category" "AnnouncementCategory" NOT NULL DEFAULT 'GENERAL',
  ADD COLUMN "isEmergency" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "emergencyReason" TEXT,
  ADD COLUMN "expiresAt" TIMESTAMP(3);

ALTER TABLE "notifications"
  ADD COLUMN "expiresAt" TIMESTAMP(3);

CREATE TABLE "notification_preferences" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "allowNonEssentialEmail" BOOLEAN NOT NULL DEFAULT true,
    "allowNonEssentialSms" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "notification_preferences_userId_key" ON "notification_preferences"("userId");
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "data_privacy_requests" (
    "id" TEXT NOT NULL,
    "targetUserId" TEXT NOT NULL,
    "targetStudentId" TEXT,
    "requestedById" TEXT NOT NULL,
    "type" "DsarType" NOT NULL,
    "status" "DsarStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT NOT NULL,
    "verificationMethod" TEXT,
    "identityVerifiedAt" TIMESTAMP(3),
    "exportObjectKey" TEXT,
    "exportExpiresAt" TIMESTAMP(3),
    "retentionExceptions" JSONB,
    "processedById" TEXT,
    "decisionNotes" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_privacy_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "data_privacy_requests_requestedById_idx" ON "data_privacy_requests"("requestedById");
CREATE INDEX "data_privacy_requests_targetUserId_idx" ON "data_privacy_requests"("targetUserId");
ALTER TABLE "data_privacy_requests" ADD CONSTRAINT "data_privacy_requests_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "data_privacy_requests" ADD CONSTRAINT "data_privacy_requests_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "books" (
    "id" TEXT NOT NULL,
    "isbn" TEXT,
    "title" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "publisher" TEXT,
    "category" TEXT,
    "shelfLocation" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "books_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "book_copies" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "barcode" TEXT NOT NULL,
    "condition" "BookCopyCondition" NOT NULL DEFAULT 'GOOD',
    "status" "BookCopyStatus" NOT NULL DEFAULT 'AVAILABLE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "book_copies_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "book_copies_barcode_key" ON "book_copies"("barcode");
CREATE INDEX "book_copies_bookId_idx" ON "book_copies"("bookId");
ALTER TABLE "book_copies" ADD CONSTRAINT "book_copies_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "books"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "book_loans" (
    "id" TEXT NOT NULL,
    "bookCopyId" TEXT NOT NULL,
    "borrowerUserId" TEXT NOT NULL,
    "issuedById" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "returnedAt" TIMESTAMP(3),
    "returnedToId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "book_loans_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "book_loans_borrowerUserId_idx" ON "book_loans"("borrowerUserId");
CREATE INDEX "book_loans_bookCopyId_idx" ON "book_loans"("bookCopyId");
ALTER TABLE "book_loans" ADD CONSTRAINT "book_loans_bookCopyId_fkey" FOREIGN KEY ("bookCopyId") REFERENCES "book_copies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "book_loans" ADD CONSTRAINT "book_loans_borrowerUserId_fkey" FOREIGN KEY ("borrowerUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "book_loans" ADD CONSTRAINT "book_loans_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "library_fines" (
    "id" TEXT NOT NULL,
    "bookLoanId" TEXT NOT NULL,
    "studentId" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "status" "LibraryFineStatus" NOT NULL DEFAULT 'UNPAID',
    "invoiceId" TEXT,
    "reason" TEXT,
    "editedById" TEXT,
    "waivedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "library_fines_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "library_fines_bookLoanId_key" ON "library_fines"("bookLoanId");
CREATE UNIQUE INDEX "library_fines_invoiceId_key" ON "library_fines"("invoiceId");
ALTER TABLE "library_fines" ADD CONSTRAINT "library_fines_bookLoanId_fkey" FOREIGN KEY ("bookLoanId") REFERENCES "book_loans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Grants for sms_app
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  "notification_preferences",
  "data_privacy_requests",
  "books",
  "book_copies",
  "book_loans",
  "library_fines"
TO sms_app;

-- Tighten notifications_select_policy to STRICT recipient-only (no admin/principal read bypass of user inboxes)
DROP POLICY IF EXISTS notifications_select_policy ON "notifications";
CREATE POLICY notifications_select_policy ON "notifications"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND "recipientUserId" = sms_current_user_id()
  );

-- Allow SYSTEM_NOTIF_WORKER to update deliveryStatus on notifications without reading user inbox via API
DROP POLICY IF EXISTS notifications_update_policy ON "notifications";
CREATE POLICY notifications_update_policy ON "notifications"
  FOR UPDATE
  USING (
    sms_current_user_id() IS NOT NULL
    AND ("recipientUserId" = sms_current_user_id() OR sms_has_any_role(ARRAY['SYSTEM_NOTIF_WORKER']))
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND ("recipientUserId" = sms_current_user_id() OR sms_has_any_role(ARRAY['SYSTEM_NOTIF_WORKER']))
  );

-- Anti-enumeration 2FA RLS on admission_enquiries for PUBLIC_STATUS_LOOKUP
DROP POLICY IF EXISTS admission_enquiries_select_policy ON "admission_enquiries";
CREATE POLICY admission_enquiries_select_policy ON "admission_enquiries"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT'])
      OR (
        sms_has_any_role(ARRAY['PUBLIC_STATUS_LOOKUP'])
        AND "enquiryNumber" = NULLIF(current_setting('app.lookup_ref', true), '')
        AND (
          lower(COALESCE("guardianPhone", '')) = NULLIF(current_setting('app.lookup_contact', true), '')
          OR lower(COALESCE("guardianEmail", '')) = NULLIF(current_setting('app.lookup_contact', true), '')
        )
      )
    )
  );

-- Allow SYSTEM_RETENTION job context restricted cleanup of rejected/abandoned admissions & expired notices
DROP POLICY IF EXISTS admission_applications_retention_delete_policy ON "admission_applications";
CREATE POLICY admission_applications_retention_delete_policy ON "admission_applications"
  FOR DELETE
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SYSTEM_RETENTION'])
    AND "status" IN ('REJECTED', 'DRAFT')
  );

DROP POLICY IF EXISTS announcements_retention_delete_policy ON "announcements";
CREATE POLICY announcements_retention_delete_policy ON "announcements"
  FOR DELETE
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SYSTEM_RETENTION'])
  );

DROP POLICY IF EXISTS notifications_retention_delete_policy ON "notifications";
CREATE POLICY notifications_retention_delete_policy ON "notifications"
  FOR DELETE
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SYSTEM_RETENTION'])
  );

-- FORCE ROW LEVEL SECURITY on all new tables
ALTER TABLE "notification_preferences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notification_preferences" FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_preferences_policy ON "notification_preferences"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND ("userId" = sms_current_user_id() OR sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','TEACHER','ACADEMIC_COORDINATOR','ACCOUNTANT','ADMISSIONS','LIBRARIAN']))
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND ("userId" = sms_current_user_id() OR sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL']))
  );

ALTER TABLE "data_privacy_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "data_privacy_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY data_privacy_requests_select_policy ON "data_privacy_requests"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL'])
      OR "requestedById" = sms_current_user_id()
    )
  );
CREATE POLICY data_privacy_requests_insert_policy ON "data_privacy_requests"
  FOR INSERT
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['SUPER_ADMIN'])
      OR "requestedById" = sms_current_user_id()
    )
  );
CREATE POLICY data_privacy_requests_update_policy ON "data_privacy_requests"
  FOR UPDATE
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL'])
      OR "requestedById" = sms_current_user_id()
    )
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL'])
      OR "requestedById" = sms_current_user_id()
    )
  );

ALTER TABLE "books" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "books" FORCE ROW LEVEL SECURITY;
CREATE POLICY books_select_policy ON "books"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND NOT COALESCE(sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']), false)
  );
CREATE POLICY books_write_policy ON "books"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['LIBRARIAN','PRINCIPAL'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['LIBRARIAN','PRINCIPAL'])
  );

ALTER TABLE "book_copies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "book_copies" FORCE ROW LEVEL SECURITY;
CREATE POLICY book_copies_select_policy ON "book_copies"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND NOT COALESCE(sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']), false)
  );
CREATE POLICY book_copies_write_policy ON "book_copies"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['LIBRARIAN','PRINCIPAL'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['LIBRARIAN','PRINCIPAL'])
  );

ALTER TABLE "book_loans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "book_loans" FORCE ROW LEVEL SECURITY;
CREATE POLICY book_loans_select_policy ON "book_loans"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['LIBRARIAN','PRINCIPAL','ACCOUNTANT'])
      OR "borrowerUserId" = sms_current_user_id()
      OR (
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1
          FROM students s
          JOIN student_guardians sg ON sg."studentId" = s.id
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE s."userId" = book_loans."borrowerUserId"
            AND s."deletedAt" IS NULL
            AND sg."deletedAt" IS NULL
            AND g."userId" = sms_current_user_id()
        )
      )
    )
  );
CREATE POLICY book_loans_write_policy ON "book_loans"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['LIBRARIAN','PRINCIPAL'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['LIBRARIAN','PRINCIPAL'])
  );

ALTER TABLE "library_fines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "library_fines" FORCE ROW LEVEL SECURITY;
CREATE POLICY library_fines_select_policy ON "library_fines"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['LIBRARIAN','PRINCIPAL','ACCOUNTANT'])
      OR EXISTS (
        SELECT 1
        FROM book_loans bl
        WHERE bl.id = library_fines."bookLoanId"
          AND (
            bl."borrowerUserId" = sms_current_user_id()
            OR (
              sms_has_any_role(ARRAY['PARENT'])
              AND EXISTS (
                SELECT 1
                FROM students s
                JOIN student_guardians sg ON sg."studentId" = s.id
                JOIN guardians g ON g.id = sg."guardianId"
                WHERE s."userId" = bl."borrowerUserId"
                  AND sg."deletedAt" IS NULL
                  AND g."userId" = sms_current_user_id()
              )
            )
          )
      )
    )
  );
CREATE POLICY library_fines_write_policy ON "library_fines"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['LIBRARIAN','PRINCIPAL','ACCOUNTANT'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['LIBRARIAN','PRINCIPAL','ACCOUNTANT'])
  );
