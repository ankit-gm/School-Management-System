-- Enforce strict per-table isolation for SYSTEM_WEBHOOK across all PostgreSQL tables

-- 1. payment_webhook_events: FORCE RLS (SELECT + INSERT only; immutable to sms_app)
REVOKE UPDATE, DELETE ON TABLE "payment_webhook_events" FROM sms_app;

ALTER TABLE "payment_webhook_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_webhook_events" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS payment_webhook_events_select_policy ON "payment_webhook_events";
CREATE POLICY payment_webhook_events_select_policy ON "payment_webhook_events"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  );

DROP POLICY IF EXISTS payment_webhook_events_insert_policy ON "payment_webhook_events";
CREATE POLICY payment_webhook_events_insert_policy ON "payment_webhook_events"
  FOR INSERT
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','SYSTEM_WEBHOOK'])
  );

-- 2. financial_sequences: FORCE RLS (SELECT, INSERT, UPDATE for ACCOUNTANT/PRINCIPAL/SYSTEM_WEBHOOK; DELETE denied)
REVOKE DELETE ON TABLE "financial_sequences" FROM sms_app;

ALTER TABLE "financial_sequences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "financial_sequences" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS financial_sequences_select_policy ON "financial_sequences";
CREATE POLICY financial_sequences_select_policy ON "financial_sequences"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  );

DROP POLICY IF EXISTS financial_sequences_insert_policy ON "financial_sequences";
CREATE POLICY financial_sequences_insert_policy ON "financial_sequences"
  FOR INSERT
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  );

DROP POLICY IF EXISTS financial_sequences_update_policy ON "financial_sequences";
CREATE POLICY financial_sequences_update_policy ON "financial_sequences"
  FOR UPDATE
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  );

-- 3. receipts: replace FOR ALL policy with explicit FOR INSERT policy
DROP POLICY IF EXISTS receipts_write_policy ON "receipts";
DROP POLICY IF EXISTS receipts_insert_policy ON "receipts";

CREATE POLICY receipts_insert_policy ON "receipts"
  FOR INSERT
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','SYSTEM_WEBHOOK'])
  );

-- 4. Revoke access to Prisma migration history table from runtime role
REVOKE ALL ON TABLE "_prisma_migrations" FROM sms_app;

-- 5. Deny SYSTEM_WEBHOOK from reading or mutating any non-webhook table
DO $$
DECLARE
  tbl text;
  non_rls_tables text[] := ARRAY[
    'users',
    'roles',
    'permissions',
    'role_permissions',
    'user_roles',
    'user_sessions',
    'audit_logs',
    'academic_years',
    'terms',
    'grade_levels',
    'staff_profiles',
    'class_sections',
    'subjects',
    'class_subject_teachers',
    'guardians',
    'student_guardians',
    'student_enrollments',
    'grade_scales',
    'exams',
    'exam_subjects',
    'fee_structures',
    'fee_items',
    'invoice_line_items'
  ];
BEGIN
  FOREACH tbl IN ARRAY non_rls_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS deny_system_webhook_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY deny_system_webhook_policy ON %I FOR ALL USING (NOT COALESCE(sms_has_any_role(ARRAY[''SYSTEM_WEBHOOK'']), false)) WITH CHECK (NOT COALESCE(sms_has_any_role(ARRAY[''SYSTEM_WEBHOOK'']), false))',
      tbl
    );
  END LOOP;
END $$;
