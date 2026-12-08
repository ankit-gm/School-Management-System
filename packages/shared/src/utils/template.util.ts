const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '/': '&#x2F;',
};

export function escapeHtml(raw: string): string {
  return raw.replace(/[&<>"'/]/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

export function containsCrLfOrNull(value: string): boolean {
  return /[\r\n\0]/.test(value);
}

/**
 * Renders a message template safely by escaping every interpolated {{variable}} value
 * and neutralizing any raw HTML tags in the base template body.
 */
export function renderSafeTemplate(
  template: string,
  variables: Record<string, string | number | boolean | null | undefined> = {},
): string {
  const escapedBody = escapeHtml(template);
  return escapedBody.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const val = variables[key];
    if (val === null || val === undefined) return '';
    return escapeHtml(String(val));
  });
}
