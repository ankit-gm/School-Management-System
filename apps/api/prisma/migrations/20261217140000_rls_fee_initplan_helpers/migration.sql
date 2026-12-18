-- Eliminate recursive multi-table RLS AST expansion on fee/student parent lookups
-- by encapsulating parent/student ownership checks inside pinned-search_path SECURITY DEFINER STABLE helpers.

CREATE OR REPLACE FUNCTION public.sms_is_student_parent_or_self(target_student_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    (
      COALESCE(public.sms_has_any_role(ARRAY['PARENT']), false)
      AND EXISTS (
        SELECT 1
        FROM public.student_guardians sg
        JOIN public.guardians g ON g.id = sg."guardianId"
        WHERE sg."studentId" = target_student_id
          AND sg."deletedAt" IS NULL
          AND g."deletedAt" IS NULL
          AND g."userId" = public.sms_current_user_id()
      )
    )
    OR
    (
      COALESCE(public.sms_has_any_role(ARRAY['STUDENT']), false)
      AND EXISTS (
        SELECT 1
        FROM public.students s
        WHERE s.id = target_student_id
          AND s."deletedAt" IS NULL
          AND s."userId" = public.sms_current_user_id()
      )
    );
$$;

CREATE OR REPLACE FUNCTION public.sms_can_access_invoice(target_invoice_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.invoices i
    WHERE i.id = target_invoice_id
      AND i."deletedAt" IS NULL
      AND public.sms_is_student_parent_or_self(i."studentId")
  );
$$;

CREATE OR REPLACE FUNCTION public.sms_can_access_payment(target_payment_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.payments p
    JOIN public.invoices i ON i.id = p."invoiceId"
    WHERE p.id = target_payment_id
      AND i."deletedAt" IS NULL
      AND public.sms_is_student_parent_or_self(i."studentId")
  );
$$;

REVOKE ALL ON FUNCTION public.sms_is_student_parent_or_self(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_is_student_parent_or_self(text) TO sms_app;

REVOKE ALL ON FUNCTION public.sms_can_access_invoice(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_can_access_invoice(text) TO sms_app;

REVOKE ALL ON FUNCTION public.sms_can_access_payment(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sms_can_access_payment(text) TO sms_app;

-- Update students_select_policy (preserve exact roles + teacher/class scoping)
DROP POLICY IF EXISTS students_select_policy ON "students";
CREATE POLICY students_select_policy ON "students"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['SUPER_ADMIN','PRINCIPAL','ACADEMIC_COORDINATOR','ACCOUNTANT','ADMISSIONS','LIBRARIAN']))
      OR (
        (SELECT sms_has_any_role(ARRAY['TEACHER']))
        AND EXISTS (
          SELECT 1
          FROM student_enrollments se
          JOIN class_sections cs ON cs.id = se."classSectionId"
          JOIN staff_profiles sp ON sp."userId" = (SELECT sms_current_user_id())
          WHERE se."studentId" = students.id
            AND se."deletedAt" IS NULL
            AND cs."deletedAt" IS NULL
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
        (SELECT sms_has_any_role(ARRAY['PARENT','STUDENT']))
        AND sms_is_student_parent_or_self(students.id)
      )
    )
  );

-- Update invoices_select_policy (preserve LIBRARIAN + SYSTEM_WEBHOOK + staff + parent/student)
DROP POLICY IF EXISTS invoices_select_policy ON "invoices";
CREATE POLICY invoices_select_policy ON "invoices"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','LIBRARIAN','SYSTEM_WEBHOOK']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT','STUDENT']))
        AND sms_is_student_parent_or_self("studentId")
      )
    )
  );

-- Update payments_select_policy & payments_insert_policy
DROP POLICY IF EXISTS payments_select_policy ON "payments";
CREATE POLICY payments_select_policy ON "payments"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','SYSTEM_WEBHOOK']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT','STUDENT']))
        AND sms_can_access_invoice("invoiceId")
      )
    )
  );

DROP POLICY IF EXISTS payments_insert_policy ON "payments";
CREATE POLICY payments_insert_policy ON "payments"
  FOR INSERT
  WITH CHECK (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT']))
        AND sms_can_access_invoice("invoiceId")
      )
    )
  );

-- Update credit_notes_select_policy
DROP POLICY IF EXISTS credit_notes_select_policy ON "credit_notes";
CREATE POLICY credit_notes_select_policy ON "credit_notes"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','SYSTEM_WEBHOOK']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT','STUDENT']))
        AND sms_can_access_invoice("invoiceId")
      )
    )
  );

-- Update receipts_select_policy
DROP POLICY IF EXISTS receipts_select_policy ON "receipts";
CREATE POLICY receipts_select_policy ON "receipts"
  FOR SELECT
  USING (
    (SELECT sms_current_user_id()) IS NOT NULL
    AND (
      (SELECT sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','SYSTEM_WEBHOOK']))
      OR (
        (SELECT sms_has_any_role(ARRAY['PARENT','STUDENT']))
        AND sms_can_access_payment("paymentId")
      )
    )
  );
