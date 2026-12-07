import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { registerMultilingualFonts, writeMultilingualText } from '../../common/pdf/pdf-font.helper';

export interface ReportCardPdfData {
  schoolName: string;
  examName: string;
  academicYear: string;
  studentName: string;
  admissionNumber: string;
  className: string;
  subjects: {
    subjectName: string;
    marksObtained: number;
    maxMarks: number;
    status: string;
    gradeLetter: string;
    remarks?: string | null;
  }[];
  totalMarks: number;
  maxTotalMarks: number;
  percentage: number;
  overallGrade: string;
  rank?: number | null;
  principalRemarks?: string | null;
  publishedAt: Date;
}

@Injectable()
export class ReportCardPdfService {
  async generatePdf(data: ReportCardPdfData): Promise<Buffer> {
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
    writeMultilingualText(doc, `Report Card — ${data.examName} (${data.academicYear})`);
    doc.moveDown(0.6).fontSize(10);
    writeMultilingualText(
      doc,
      `Student: ${data.studentName} | Admission #: ${data.admissionNumber} | Class: ${data.className}`,
    );
    writeMultilingualText(doc, `Published Date: ${data.publishedAt.toISOString().slice(0, 10)}`);
    doc.moveDown(0.8);

    writeMultilingualText(doc, 'Subject | Score | Status | Grade | Remarks');
    doc.moveTo(48, doc.y + 2).lineTo(547, doc.y + 2).stroke();
    doc.moveDown(0.4);

    for (const s of data.subjects) {
      const score = s.status === 'EXEMPT' ? 'EXEMPT' : `${s.marksObtained}/${s.maxMarks}`;
      const line = `${s.subjectName}  |  ${score}  |  ${s.status}  |  ${s.gradeLetter}  |  ${s.remarks ?? '—'}`;
      writeMultilingualText(doc, line);
      doc.moveDown(0.2);
    }

    doc.moveDown(0.6);
    doc.moveTo(48, doc.y).lineTo(547, doc.y).stroke();
    doc.moveDown(0.4).fontSize(11);
    writeMultilingualText(
      doc,
      `Total: ${data.totalMarks}/${data.maxTotalMarks} | Percentage: ${data.percentage.toFixed(2)}% | Overall Grade: ${data.overallGrade}${data.rank ? ` | Rank: #${data.rank}` : ''}`,
    );

    if (data.principalRemarks) {
      doc.moveDown(0.4).fontSize(10);
      writeMultilingualText(doc, `Principal Remarks: ${data.principalRemarks}`);
    }

    doc.end();
    return done;
  }
}
