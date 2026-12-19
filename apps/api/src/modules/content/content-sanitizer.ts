import { BadRequestException } from '@nestjs/common';
import {
  ERROR_CODES,
  isAllowedPublicMediaSrc,
  sanitizeRichTextHtml,
} from '@sms/shared';

const DANGEROUS_HTML_PATTERNS: readonly RegExp[] = [
  /<\s*script\b/i,
  /<\s*iframe\b/i,
  /<\s*object\b/i,
  /<\s*embed\b/i,
  /<\s*svg\b/i,
  /\bon[a-z]+\s*=/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /data\s*:\s*text\/html/i,
];

const IMG_SRC_ATTR_RE = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
const LINK_HREF_ATTR_RE = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi;

export function isSafeRichTextHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  const lower = trimmed.toLowerCase();
  return (
    lower.startsWith('https://') ||
    lower.startsWith('http://') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('tel:')
  );
}

export function assertVerifiedSanitizedHtml(cleaned: string): string {
  for (const pattern of DANGEROUS_HTML_PATTERNS) {
    if (pattern.test(cleaned)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Rich text contains disallowed active HTML content after sanitization',
      });
    }
  }

  for (const match of cleaned.matchAll(IMG_SRC_ATTR_RE)) {
    const src = match[1] ?? '';
    if (!isAllowedPublicMediaSrc(src)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Rich text images must reference internal verified public media assets only',
      });
    }
  }

  for (const match of cleaned.matchAll(LINK_HREF_ATTR_RE)) {
    const href = match[1] ?? '';
    if (!isSafeRichTextHref(href)) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_ERROR,
        message: 'Rich text links must use http, https, mailto, tel, or safe relative paths',
      });
    }
  }

  return cleaned;
}

/**
 * Sanitizes rich-text HTML via @sms/shared allowlist sanitizer and then performs
 * defense-in-depth post-sanitization verification of active vectors, link schemes,
 * and internal public-media image paths before persistence.
 */
export function sanitizeAndVerifyCmsHtml(input: string): string {
  return assertVerifiedSanitizedHtml(sanitizeRichTextHtml(input));
}
