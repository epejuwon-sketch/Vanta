import React, { useState } from 'react';
import { Check, Copy, Download, Eye, EyeOff, FileCode2, FileSpreadsheet, FileText } from 'lucide-react';

function guessMimeType(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    html: 'text/html;charset=utf-8',
    htm: 'text/html;charset=utf-8',
    css: 'text/css;charset=utf-8',
    js: 'text/javascript;charset=utf-8',
    mjs: 'text/javascript;charset=utf-8',
    ts: 'text/typescript;charset=utf-8',
    tsx: 'text/typescript;charset=utf-8',
    jsx: 'text/javascript;charset=utf-8',
    json: 'application/json;charset=utf-8',
    csv: 'text/csv;charset=utf-8',
    md: 'text/markdown;charset=utf-8',
    txt: 'text/plain;charset=utf-8',
    svg: 'image/svg+xml;charset=utf-8',
    xml: 'application/xml;charset=utf-8',
    py: 'text/x-python;charset=utf-8',
    sql: 'text/sql;charset=utf-8',
    yaml: 'text/yaml;charset=utf-8',
    yml: 'text/yaml;charset=utf-8',
  };
  return map[ext] ?? 'text/plain;charset=utf-8';
}

function formatByteSize(text: string): string {
  const bytes = new Blob([text]).size;
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function sanitizeDownloadFilename(raw: string): string {
  const base = raw.split('/').pop()?.split('\\').pop() ?? 'vanta-file.txt';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^-+/, '').slice(0, 80);
  return cleaned || 'vanta-file.txt';
}

const FileCard: React.FC<{ filename: string; content: string }> = ({ filename, content }) => {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const safeName = sanitizeDownloadFilename(filename);
  const ext = safeName.split('.').pop()?.toLowerCase() ?? '';
  const Icon =
    ext === 'csv'
      ? FileSpreadsheet
      : ['js', 'ts', 'tsx', 'jsx', 'py', 'html', 'css', 'json', 'sql', 'svg'].includes(ext)
        ? FileCode2
        : FileText;

  const handleDownload = () => {
    const blob = new Blob([content], { type: guessMimeType(safeName) });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-2xl border border-sky-200/80 dark:border-sky-800/70 bg-gradient-to-br from-sky-50/90 to-white dark:from-slate-800/90 dark:to-slate-900 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-100 dark:bg-sky-900/60 text-sky-700 dark:text-sky-300">
            <Icon className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-slate-900 dark:text-white">{safeName}</p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {ext ? ext.toUpperCase() : 'FILE'} · {formatByteSize(content)}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
          >
            {expanded ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
            {expanded ? 'Hide' : 'Preview'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1 rounded-xl bg-slate-900 dark:bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm hover:bg-slate-800 dark:hover:bg-sky-400 transition-colors"
          >
            <Download className="h-3 w-3" />
            Download
          </button>
        </div>
      </div>
      {expanded && (
        <pre className="max-h-72 overflow-auto border-t border-sky-200/70 dark:border-slate-700 bg-slate-950 p-3.5 text-xs leading-relaxed font-mono text-slate-100">
          <code>{content}</code>
        </pre>
      )}
    </div>
  );
};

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
  const fenceRegex = /```([a-zA-Z0-9_.:/-]*)\n([\s\S]*?)```/g;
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
    const header = (match[1] ?? '').trim();
    const body = (match[2] ?? '').replace(/\n$/, '');
    if (header.toLowerCase().startsWith('file:')) {
      const filename = header.slice(5).trim() || 'vanta-file.txt';
      blocks.push(<FileCard key={blockKey++} filename={filename} content={body} />);
    } else {
      blocks.push(<CodeBlock key={blockKey++} language={header} code={body} />);
    }
    lastIndex = fenceRegex.lastIndex;
  }

  if (lastIndex < content.length) {
    renderProse(content.slice(lastIndex));
  }

  return <div className="text-[14.5px] leading-relaxed break-words">{blocks}</div>;
};

