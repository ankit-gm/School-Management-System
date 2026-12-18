-- Replace all parameterized SECURITY DEFINER RLS helpers with zero-argument () session-GUC helpers
-- returning uuid/text arrays so PostgreSQL evaluates each helper ONCE via (SELECT ...) InitPlan
-- and drives index scans without row-by-row SECURITY DEFINER calls or recursive AST expansion.

DROP POLICY IF EXISTS student_guardians_select_policy ON "student_guardians";
DROP POLICY IF EXISTS students_select_policy ON "students";
DROP POLICY IF EXISTS invoices_select_policy ON "invoices";
DROP POLICY IF EXISTS payments_select_policy ON "payments";
DROP POLICY IF EXISTS payments_insert_policy ON "payments";
DROP POLICY IF EXISTS credit_notes_select_policy ON "credit_notes";
DROP POLICY IF EXISTS receipts_select_policy ON "receipts";
DROP POLICY IF EXISTS report_cards_select_policy ON "report_cards";
DROP POLICY IF EXISTS exam_results_select_policy ON "exam_results";

DROP FUNCTION IF EXISTS public.sms_can_access_payment(text);
DROP FUNCTION IF EXISTS public.sms_can_access_invoice(text);
DROP FUNCTION IF EXISTS public.sms_is_student_parent_or_self(text);
DROP FUNCTION IF EXISTS public.sms_is_parent_of_student(text);
DROP FUNCTION IF EXISTS public.sms_is_own_guardian_record(text);

-- Lock down trigger & system context functions' search_path / ACL explicitly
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
      'PUBLIC_STATUS_LOOKUP'
    ]),
    false
  );
$$;

REVOKE ALL ON FUNCTION public.sms_audit_logs_hash_chain_trigger() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_audit_logs_hash_chain_trigger() TO sms_app;

-- Level 1 helpers (zero arguments; identity derived strictly from session GUCs)
CREATE OR REPLACE FUNCTION public.sms_my_guardian_ids() RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN public.sms_current_user_id() IS NULL THEN ARRAY[]::text[]
    ELSE COALESCE(
      ARRAY(
        SELECT g.id
        FROM public.guardians g
        WHERE g."deletedAt" IS NULL
          AND g."userId" = public.sms_current_user_id()
      ),
      ARRAY[]::text[]
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.sms_my_guardian_student_ids() RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN public.sms_current_user_id() IS NULL
      OR NOT COALESCE(public.sms_has_any_role(ARRAY['PARENT']), false)
    THEN ARRAY[]::text[]
    ELSE COALESCE(
      ARRAY(
        SELECT DISTINCT sg."studentId"
        FROM public.student_guardians sg
        JOIN public.guardians g ON g.id = sg."guardianId"
        WHERE sg."deletedAt" IS NULL
          AND g."deletedAt" IS NULL
          AND g."userId" = public.sms_current_user_id()
      ),
      ARRAY[]::text[]
    )
  END;
$$;

-- Level 3 helper (depends only on student_guardians, guardians, students — never called by students policy)
CREATE OR REPLACE FUNCTION public.sms_my_accessible_student_ids() RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN public.sms_current_user_id() IS NULL THEN ARRAY[]::text[]
    ELSE COALESCE(
      ARRAY(
        SELECT sg."studentId"
        FROM public.student_guardians sg
        JOIN public.guardians g ON g.id = sg."guardianId"
        WHERE COALESCE(public.sms_has_any_role(ARRAY['PARENT']), false)
          AND sg."deletedAt" IS NULL
          AND g."deletedAt" IS NULL
          AND g."userId" = public.sms_current_user_id()
        UNION
        SELECT s.id
        FROM public.students s
        WHERE COALESCE(public.sms_has_any_role(ARRAY['STUDENT']), false)
          AND s."deletedAt" IS NULL
          AND s."userId" = public.sms_current_user_id()
      ),
      ARRAY[]::text[]
    )
  END;
$$;

-- Level 4 helper (depends on invoices -> sms_my_accessible_student_ids — never called by invoices policy)
CREATE OR REPLACE FUNCTION public.sms_my_accessible_invoice_ids() RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN public.sms_current_user_id() IS NULL
      OR NOT COALESCE(public.sms_has_any_role(ARRAY['PARENT','STUDENT']), false)
    THEN ARRAY[]::text[]
    ELSE COALESCE(
      ARRAY(
        SELECT i.id
        FROM public.invoices i
        WHERE i."deletedAt" IS NULL
          AND i."studentId" = ANY (public.sms_my_accessible_student_ids())
      ),
      ARRAY[]::text[]
    )
  END;
$$;

-- Level 5 helper (depends on payments -> sms_my_accessible_invoice_ids — never called by payments policy)
CREATE OR REPLACE FUNCTION public.sms_my_accessible_payment_ids() RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN public.sms_current_user_id() IS NULL
      OR NOT COALESCE(public.sms_has_any_role(ARRAY['PARENT','STUDENT']), false)
    THEN ARRAY[]::text[]
    ELSE COALESCE(
      ARRAY(
        SELECT p.id
        FROM public.payments p
        WHERE p."invoiceId" = ANY (public.sms_my_accessible_invoice_ids())
      ),
      ARRAY[]::text[]
    )
  END;
$$;

REVOKE ALL ON FUNCTION public.sms_my_guardian_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_my_guardian_ids() TO sms_app;

REVOKE ALL ON FUNCTION public.sms_my_guardian_student_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_my_guardian_student_ids() TO sms_app;

REVOKE ALL ON FUNCTION public.sms_my_accessible_student_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_my_accessible_student_ids() TO sms_app;

REVOKE ALL ON FUNCTION public.sms_my_accessible_invoice_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_my_accessible_invoice_ids() TO sms_app;

REVOKE ALL ON FUNCTION public.sms_my_accessible_payment_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_my_accessible_payment_ids() TO sms_app;

-- Recreate RLS policies using single-evaluation (SELECT helper()) InitPlan arrays
CREATE POLICY student_guardians_select_policy ON "student_guardians"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT','ADMISSIONS','SYSTEM_PRIVACY']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1
          FROM student_enrollments se
          JOIN class_sections cs ON cs.id = se."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE se."studentId" = student_guardians."studentId"
            AND se."deletedAt" IS NULL
            AND cs."deletedAt" IS NULL
            AND (
              cs."classTeacherId" = sp.id
              OR EXISTS (
                SELECT 1
                FROM class_subject_teachers cst
                WHERE cst."classSectionId" = cs.id
                  AND cst."staffProfileId" = sp.id
                  AND cst."deletedAt" IS NULL
              )
            )
        )
      )
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT']))
        AND "guardianId" = ANY ((SELECT public.sms_my_guardian_ids())::text[])
      )
    )
  );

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
        AND students.id = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
      )
      OR (
        (SELECT sms_has_any_role(ARRAY['STUDENT']))
        AND students."userId" = (SELECT sms_current_user_id())
      )
    )
  );

CREATE POLICY invoices_select_policy ON "invoices"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','LIBRARIAN','SYSTEM_WEBHOOK']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT','STUDENT']))
        AND "studentId" = ANY ((SELECT public.sms_my_accessible_student_ids())::text[])
      )
    )
  );

CREATE POLICY payments_select_policy ON "payments"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','SYSTEM_WEBHOOK']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT','STUDENT']))
        AND "invoiceId" = ANY ((SELECT public.sms_my_accessible_invoice_ids())::text[])
      )
    )
  );

CREATE POLICY payments_insert_policy ON "payments"
  FOR INSERT
  WITH CHECK (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT']))
        AND "invoiceId" = ANY ((SELECT public.sms_my_accessible_invoice_ids())::text[])
      )
    )
  );

CREATE POLICY credit_notes_select_policy ON "credit_notes"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','SYSTEM_WEBHOOK']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT','STUDENT']))
        AND "invoiceId" = ANY ((SELECT public.sms_my_accessible_invoice_ids())::text[])
      )
    )
  );

CREATE POLICY receipts_select_policy ON "receipts"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','SYSTEM_WEBHOOK']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT','STUDENT']))
        AND "paymentId" = ANY ((SELECT public.sms_my_accessible_payment_ids())::text[])
      )
    )
  );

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
        AND "publishedAt" IS NOT NULL
        AND "studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
      )
      OR (
        (SELECT sms_has_any_role(ARRAY['STUDENT']))
        AND "publishedAt" IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM students s
          WHERE s.id = report_cards."studentId"
            AND s."userId" = (SELECT sms_current_user_id())
        )
      )
    )
  );

CREATE POLICY exam_results_select_policy ON "exam_results"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1
          FROM exam_subjects es
          JOIN class_sections cs ON cs.id = es."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE es.id = exam_results."examSubjectId"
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
        AND "studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
        AND EXISTS (
          SELECT 1 FROM exam_subjects es
          JOIN exams e ON e.id = es."examId"
          WHERE es.id = exam_results."examSubjectId"
            AND e."publishedAt" IS NOT NULL
        )
      )
      OR (
        (SELECT sms_has_any_role(ARRAY['STUDENT']))
        AND EXISTS (
          SELECT 1 FROM exam_subjects es
          JOIN exams e ON e.id = es."examId"
          WHERE es.id = exam_results."examSubjectId"
            AND e."publishedAt" IS NOT NULL
        )
        AND EXISTS (
          SELECT 1 FROM students s
          WHERE s.id = exam_results."studentId"
            AND s."userId" = (SELECT sms_current_user_id())
        )
      )
    )
  );
