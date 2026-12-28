import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { Conversation, KnowledgeBaseData, PublicSettings, SourceCategory, TurnMeta } from '../src/types.ts';
import {
  queueChatsUpload,
  queueKbDigestDelete,
  queueKbDigestUpload,
  queueUploadsIndexUpload,
} from './supabaseStorage.ts';

export const COLLECTION_NAME = 'excel_knowledge';
export const VECTOR_DIRECTORY = path.resolve(process.cwd(), 'qdrant_storage');
export const VECTORS_FILE = path.join(VECTOR_DIRECTORY, 'vectors.json');
export const CACHE_DIR = path.resolve(process.cwd(), '.map_cache');
export const KB_DIR = path.resolve(process.cwd(), 'knowledge_base');
export const CHAT_FILE = path.resolve(process.cwd(), 'chat_memory.json');
export const CHATS_FILE = path.resolve(process.cwd(), 'chats.json');
export const SETTINGS_FILE = path.resolve(process.cwd(), 'settings.json');
export const UPLOAD_DIR = path.resolve(process.cwd(), 'uploaded_files');

export const KB_DIGEST_CAP = 24_000;
export const KB_PROMPT_VERSION = 'kb-v2';
export const BASE_URL = 'https://integrate.api.nvidia.com/v1';
export const FILE_TYPES = ['xlsx', 'xlsm', 'xls', 'csv', 'pdf', 'docx', 'txt', 'md', 'json', 'png', 'jpg', 'jpeg', 'webp'];
export const CHUNK_CHARS = 1500;
export const GENERIC_QUESTION =
  'Create a comprehensive knowledge digest of this Excel data: the purpose of the sheet, ' +
  'its columns/fields, the entities involved, totals and key figures, date ranges, ' +
  'notable patterns, anomalies and discrepancies. Preserve exact numbers, identifiers ' +
  'and Excel row references so later questions can be answered from this digest.';

export function ensureDirs() {
  for (const dir of [CACHE_DIR, KB_DIR, VECTOR_DIRECTORY, UPLOAD_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

ensureDirs();

export function nowTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function makeTitle(text: string, limit = 60): string {
  const t = (text || '').trim().split(/\s+/).join(' ');
  return t.length <= limit ? t : t.slice(0, limit - 1).trimEnd() + '…';
}

export function atomicWriteJson(filePath: string, data: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, filePath);
}

export function safeReadJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function resolveInside(baseDir: string, targetPath: string): string | null {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget === resolvedBase || resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return resolvedTarget;
  }
  return null;
}

export function resolveUploadFilePath(rawPath: string, sourceId?: string, fileName?: string): string {
  const candidate = (rawPath || '').trim();
  if (candidate && fs.existsSync(candidate)) {
    return candidate;
  }
  const normalized = candidate.replace(/\\/g, '/');
  const match = normalized.match(/\/uploaded_files\/([^/]+)\/([^/]+)$/i);
  if (match) {
    const fallback = resolveInside(UPLOAD_DIR, path.join(UPLOAD_DIR, match[1], match[2]));
    if (fallback && fs.existsSync(fallback)) return fallback;
  }
  const folder = (sourceId || '').replace(/^upload:/i, '').trim();
  const baseName = fileName ? path.basename(fileName) : candidate ? path.basename(normalized) : '';
  if (folder && baseName) {
    const fallback = resolveInside(UPLOAD_DIR, path.join(UPLOAD_DIR, folder, baseName));
    if (fallback && fs.existsSync(fallback)) return fallback;
  }
  return candidate;
}

export interface RawSettings {
  api_key: string;
  remember_key: boolean;
  model: string;
  memory_enabled: boolean;
  rewrite_followups: boolean;
  memory_turns: number;
  memory_chars: number;
  memory_answer_chars: number;
  max_workers: number;
  max_context_chars: number;
  map_tokens: number;
  reduce_tokens: number;
  final_tokens: number;
  top_k: number;
  quick_k: number;
  page_size: number;
  timeout: number;
  retries: number;
  rpm: number;
  kb_model: string;
  kb_workers: number;
  kb_batch: number;
  kb_tokens: number;
}

export const DEFAULT_SETTINGS: RawSettings = {
  api_key: '',
  remember_key: false,
  model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  memory_enabled: true,
  rewrite_followups: true,
  memory_turns: 6,
  memory_chars: 12_000,
  memory_answer_chars: 3_000,
  max_workers: 8,
  max_context_chars: 200_000,
  map_tokens: 4096,
  reduce_tokens: 4096,
  final_tokens: 8192,
  top_k: 4000,
  quick_k: 100,
  page_size: 2000,
  timeout: 600,
  retries: 5,
  rpm: 30,
  kb_model: '',
  kb_workers: 8,
  kb_batch: 60_000,
  kb_tokens: 1200,
};

let sessionApiKey = '';

export interface EffectiveConfig {
  api_key: string;
  model: string;
  max_workers: number;
  max_context_chars: number;
  map_max_tokens: number;
  reduce_max_tokens: number;
  final_max_tokens: number;
  semantic_top_k: number;
  quick_top_k: number;
  rpm_limit: number;
  kb_model: string;
  kb_workers: number;
  kb_batch_chars: number;
  kb_map_tokens: number;
  scroll_page_size: number;
  api_timeout: number;
  max_retries: number;
  memory_enabled: boolean;
  memory_turns: number;
  memory_chars: number;
  memory_answer_chars: number;
  rewrite_followups: boolean;
}

export function loadRawSettings(): RawSettings {
  const saved = safeReadJson<Partial<RawSettings>>(SETTINGS_FILE, {});
  const merged = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof RawSettings)[]) {
    if (saved[key] !== undefined && saved[key] !== null) {
      const defVal = DEFAULT_SETTINGS[key];
      if (typeof defVal === 'boolean') {
        (merged[key] as boolean) = Boolean(saved[key]);
      } else if (typeof defVal === 'number') {
        const n = Number(saved[key]);
        if (!Number.isNaN(n)) (merged[key] as number) = n;
      } else {
        (merged[key] as string) = String(saved[key]);
      }
    }
  }
  if (merged.model === 'nvidia/nemotron-3-ultra-550b-a55b') {
    merged.model = DEFAULT_SETTINGS.model;
  }
  return merged;
}

export function saveRawSettings(update: Partial<RawSettings> & { api_key?: string }) {
  const current = loadRawSettings();
  const next: RawSettings = { ...current };

  const clampNum = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  };

  if (typeof update.remember_key === 'boolean') next.remember_key = update.remember_key;
  if (typeof update.model === 'string') next.model = update.model.trim() || DEFAULT_SETTINGS.model;
  if (typeof update.memory_enabled === 'boolean') next.memory_enabled = update.memory_enabled;
  if (typeof update.rewrite_followups === 'boolean') next.rewrite_followups = update.rewrite_followups;
  if (update.memory_turns !== undefined) next.memory_turns = clampNum(update.memory_turns, 1, 50, current.memory_turns);
  if (update.memory_chars !== undefined) next.memory_chars = clampNum(update.memory_chars, 2000, 200000, current.memory_chars);
  if (update.memory_answer_chars !== undefined) next.memory_answer_chars = clampNum(update.memory_answer_chars, 500, 20000, current.memory_answer_chars);
  if (update.max_workers !== undefined) next.max_workers = clampNum(update.max_workers, 1, 64, current.max_workers);
  if (update.max_context_chars !== undefined) next.max_context_chars = clampNum(update.max_context_chars, 10000, 2000000, current.max_context_chars);
  if (update.map_tokens !== undefined) next.map_tokens = clampNum(update.map_tokens, 256, 32768, current.map_tokens);
  if (update.reduce_tokens !== undefined) next.reduce_tokens = clampNum(update.reduce_tokens, 256, 32768, current.reduce_tokens);
  if (update.final_tokens !== undefined) next.final_tokens = clampNum(update.final_tokens, 256, 65536, current.final_tokens);
  if (update.top_k !== undefined) next.top_k = clampNum(update.top_k, 0, 1000000, current.top_k);
  if (update.quick_k !== undefined) next.quick_k = clampNum(update.quick_k, 0, 5000, current.quick_k);
  if (update.page_size !== undefined) next.page_size = clampNum(update.page_size, 100, 20000, current.page_size);
  if (update.timeout !== undefined) next.timeout = clampNum(update.timeout, 30, 3600, current.timeout);
  if (update.retries !== undefined) next.retries = clampNum(update.retries, 1, 10, current.retries);
  if (update.rpm !== undefined) next.rpm = clampNum(update.rpm, 0, 5000, current.rpm);
  if (typeof update.kb_model === 'string') next.kb_model = update.kb_model.trim();
  if (update.kb_workers !== undefined) next.kb_workers = clampNum(update.kb_workers, 1, 128, current.kb_workers);
  if (update.kb_batch !== undefined) next.kb_batch = clampNum(update.kb_batch, 10000, 400000, current.kb_batch);
  if (update.kb_tokens !== undefined) next.kb_tokens = clampNum(update.kb_tokens, 256, 8192, current.kb_tokens);

  if (typeof update.api_key === 'string') {
    const trimmed = update.api_key.trim();
    if (trimmed) {
      sessionApiKey = trimmed;
      next.api_key = next.remember_key ? trimmed : '';
    } else if (update.api_key === '') {
      // Explicit clear only if caller passed clear signal or empty when remember_key disabled
      if (!next.remember_key) next.api_key = '';
    }
  } else if (!next.remember_key) {
    next.api_key = '';
  }

  atomicWriteJson(SETTINGS_FILE, next);
  return next;
}

export function clearSessionOrSavedKey() {
  sessionApiKey = '';
  const current = loadRawSettings();
  current.api_key = '';
  atomicWriteJson(SETTINGS_FILE, current);
}

export function getEnvApiKey(): string {
  return (process.env.NVIDIA_API_KEY || '').trim();
}

export function getEffectiveApiKey(raw?: RawSettings): { key: string; source: 'env' | 'saved' | 'session' | 'none' } {
  const s = raw || loadRawSettings();
  if (sessionApiKey) return { key: sessionApiKey, source: 'session' };
  if (s.api_key && s.api_key.trim()) return { key: s.api_key.trim(), source: 'saved' };
  const envKey = getEnvApiKey();
  if (envKey) return { key: envKey, source: 'env' };
  return { key: '', source: 'none' };
}

function maskKey(k: string): string {
  if (!k) return '';
  if (k.length <= 10) return '••••••';
  return `${k.slice(0, 6)}••••${k.slice(-4)}`;
}

export function getPublicSettings(): PublicSettings {
  const raw = loadRawSettings();
  const { key, source } = getEffectiveApiKey(raw);
  return {
    hasApiKey: Boolean(key),
    apiKeySource: source,
    apiKeyMasked: maskKey(key),
    remember_key: raw.remember_key,
    model: raw.model,
    memory_enabled: raw.memory_enabled,
    rewrite_followups: raw.rewrite_followups,
    memory_turns: raw.memory_turns,
    memory_chars: raw.memory_chars,
    memory_answer_chars: raw.memory_answer_chars,
    max_workers: raw.max_workers,
    max_context_chars: raw.max_context_chars,
    map_tokens: raw.map_tokens,
    reduce_tokens: raw.reduce_tokens,
    final_tokens: raw.final_tokens,
    top_k: raw.top_k,
    quick_k: raw.quick_k,
    page_size: raw.page_size,
    timeout: raw.timeout,
    retries: raw.retries,
    rpm: raw.rpm,
    kb_model: raw.kb_model,
    kb_workers: raw.kb_workers,
    kb_batch: raw.kb_batch,
    kb_tokens: raw.kb_tokens,
  };
}

export function makeCfg(): EffectiveConfig {
  const d = loadRawSettings();
  const { key } = getEffectiveApiKey(d);
  return {
    api_key: key,
    model: d.model.trim(),
    max_workers: d.max_workers,
    max_context_chars: d.max_context_chars,
    map_max_tokens: d.map_tokens,
    reduce_max_tokens: d.reduce_tokens,
    final_max_tokens: d.final_tokens,
    semantic_top_k: d.top_k,
    quick_top_k: d.quick_k,
    rpm_limit: d.rpm,
    kb_model: d.kb_model.trim(),
    kb_workers: d.kb_workers,
    kb_batch_chars: d.kb_batch,
    kb_map_tokens: d.kb_tokens,
    scroll_page_size: d.page_size,
    api_timeout: d.timeout,
    max_retries: d.retries,
    memory_enabled: d.memory_enabled,
    memory_turns: d.memory_turns,
    memory_chars: d.memory_chars,
    memory_answer_chars: d.memory_answer_chars,
    rewrite_followups: d.rewrite_followups,
  };
}

// =====================================================
// KNOWLEDGE BASE FILES
// =====================================================

export function kbFile(sourceId: string): string {
  const hash = crypto.createHash('sha1').update(sourceId).digest('hex');
  return path.join(KB_DIR, `${hash}.json`);
}

export function loadKb(sourceId: string): KnowledgeBaseData | null {
  const p = kbFile(sourceId);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as KnowledgeBaseData;
  } catch {
    return null;
  }
}

export function saveKb(sourceId: string, data: KnowledgeBaseData) {
  atomicWriteJson(kbFile(sourceId), data);
  queueKbDigestUpload(sourceId, data);
}

export function deleteKb(sourceId: string) {
  const p = kbFile(sourceId);
  if (fs.existsSync(p)) fs.unlinkSync(p);
  queueKbDigestDelete(sourceId);
}

// =====================================================
// UPLOADS INDEX
// =====================================================

export interface UploadRecord {
  name: string;
  path: string;
  remote_path?: string;
  category?: SourceCategory;
  added: string;
  chunks: number;
}

export function loadUploads(): Record<string, UploadRecord> {
  const raw = safeReadJson<Record<string, UploadRecord>>(path.join(UPLOAD_DIR, 'index.json'), {});
  const out: Record<string, UploadRecord> = {};
  for (const [sid, rec] of Object.entries(raw)) {
    out[sid] = {
      ...rec,
      path: resolveUploadFilePath(rec.path, sid, rec.name),
    };
  }
  return out;
}

export function saveUploads(index: Record<string, UploadRecord>) {
  atomicWriteJson(path.join(UPLOAD_DIR, 'index.json'), index);
  queueUploadsIndexUpload(index);
}

// =====================================================
// CONVERSATIONS STORE
// =====================================================

function stripTurn(t: {
  question: string;
  standalone: string;
  answer: string;
  mode: string;
  meta: TurnMeta;
  time: string;
  scope?: unknown;
}) {
  const cleanMeta: TurnMeta = {};
  if (t.meta) {
    for (const [k, v] of Object.entries(t.meta)) {
      if (k !== 'batch_results') {
        (cleanMeta as Record<string, unknown>)[k] = v;
      }
    }
  }
  return { ...t, meta: cleanMeta };
}

export function loadConversations(): Conversation[] {
  if (fs.existsSync(CHATS_FILE)) {
    const data = safeReadJson<{ conversations?: Conversation[] }>(CHATS_FILE, { conversations: [] });
    return (data.conversations || []).filter((c) => Array.isArray(c.turns) && c.turns.length > 0);
  }
  if (fs.existsSync(CHAT_FILE)) {
    const old = safeReadJson<{ chat?: Conversation['turns']; summary?: string; summarized_count?: number }>(CHAT_FILE, {});
    const turns = old.chat || [];
    if (turns.length > 0) {
      const conv: Conversation = {
        id: crypto.randomUUID().replace(/-/g, '').slice(0, 12),
        title: makeTitle(turns[0]?.question || ''),
        created: turns[0]?.time || nowTimestamp(),
        updated: turns[turns.length - 1]?.time || nowTimestamp(),
        turns,
        summary: old.summary || '',
        summarized_count: old.summarized_count || 0,
      };
      saveConversations([conv]);
      return [conv];
    }
  }
  return [];
}

export function saveConversations(convs: Conversation[]) {
  const nonEmpty = convs
    .filter((c) => c.turns && c.turns.length > 0)
    .map((c) => ({
      ...c,
      turns: c.turns.map((t) => stripTurn(t) as Conversation['turns'][number]),
    }));
  const payload = { conversations: nonEmpty };
  atomicWriteJson(CHATS_FILE, payload);
  queueChatsUpload(payload);
}

export function clearMapCache(): number {
  let removed = 0;
  if (!fs.existsSync(CACHE_DIR)) return 0;
  for (const f of fs.readdirSync(CACHE_DIR)) {
    if (f.endsWith('.json')) {
      fs.unlinkSync(path.join(CACHE_DIR, f));
      removed++;
    }
  }
  return removed;
}
