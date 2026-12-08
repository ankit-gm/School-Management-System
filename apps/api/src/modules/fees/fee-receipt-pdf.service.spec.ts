import { describe, expect, it } from 'vitest';
import { FeeReceiptPdfService } from './fee-receipt-pdf.service';

describe('FeeReceiptPdfService', () => {
  it('generates a PDF receipt embedding Devanagari/multilingual text and transaction reference', async () => {
    const svc = new FeeReceiptPdfService();
    const buf = await svc.generatePdf({
      schoolName: 'आदर्श पब्लिक स्कूल / Model Public School',
      receiptNumber: 'REC-2026-00001',
      invoiceNumber: 'INV-2026-ABCDEF',
      studentName: 'आदित्य शर्मा (Aditya Sharma)',
      admissionNumber: 'ADM-2026-101',
      amount: 14500.5,
      currency: 'INR',
      method: 'RAZORPAY',
      transactionRef: 'pay_test_123456',
      issuedAt: new Date('2026-06-01T10:00:00.000Z'),
    });

    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(buf.length).toBeGreaterThan(1000);
  });

  it('generates a PDF receipt without optional transactionRef', async () => {
    const svc = new FeeReceiptPdfService();
    const buf = await svc.generatePdf({
      schoolName: 'School Management System',
      receiptNumber: 'REC-2026-00002',
      invoiceNumber: 'INV-2026-000002',
      studentName: 'Meera Nair',
      admissionNumber: 'ADM-2026-102',
      amount: 5000,
      currency: 'INR',
      method: 'CASH',
      issuedAt: new Date('2026-06-02T10:00:00.000Z'),
    });

    expect(buf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
  });
});
