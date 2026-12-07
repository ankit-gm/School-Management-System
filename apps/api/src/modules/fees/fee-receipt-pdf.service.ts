import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { registerMultilingualFonts, writeMultilingualText } from '../../common/pdf/pdf-font.helper';

export interface FeeReceiptPdfData {
  schoolName: string;
  receiptNumber: string;
  invoiceNumber: string;
  studentName: string;
  admissionNumber: string;
  amount: number;
  currency: string;
  method: string;
  transactionRef?: string | null;
  issuedAt: Date;
}

@Injectable()
export class FeeReceiptPdfService {
  async generatePdf(data: FeeReceiptPdfData): Promise<Buffer> {
    const doc = new PDFDocument({ size: 'A4', margin: 48, compress: false });
    registerMultilingualFonts(doc);

    const chunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });

    doc.fontSize(16);
    writeMultilingualText(doc, data.schoolName);
    doc.moveDown(0.3).fontSize(12);
    writeMultilingualText(doc, `Fee Payment Receipt — ${data.receiptNumber}`);
    doc.moveDown(0.6).fontSize(10);
    writeMultilingualText(doc, `Invoice #: ${data.invoiceNumber}`);
    writeMultilingualText(doc, `Student: ${data.studentName} (${data.admissionNumber})`);
    writeMultilingualText(doc, `Amount Paid: ${data.currency} ${data.amount.toFixed(2)}`);
    writeMultilingualText(doc, `Payment Method: ${data.method}`);
    if (data.transactionRef) {
      writeMultilingualText(doc, `Transaction Reference: ${data.transactionRef}`);
    }
    writeMultilingualText(doc, `Issued At: ${data.issuedAt.toISOString()}`);

    doc.end();
    return done;
  }
}
