import { describe, expect, it } from 'vitest';
import { ReportCardPdfService } from './report-card-pdf.service';

describe('ReportCardPdfService', () => {
  it('generates a valid PDF 1.4 buffer containing student and exam details', () => {
    const svc = new ReportCardPdfService();
    const buf = svc.generatePdf({
      schoolName: 'Sunrise Public School',
      examName: 'Mid-Term 2026',
      academicYear: '2026-2027',
      studentName: 'Kabir Rao',
      admissionNumber: 'ADM-2026-001',
      className: 'Grade 5 - A',
      subjects: [
        {
          subjectName: 'Science',
          marksObtained: 88,
          maxMarks: 100,
          gradeLetter: 'A',
          remarks: 'Great work',
        },
      ],
      totalMarks: 88,
      maxTotalMarks: 100,
      percentage: 88,
      overallGrade: 'A',
      rank: 1,
      principalRemarks: 'Keep it up!',
      publishedAt: new Date('2026-09-28T10:00:00Z'),
    });

    const text = buf.toString('utf8');
    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(text).toContain('Kabir Rao');
    expect(text).toContain('ADM-2026-001');
    expect(text).toContain('Mid-Term 2026');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  });
});
