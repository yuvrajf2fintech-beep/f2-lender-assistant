import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  atomicWriteJson,
  nowTimestamp,
  resolveInside,
  safeReadJson,
  type UploadRecord,
  FILE_TYPES,
} from './storage.ts';
import { chunkSections, extractSections, sanitizeFilename } from './ingest.ts';
import { embedText, type VectorPoint } from './vectors.ts';
import {
  downloadJson,
  downloadObject,
  enqueueSupabaseTask,
  flushSupabaseSync,
  getSupabaseConfig,
  guessContentType,
  isSupabaseConfigured,
  sanitizeStorageSegment,
  uploadJson,
  uploadObject,
} from './supabaseStorage.ts';

export const CHAT_ATTACH_DIR = path.resolve(process.cwd(), 'chat_attachments');
const INDEX_FILE = path.join(CHAT_ATTACH_DIR, 'index.json');
const REMOTE_INDEX_KEY = 'attachments/index.json';

function ensureAttachDir() {
  fs.mkdirSync(CHAT_ATTACH_DIR, { recursive: true });
}

ensureAttachDir();

function deterministicUuidV5(input: string): string {
  const hash = crypto.createHash('sha1').update(input).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function resolveAttachPath(rawPath: string, sourceId: string, fileName: string): string {
  const candidate = (rawPath || '').trim();
  if (candidate && fs.existsSync(candidate)) return candidate;
  const digest = sourceId.replace(/^chatfile:/i, '').trim();
  if (digest && fileName) {
    const fallback = resolveInside(CHAT_ATTACH_DIR, path.join(CHAT_ATTACH_DIR, digest, path.basename(fileName)));
    if (fallback && fs.existsSync(fallback)) return fallback;
  }
  return candidate;
}

function remoteRawKey(digest: string, fileName: string): string {
  return `attachments/${digest}/${sanitizeStorageSegment(fileName)}`;
}

function remoteChunksKey(digest: string): string {
  return `attachments/${digest}/chunks.json`;
}

type ChatAttachRecord = UploadRecord & { ownerIds?: string[] };

export function loadChatAttachments(): Record<string, ChatAttachRecord> {
  const raw = safeReadJson<Record<string, ChatAttachRecord>>(INDEX_FILE, {});
  const out: Record<string, ChatAttachRecord> = {};
  for (const [sid, rec] of Object.entries(raw)) {
    out[sid] = {
      ...rec,
      path: resolveAttachPath(rec.path, sid, rec.name),
    };
  }
  return out;
}

function saveChatAttachments(index: Record<string, ChatAttachRecord>) {
  atomicWriteJson(INDEX_FILE, index);
  const cfg = getSupabaseConfig();
  if (cfg.enabled) {
    enqueueSupabaseTask(`chats:${REMOTE_INDEX_KEY}`, async () => {
      await uploadJson(cfg.chatsBucket, REMOTE_INDEX_KEY, index);
    });
  }
}

export function listChatAttachmentEntries(ownerKey?: string) {
  const index = loadChatAttachments();
  return Object.entries(index)
    .filter(([, info]) => !ownerKey || (Array.isArray(info.ownerIds) && info.ownerIds.includes(ownerKey)))
    .map(([sid, info]) => {
      const resolved = resolveInside(CHAT_ATTACH_DIR, info.path);
      return {
        source_id: sid,
        name: info.name,
        path: info.path,
        added: info.added,
        chunks: info.chunks,
        exists: Boolean(resolved && fs.existsSync(resolved)),
      };
    });
}

/**
 * Ingests a file exclusively for chatbox conversation context.
 * Stored separately under chat_attachments/ and Supabase `chats` bucket (`attachments/*`),
 * never modifying the Knowledge Base, raw uploads index, or vector store.
 */
export async function ingestChatAttachment(
  rawName: string,
  buffer: Buffer,
  ownerKey?: string
): Promise<{ sourceId: string; message: string; alreadyExists?: boolean }> {
  const name = sanitizeFilename(rawName);
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (!FILE_TYPES.includes(ext)) {
    throw new Error(`Unsupported file type ".${ext}". Supported: ${FILE_TYPES.join(', ')}`);
  }

  const digest = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
  const sid = `chatfile:${digest}`;
  const index = loadChatAttachments();
  if (index[sid]) {
    if (ownerKey) {
      const owners = Array.isArray(index[sid].ownerIds) ? index[sid].ownerIds! : [];
      if (!owners.includes(ownerKey)) {
        index[sid].ownerIds = [...owners, ownerKey];
        saveChatAttachments(index);
        await flushSupabaseSync();
      }
    }
    return {
      sourceId: sid,
      message: `${index[sid].name} attached.`,
      alreadyExists: true,
    };
  }

  const sections = await extractSections(name, buffer);
  const chunks = chunkSections(name, sections);
  if (chunks.length === 0) {
    throw new Error('No readable text found. For photos, use a sharp, well-lit, straight shot.');
  }

  const folder = resolveInside(CHAT_ATTACH_DIR, path.join(CHAT_ATTACH_DIR, digest));
  if (!folder) throw new Error('Invalid attachment directory path.');
  fs.mkdirSync(folder, { recursive: true });

  const filePath = resolveInside(folder, path.join(folder, name));
  if (!filePath) throw new Error('Invalid attachment file path.');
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

  atomicWriteJson(path.join(folder, 'chunks.json'), points);

  const cfg = getSupabaseConfig();
  let rKey: string | undefined;
  if (cfg.enabled) {
    rKey = remoteRawKey(digest, name);
    await uploadObject(cfg.chatsBucket, rKey, buffer, guessContentType(name));
    await uploadJson(cfg.chatsBucket, remoteChunksKey(digest), points);
  }

  index[sid] = {
    name,
    path: filePath,
    ...(rKey ? { remote_path: rKey } : {}),
    ...(ownerKey ? { ownerIds: [ownerKey] } : {}),
    added: nowTimestamp(),
    chunks: chunks.length,
  };
  saveChatAttachments(index);
  await flushSupabaseSync();

  return {
    sourceId: sid,
    message: `${name} attached to chat.`,
  };
}

export async function getChatAttachmentPoints(sourceIds: string[]): Promise<VectorPoint[]> {
  const out: VectorPoint[] = [];
  const cfg = getSupabaseConfig();

  for (const sid of sourceIds) {
    if (!sid.startsWith('chatfile:')) continue;
    const digest = sid.slice('chatfile:'.length).trim();
    if (!digest) continue;

    const chunksPath = resolveInside(CHAT_ATTACH_DIR, path.join(CHAT_ATTACH_DIR, digest, 'chunks.json'));
    let points = chunksPath ? safeReadJson<VectorPoint[] | null>(chunksPath, null) : null;

    if (!points && cfg.enabled) {
      try {
        const remote = await downloadJson<VectorPoint[]>(cfg.chatsBucket, remoteChunksKey(digest));
        if (remote && Array.isArray(remote)) {
          points = remote;
          if (chunksPath) atomicWriteJson(chunksPath, remote);
        }
      } catch {
        // non-fatal
      }
    }

    if (Array.isArray(points)) {
      const idx = loadChatAttachments();
      const rec = idx[sid];
      for (const p of points) {
        out.push({
          ...p,
          payload: {
            ...p.payload,
            file_path: rec?.path || p.payload.file_path,
          },
        });
      }
    }
  }
  return out;
}

export async function hydrateChatAttachmentsFromSupabase(): Promise<number> {
  if (!isSupabaseConfigured()) return 0;
  const cfg = getSupabaseConfig();
  try {
    const idxBuf = await downloadObject(cfg.chatsBucket, REMOTE_INDEX_KEY);
    if (!idxBuf) return 0;
    const index = JSON.parse(idxBuf.toString('utf-8')) as Record<string, UploadRecord>;
    ensureAttachDir();
    fs.writeFileSync(INDEX_FILE, idxBuf);

    let count = 0;
    for (const [sid, rec] of Object.entries(index)) {
      const digest = sid.replace(/^chatfile:/i, '').trim();
      if (!digest || !rec?.name) continue;
      const folder = path.join(CHAT_ATTACH_DIR, digest);
      const localPath = path.join(folder, path.basename(rec.name));
      const chunksPath = path.join(folder, 'chunks.json');

      if (!fs.existsSync(localPath)) {
        const rKey = rec.remote_path || remoteRawKey(digest, rec.name);
        const rawBuf = await downloadObject(cfg.chatsBucket, rKey);
        if (rawBuf) {
          fs.mkdirSync(folder, { recursive: true });
          fs.writeFileSync(localPath, rawBuf);
          count++;
        }
      }
      if (!fs.existsSync(chunksPath)) {
        const chunksBuf = await downloadObject(cfg.chatsBucket, remoteChunksKey(digest));
        if (chunksBuf) {
          fs.mkdirSync(folder, { recursive: true });
          fs.writeFileSync(chunksPath, chunksBuf);
        }
      }
    }
    return count;
  } catch (err) {
    console.warn(
      '[supabase] Could not hydrate chat attachments:',
      err instanceof Error ? err.message : String(err)
    );
    return 0;
  }
}
