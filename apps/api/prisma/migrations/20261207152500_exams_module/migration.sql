-- CreateEnum
CREATE TYPE "ExamType" AS ENUM ('UNIT_TEST', 'MID_TERM', 'FINAL');

-- CreateTable
CREATE TABLE "exams" (
    "id" TEXT NOT NULL,
    "termId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "ExamType" NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "exams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_subjects" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "classSectionId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "maxMarks" INTEGER NOT NULL,
    "passingMarks" INTEGER NOT NULL,
    "examDate" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "exam_subjects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exam_results" (
    "id" TEXT NOT NULL,
    "examSubjectId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "marksObtained" DECIMAL(6,2) NOT NULL,
    "gradeLetter" TEXT NOT NULL,
    "teacherRemarks" TEXT,
    "isAbsent" BOOLEAN NOT NULL DEFAULT false,
    "enteredById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "exam_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_cards" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "totalMarks" DECIMAL(8,2) NOT NULL,
    "maxTotalMarks" DECIMAL(8,2) NOT NULL,
    "percentage" DECIMAL(5,2) NOT NULL,
    "overallGrade" TEXT NOT NULL,
    "rank" INTEGER,
    "principalRemarks" TEXT,
    "pdfObjectKey" TEXT,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "report_cards_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "exam_subjects_examId_classSectionId_subjectId_key" ON "exam_subjects"("examId", "classSectionId", "subjectId");

-- CreateIndex
CREATE INDEX "exam_results_studentId_idx" ON "exam_results"("studentId");

-- CreateIndex
CREATE UNIQUE INDEX "exam_results_examSubjectId_studentId_key" ON "exam_results"("examSubjectId", "studentId");

-- CreateIndex
CREATE INDEX "report_cards_studentId_idx" ON "report_cards"("studentId");

-- CreateIndex
CREATE UNIQUE INDEX "report_cards_examId_studentId_key" ON "report_cards"("examId", "studentId");

-- AddForeignKey
ALTER TABLE "exams" ADD CONSTRAINT "exams_termId_fkey" FOREIGN KEY ("termId") REFERENCES "terms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_subjects" ADD CONSTRAINT "exam_subjects_examId_fkey" FOREIGN KEY ("examId") REFERENCES "exams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_subjects" ADD CONSTRAINT "exam_subjects_classSectionId_fkey" FOREIGN KEY ("classSectionId") REFERENCES "class_sections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_subjects" ADD CONSTRAINT "exam_subjects_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_examSubjectId_fkey" FOREIGN KEY ("examSubjectId") REFERENCES "exam_subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exam_results" ADD CONSTRAINT "exam_results_enteredById_fkey" FOREIGN KEY ("enteredById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_cards" ADD CONSTRAINT "report_cards_examId_fkey" FOREIGN KEY ("examId") REFERENCES "exams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_cards" ADD CONSTRAINT "report_cards_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Grant runtime permissions on new tables to sms_app
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "exams", "exam_subjects", "exam_results", "report_cards" TO sms_app;

-- RLS on exam_results (with publication gating for PARENT and STUDENT)
ALTER TABLE "exam_results" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "exam_results" FORCE ROW LEVEL SECURITY;

CREATE POLICY exam_results_select_policy ON "exam_results"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR'])
      OR (
        sms_has_any_role(ARRAY['TEACHER'])
        AND EXISTS (
          SELECT 1
          FROM exam_subjects es
          JOIN class_sections cs ON cs.id = es."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = sms_current_user_id()
          WHERE es.id = exam_results."examSubjectId"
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
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1
          FROM exam_subjects es
          JOIN exams e ON e.id = es."examId"
          WHERE es.id = exam_results."examSubjectId"
            AND e."publishedAt" IS NOT NULL
        )
        AND EXISTS (
          SELECT 1
          FROM student_guardians sg
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE sg."studentId" = exam_results."studentId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = sms_current_user_id()
        )
      )
      OR (
        sms_has_any_role(ARRAY['STUDENT'])
        AND EXISTS (
          SELECT 1
          FROM exam_subjects es
          JOIN exams e ON e.id = es."examId"
          WHERE es.id = exam_results."examSubjectId"
            AND e."publishedAt" IS NOT NULL
        )
        AND EXISTS (
          SELECT 1 FROM students s
          WHERE s.id = exam_results."studentId"
            AND s."userId" = sms_current_user_id()
        )
      )
    )
  );

CREATE POLICY exam_results_write_policy ON "exam_results"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
      OR (
        sms_has_any_role(ARRAY['TEACHER'])
        AND EXISTS (
          SELECT 1
          FROM exam_subjects es
          JOIN class_sections cs ON cs.id = es."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = sms_current_user_id()
          WHERE es.id = exam_results."examSubjectId"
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
    )
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
      OR (
        sms_has_any_role(ARRAY['TEACHER'])
        AND EXISTS (
          SELECT 1
          FROM exam_subjects es
          JOIN class_sections cs ON cs.id = es."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = sms_current_user_id()
          WHERE es.id = exam_results."examSubjectId"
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
    )
  );

-- RLS on report_cards (with publication gating for PARENT and STUDENT)
ALTER TABLE "report_cards" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "report_cards" FORCE ROW LEVEL SECURITY;

CREATE POLICY report_cards_select_policy ON "report_cards"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR'])
      OR (
        sms_has_any_role(ARRAY['TEACHER'])
        AND EXISTS (
          SELECT 1
          FROM student_enrollments se
          JOIN class_sections cs ON cs.id = se."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = sms_current_user_id()
          WHERE se."studentId" = report_cards."studentId"
            AND se."deletedAt" IS NULL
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
        sms_has_any_role(ARRAY['PARENT'])
        AND report_cards."publishedAt" IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM student_guardians sg
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE sg."studentId" = report_cards."studentId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = sms_current_user_id()
        )
      )
      OR (
        sms_has_any_role(ARRAY['STUDENT'])
        AND report_cards."publishedAt" IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM students s
          WHERE s.id = report_cards."studentId"
            AND s."userId" = sms_current_user_id()
        )
      )
    )
  );

CREATE POLICY report_cards_write_policy ON "report_cards"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['PRINCIPAL','ACADEMIC_COORDINATOR'])
  );
