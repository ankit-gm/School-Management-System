-- CreateEnum
CREATE TYPE "DayOfWeek" AS ENUM ('MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY');

-- AlterTable
ALTER TABLE "staff_profiles" ADD COLUMN "salaryEncrypted" TEXT;

-- CreateTable
CREATE TABLE "timetable_slots" (
    "id" TEXT NOT NULL,
    "academicYearId" TEXT NOT NULL,
    "classSectionId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "dayOfWeek" "DayOfWeek" NOT NULL,
    "periodNumber" INTEGER NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "roomNumber" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "timetable_slots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "timetable_slots_classSectionId_dayOfWeek_idx" ON "timetable_slots"("classSectionId", "dayOfWeek");

-- CreateIndex
CREATE INDEX "timetable_slots_teacherId_dayOfWeek_idx" ON "timetable_slots"("teacherId", "dayOfWeek");

-- Partial unique indexes to prevent class or teacher double-booking in active timetable slots
CREATE UNIQUE INDEX "timetable_slots_class_slot_active_key"
  ON "timetable_slots"("academicYearId", "classSectionId", "dayOfWeek", "periodNumber")
  WHERE "deletedAt" IS NULL;

CREATE UNIQUE INDEX "timetable_slots_teacher_slot_active_key"
  ON "timetable_slots"("academicYearId", "teacherId", "dayOfWeek", "periodNumber")
  WHERE "deletedAt" IS NULL;

-- AddForeignKey
ALTER TABLE "timetable_slots" ADD CONSTRAINT "timetable_slots_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "academic_years"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "timetable_slots" ADD CONSTRAINT "timetable_slots_classSectionId_fkey" FOREIGN KEY ("classSectionId") REFERENCES "class_sections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "timetable_slots" ADD CONSTRAINT "timetable_slots_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "timetable_slots" ADD CONSTRAINT "timetable_slots_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Runtime grants for sms_app
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "timetable_slots" TO sms_app;

-- RLS on timetable_slots
ALTER TABLE "timetable_slots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "timetable_slots" FORCE ROW LEVEL SECURITY;

CREATE POLICY timetable_slots_select_policy ON "timetable_slots"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR','TEACHER','ADMISSIONS'])
      OR (
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1
          FROM student_enrollments se
          JOIN student_guardians sg ON sg."studentId" = se."studentId"
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE se."classSectionId" = timetable_slots."classSectionId"
            AND se."deletedAt" IS NULL
            AND se."status" = 'ACTIVE'
            AND sg."deletedAt" IS NULL
            AND g."userId" = sms_current_user_id()
        )
      )
      OR (
        sms_has_any_role(ARRAY['STUDENT'])
        AND EXISTS (
          SELECT 1
          FROM student_enrollments se
          JOIN students s ON s.id = se."studentId"
          WHERE se."classSectionId" = timetable_slots."classSectionId"
            AND se."deletedAt" IS NULL
            AND se."status" = 'ACTIVE'
            AND s."userId" = sms_current_user_id()
        )
      )
    )
  );

CREATE POLICY timetable_slots_write_policy ON "timetable_slots"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
  );

-- Upgrade staff_profiles from webhook-only deny policy to strict personal-data RLS
DROP POLICY IF EXISTS deny_system_webhook_policy ON "staff_profiles";
DROP POLICY IF EXISTS staff_profiles_deny_webhook_policy ON "staff_profiles";

CREATE POLICY staff_profiles_select_policy ON "staff_profiles"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT'])
      OR (
        sms_has_any_role(ARRAY['TEACHER','LIBRARIAN','ADMISSIONS'])
        AND "userId" = sms_current_user_id()
      )
    )
  );

CREATE POLICY staff_profiles_write_policy ON "staff_profiles"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL'])
  );

-- Security-definer helper returning non-PII teaching display names only for authenticated users (never SYSTEM_WEBHOOK)
CREATE OR REPLACE FUNCTION sms_public_teacher_names(profile_ids text[])
RETURNS TABLE(id text, "employeeCode" text, "displayName" text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    sp.id,
    sp."employeeCode",
    (u."firstName" || ' ' || u."lastName") AS "displayName"
  FROM staff_profiles sp
  JOIN users u ON u.id = sp."userId"
  WHERE sms_current_user_id() IS NOT NULL
    AND NOT COALESCE(sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']), false)
    AND sp."deletedAt" IS NULL
    AND sp.id = ANY(profile_ids);
$$;

REVOKE ALL ON FUNCTION sms_public_teacher_names(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sms_public_teacher_names(text[]) TO sms_app;
