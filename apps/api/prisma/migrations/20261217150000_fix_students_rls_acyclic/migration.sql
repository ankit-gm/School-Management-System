-- Fix students_select_policy acyclic DAG so NOBYPASSRLS FORCE RLS never recurses on students
-- when sms_is_student_parent_or_self queries students.

CREATE OR REPLACE FUNCTION public.sms_is_parent_of_student(target_student_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.student_guardians sg
    JOIN public.guardians g ON g.id = sg."guardianId"
    WHERE sg."studentId" = target_student_id
      AND sg."deletedAt" IS NULL
      AND g."deletedAt" IS NULL
      AND g."userId" = public.sms_current_user_id()
  );
$$;

REVOKE ALL ON FUNCTION public.sms_is_parent_of_student(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_is_parent_of_student(text) TO sms_app;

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
        AND sms_is_parent_of_student(students.id)
      )
      OR (
        (SELECT sms_has_any_role(ARRAY['STUDENT']))
        AND students."userId" = (SELECT sms_current_user_id())
      )
    )
  );
