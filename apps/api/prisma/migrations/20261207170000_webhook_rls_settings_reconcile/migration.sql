-- AlterTable
ALTER TABLE "reconciliation_exceptions" ADD COLUMN     "resolutionNotes" TEXT,
ADD COLUMN     "resolvedById" TEXT;

-- CreateTable
CREATE TABLE "school_settings" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "school_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "school_settings_key_key" ON "school_settings"("key");


-- Grants for sms_app on school_settings
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "school_settings" TO sms_app;

-- Restrict SYSTEM_WEBHOOK on invoices to SELECT + UPDATE only (no INSERT or DELETE)
DROP POLICY IF EXISTS invoices_write_policy ON "invoices";
DROP POLICY IF EXISTS invoices_select_policy ON "invoices";

CREATE POLICY invoices_select_policy ON "invoices"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','SYSTEM_WEBHOOK'])
      OR (
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1 FROM student_guardians sg
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE sg."studentId" = invoices."studentId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = sms_current_user_id()
        )
      )
      OR (
        sms_has_any_role(ARRAY['STUDENT'])
        AND EXISTS (
          SELECT 1 FROM students s
          WHERE s.id = invoices."studentId"
            AND s."userId" = sms_current_user_id()
        )
      )
    )
  );

CREATE POLICY invoices_accountant_insert_policy ON "invoices"
  FOR INSERT
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT'])
  );

CREATE POLICY invoices_update_policy ON "invoices"
  FOR UPDATE
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  );

CREATE POLICY invoices_delete_policy ON "invoices"
  FOR DELETE
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT'])
  );

-- Restrict SYSTEM_WEBHOOK on payments to SELECT + UPDATE only (no INSERT or DELETE)
DROP POLICY IF EXISTS payments_write_policy ON "payments";

CREATE POLICY payments_insert_policy ON "payments"
  FOR INSERT
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['ACCOUNTANT'])
      OR (
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1 FROM invoices i
          JOIN student_guardians sg ON sg."studentId" = i."studentId"
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE i.id = payments."invoiceId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = sms_current_user_id()
        )
      )
    )
  );

CREATE POLICY payments_update_policy ON "payments"
  FOR UPDATE
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  );

CREATE POLICY payments_delete_policy ON "payments"
  FOR DELETE
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT'])
  );

-- Restrict SYSTEM_WEBHOOK on reconciliation_exceptions to INSERT + SELECT only (no UPDATE/DELETE)
DROP POLICY IF EXISTS reconciliation_exceptions_policy ON "reconciliation_exceptions";

CREATE POLICY reconciliation_exceptions_select_policy ON "reconciliation_exceptions"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  );

CREATE POLICY reconciliation_exceptions_insert_policy ON "reconciliation_exceptions"
  FOR INSERT
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','SYSTEM_WEBHOOK'])
  );

CREATE POLICY reconciliation_exceptions_update_policy ON "reconciliation_exceptions"
  FOR UPDATE
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL'])
  );

-- RLS on school_settings (read for staff, write ONLY for SUPER_ADMIN or PRINCIPAL)
ALTER TABLE "school_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "school_settings" FORCE ROW LEVEL SECURITY;

CREATE POLICY school_settings_select_policy ON "school_settings"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','TEACHER','ACCOUNTANT','ADMISSIONS','LIBRARIAN'])
  );

CREATE POLICY school_settings_write_policy ON "school_settings"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL'])
  );
