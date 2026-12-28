import fs from 'fs';
import { VECTORS_FILE, atomicWriteJson, loadKb, loadUploads, resolveUploadFilePath } from './storage.ts';
import { queueVectorsUpload } from './supabaseStorage.ts';
import { CATEGORY_LABELS, classifySourceCategory, resolveSourceCategory, sortSourcesByCategory } from '../src/sourceCategory.ts';
import type { SourceCategory, SourceInfo } from '../src/types.ts';

export interface VectorPayload {
  source_id: string;
  file_name: string;
  file_path: string;
  sheet_name: string;
  start_row: number;
  end_row: number;
  text: string;
}

export interface VectorPoint {
  id: string;
  vector: number[];
  payload: VectorPayload;
  score?: number;
}

const DIM = 384;

function fnv1a(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function embedText(text: string): number[] {
  const vec = new Float64Array(DIM);
  const clean = (text || '').toLowerCase();
  const tokens = clean.match(/[a-z0-9]+/g) || [];

  const addFeature = (feat: string, weight: number) => {
    const h = fnv1a(feat);
    const idx = h % DIM;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    addFeature(`w:${tok}`, 1.2);
    if (i + 1 < tokens.length) {
      addFeature(`b:${tok}_${tokens[i + 1]}`, 0.9);
    }
    if (tok.length >= 4) {
      for (let j = 0; j <= tok.length - 3; j++) {
        addFeature(`c:${tok.slice(j, j + 3)}`, 0.35);
      }
    }
  }

  let norm = 0;
  for (let i = 0; i < DIM; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  const out = new Array<number>(DIM);
  for (let i = 0; i < DIM; i++) out[i] = Number((vec[i] / norm).toFixed(6));
  return out;
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) s += a[i] * b[i];
  return s;
}

let cachedPoints: VectorPoint[] | null = null;
let cachedMtimeMs: number | null = null;

export function invalidateVectorCache() {
  cachedPoints = null;
  cachedMtimeMs = null;
}

function loadStore(): VectorPoint[] {
  try {
    if (!fs.existsSync(VECTORS_FILE)) {
      cachedPoints = [];
      cachedMtimeMs = null;
      return cachedPoints;
    }
    const stat = fs.statSync(VECTORS_FILE);
    if (cachedPoints !== null && cachedMtimeMs === stat.mtimeMs) {
      return cachedPoints;
    }
    const parsed = JSON.parse(fs.readFileSync(VECTORS_FILE, 'utf-8')) as VectorPoint[];
    cachedPoints = Array.isArray(parsed) ? parsed : [];
    cachedMtimeMs = stat.mtimeMs;
  } catch {
    cachedPoints = [];
    cachedMtimeMs = null;
  }
  return cachedPoints;
}

function persistStore(points: VectorPoint[]) {
  cachedPoints = points;
  atomicWriteJson(VECTORS_FILE, points);
  try {
    cachedMtimeMs = fs.existsSync(VECTORS_FILE) ? fs.statSync(VECTORS_FILE).mtimeMs : null;
  } catch {
    cachedMtimeMs = null;
  }
  queueVectorsUpload(points);
}

export function getTotalVectors(): number {
  return loadStore().length;
}

export function upsertPoints(newPoints: VectorPoint[]) {
  const existing = loadStore();
  const byId = new Map<string, VectorPoint>();
  for (const p of existing) byId.set(p.id, p);
  for (const p of newPoints) byId.set(p.id, p);
  persistStore(Array.from(byId.values()));
}

export function deletePointsBySourceId(sourceId: string) {
  deletePointsBySourceIds([sourceId]);
}

export function deletePointsBySourceIds(sourceIds: string[]) {
  if (!sourceIds.length) return;
  const target = new Set(sourceIds);
  const existing = loadStore();
  const filtered = existing.filter((p) => !target.has(p.payload?.source_id));
  if (filtered.length !== existing.length) {
    persistStore(filtered);
  }
}

export function scrollAllRecords(filter?: { source_id?: string; source_ids?: string[]; sheet_name?: string; sheet_names?: string[] }): VectorPoint[] {
  const all = loadStore();
  if (!filter) return all;
  return all.filter((p) => {
    const d = p.payload;
    if (!d) return false;
    if (filter.source_id && d.source_id !== filter.source_id) return false;
    if (filter.source_ids && !filter.source_ids.includes(d.source_id)) return false;
    if (filter.sheet_name && d.sheet_name !== filter.sheet_name) return false;
    if (filter.sheet_names && !filter.sheet_names.includes(d.sheet_name)) return false;
    return true;
  });
}

export function retrieveSemanticData(topK: number, question: string, sourceIds?: string[]): { points: Array<VectorPoint & { score: number }>; total: number } {
  const all = loadStore();
  const total = all.length;
  const qVec = embedText(question);
  const candidates = sourceIds && sourceIds.length > 0
    ? all.filter((p) => sourceIds.includes(p.payload?.source_id))
    : all;

  const scored = candidates.map((p) => ({
    ...p,
    score: dot(qVec, p.vector),
  }));
  scored.sort((a, b) => b.score - a.score);
  const limit = topK === 0 ? scored.length : Math.min(topK, scored.length);
  return { points: scored.slice(0, limit), total };
}

export function discoverSources(): SourceInfo[] {
  const records = loadStore();
  const map = new Map<string, {
    source_id: string;
    file_name: string;
    file_path: string;
    sheet_chunks: Record<string, number>;
    chunks: number;
  }>();

  for (const p of records) {
    const d = p.payload;
    if (!d?.source_id) continue;
    let entry = map.get(d.source_id);
    if (!entry) {
      entry = {
        source_id: d.source_id,
        file_name: d.file_name,
        file_path: d.file_path,
        sheet_chunks: {},
        chunks: 0,
      };
      map.set(d.source_id, entry);
    }
    if (d.sheet_name) {
      entry.sheet_chunks[d.sheet_name] = (entry.sheet_chunks[d.sheet_name] || 0) + 1;
    }
    entry.chunks += 1;
  }

  const out = Array.from(map.values()).sort((a, b) => {
    const cmp = (a.file_name || '').toLowerCase().localeCompare((b.file_name || '').toLowerCase());
    return cmp !== 0 ? cmp : a.source_id.localeCompare(b.source_id);
  });

  const uploads = loadUploads();

  return out.map((s) => {
    const kb = loadKb(s.source_id);
    let status: SourceInfo['kb_status'] = 'Not built';
    if (kb) {
      if (!kb.complete) {
        status = 'Incomplete';
      } else {
        const stored: Record<string, number> = {};
        for (const [sheetName, v] of Object.entries(kb.sheets || {})) {
          stored[sheetName] = v.chunks;
        }
        const aKeys = Object.keys(stored).sort();
        const bKeys = Object.keys(s.sheet_chunks).sort();
        const same = aKeys.length === bKeys.length && aKeys.every((k, i) => k === bKeys[i] && stored[k] === s.sheet_chunks[k]);
        status = same ? 'Ready' : 'Stale (data changed)';
      }
    }
    return {
      ...s,
      file_path: resolveUploadFilePath(s.file_path, s.source_id, s.file_name),
      category: resolveSourceCategory({ file_name: s.file_name, category: uploads[s.source_id]?.category }),
      sheets: Object.keys(s.sheet_chunks).sort(),
      kb_status: status,
      built_at: kb?.built_at || null,
    };
  });
}

export function retrieveCompleteRecords(sourceId: string, sheetName?: string | null): VectorPoint[] {
  return scrollAllRecords({
    source_id: sourceId,
    sheet_name: sheetName || undefined,
  });
}

export function formatCompleteKbManifest(sources: SourceInfo[]): string {
  if (!sources.length) return 'Knowledge Base is empty (0 indexed workbooks).';
  const sorted = sortSourcesByCategory(sources);
  const groups: Record<SourceCategory, SourceInfo[]> = { policy: [], avg_rates: [], mis: [], cam: [], other: [] };
  for (const s of sorted) {
    groups[s.category ?? classifySourceCategory(s.file_name)].push(s);
  }

  const lines: string[] = [
    `Total Indexed Workbooks: ${sorted.length} (Policies: ${groups.policy.length}, Avg Bank Interest Rates: ${groups.avg_rates.length}, MIS Files: ${groups.mis.length}, CAM: ${groups.cam.length}${groups.other.length ? `, Other: ${groups.other.length}` : ''})`,
  ];

  const order: SourceCategory[] = ['policy', 'avg_rates', 'mis', 'cam', 'other'];
  for (const cat of order) {
    const items = groups[cat];
    if (!items.length) continue;
    lines.push(`\n### ${CATEGORY_LABELS[cat]} (${items.length} file(s))`);
    for (const s of items) {
      const sheetsStr = s.sheets.length > 0 ? s.sheets.join(', ') : '—';
      lines.push(`- ${s.file_name} | Sheets: [${sheetsStr}] | Chunks: ${s.chunks} | Digest: ${s.kb_status}`);
    }
  }
  return lines.join('\n');
}
