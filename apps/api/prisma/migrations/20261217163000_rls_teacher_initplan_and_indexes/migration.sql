-- Move TEACHER 6-table assignment AST into zero-argument InitPlan SECURITY DEFINER array helpers
-- so PostgreSQL plans queries in <1ms without repeating student_enrollments -> class_sections -> cst
-- across guardians, student_guardians, students, and report_cards, and add composite report_card index.

CREATE INDEX IF NOT EXISTS "report_cards_examId_studentId_publishedAt_idx"
  ON "report_cards" ("examId", "studentId", "publishedAt");

-- Zero-argument TEACHER assigned-student helper (strictly session-GUC identity)
CREATE OR REPLACE FUNCTION public.sms_my_teacher_student_ids() RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN public.sms_current_user_id() IS NULL
      OR NOT COALESCE(public.sms_has_any_role(ARRAY['TEACHER']), false)
    THEN ARRAY[]::text[]
    ELSE COALESCE(
      ARRAY(
        SELECT DISTINCT se."studentId"
        FROM public.student_enrollments se
        JOIN public.class_sections cs ON cs.id = se."classSectionId"
        JOIN public.staff_profiles sp ON sp."userId" = public.sms_current_user_id()
        WHERE se."deletedAt" IS NULL
          AND cs."deletedAt" IS NULL
          AND (
            cs."classTeacherId" = sp.id
            OR EXISTS (
              SELECT 1
              FROM public.class_subject_teachers cst
              WHERE cst."classSectionId" = cs.id
                AND cst."staffProfileId" = sp.id
                AND cst."deletedAt" IS NULL
            )
          )
      ),
      ARRAY[]::text[]
    )
  END;
$$;

-- Zero-argument TEACHER assigned-guardian helper (depends on sms_my_teacher_student_ids + student_guardians)
CREATE OR REPLACE FUNCTION public.sms_my_teacher_guardian_ids() RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN public.sms_current_user_id() IS NULL
      OR NOT COALESCE(public.sms_has_any_role(ARRAY['TEACHER']), false)
    THEN ARRAY[]::text[]
    ELSE COALESCE(
      ARRAY(
        SELECT DISTINCT sg."guardianId"
        FROM public.student_guardians sg
        WHERE sg."deletedAt" IS NULL
          AND sg."studentId" = ANY (public.sms_my_teacher_student_ids())
      ),
      ARRAY[]::text[]
    )
  END;
$$;

REVOKE ALL ON FUNCTION public.sms_my_teacher_student_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_my_teacher_student_ids() TO sms_app;

REVOKE ALL ON FUNCTION public.sms_my_teacher_guardian_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_my_teacher_guardian_ids() TO sms_app;

-- Rewrite guardians, student_guardians, students, and report_cards SELECT policies
-- using single-evaluation (SELECT ...)::text[] InitPlans for TEACHER & PARENT branches.
DROP POLICY IF EXISTS guardians_select_policy ON "guardians";
CREATE POLICY guardians_select_policy ON "guardians"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT','ADMISSIONS']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND guardians.id = ANY ((SELECT public.sms_my_teacher_guardian_ids())::text[])
      )
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT']))
        AND "userId" = (SELECT sms_current_user_id())
      )
    )
  );

DROP POLICY IF EXISTS student_guardians_select_policy ON "student_guardians";
CREATE POLICY student_guardians_select_policy ON "student_guardians"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT','ADMISSIONS','SYSTEM_PRIVACY']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND "studentId" = ANY ((SELECT public.sms_my_teacher_student_ids())::text[])
      )
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT']))
        AND "guardianId" = ANY ((SELECT public.sms_my_guardian_ids())::text[])
      )
    )
  );

DROP POLICY IF EXISTS students_select_policy ON "students";
CREATE POLICY students_select_policy ON "students"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT','ADMISSIONS','LIBRARIAN']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND students.id = ANY ((SELECT public.sms_my_teacher_student_ids())::text[])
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

DROP POLICY IF EXISTS report_cards_select_policy ON "report_cards";
CREATE POLICY report_cards_select_policy ON "report_cards"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND "studentId" = ANY ((SELECT public.sms_my_teacher_student_ids())::text[])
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
