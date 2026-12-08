-- Allow SYSTEM_PRIVACY (verified DSAR export & erasure retention accounting) to count/read receipts without bypassing RLS
CREATE POLICY receipts_privacy_select_policy ON "receipts"
  FOR SELECT
  USING (sms_current_user_id() IS NOT NULL AND sms_has_any_role(ARRAY['SYSTEM_PRIVACY']));
