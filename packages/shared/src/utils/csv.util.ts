/**
 * Sanitizes a single CSV cell against spreadsheet formula injection (CWE-1236).
 * Neutralizes cells starting with =, +, -, @, tab, carriage return, or ASCII control chars
 * (even after leading whitespace) and doubles internal quotes per RFC 4180.
 */
export function sanitizeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return '""';
  }
  const str = String(value);
  const trimmed = str.trimStart();
  const startsWithControl = str.length > 0 && str.charCodeAt(0) <= 0x1f;
  const startsFormula = /^[=+\-@\t\r]/.test(str) || /^[=+\-@]/.test(trimmed);
  const safe = startsFormula || startsWithControl ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function toCsvString(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>,
): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(',');
  const dataLines = rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(','));
  return [headerLine, ...dataLines].join('\n');
}
