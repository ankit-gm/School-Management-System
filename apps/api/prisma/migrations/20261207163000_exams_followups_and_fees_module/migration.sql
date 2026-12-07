-- CreateEnum
CREATE TYPE "ResultStatus" AS ENUM ('GRADED', 'ABSENT', 'EXEMPT');

-- CreateEnum
CREATE TYPE "FeeFrequency" AS ENUM ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'ONE_TIME');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'VOID');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'CARD', 'UPI', 'BANK_TRANSFER', 'RAZORPAY');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "WebhookEventStatus" AS ENUM ('PROCESSED', 'IGNORED', 'FAILED');

-- AlterTable
ALTER TABLE "exam_results" ADD COLUMN     "status" "ResultStatus" NOT NULL DEFAULT 'GRADED';

-- CreateTable
CREATE TABLE "grade_scales" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "boundaries" JSONB NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "grade_scales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_structures" (
    "id" TEXT NOT NULL,
    "academicYearId" TEXT NOT NULL,
    "gradeLevelId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "frequency" "FeeFrequency" NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "fee_structures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_items" (
    "id" TEXT NOT NULL,
    "feeStructureId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "isOptional" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fee_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoices" (
    "id" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "academicYearId" TEXT NOT NULL,
    "feeStructureId" TEXT NOT NULL,
    "dueDate" DATE NOT NULL,
    "subtotal" DECIMAL(12,2) NOT NULL,
    "discountAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "lateFeeAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL(12,2) NOT NULL,
    "paidAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'ISSUED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_line_items" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "invoice_line_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "method" "PaymentMethod" NOT NULL,
    "razorpayOrderId" TEXT,
    "razorpayPaymentId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "transactionRef" TEXT,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "paidAt" TIMESTAMP(3),
    "recordedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receipts" (
    "id" TEXT NOT NULL,
    "receiptNumber" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_webhook_events" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'RAZORPAY',
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "status" "WebhookEventStatus" NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "grade_scales_name_key" ON "grade_scales"("name");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_invoiceNumber_key" ON "invoices"("invoiceNumber");

-- CreateIndex
CREATE INDEX "invoices_studentId_idx" ON "invoices"("studentId");

-- CreateIndex
CREATE UNIQUE INDEX "payments_razorpayOrderId_key" ON "payments"("razorpayOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "payments_razorpayPaymentId_key" ON "payments"("razorpayPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "payments_idempotencyKey_key" ON "payments"("idempotencyKey");

-- CreateIndex
CREATE INDEX "payments_invoiceId_idx" ON "payments"("invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "receipts_receiptNumber_key" ON "receipts"("receiptNumber");

-- CreateIndex
CREATE UNIQUE INDEX "receipts_paymentId_key" ON "receipts"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "payment_webhook_events_eventId_key" ON "payment_webhook_events"("eventId");

-- AddForeignKey
ALTER TABLE "fee_structures" ADD CONSTRAINT "fee_structures_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "academic_years"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_structures" ADD CONSTRAINT "fee_structures_gradeLevelId_fkey" FOREIGN KEY ("gradeLevelId") REFERENCES "grade_levels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_items" ADD CONSTRAINT "fee_items_feeStructureId_fkey" FOREIGN KEY ("feeStructureId") REFERENCES "fee_structures"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "academic_years"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_feeStructureId_fkey" FOREIGN KEY ("feeStructureId") REFERENCES "fee_structures"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_line_items" ADD CONSTRAINT "invoice_line_items_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Grants for sms_app on new tables
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "grade_scales", "fee_structures", "fee_items", "invoices", "invoice_line_items", "payments", "receipts", "payment_webhook_events" TO sms_app;

-- Tighten exam_results write policy so Teachers can ONLY write marks for subjects they teach in that classSection
DROP POLICY IF EXISTS exam_results_write_policy ON "exam_results";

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
          JOIN class_subject_teachers cst ON cst."classSectionId" = es."classSectionId"
            AND cst."subjectId" = es."subjectId"
            AND cst."deletedAt" IS NULL
          JOIN staff_profiles sp ON sp.id = cst."staffProfileId"
          WHERE es.id = exam_results."examSubjectId"
            AND sp."userId" = sms_current_user_id()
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
          JOIN class_subject_teachers cst ON cst."classSectionId" = es."classSectionId"
            AND cst."subjectId" = es."subjectId"
            AND cst."deletedAt" IS NULL
          JOIN staff_profiles sp ON sp.id = cst."staffProfileId"
          WHERE es.id = exam_results."examSubjectId"
            AND sp."userId" = sms_current_user_id()
        )
      )
    )
  );

-- RLS on invoices
ALTER TABLE "invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoices" FORCE ROW LEVEL SECURITY;

CREATE POLICY invoices_select_policy ON "invoices"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS'])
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

CREATE POLICY invoices_write_policy ON "invoices"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','SYSTEM_WEBHOOK'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','SYSTEM_WEBHOOK'])
  );

-- RLS on payments
ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;

CREATE POLICY payments_select_policy ON "payments"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','SYSTEM_WEBHOOK'])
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
      OR (
        sms_has_any_role(ARRAY['STUDENT'])
        AND EXISTS (
          SELECT 1 FROM invoices i
          JOIN students s ON s.id = i."studentId"
          WHERE i.id = payments."invoiceId"
            AND s."userId" = sms_current_user_id()
        )
      )
    )
  );

CREATE POLICY payments_write_policy ON "payments"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['ACCOUNTANT','SYSTEM_WEBHOOK'])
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
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['ACCOUNTANT','SYSTEM_WEBHOOK'])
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

-- RLS on receipts
ALTER TABLE "receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "receipts" FORCE ROW LEVEL SECURITY;

CREATE POLICY receipts_select_policy ON "receipts"
  FOR SELECT
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','ADMISSIONS','SYSTEM_WEBHOOK'])
      OR (
        sms_has_any_role(ARRAY['PARENT'])
        AND EXISTS (
          SELECT 1 FROM payments p
          JOIN invoices i ON i.id = p."invoiceId"
          JOIN student_guardians sg ON sg."studentId" = i."studentId"
          JOIN guardians g ON g.id = sg."guardianId"
          WHERE p.id = receipts."paymentId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = sms_current_user_id()
        )
      )
      OR (
        sms_has_any_role(ARRAY['STUDENT'])
        AND EXISTS (
          SELECT 1 FROM payments p
          JOIN invoices i ON i.id = p."invoiceId"
          JOIN students s ON s.id = i."studentId"
          WHERE p.id = receipts."paymentId"
            AND s."userId" = sms_current_user_id()
        )
      )
    )
  );

CREATE POLICY receipts_write_policy ON "receipts"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','SYSTEM_WEBHOOK'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','SYSTEM_WEBHOOK'])
  );
