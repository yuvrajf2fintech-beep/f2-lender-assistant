import React from 'react';

function renderInline(text: string): React.ReactNode[] {
  const segments = text.split(/<br\s*\/?>/gi);
  if (segments.length > 1) {
    const out: React.ReactNode[] = [];
    segments.forEach((seg, idx) => {
      if (idx > 0) out.push(<br key={`br-${idx}`} />);
      out.push(...renderInlineTokens(seg, `seg-${idx}-`));
    });
    return out;
  }
  return renderInlineTokens(text, '');
}

function renderInlineTokens(text: string, keyPrefix: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const k = `${keyPrefix}${match.index}`;
    if (token.startsWith('**') && token.endsWith('**')) {
      tokens.push(
        <strong key={k} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push(
        <code
          key={k}
          className="font-mono text-[0.85em] bg-white/[0.08] text-teal-200 px-1.5 py-0.5 rounded border border-white/[0.12]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      tokens.push(
        <em key={k} className="italic text-zinc-400">
          {token.slice(1, -1)}
        </em>
      );
    } else if (token.startsWith('[')) {
      const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (m) {
        const href = m[2].trim();
        const safeHref = /^https?:\/\//i.test(href) ? href : '#';
        tokens.push(
          <a
            key={k}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-teal-300 underline underline-offset-2 hover:text-teal-200"
          >
            {m[1]}
          </a>
        );
      } else {
        tokens.push(token);
      }
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

export const MarkdownView: React.FC<{ content: string; className?: string }> = React.memo(({ content, className = '' }) => {
  const lines = (content || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(
        <pre
          key={blocks.length}
          className="my-2.5 overflow-x-auto rounded-xl border border-white/[0.1] bg-black/55 text-zinc-100 p-3 text-xs font-mono leading-relaxed"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(trimmed)) {
      blocks.push(<hr key={blocks.length} className="my-3 border-white/[0.08]" />);
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote
          key={blocks.length}
          className="my-2.5 rounded-r-lg border-l-4 border-teal-400/50 bg-teal-500/10 px-3.5 py-2 text-xs sm:text-[13.5px] leading-relaxed text-zinc-200"
        >
          {renderInline(quoteLines.join(' '))}
        </blockquote>
      );
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const cls =
        level === 1
          ? 'text-lg font-bold text-white mt-4 mb-2'
          : level === 2
          ? 'text-base font-bold text-white mt-3.5 mb-1.5'
          : 'text-sm font-semibold text-zinc-100 mt-3 mb-1';
      blocks.push(
        <div key={blocks.length} className={cls}>
          {renderInline(text)}
        </div>
      );
      i++;
      continue;
    }

    // Markdown Table
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|?[\s:|-]+\|/.test(lines[i + 1].trim())) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={blocks.length} className="my-3 overflow-x-auto rounded-xl border border-white/[0.1]">
          <table className="min-w-full border-collapse text-left text-xs">
            <thead className="bg-white/[0.06] border-b border-white/[0.1]">
              <tr>
                {headers.map((h, hi) => (
                  <th key={hi} className="px-3 py-2 font-semibold text-zinc-100 whitespace-nowrap">
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06] bg-white/[0.015]">
              {rows.map((row, ri) => (
                <tr key={ri} className="even:bg-white/[0.03] hover:bg-white/[0.06]">
                  {headers.map((_, ci) => (
                    <td key={ci} className="px-3 py-2 text-zinc-300 tabular-nums align-top leading-relaxed">
                      {renderInline(row[ci] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Unordered list (supports indented sub-bullets)
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: Array<{ text: string; nested: boolean }> = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const rawLine = lines[i];
        const indent = rawLine.length - rawLine.trimStart().length;
        items.push({
          text: rawLine.trim().replace(/^[-*•]\s+/, ''),
          nested: indent >= 2,
        });
        i++;
      }
      blocks.push(
        <ul key={blocks.length} className="my-2 ml-4 list-disc space-y-1 text-zinc-300">
          {items.map((item, idx) => (
            <li key={idx} className={`leading-relaxed ${item.nested ? 'ml-5 list-[circle]' : ''}`}>
              {renderInline(item.text)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={blocks.length} className="my-2 ml-4 list-decimal space-y-1 text-zinc-300">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInline(item)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [trimmed];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('|') &&
      !lines[i].trim().startsWith('>') &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !/^---+$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    blocks.push(
      <p key={blocks.length} className="my-1.5 leading-relaxed text-zinc-300">
        {renderInline(paraLines.join(' '))}
      </p>
    );
  }

  return <div className={`text-[14.5px] break-words ${className}`}>{blocks}</div>;
});
MarkdownView.displayName = 'MarkdownView';
