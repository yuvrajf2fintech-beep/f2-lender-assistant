import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import {
  CHUNK_CHARS,
  FILE_TYPES,
  KB_DIGEST_CAP,
  UPLOAD_DIR,
  deleteKb,
  loadUploads,
  nowTimestamp,
  resolveInside,
  saveKb,
  saveUploads,
} from './storage.ts';
import {
  deletePointsBySourceId,
  deletePointsBySourceIds,
  discoverSources,
  embedText,
  upsertPoints,
  type VectorPoint,
} from './vectors.ts';
import { classifySourceCategory } from '../src/sourceCategory.ts';
import { clearWorkbookCache } from './kbAnalytics.ts';
import {
  deleteRawFilesFromSupabase,
  flushSupabaseSync,
  rawUploadObjectKey,
  uploadRawFileToSupabase,
} from './supabaseStorage.ts';
import type { SourceCategory } from '../src/types.ts';

type SectionRows = Array<[number, string]>;
type ExtractedSection = [string, SectionRows];

function toLines(text: string): SectionRows {
  const out: SectionRows = [];
  const split = (text || '').split(/\r?\n/);
  for (let i = 0; i < split.length; i++) {
    const trimmed = split[i].trim();
    if (trimmed) out.push([i + 1, trimmed]);
  }
  return out;
}

async function ocrImage(buffer: Buffer): Promise<string> {
  try {
    const { createWorker } = await import('tesseract.js');
    const worker = await createWorker('eng');
    try {
      const {
        data: { text },
      } = await worker.recognize(buffer);
      return (text || '').trim();
    } finally {
      await worker.terminate();
    }
  } catch (err) {
    throw new Error(
      `Image text recognition failed (${err instanceof Error ? err.message : String(err)}). Ensure the image is clear and readable.`
    );
  }
}

async function extractPdfText(buffer: Buffer): Promise<ExtractedSection[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true });
  const doc = await loadingTask.promise;
  const out: ExtractedSection[] = [];

  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    const linesMap = new Map<number, string[]>();
    for (const item of content.items) {
      if ('str' in item && item.str.trim()) {
        const y = Math.round(('transform' in item ? item.transform[5] : 0) / 4) * 4;
        const arr = linesMap.get(y) || [];
        arr.push(item.str);
        linesMap.set(y, arr);
      }
    }
    const orderedYs = Array.from(linesMap.keys()).sort((a, b) => b - a);
    const pageText = orderedYs.map((y) => (linesMap.get(y) || []).join(' ').trim()).filter(Boolean).join('\n');
    const rows = toLines(pageText);
    if (rows.length > 0) {
      out.push([`Page ${pageNum}`, rows]);
    }
  }
  return out;
}

export async function extractSections(name: string, buffer: Buffer): Promise<ExtractedSection[]> {
  const ext = (name.split('.').pop() || '').toLowerCase();

  if (['xlsx', 'xlsm', 'xls', 'csv'].includes(ext)) {
    const workbook = XLSX.read(buffer, { type: 'buffer', raw: false });
    const out: ExtractedSection[] = [];
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet) continue;
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
      const rows: SectionRows = [];
      for (let idx = 0; idx < matrix.length; idx++) {
        const rowArr = Array.isArray(matrix[idx]) ? matrix[idx] : [];
        const cells = rowArr.map((v) => String(v ?? '').trim());
        if (cells.some(Boolean)) {
          rows.push([idx + 1, cells.join(' | ')]);
        }
      }
      if (rows.length > 0) {
        out.push([ext === 'csv' && workbook.SheetNames.length === 1 ? 'CSV' : String(sheetName), rows]);
      }
    }
    return out;
  }

  if (ext === 'pdf') {
    return extractPdfText(buffer);
  }

  if (ext === 'docx') {
    const res = await mammoth.extractRawText({ buffer });
    const rows = toLines(res.value || '');
    return rows.length > 0 ? [['Document', rows]] : [];
  }

  if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
    const text = await ocrImage(buffer);
    const rows = toLines(text);
    return rows.length > 0 ? [['Image text', rows]] : [];
  }

  const text = buffer.toString('utf-8');
  const rows = toLines(text);
  return rows.length > 0 ? [['Text', rows]] : [];
}

interface ChunkData {
  sheet_name: string;
  start_row: number;
  end_row: number;
  text: string;
}

export function chunkSections(name: string, sections: ExtractedSection[]): ChunkData[] {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const isTable = ['xlsx', 'xlsm', 'xls', 'csv'].includes(ext);
  const rawChunks: Array<{ section: string; rows: SectionRows; header: string }> = [];

  for (const [section, rows] of sections) {
    const header = isTable && rows.length > 0 ? rows[0][1] : '';
    let current: SectionRows = [];
    let size = 0;

    for (const [n, text] of rows) {
      if (current.length > 0 && size + text.length > CHUNK_CHARS) {
        rawChunks.push({ section, rows: current, header });
        current = [];
        size = 0;
      }
      current.push([n, text]);
      size += text.length;
    }
    if (current.length > 0) {
      rawChunks.push({ section, rows: current, header });
    }
  }

  return rawChunks.map(({ section, rows, header }) => {
    let body = rows.map(([n, t]) => (isTable ? `Row ${n}: ${t}` : t)).join('\n');
    if (header && rows[0][1] !== header) {
      body = `Columns: ${header}\n${body}`;
    }
    return {
      sheet_name: section,
      start_row: rows[0][0],
      end_row: rows[rows.length - 1][0],
      text: body,
    };
  });
}

function deterministicUuidV5(input: string): string {
  const hash = crypto.createHash('sha1').update(input).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName || 'file');
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '');
  return cleaned || 'file';
}

export async function ingestFile(
  rawName: string,
  buffer: Buffer,
  requestedCategory?: SourceCategory | 'auto'
): Promise<{ sourceId: string; message: string; ready: boolean; alreadyExists?: boolean; category: SourceCategory }> {
  const name = sanitizeFilename(rawName);
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (!FILE_TYPES.includes(ext)) {
    throw new Error(`Unsupported file type ".${ext}". Supported: ${FILE_TYPES.join(', ')}`);
  }

  const explicitCategory =
    requestedCategory && requestedCategory !== 'auto' ? requestedCategory : undefined;
  const resolvedCategory = explicitCategory ?? classifySourceCategory(name);

  const digest = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
  const sid = `upload:${digest}`;
  const index = loadUploads();
  if (index[sid]) {
    const targetCat = explicitCategory ?? (index[sid].category === 'other' && resolvedCategory !== 'other' ? resolvedCategory : undefined);
    if (targetCat && index[sid].category !== targetCat) {
      index[sid].category = targetCat;
      saveUploads(index);
      await flushSupabaseSync();
      return {
        sourceId: sid,
        message: `${index[sid].name} already stored (updated category).`,
        ready: true,
        alreadyExists: true,
        category: targetCat,
      };
    }
    return {
      sourceId: sid,
      message: `${index[sid].name} is already stored.`,
      ready: true,
      alreadyExists: true,
      category: index[sid].category ?? resolvedCategory,
    };
  }

  const sections = await extractSections(name, buffer);
  const chunks = chunkSections(name, sections);
  if (chunks.length === 0) {
    throw new Error('No readable text found. For photos, use a sharp, well-lit, straight shot.');
  }

  const folder = resolveInside(UPLOAD_DIR, path.join(UPLOAD_DIR, digest));
  if (!folder) throw new Error('Invalid upload directory path.');
  fs.mkdirSync(folder, { recursive: true });

  const filePath = resolveInside(folder, path.join(folder, name));
  if (!filePath) throw new Error('Invalid file path.');
  fs.writeFileSync(filePath, buffer);

  const points: VectorPoint[] = chunks.map((c, idx) => ({
    id: deterministicUuidV5(`${sid}/${idx}`),
    vector: embedText(`${name} ${c.sheet_name}\n${c.text}`),
    payload: {
      source_id: sid,
      file_name: name,
      file_path: filePath,
      ...c,
    },
  }));
  upsertPoints(points);

  const sheets: Record<string, { digest: string; chunks: number; failed_batches: number[] }> = {};
  for (const c of chunks) {
    if (!sheets[c.sheet_name]) {
      sheets[c.sheet_name] = { digest: '', chunks: 0, failed_batches: [] };
    }
    sheets[c.sheet_name].digest += `${c.text}\n`;
    sheets[c.sheet_name].chunks += 1;
  }

  const whole = Object.entries(sheets)
    .map(([n, v]) => `[Sheet: ${n}]\n${v.digest}`)
    .join('\n\n');
  const ready = whole.length <= KB_DIGEST_CAP;

  if (ready) {
    saveKb(sid, {
      source_id: sid,
      file_name: name,
      file_path: filePath,
      model: 'raw text',
      built_at: nowTimestamp(),
      complete: true,
      wb_is_concat: true,
      workbook_digest: whole,
      sheets,
    });
  }

  const remotePath = await uploadRawFileToSupabase(digest, name, buffer);

  index[sid] = {
    name,
    path: filePath,
    ...(remotePath ? { remote_path: remotePath } : {}),
    category: resolvedCategory,
    added: nowTimestamp(),
    chunks: chunks.length,
  };
  saveUploads(index);
  clearWorkbookCache();
  await flushSupabaseSync();

  const note = ready ? 'ready for Quick Ask' : 'large file: build it on the Knowledge Base page to use Quick Ask';
  return {
    sourceId: sid,
    message: `${name} stored (${note}).`,
    ready,
    category: resolvedCategory,
  };
}

export async function deleteUploadsPermanent(sourceIds: string[]): Promise<string[]> {
  const uniqueIds = Array.from(new Set(sourceIds.filter((s) => typeof s === 'string' && s.trim())));
  if (!uniqueIds.length) return [];

  const index = loadUploads();
  const remoteKeysToDelete: string[] = [];
  for (const sid of uniqueIds) {
    const info = index[sid];
    if (info) {
      const digest = sid.startsWith('upload:') ? sid.slice('upload:'.length) : path.basename(path.dirname(info.path));
      if (info.remote_path) {
        remoteKeysToDelete.push(info.remote_path);
      } else if (digest && info.name) {
        remoteKeysToDelete.push(rawUploadObjectKey(digest, info.name));
      }
      delete index[sid];
      const folder = resolveInside(UPLOAD_DIR, path.dirname(info.path));
      if (folder && folder !== path.resolve(UPLOAD_DIR)) {
        fs.rmSync(folder, { recursive: true, force: true });
      }
    } else if (sid.startsWith('upload:')) {
      const digest = sid.slice('upload:'.length);
      const folder = resolveInside(UPLOAD_DIR, path.join(UPLOAD_DIR, digest));
      if (folder && folder !== path.resolve(UPLOAD_DIR) && fs.existsSync(folder)) {
        try {
          for (const f of fs.readdirSync(folder)) {
            remoteKeysToDelete.push(rawUploadObjectKey(digest, f));
          }
        } catch {
          // ignore
        }
        fs.rmSync(folder, { recursive: true, force: true });
      }
    }
    deleteKb(sid);
  }

  deletePointsBySourceIds(uniqueIds);
  saveUploads(index);
  clearWorkbookCache();
  try {
    await deleteRawFilesFromSupabase(remoteKeysToDelete);
  } catch (err) {
    console.warn('[supabase] Could not delete raw files:', err instanceof Error ? err.message : String(err));
  }
  await flushSupabaseSync();
  return uniqueIds;
}

export async function deleteUploadsByCategory(category: SourceCategory): Promise<string[]> {
  const index = loadUploads();
  const sources = discoverSources();
  const targetIds = new Set<string>();

  for (const s of sources) {
    const cat = s.category ?? classifySourceCategory(s.file_name);
    if (cat === category) targetIds.add(s.source_id);
  }
  for (const [sid, info] of Object.entries(index)) {
    const cat = info.category ?? classifySourceCategory(info.name);
    if (cat === category) targetIds.add(sid);
  }

  return deleteUploadsPermanent(Array.from(targetIds));
}

export async function deleteUpload(sourceId: string): Promise<boolean> {
  const deleted = await deleteUploadsPermanent([sourceId]);
  return deleted.length > 0;
}
