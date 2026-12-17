-- Harden audit_logs (SYSTEM_AUDIT insert-only; SELECT strictly SUPER_ADMIN, PRINCIPAL, SYSTEM_PRIVACY)
-- and scope guardians / student_guardians strictly by role & relationship (avoiding circular RLS).

CREATE OR REPLACE FUNCTION sms_is_own_guardian_record(target_guardian_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.guardians g
    WHERE g.id = target_guardian_id
      AND g."userId" = public.sms_current_user_id()
  );
$$;

REVOKE ALL ON FUNCTION sms_is_own_guardian_record(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sms_is_own_guardian_record(text) TO sms_app;

-- Register SYSTEM_AUDIT in the global system/public context isolator so baseline restrict_sys_*
-- denies SYSTEM_AUDIT across every other table in public schema.
CREATE OR REPLACE FUNCTION sms_has_any_system_context() RETURNS boolean
LANGUAGE sql
STABLE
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

-- 1. Harden audit_logs: replace broad NOT SYSTEM_WEBHOOK policies
DROP POLICY IF EXISTS audit_logs_deny_webhook_policy ON "audit_logs";
DROP POLICY IF EXISTS deny_system_webhook_policy ON "audit_logs";
DROP POLICY IF EXISTS audit_logs_select_policy ON "audit_logs";
DROP POLICY IF EXISTS audit_logs_insert_policy ON "audit_logs";

CREATE POLICY audit_logs_select_policy ON "audit_logs"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (SELECT sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','SYSTEM_PRIVACY']))
  );

CREATE POLICY audit_logs_insert_policy ON "audit_logs"
  FOR INSERT
  WITH CHECK (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (SELECT sms_has_any_role(ARRAY['SYSTEM_AUDIT']))
  );

DROP POLICY IF EXISTS restrict_sys_insert ON "audit_logs";
CREATE POLICY restrict_sys_insert ON "audit_logs"
  AS RESTRICTIVE
  FOR INSERT
  WITH CHECK (
    (NOT (SELECT sms_has_any_system_context()))
    OR (SELECT sms_has_any_role(ARRAY['SYSTEM_AUDIT']))
  );

-- 2. Harden guardians: scope by named staff roles, Teacher own assigned classes, Parent own record, SYSTEM_PRIVACY
DROP POLICY IF EXISTS guardians_deny_webhook_policy ON "guardians";
DROP POLICY IF EXISTS deny_system_webhook_policy ON "guardians";
DROP POLICY IF EXISTS guardians_select_policy ON "guardians";
DROP POLICY IF EXISTS guardians_privacy_select_policy ON "guardians";
DROP POLICY IF EXISTS guardians_insert_policy ON "guardians";
DROP POLICY IF EXISTS guardians_update_policy ON "guardians";
DROP POLICY IF EXISTS guardians_delete_policy ON "guardians";

CREATE POLICY guardians_select_policy ON "guardians"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT','ADMISSIONS']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1
          FROM student_guardians sg
          JOIN student_enrollments se ON se."studentId" = sg."studentId"
          JOIN class_sections cs ON cs.id = se."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE sg."guardianId" = guardians.id
            AND sg."deletedAt" IS NULL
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
        AND "userId" = (SELECT sms_current_user_id())
      )
    )
  );

CREATE POLICY guardians_privacy_select_policy ON "guardians"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (SELECT sms_has_any_role(ARRAY['SYSTEM_PRIVACY']))
  );

CREATE POLICY guardians_insert_policy ON "guardians"
  FOR INSERT
  WITH CHECK (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ADMISSIONS']))
  );

CREATE POLICY guardians_update_policy ON "guardians"
  FOR UPDATE
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ADMISSIONS','SYSTEM_PRIVACY']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT']))
        AND "userId" = (SELECT sms_current_user_id())
      )
    )
  )
  WITH CHECK (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ADMISSIONS','SYSTEM_PRIVACY']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT']))
        AND "userId" = (SELECT sms_current_user_id())
      )
    )
  );

CREATE POLICY guardians_delete_policy ON "guardians"
  FOR DELETE
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL']))
  );

-- 3. Harden student_guardians: mirror least-privilege role & relationship scoping
DROP POLICY IF EXISTS student_guardians_deny_webhook_policy ON "student_guardians";
DROP POLICY IF EXISTS deny_system_webhook_policy ON "student_guardians";
DROP POLICY IF EXISTS student_guardians_select_policy ON "student_guardians";
DROP POLICY IF EXISTS student_guardians_insert_policy ON "student_guardians";
DROP POLICY IF EXISTS student_guardians_update_policy ON "student_guardians";
DROP POLICY IF EXISTS student_guardians_delete_policy ON "student_guardians";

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
        AND sms_is_own_guardian_record(student_guardians."guardianId")
      )
    )
  );

CREATE POLICY student_guardians_insert_policy ON "student_guardians"
  FOR INSERT
  WITH CHECK (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ADMISSIONS']))
  );

CREATE POLICY student_guardians_update_policy ON "student_guardians"
  FOR UPDATE
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ADMISSIONS']))
  )
  WITH CHECK (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL','ADMISSIONS']))
  );

CREATE POLICY student_guardians_delete_policy ON "student_guardians"
  FOR DELETE
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (SELECT sms_has_any_role(ARRAY['PRINCIPAL']))
  );
