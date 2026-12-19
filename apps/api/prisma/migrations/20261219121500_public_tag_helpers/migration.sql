-- Move PARENT consent-withdrawal subqueries out of public_* table RLS policies into zero-arg SECURITY DEFINER helpers
-- so least-privilege role sms_public can SELECT public_news_posts / public_gallery_items / public_media_assets
-- while holding ZERO SQL privileges on private public_news_student_tags / public_gallery_student_tags tables.

CREATE OR REPLACE FUNCTION public.sms_my_guardian_tagged_news_ids()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    ARRAY(
      SELECT DISTINCT t."newsPostId"
      FROM public."public_news_student_tags" t
      WHERE sms_current_user_id() IS NOT NULL
        AND sms_has_any_role(ARRAY['PARENT'])
        AND NOT sms_has_any_system_context()
        AND t."studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
    ),
    ARRAY[]::text[]
  );
$$;

CREATE OR REPLACE FUNCTION public.sms_my_guardian_tagged_gallery_ids()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    ARRAY(
      SELECT DISTINCT t."galleryItemId"
      FROM public."public_gallery_student_tags" t
      WHERE sms_current_user_id() IS NOT NULL
        AND sms_has_any_role(ARRAY['PARENT'])
        AND NOT sms_has_any_system_context()
        AND t."studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
    ),
    ARRAY[]::text[]
  );
$$;

CREATE OR REPLACE FUNCTION public.sms_my_guardian_tagged_media_ids()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    ARRAY(
      SELECT DISTINCT m_id FROM (
        SELECT gi."mediaAssetId" AS m_id
        FROM public."public_gallery_items" gi
        JOIN public."public_gallery_student_tags" t ON t."galleryItemId" = gi."id"
        WHERE sms_current_user_id() IS NOT NULL
          AND sms_has_any_role(ARRAY['PARENT'])
          AND NOT sms_has_any_system_context()
          AND t."studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
        UNION
        SELECT np."coverMediaId" AS m_id
        FROM public."public_news_posts" np
        JOIN public."public_news_student_tags" t ON t."newsPostId" = np."id"
        WHERE np."coverMediaId" IS NOT NULL
          AND sms_current_user_id() IS NOT NULL
          AND sms_has_any_role(ARRAY['PARENT'])
          AND NOT sms_has_any_system_context()
          AND t."studentId" = ANY ((SELECT public.sms_my_guardian_student_ids())::text[])
      ) sub
    ),
    ARRAY[]::text[]
  );
$$;

REVOKE ALL ON FUNCTION public.sms_my_guardian_tagged_news_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_my_guardian_tagged_news_ids() TO sms_app, sms_public;

REVOKE ALL ON FUNCTION public.sms_my_guardian_tagged_gallery_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_my_guardian_tagged_gallery_ids() TO sms_app, sms_public;

REVOKE ALL ON FUNCTION public.sms_my_guardian_tagged_media_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_my_guardian_tagged_media_ids() TO sms_app, sms_public;

-- Update public_news_posts policies to use zero-arg helper
DROP POLICY IF EXISTS public_news_posts_select_policy ON "public_news_posts";
CREATE POLICY public_news_posts_select_policy ON "public_news_posts" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND (
    (sms_has_any_role(ARRAY['PUBLIC_CONTENT']) AND status = 'PUBLISHED'::"ContentStatus" AND "deletedAt" IS NULL AND ("publishAt" IS NULL OR "publishAt" <= NOW()) AND ("unpublishAt" IS NULL OR "unpublishAt" > NOW()))
    OR sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND "id" = ANY ((SELECT public.sms_my_guardian_tagged_news_ids())::text[]))
  )
);

DROP POLICY IF EXISTS public_news_posts_update_policy ON "public_news_posts";
CREATE POLICY public_news_posts_update_policy ON "public_news_posts" FOR UPDATE USING (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND "id" = ANY ((SELECT public.sms_my_guardian_tagged_news_ids())::text[]))
  )
) WITH CHECK (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND status = 'UNPUBLISHED'::"ContentStatus")
  )
);

-- Update public_gallery_items policies to use zero-arg helper
DROP POLICY IF EXISTS public_gallery_items_select_policy ON "public_gallery_items";
CREATE POLICY public_gallery_items_select_policy ON "public_gallery_items" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND (
    (sms_has_any_role(ARRAY['PUBLIC_CONTENT']) AND status = 'PUBLISHED'::"ContentStatus" AND "deletedAt" IS NULL AND ("publishAt" IS NULL OR "publishAt" <= NOW()) AND ("unpublishAt" IS NULL OR "unpublishAt" > NOW()))
    OR sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND "id" = ANY ((SELECT public.sms_my_guardian_tagged_gallery_ids())::text[]))
  )
);

DROP POLICY IF EXISTS public_gallery_items_update_policy ON "public_gallery_items";
CREATE POLICY public_gallery_items_update_policy ON "public_gallery_items" FOR UPDATE USING (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND "id" = ANY ((SELECT public.sms_my_guardian_tagged_gallery_ids())::text[]))
  )
) WITH CHECK (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_CONTENT_SCHEDULER','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND status = 'UNPUBLISHED'::"ContentStatus")
  )
);

-- Update public_media_assets policies to use zero-arg helper
DROP POLICY IF EXISTS public_media_assets_select_policy ON "public_media_assets";
CREATE POLICY public_media_assets_select_policy ON "public_media_assets" FOR SELECT USING (
  sms_current_user_id() IS NOT NULL AND (
    (sms_has_any_role(ARRAY['PUBLIC_CONTENT']) AND "isPubliclyServable" = true AND "deletedAt" IS NULL AND "scanStatus" = 'CLEAN'::"MediaScanStatus")
    OR sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND "id" = ANY ((SELECT public.sms_my_guardian_tagged_media_ids())::text[]))
  )
);

DROP POLICY IF EXISTS public_media_assets_update_policy ON "public_media_assets";
CREATE POLICY public_media_assets_update_policy ON "public_media_assets" FOR UPDATE USING (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND "id" = ANY ((SELECT public.sms_my_guardian_tagged_media_ids())::text[]))
  )
) WITH CHECK (
  sms_current_user_id() IS NOT NULL AND (
    sms_has_any_role(ARRAY['CONTENT_EDITOR','PRINCIPAL','SUPER_ADMIN','SYSTEM_PRIVACY'])
    OR (sms_has_any_role(ARRAY['PARENT']) AND "isPubliclyServable" = false)
  )
);
