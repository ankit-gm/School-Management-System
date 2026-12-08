-- 1. Schema additions: Privacy grace period/legal hold/manifest, Library double-invoice uniqueness, Reports export jobs & indexes

ALTER TYPE "DsarStatus" ADD VALUE IF NOT EXISTS 'GRACE_PERIOD';

ALTER TABLE "students"
  ADD COLUMN "legalHold" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "legalHoldReason" TEXT;

ALTER TABLE "data_privacy_requests"
  ADD COLUMN "scheduledFor" TIMESTAMP(3),
  ADD COLUMN "legalHoldCheckedAt" TIMESTAMP(3),
  ADD COLUMN "legalHoldActive" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "legalHoldReason" TEXT,
  ADD COLUMN "exportDownloadedAt" TIMESTAMP(3),
  ADD COLUMN "anonymisationManifest" JSONB,
  ADD COLUMN "approvedById" TEXT,
  ADD COLUMN "approvedAt" TIMESTAMP(3);

ALTER TABLE "invoices"
  ADD COLUMN "libraryFineId" TEXT;
CREATE UNIQUE INDEX "invoices_libraryFineId_key" ON "invoices"("libraryFineId");

CREATE TABLE "report_export_jobs" (
  "id" TEXT NOT NULL,
  "reportKey" TEXT NOT NULL,
  "format" TEXT NOT NULL DEFAULT 'CSV',
  "requestedById" TEXT NOT NULL,
  "actorRoleCodes" TEXT NOT NULL,
  "filters" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "objectKey" TEXT,
  "rowCount" INTEGER,
  "expiresAt" TIMESTAMP(3),
  "downloadedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "report_export_jobs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "report_export_jobs_requestedById_idx" ON "report_export_jobs"("requestedById");
ALTER TABLE "report_export_jobs" ADD CONSTRAINT "report_export_jobs_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "report_export_jobs" TO sms_app;

-- Report performance composite indexes
CREATE INDEX "attendance_records_studentId_status_idx" ON "attendance_records"("studentId", "status");
CREATE INDEX "exam_results_examSubjectId_gradeLetter_idx" ON "exam_results"("examSubjectId", "gradeLetter");
CREATE INDEX "invoices_academicYearId_status_dueDate_idx" ON "invoices"("academicYearId", "status", "dueDate");
CREATE INDEX "book_loans_dueAt_returnedAt_idx" ON "book_loans"("dueAt", "returnedAt");
CREATE INDEX "admission_applications_academicYearId_status_createdAt_idx" ON "admission_applications"("academicYearId", "status", "createdAt");

-- 2. RLS on report_export_jobs (strictly requester-owned; never a system context)
ALTER TABLE "report_export_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "report_export_jobs" FORCE ROW LEVEL SECURITY;

CREATE POLICY report_export_jobs_owner_policy ON "report_export_jobs"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND "requestedById" = sms_current_user_id()
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND "requestedById" = sms_current_user_id()
  );

-- 3. Allow LIBRARIAN to submit Library fine waivers into FeeAdjustmentRequest maker-checker queue
CREATE POLICY fee_adjustment_requests_librarian_select_policy ON "fee_adjustment_requests"
  FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['LIBRARIAN']));

CREATE POLICY fee_adjustment_requests_librarian_insert_policy ON "fee_adjustment_requests"
  FOR INSERT
  WITH CHECK (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['LIBRARIAN']));

-- 4. Scoped permissive grants needed for allowlisted SYSTEM_* operations
CREATE POLICY notifications_worker_select_policy ON "notifications"
  FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_NOTIF_WORKER']));

CREATE POLICY credit_notes_privacy_select_policy ON "credit_notes"
  FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY book_loans_privacy_select_policy ON "book_loans"
  FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY data_privacy_requests_privacy_policy ON "data_privacy_requests"
  FOR ALL
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']))
  WITH CHECK (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY admission_applications_privacy_select_policy ON "admission_applications"
  FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

-- 5. Restrictive isolation layer for ALL 6 system/public contexts:
--    NOTHING outside each context's documented table & command allowlist is permitted anywhere in public schema!
CREATE OR REPLACE FUNCTION sms_has_any_system_context() RETURNS boolean AS $$
  SELECT COALESCE(
    sms_has_any_role(ARRAY[
      'SYSTEM_WEBHOOK',
      'SYSTEM_PRIVACY',
      'SYSTEM_RETENTION',
      'SYSTEM_NOTIF_WORKER',
      'PUBLIC_ADMISSIONS_INTAKE',
      'PUBLIC_STATUS_LOOKUP'
    ]),
    false
  );
$$ LANGUAGE sql STABLE;

DO $$
DECLARE
  tbl text;
  all_tables text[];
BEGIN
  SELECT array_agg(c.relname::text)
  INTO all_tables
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind = 'r'
    AND c.relname <> '_prisma_migrations';

  FOREACH tbl IN ARRAY all_tables LOOP
    -- Clean baseline restrictive policies per table; allowlisted tables are customized right after
    EXECUTE format('DROP POLICY IF EXISTS restrict_sys_select ON %I', tbl);
    EXECUTE format('DROP POLICY IF EXISTS restrict_sys_insert ON %I', tbl);
    EXECUTE format('DROP POLICY IF EXISTS restrict_sys_update ON %I', tbl);
    EXECUTE format('DROP POLICY IF EXISTS restrict_sys_delete ON %I', tbl);

    EXECUTE format(
      'CREATE POLICY restrict_sys_select ON %I AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context())',
      tbl
    );
    EXECUTE format(
      'CREATE POLICY restrict_sys_insert ON %I AS RESTRICTIVE FOR INSERT WITH CHECK (NOT sms_has_any_system_context())',
      tbl
    );
    EXECUTE format(
      'CREATE POLICY restrict_sys_update ON %I AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context()) WITH CHECK (NOT sms_has_any_system_context())',
      tbl
    );
    EXECUTE format(
      'CREATE POLICY restrict_sys_delete ON %I AS RESTRICTIVE FOR DELETE USING (NOT sms_has_any_system_context())',
      tbl
    );
  END LOOP;
END $$;

-- SYSTEM_WEBHOOK allowlist
DROP POLICY restrict_sys_select ON "payment_webhook_events";
DROP POLICY restrict_sys_insert ON "payment_webhook_events";
CREATE POLICY restrict_sys_select ON "payment_webhook_events" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']));
CREATE POLICY restrict_sys_insert ON "payment_webhook_events" AS RESTRICTIVE FOR INSERT WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']));

DROP POLICY restrict_sys_select ON "financial_sequences";
DROP POLICY restrict_sys_insert ON "financial_sequences";
DROP POLICY restrict_sys_update ON "financial_sequences";
CREATE POLICY restrict_sys_select ON "financial_sequences" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']));
CREATE POLICY restrict_sys_insert ON "financial_sequences" AS RESTRICTIVE FOR INSERT WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']));
CREATE POLICY restrict_sys_update ON "financial_sequences" AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK'])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']));

DROP POLICY restrict_sys_select ON "reconciliation_exceptions";
DROP POLICY restrict_sys_insert ON "reconciliation_exceptions";
CREATE POLICY restrict_sys_select ON "reconciliation_exceptions" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']));
CREATE POLICY restrict_sys_insert ON "reconciliation_exceptions" AS RESTRICTIVE FOR INSERT WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']));

-- Shared SYSTEM_WEBHOOK + SYSTEM_PRIVACY financial tables
DROP POLICY restrict_sys_select ON "invoices";
DROP POLICY restrict_sys_update ON "invoices";
CREATE POLICY restrict_sys_select ON "invoices" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK','SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_update ON "invoices" AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK'])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']));

DROP POLICY restrict_sys_select ON "payments";
DROP POLICY restrict_sys_update ON "payments";
CREATE POLICY restrict_sys_select ON "payments" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK','SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_update ON "payments" AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK'])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']));

DROP POLICY restrict_sys_select ON "receipts";
DROP POLICY restrict_sys_insert ON "receipts";
CREATE POLICY restrict_sys_select ON "receipts" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK','SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_insert ON "receipts" AS RESTRICTIVE FOR INSERT WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']));

DROP POLICY restrict_sys_select ON "credit_notes";
DROP POLICY restrict_sys_insert ON "credit_notes";
CREATE POLICY restrict_sys_select ON "credit_notes" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK','SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_insert ON "credit_notes" AS RESTRICTIVE FOR INSERT WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']));

-- SYSTEM_PRIVACY remaining allowlist
DROP POLICY restrict_sys_select ON "users";
DROP POLICY restrict_sys_update ON "users";
CREATE POLICY restrict_sys_select ON "users" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_update ON "users" AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "user_sessions";
DROP POLICY restrict_sys_update ON "user_sessions";
CREATE POLICY restrict_sys_select ON "user_sessions" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_update ON "user_sessions" AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "students";
DROP POLICY restrict_sys_update ON "students";
CREATE POLICY restrict_sys_select ON "students" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_update ON "students" AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "student_guardians";
CREATE POLICY restrict_sys_select ON "student_guardians" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "guardians";
DROP POLICY restrict_sys_update ON "guardians";
CREATE POLICY restrict_sys_select ON "guardians" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_update ON "guardians" AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "student_documents";
DROP POLICY restrict_sys_update ON "student_documents";
CREATE POLICY restrict_sys_select ON "student_documents" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_update ON "student_documents" AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "attendance_records";
CREATE POLICY restrict_sys_select ON "attendance_records" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "report_cards";
CREATE POLICY restrict_sys_select ON "report_cards" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "parental_consents";
DROP POLICY restrict_sys_insert ON "parental_consents";
DROP POLICY restrict_sys_update ON "parental_consents";
CREATE POLICY restrict_sys_select ON "parental_consents" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_insert ON "parental_consents" AS RESTRICTIVE FOR INSERT WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_update ON "parental_consents" AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "book_loans";
CREATE POLICY restrict_sys_select ON "book_loans" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "book_copies";
CREATE POLICY restrict_sys_select ON "book_copies" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "books";
CREATE POLICY restrict_sys_select ON "books" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "data_privacy_requests";
DROP POLICY restrict_sys_update ON "data_privacy_requests";
CREATE POLICY restrict_sys_select ON "data_privacy_requests" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_update ON "data_privacy_requests" AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

DROP POLICY restrict_sys_select ON "audit_logs";
CREATE POLICY restrict_sys_select ON "audit_logs" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

-- SYSTEM_PRIVACY + SYSTEM_RETENTION on admission_applications
DROP POLICY restrict_sys_select ON "admission_applications";
DROP POLICY restrict_sys_update ON "admission_applications";
DROP POLICY restrict_sys_delete ON "admission_applications";
CREATE POLICY restrict_sys_select ON "admission_applications" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY','SYSTEM_RETENTION']));
CREATE POLICY restrict_sys_update ON "admission_applications" AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
CREATE POLICY restrict_sys_delete ON "admission_applications" AS RESTRICTIVE FOR DELETE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_RETENTION']));

-- SYSTEM_PRIVACY + SYSTEM_RETENTION + SYSTEM_NOTIF_WORKER on notifications
DROP POLICY restrict_sys_select ON "notifications";
DROP POLICY restrict_sys_update ON "notifications";
DROP POLICY restrict_sys_delete ON "notifications";
CREATE POLICY restrict_sys_select ON "notifications" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY','SYSTEM_RETENTION','SYSTEM_NOTIF_WORKER']));
CREATE POLICY restrict_sys_update ON "notifications" AS RESTRICTIVE FOR UPDATE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY','SYSTEM_NOTIF_WORKER'])) WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY','SYSTEM_NOTIF_WORKER']));
CREATE POLICY restrict_sys_delete ON "notifications" AS RESTRICTIVE FOR DELETE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_RETENTION']));

-- SYSTEM_RETENTION on announcements
DROP POLICY restrict_sys_select ON "announcements";
DROP POLICY restrict_sys_delete ON "announcements";
CREATE POLICY restrict_sys_select ON "announcements" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_RETENTION']));
CREATE POLICY restrict_sys_delete ON "announcements" AS RESTRICTIVE FOR DELETE USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['SYSTEM_RETENTION']));

-- PUBLIC_ADMISSIONS_INTAKE & PUBLIC_STATUS_LOOKUP
DROP POLICY restrict_sys_select ON "academic_years";
CREATE POLICY restrict_sys_select ON "academic_years" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['PUBLIC_ADMISSIONS_INTAKE']));

DROP POLICY restrict_sys_select ON "grade_levels";
CREATE POLICY restrict_sys_select ON "grade_levels" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['PUBLIC_ADMISSIONS_INTAKE']));

DROP POLICY restrict_sys_select ON "admission_enquiries";
DROP POLICY restrict_sys_insert ON "admission_enquiries";
CREATE POLICY restrict_sys_select ON "admission_enquiries" AS RESTRICTIVE FOR SELECT USING (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['PUBLIC_STATUS_LOOKUP']));
CREATE POLICY restrict_sys_insert ON "admission_enquiries" AS RESTRICTIVE FOR INSERT WITH CHECK (NOT sms_has_any_system_context() OR sms_has_any_role(ARRAY['PUBLIC_ADMISSIONS_INTAKE']));
