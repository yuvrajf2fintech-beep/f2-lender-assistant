import type { Conversation } from '../../src/types';
import { getSbConfig, sbDownloadJson, type PagesContext } from '../_shared/env';

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInlineMarkdownHtml(raw: string): string {
  let s = escapeHtml(raw);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  return s;
}

function markdownToMobileHtml(md: string): string {
  const lines = (md || '').replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) { i++; continue; }
    if (/^---+$/.test(trimmed)) { out.push('<hr/>'); i++; continue; }
    if (trimmed.startsWith('### ')) { out.push(`<h3>${formatInlineMarkdownHtml(trimmed.slice(4))}</h3>`); i++; continue; }
    if (trimmed.startsWith('## ')) { out.push(`<h2>${formatInlineMarkdownHtml(trimmed.slice(3))}</h2>`); i++; continue; }
    if (trimmed.startsWith('# ')) { out.push(`<h1>${formatInlineMarkdownHtml(trimmed.slice(2))}</h1>`); i++; continue; }
    if (trimmed.startsWith('|')) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) { tableLines.push(lines[i].trim()); i++; }
      const rows = tableLines
        .filter((l) => !/^\|[\s:|-]+\|?$/.test(l))
        .map((l) => l.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()));
      if (rows.length > 0) {
        const head = rows[0].map((c) => `<th>${formatInlineMarkdownHtml(c)}</th>`).join('');
        const body = rows.slice(1).map((r) => `<tr>${r.map((c) => `<td>${formatInlineMarkdownHtml(c)}</td>`).join('')}</tr>`).join('');
        out.push(`<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`);
      }
      continue;
    }
    if (/^(?:[-*•]|\d+\.)\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^(?:[-*•]|\d+\.)\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatInlineMarkdownHtml(lines[i].trim().replace(/^(?:[-*•]|\d+\.)\s+/, ''))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (!t || t.startsWith('#') || t.startsWith('|') || /^---+$/.test(t) || /^(?:[-*•]|\d+\.)\s+/.test(t)) break;
      para.push(t);
      i++;
    }
    out.push(`<p>${formatInlineMarkdownHtml(para.join(' '))}</p>`);
  }
  return out.join('\n');
}

export async function onRequestGet(context: PagesContext): Promise<Response> {
  const url = new URL(context.request.url);
  const match = url.pathname.match(/^\/share\/chat\/([^/]+)$/);
  if (!match) return context.next();

  const id = decodeURIComponent(match[1]);
  const cfg = getSbConfig(context.env);
  const data = await sbDownloadJson<{ conversations?: Conversation[] }>(cfg, cfg.chatsBucket, 'chats.json').catch(() => null);
  const conv = (data?.conversations || []).find((c) => c.id === id);

  if (!conv || !conv.turns?.length) {
    return new Response(
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Chat Not Found</title><style>body{font-family:system-ui,sans-serif;background:#071715;color:#e2e8f0;padding:32px;text-align:center}a{color:#2dd4bf}</style></head><body><h2>Conversation Not Found</h2><p>This shared chat could not be found or has no messages yet.</p><p><a href="/">Open F2 Lender Assistant</a></p></body></html>`,
      { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }

  const turnsHtml = conv.turns
    .map(
      (t, idx) => `
    <section class="turn">
      <div class="q-card">
        <div class="q-meta">PROMPT ${idx + 1} · ${escapeHtml(t.mode || 'Quick Ask')} · ${escapeHtml(t.time || '')}</div>
        <div class="q-text">${escapeHtml(t.question)}</div>
      </div>
      <div class="a-badge">F2 LENDER ASSISTANT</div>
      <div class="a-body">${markdownToMobileHtml(t.answer)}</div>
    </section>`
    )
    .join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(conv.title || 'F2 Lender Assistant Report')}</title>
  <style>
    :root{color-scheme:dark}*{box-sizing:border-box}
    body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#061210;color:#e2e8f0;line-height:1.55}
    .topbar{position:sticky;top:0;z-index:10;background:#0b2b27;border-bottom:1px solid #134e4a;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px}
    .brand h1{margin:0;font-size:17px;color:#fff}.brand p{margin:2px 0 0;font-size:12px;color:#99f6e4}
    .btn{background:#14b8a6;color:#042f2e;border:none;border-radius:999px;padding:8px 14px;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}
    .wrap{max-width:860px;margin:0 auto;padding:16px}
    .turn{margin-bottom:24px;background:#0a1d1a;border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:14px}
    .q-card{background:#0f2e29;border:1px solid #115e59;border-radius:10px;padding:12px;margin-bottom:14px}
    .q-meta{font-size:11px;font-weight:700;color:#5eead4;letter-spacing:.03em;margin-bottom:4px}
    .q-text{font-size:15px;font-weight:600;color:#fff;white-space:pre-wrap}
    .a-badge{font-size:11px;font-weight:700;color:#2dd4bf;letter-spacing:.06em;border-left:3px solid #14b8a6;padding-left:8px;margin-bottom:10px}
    .a-body h1,.a-body h2,.a-body h3{color:#fff;margin:14px 0 8px}.a-body h2{font-size:16px}.a-body h3{font-size:14px}
    .a-body p,.a-body ul{margin:8px 0;font-size:14px;color:#cbd5e1}.a-body ul{padding-left:20px}.a-body li{margin:4px 0}
    .a-body code{background:rgba(255,255,255,.08);padding:1px 5px;border-radius:4px;font-size:12px}
    .a-body hr{border:none;border-top:1px solid rgba(255,255,255,.1);margin:14px 0}
    .table-wrap{overflow-x:auto;margin:10px 0;border:1px solid rgba(255,255,255,.1);border-radius:8px}
    table{border-collapse:collapse;width:100%;min-width:520px;font-size:12.5px}
    th,td{padding:8px 10px;text-align:left;border-bottom:1px solid rgba(255,255,255,.07);vertical-align:top}
    th{background:#0f2e29;color:#99f6e4;font-weight:700}
    @media print{body{background:#fff;color:#0f172a}.topbar .btn{display:none}.turn,.q-card{background:#fff;border-color:#cbd5e1}.a-body p,.a-body li,.q-text,.a-body h1,.a-body h2,.a-body h3{color:#0f172a}th{background:#f1f5f9;color:#0f766e}}
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <h1>F2 Lender Assistant</h1>
      <p>${escapeHtml(conv.title || 'Shared Chat Report')} · ${conv.turns.length} exchange(s)</p>
    </div>
    <button class="btn" onclick="window.print()">Print / Save PDF</button>
  </header>
  <main class="wrap">${turnsHtml}</main>
</body>
</html>`;

  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
