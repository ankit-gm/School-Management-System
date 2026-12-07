import { Injectable } from '@nestjs/common';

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
  /**
   * Generates a valid PDF 1.4 document with Helvetica Type1 font and exact xref byte offsets.
   */
  generatePdf(data: ReportCardPdfData): Buffer {
    const lines: string[] = [
      data.schoolName,
      `REPORT CARD - ${data.examName} (${data.academicYear})`,
      `Student: ${data.studentName} | Admission #: ${data.admissionNumber} | Class: ${data.className}`,
      `Published: ${data.publishedAt.toISOString().slice(0, 10)}`,
      '------------------------------------------------------------------------',
      'Subject                        Marks         Grade   Remarks',
      '------------------------------------------------------------------------',
      ...data.subjects.map((s) => {
        const name = s.subjectName.slice(0, 28).padEnd(30, ' ');
        const score = `${s.marksObtained}/${s.maxMarks}`.padEnd(14, ' ');
        const grade = s.gradeLetter.padEnd(8, ' ');
        const rem = (s.remarks ?? '').slice(0, 30);
        return `${name}${score}${grade}${rem}`;
      }),
      '------------------------------------------------------------------------',
      `Total: ${data.totalMarks}/${data.maxTotalMarks} | Percentage: ${data.percentage.toFixed(2)}% | Overall Grade: ${data.overallGrade}${data.rank ? ` | Rank: #${data.rank}` : ''}`,
      data.principalRemarks ? `Principal Remarks: ${data.principalRemarks}` : '',
    ].filter(Boolean);

    const streamOps = [
      'BT',
      '/F1 11 Tf',
      '50 760 Td',
      '16 TL',
      ...lines.map((line, i) => `${i === 0 ? '' : 'T* '}(${this.escapePdfText(line)}) Tj`),
      'ET',
    ].join('\n');

    const objects = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
      `4 0 obj\n<< /Length ${Buffer.byteLength(streamOps, 'utf8')} >>\nstream\n${streamOps}\nendstream\nendobj\n`,
      '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n',
    ];

    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [0];
    for (const obj of objects) {
      offsets.push(Buffer.byteLength(pdf, 'utf8'));
      pdf += obj;
    }

    const xrefOffset = Buffer.byteLength(pdf, 'utf8');
    pdf += `xref\n0 ${objects.length + 1}\n`;
    pdf += '0000000000 65535 f \n';
    for (let i = 1; i < offsets.length; i++) {
      pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

    return Buffer.from(pdf, 'utf8');
  }

  private escapePdfText(input: string): string {
    return input.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  }
}
