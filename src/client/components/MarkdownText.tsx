import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

const CodeBlock: React.FC<{ language: string; code: string }> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-900 dark:bg-slate-950 text-slate-100 shadow-sm">
      <div className="flex items-center justify-between border-b border-white/10 bg-slate-800/80 dark:bg-slate-900 px-3.5 py-1.5 text-[11px] text-slate-300">
        <span className="font-mono">{language || 'code'}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-slate-200 hover:bg-white/10 transition-colors"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 text-xs leading-relaxed font-mono">
        <code>{code}</code>
      </pre>
    </div>
  );
};

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-slate-900 dark:text-white">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="rounded-md bg-slate-200/70 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[0.88em] text-slate-800 dark:text-sky-200"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('[')) {
      const lm = token.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      if (lm) {
        nodes.push(
          <a
            key={key++}
            href={lm[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sky-700 dark:text-sky-400 underline decoration-sky-300 dark:decoration-sky-700 underline-offset-2 hover:text-sky-900 dark:hover:text-sky-300"
          >
            {lm[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export const MarkdownText: React.FC<{ content: string }> = ({ content }) => {
  const blocks: React.ReactNode[] = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let blockKey = 0;

  const renderProse = (segment: string) => {
    const lines = segment.split('\n');
    let listItems: string[] = [];
    let orderedItems: string[] = [];

    const flushLists = () => {
      if (listItems.length > 0) {
        blocks.push(
          <ul key={blockKey++} className="my-2 ml-5 list-disc space-y-1 text-slate-800 dark:text-slate-100">
            {listItems.map((item, idx) => (
              <li key={idx} className="leading-relaxed">
                {renderInline(item)}
              </li>
            ))}
          </ul>,
        );
        listItems = [];
      }
      if (orderedItems.length > 0) {
        blocks.push(
          <ol key={blockKey++} className="my-2 ml-5 list-decimal space-y-1 text-slate-800 dark:text-slate-100">
            {orderedItems.map((item, idx) => (
              <li key={idx} className="leading-relaxed">
                {renderInline(item)}
              </li>
            ))}
          </ol>,
        );
        orderedItems = [];
      }
    };

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      const trimmed = line.trim();
      if (!trimmed) {
        flushLists();
        continue;
      }
      const ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
      if (ulMatch?.[1]) {
        if (orderedItems.length > 0) flushLists();
        listItems.push(ulMatch[1]);
        continue;
      }
      const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch?.[1]) {
        if (listItems.length > 0) flushLists();
        orderedItems.push(olMatch[1]);
        continue;
      }
      flushLists();
      const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch?.[1] && headingMatch[2]) {
        const level = headingMatch[1].length;
        const cls =
          level === 1
            ? 'mt-4 mb-1.5 text-lg font-semibold text-slate-900 dark:text-white'
            : level === 2
              ? 'mt-3.5 mb-1 text-base font-semibold text-slate-900 dark:text-white'
              : 'mt-3 mb-1 text-sm font-semibold text-slate-900 dark:text-white';
        blocks.push(
          <p key={blockKey++} className={cls}>
            {renderInline(headingMatch[2])}
          </p>,
        );
        continue;
      }
      if (trimmed.startsWith('> ')) {
        blocks.push(
          <blockquote
            key={blockKey++}
            className="my-2 border-l-2 border-sky-300 dark:border-sky-600 pl-3 text-slate-600 dark:text-slate-300 italic"
          >
            {renderInline(trimmed.slice(2))}
          </blockquote>,
        );
        continue;
      }
      blocks.push(
        <p key={blockKey++} className="my-1.5 leading-relaxed text-slate-800 dark:text-slate-100">
          {renderInline(trimmed)}
        </p>,
      );
    }
    flushLists();
  };

  while ((match = fenceRegex.exec(content)) !== null) {
    if (match.index > lastIndex) {
      renderProse(content.slice(lastIndex, match.index));
    }
    blocks.push(
      <CodeBlock
        key={blockKey++}
        language={match[1] ?? ''}
        code={(match[2] ?? '').replace(/\n$/, '')}
      />,
    );
    lastIndex = fenceRegex.lastIndex;
  }

  if (lastIndex < content.length) {
    renderProse(content.slice(lastIndex));
  }

  return <div className="text-[14.5px] leading-relaxed break-words">{blocks}</div>;
};
