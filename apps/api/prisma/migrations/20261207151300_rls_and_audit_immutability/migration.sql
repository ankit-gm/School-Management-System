-- Grant runtime permissions to non-owner role sms_app (NOBYPASSRLS)
GRANT USAGE ON SCHEMA public TO sms_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO sms_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO sms_app;

-- AuditLog immutability: runtime role can INSERT & SELECT only (no UPDATE/DELETE/TRUNCATE)
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_logs FROM sms_app;

-- Helper functions for transaction-local RLS context
CREATE OR REPLACE FUNCTION sms_current_user_id() RETURNS text AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '');
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION sms_has_any_role(allowed text[]) RETURNS boolean AS $$
  SELECT string_to_array(COALESCE(current_setting('app.role_codes', true), ''), ',') && allowed;
$$ LANGUAGE sql STABLE;

-- 1. Students RLS
ALTER TABLE students ENABLE ROW LEVEL SECURITY;
ALTER TABLE students FORCE ROW LEVEL SECURITY;

CREATE POLICY students_select_policy ON students
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT','ADMISSIONS','LIBRARIAN'])
      OR (
        sms_has_any_role(ARRAY['TEACHER'])
        AND EXISTS (
          SELECT 1
          FROM student_enrollments se
          JOIN class_sections cs ON cs.id = se."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = sms_current_user_id()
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
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1
          FROM student_guardians sg
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE sg."studentId" = students.id
            AND sg."deletedAt" IS NULL
            AND g."userId" = sms_current_user_id()
        )
      )
      OR (
        sms_has_any_role(ARRAY['STUDENT'])
        AND students."userId" = sms_current_user_id()
      )
    )
  );

CREATE POLICY students_write_policy ON students
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR','ADMISSIONS'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR','ADMISSIONS'])
  );

-- 2. Student Documents RLS
ALTER TABLE student_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_documents FORCE ROW LEVEL SECURITY;

CREATE POLICY student_documents_select_policy ON student_documents
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ADMISSIONS'])
      OR (
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1
          FROM student_guardians sg
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE sg."studentId" = student_documents."studentId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = sms_current_user_id()
        )
      )
      OR (
        sms_has_any_role(ARRAY['STUDENT'])
        AND EXISTS (
          SELECT 1 FROM students s
          WHERE s.id = student_documents."studentId"
            AND s."userId" = sms_current_user_id()
        )
      )
    )
  );

CREATE POLICY student_documents_write_policy ON student_documents
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['PRINCIPAL','ADMISSIONS'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['PRINCIPAL','ADMISSIONS'])
  );

-- 3. Parental Consents RLS (DPDP Act)
ALTER TABLE parental_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE parental_consents FORCE ROW LEVEL SECURITY;

CREATE POLICY parental_consents_policy ON parental_consents
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ADMISSIONS'])
      OR (
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1 FROM guardians g
          WHERE g.id = parental_consents."guardianId"
            AND g."userId" = sms_current_user_id()
        )
      )
    )
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ADMISSIONS'])
      OR (
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1 FROM guardians g
          WHERE g.id = parental_consents."guardianId"
            AND g."userId" = sms_current_user_id()
        )
      )
    )
  );

-- 4. Attendance Sessions RLS
ALTER TABLE attendance_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY attendance_sessions_select_policy ON attendance_sessions
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR','PARENT','STUDENT'])
      OR (
        sms_has_any_role(ARRAY['TEACHER'])
        AND EXISTS (
          SELECT 1
          FROM class_sections cs
          JOIN staff_profiles sp ON sp."userId" = sms_current_user_id()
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

CREATE POLICY attendance_sessions_write_policy ON attendance_sessions
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
      OR (
        sms_has_any_role(ARRAY['TEACHER'])
        AND EXISTS (
          SELECT 1
          FROM class_sections cs
          JOIN staff_profiles sp ON sp."userId" = sms_current_user_id()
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
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
      OR (
        sms_has_any_role(ARRAY['TEACHER'])
        AND EXISTS (
          SELECT 1
          FROM class_sections cs
          JOIN staff_profiles sp ON sp."userId" = sms_current_user_id()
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

-- 5. Attendance Records RLS
ALTER TABLE attendance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_records FORCE ROW LEVEL SECURITY;

CREATE POLICY attendance_records_select_policy ON attendance_records
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
      OR (
        sms_has_any_role(ARRAY['TEACHER'])
        AND EXISTS (
          SELECT 1
          FROM attendance_sessions ats
          JOIN class_sections cs ON cs.id = ats."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = sms_current_user_id()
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
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1
          FROM student_guardians sg
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE sg."studentId" = attendance_records."studentId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = sms_current_user_id()
        )
      )
      OR (
        sms_has_any_role(ARRAY['STUDENT'])
        AND EXISTS (
          SELECT 1 FROM students s
          WHERE s.id = attendance_records."studentId"
            AND s."userId" = sms_current_user_id()
        )
      )
    )
  );

CREATE POLICY attendance_records_write_policy ON attendance_records
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
      OR (
        sms_has_any_role(ARRAY['TEACHER'])
        AND EXISTS (
          SELECT 1
          FROM attendance_sessions ats
          JOIN class_sections cs ON cs.id = ats."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = sms_current_user_id()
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
    )
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
      OR (
        sms_has_any_role(ARRAY['TEACHER'])
        AND EXISTS (
          SELECT 1
          FROM attendance_sessions ats
          JOIN class_sections cs ON cs.id = ats."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = sms_current_user_id()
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
    )
  );
