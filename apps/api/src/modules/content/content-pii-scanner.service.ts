import { Injectable } from '@nestjs/common';
import { stripRichTextToPlainText } from '@sms/shared';

export interface PiiScanReferenceData {
  students: Array<{
    firstName: string;
    lastName: string;
    admissionNumber: string;
  }>;
  classPatterns: string[];
}

export interface PiiScanMatch {
  category: 'STUDENT_NAME' | 'ADMISSION_NUMBER' | 'CLASS_SECTION';
  maskedHint: string;
}

export interface PiiScanResult {
  matched: boolean;
  matches: PiiScanMatch[];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function maskToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length <= 3) return '***';
  return `${trimmed.slice(0, 2)}***${trimmed.slice(-1)}`;
}

@Injectable()
export class ContentPiiScannerService {
  /**
   * Compares CMS text fields (titles, captions, alt text, summaries, and stripped rich text)
   * against active student full names, admission numbers, and class-section labels.
   * Returns masked hints so unauthorized editors cannot use matches to enumerate students.
   */
  scanTexts(texts: Array<string | null | undefined>, ref: PiiScanReferenceData): PiiScanResult {
    const normalizedCorpus = texts
      .filter((t): t is string => Boolean(t && t.trim()))
      .map((t) => stripRichTextToPlainText(t))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();

    if (!normalizedCorpus) {
      return { matched: false, matches: [] };
    }

    const matches: PiiScanMatch[] = [];
    const seen = new Set<string>();

    for (const s of ref.students) {
      const fullName = `${s.firstName} ${s.lastName}`.replace(/\s+/g, ' ').trim().toLowerCase();
      if (fullName.length >= 4) {
        const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegex(fullName)}([^\\p{L}\\p{N}]|$)`, 'iu');
        if (re.test(normalizedCorpus)) {
          const key = `STUDENT_NAME:${fullName}`;
          if (!seen.has(key)) {
            seen.add(key);
            matches.push({
              category: 'STUDENT_NAME',
              maskedHint: `Student name (${maskToken(s.firstName)} ${maskToken(s.lastName)})`,
            });
          }
        }
      }

      const adm = s.admissionNumber.trim().toLowerCase();
      if (adm.length >= 3) {
        const admRe = new RegExp(`(^|[^a-z0-9])${escapeRegex(adm)}([^a-z0-9]|$)`, 'i');
        if (admRe.test(normalizedCorpus)) {
          const key = `ADMISSION_NUMBER:${adm}`;
          if (!seen.has(key)) {
            seen.add(key);
            matches.push({
              category: 'ADMISSION_NUMBER',
              maskedHint: `Admission number (${maskToken(adm)})`,
            });
          }
        }
      }
    }

    for (const pattern of ref.classPatterns) {
      const pLower = pattern.trim().toLowerCase();
      if (pLower.length < 4) continue;
      const clsRe = new RegExp(`(^|[^a-z0-9])${escapeRegex(pLower)}([^a-z0-9]|$)`, 'i');
      if (clsRe.test(normalizedCorpus)) {
        const key = `CLASS_SECTION:${pLower}`;
        if (!seen.has(key)) {
          seen.add(key);
          matches.push({
            category: 'CLASS_SECTION',
            maskedHint: `Class/Section reference (${pattern})`,
          });
        }
      }
    }

    return {
      matched: matches.length > 0,
      matches,
    };
  }
}
