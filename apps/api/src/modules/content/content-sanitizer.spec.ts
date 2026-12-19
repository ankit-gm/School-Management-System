import { BadRequestException } from '@nestjs/common';
import { isAllowedPublicMediaSrc, sanitizeRichTextHtml, stripRichTextToPlainText } from '@sms/shared';
import { describe, expect, it } from 'vitest';
import {
  assertVerifiedSanitizedHtml,
  isSafeRichTextHref,
  sanitizeAndVerifyCmsHtml,
} from './content-sanitizer';

describe('Rich Text Sanitizer & Defense-in-Depth Allowlist', () => {
  it('strips script, iframe, svg, object, inline event handlers, style attrs, and javascript/data URIs', () => {
    const payloads = [
      '<p>Hello</p><script>alert(1)</script>',
      '<img src="x" onerror="alert(1)" />',
      '<svg onload="alert(1)"><circle r="10"/></svg>',
      '<iframe src="https://evil.example/phish"></iframe>',
      '<object data="data:text/html,<script>alert(1)</script>"></object>',
      '<a href="javascript:alert(1)">Click</a>',
      '<a href="vbscript:msgbox(1)">VB</a>',
      '<a href="//evil.example/redir">ProtoRel</a>',
      '<p style="background:url(javascript:alert(1))" onclick="evil()">Text</p>',
    ];

    for (const payload of payloads) {
      const cleaned = sanitizeAndVerifyCmsHtml(payload);
      expect(cleaned.toLowerCase()).not.toContain('<script');
      expect(cleaned.toLowerCase()).not.toContain('<iframe');
      expect(cleaned.toLowerCase()).not.toContain('<svg');
      expect(cleaned.toLowerCase()).not.toContain('<object');
      expect(cleaned.toLowerCase()).not.toContain('onerror');
      expect(cleaned.toLowerCase()).not.toContain('onload');
      expect(cleaned.toLowerCase()).not.toContain('onclick');
      expect(cleaned.toLowerCase()).not.toContain('javascript:');
      expect(cleaned.toLowerCase()).not.toContain('vbscript:');
      expect(cleaned.toLowerCase()).not.toContain('style=');
    }
  });

  it('allows http, https, mailto, tel, and safe relative links with noopener noreferrer on external links', () => {
    const input = [
      '<p><a href="https://example.com" target="_blank">Ext</a></p>',
      '<p><a href="http://school.example/page">Http</a></p>',
      '<p><a href="mailto:info@school.example">Mail</a></p>',
      '<p><a href="tel:+911120000000">Call</a></p>',
      '<p><a href="/en/admissions">Apply</a></p>',
    ].join('');

    const out = sanitizeAndVerifyCmsHtml(input);
    expect(out).toContain('href="https://example.com"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain('href="http://school.example/page"');
    expect(out).toContain('href="mailto:info@school.example"');
    expect(out).toContain('href="tel:+911120000000"');
    expect(out).toContain('href="/en/admissions"');
  });

  it('validates safe vs unsafe URL schemes and internal public media paths', () => {
    expect(isSafeRichTextHref('')).toBe(false);
    expect(isSafeRichTextHref('   ')).toBe(false);
    expect(isSafeRichTextHref('/en/about')).toBe(true);
    expect(isSafeRichTextHref('//evil.example/a')).toBe(false);
    expect(isSafeRichTextHref('https://school.example')).toBe(true);
    expect(isSafeRichTextHref('http://school.example')).toBe(true);
    expect(isSafeRichTextHref('mailto:office@school.example')).toBe(true);
    expect(isSafeRichTextHref('tel:+911120000000')).toBe(true);
    expect(isSafeRichTextHref('javascript:alert(1)')).toBe(false);
    expect(isSafeRichTextHref('data:text/html,hi')).toBe(false);

    const own = '<img src="/api/v1/public-content/media/media-abc123def456/640w.webp" alt="Campus" />';
    const ext = '<img src="https://tracker.evil.example/pixel.png" alt="Track" />';
    const dataUri = '<img src="data:image/png;base64,iVBORw0KGgo=" alt="Data" />';

    expect(sanitizeAndVerifyCmsHtml(own)).toContain(
      'src="/api/v1/public-content/media/media-abc123def456/640w.webp"',
    );
    expect(sanitizeRichTextHtml(ext)).not.toContain('<img');
    expect(sanitizeAndVerifyCmsHtml(dataUri)).not.toContain('<img');
    expect(isAllowedPublicMediaSrc('/api/v1/public-content/media/media-abc123def456/1280w.webp')).toBe(
      true,
    );
    expect(isAllowedPublicMediaSrc('https://evil.example/api/v1/public-content/media/a/640w.webp')).toBe(
      false,
    );
  });

  it('extracts plain text cleanly and fails closed in post-sanitization defense-in-depth checks', () => {
    expect(stripRichTextToPlainText('<h2>Notice</h2><p>Winter &amp; Sports</p>')).toBe(
      'Notice Winter & Sports',
    );
    expect(sanitizeAndVerifyCmsHtml('<p>Clean text</p>')).toBe('<p>Clean text</p>');
    expect(() => sanitizeAndVerifyCmsHtml('<p>Safe</p>')).not.toThrow(BadRequestException);

    expect(isSafeRichTextHref('  https://school.example  ')).toBe(true);
    expect(isSafeRichTextHref('HTTPS://SCHOOL.EXAMPLE')).toBe(true);

    // Direct post-sanitize invariant guard checks (if sanitizer were ever bypassed)
    expect(() => assertVerifiedSanitizedHtml('<p onclick="alert(1)">x</p>')).toThrow(BadRequestException);
    expect(() => assertVerifiedSanitizedHtml('<img src="https://evil.example/a.png" />')).toThrow(
      BadRequestException,
    );
    expect(() => assertVerifiedSanitizedHtml('<a href="javascript:alert(1)">bad</a>')).toThrow(
      BadRequestException,
    );
    expect(
      assertVerifiedSanitizedHtml(
        '<p><a href="/en/about">Ok</a><img src="/api/v1/public-content/media/media-1/640w.webp" /></p>',
      ),
    ).toContain('/en/about');
  });
});
