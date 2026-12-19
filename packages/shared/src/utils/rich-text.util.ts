import sanitizeHtml from 'sanitize-html';

export const RICH_TEXT_ALLOWED_TAGS: readonly string[] = [
  'p',
  'h2',
  'h3',
  'h4',
  'ul',
  'ol',
  'li',
  'blockquote',
  'strong',
  'em',
  'b',
  'i',
  'code',
  'pre',
  'a',
  'img',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'br',
  'hr',
];

export const RICH_TEXT_ALLOWED_SCHEMES: readonly string[] = ['http', 'https', 'mailto', 'tel'];

const PUBLIC_MEDIA_PATH_RE =
  /^\/api\/v1\/public-content\/media\/[a-z0-9][a-z0-9_-]{2,80}\/(?:320w\.webp|640w\.webp|1280w\.webp|640w\.jpg|og\.jpg)$/;

export interface RichTextSanitizeOptions {
  /** Optional allowed public API/CDN origin for <img> tags (defaults to relative /api/v1/public-content/media/... only). */
  allowedMediaOrigin?: string;
}

const ORIGIN_AND_PATH_RE = /^(https?:\/\/[^/?#@]+)(\/[^?#]*)$/;

export function isAllowedPublicMediaSrc(src: string, allowedMediaOrigin?: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (PUBLIC_MEDIA_PATH_RE.test(trimmed)) {
    return true;
  }
  if (allowedMediaOrigin) {
    const cleanOrigin = allowedMediaOrigin.trim().replace(/\/+$/, '');
    const match = ORIGIN_AND_PATH_RE.exec(trimmed);
    if (match && match[1] === cleanOrigin && PUBLIC_MEDIA_PATH_RE.test(match[2] ?? '')) {
      return true;
    }
  }
  return false;
}

/**
 * Sanitizes CMS rich-text HTML on both write and render using sanitize-html with a strict
 * tag/attribute/URI-scheme allowlist, enforced rel="noopener noreferrer" on external links,
 * and <img> src restricted strictly to the school's own public media asset routes.
 */
export function sanitizeRichTextHtml(
  input: string,
  options: RichTextSanitizeOptions = {},
): string {
  return sanitizeHtml(input, {
    allowedTags: [...RICH_TEXT_ALLOWED_TAGS],
    allowedAttributes: {
      a: ['href', 'rel', 'target'],
      img: ['src', 'alt', 'width', 'height', 'loading'],
      th: ['scope'],
    },
    allowedSchemes: [...RICH_TEXT_ALLOWED_SCHEMES],
    allowedSchemesByTag: {
      a: [...RICH_TEXT_ALLOWED_SCHEMES],
      img: ['http', 'https'],
    },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    nonBooleanAttributes: ['href', 'rel', 'target', 'src', 'alt', 'width', 'height', 'loading', 'scope'],
    transformTags: {
      a: (_tagName, attribs) => {
        const href = (attribs['href'] ?? '').trim();
        const isSafeRelative = href.startsWith('/') && !href.startsWith('//');
        const isHttp = /^https?:\/\//i.test(href);
        const isMailOrTel = /^(?:mailto|tel):/i.test(href);
        if (!isSafeRelative && !isHttp && !isMailOrTel) {
          return { tagName: 'span', attribs: {} };
        }
        const outAttribs: Record<string, string> = { href };
        if (isHttp) {
          outAttribs['rel'] = 'noopener noreferrer';
          if (attribs['target'] === '_blank') {
            outAttribs['target'] = '_blank';
          }
        }
        return { tagName: 'a', attribs: outAttribs };
      },
      img: (_tagName, attribs) => {
        const src = (attribs['src'] ?? '').trim();
        if (!isAllowedPublicMediaSrc(src, options.allowedMediaOrigin)) {
          // Drop external/arbitrary image tags completely
          return { tagName: 'span', attribs: {} };
        }
        const outAttribs: Record<string, string> = {
          src,
          alt: (attribs['alt'] ?? '').slice(0, 300),
          loading: 'lazy',
        };
        if (attribs['width'] && /^\d{1,4}$/.test(attribs['width'])) {
          outAttribs['width'] = attribs['width'];
        }
        if (attribs['height'] && /^\d{1,4}$/.test(attribs['height'])) {
          outAttribs['height'] = attribs['height'];
        }
        return { tagName: 'img', attribs: outAttribs };
      },
    },
    exclusiveFilter: (frame) => {
      if (frame.tag === 'span' && Object.keys(frame.attribs).length === 0 && !frame.text.trim()) {
        return true;
      }
      return false;
    },
  }).trim();
}

export function stripRichTextToPlainText(input: string): string {
  const spaced = input
    .replace(/<\s*br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|blockquote|tr|th|td|ul|ol)>/gi, ' ');
  const cleaned = sanitizeHtml(spaced, {
    allowedTags: [],
    allowedAttributes: {},
  });
  return cleaned
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
