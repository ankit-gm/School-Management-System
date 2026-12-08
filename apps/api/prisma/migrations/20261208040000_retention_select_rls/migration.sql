-- Allow SYSTEM_RETENTION worker to count (dryRun) & purge expired/abandoned rows under FORCE RLS
CREATE POLICY admission_applications_retention_select_policy ON "admission_applications"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SYSTEM_RETENTION'])
    AND "status" IN ('REJECTED', 'DRAFT')
  );

CREATE POLICY announcements_retention_select_policy ON "announcements"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SYSTEM_RETENTION'])
  );

CREATE POLICY notifications_retention_select_policy ON "notifications"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SYSTEM_RETENTION'])
  );
