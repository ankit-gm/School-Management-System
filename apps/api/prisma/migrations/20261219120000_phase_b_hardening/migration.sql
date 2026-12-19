-- Phase B Hardening Migration:
-- 1. Narrow zero-arg SECURITY DEFINER helper for SYSTEM_CONTENT_PII_SCAN (names & class labels only)
-- 2. Restrict direct table SELECT under SYSTEM_CONTENT_PII_SCAN to the function owner (sms_migrator)
-- 3. Least-privilege PostgreSQL role sms_public with grants strictly on public_* tables

-- 1. Drop/recreate narrow SECURITY DEFINER helper (zero args, pinned search_path, EXECUTE only to sms_app)
CREATE OR REPLACE FUNCTION public.sms_content_pii_scan_terms()
RETURNS TABLE(kind text, label text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT 'STUDENT_NAME'::text AS kind,
         trim(both from (s."firstName" || ' ' || s."lastName")) AS label
  FROM public."students" s
  WHERE sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SYSTEM_CONTENT_PII_SCAN'])
    AND s."deletedAt" IS NULL
  UNION ALL
  SELECT 'CLASS_SECTION'::text AS kind,
         trim(both from (gl."name" || '|' || gl."code" || '|' || cs."name")) AS label
  FROM public."class_sections" cs
  JOIN public."grade_levels" gl ON gl."id" = cs."gradeLevelId"
  WHERE sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SYSTEM_CONTENT_PII_SCAN'])
    AND cs."deletedAt" IS NULL
    AND gl."deletedAt" IS NULL;
$$;

REVOKE ALL ON FUNCTION public.sms_content_pii_scan_terms() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_content_pii_scan_terms() TO sms_app;

-- 2. Lock down direct table SELECT on students, grade_levels, class_sections so sms_app under SYSTEM_CONTENT_PII_SCAN sees 0 rows directly
DROP POLICY IF EXISTS restrict_sys_select ON "students";
CREATE POLICY restrict_sys_select ON "students" AS RESTRICTIVE FOR SELECT
  USING (
    NOT sms_has_any_system_context()
    OR sms_has_any_role(ARRAY['SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['SYSTEM_CONTENT_PII_SCAN']) AND current_user = 'sms_migrator')
  );

DROP POLICY IF EXISTS students_pii_scan_select_policy ON "students";
CREATE POLICY students_pii_scan_select_policy ON "students" FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SYSTEM_CONTENT_PII_SCAN'])
    AND current_user = 'sms_migrator'
  );

DROP POLICY IF EXISTS restrict_sys_select ON "grade_levels";
CREATE POLICY restrict_sys_select ON "grade_levels" AS RESTRICTIVE FOR SELECT
  USING (
    NOT sms_has_any_system_context()
    OR sms_has_any_role(ARRAY['PUBLIC_ADMISSIONS_INTAKE'])
    OR (sms_has_any_role(ARRAY['SYSTEM_CONTENT_PII_SCAN']) AND current_user = 'sms_migrator')
  );

DROP POLICY IF EXISTS restrict_sys_select ON "class_sections";
CREATE POLICY restrict_sys_select ON "class_sections" AS RESTRICTIVE FOR SELECT
  USING (
    NOT sms_has_any_system_context()
    OR (sms_has_any_role(ARRAY['SYSTEM_CONTENT_PII_SCAN']) AND current_user = 'sms_migrator')
  );

-- 3. Least-privilege grants for dedicated PublicPrismaService role (sms_public, pre-created without BYPASSRLS)
-- Role creation runs at infrastructure/init time (alongside sms_app); this migration grants public_* objects only.

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sms_public;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM sms_public;
GRANT USAGE ON SCHEMA public TO sms_public;

GRANT EXECUTE ON FUNCTION public.sms_current_user_id() TO sms_public;
GRANT EXECUTE ON FUNCTION public.sms_has_any_role(text[]) TO sms_public;
GRANT EXECUTE ON FUNCTION public.sms_has_any_system_context() TO sms_public;
GRANT EXECUTE ON FUNCTION public.sms_my_guardian_student_ids() TO sms_public;

GRANT SELECT ON TABLE
  "public_site_settings",
  "public_pages",
  "public_news_posts",
  "public_events",
  "public_notices",
  "public_gallery_albums",
  "public_gallery_items",
  "public_downloads",
  "public_staff_directory",
  "public_testimonials",
  "public_job_postings",
  "public_media_assets"
TO sms_public;

GRANT INSERT ON TABLE
  "public_contact_submissions",
  "public_career_applications"
TO sms_public;
