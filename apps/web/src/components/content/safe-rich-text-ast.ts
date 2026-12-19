import {
  isAllowedPublicMediaSrc,
  RICH_TEXT_ALLOWED_TAGS,
  sanitizeRichTextHtml,
} from '@sms/shared';

export type SafeRichTextNode =
  | { type: 'text'; text: string }
  | {
      type: 'element';
      tag: string;
      attrs: Record<string, string>;
      children: SafeRichTextNode[];
    };

const ALLOWED_TAG_SET = new Set<string>(RICH_TEXT_ALLOWED_TAGS);
const VOID_TAGS = new Set<string>(['br', 'hr', 'img']);
const ALLOWED_ATTRS_BY_TAG: Record<string, Set<string>> = {
  a: new Set(['href', 'rel', 'target']),
  img: new Set(['src', 'alt', 'width', 'height', 'loading']),
  th: new Set(['scope']),
};

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&nbsp;/g, '\u00A0');
}

function parseAttributes(rawAttrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(rawAttrText)) !== null) {
    const key = match[1]!.toLowerCase();
    const rawVal = match[2] ?? match[3] ?? '';
    attrs[key] = decodeBasicEntities(rawVal);
  }
  return attrs;
}

function filterAllowedAttrs(
  tag: string,
  rawAttrs: Record<string, string>,
  allowedMediaOrigin?: string,
): Record<string, string> | null {
  const allowed = ALLOWED_ATTRS_BY_TAG[tag];
  if (!allowed) return {};

  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawAttrs)) {
    if (allowed.has(k)) {
      out[k] = v;
    }
  }

  if (tag === 'a') {
    const href = (out['href'] ?? '').trim();
    const isSafeRelative = href.startsWith('/') && !href.startsWith('//');
    const isHttp = /^https?:\/\//i.test(href);
    const isMailOrTel = /^(?:mailto|tel):/i.test(href);
    if (!isSafeRelative && !isHttp && !isMailOrTel) {
      return {};
    }
    out['href'] = href;
    if (isHttp) {
      out['rel'] = 'noopener noreferrer';
      if (out['target'] !== '_blank') {
        delete out['target'];
      }
    } else {
      delete out['target'];
      delete out['rel'];
    }
  }

  if (tag === 'img') {
    const src = (out['src'] ?? '').trim();
    if (!isAllowedPublicMediaSrc(src, allowedMediaOrigin)) {
      return null;
    }
    out['src'] = src;
    out['alt'] = out['alt'] ?? '';
    out['loading'] = 'lazy';
  }

  return out;
}

/**
 * Sanitizes CMS HTML with @sms/shared sanitizeRichTextHtml and parses it into a strict
 * React-renderable AST without ever touching dangerouslySetInnerHTML or innerHTML.
 */
export function parseSanitizedHtmlToAst(
  rawHtml: string,
  options?: { allowedMediaOrigin?: string },
): SafeRichTextNode[] {
  const cleaned = sanitizeRichTextHtml(rawHtml, options);
  const rootChildren: SafeRichTextNode[] = [];
  const stack: Array<{ tag: string; children: SafeRichTextNode[] }> = [];

  const appendNode = (node: SafeRichTextNode) => {
    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(node);
    } else {
      rootChildren.push(node);
    }
  };

  const tokenRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      const text = decodeBasicEntities(cleaned.slice(lastIndex, match.index));
      if (text) {
        appendNode({ type: 'text', text });
      }
    }
    lastIndex = tokenRe.lastIndex;

    const fullToken = match[0];
    const tag = match[1]!.toLowerCase();
    const rawAttrText = match[2] ?? '';
    const isClosing = fullToken.startsWith('</');
    const isSelfClosing = rawAttrText.trimEnd().endsWith('/') || VOID_TAGS.has(tag);

    if (!ALLOWED_TAG_SET.has(tag)) {
      continue;
    }

    if (isClosing) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i]!.tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const parsedAttrs = parseAttributes(rawAttrText);
    const safeAttrs = filterAllowedAttrs(tag, parsedAttrs, options?.allowedMediaOrigin);
    if (safeAttrs === null) {
      continue;
    }

    const node: SafeRichTextNode = {
      type: 'element',
      tag,
      attrs: safeAttrs,
      children: [],
    };
    appendNode(node);

    if (!isSelfClosing) {
      stack.push({ tag, children: node.children });
    }
  }

  if (lastIndex < cleaned.length) {
    const tail = decodeBasicEntities(cleaned.slice(lastIndex));
    if (tail) {
      appendNode({ type: 'text', text: tail });
    }
  }

  return rootChildren;
}
