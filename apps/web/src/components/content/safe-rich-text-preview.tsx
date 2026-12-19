'use client';

import type { ReactNode } from 'react';
import { getApiBase } from '@/lib/api-client';
import { parseSanitizedHtmlToAst, type SafeRichTextNode } from './safe-rich-text-ast';

function renderNode(node: SafeRichTextNode, key: string): ReactNode {
  if (node.type === 'text') {
    return node.text;
  }

  const children = node.children.map((child, idx) => renderNode(child, `${key}-${idx}`));
  const { tag, attrs } = node;

  switch (tag) {
    case 'p':
      return <p key={key} className="mb-3 leading-relaxed text-slate-800">{children}</p>;
    case 'h2':
      return <h2 key={key} className="mb-2 mt-5 text-xl font-bold text-slate-900">{children}</h2>;
    case 'h3':
      return <h3 key={key} className="mb-2 mt-4 text-lg font-semibold text-slate-900">{children}</h3>;
    case 'h4':
      return <h4 key={key} className="mb-1.5 mt-3 text-base font-semibold text-slate-900">{children}</h4>;
    case 'ul':
      return <ul key={key} className="mb-3 list-disc space-y-1 pl-6 text-slate-800">{children}</ul>;
    case 'ol':
      return <ol key={key} className="mb-3 list-decimal space-y-1 pl-6 text-slate-800">{children}</ol>;
    case 'li':
      return <li key={key}>{children}</li>;
    case 'blockquote':
      return (
        <blockquote key={key} className="my-3 border-l-4 border-blue-600 pl-4 italic text-slate-700">
          {children}
        </blockquote>
      );
    case 'strong':
    case 'b':
      return <strong key={key} className="font-semibold">{children}</strong>;
    case 'em':
    case 'i':
      return <em key={key} className="italic">{children}</em>;
    case 'code':
      return <code key={key} className="rounded bg-slate-100 px-1 py-0.5 text-xs font-mono">{children}</code>;
    case 'pre':
      return <pre key={key} className="mb-3 overflow-x-auto rounded bg-slate-100 p-3 text-xs">{children}</pre>;
    case 'a':
      return (
        <a
          key={key}
          href={attrs['href']}
          rel={attrs['rel']}
          target={attrs['target']}
          className="text-blue-700 underline hover:text-blue-900"
        >
          {children}
        </a>
      );
    case 'img': {
      const apiOrigin = getApiBase().replace(/\/api\/v1$/, '');
      const src = attrs['src']?.startsWith('/') ? `${apiOrigin}${attrs['src']}` : attrs['src'];
      return (
        <img
          key={key}
          src={src}
          alt={attrs['alt'] ?? ''}
          loading="lazy"
          className="my-3 max-h-80 rounded border border-slate-200 object-contain"
        />
      );
    }
    case 'table':
      return <table key={key} className="my-3 w-full border-collapse border border-slate-300 text-sm">{children}</table>;
    case 'thead':
      return <thead key={key} className="bg-slate-100">{children}</thead>;
    case 'tbody':
      return <tbody key={key}>{children}</tbody>;
    case 'tr':
      return <tr key={key} className="border-b border-slate-200">{children}</tr>;
    case 'th':
      return (
        <th
          key={key}
          scope={attrs['scope'] === 'row' || attrs['scope'] === 'col' ? attrs['scope'] : 'col'}
          className="border border-slate-300 px-3 py-1.5 text-left font-semibold"
        >
          {children}
        </th>
      );
    case 'td':
      return <td key={key} className="border border-slate-300 px-3 py-1.5">{children}</td>;
    case 'br':
      return <br key={key} />;
    case 'hr':
      return <hr key={key} className="my-4 border-slate-200" />;
    default:
      return <span key={key}>{children}</span>;
  }
}

export function SafeRichTextPreview({
  html,
  lang,
}: {
  html: string;
  lang: 'en' | 'hi';
}) {
  const nodes = parseSanitizedHtmlToAst(html);
  return (
    <div lang={lang} className="prose-sm max-w-none text-slate-900">
      {nodes.map((node, index) => renderNode(node, `root-${index}`))}
    </div>
  );
}
