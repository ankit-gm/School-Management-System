-- Allow LIBRARIAN to create & read Fee Invoices for Library Fines (no SYSTEM_WEBHOOK changes)
DROP POLICY IF EXISTS invoices_select_policy ON "invoices";
CREATE POLICY invoices_select_policy ON "invoices"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','LIBRARIAN','SYSTEM_WEBHOOK'])
      OR (
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1 FROM student_guardians sg
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE sg."studentId" = invoices."studentId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = sms_current_user_id()
        )
      )
      OR (
        sms_has_any_role(ARRAY['STUDENT'])
        AND EXISTS (
          SELECT 1 FROM students s
          WHERE s.id = invoices."studentId"
            AND s."userId" = sms_current_user_id()
        )
      )
    )
  );

DROP POLICY IF EXISTS invoices_accountant_insert_policy ON "invoices";
CREATE POLICY invoices_accountant_insert_policy ON "invoices"
  FOR INSERT
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','LIBRARIAN'])
  );

-- Allow SYSTEM_PRIVACY (identity-verified DSAR Export/Erasure execution) scoped access
CREATE POLICY students_privacy_select_policy ON "students"
  FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY students_privacy_update_policy ON "students"
  FOR UPDATE
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']))
  WITH CHECK (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY student_documents_privacy_select_policy ON "student_documents"
  FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY student_documents_privacy_update_policy ON "student_documents"
  FOR UPDATE
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']))
  WITH CHECK (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY attendance_records_privacy_select_policy ON "attendance_records"
  FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY report_cards_privacy_select_policy ON "report_cards"
  FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY invoices_privacy_select_policy ON "invoices"
  FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY payments_privacy_select_policy ON "payments"
  FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY parental_consents_privacy_policy ON "parental_consents"
  FOR ALL
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']))
  WITH CHECK (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY admission_applications_privacy_update_policy ON "admission_applications"
  FOR UPDATE
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']))
  WITH CHECK (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));

CREATE POLICY notifications_privacy_policy ON "notifications"
  FOR ALL
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']))
  WITH CHECK (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
