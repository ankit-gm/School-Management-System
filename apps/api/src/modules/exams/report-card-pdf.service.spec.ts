import { describe, expect, it } from 'vitest';
import { ReportCardPdfService } from './report-card-pdf.service';

describe('ReportCardPdfService (PDFKit + Noto Sans Devanagari)', () => {
  const svc = new ReportCardPdfService();

  it('embeds Noto Sans & Noto Sans Devanagari and renders Hindi student name and remarks', async () => {
    const buf = await svc.generatePdf({
      schoolName: 'Sunrise Public School / सूर्योदय विद्यालय',
      examName: 'Mid-Term 2026',
      academicYear: '2026-2027',
      studentName: 'कबीर राव',
      admissionNumber: 'ADM-2026-001',
      className: 'Grade 5 - A',
      subjects: [
        {
          subjectName: 'Science / विज्ञान',
          marksObtained: 88.5,
          maxMarks: 100,
          status: 'GRADED',
          gradeLetter: 'A',
          remarks: 'उत्कृष्ट प्रदर्शन और नियमित उपस्थिति!',
        },
      ],
      totalMarks: 88.5,
      maxTotalMarks: 100,
      percentage: 88.5,
      overallGrade: 'A',
      rank: 1,
      principalRemarks: 'बहुत बढ़िया प्रयास!',
      publishedAt: new Date('2026-09-28T10:00:00Z'),
    });

    const raw = buf.toString('latin1');
    expect(raw.startsWith('%PDF-1.')).toBe(true);
    expect(raw.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(raw).toContain('NotoSans');
    expect(raw).toContain('NotoSansDevanagari');
    expect(buf.byteLength).toBeGreaterThan(10_000);
  });

  it('renders special characters safely without corrupting PDF streams', async () => {
    const buf = await svc.generatePdf({
      schoolName: "St. Jude's & Co. <Academy>",
      examName: 'Unit Test (100%) "Term-1"',
      academicYear: '2026-2027',
      studentName: "Aarav O'Connor & Mehta",
      admissionNumber: 'ADM/2026#099',
      className: 'Grade 5 - A',
      subjects: [
        {
          subjectName: 'Math & Logic (Honors)',
          marksObtained: 0,
          maxMarks: 100,
          status: 'EXEMPT',
          gradeLetter: 'EX',
          remarks: 'Exempted due to medical leave <approved>; fee ₹0 (100% waived) "OK"',
        },
      ],
      totalMarks: 0,
      maxTotalMarks: 0,
      percentage: 0,
      overallGrade: 'EX',
      rank: null,
      principalRemarks: 'N/A & Approved (100%)',
      publishedAt: new Date('2026-09-28T10:00:00Z'),
    });

    const raw = buf.toString('latin1');
    expect(raw.startsWith('%PDF-1.')).toBe(true);
    expect(raw.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(buf.byteLength).toBeGreaterThan(10_000);
  });
});
