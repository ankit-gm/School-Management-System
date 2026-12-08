import { renderSafeTemplate, sanitizeCsvCell, toCsvString } from '@sms/shared';
import { describe, expect, it } from 'vitest';

describe('CSV Sanitization & Safe Template Escaping', () => {
  it('neutralizes all formula-injection prefixes in CSV cells', () => {
    expect(sanitizeCsvCell("=cmd|'/C calc'!A0")).toBe(`"'=cmd|'/C calc'!A0"`);
    expect(sanitizeCsvCell('+1+1')).toBe(`"'+1+1"`);
    expect(sanitizeCsvCell('-2+3')).toBe(`"'-2+3"`);
    expect(sanitizeCsvCell('@SUM(1+1)')).toBe(`"'@SUM(1+1)"`);
    expect(sanitizeCsvCell(' =1+1')).toBe(`"' =1+1"`);
    expect(sanitizeCsvCell('\t=1+1')).toBe(`"'\t=1+1"`);
    expect(sanitizeCsvCell('Safe "Quoted" Name')).toBe(`"Safe ""Quoted"" Name"`);

    const csv = toCsvString(
      ['name', 'formula'],
      [['Alice', '=HYPERLINK("http://evil.example","Click")']],
    );
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.example"",""Click"")"`);
  });

  it('HTML-escapes template body and interpolated variables to prevent XSS', () => {
    const rendered = renderSafeTemplate('Hello {{parentName}}, update for <b>{{studentName}}</b>', {
      parentName: '<script>alert(1)</script>',
      studentName: 'Kabir & "Rao"',
    });
    expect(rendered).not.toContain('<script>');
    expect(rendered).toContain('&lt;script&gt;alert(1)&lt;&#x2F;script&gt;');
    expect(rendered).toContain('&lt;b&gt;Kabir &amp; &quot;Rao&quot;&lt;&#x2F;b&gt;');
  });
});
