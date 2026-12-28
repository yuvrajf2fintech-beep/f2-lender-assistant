import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import {
  CHATS_FILE,
  KB_DIR,
  UPLOAD_DIR,
  VECTORS_FILE,
  atomicWriteJson,
  loadUploads,
  resolveUploadFilePath,
} from './storage.ts';
import {
  CHATS_JSON_KEY,
  PARTNER_AVG_RATES_CACHE_KEY,
  PARTNER_PROFILES_CACHE_KEY,
  UPLOADS_INDEX_KEY,
  VECTORS_GZ_KEY,
  getSupabaseConfig,
  guessContentType,
  rawUploadObjectKey,
  uploadObject,
} from './supabaseStorage.ts';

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

async function main() {
  const cfg = getSupabaseConfig();
  if (!cfg.enabled) {
    throw new Error('SUPABASE_URL and a Supabase API key must be set in .env before migrating.');
  }

  console.log(`Migrating existing KB & chat data to ${cfg.url}`);
  console.log(`Buckets: KB="${cfg.kbBucket}", Chats="${cfg.chatsBucket}"`);

  // 1. Upload chats.json
  if (fs.existsSync(CHATS_FILE)) {
    const raw = fs.readFileSync(CHATS_FILE);
    const parsed = JSON.parse(raw.toString('utf-8')) as { conversations?: unknown[] };
    await uploadObject(cfg.chatsBucket, CHATS_JSON_KEY, raw, 'application/json; charset=utf-8');
    console.log(
      `[OK] chats/${CHATS_JSON_KEY} (${(raw.length / 1048576).toFixed(2)} MB, ${parsed.conversations?.length || 0} conversations)`
    );
  } else {
    console.log('[SKIP] chats.json not found locally.');
  }

  // 2. Upload KB digests & partner caches
  const kbFiles = fs.existsSync(KB_DIR) ? fs.readdirSync(KB_DIR).filter((f) => f.endsWith('.json')) : [];
  const digestFiles = kbFiles.filter((f) => /^[0-9a-f]{40}\.json$/i.test(f));
  let digestsUploaded = 0;

  await runWithConcurrency(digestFiles, 6, async (fileName) => {
    const full = path.join(KB_DIR, fileName);
    const raw = fs.readFileSync(full);
    await uploadObject(cfg.kbBucket, `digests/${fileName}`, raw, 'application/json; charset=utf-8');
    digestsUploaded++;
  });
  console.log(`[OK] ${cfg.kbBucket}/digests/* (${digestsUploaded}/${digestFiles.length} digest JSON files)`);

  for (const [localName, remoteKey] of [
    ['partner_profiles_cache.json', PARTNER_PROFILES_CACHE_KEY],
    ['partner_avg_rates_cache.json', PARTNER_AVG_RATES_CACHE_KEY],
  ] as const) {
    const full = path.join(KB_DIR, localName);
    if (fs.existsSync(full)) {
      const raw = fs.readFileSync(full);
      await uploadObject(cfg.kbBucket, remoteKey, raw, 'application/json; charset=utf-8');
      console.log(`[OK] ${cfg.kbBucket}/${remoteKey} (${(raw.length / 1024).toFixed(1)} KB)`);
    }
  }

  // 3. Upload raw files referenced in uploaded_files/index.json
  const index = loadUploads();
  const entries = Object.entries(index);
  let rawUploaded = 0;
  let rawMissing = 0;

  await runWithConcurrency(entries, 4, async ([sid, rec]) => {
    const digest = sid.replace(/^upload:/i, '').trim();
    const localPath = resolveUploadFilePath(rec.path, sid, rec.name);
    if (!localPath || !fs.existsSync(localPath)) {
      rawMissing++;
      console.warn(`[WARN] Missing local raw file for ${sid}: ${rec.name}`);
      return;
    }
    const remoteKey = rawUploadObjectKey(digest, rec.name);
    const buf = fs.readFileSync(localPath);
    await uploadObject(cfg.kbBucket, remoteKey, buf, guessContentType(rec.name));
    rec.remote_path = remoteKey;
    rawUploaded++;
  });

  // Persist remote_path locally and upload index.json to Supabase Storage
  const indexPath = path.join(UPLOAD_DIR, 'index.json');
  atomicWriteJson(indexPath, index);
  const indexBuf = fs.readFileSync(indexPath);
  await uploadObject(cfg.kbBucket, UPLOADS_INDEX_KEY, indexBuf, 'application/json; charset=utf-8');
  console.log(
    `[OK] ${cfg.kbBucket}/uploads/* (${rawUploaded} raw file(s) uploaded, ${rawMissing} missing) + index.json`
  );

  // 4. Upload vectors.json (gzipped)
  if (fs.existsSync(VECTORS_FILE)) {
    const raw = fs.readFileSync(VECTORS_FILE);
    const gz = zlib.gzipSync(raw, { level: 6 });
    await uploadObject(cfg.kbBucket, VECTORS_GZ_KEY, gz, 'application/gzip');
    console.log(
      `[OK] ${cfg.kbBucket}/${VECTORS_GZ_KEY} (${(gz.length / 1048576).toFixed(2)} MB compressed from ${(raw.length / 1048576).toFixed(2)} MB)`
    );
  } else {
    console.log('[SKIP] qdrant_storage/vectors.json not found locally.');
  }

  console.log('Migration complete!');
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
