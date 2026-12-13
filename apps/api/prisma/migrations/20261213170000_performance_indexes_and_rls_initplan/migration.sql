-- 1. Supporting B-tree & composite indexes for high-volume scale queries & RLS subqueries
CREATE INDEX "attendance_sessions_date_classSectionId_idx" ON "attendance_sessions"("date" DESC, "classSectionId");
CREATE INDEX "book_loans_borrowerUserId_issuedAt_idx" ON "book_loans"("borrowerUserId", "issuedAt" DESC);
CREATE INDEX "class_sections_classTeacherId_idx" ON "class_sections"("classTeacherId");
CREATE INDEX "class_sections_deletedAt_academicYearId_idx" ON "class_sections"("deletedAt", "academicYearId");
CREATE INDEX "class_subject_teachers_staffProfileId_deletedAt_classSectio_idx" ON "class_subject_teachers"("staffProfileId", "deletedAt", "classSectionId");
CREATE INDEX "exams_deletedAt_startDate_idx" ON "exams"("deletedAt", "startDate" DESC);
CREATE INDEX "invoice_line_items_invoiceId_idx" ON "invoice_line_items"("invoiceId");
CREATE INDEX "invoices_deletedAt_createdAt_idx" ON "invoices"("deletedAt", "createdAt" DESC);
CREATE INDEX "invoices_studentId_deletedAt_createdAt_idx" ON "invoices"("studentId", "deletedAt", "createdAt" DESC);
CREATE INDEX "notifications_recipientUserId_createdAt_idx" ON "notifications"("recipientUserId", "createdAt" DESC);
CREATE INDEX "payments_invoiceId_createdAt_idx" ON "payments"("invoiceId", "createdAt" DESC);
CREATE INDEX "report_cards_examId_publishedAt_rank_idx" ON "report_cards"("examId", "publishedAt", "rank");
CREATE INDEX "staff_profiles_deletedAt_status_idx" ON "staff_profiles"("deletedAt", "status");
CREATE INDEX "student_enrollments_classSectionId_deletedAt_status_idx" ON "student_enrollments"("classSectionId", "deletedAt", "status");
CREATE INDEX "student_guardians_guardianId_deletedAt_studentId_idx" ON "student_guardians"("guardianId", "deletedAt", "studentId");
CREATE INDEX "students_deletedAt_lastName_firstName_idx" ON "students"("deletedAt", "lastName", "firstName");

-- 2. Non-inlinable STABLE RLS session-context helpers (prevents per-row re-inlining & enables index scans)
CREATE OR REPLACE FUNCTION sms_current_user_id() RETURNS text
  LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT (SELECT NULLIF(current_setting('app.user_id', true), ''));
$$;

CREATE OR REPLACE FUNCTION sms_has_any_role(allowed text[]) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT (SELECT string_to_array(COALESCE(current_setting('app.role_codes', true), ''), ',')) && allowed;
$$;

CREATE OR REPLACE FUNCTION sms_has_any_system_context() RETURNS boolean
  LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT string_to_array(COALESCE(current_setting('app.role_codes', true), ''), ',')) && ARRAY[
      'SYSTEM_WEBHOOK',
      'SYSTEM_PRIVACY',
      'SYSTEM_RETENTION',
      'SYSTEM_NOTIF_WORKER',
      'PUBLIC_ADMISSIONS_INTAKE',
      'PUBLIC_STATUS_LOOKUP'
    ],
    false
  );
$$;

-- 3. Wrap bare current_setting GUC reads in scalar InitPlan subqueries on admission_enquiries
DROP POLICY IF EXISTS admission_enquiries_select_policy ON "admission_enquiries";
CREATE POLICY admission_enquiries_select_policy ON "admission_enquiries"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PUBLIC_STATUS_LOOKUP']))
        AND "enquiryNumber" = (SELECT NULLIF(current_setting('app.lookup_ref', true), ''))
        AND (
          lower(COALESCE("guardianPhone", '')) = (SELECT NULLIF(current_setting('app.lookup_contact', true), ''))
          OR lower(COALESCE("guardianEmail", '')) = (SELECT NULLIF(current_setting('app.lookup_contact', true), ''))
        )
      )
    )
  );

-- 4. Eliminate duplicate FOR ALL write-policy evaluation on SELECT for hot high-volume tables
--    and wrap helper predicates in scalar subqueries so Postgres evaluates session context ONCE per query (InitPlan).

DROP POLICY IF EXISTS students_select_policy ON "students";
CREATE POLICY students_select_policy ON "students"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT','ADMISSIONS','LIBRARIAN']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1
          FROM student_enrollments se
          JOIN class_sections cs ON cs.id = se."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE se."studentId" = students.id
            AND se."deletedAt" IS NULL
            AND cs."deletedAt" IS NULL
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
        AND EXISTS (
          SELECT 1
          FROM student_guardians sg
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE sg."studentId" = students.id
            AND sg."deletedAt" IS NULL
            AND g."userId" = (SELECT sms_current_user_id())
        )
      )
      OR (
        (SELECT sms_has_any_role(ARRAY['STUDENT']))
        AND students."userId" = (SELECT sms_current_user_id())
      )
    )
  );

DROP POLICY IF EXISTS students_write_policy ON "students";
DROP POLICY IF EXISTS students_insert_policy ON "students";
DROP POLICY IF EXISTS students_update_policy ON "students";
DROP POLICY IF EXISTS students_delete_policy ON "students";
CREATE POLICY students_insert_policy ON "students" FOR INSERT
  WITH CHECK ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR','ADMISSIONS'])));
CREATE POLICY students_update_policy ON "students" FOR UPDATE
  USING ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR','ADMISSIONS'])))
  WITH CHECK ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR','ADMISSIONS'])));
CREATE POLICY students_delete_policy ON "students" FOR DELETE
  USING ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR','ADMISSIONS'])));

DROP POLICY IF EXISTS attendance_sessions_select_policy ON "attendance_sessions";
CREATE POLICY attendance_sessions_select_policy ON "attendance_sessions"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR','PARENT','STUDENT']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1
          FROM class_sections cs
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE cs.id = attendance_sessions."classSectionId"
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
    )
  );

DROP POLICY IF EXISTS attendance_sessions_write_policy ON "attendance_sessions";
DROP POLICY IF EXISTS attendance_sessions_insert_policy ON "attendance_sessions";
DROP POLICY IF EXISTS attendance_sessions_update_policy ON "attendance_sessions";
DROP POLICY IF EXISTS attendance_sessions_delete_policy ON "attendance_sessions";
CREATE POLICY attendance_sessions_insert_policy ON "attendance_sessions" FOR INSERT
  WITH CHECK (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1 FROM class_sections cs
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE cs.id = attendance_sessions."classSectionId"
            AND (cs."classTeacherId" = sp.id OR EXISTS (
              SELECT 1 FROM class_subject_teachers cst
              WHERE cst."classSectionId" = cs.id AND cst."staffProfileId" = sp.id AND cst."deletedAt" IS NULL
            ))
        )
      )
    )
  );
CREATE POLICY attendance_sessions_update_policy ON "attendance_sessions" FOR UPDATE
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1 FROM class_sections cs
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE cs.id = attendance_sessions."classSectionId"
            AND (cs."classTeacherId" = sp.id OR EXISTS (
              SELECT 1 FROM class_subject_teachers cst
              WHERE cst."classSectionId" = cs.id AND cst."staffProfileId" = sp.id AND cst."deletedAt" IS NULL
            ))
        )
      )
    )
  )
  WITH CHECK (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1 FROM class_sections cs
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE cs.id = attendance_sessions."classSectionId"
            AND (cs."classTeacherId" = sp.id OR EXISTS (
              SELECT 1 FROM class_subject_teachers cst
              WHERE cst."classSectionId" = cs.id AND cst."staffProfileId" = sp.id AND cst."deletedAt" IS NULL
            ))
        )
      )
    )
  );
CREATE POLICY attendance_sessions_delete_policy ON "attendance_sessions" FOR DELETE
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR']))
  );

DROP POLICY IF EXISTS attendance_records_select_policy ON "attendance_records";
CREATE POLICY attendance_records_select_policy ON "attendance_records"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1
          FROM attendance_sessions ats
          JOIN class_sections cs ON cs.id = ats."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE ats.id = attendance_records."sessionId"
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
        AND EXISTS (
          SELECT 1
          FROM student_guardians sg
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE sg."studentId" = attendance_records."studentId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = (SELECT sms_current_user_id())
        )
      )
      OR (
        (SELECT sms_has_any_role(ARRAY['STUDENT']))
        AND EXISTS (
          SELECT 1 FROM students s
          WHERE s.id = attendance_records."studentId"
            AND s."userId" = (SELECT sms_current_user_id())
        )
      )
    )
  );

DROP POLICY IF EXISTS attendance_records_write_policy ON "attendance_records";
DROP POLICY IF EXISTS attendance_records_insert_policy ON "attendance_records";
DROP POLICY IF EXISTS attendance_records_update_policy ON "attendance_records";
DROP POLICY IF EXISTS attendance_records_delete_policy ON "attendance_records";
CREATE POLICY attendance_records_insert_policy ON "attendance_records" FOR INSERT
  WITH CHECK (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1 FROM attendance_sessions ats
          JOIN class_sections cs ON cs.id = ats."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE ats.id = attendance_records."sessionId"
            AND (cs."classTeacherId" = sp.id OR EXISTS (
              SELECT 1 FROM class_subject_teachers cst
              WHERE cst."classSectionId" = cs.id AND cst."staffProfileId" = sp.id AND cst."deletedAt" IS NULL
            ))
        )
      )
    )
  );
CREATE POLICY attendance_records_update_policy ON "attendance_records" FOR UPDATE
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1 FROM attendance_sessions ats
          JOIN class_sections cs ON cs.id = ats."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE ats.id = attendance_records."sessionId"
            AND (cs."classTeacherId" = sp.id OR EXISTS (
              SELECT 1 FROM class_subject_teachers cst
              WHERE cst."classSectionId" = cs.id AND cst."staffProfileId" = sp.id AND cst."deletedAt" IS NULL
            ))
        )
      )
    )
  )
  WITH CHECK (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1 FROM attendance_sessions ats
          JOIN class_sections cs ON cs.id = ats."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE ats.id = attendance_records."sessionId"
            AND (cs."classTeacherId" = sp.id OR EXISTS (
              SELECT 1 FROM class_subject_teachers cst
              WHERE cst."classSectionId" = cs.id AND cst."staffProfileId" = sp.id AND cst."deletedAt" IS NULL
            ))
        )
      )
    )
  );
CREATE POLICY attendance_records_delete_policy ON "attendance_records" FOR DELETE
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR']))
  );

DROP POLICY IF EXISTS report_cards_write_policy ON "report_cards";
DROP POLICY IF EXISTS report_cards_insert_policy ON "report_cards";
DROP POLICY IF EXISTS report_cards_update_policy ON "report_cards";
DROP POLICY IF EXISTS report_cards_delete_policy ON "report_cards";
CREATE POLICY report_cards_insert_policy ON "report_cards" FOR INSERT
  WITH CHECK ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])));
CREATE POLICY report_cards_update_policy ON "report_cards" FOR UPDATE
  USING ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])))
  WITH CHECK ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])));
CREATE POLICY report_cards_delete_policy ON "report_cards" FOR DELETE
  USING ((SELECT sms_current_user_id()) IS NOT NULL AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])));
