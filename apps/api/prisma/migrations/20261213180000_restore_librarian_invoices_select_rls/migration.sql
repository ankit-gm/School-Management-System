-- Restore LIBRARIAN role to invoices_select_policy while retaining scalar (SELECT ...) InitPlan optimization
DROP POLICY IF EXISTS invoices_select_policy ON "invoices";
CREATE POLICY invoices_select_policy ON "invoices"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','LIBRARIAN','SYSTEM_WEBHOOK']))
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
