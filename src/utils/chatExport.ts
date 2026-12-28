import QRCode from 'qrcode';
import type { ChatTurn } from '../types';

export async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  ta.style.top = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(ta);
  if (!ok) {
    throw new Error('Could not copy to clipboard.');
  }
}

export function formatConversationMarkdown(turns: ChatTurn[], title = 'F2 Lender Assistant Conversation'): string {
  const lines: string[] = [`# ${title}`, ''];
  for (const t of turns) {
    lines.push(`**You** (${t.mode || 'Chat'}, ${t.time || ''}):\n\n${t.question}\n`);
    lines.push(`**F2 Lender Assistant:**\n\n${t.answer}\n\n---\n`);
  }
  return lines.join('\n');
}

export function formatConversationPlainText(turns: ChatTurn[], title = 'F2 Lender Assistant Conversation'): string {
  const lines: string[] = [title, '='.repeat(Math.min(60, title.length)), ''];
  turns.forEach((t, idx) => {
    lines.push(`[${idx + 1}] YOU (${t.mode || 'Chat'} · ${t.time || ''})`);
    lines.push(t.question);
    lines.push('');
    lines.push(`[${idx + 1}] F2 LENDER ASSISTANT`);
    lines.push(t.answer);
    lines.push('\n----------------------------------------\n');
  });
  return lines.join('\n');
}

// =====================================================
// PURE-TS A4 PDF GENERATOR (full Unicode/₹ via Canvas)
// =====================================================

const PAGE_W_PX = 1240; // A4 @ 150 DPI
const PAGE_H_PX = 1754;
const MARGIN_X = 76;
const MARGIN_TOP = 74;
const MARGIN_BOTTOM = 80;
const CONTENT_W = PAGE_W_PX - MARGIN_X * 2;
const FONT_FAMILY = '"Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif';
const MONO_FAMILY = 'Consolas, "Courier New", monospace';

interface PdfCanvasState {
  pages: HTMLCanvasElement[];
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  y: number;
}

function createA4Page(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W_PX;
  canvas.height = PAGE_H_PX;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, PAGE_W_PX, PAGE_H_PX);
  ctx.textBaseline = 'top';
  return { canvas, ctx };
}

function ensureSpace(state: PdfCanvasState, neededPx: number) {
  if (state.y + neededPx <= PAGE_H_PX - MARGIN_BOTTOM) return;
  const next = createA4Page();
  state.pages.push(next.canvas);
  state.canvas = next.canvas;
  state.ctx = next.ctx;
  state.y = MARGIN_TOP;
}

function stripInlineMd(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const clean = stripInlineMd(text).replace(/\t/g, '  ');
  if (!clean.trim()) return [''];
  const words = clean.split(/(\s+)/);
  const lines: string[] = [];
  let current = '';

  for (const part of words) {
    const candidate = current + part;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else if (current.trim().length > 0) {
      lines.push(current.trimEnd());
      current = part.trimStart();
      while (ctx.measureText(current).width > maxWidth && current.length > 1) {
        let cut = current.length - 1;
        while (cut > 1 && ctx.measureText(current.slice(0, cut)).width > maxWidth) cut--;
        lines.push(current.slice(0, cut));
        current = current.slice(cut);
      }
    } else {
      let rem = part;
      while (ctx.measureText(rem).width > maxWidth && rem.length > 1) {
        let cut = rem.length - 1;
        while (cut > 1 && ctx.measureText(rem.slice(0, cut)).width > maxWidth) cut--;
        lines.push(rem.slice(0, cut));
        rem = rem.slice(cut);
      }
      current = rem;
    }
  }
  if (current.trim().length > 0) lines.push(current.trimEnd());
  return lines.length ? lines : [''];
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
  stroke?: string
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

function drawParagraph(
  state: PdfCanvasState,
  text: string,
  opts: {
    fontSize?: number;
    weight?: 'normal' | '600' | '700';
    color?: string;
    lineHeight?: number;
    indentX?: number;
    fontFamily?: string;
    marginBottom?: number;
    bulletPrefix?: string;
  } = {}
) {
  const fontSize = opts.fontSize ?? 20;
  const weight = opts.weight ?? 'normal';
  const color = opts.color ?? '#1e293b';
  const lineHeight = opts.lineHeight ?? Math.round(fontSize * 1.48);
  const indentX = opts.indentX ?? 0;
  const family = opts.fontFamily ?? FONT_FAMILY;

  state.ctx.font = `${weight} ${fontSize}px ${family}`;
  const prefixW = opts.bulletPrefix ? state.ctx.measureText(opts.bulletPrefix).width + 8 : 0;
  const maxW = Math.max(120, CONTENT_W - indentX - prefixW);
  const lines = wrapTextLines(state.ctx, text, maxW);

  lines.forEach((ln, idx) => {
    ensureSpace(state, lineHeight + 4);
    state.ctx.font = `${weight} ${fontSize}px ${family}`;
    state.ctx.fillStyle = color;
    if (idx === 0 && opts.bulletPrefix) {
      state.ctx.fillStyle = '#0f766e';
      state.ctx.fillText(opts.bulletPrefix, MARGIN_X + indentX, state.y);
      state.ctx.fillStyle = color;
    }
    state.ctx.fillText(ln, MARGIN_X + indentX + prefixW, state.y);
    state.y += lineHeight;
  });

  state.y += opts.marginBottom ?? 8;
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => stripInlineMd(c.trim()));
}

function drawTable(state: PdfCanvasState, rows: string[][]) {
  if (!rows.length) return;
  const colCount = Math.max(1, ...rows.map((r) => r.length));
  const normalized = rows.map((r) => {
    const copy = [...r];
    while (copy.length < colCount) copy.push('');
    return copy.slice(0, colCount);
  });

  // Compute balanced column widths based on max text length per column
  const weights = new Array<number>(colCount).fill(8);
  for (const row of normalized) {
    row.forEach((cell, cIdx) => {
      const len = Math.min(36, Math.max(4, cell.length));
      if (len > weights[cIdx]) weights[cIdx] = len;
    });
  }
  const sumW = weights.reduce((a, b) => a + b, 0) || colCount;
  const colWidths = weights.map((w) => (w / sumW) * CONTENT_W);

  const fontSize = colCount >= 7 ? 14 : colCount >= 5 ? 16 : 18;
  const lineH = Math.round(fontSize * 1.38);
  const padX = 10;
  const padY = 9;

  const renderRow = (cells: string[], isHeader: boolean, rowIdx: number) => {
    state.ctx.font = `${isHeader ? '700' : 'normal'} ${fontSize}px ${FONT_FAMILY}`;
    const wrappedCells = cells.map((c, idx) =>
      wrapTextLines(state.ctx, c || '—', Math.max(24, colWidths[idx] - padX * 2))
    );
    const maxLines = Math.max(1, ...wrappedCells.map((l) => l.length));
    const rowH = maxLines * lineH + padY * 2;

    if (state.y + rowH > PAGE_H_PX - MARGIN_BOTTOM) {
      ensureSpace(state, rowH);
      if (!isHeader) {
        renderRow(normalized[0], true, 0);
      }
    }

    let x = MARGIN_X;
    cells.forEach((_, idx) => {
      const w = colWidths[idx];
      state.ctx.fillStyle = isHeader ? '#0f766e' : rowIdx % 2 === 1 ? '#f8fafc' : '#ffffff';
      state.ctx.fillRect(x, state.y, w, rowH);
      state.ctx.strokeStyle = isHeader ? '#0d9488' : '#cbd5e1';
      state.ctx.lineWidth = 1;
      state.ctx.strokeRect(x, state.y, w, rowH);

      state.ctx.font = `${isHeader ? '700' : 'normal'} ${fontSize}px ${FONT_FAMILY}`;
      state.ctx.fillStyle = isHeader ? '#ffffff' : '#1e293b';
      wrappedCells[idx].forEach((ln, li) => {
        state.ctx.fillText(ln, x + padX, state.y + padY + li * lineH);
      });
      x += w;
    });
    state.y += rowH;
  };

  ensureSpace(state, 90);
  normalized.forEach((row, idx) => renderRow(row, idx === 0, idx));
  state.y += 14;
}

function drawMarkdownContent(state: PdfCanvasState, markdown: string) {
  const lines = (markdown || '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // Code fence
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      const blockText = codeLines.join('\n') || ' ';
      state.ctx.font = `normal 16px ${MONO_FAMILY}`;
      const wrapped = codeLines.flatMap((cl) => wrapTextLines(state.ctx, cl || ' ', CONTENT_W - 28));
      const boxH = wrapped.length * 24 + 20;
      ensureSpace(state, Math.min(boxH, 240));
      drawRoundedRect(state.ctx, MARGIN_X, state.y, CONTENT_W, boxH, 8, '#f1f5f9', '#cbd5e1');
      let cy = state.y + 10;
      state.ctx.fillStyle = '#0f172a';
      for (const wl of wrapped) {
        if (cy + 24 > PAGE_H_PX - MARGIN_BOTTOM) {
          ensureSpace(state, 36);
          cy = state.y;
        }
        state.ctx.font = `normal 16px ${MONO_FAMILY}`;
        state.ctx.fillStyle = '#0f172a';
        state.ctx.fillText(wl, MARGIN_X + 14, cy);
        cy += 24;
      }
      state.y = cy + 16;
      void blockText;
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(trimmed)) {
      ensureSpace(state, 20);
      state.ctx.strokeStyle = '#cbd5e1';
      state.ctx.lineWidth = 1;
      state.ctx.beginPath();
      state.ctx.moveTo(MARGIN_X, state.y + 8);
      state.ctx.lineTo(PAGE_W_PX - MARGIN_X, state.y + 8);
      state.ctx.stroke();
      state.y += 20;
      i++;
      continue;
    }

    // Headings
    const hm = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (hm) {
      const level = hm[1].length;
      const sizes = [28, 25, 22, 20];
      const fSize = sizes[level - 1] ?? 20;
      state.y += 6;
      ensureSpace(state, fSize * 2);
      drawParagraph(state, hm[2], {
        fontSize: fSize,
        weight: '700',
        color: level <= 2 ? '#0f766e' : '#0f172a',
        marginBottom: 8,
      });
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
      const qText = quoteLines.join(' ');
      state.ctx.font = `normal 18px ${FONT_FAMILY}`;
      const wrapped = wrapTextLines(state.ctx, qText, CONTENT_W - 28);
      const h = wrapped.length * 26 + 16;
      ensureSpace(state, h);
      drawRoundedRect(state.ctx, MARGIN_X, state.y, CONTENT_W, h, 6, '#f0fdfa', '#99f6e4');
      state.ctx.fillStyle = '#0f766e';
      state.ctx.fillRect(MARGIN_X, state.y, 5, h);
      state.ctx.fillStyle = '#134e4a';
      wrapped.forEach((ln, idx) => {
        state.ctx.fillText(ln, MARGIN_X + 18, state.y + 8 + idx * 26);
      });
      state.y += h + 12;
      continue;
    }

    // Markdown Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\|?[\s:|-]+\|?$/.test(lines[i + 1].trim()) &&
      lines[i + 1].includes('-')
    ) {
      const rows: string[][] = [parseTableRow(trimmed)];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(parseTableRow(lines[i]));
        i++;
      }
      drawTable(state, rows);
      continue;
    }

    // Bullet list item
    const bm = /^(\s*)[-*•]\s+(.+)$/.exec(lines[i]);
    if (bm) {
      const indent = bm[1].length >= 2 ? 42 : 18;
      drawParagraph(state, bm[2], {
        fontSize: 19,
        indentX: indent,
        bulletPrefix: '•',
        marginBottom: 5,
      });
      i++;
      continue;
    }

    // Ordered list item
    const om = /^(\s*)(\d+)\.\s+(.+)$/.exec(lines[i]);
    if (om) {
      const indent = om[1].length >= 2 ? 42 : 18;
      drawParagraph(state, om[3], {
        fontSize: 19,
        indentX: indent,
        bulletPrefix: `${om[2]}.`,
        marginBottom: 5,
      });
      i++;
      continue;
    }

    // Plain paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('>') &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !/^---+$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    drawParagraph(state, paraLines.join(' '), {
      fontSize: 19,
      marginBottom: 10,
    });
  }
}

function buildPdfBytesFromJpegs(jpegPages: Uint8Array[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  const encoder = new TextEncoder();
  let bytePos = 0;

  const pushBytes = (b: Uint8Array) => {
    chunks.push(b);
    bytePos += b.length;
  };
  const pushText = (s: string) => pushBytes(encoder.encode(s));

  pushText('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  const n = jpegPages.length;
  const catalogId = 1;
  const pagesId = 2;
  const pageIds = jpegPages.map((_, i) => 3 + i * 3);
  const contentIds = jpegPages.map((_, i) => 4 + i * 3);
  const imgIds = jpegPages.map((_, i) => 5 + i * 3);
  const totalObjects = 2 + n * 3;

  const startObj = (id: number) => {
    offsets[id] = bytePos;
    pushText(`${id} 0 obj\n`);
  };

  startObj(catalogId);
  pushText(`<< /Type /Catalog /Pages ${pagesId} 0 R >>\nendobj\n`);

  startObj(pagesId);
  pushText(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${n} >>\nendobj\n`);

  for (let i = 0; i < n; i++) {
    const pId = pageIds[i];
    const cId = contentIds[i];
    const imId = imgIds[i];
    const jpg = jpegPages[i];

    startObj(pId);
    pushText(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 ${imId} 0 R >> >> /Contents ${cId} 0 R >>\nendobj\n`
    );

    const streamCmd = 'q\n595 0 0 842 0 0 cm\n/Im0 Do\nQ\n';
    startObj(cId);
    pushText(`<< /Length ${streamCmd.length} >>\nstream\n${streamCmd}endstream\nendobj\n`);

    startObj(imId);
    pushText(
      `<< /Type /XObject /Subtype /Image /Width ${PAGE_W_PX} /Height ${PAGE_H_PX} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`
    );
    pushBytes(jpg);
    pushText('\nendstream\nendobj\n');
  }

  const xrefOffset = bytePos;
  pushText(`xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= totalObjects; id++) {
    pushText(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  pushText(`trailer\n<< /Size ${totalObjects + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const merged = new Uint8Array(bytePos);
  let cursor = 0;
  for (const c of chunks) {
    merged.set(c, cursor);
    cursor += c.length;
  }
  return merged;
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const b64 = dataUrl.split(',')[1] || '';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export async function resolveShareUrl(conversationId?: string, overrideUrl?: string): Promise<string> {
  if (overrideUrl && overrideUrl.trim()) return overrideUrl.trim();
  const suffix = conversationId ? `/share/chat/${encodeURIComponent(conversationId)}` : '/';
  let origin = window.location.origin;
  try {
    if (/^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname)) {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 900);
      const res = await fetch('/api/network-origin', { signal: controller.signal });
      window.clearTimeout(timer);
      if (res.ok) {
        const data = (await res.json()) as { origin?: string };
        if (data.origin) origin = data.origin.replace(/\/+$/, '');
      }
    }
  } catch {
    // Fall back cleanly to current window origin
  }
  return `${origin}${suffix}`;
}

export async function generateShareQrDataUrl(conversationId?: string): Promise<{ shareUrl: string; qrDataUrl: string }> {
  const shareUrl = await resolveShareUrl(conversationId);
  const qrDataUrl = await QRCode.toDataURL(shareUrl, {
    errorCorrectionLevel: 'M',
    width: 280,
    margin: 2,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
  return { shareUrl, qrDataUrl };
}

function drawQrCodeOnCanvas(
  ctx: CanvasRenderingContext2D,
  url: string,
  x: number,
  y: number,
  boxSize: number
) {
  const qr = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const count = qr.modules.size;
  const pad = Math.max(6, Math.round(boxSize * 0.08));
  const inner = boxSize - pad * 2;
  const cell = inner / count;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x, y, boxSize, boxSize);
  ctx.fillStyle = '#0f172a';

  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.modules.get(r, c)) {
        const px = Math.floor(x + pad + c * cell);
        const py = Math.floor(y + pad + r * cell);
        const pw = Math.ceil(x + pad + (c + 1) * cell) - px;
        const ph = Math.ceil(y + pad + (r + 1) * cell) - py;
        ctx.fillRect(px, py, pw, ph);
      }
    }
  }
}

export async function downloadChatAsPdf(
  turns: ChatTurn[],
  title = 'F2 Lender Assistant Conversation',
  fileNameBase = 'f2-chat',
  options?: { conversationId?: string; shareUrl?: string }
): Promise<string> {
  if (!turns.length) return '';

  const shareUrl = await resolveShareUrl(options?.conversationId, options?.shareUrl);

  const first = createA4Page();
  const state: PdfCanvasState = {
    pages: [first.canvas],
    canvas: first.canvas,
    ctx: first.ctx,
    y: MARGIN_TOP,
  };

  // Header Banner on Page 1 with top-right Mobile QR Scanner badge
  const bannerH = 112;
  drawRoundedRect(state.ctx, MARGIN_X, state.y, CONTENT_W, bannerH, 12, '#0b2b27', '#0f766e');
  state.ctx.font = `700 26px ${FONT_FAMILY}`;
  state.ctx.fillStyle = '#ffffff';
  state.ctx.fillText('F2 Lender Assistant', MARGIN_X + 22, state.y + 18);

  state.ctx.font = `normal 17px ${FONT_FAMILY}`;
  state.ctx.fillStyle = '#99f6e4';
  const safeTitle = title.length > 64 ? `${title.slice(0, 61)}...` : title;
  state.ctx.fillText(`${safeTitle}  ·  ${turns.length} exchange(s)`, MARGIN_X + 22, state.y + 54);
  state.ctx.font = `normal 13px ${FONT_FAMILY}`;
  state.ctx.fillStyle = '#5eead4';
  state.ctx.fillText('Scan QR on right to open this report on mobile', MARGIN_X + 22, state.y + 82);

  try {
    const headerQrBox = 80;
    const qrX = MARGIN_X + CONTENT_W - headerQrBox - 16;
    const qrY = state.y + 10;
    drawRoundedRect(state.ctx, qrX - 4, qrY - 4, headerQrBox + 8, headerQrBox + 18, 8, '#ffffff', '#99f6e4');
    drawQrCodeOnCanvas(state.ctx, shareUrl, qrX, qrY, headerQrBox);
    state.ctx.font = `700 10px ${FONT_FAMILY}`;
    state.ctx.fillStyle = '#0f766e';
    const scanLbl = 'SCAN MOBILE';
    const scanW = state.ctx.measureText(scanLbl).width;
    state.ctx.fillText(scanLbl, qrX + (headerQrBox - scanW) / 2, qrY + headerQrBox + 1);
  } catch {
    // Non-fatal if QR module rendering is unavailable
  }
  state.y += bannerH + 24;

  // Render each Turn
  turns.forEach((t, idx) => {
    // Question card
    state.ctx.font = `600 19px ${FONT_FAMILY}`;
    const qLines = wrapTextLines(state.ctx, t.question, CONTENT_W - 36);
    const qBoxH = qLines.length * 28 + 46;
    ensureSpace(state, Math.min(qBoxH, 240));
    drawRoundedRect(state.ctx, MARGIN_X, state.y, CONTENT_W, qBoxH, 10, '#f0fdfa', '#5eead4');

    state.ctx.font = `700 14px ${FONT_FAMILY}`;
    state.ctx.fillStyle = '#0f766e';
    state.ctx.fillText(
      `PROMPT ${idx + 1}  ·  ${t.mode || 'Quick Ask'}  ·  ${t.time || ''}`,
      MARGIN_X + 18,
      state.y + 12
    );

    let qy = state.y + 36;
    state.ctx.font = `600 19px ${FONT_FAMILY}`;
    state.ctx.fillStyle = '#0f172a';
    for (const ql of qLines) {
      state.ctx.fillText(ql, MARGIN_X + 18, qy);
      qy += 28;
    }
    state.y += qBoxH + 16;

    // Assistant badge
    ensureSpace(state, 40);
    state.ctx.fillStyle = '#0f766e';
    state.ctx.fillRect(MARGIN_X, state.y + 2, 5, 22);
    state.ctx.font = `700 16px ${FONT_FAMILY}`;
    state.ctx.fillStyle = '#0f766e';
    state.ctx.fillText('F2 LENDER ASSISTANT', MARGIN_X + 14, state.y + 4);
    state.y += 34;

    drawMarkdownContent(state, t.answer);
    state.y += 16;
  });

  // Mobile QR Scanner Card on the closing page
  try {
    const cardH = 158;
    ensureSpace(state, cardH + 16);
    drawRoundedRect(state.ctx, MARGIN_X, state.y, CONTENT_W, cardH, 12, '#f8fafc', '#cbd5e1');

    const qrSize = 128;
    const qrX = MARGIN_X + 18;
    const qrY = state.y + 15;
    drawRoundedRect(state.ctx, qrX - 3, qrY - 3, qrSize + 6, qrSize + 6, 8, '#ffffff', '#e2e8f0');
    drawQrCodeOnCanvas(state.ctx, shareUrl, qrX, qrY, qrSize);

    const textX = qrX + qrSize + 24;
    const textMaxW = CONTENT_W - (qrSize + 64);
    state.ctx.font = `700 18px ${FONT_FAMILY}`;
    state.ctx.fillStyle = '#0f766e';
    state.ctx.fillText('Open & View on Mobile Device (QR Scanner)', textX, state.y + 20);

    state.ctx.font = `normal 15px ${FONT_FAMILY}`;
    state.ctx.fillStyle = '#334155';
    const descLines = wrapTextLines(
      state.ctx,
      'Point any mobile phone camera or QR scanner app at this code to open the full formatted chat report on your phone (same Wi-Fi / network).',
      textMaxW
    );
    let ty = state.y + 50;
    for (const dl of descLines) {
      state.ctx.fillText(dl, textX, ty);
      ty += 22;
    }

    state.ctx.font = `600 13px ${MONO_FAMILY}`;
    state.ctx.fillStyle = '#0369a1';
    const urlLines = wrapTextLines(state.ctx, shareUrl, textMaxW);
    ty += 6;
    for (const ul of urlLines.slice(0, 2)) {
      state.ctx.fillText(ul, textX, ty);
      ty += 18;
    }
    state.y += cardH + 16;
  } catch {
    // Non-fatal if QR card rendering fails
  }

  // Page Footers
  const totalPages = state.pages.length;
  const stamp = new Date().toLocaleString();
  state.pages.forEach((canvas, pIdx) => {
    const ctx = canvas.getContext('2d')!;
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(MARGIN_X, PAGE_H_PX - 56);
    ctx.lineTo(PAGE_W_PX - MARGIN_X, PAGE_H_PX - 56);
    ctx.stroke();

    ctx.font = `normal 14px ${FONT_FAMILY}`;
    ctx.fillStyle = '#64748b';
    ctx.fillText(`Generated ${stamp}  ·  F2 Lender Assistant`, MARGIN_X, PAGE_H_PX - 44);

    const pageStr = `Page ${pIdx + 1} of ${totalPages}`;
    const pw = ctx.measureText(pageStr).width;
    ctx.fillText(pageStr, PAGE_W_PX - MARGIN_X - pw, PAGE_H_PX - 44);
  });

  const jpegs = state.pages.map((c) => dataUrlToUint8Array(c.toDataURL('image/jpeg', 0.9)));
  const pdfBytes = buildPdfBytesFromJpegs(jpegs);
  const pdfArrayBuffer = pdfBytes.buffer.slice(
    pdfBytes.byteOffset,
    pdfBytes.byteOffset + pdfBytes.byteLength
  ) as ArrayBuffer;
  const blob = new Blob([pdfArrayBuffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = fileNameBase.replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '') || 'f2-chat';
  a.href = url;
  a.download = `${safeName}.pdf`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return shareUrl;
}
