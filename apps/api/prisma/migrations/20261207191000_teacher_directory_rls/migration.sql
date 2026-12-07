DROP FUNCTION IF EXISTS sms_public_teacher_names(text[]);

CREATE TABLE "teacher_directory" (
    "id" TEXT NOT NULL,
    "employeeCode" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "teacher_directory_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "teacher_directory_employeeCode_key" ON "teacher_directory"("employeeCode");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "teacher_directory" TO sms_app;

ALTER TABLE "teacher_directory" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "teacher_directory" FORCE ROW LEVEL SECURITY;

-- Backfill non-PII display names from active staff profiles before enforcing strict RLS
INSERT INTO "teacher_directory" ("id", "employeeCode", "displayName", "updatedAt")
SELECT sp.id, sp."employeeCode", (u."firstName" || ' ' || u."lastName"), NOW()
FROM staff_profiles sp
JOIN users u ON u.id = sp."userId"
WHERE sp."deletedAt" IS NULL
ON CONFLICT ("id") DO UPDATE
SET "employeeCode" = EXCLUDED."employeeCode",
    "displayName" = EXCLUDED."displayName",
    "updatedAt" = NOW();

CREATE POLICY teacher_directory_select_policy ON "teacher_directory"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND NOT COALESCE(sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']), false)
  );

CREATE POLICY teacher_directory_write_policy ON "teacher_directory"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL'])
  );
