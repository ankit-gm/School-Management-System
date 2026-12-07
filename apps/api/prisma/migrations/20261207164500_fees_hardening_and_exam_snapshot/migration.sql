-- CreateEnum
CREATE TYPE "ReconciliationExceptionType" AS ENUM ('AMOUNT_MISMATCH', 'OVERPAYMENT', 'ORDER_NOT_FOUND');

-- CreateEnum
CREATE TYPE "ReconciliationStatus" AS ENUM ('OPEN', 'RESOLVED');

-- CreateEnum
CREATE TYPE "AdjustmentType" AS ENUM ('WAIVER', 'CONCESSION', 'REFUND');

-- CreateEnum
CREATE TYPE "AdjustmentStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "exams" ADD COLUMN     "gradeScaleSnapshot" JSONB;

-- AlterTable
ALTER TABLE "invoices" ADD COLUMN     "creditApplied" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "excessCredit" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "voidReason" TEXT,
ADD COLUMN     "voidedAt" TIMESTAMP(3),
ADD COLUMN     "voidedById" TEXT;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "expiresAt" TIMESTAMP(3),
ADD COLUMN     "failureReason" TEXT,
ADD COLUMN     "refundedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "report_cards" ADD COLUMN     "gradeScaleSnapshot" JSONB;

-- CreateTable
CREATE TABLE "financial_sequences" (
    "id" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "financialYear" TEXT NOT NULL,
    "lastNumber" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "financial_sequences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_notes" (
    "id" TEXT NOT NULL,
    "creditNoteNumber" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "paymentId" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "issuedById" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_adjustment_requests" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "paymentId" TEXT,
    "type" "AdjustmentType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "AdjustmentStatus" NOT NULL DEFAULT 'PENDING',
    "requestedById" TEXT NOT NULL,
    "approvedById" TEXT,
    "decisionNotes" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fee_adjustment_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_exceptions" (
    "id" TEXT NOT NULL,
    "type" "ReconciliationExceptionType" NOT NULL,
    "invoiceId" TEXT,
    "paymentId" TEXT,
    "razorpayOrderId" TEXT,
    "razorpayPaymentId" TEXT,
    "expectedAmount" DECIMAL(12,2) NOT NULL,
    "receivedAmount" DECIMAL(12,2) NOT NULL,
    "notes" TEXT,
    "status" "ReconciliationStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "reconciliation_exceptions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "financial_sequences_prefix_financialYear_key" ON "financial_sequences"("prefix", "financialYear");

-- CreateIndex
CREATE UNIQUE INDEX "credit_notes_creditNoteNumber_key" ON "credit_notes"("creditNoteNumber");

-- CreateIndex
CREATE INDEX "credit_notes_invoiceId_idx" ON "credit_notes"("invoiceId");

-- CreateIndex
CREATE INDEX "fee_adjustment_requests_invoiceId_idx" ON "fee_adjustment_requests"("invoiceId");

-- CreateIndex
CREATE INDEX "fee_adjustment_requests_status_idx" ON "fee_adjustment_requests"("status");

-- CreateIndex
CREATE INDEX "reconciliation_exceptions_status_idx" ON "reconciliation_exceptions"("status");

-- CreateIndex
CREATE INDEX "payments_status_expiresAt_idx" ON "payments"("status", "expiresAt");

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_adjustment_requests" ADD CONSTRAINT "fee_adjustment_requests_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Grants for sms_app on new tables
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "financial_sequences", "credit_notes", "fee_adjustment_requests", "reconciliation_exceptions" TO sms_app;

-- Issued receipts and credit notes are immutable at the DB privilege level (no edits/deletes)
REVOKE UPDATE, DELETE ON TABLE "receipts", "credit_notes" FROM sms_app;

-- Update invoices_write_policy so Principal (Checker) can apply approved fee adjustments
DROP POLICY IF EXISTS invoices_write_policy ON "invoices";
CREATE POLICY invoices_write_policy ON "invoices"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  );

-- Update payments_write_policy so Principal (Checker) can apply approved refund status updates
DROP POLICY IF EXISTS payments_write_policy ON "payments";
CREATE POLICY payments_write_policy ON "payments"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND (
      sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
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
      sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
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

-- RLS on credit_notes
ALTER TABLE "credit_notes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "credit_notes" FORCE ROW LEVEL SECURITY;

CREATE POLICY credit_notes_select_policy ON "credit_notes"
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
          WHERE i.id = credit_notes."invoiceId"
            AND sg."deletedAt" IS NULL
            AND g."userId" = sms_current_user_id()
        )
      )
      OR (
        sms_has_any_role(ARRAY['STUDENT'])
        AND EXISTS (
          SELECT 1 FROM invoices i
          JOIN students s ON s.id = i."studentId"
          WHERE i.id = credit_notes."invoiceId"
            AND s."userId" = sms_current_user_id()
        )
      )
    )
  );

CREATE POLICY credit_notes_insert_policy ON "credit_notes"
  FOR INSERT
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  );

-- RLS on fee_adjustment_requests
ALTER TABLE "fee_adjustment_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fee_adjustment_requests" FORCE ROW LEVEL SECURITY;

CREATE POLICY fee_adjustment_requests_policy ON "fee_adjustment_requests"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL'])
  );

-- RLS on reconciliation_exceptions
ALTER TABLE "reconciliation_exceptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reconciliation_exceptions" FORCE ROW LEVEL SECURITY;

CREATE POLICY reconciliation_exceptions_policy ON "reconciliation_exceptions"
  FOR ALL
  USING (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  )
  WITH CHECK (
    sms_current_user_id() IS NOT NULL
    AND sms_has_any_role(ARRAY['ACCOUNTANT','PRINCIPAL','SYSTEM_WEBHOOK'])
  );
