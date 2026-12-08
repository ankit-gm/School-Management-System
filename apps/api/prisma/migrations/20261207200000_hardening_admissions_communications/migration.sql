-- CreateEnum
CREATE TYPE "SubstitutionStatus" AS ENUM ('ASSIGNED', 'CANCELLED');
CREATE TYPE "EnquiryStatus" AS ENUM ('NEW', 'CONTACTED', 'CONVERTED', 'CLOSED');
CREATE TYPE "ApplicationStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'ENROLLED');
CREATE TYPE "AnnouncementStatus" AS ENUM ('PENDING_APPROVAL', 'PUBLISHED', 'REJECTED');
CREATE TYPE "NotificationChannel" AS ENUM ('IN_APP', 'EMAIL', 'SMS');
CREATE TYPE "NotificationStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED');

-- AlterTable: academic_years closed flag & class assignment reassignment flags
ALTER TABLE "academic_years" ADD COLUMN "isClosed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "class_sections" ADD COLUMN "reassignmentRequired" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "class_subject_teachers" ADD COLUMN "reassignmentRequired" BOOLEAN NOT NULL DEFAULT false;

-- Restrict teacher_directory strictly to displayName (drop employeeCode)
DROP INDEX IF EXISTS "teacher_directory_employeeCode_key";
ALTER TABLE "teacher_directory" DROP COLUMN IF EXISTS "employeeCode";

-- Room clash protection on timetable_slots (case-insensitive room per year/day/period when active)
CREATE UNIQUE INDEX "timetable_slots_room_slot_active_key"
  ON "timetable_slots"("academicYearId", lower("roomNumber"), "dayOfWeek", "periodNumber")
  WHERE "deletedAt" IS NULL AND "roomNumber" IS NOT NULL AND "roomNumber" <> '';

-- CreateTable: user_invite_tokens
CREATE TABLE "user_invite_tokens" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_invite_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "user_invite_tokens_tokenHash_key" ON "user_invite_tokens"("tokenHash");
CREATE INDEX "user_invite_tokens_userId_idx" ON "user_invite_tokens"("userId");
ALTER TABLE "user_invite_tokens" ADD CONSTRAINT "user_invite_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable: timetable_substitutions
CREATE TABLE "timetable_substitutions" (
    "id" TEXT NOT NULL,
    "timetableSlotId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "originalTeacherId" TEXT NOT NULL,
    "substituteTeacherId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "SubstitutionStatus" NOT NULL DEFAULT 'ASSIGNED',
    "assignedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "timetable_substitutions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "timetable_substitutions_date_idx" ON "timetable_substitutions"("date");
CREATE INDEX "timetable_substitutions_substituteTeacherId_date_idx" ON "timetable_substitutions"("substituteTeacherId", "date");
CREATE UNIQUE INDEX "timetable_substitutions_slot_date_active_key"
  ON "timetable_substitutions"("timetableSlotId", "date")
  WHERE "status" = 'ASSIGNED';
ALTER TABLE "timetable_substitutions" ADD CONSTRAINT "timetable_substitutions_timetableSlotId_fkey" FOREIGN KEY ("timetableSlotId") REFERENCES "timetable_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "timetable_substitutions" ADD CONSTRAINT "timetable_substitutions_originalTeacherId_fkey" FOREIGN KEY ("originalTeacherId") REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "timetable_substitutions" ADD CONSTRAINT "timetable_substitutions_substituteTeacherId_fkey" FOREIGN KEY ("substituteTeacherId") REFERENCES "staff_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable: admission_enquiries
CREATE TABLE "admission_enquiries" (
    "id" TEXT NOT NULL,
    "enquiryNumber" TEXT NOT NULL,
    "applicantName" TEXT NOT NULL,
    "guardianName" TEXT NOT NULL,
    "guardianPhone" TEXT NOT NULL,
    "guardianEmail" TEXT,
    "targetGradeId" TEXT NOT NULL,
    "academicYearId" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'WEBSITE',
    "status" "EnquiryStatus" NOT NULL DEFAULT 'NEW',
    "assignedToId" TEXT,
    "notes" TEXT,
    "consentGranted" BOOLEAN NOT NULL DEFAULT false,
    "consentVersion" TEXT,
    "consentIpAddress" TEXT,
    "consentRecordedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "admission_enquiries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "admission_enquiries_enquiryNumber_key" ON "admission_enquiries"("enquiryNumber");
CREATE INDEX "admission_enquiries_status_idx" ON "admission_enquiries"("status");
ALTER TABLE "admission_enquiries" ADD CONSTRAINT "admission_enquiries_targetGradeId_fkey" FOREIGN KEY ("targetGradeId") REFERENCES "grade_levels"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admission_enquiries" ADD CONSTRAINT "admission_enquiries_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "academic_years"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable: admission_applications
CREATE TABLE "admission_applications" (
    "id" TEXT NOT NULL,
    "applicationNumber" TEXT NOT NULL,
    "enquiryId" TEXT,
    "academicYearId" TEXT NOT NULL,
    "targetGradeId" TEXT NOT NULL,
    "applicantFirstName" TEXT NOT NULL,
    "applicantLastName" TEXT NOT NULL,
    "dob" DATE NOT NULL,
    "gender" "Gender" NOT NULL,
    "guardianFirstName" TEXT NOT NULL,
    "guardianLastName" TEXT NOT NULL,
    "guardianPhone" TEXT NOT NULL,
    "guardianEmail" TEXT,
    "guardianRelationship" "RelationshipType" NOT NULL,
    "govIdEncrypted" TEXT,
    "govIdHmac" TEXT,
    "healthAlert" TEXT,
    "address" TEXT,
    "dedupKey" TEXT NOT NULL,
    "consentVersion" TEXT NOT NULL DEFAULT 'v1.0',
    "consentMethod" "ConsentVerificationMethod" NOT NULL DEFAULT 'SIGNED_FORM',
    "consentIpAddress" TEXT,
    "status" "ApplicationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "decisionNotes" TEXT,
    "onboardedStudentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "admission_applications_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "admission_applications_applicationNumber_key" ON "admission_applications"("applicationNumber");
CREATE UNIQUE INDEX "admission_applications_dedupKey_key" ON "admission_applications"("dedupKey");
CREATE UNIQUE INDEX "admission_applications_onboardedStudentId_key" ON "admission_applications"("onboardedStudentId");
CREATE INDEX "admission_applications_status_idx" ON "admission_applications"("status");
CREATE INDEX "admission_applications_govIdHmac_idx" ON "admission_applications"("govIdHmac");
ALTER TABLE "admission_applications" ADD CONSTRAINT "admission_applications_enquiryId_fkey" FOREIGN KEY ("enquiryId") REFERENCES "admission_enquiries"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "admission_applications" ADD CONSTRAINT "admission_applications_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "academic_years"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admission_applications" ADD CONSTRAINT "admission_applications_targetGradeId_fkey" FOREIGN KEY ("targetGradeId") REFERENCES "grade_levels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable: admission_documents
CREATE TABLE "admission_documents" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "type" "DocumentType" NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "uploadedByIp" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "admission_documents_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "admission_documents_applicationId_idx" ON "admission_documents"("applicationId");
ALTER TABLE "admission_documents" ADD CONSTRAINT "admission_documents_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "admission_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable: announcements
CREATE TABLE "announcements" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "audienceRoles" JSONB NOT NULL,
    "targetClassSectionId" TEXT,
    "channels" JSONB NOT NULL,
    "status" "AnnouncementStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "isBroadcast" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT NOT NULL,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "announcements_status_idx" ON "announcements"("status");

-- CreateTable: notifications
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "announcementId" TEXT,
    "recipientUserId" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "deliveryStatus" "NotificationStatus" NOT NULL DEFAULT 'QUEUED',
    "providerMessageId" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "notifications_recipientUserId_readAt_idx" ON "notifications"("recipientUserId", "readAt");
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_announcementId_fkey" FOREIGN KEY ("announcementId") REFERENCES "announcements"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipientUserId_fkey" FOREIGN KEY ("recipientUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Runtime grants for sms_app
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  "user_invite_tokens",
  "timetable_substitutions",
  "admission_enquiries",
  "admission_applications",
  "admission_documents",
  "announcements",
  "notifications"
TO sms_app;

-- FORCE ROW LEVEL SECURITY on all new tables
ALTER TABLE "user_invite_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user_invite_tokens" FORCE ROW LEVEL SECURITY;
CREATE POLICY user_invite_tokens_policy ON "user_invite_tokens"
  FOR ALL
  USING (NOT COALESCE(sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']), false))
  WITH CHECK (NOT COALESCE(sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']), false));

ALTER TABLE "timetable_substitutions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "timetable_substitutions" FORCE ROW LEVEL SECURITY;
CREATE POLICY timetable_substitutions_select_policy ON "timetable_substitutions"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR','TEACHER','ADMISSIONS'])
      OR (
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1
          FROM timetable_slots ts
          JOIN student_enrollments se ON se."classSectionId" = ts."classSectionId"
          JOIN student_guardians sg ON sg."studentId" = se."studentId"
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE ts.id = timetable_substitutions."timetableSlotId"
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
          FROM timetable_slots ts
          JOIN student_enrollments se ON se."classSectionId" = ts."classSectionId"
          JOIN students s ON s.id = se."studentId"
          WHERE ts.id = timetable_substitutions."timetableSlotId"
            AND se."deletedAt" IS NULL
            AND se."status" = 'ACTIVE'
            AND s."userId" = sms_current_user_id()
        )
      )
    )
  );
CREATE POLICY timetable_substitutions_write_policy ON "timetable_substitutions"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
  );

-- Admissions PII RLS: public intake context may ONLY INSERT into admission_enquiries (zero SELECT)
ALTER TABLE "admission_enquiries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admission_enquiries" FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_enquiries_select_policy ON "admission_enquiries"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT'])
  );
CREATE POLICY admission_enquiries_insert_policy ON "admission_enquiries"
  FOR INSERT
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL','PUBLIC_ADMISSIONS_INTAKE'])
  );
CREATE POLICY admission_enquiries_update_policy ON "admission_enquiries"
  FOR UPDATE
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL'])
  );
CREATE POLICY admission_enquiries_delete_policy ON "admission_enquiries"
  FOR DELETE
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL'])
  );

ALTER TABLE "admission_applications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admission_applications" FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_applications_select_policy ON "admission_applications"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT'])
  );
CREATE POLICY admission_applications_write_policy ON "admission_applications"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL'])
  );

ALTER TABLE "admission_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admission_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY admission_documents_select_policy ON "admission_documents"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL'])
  );
CREATE POLICY admission_documents_write_policy ON "admission_documents"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ADMISSIONS','PRINCIPAL'])
  );

-- Communications RLS
ALTER TABLE "announcements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "announcements" FORCE ROW LEVEL SECURITY;
CREATE POLICY announcements_select_policy ON "announcements"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT','ADMISSIONS','LIBRARIAN'])
      OR (
        sms_has_any_role(ARRAY['TEACHER'])
        AND (
          "createdById" = sms_current_user_id()
          OR (
            "status" = 'PUBLISHED'
            AND (
              "targetClassSectionId" IS NULL
              OR EXISTS (
                SELECT 1 FROM class_sections cs
                JOIN staff_profiles sp ON sp."userId" = sms_current_user_id()
                WHERE cs.id = announcements."targetClassSectionId"
                  AND (
                    cs."classTeacherId" = sp.id
                    OR EXISTS (
                      SELECT 1 FROM class_subject_teachers cst
                      WHERE cst."classSectionId" = cs.id AND cst."staffProfileId" = sp.id AND cst."deletedAt" IS NULL
                    )
                  )
              )
            )
          )
        )
      )
      OR (
        sms_has_any_role(ARRAY['PARENT'])
        AND "status" = 'PUBLISHED'
        AND (
          "targetClassSectionId" IS NULL
          OR EXISTS (
            SELECT 1 FROM student_enrollments se
            JOIN student_guardians sg ON sg."studentId" = se."studentId"
            JOIN guardians g ON g.id = sg."guardianId"
            WHERE se."classSectionId" = announcements."targetClassSectionId"
              AND se."deletedAt" IS NULL AND se."status" = 'ACTIVE'
              AND sg."deletedAt" IS NULL AND g."userId" = sms_current_user_id()
          )
        )
      )
      OR (
        sms_has_any_role(ARRAY['STUDENT'])
        AND "status" = 'PUBLISHED'
        AND (
          "targetClassSectionId" IS NULL
          OR EXISTS (
            SELECT 1 FROM student_enrollments se
            JOIN students s ON s.id = se."studentId"
            WHERE se."classSectionId" = announcements."targetClassSectionId"
              AND se."deletedAt" IS NULL AND se."status" = 'ACTIVE'
              AND s."userId" = sms_current_user_id()
          )
        )
      )
    )
  );
CREATE POLICY announcements_write_policy ON "announcements"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','TEACHER','ACCOUNTANT','ADMISSIONS','LIBRARIAN'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','TEACHER','ACCOUNTANT','ADMISSIONS','LIBRARIAN'])
  );

ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;
CREATE POLICY notifications_select_policy ON "notifications"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      "recipientUserId" = sms_current_user_id()
      OR sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL'])
    )
  );
CREATE POLICY notifications_insert_policy ON "notifications"
  FOR INSERT
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND NOT COALESCE(sms_has_any_role(ARRAY['SYSTEM_WEBHOOK']), false)
  );
CREATE POLICY notifications_update_policy ON "notifications"
  FOR UPDATE
  USING (
    sms_current_user_id() IS NOT NULL
    AND "recipientUserId" = sms_current_user_id()
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND "recipientUserId" = sms_current_user_id()
  );
