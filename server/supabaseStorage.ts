import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

export interface SupabaseStorageConfig {
  url: string;
  key: string;
  kbBucket: string;
  chatsBucket: string;
  enabled: boolean;
}

export function getSupabaseConfig(): SupabaseStorageConfig {
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_KEY ||
    ''
  ).trim();
  const kbBucket = (process.env.SUPABASE_KB_BUCKET || 'knowledge-base').trim();
  const chatsBucket = (process.env.SUPABASE_CHATS_BUCKET || 'chats').trim();
  return {
    url,
    key,
    kbBucket,
    chatsBucket,
    enabled: Boolean(url && key),
  };
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseConfig().enabled;
}

function authHeaders(key: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: key,
    ...(extra || {}),
  };
  // Legacy JWT keys (anon / service_role) use Authorization: Bearer as well.
  if (!key.startsWith('sb_')) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

function encodeObjectPath(objectPath: string): string {
  return objectPath
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

/**
 * Produces an S3/Supabase-safe object key for a raw uploaded file while keeping
 * it deterministic from (digest, fileName).
 */
export function sanitizeStorageSegment(name: string): string {
  const base = path.basename(name || 'file');
  const ext = path.extname(base).replace(/[^a-zA-Z0-9.]/g, '');
  const stem = base.slice(0, base.length - path.extname(base).length);
  const safeStem = stem
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  return `${safeStem || 'file'}${ext}`;
}

export function kbDigestObjectKey(sourceId: string): string {
  const hash = crypto.createHash('sha1').update(sourceId).digest('hex');
  return `digests/${hash}.json`;
}

export function rawUploadObjectKey(digest: string, fileName: string): string {
  return `uploads/${digest}/${sanitizeStorageSegment(fileName)}`;
}

export const UPLOADS_INDEX_KEY = 'uploads/index.json';
export const VECTORS_GZ_KEY = 'vectors/vectors.json.gz';
export const CHATS_JSON_KEY = 'chats.json';
export const PARTNER_PROFILES_CACHE_KEY = 'cache/partner_profiles_cache.json';
export const PARTNER_AVG_RATES_CACHE_KEY = 'cache/partner_avg_rates_cache.json';

export async function uploadObject(
  bucket: string,
  objectPath: string,
  body: Buffer | string,
  contentType = 'application/octet-stream'
): Promise<boolean> {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return false;
  const url = `${cfg.url}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeObjectPath(objectPath)}`;
  const payload = typeof body === 'string' ? Buffer.from(body, 'utf-8') : body;
  const res = await fetch(url, {
    method: 'POST',
    headers: authHeaders(cfg.key, {
      'Content-Type': contentType,
      'x-upsert': 'true',
      'cache-control': '0',
    }),
    body: new Uint8Array(payload),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Supabase upload failed (${bucket}/${objectPath}, HTTP ${res.status}): ${errText}`);
  }
  return true;
}

export async function downloadObject(bucket: string, objectPath: string): Promise<Buffer | null> {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return null;
  const url = `${cfg.url}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeObjectPath(objectPath)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: authHeaders(cfg.key),
    cache: 'no-store',
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    // Supabase sometimes returns 400 with "not_found" / "Object not found"
    if (res.status === 400 && /not[_\s]found/i.test(errText)) return null;
    throw new Error(`Supabase download failed (${bucket}/${objectPath}, HTTP ${res.status}): ${errText}`);
  }
  const ab = await res.arrayBuffer();
  return Buffer.from(ab);
}

export async function deleteObjects(bucket: string, objectPaths: string[]): Promise<boolean> {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled || objectPaths.length === 0) return false;
  const url = `${cfg.url}/storage/v1/object/${encodeURIComponent(bucket)}`;
  const prefixes = objectPaths.map((p) => p.replace(/^\/+/, ''));
  const res = await fetch(url, {
    method: 'DELETE',
    headers: authHeaders(cfg.key, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ prefixes }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Supabase delete failed (${bucket}, HTTP ${res.status}): ${errText}`);
  }
  return true;
}

export interface StorageObjectEntry {
  name: string;
  id?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
  metadata?: { size?: number; mimetype?: string } | null;
}

export async function listObjects(bucket: string, prefix = ''): Promise<StorageObjectEntry[]> {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return [];
  const url = `${cfg.url}/storage/v1/object/list/${encodeURIComponent(bucket)}`;
  const all: StorageObjectEntry[] = [];
  const limit = 1000;
  let offset = 0;

  while (true) {
    const res = await fetch(url, {
      method: 'POST',
      headers: authHeaders(cfg.key, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        prefix,
        limit,
        offset,
        sortBy: { column: 'name', order: 'asc' },
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Supabase list failed (${bucket}/${prefix}, HTTP ${res.status}): ${errText}`);
    }
    const page = (await res.json()) as StorageObjectEntry[];
    if (!Array.isArray(page) || page.length === 0) break;
    all.push(...page);
    if (page.length < limit) break;
    offset += limit;
  }
  return all;
}

export async function uploadJson(bucket: string, objectPath: string, data: unknown): Promise<boolean> {
  return uploadObject(bucket, objectPath, JSON.stringify(data, null, 2), 'application/json; charset=utf-8');
}

export async function downloadJson<T>(bucket: string, objectPath: string): Promise<T | null> {
  const buf = await downloadObject(bucket, objectPath);
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString('utf-8')) as T;
  } catch {
    return null;
  }
}

export async function uploadGzipJson(bucket: string, objectPath: string, data: unknown): Promise<boolean> {
  const raw = Buffer.from(JSON.stringify(data), 'utf-8');
  const gz = zlib.gzipSync(raw, { level: 6 });
  return uploadObject(bucket, objectPath, gz, 'application/gzip');
}

export async function downloadGzipJson<T>(bucket: string, objectPath: string): Promise<T | null> {
  const buf = await downloadObject(bucket, objectPath);
  if (!buf) return null;
  try {
    const raw = zlib.gunzipSync(buf);
    return JSON.parse(raw.toString('utf-8')) as T;
  } catch {
    return null;
  }
}

// =====================================================
// SERIALIZED WRITE-THROUGH QUEUE
// =====================================================

const pendingTasks = new Set<Promise<void>>();
const keyChains = new Map<string, Promise<void>>();
let lastSyncError: string | null = null;

export function getLastSupabaseSyncError(): string | null {
  return lastSyncError;
}

export function enqueueSupabaseTask(key: string, fn: () => Promise<void>): void {
  if (!isSupabaseConfigured()) return;
  const prev = keyChains.get(key) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      try {
        await fn();
        lastSyncError = null;
      } catch (err) {
        lastSyncError = err instanceof Error ? err.message : String(err);
        console.error(`[supabase] Sync error (${key}):`, lastSyncError);
      }
    });
  keyChains.set(key, next);
  pendingTasks.add(next);
  next.finally(() => {
    pendingTasks.delete(next);
    if (keyChains.get(key) === next) {
      keyChains.delete(key);
    }
  });
}

export async function flushSupabaseSync(): Promise<void> {
  while (pendingTasks.size > 0) {
    await Promise.allSettled(Array.from(pendingTasks));
  }
}

// =====================================================
// DOMAIN HELPERS
// =====================================================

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

export function queueKbDigestUpload(sourceId: string, data: unknown) {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return;
  const key = kbDigestObjectKey(sourceId);
  enqueueSupabaseTask(`kb:${key}`, async () => {
    await uploadJson(cfg.kbBucket, key, data);
  });
}

export function queueKbDigestDelete(sourceId: string) {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return;
  const key = kbDigestObjectKey(sourceId);
  enqueueSupabaseTask(`kb:${key}`, async () => {
    await deleteObjects(cfg.kbBucket, [key]);
  });
}

export function queueUploadsIndexUpload(index: unknown) {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return;
  enqueueSupabaseTask(`kb:${UPLOADS_INDEX_KEY}`, async () => {
    await uploadJson(cfg.kbBucket, UPLOADS_INDEX_KEY, index);
  });
}

export function queueChatsUpload(payload: unknown) {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return;
  enqueueSupabaseTask(`chats:${CHATS_JSON_KEY}`, async () => {
    await uploadJson(cfg.chatsBucket, CHATS_JSON_KEY, payload);
  });
}

export function queueVectorsUpload(points: unknown) {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return;
  enqueueSupabaseTask(`kb:${VECTORS_GZ_KEY}`, async () => {
    await uploadGzipJson(cfg.kbBucket, VECTORS_GZ_KEY, points);
  });
}

export function queueKbCacheUpload(objectKey: string, data: unknown) {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return;
  enqueueSupabaseTask(`kb:${objectKey}`, async () => {
    await uploadJson(cfg.kbBucket, objectKey, data);
  });
}

export async function uploadRawFileToSupabase(digest: string, fileName: string, buffer: Buffer): Promise<string | null> {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return null;
  const key = rawUploadObjectKey(digest, fileName);
  await uploadObject(cfg.kbBucket, key, buffer, guessContentType(fileName));
  return key;
}

export async function deleteRawFilesFromSupabase(keys: string[]): Promise<void> {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled || keys.length === 0) return;
  await deleteObjects(cfg.kbBucket, keys);
}

export async function fetchRawFileFromSupabase(remoteKey: string, localFallbackPath?: string): Promise<Buffer | null> {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return null;
  const buf = await downloadObject(cfg.kbBucket, remoteKey);
  if (buf && localFallbackPath) {
    try {
      fs.mkdirSync(path.dirname(localFallbackPath), { recursive: true });
      fs.writeFileSync(localFallbackPath, buf);
    } catch {
      // Non-fatal cache write failure
    }
  }
  return buf;
}

export async function fetchKbDigestFromSupabase<T>(sourceId: string): Promise<T | null> {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return null;
  return downloadJson<T>(cfg.kbBucket, kbDigestObjectKey(sourceId));
}

export function writeFileAtomic(filePath: string, data: Buffer | string) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
}

let lastChatsSyncAt = 0;

export async function syncChatsFromSupabase(chatsFilePath: string, force = false): Promise<boolean> {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) return false;
  // Avoid redundant downloads within a short window unless explicitly forced.
  if (!force && Date.now() - lastChatsSyncAt < 2500) return true;
  // Ensure any queued local chat write hits Supabase before reading back!
  await flushSupabaseSync();
  const buf = await downloadObject(cfg.chatsBucket, CHATS_JSON_KEY);
  if (!buf) {
    lastChatsSyncAt = Date.now();
    return false;
  }
  try {
    // Validate JSON before replacing local cache
    JSON.parse(buf.toString('utf-8'));
    writeFileAtomic(chatsFilePath, buf);
    lastChatsSyncAt = Date.now();
    return true;
  } catch {
    return false;
  }
}

export interface HydrateOptions {
  kbDir: string;
  uploadDir: string;
  vectorsFile: string;
  chatsFile: string;
  forceRaw?: boolean;
  forceVectors?: boolean;
  onVectorsUpdated?: () => void;
}

async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let idx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

export async function hydrateStorageFromSupabase(opts: HydrateOptions): Promise<{
  chatsSynced: boolean;
  digestsSynced: number;
  rawFilesDownloaded: number;
  vectorsSynced: boolean;
  cachesSynced: number;
}> {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) {
    return { chatsSynced: false, digestsSynced: 0, rawFilesDownloaded: 0, vectorsSynced: false, cachesSynced: 0 };
  }

  let chatsSynced = false;
  let digestsSynced = 0;
  let rawFilesDownloaded = 0;
  let vectorsSynced = false;
  let cachesSynced = 0;

  // 1. Chats
  try {
    chatsSynced = await syncChatsFromSupabase(opts.chatsFile, true);
  } catch (err) {
    console.warn('[supabase] Could not fetch chats.json:', err instanceof Error ? err.message : String(err));
  }

  // 2. KB digests
  try {
    const entries = await listObjects(cfg.kbBucket, 'digests');
    const jsonEntries = entries.filter((e) => e.name && e.name.endsWith('.json'));
    fs.mkdirSync(opts.kbDir, { recursive: true });
    await runWithConcurrency(jsonEntries, 8, async (entry) => {
      const objKey = `digests/${entry.name}`;
      const buf = await downloadObject(cfg.kbBucket, objKey);
      if (!buf) return;
      writeFileAtomic(path.join(opts.kbDir, entry.name), buf);
      digestsSynced++;
    });
  } catch (err) {
    console.warn('[supabase] Could not fetch KB digests:', err instanceof Error ? err.message : String(err));
  }

  // 3. Partner caches
  for (const [remoteKey, localName] of [
    [PARTNER_PROFILES_CACHE_KEY, 'partner_profiles_cache.json'],
    [PARTNER_AVG_RATES_CACHE_KEY, 'partner_avg_rates_cache.json'],
  ] as const) {
    try {
      const buf = await downloadObject(cfg.kbBucket, remoteKey);
      if (buf) {
        writeFileAtomic(path.join(opts.kbDir, localName), buf);
        cachesSynced++;
      }
    } catch (err) {
      console.warn(`[supabase] Could not fetch ${remoteKey}:`, err instanceof Error ? err.message : String(err));
    }
  }

  // 4. Uploads index + raw files (download missing locally or all if forceRaw)
  try {
    const idxBuf = await downloadObject(cfg.kbBucket, UPLOADS_INDEX_KEY);
    if (idxBuf) {
      const indexObj = JSON.parse(idxBuf.toString('utf-8')) as Record<
        string,
        { name: string; path?: string; remote_path?: string; category?: string; added: string; chunks: number }
      >;
      writeFileAtomic(path.join(opts.uploadDir, 'index.json'), idxBuf);

      const items = Object.entries(indexObj);
      await runWithConcurrency(items, 6, async ([sid, rec]) => {
        const digest = sid.replace(/^upload:/i, '').trim();
        if (!digest || !rec?.name) return;
        const localDir = path.join(opts.uploadDir, digest);
        const localPath = path.join(localDir, path.basename(rec.name));
        if (!opts.forceRaw && fs.existsSync(localPath)) return;
        const remoteKey = rec.remote_path || rawUploadObjectKey(digest, rec.name);
        const rawBuf = await downloadObject(cfg.kbBucket, remoteKey);
        if (!rawBuf) return;
        fs.mkdirSync(localDir, { recursive: true });
        fs.writeFileSync(localPath, rawBuf);
        rawFilesDownloaded++;
      });
    }
  } catch (err) {
    console.warn('[supabase] Could not fetch uploads index/files:', err instanceof Error ? err.message : String(err));
  }

  // 5. Vectors (gzipped JSON)
  try {
    if (opts.forceVectors || !fs.existsSync(opts.vectorsFile)) {
      const gzBuf = await downloadObject(cfg.kbBucket, VECTORS_GZ_KEY);
      if (gzBuf) {
        const raw = zlib.gunzipSync(gzBuf);
        writeFileAtomic(opts.vectorsFile, raw);
        opts.onVectorsUpdated?.();
        vectorsSynced = true;
      }
    }
  } catch (err) {
    console.warn('[supabase] Could not fetch vectors.json.gz:', err instanceof Error ? err.message : String(err));
  }

  return { chatsSynced, digestsSynced, rawFilesDownloaded, vectorsSynced, cachesSynced };
}
