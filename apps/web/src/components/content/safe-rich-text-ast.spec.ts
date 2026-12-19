import { describe, expect, it } from 'vitest';
import { parseSanitizedHtmlToAst, type SafeRichTextNode } from './safe-rich-text-ast';

function collectTags(nodes: SafeRichTextNode[]): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    if (node.type === 'element') {
      out.push(node.tag);
      out.push(...collectTags(node.children));
    }
  }
  return out;
}

describe('parseSanitizedHtmlToAst (render-time XSS protection without dangerouslySetInnerHTML)', () => {
  it('strips scripts, iframes, svgs, and inline event handlers while keeping safe prose', () => {
    const ast = parseSanitizedHtmlToAst(
      '<h2>Admissions</h2><p onclick="alert(1)">Welcome <strong>students</strong>.</p><script>alert(2)</script><iframe src="https://evil.example"></iframe><svg onload="alert(3)"></svg>',
    );
    const tags = collectTags(ast);
    expect(tags).toEqual(['h2', 'p', 'strong']);
    expect(JSON.stringify(ast)).not.toContain('alert(');
    expect(JSON.stringify(ast)).not.toContain('iframe');
    expect(JSON.stringify(ast)).not.toContain('script');
  });

  it('rejects javascript: links and enforces noopener noreferrer on https links', () => {
    const ast = parseSanitizedHtmlToAst(
      '<p><a href="javascript:alert(1)">bad</a> and <a href="https://school.edu.in" target="_blank">good</a></p>',
    );
    const json = JSON.stringify(ast);
    expect(json).not.toContain('javascript:');
    expect(json).toContain('"href":"https://school.edu.in"');
    expect(json).toContain('"rel":"noopener noreferrer"');
  });

  it('drops external images not matching /api/v1/public-content/media/*', () => {
    const ast = parseSanitizedHtmlToAst(
      '<p><img src="https://evil.example/tracker.png" alt="bad" /><img src="/api/v1/public-content/media/pub_demo_123/640w.webp" alt="Campus" /></p>',
    );
    const json = JSON.stringify(ast);
    expect(json).not.toContain('evil.example');
    expect(json).toContain('/api/v1/public-content/media/pub_demo_123/640w.webp');
  });
});
