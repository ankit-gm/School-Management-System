-- Wrap all restrict_sys_* restrictive policies across public schema with scalar InitPlan subqueries
-- so Postgres evaluates session context (sms_has_any_system_context / sms_has_any_role) ONCE per statement.
DO $$
DECLARE
  pol record;
  new_qual text;
  new_check text;
  stmt text;
BEGIN
  FOR pol IN
    SELECT tablename, policyname, cmd, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND policyname LIKE 'restrict_sys_%'
  LOOP
    new_qual := pol.qual;
    new_check := pol.with_check;

    IF new_qual IS NOT NULL AND new_qual NOT LIKE '%(SELECT sms_has_any_system_context())%' THEN
      new_qual := replace(new_qual, 'sms_has_any_system_context()', '(SELECT sms_has_any_system_context())');
      new_qual := regexp_replace(new_qual, 'sms_has_any_role\((ARRAY\[[^\]]+\])\)', '(SELECT sms_has_any_role(\1))', 'g');
    END IF;

    IF new_check IS NOT NULL AND new_check NOT LIKE '%(SELECT sms_has_any_system_context())%' THEN
      new_check := replace(new_check, 'sms_has_any_system_context()', '(SELECT sms_has_any_system_context())');
      new_check := regexp_replace(new_check, 'sms_has_any_role\((ARRAY\[[^\]]+\])\)', '(SELECT sms_has_any_role(\1))', 'g');
    END IF;

    EXECUTE format('DROP POLICY %I ON %I', pol.policyname, pol.tablename);
    stmt := format(
      'CREATE POLICY %I ON %I AS RESTRICTIVE FOR %s',
      pol.policyname,
      pol.tablename,
      pol.cmd
    );
    IF new_qual IS NOT NULL THEN
      stmt := stmt || format(' USING (%s)', new_qual);
    END IF;
    IF new_check IS NOT NULL THEN
      stmt := stmt || format(' WITH CHECK (%s)', new_check);
    END IF;
    EXECUTE stmt;
  END LOOP;
END $$;

-- Wrap high-traffic permissive SELECT and privacy policies with scalar InitPlan subqueries
DROP POLICY IF EXISTS students_privacy_select_policy ON "students";
CREATE POLICY students_privacy_select_policy ON "students"
  FOR SELECT
  USING ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])));

DROP POLICY IF EXISTS attendance_records_privacy_select_policy ON "attendance_records";
CREATE POLICY attendance_records_privacy_select_policy ON "attendance_records"
  FOR SELECT
  USING ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])));

DROP POLICY IF EXISTS report_cards_privacy_select_policy ON "report_cards";
CREATE POLICY report_cards_privacy_select_policy ON "report_cards"
  FOR SELECT
  USING ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])));

DROP POLICY IF EXISTS invoices_privacy_select_policy ON "invoices";
CREATE POLICY invoices_privacy_select_policy ON "invoices"
  FOR SELECT
  USING ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])));

DROP POLICY IF EXISTS payments_privacy_select_policy ON "payments";
CREATE POLICY payments_privacy_select_policy ON "payments"
  FOR SELECT
  USING ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])));

DROP POLICY IF EXISTS invoices_select_policy ON "invoices";
CREATE POLICY invoices_select_policy ON "invoices"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','SYSTEM_WEBHOOK']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT']))
        AND EXISTS (
          SELECT 1 FROM student_guardians sg
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE sg."studentId" = invoices."studentId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = (SELECT sms_current_user_id())
        )
      )
      OR (
        (SELECT sms_has_any_role(ARRAY['STUDENT']))
        AND EXISTS (
          SELECT 1 FROM students s
          WHERE s.id = invoices."studentId"
            AND s."userId" = (SELECT sms_current_user_id())
        )
      )
    )
  );

DROP POLICY IF EXISTS payments_select_policy ON "payments";
CREATE POLICY payments_select_policy ON "payments"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','SYSTEM_WEBHOOK']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT']))
        AND EXISTS (
          SELECT 1 FROM invoices i
          JOIN student_guardians sg ON sg."studentId" = i."studentId"
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE i.id = payments."invoiceId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = (SELECT sms_current_user_id())
        )
      )
    )
  );

DROP POLICY IF EXISTS report_cards_select_policy ON "report_cards";
CREATE POLICY report_cards_select_policy ON "report_cards"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1
          FROM student_enrollments se
          JOIN class_sections cs ON cs.id = se."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE se."studentId" = report_cards."studentId"
            AND se."deletedAt" IS NULL
            AND (
              cs."classTeacherId" = sp.id
              OR EXISTS (
                SELECT 1 FROM class_subject_teachers cst
                WHERE cst."classSectionId" = cs.id
                  AND cst."staffProfileId" = sp.id
                  AND cst."deletedAt" IS NULL
              )
            )
        )
      )
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT']))
        AND report_cards."publishedAt" IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM student_guardians sg
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE sg."studentId" = report_cards."studentId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = (SELECT sms_current_user_id())
        )
      )
      OR (
        (SELECT sms_has_any_role(ARRAY['STUDENT']))
        AND report_cards."publishedAt" IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM students s
          WHERE s.id = report_cards."studentId"
            AND s."userId" = (SELECT sms_current_user_id())
        )
      )
    )
  );
