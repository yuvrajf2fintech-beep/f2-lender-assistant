export interface Env {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_SECRET_KEY?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  SUPABASE_ANON_KEY?: string;
  SUPABASE_KEY?: string;
  SUPABASE_KB_BUCKET?: string;
  SUPABASE_CHATS_BUCKET?: string;
  NVIDIA_API_KEY?: string;
}

export interface PagesContext<E = Env> {
  request: Request;
  env: E;
  params: Record<string, string | string[] | undefined>;
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  next(): Promise<Response>;
}

export interface SbConfig {
  url: string;
  key: string;
  kbBucket: string;
  chatsBucket: string;
  enabled: boolean;
}

export const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
export const DEFAULT_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';

export function getSbConfig(env: Env): SbConfig {
  const url = (env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (
    env.SUPABASE_SERVICE_ROLE_KEY ||
    env.SUPABASE_SECRET_KEY ||
    env.SUPABASE_PUBLISHABLE_KEY ||
    env.SUPABASE_ANON_KEY ||
    env.SUPABASE_KEY ||
    ''
  ).trim();
  const kbBucket = (env.SUPABASE_KB_BUCKET || 'knowledge-base').trim();
  const chatsBucket = (env.SUPABASE_CHATS_BUCKET || 'chats').trim();
  return { url, key, kbBucket, chatsBucket, enabled: Boolean(url && key) };
}

export function sbHeaders(key: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { apikey: key, ...(extra || {}) };
  if (!key.startsWith('sb_')) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

export function encodeObjectPath(objectPath: string): string {
  return objectPath
    .replace(/^\/+/, '')
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
}

export function nowTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export function makeTitle(text: string, limit = 60): string {
  const t = (text || '').trim().split(/\s+/).join(' ');
  return t.length <= limit ? t : t.slice(0, limit - 1).trimEnd() + '…';
}

export function sanitizeFilename(rawName: string): string {
  const parts = (rawName || 'file').replace(/\\/g, '/').split('/');
  const base = parts[parts.length - 1] || 'file';
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '');
  return cleaned || 'file';
}

export function sanitizeStorageSegment(name: string): string {
  const base = sanitizeFilename(name);
  const dotIdx = base.lastIndexOf('.');
  const ext = dotIdx > 0 ? base.slice(dotIdx).replace(/[^a-zA-Z0-9.]/g, '') : '';
  const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const safeStem = stem.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 120);
  return `${safeStem || 'file'}${ext}`;
}

export function guessContentType(fileName: string): string {
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  const map: Record<string, string> = {
    json: 'application/json; charset=utf-8',
    txt: 'text/plain; charset=utf-8',
    md: 'text/markdown; charset=utf-8',
    csv: 'text/csv; charset=utf-8',
    pdf: 'application/pdf',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
    xls: 'application/vnd.ms-excel',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gz: 'application/gzip',
  };
  return map[ext] || 'application/octet-stream';
}

function toHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export async function sha1Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  return toHex(await crypto.subtle.digest('SHA-1', data));
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  return toHex(await crypto.subtle.digest('SHA-256', data as BufferSource));
}

export function randomHex(byteLen = 32): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return toHex(bytes.buffer);
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function kbDigestObjectKey(sourceId: string): Promise<string> {
  const hash = await sha1Hex(sourceId);
  return `digests/${hash}.json`;
}

export function rawUploadObjectKey(digest: string, fileName: string): string {
  return `uploads/${digest}/${sanitizeStorageSegment(fileName)}`;
}

export function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...(extraHeaders || {}),
    },
  });
}

export function errorJson(message: string, status = 400, code?: string): Response {
  return jsonResponse({ error: message, ...(code ? { code } : {}) }, status);
}

export async function sbDownloadBytes(cfg: SbConfig, bucket: string, objectPath: string): Promise<Uint8Array | null> {
  if (!cfg.enabled) return null;
  const url = `${cfg.url}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeObjectPath(objectPath)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: sbHeaders(cfg.key),
    cache: 'no-store',
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    if (res.status === 400 && /not[_\s]found/i.test(t)) return null;
    throw new Error(`Supabase download failed (${bucket}/${objectPath}, HTTP ${res.status}): ${t}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function sbDownloadJson<T>(cfg: SbConfig, bucket: string, objectPath: string): Promise<T | null> {
  const bytes = await sbDownloadBytes(cfg, bucket, objectPath);
  if (!bytes) return null;
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    return null;
  }
}

export async function sbUploadBytes(
  cfg: SbConfig,
  bucket: string,
  objectPath: string,
  bytes: Uint8Array,
  contentType = 'application/octet-stream'
): Promise<void> {
  if (!cfg.enabled) throw new Error('Supabase Storage is not configured.');
  const url = `${cfg.url}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeObjectPath(objectPath)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: sbHeaders(cfg.key, {
      'Content-Type': contentType,
      'x-upsert': 'true',
      'cache-control': '0',
    }),
    body: bytes as BodyInit,
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`Supabase upload failed (${bucket}/${objectPath}, HTTP ${res.status}): ${t}`);
  }
}

export async function sbUploadJson(cfg: SbConfig, bucket: string, objectPath: string, data: unknown): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify(data, null, 2));
  await sbUploadBytes(cfg, bucket, objectPath, bytes, 'application/json; charset=utf-8');
}

export async function sbDeleteObjects(cfg: SbConfig, bucket: string, objectPaths: string[]): Promise<void> {
  if (!cfg.enabled || objectPaths.length === 0) return;
  const url = `${cfg.url}/storage/v1/object/${encodeURIComponent(bucket)}`;
  const res = await fetch(url, {
    method: 'DELETE',
    headers: sbHeaders(cfg.key, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ prefixes: objectPaths.map((p) => p.replace(/^\/+/, '')) }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`Supabase delete failed (${bucket}, HTTP ${res.status}): ${t}`);
  }
}

export async function sbListObjects(
  cfg: SbConfig,
  bucket: string,
  prefix = ''
): Promise<Array<{ name: string; metadata?: { size?: number } | null }>> {
  if (!cfg.enabled) return [];
  const url = `${cfg.url}/storage/v1/object/list/${encodeURIComponent(bucket)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: sbHeaders(cfg.key, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ prefix, limit: 1000, offset: 0, sortBy: { column: 'name', order: 'asc' } }),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as Array<{ name: string; metadata?: { size?: number } | null }>;
  return Array.isArray(data) ? data : [];
}

export async function sbRest<T>(
  cfg: SbConfig,
  pathWithQuery: string,
  init?: RequestInit & { prefer?: string }
): Promise<T> {
  const headers = sbHeaders(cfg.key, {
    'Content-Type': 'application/json',
    ...(init?.prefer ? { Prefer: init.prefer } : {}),
  });
  const res = await fetch(`${cfg.url}/rest/v1/${pathWithQuery.replace(/^\/+/, '')}`, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`Supabase REST failed (${pathWithQuery}, HTTP ${res.status}): ${t}`);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}
