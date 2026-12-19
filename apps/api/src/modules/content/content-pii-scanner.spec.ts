import { describe, expect, it } from 'vitest';
import { ContentPiiScannerService } from './content-pii-scanner.service';

describe('ContentPiiScannerService', () => {
  const scanner = new ContentPiiScannerService();
  const ref = {
    students: [
      { firstName: 'Aarav', lastName: 'Sharma', admissionNumber: 'ADM-2026-001' },
      { firstName: 'Diya', lastName: 'Verma', admissionNumber: 'ADM-2026-002' },
      { firstName: 'Om', lastName: 'Rao', admissionNumber: 'A12' },
      { firstName: 'An', lastName: 'A', admissionNumber: 'A1' },
      { firstName: 'A.', lastName: 'B.', admissionNumber: 'ADM.9' },
    ],
    classPatterns: ['Grade 5-A', 'Grade 5 A', 'Class 5-A', 'Class 5A', '5-AB', '1A'],
  };

  it('flags student full names, admission numbers, and class-section references with masked hints and deduplication', () => {
    const res = scanner.scanTexts(
      [
        'Science Fair Winners',
        '<p>Congratulations to aarav sharma and AARAV SHARMA of Class 5-A and CLASS 5-A (adm-2026-001, ADM-2026-001)!</p>',
      ],
      ref,
    );

    expect(res.matched).toBe(true);
    expect(res.matches).toHaveLength(3);
    expect(res.matches).toEqual(
      expect.arrayContaining([
        { category: 'STUDENT_NAME', maskedHint: 'Student name (Aa***v Sh***a)' },
        { category: 'ADMISSION_NUMBER', maskedHint: 'Admission number (ad***1)' },
        { category: 'CLASS_SECTION', maskedHint: 'Class/Section reference (Class 5-A)' },
      ]),
    );
    const serialized = JSON.stringify(res.matches);
    expect(serialized).not.toContain('Aarav Sharma');
    expect(serialized).not.toContain('ADM-2026-001');
  });

  it('enforces exact minimum token lengths, regex dot escaping, short masking, and clean negatives', () => {
    // Empty/blank arrays return clean negative immediately
    expect(scanner.scanTexts([null, undefined, '   ', '<p>  </p>'], ref)).toEqual({
      matched: false,
      matches: [],
    });

    // Exactly 3 chars name 'Om' and 3 chars adm 'A12' -> masked to '***'
    const shortMatch = scanner.scanTexts(['Congrats to Om Rao (A12)!'], ref);
    expect(shortMatch.matched).toBe(true);
    expect(shortMatch.matches).toEqual([
      { category: 'STUDENT_NAME', maskedHint: 'Student name (*** ***)' },
      { category: 'ADMISSION_NUMBER', maskedHint: 'Admission number (***)' },
    ]);

    // Exactly 4 chars student name 'An A' AND 4 chars class pattern '5-AB' match;
    // 2 chars adm 'A1' does NOT match; joined elements with spaces do NOT collapse boundaries
    const boundary = scanner.scanTexts(['Winner:   An   A', 'Room 5-AB', 'Code A1'], ref);
    expect(boundary.matched).toBe(true);
    expect(boundary.matches.map((m) => m.category)).toEqual(['STUDENT_NAME', 'CLASS_SECTION']);

    // Regex dot escaping: 'AxBy' must NOT match 'A. B.' or 'ADMx9' must NOT match 'ADM.9'
    const dotEscape = scanner.scanTexts(['Ax Bz', 'ADMx9'], ref);
    expect(dotEscape).toEqual({ matched: false, matches: [] });

    // Short class pattern '1A' (<4 chars) skipped; partial substrings do not match
    const res = scanner.scanTexts(
      [
        'Annual Science Exhibition 2026 Room 1A',
        '<p>Middle school teams presented solar and robotics projects in the auditorium.</p>',
      ],
      ref,
    );
    expect(res).toEqual({ matched: false, matches: [] });
  });
});
