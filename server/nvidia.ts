import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { BatchResult, ChatTurn, KnowledgeBaseData, SourceInfo, TurnMeta } from '../src/types.ts';
import {
  BASE_URL,
  CACHE_DIR,
  GENERIC_QUESTION,
  KB_DIGEST_CAP,
  KB_PROMPT_VERSION,
  loadKb,
  nowTimestamp,
  saveKb,
  type EffectiveConfig,
} from './storage.ts';
import * as assistant from './assistant.ts';
import { LENDER_SPECS, type PromptAnalysis } from './promptAnalyzer.ts';
import { classifySourceCategory } from '../src/sourceCategory.ts';
import { retrieveSemanticData, scrollAllRecords, type VectorPoint } from './vectors.ts';
import type { SourceCategory } from '../src/types.ts';

class RateLimiter {
  private base = 0;
  private interval = 0;
  private nextTime = 0;
  private cooldownUntil = 0;
  private lastSlowdown = 0;
  private queue: Promise<void> = Promise.resolve();

  configure(rpm: number) {
    const nextBase = rpm > 0 ? 60_000 / rpm : 0;
    if (nextBase !== this.base) {
      this.base = nextBase;
      this.interval = nextBase;
    }
  }

  async acquire(): Promise<void> {
    let waitMs = 0;
    const step = this.queue.then(() => {
      const now = Date.now();
      const start = Math.max(now, this.nextTime, this.cooldownUntil);
      this.nextTime = start + this.interval;
      waitMs = Math.max(0, start - now);
    });
    this.queue = step.catch(() => {});
    await step;
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }

  onRateLimit(waitSec: number) {
    const now = Date.now();
    this.cooldownUntil = Math.max(this.cooldownUntil, now + waitSec * 1000);
    if (now >= this.lastSlowdown + 5000) {
      this.lastSlowdown = now;
      const cap = this.base > 0 ? this.base * 3 : 10_000;
      this.interval = Math.min(Math.max(this.interval, 500) * 1.5, cap);
    }
  }

  onSuccess() {
    if (this.interval > this.base) {
      this.interval = Math.max(this.base, this.interval * 0.9);
    }
  }
}

const LIMITER = new RateLimiter();
const RATE_LIMIT_RETRIES = 8;

class HttpStatusError extends Error {
  status: number;
  retryAfter: number | null;
  constructor(status: number, message: string, retryAfter: number | null = null) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function parseRetryAfter(headers: Headers): number | null {
  const val = headers.get('retry-after');
  if (!val) return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

export async function askNvidiaText(
  cfg: EffectiveConfig,
  prompt: string,
  maxTokens: number,
  system?: string
): Promise<string> {
  if (!cfg.api_key) {
    throw new Error('NVIDIA API key is not configured.');
  }
  LIMITER.configure(cfg.rpm_limit);
  let lastErr: unknown = null;
  let rateAttempts = 0;
  let otherAttempts = 0;

  while (true) {
    await LIMITER.acquire();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(5, cfg.api_timeout) * 1000);

    try {
      const messages = [
        ...(system ? [{ role: 'system', content: system }] : []),
        { role: 'user', content: prompt },
      ];
      const res = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.api_key}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          temperature: 0.1,
          top_p: 0.9,
          max_tokens: maxTokens,
          chat_template_kwargs: { enable_thinking: false },
          stream: false,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new HttpStatusError(res.status, text || `HTTP ${res.status}`, parseRetryAfter(res.headers));
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      LIMITER.onSuccess();
      return data.choices?.[0]?.message?.content || '';
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (err instanceof HttpStatusError) {
        if (err.status === 429) {
          rateAttempts++;
          if (rateAttempts > RATE_LIMIT_RETRIES) break;
          const wait = err.retryAfter ?? Math.min(60, 5 * 2 ** (rateAttempts - 1));
          LIMITER.onRateLimit(wait + Math.random() * 2);
          continue;
        }
        if (err.status < 500) {
          throw err;
        }
      }
      otherAttempts++;
      if (otherAttempts >= cfg.max_retries) break;
      await sleep((2 ** otherAttempts + Math.random()) * 1000);
    }
  }

  throw new Error(`NVIDIA request failed after retries: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
}

export async function* askNvidiaStream(
  cfg: EffectiveConfig,
  prompt: string,
  maxTokens: number,
  system?: string
): AsyncGenerator<string> {
  if (!cfg.api_key) {
    throw new Error('NVIDIA API key is not configured.');
  }
  LIMITER.configure(cfg.rpm_limit);
  let lastErr: unknown = null;
  let rateAttempts = 0;
  let otherAttempts = 0;
  let response: Response | null = null;

  while (true) {
    await LIMITER.acquire();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(5, cfg.api_timeout) * 1000);
    try {
      const messages = [
        ...(system ? [{ role: 'system', content: system }] : []),
        { role: 'user', content: prompt },
      ];
      const res = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.api_key}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          temperature: 0.1,
          top_p: 0.9,
          max_tokens: maxTokens,
          chat_template_kwargs: { enable_thinking: false },
          stream: true,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new HttpStatusError(res.status, text || `HTTP ${res.status}`, parseRetryAfter(res.headers));
      }
      LIMITER.onSuccess();
      response = res;
      break;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (err instanceof HttpStatusError) {
        if (err.status === 429) {
          rateAttempts++;
          if (rateAttempts > RATE_LIMIT_RETRIES) break;
          const wait = err.retryAfter ?? Math.min(60, 5 * 2 ** (rateAttempts - 1));
          LIMITER.onRateLimit(wait + Math.random() * 2);
          continue;
        }
        if (err.status < 500) {
          throw err;
        }
      }
      otherAttempts++;
      if (otherAttempts >= cfg.max_retries) break;
      await sleep((2 ** otherAttempts + Math.random()) * 1000);
    }
  }

  if (!response || !response.body) {
    throw new Error(`NVIDIA request failed after retries: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') return;
      try {
        const parsed = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string } }>;
        };
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) yield delta;
      } catch {
        // ignore partial SSE JSON
      }
    }
  }
}

export async function checkApi(cfg: EffectiveConfig, modelOverride?: string): Promise<{ ok: boolean; message: string }> {
  const model = modelOverride || cfg.model;
  if (!cfg.api_key) {
    return { ok: false, message: 'Enter an API key first.' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(60, Math.max(10, cfg.api_timeout)) * 1000);
  try {
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.api_key}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      return { ok: true, message: `OK: key accepted and model \`${model}\` responded.` };
    }
    if (res.status === 429) {
      return { ok: true, message: 'Key is valid, but you are currently rate limited (429). Lower the requests-per-minute setting.' };
    }
    if (res.status === 401) {
      return {
        ok: false,
        message: '401: NVIDIA rejected the API key. It is invalid, expired or revoked, or has stray spaces. Create a new key at build.nvidia.com and enter it in Settings.',
      };
    }
    if (res.status === 403) {
      return { ok: false, message: `403: this key has no access to model \`${model}\`.` };
    }
    if (res.status === 404) {
      return {
        ok: false,
        message: `404: model \`${model}\` was not found (it may have been retired on NVIDIA NIM). Try \`nvidia/nemotron-3.5-super-vl-120b-a12b\` or click "Fetch live models" below.`,
      };
    }
    const body = await res.text().catch(() => '');
    return { ok: false, message: `Error ${res.status}: ${body || res.statusText}` };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export async function listAvailableModels(cfg: EffectiveConfig): Promise<string[]> {
  if (!cfg.api_key) {
    throw new Error('Enter an NVIDIA API key first.');
  }
  const res = await fetch(`${BASE_URL}/models`, {
    headers: { Authorization: `Bearer ${cfg.api_key}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${text || res.statusText}`);
  }
  const data = (await res.json()) as { data?: Array<{ id?: string }> };
  return (data.data || [])
    .map((m) => (m.id || '').trim())
    .filter(
      (id) =>
        Boolean(id) &&
        id !== 'nvidia/nemotron-3-ultra-550b-a55b' &&
        !/embed|guard|rerank|parse|ocr|asr|tts|audio|nvclip|translate|cosmos|synthetic-video|ising/i.test(id)
    )
    .sort();
}

// =====================================================
// BATCHING & MAP-REDUCE
// =====================================================

export function createBatches(records: VectorPoint[], maxChars: number): Array<[string, number]> {
  const sorted = [...records].sort((a, b) => {
    const da = a.payload;
    const db = b.payload;
    const fc = (da.file_name || '').localeCompare(db.file_name || '');
    if (fc !== 0) return fc;
    const sc = (da.sheet_name || '').localeCompare(db.sheet_name || '');
    if (sc !== 0) return sc;
    return (da.start_row || 0) - (db.start_row || 0);
  });

  const batches: Array<[string, number]> = [];
  let pieces: string[] = [];
  let size = 0;
  let count = 0;
  let lastKey = '';

  for (const point of sorted) {
    const d = point.payload;
    const key = `${d.file_name}|${d.file_path}|${d.sheet_name}`;
    const header = `### FILE: ${d.file_name} | PATH: ${d.file_path} | SHEET: ${d.sheet_name}\n`;
    const body = `EXCEL ROWS ${d.start_row}-${d.end_row}:\n${d.text || ''}`;
    let piece = (key !== lastKey ? header : '') + body;

    if (pieces.length > 0 && size + piece.length > maxChars) {
      batches.push([pieces.join('\n\n'), count]);
      pieces = [];
      size = 0;
      count = 0;
      piece = header + body;
    }

    pieces.push(piece);
    size += piece.length;
    count += 1;
    lastKey = key;
  }

  if (pieces.length > 0) {
    batches.push([pieces.join('\n\n'), count]);
  }
  return batches;
}

function cachePath(cfg: EffectiveConfig, question: string, text: string): string {
  const digest = crypto.createHash('sha256').update(`${cfg.model}\n${question}\n${text}`).digest('hex');
  return path.join(CACHE_DIR, `${digest}.json`);
}

async function analyzeBatch(
  cfg: EffectiveConfig,
  question: string,
  text: string,
  nRecords: number,
  index: number,
  totalBatches: number
): Promise<BatchResult> {
  const p = cachePath(cfg, question, text);
  if (fs.existsSync(p)) {
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as BatchResult;
  }

  const prompt = `
You are an expert F2 Fintech lending policy auditor and Excel MIS data analyst.

USER QUESTION:
${question}

BATCH ${index} of ${totalBatches}

EXCEL DATA:
${text}

TASK:
Extract ALL records, policy clauses, and findings relevant to the question from this batch.
- Preserve verbatim Credit/Ops remarks, exact policy wording/clauses, statuses, POC names, customer/case identifiers, dates, and exact numerical figures (ROI %, FOIR %, CIBIL, vintage, ticket size, tenure).
- Always attach exact source references: Workbook | Sheet | Row X (or Rows X-Y).
- Do NOT omit or collapse individual matching rows, and do NOT invent missing values.
- Do not assume this batch represents the entire dataset.
`;
  const analysis = await askNvidiaText(cfg, prompt, cfg.map_max_tokens);
  const result: BatchResult = { batch: index, records: nRecords, analysis };
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(result), 'utf-8');
  fs.renameSync(tmp, p);
  return result;
}

async function runPoolTasks<T>(tasks: Array<() => Promise<T>>, concurrency: number): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, tasks.length));

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= tasks.length) return;
      results[idx] = await tasks[idx]();
    }
  });
  await Promise.all(workers);
  return results;
}

export async function runParallelBatches(
  cfg: EffectiveConfig,
  question: string,
  batches: Array<[string, number]>,
  onProgress: (done: number, total: number) => void,
  onError: (msg: string) => void
): Promise<{ results: BatchResult[]; failed: number[] }> {
  const total = batches.length;
  const results = new Map<number, BatchResult>();
  let pending = Array.from({ length: total }, (_, idx) => idx + 1);

  for (const [pass, workers] of [
    [1, cfg.max_workers],
    [2, Math.max(1, Math.floor(cfg.max_workers / 2))],
  ] as const) {
    if (pending.length === 0) break;
    if (pass === 2) {
      onError(`Retrying ${pending.length} failed batch(es) with lower concurrency...`);
    }
    const stillFailed: number[] = [];
    const tasks = pending.map((i) => async () => {
      try {
        const res = await analyzeBatch(cfg, question, batches[i - 1][0], batches[i - 1][1], i, total);
        results.set(i, res);
        onProgress(results.size, total);
      } catch (err) {
        stillFailed.push(i);
        onError(`Batch ${i} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    await runPoolTasks(tasks, workers);
    pending = stillFailed.sort((a, b) => a - b);
  }

  const ordered = Array.from(results.keys())
    .sort((a, b) => a - b)
    .map((k) => results.get(k)!);
  return { results: ordered, failed: pending };
}

function splitTextBatches(texts: string[], maxChars: number): string[][] {
  const groups: string[][] = [];
  let current: string[] = [];
  let size = 0;
  for (const t of texts) {
    if (current.length > 0 && size + t.length > maxChars) {
      groups.push(current);
      current = [];
      size = 0;
    }
    current.push(t);
    size += t.length;
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

async function reduceGroup(cfg: EffectiveConfig, question: string, group: string[]): Promise<string> {
  const prompt = `
Combine these analytical batch findings into a thorough, audit-ready synthesis for the user's question.
Preserve ALL unique matching rows, verbatim remarks, exact policy clauses, numerical values, identifiers, discrepancies, and exact Workbook | Sheet | Row citations.
Do not drop row-level details or introduce unsupported facts.

USER QUESTION:
${question}

SUMMARIES:
${group.join('\n')}

Return a complete, structured synthesis preserving all verified details and source citations.
`;
  return askNvidiaText(cfg, prompt, cfg.reduce_max_tokens);
}

export async function hierarchicalReduce(
  cfg: EffectiveConfig,
  question: string,
  summaries: string[],
  onStatus: (msg: string) => void
): Promise<string> {
  let current = summaries;
  let roundNumber = 1;
  while (true) {
    const combined = current.join('\n\n');
    if (combined.length <= cfg.max_context_chars) return combined;

    const groups = splitTextBatches(current, cfg.max_context_chars);
    if (groups.length >= current.length) return combined;

    onStatus(`Reduction round ${roundNumber}: ${groups.length} groups`);
    const reduced = await runPoolTasks(
      groups.map((g, i) => async () => {
        try {
          return await reduceGroup(cfg, question, g);
        } catch (err) {
          onStatus(`Reduce group ${i} failed (${err instanceof Error ? err.message : String(err)}); keeping raw text.`);
          return g.join('\n');
        }
      }),
      cfg.max_workers
    );
    current = reduced;
    roundNumber++;
  }
}

// =====================================================
// KNOWLEDGE BASE BUILDER
// =====================================================

async function analyzeKbBatch(
  cfg: EffectiveConfig,
  text: string,
  nRecords: number,
  index: number,
  total: number,
  label: string
): Promise<BatchResult> {
  const p = cachePath(cfg, `${KB_PROMPT_VERSION}|${cfg.map_max_tokens}`, text);
  if (fs.existsSync(p)) {
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as BatchResult;
  }

  const prompt = `You are building a compact, reusable knowledge digest of Excel data.

SOURCE: ${label} (part ${index} of ${total})

EXCEL DATA:
${text}

Write a dense bullet-point digest (max ~400 words) covering: what this data is,
its columns/fields, key entities, totals and key figures, date ranges, notable
patterns, outliers and anomalies. Keep exact numbers, identifiers and Excel row
references (ROWS a-b). Do not invent values. No preamble.`;

  const analysis = await askNvidiaText(cfg, prompt, cfg.map_max_tokens);
  const result: BatchResult = { batch: index, records: nRecords, analysis };
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(result), 'utf-8');
  fs.renameSync(tmp, p);
  return result;
}

async function finalizeDigest(kcfg: EffectiveConfig, summaries: string[]): Promise<string> {
  const combined = await hierarchicalReduce(kcfg, GENERIC_QUESTION, summaries, () => {});
  return reduceGroup(kcfg, GENERIC_QUESTION, [combined]);
}

export async function buildKb(
  cfg: EffectiveConfig,
  sources: SourceInfo[],
  onEvent: (ev: { type: 'log' | 'progress'; message?: string; done?: number; total?: number }) => void,
  force = false
): Promise<Record<string, KnowledgeBaseData>> {
  const kcfg: EffectiveConfig = {
    ...cfg,
    model: cfg.kb_model || cfg.model,
    max_context_chars: cfg.kb_batch_chars,
    map_max_tokens: cfg.kb_map_tokens,
    reduce_max_tokens: cfg.kb_map_tokens,
    max_workers: cfg.kb_workers,
  };

  const check = await checkApi(kcfg);
  if (!check.ok) {
    throw new Error(check.message);
  }
  const t0 = Date.now();

  const plans = new Map<string, { source: SourceInfo; reuse: KnowledgeBaseData['sheets'] }>();
  const state = new Map<
    string,
    { sid: string; sheet: string; results: Map<number, BatchResult>; failed: number[]; n: number; chunks: number }
  >();
  interface BatchJob {
    sid: string;
    sheet: string;
    i: number;
    text: string;
    n: number;
    total: number;
    label: string;
  }
  const jobs: BatchJob[] = [];

  for (const s of sources) {
    const sid = s.source_id;
    const old = force ? null : loadKb(sid);
    const reuse: KnowledgeBaseData['sheets'] = {};
    const todo: string[] = [];

    for (const sheet of s.sheets) {
      const v = old?.sheets?.[sheet];
      if (
        v &&
        old?.model === kcfg.model &&
        v.chunks === s.sheet_chunks[sheet] &&
        (!v.failed_batches || v.failed_batches.length === 0)
      ) {
        reuse[sheet] = v;
      } else {
        todo.push(sheet);
      }
    }

    plans.set(sid, { source: s, reuse });
    if (todo.length === 0) {
      onEvent({ type: 'log', message: `${s.file_name}: all sheets unchanged, reusing existing digests.` });
      continue;
    }

    const records = scrollAllRecords({
      source_id: sid,
      sheet_names: Object.keys(reuse).length > 0 ? todo : undefined,
    });
    onEvent({
      type: 'log',
      message: `Retrieved ${records.length.toLocaleString()} records from ${s.file_name}${
        Object.keys(reuse).length > 0 ? ` (${Object.keys(reuse).length} sheet(s) reused)` : ''
      }`,
    });

    const bySheet = new Map<string, VectorPoint[]>();
    for (const p of records) {
      const sheetName = p.payload?.sheet_name || '(unnamed)';
      const list = bySheet.get(sheetName) || [];
      list.push(p);
      bySheet.set(sheetName, list);
    }

    for (const [sheet, pts] of bySheet.entries()) {
      const batches = createBatches(pts, kcfg.max_context_chars);
      const stateKey = `${sid}::${sheet}`;
      state.set(stateKey, {
        sid,
        sheet,
        results: new Map(),
        failed: [],
        n: batches.length,
        chunks: pts.length,
      });
      batches.forEach(([text, n], idx) => {
        jobs.push({
          sid,
          sheet,
          i: idx + 1,
          text,
          n,
          total: batches.length,
          label: `${s.file_name} / ${sheet}`,
        });
      });
    }
  }

  const total = jobs.length;
  const failedItems: BatchJob[] = [];
  let done = 0;

  if (total > 0) {
    onEvent({ type: 'progress', done: 0, total, message: `Analyzing 0/${total} batches` });
    await runPoolTasks(
      jobs.map((job) => async () => {
        const st = state.get(`${job.sid}::${job.sheet}`)!;
        try {
          const res = await analyzeKbBatch(kcfg, job.text, job.n, job.i, job.total, job.label);
          st.results.set(job.i, res);
        } catch (err) {
          failedItems.push(job);
          onEvent({
            type: 'log',
            message: `${job.sheet} part ${job.i} failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        } finally {
          done++;
          onEvent({ type: 'progress', done, total, message: `Analyzing ${done}/${total} batches` });
        }
      }),
      kcfg.max_workers
    );
  }

  if (failedItems.length > 0) {
    onEvent({ type: 'log', message: `Retrying ${failedItems.length} failed batch(es)...` });
    await runPoolTasks(
      failedItems.map((job) => async () => {
        const st = state.get(`${job.sid}::${job.sheet}`)!;
        try {
          const res = await analyzeKbBatch(kcfg, job.text, job.n, job.i, job.total, job.sheet);
          st.results.set(job.i, res);
        } catch {
          st.failed.push(job.i);
        }
      }),
      Math.max(1, Math.floor(kcfg.max_workers / 2))
    );
  }

  // Phase 3: sheet digests
  const sheetDigest = new Map<string, string>();
  const reduceJobs: Array<{ key: string; parts: string[] }> = [];

  for (const [key, st] of state.entries()) {
    const orderedKeys = Array.from(st.results.keys()).sort((a, b) => a - b);
    if (orderedKeys.length === 0) continue;
    const parts = orderedKeys.map((i) => `[Part ${i}]\n${st.results.get(i)!.analysis}`);
    const combined =
      parts.length === 1 ? parts[0].split('\n').slice(1).join('\n') : parts.join('\n\n');
    if (parts.length === 1 || combined.length <= KB_DIGEST_CAP) {
      sheetDigest.set(key, combined);
    } else {
      reduceJobs.push({ key, parts });
    }
  }

  if (reduceJobs.length > 0) {
    onEvent({ type: 'log', message: `Condensing ${reduceJobs.length} large sheet(s) in parallel...` });
    await runPoolTasks(
      reduceJobs.map((rj) => async () => {
        try {
          const condensed = await finalizeDigest(kcfg, rj.parts);
          sheetDigest.set(rj.key, condensed);
        } catch {
          sheetDigest.set(rj.key, rj.parts.join('\n\n').slice(0, KB_DIGEST_CAP));
        }
      }),
      kcfg.max_workers
    );
  }

  // Phase 4: workbook digests
  const assembled = new Map<string, { sheetsOut: KnowledgeBaseData['sheets']; wbDigest: string | null; isConcat: boolean }>();
  const wbJobs: Array<{ sid: string; pieces: string[] }> = [];

  for (const [sid, plan] of plans.entries()) {
    const sheetsOut: KnowledgeBaseData['sheets'] = { ...plan.reuse };
    for (const [key, st] of state.entries()) {
      if (st.sid === sid && sheetDigest.has(key)) {
        sheetsOut[st.sheet] = {
          digest: sheetDigest.get(key)!,
          chunks: st.chunks,
          batches: st.n,
          failed_batches: [...st.failed].sort((a, b) => a - b),
        };
      }
    }
    if (Object.keys(sheetsOut).length === 0) continue;
    const pieces = Object.entries(sheetsOut).map(([n, v]) => `[Sheet: ${n}]\n${v.digest}`);
    const concat = pieces.join('\n\n');
    if (Object.keys(sheetsOut).length === 1 || concat.length <= KB_DIGEST_CAP) {
      assembled.set(sid, { sheetsOut, wbDigest: concat, isConcat: true });
    } else {
      assembled.set(sid, { sheetsOut, wbDigest: null, isConcat: false });
      wbJobs.push({ sid, pieces });
    }
  }

  if (wbJobs.length > 0) {
    onEvent({ type: 'log', message: `Condensing ${wbJobs.length} workbook digest(s) in parallel...` });
    await runPoolTasks(
      wbJobs.map((wj) => async () => {
        const entry = assembled.get(wj.sid)!;
        try {
          const condensed = await finalizeDigest(kcfg, wj.pieces);
          entry.wbDigest = condensed;
          entry.isConcat = false;
        } catch {
          entry.wbDigest = wj.pieces.join('\n\n').slice(0, KB_DIGEST_CAP);
          entry.isConcat = true;
        }
      }),
      kcfg.max_workers
    );
  }

  const summary: Record<string, KnowledgeBaseData> = {};
  for (const [sid, entry] of assembled.entries()) {
    const s = plans.get(sid)!.source;
    const allSheetsPresent = s.sheets.every((sh) => Boolean(entry.sheetsOut[sh]));
    const noFailed = Object.values(entry.sheetsOut).every((v) => !v.failed_batches || v.failed_batches.length === 0);
    const data: KnowledgeBaseData = {
      source_id: sid,
      file_name: s.file_name,
      file_path: s.file_path,
      model: kcfg.model,
      built_at: nowTimestamp(),
      complete: allSheetsPresent && noFailed,
      wb_is_concat: entry.isConcat,
      workbook_digest: entry.wbDigest || '',
      sheets: entry.sheetsOut,
    };
    saveKb(sid, data);
    summary[sid] = data;
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  onEvent({ type: 'log', message: `Finished in ${elapsed}s (${total} LLM batch calls).` });
  return summary;
}

// =====================================================
// CONVERSATION MEMORY & PROMPT BUILDERS
// =====================================================

function truncate(text: string, limit: number): string {
  const t = text || '';
  return t.length <= limit ? t : t.slice(0, limit) + ' …[truncated]';
}

export function buildHistoryBlock(cfg: EffectiveConfig, turns: ChatTurn[], summary: string): string {
  if (!cfg.memory_enabled || !turns.length) return '';
  let budget = cfg.memory_chars;
  const parts: string[] = [];

  if (summary) {
    const s = `SUMMARY OF EARLIER PARTS OF THE CONVERSATION:\n${summary.slice(0, Math.max(500, Math.floor(budget / 3)))}`;
    parts.push(s);
    budget -= s.length;
  }

  const recent: string[] = [];
  const real = turns.filter((t) => t.mode !== 'Assistant');
  for (const t of real.slice(-cfg.memory_turns).reverse()) {
    const piece = `User: ${t.question}\nAssistant: ${truncate(t.answer, cfg.memory_answer_chars)}`;
    if (recent.length > 0 && piece.length > budget) break;
    recent.push(piece);
    budget -= piece.length;
  }
  parts.push(...recent.reverse());
  return parts.join('\n\n');
}

export async function contextualizeQuestion(cfg: EffectiveConfig, question: string, history: string): Promise<string> {
  if (!(cfg.memory_enabled && cfg.rewrite_followups && history && assistant.looksLikeFollowup(question))) {
    return question;
  }
  const prompt = `Given the conversation below and the user's latest message, rewrite the latest message
as ONE standalone question that can be understood without the conversation.
Resolve pronouns and references ("it", "that sheet", "the second one", "same for March",
"compare with the previous result"). Keep every name, identifier, date and number.
If the message is already standalone, return it unchanged.
Output ONLY the rewritten question, nothing else.

CONVERSATION:
${history}

LATEST MESSAGE:
${question}

STANDALONE QUESTION:`;
  try {
    const text = (await askNvidiaText(cfg, prompt, 300)).trim().replace(/^"|"$/g, '').trim();
    return text || question;
  } catch {
    return question;
  }
}

export async function updateMemorySummary(
  cfg: EffectiveConfig,
  turns: ChatTurn[],
  oldSummary: string,
  summarizedCount: number
): Promise<{ summary: string; summarizedCount: number } | null> {
  if (!cfg.memory_enabled) return null;
  const foldEnd = turns.length - cfg.memory_turns;
  if (foldEnd <= summarizedCount) return null;

  const toFold = turns.slice(summarizedCount, foldEnd);
  const transcript = toFold
    .map((t) => `User: ${t.question}\nAssistant: ${truncate(t.answer, 4000)}`)
    .join('\n\n');

  const prompt = `You maintain the long-term memory of a conversation about Excel data.
Update the summary below by merging in the new conversation turns.
Keep: what the user asked, key findings, exact numbers, identifiers, file/sheet names,
Excel row references, conclusions, and any user preferences or instructions.
Drop filler. Max ~500 words. Output only the updated summary.

CURRENT SUMMARY:
${oldSummary || '(empty)'}

NEW TURNS TO MERGE:
${transcript}

UPDATED SUMMARY:`;
  try {
    const newSummary = (await askNvidiaText(cfg, prompt, 800)).trim();
    if (newSummary) {
      return { summary: newSummary, summarizedCount: foldEnd };
    }
  } catch {
    // retried automatically on next turn
  }
  return null;
}

function conversationSection(history: string, original: string, standalone: string): string {
  let s = '';
  if (history) {
    s +=
      'CONVERSATION SO FAR (earlier turns; use for context and to resolve references. ' +
      `Facts about the data must still come from the data/digests below):\n${history}\n\n`;
  }
  s += `CURRENT USER QUESTION:\n${original}\n`;
  if (standalone.trim() !== original.trim()) {
    s += `\n(Interpreted as the standalone question: ${standalone})\n`;
  }
  return s;
}

function formatExcerpts(points: VectorPoint[], budgetChars: number): { text: string; count: number } {
  const parts: string[] = [];
  let used = 0;
  let count = 0;
  for (const p of points) {
    const d = p.payload;
    const piece = `### FILE: ${d.file_name} | SHEET: ${d.sheet_name} | ROWS ${d.start_row}-${d.end_row}\n${d.text || ''}`;
    if (used + piece.length > budgetChars) break;
    parts.push(piece);
    used += piece.length;
    count++;
  }
  return { text: parts.join('\n\n'), count };
}

function formatPromptAnalysisContext(analysis?: PromptAnalysis): string {
  if (!analysis) return '';
  const lines: string[] = [`DETECTED INTENT: ${analysis.intent}`];
  if (analysis.loanType) lines.push(`REQUESTED LOAN TYPE: ${analysis.loanType}`);
  if (analysis.lenders.length > 0) lines.push(`TARGET LENDERS: ${analysis.lenders.join(', ')}`);
  if (analysis.months.length > 0) lines.push(`TARGET MONTHS: ${analysis.months.join(', ')}`);
  if (analysis.pocs.length > 0) lines.push(`MENTIONED POCs/NAMES: ${analysis.pocs.join(', ')}`);
  if (analysis.statuses.length > 0) lines.push(`MENTIONED STATUSES: ${analysis.statuses.join(', ')}`);
  const profEntries = Object.entries(analysis.profile).filter(([, v]) => Boolean(v));
  if (profEntries.length > 0) {
    lines.push(`EXTRACTED BORROWER PROFILE: ${profEntries.map(([k, v]) => `${k}=${v}`).join('; ')}`);
  }
  return `\nPROMPT ANALYSIS CONTEXT:\n${lines.join('\n')}\n`;
}

function extractEffectiveRateQuickRef(verifiedAnalytics?: string): string {
  if (!verifiedAnalytics) return '';
  const start = verifiedAnalytics.indexOf('## VERIFIED EFFECTIVE INTEREST RATE TABLE');
  if (start < 0) return '';
  const rest = verifiedAnalytics.slice(start);
  const nextHeading = rest.indexOf('\n## ', 10);
  const tableBlock = (nextHeading > 0 ? rest.slice(0, nextHeading) : rest).trim();
  const lines: string[] = [];
  for (const row of tableBlock.split('\n')) {
    if (!row.startsWith('|') || row.startsWith('| Lender') || row.startsWith('|---')) continue;
    const cols = row.split('|').map((c) => c.trim());
    if (cols.length >= 6 && cols[1] && cols[5]) {
      lines.push(`- **${cols[1]}**: ${cols[5]}`);
    }
  }
  if (!lines.length) return '';
  return [
    'MANDATORY GROUND-TRUTH EFFECTIVE INTEREST RATES BY LENDER (COPY DIRECTLY INTO YOUR TABLES & TEXT — NEVER WRITE THAT POLICY OR interest_rates.xlsx LACKS THESE):',
    ...lines,
  ].join('\n');
}

function buildAuditOutputInstructions(analysis?: PromptAnalysis, verifiedAnalytics?: string): string {
  const intent = analysis?.intent || 'general_workbook';
  const rateQuickRef = extractEffectiveRateQuickRef(verifiedAnalytics);
  const isProfessionalLoan = analysis?.loanType === 'Professional Loan';
  const profLoanRule = isProfessionalLoan
    ? [
        '**MANDATORY RULE: PROFESSIONAL LOAN ELIGIBILITY (APPLIES EXCLUSIVELY TO PROFESSIONAL LOANS)**:',
        '  - **Separate Cash vs. Income (Other Than Cash) from CAM**: From any attached or KB CAM file, explicitly list (1) **Cash Income** (e.g., CASH consultancy / cash clinic fees) marked clearly as **EXCLUDED — NOT considered**, and (2) **Income (Other Than Cash)** (e.g., `ACCOUNT` salary, bank-credited consultancy/hospital payouts, ITR/Form 26AS/16A, verified non-cash credits).',
        '  - **Do NOT Consider Cash Income**: Never include Cash income when calculating or assessing the customer’s income eligibility, FOIR, or income multipliers for a Professional Loan. If the raw CAM `TOTAL MONTHLY INCOME` or `FOIR (%)` included Cash, explicitly call out the raw CAM figure and **override** it with the recalculated non-cash figure.',
        '  - **FOIR Calculated Strictly on Income (Other Than Cash)**: Compute `Recalculated FOIR = Existing Monthly EMI ÷ Monthly Income (Other Than Cash)`. Use ONLY this non-cash income and recalculated FOIR for all Income/FOIR/ABB/ITR-based lender evaluations.',
        '  - **Verify Qualifying Professional Degree / Educational Qualification Per Lender**: Professional Loan eligibility MUST be evaluated based on the customer’s qualifying professional degree or educational qualification (`Degree Basis*` / Degree Programme / Doctor Scorecard / Degree Surrogate / Vintage Matrix from Tier 1 policies). Explicitly verify whether the customer holds a degree that meets **each respective lender’s** Professional Loan requirements—if the degree is not accepted by a lender, mark it `Not Eligible (Degree Not Accepted)`; if missing/unverified, request verification. Clearly note `*` conditions (accepted degree, practice/work vintage, employment type such as Salaried vs. Self-Employed/Consultant, CIBIL, USL count, and enquiry/banking rules).',
        '  - **Exclusivity & Full KB Context**: This Cash-exclusion and qualifying-degree requirement applies **exclusively to Professional Loans** (other loan categories follow their own income assessment policies). Base decisions primarily on **Tier 1 Lender Policies**, use **Tier 1B Average Bank Interest Rates** as secondary ROI fallback where policy omits ROI, and cross-check **Tier 2 MIS Trackers & Existing KB CAMs** for practical approval/rejection context.',
      ].join('\n')
    : analysis?.loanType && analysis.loanType !== 'All Loan Types'
    ? `**Loan Category Boundary Rule (Professional Loan Exclusivity)**: The Professional Loan Cash-exclusion rule and qualifying-degree (\`Degree Basis\\*\`) restriction apply **exclusively to Professional Loans**. For **${analysis.loanType}**, do NOT automatically exclude cash income or enforce Professional Loan degree rules—follow the respective lender’s **${analysis.loanType}** income assessment and eligibility policies.`
    : '';

  const runningLoanRule =
    intent === 'eligibility_match' || intent === 'document_audit' || intent === 'general_workbook'
      ? [
          '**MANDATORY EXISTING RUNNING LOANS & BAJAJ MUTUAL RESTRICTION (APPLIES TO ALL LOAN PRODUCTS)**:',
          '  0. **CAM Layout Rule (`LOGGED IN` ≠ Active Loan; Check Right-Side `MEMBER NAME` Section Only)**: In CAM sheets, **`LOGGED IN`** (on the left, e.g. Row 3) ONLY means the bank(s)/NBFC(s) where F2 is **trying to apply / logging in this application**—it does **NOT** mean the customer currently has a loan there. NEVER treat `LOGGED IN` as an existing active loan, NEVER mark a lender `Conditional — Verify Active Status` because of `LOGGED IN`, and NEVER trigger the Bajaj mutual restriction from `LOGGED IN`. The customer’s actual **active running loans** and their banks/NBFCs are located **ONLY on the right side of the CAM under the `MEMBER NAME` section** (and all details about those active loans—`OWNERSHIP`, `TRADELINES`, `SANCTION AMOUNT`, `CURRENT BALANCE`, `EMI AMOUNT`, `START`, `Tenure`, `Ending Date`, and `TOTAL / Secured / Unsecured` summary—are around that section).',
          '  1. **Existing Unsecured Loan Restriction* (Same-Institution & 12-Month Top-Up Check)**: Before recommending any lender for an unsecured loan (including Professional Loan, Personal Loan, Business Loan, Unsecured OD), check all active running loans from the right-side `MEMBER NAME` tradelines section (or user-provided loan history). If the customer already has an **active unsecured loan** with a bank/financial institution, **DO NOT recommend another NEW unsecured loan from that same institution**. Always check the existing unsecured loan’s running tenure (elapsed months since `START` date) before determining whether a top-up option can be recommended:\n' +
          '     - **Running > 12 months**: Still **DO NOT recommend a new unsecured loan** from that institution, **however** note that the institution **may offer a *top-up loan* instead** (`No New Unsecured Loan — Top-Up Option Only (>12 Mo Running)`).\n' +
          '     - **Running ≤ 12 months** (or start date / running tenure is unknown): **DO NOT recommend a new unsecured loan AND DO NOT assume a top-up is available** (`Excluded — Active Unsecured Loan ≤ 12 Mo: No New Loan or Top-Up`).\n' +
          '     - If a tradeline’s lender or active/closed status is unknown, **request verification before making a recommendation**.',
          '  1B. **Previous Loan History & Internal Banking Records (Closed Loans & Internal Bounces)**:\n' +
          '     - Before recommending a loan from a particular bank/FI, check whether the customer has **previously taken a loan** (including closed loans) from that same institution.\n' +
          '     - **Do NOT automatically assume that a closed loan makes the customer eligible** for a new loan at that institution. If the closed previous loan experienced **internal payment bounces or repayment irregularities**, that bank may consider the customer **ineligible** internally.\n' +
          '     - Whenever previous internal bounces or repayment irregularities are reported, **flag the case for lender-specific eligibility verification** before recommending that institution (e.g., `Conditional — Verify Internal Repayment/Bounce History`).\n' +
          '     - **Do NOT treat internal bounces as an automatic rejection across all banks**—other financial institutions may still be considered based on their own respective policies.',
          '  1C. **Car Refinance as an Alternative Loan Option***:\n' +
          '     - If a customer has multiple active loans from different banks/financial institutions including an **active car or auto loan** (or qualifies for any loan category under available policies and has an active car/auto loan), additionally evaluate **Car Refinance** as an alternative financing option.\n' +
          '     - Assess Car Refinance based on the vehicle’s **Insured Declared Value (IDV)** and applicable lender policies: indicative loan amount is **150% to 200% of the vehicle’s IDV** (subject to lender approval and LTV limits), and indicative interest rate is **13% to 15% p.a.** (subject to the lender’s actual offer).\n' +
          '     - **Mandatory Chatbot Interaction when an active car or auto loan exists**: If the customer has NOT yet provided their vehicle details and IDV in the conversation, explicitly ask:\n' +
          '       1. *What car do you currently own? Please provide the make, model and variant.*\n' +
          '       2. *What is the insured declared value (IDV) mentioned in your vehicle insurance policy?*\n' +
          '       If the customer HAS provided the IDV, compute `150% × IDV` to `200% × IDV` (at 13%–15% p.a. indicative) and assess whether Car Refinance is suitable (comparing against current auto loan balance and overall eligibility).',
          '  1D. **Credit Card / Loan on Credit Card Obligation (Minimum +5% Added to FOIR %)**:\n' +
          '     - If the customer has an active **Credit Card** (or active **Loan on Credit Card** without a separate rupee EMI), add a **minimum 5% obligation directly to the customer’s FOIR percentage** (`Effective FOIR % = Base EMI FOIR % + 5%`, minimum `5%` even when term-loan EMI is `₹0`) instead of ignoring the running credit card.\n' +
          '     - Apply this +5% FOIR obligation consistently wherever the applicable lender eligibility policy assesses existing financial obligations / FOIR.\n' +
          '     - **Important**: Do **NOT** confuse this 5% FOIR obligation with the actual rupee EMI; treat it directly as a +5% obligation in the FOIR % calculation.',
          '  1E. **Common Policy Gates (NMC Verification, Recent Funding Limit, Consultancy & Post-Registration Experience)**:\n' +
          '     - **NMC Verification (Compulsory)** for doctor policies; **Experience on Degree** is measured **after registration** (`Registration Year`).\n' +
          '     - **Recent Funding Limit**: Applicant should **NOT have more than 2 recent fundings within 3 months** and **NOT more than 3 recent fundings within 6 months** (check CAM tradeline `START` dates first; flag breach if exceeded, or note if unavailable).\n' +
          '     - Also factor in **CIBIL score, Age, Enquiry count (3M/6M), Consultancy availability, Professional income (non-cash for Professional Loan), and 6M ABB (when banking-based policies apply)**.',
          '  2. **Special Bajaj Finance & Bajaj Markets Mutual Restriction**: If the applicant has an active running loan from **Bajaj Markets** (in the right-side `MEMBER NAME` section), **DO NOT recommend a new loan from Bajaj Finance** (and only check a Bajaj Markets top-up if that Bajaj Markets unsecured loan has been running > 12 months). If the applicant has an active running loan from **Bajaj Finance** (in the right-side `MEMBER NAME` section), **DO NOT recommend a new loan from Bajaj Markets** (and only check a Bajaj Finance top-up if that Bajaj Finance unsecured loan has been running > 12 months). Treat Bajaj Finance and Bajaj Markets as **mutually restricted**—never bypass this restriction by recommending the other Bajaj platform; evaluate eligible alternative lenders outside these two platforms. Remember: `LOGGED IN: bajaj` alone is NOT an active Bajaj loan.',
          '  3. **Mandatory 6-Step Recommendation Priority**: Always follow this exact sequence before recommending any lender: (1) Identify all active running loans strictly from the right-side `MEMBER NAME` section (ignoring `LOGGED IN` as an existing loan) → (2) Identify each lender, loan category (Secured vs. Unsecured), and running tenure (`START` date → elapsed months) → (3) Block new unsecured loans for every lender with an active unsecured loan (allowing **Top-Up check ONLY if running > 12 months**; **never** assuming top-up if ≤ 12 months or unknown) → (4) Apply the Bajaj Finance–Bajaj Markets mutual restriction → (5) Evaluate credit score, documented income (excluding Cash for Professional Loan), repayment history & policy eligibility → (6) Recommend only eligible alternative lenders (plus clearly separated >12-month Top-Up options if applicable).',
        ].join('\n')
      : '';

  const common = [
    ...(runningLoanRule ? [runningLoanRule] : []),
    ...(profLoanRule ? [profLoanRule] : []),
    '**Strict Zero-Hallucination Policy Rule**: Answer using ONLY verified facts from the provided Knowledge Base files. NEVER invent, guess, estimate, or bring in bank policies, interest rates, fees, CIBIL scores, or rules from outside memory. If a non-rate eligibility field (such as FOIR, enquiry cap, age, or ticket size) is not present in a lender’s `[POLICY CHECKER]` block, write clearly: `Not mentioned in policy`. **Exceptions**: (1) **Interest Rate / ROI** — whenever a bank’s Official Policy omits ROI, ALWAYS use the secondary rate from `interest_rates.xlsx` (`TIER 1B` / Ground-Truth Effective Rates below) labeled `(from Average Interest Rates table — not in policy)`, and NEVER write that `interest_rates.xlsx` lacks rates when a rate appears in `GROUND-TRUTH EFFECTIVE INTEREST RATES BY LENDER` below; (2) **Car Refinance Indicative Guidelines** — when exploring Car Refinance as an alternative option for a borrower with an active car/auto loan, quote the authorized indicative benchmarks (**150%–200% of vehicle IDV** and **13%–15% p.a.**, clearly marked as indicative and subject to lender approval, LTV limits, and actual lender offer).',
    '**Hierarchy — Official Policies First; Average Bank Interest Rates Table as Secondary Fallback; MIS & CAM Only Afterwards**: Always write the main **Official Policy** answer strictly from `TIER 1 — AUTHORITATIVE LENDER POLICIES`. For **Interest Rate / ROI**: (a) **Official Policy Interest Rate (`TIER 1`) is ALWAYS Primary**—use the policy ROI wherever it is given; (b) **Where a bank’s policy does NOT mention an interest rate (`Not mentioned in policy`)**, take the matching Bank + Loan Type rate from `TIER 1B — AVERAGE BANK INTEREST RATES` as **secondary interest rate**, and **explicitly state that this interest rate is NOT from the official policy — it is from the Average Bank Interest Rates table**; (c) Whenever the user searches or asks about bank interest rates / ROI comparison, display the **Average Bank Interest Rates** table clearly alongside any Primary Policy Rates; (d) Use `TIER 2` MIS & CAM only for secondary operational context after policies, explicitly marked as not from official policies.',
    '**Unbiased CAM Evaluation (Do Not Anchor on Existing Credit Remarks)**: When evaluating a borrower CAM or recommending lenders for a CAM case, extract the borrower’s raw objective metrics (Degree/Profession, CIBIL score, Experience/Vintage, Age, Income/ITR/Salary, ABB, Obligations/EMIs, Unsecured Loans from the right-side `MEMBER NAME` section, Enquiries, DPDs/Bounces) and test them fairly from first principles against **EVERY uploaded Lender Policy**. NEVER copy or rely solely on the CAM’s existing `Credit Remarks`, `Case Eligibility`, or `LOGGED IN` target bank (`LOGGED IN` only shows where we are trying to apply, NOT an active loan)—state clearly if other lenders also qualify or if the remark differs from policy rules. Present the most relevant options ranked best-to-worst fit in a single concise comparison table.',
    '**Write for Easy Reading (Plain Everyday English)**: Explain policies so anyone (even without banking jargon) can understand them immediately. Briefly expand abbreviations the first time they appear (e.g., `FOIR` = share of income going to EMIs, `USL` = existing unsecured loans, `Vintage` = years in practice/business, `TAT` = turnaround time, `BT` = balance transfer) while keeping every verified figure (`₹`, `%`, years, CIBIL) 100% exact.',
    '**Never Repeat Identical Placeholder Rules or Fabricated Caps Across Lenders**: When building a multi-lender table, NEVER invent uniform boilerplate thresholds across banks (such as inventing `FOIR ≤ 55%`, `Enquiries ≤ 4 in 6M`, or `10.50%–16.00%` rates where a lender’s `[POLICY CHECKER]` block does not state them). Inspect each lender’s own `[POLICY CHECKER]` block in `TIER 1` separately and copy THAT lender’s exact published numbers (for example, `BAJAJ_MARKET_DR_PROFESSIONAL_LOAN.xlsx` explicitly allows `MBBS, MD, MS, ..., PG Diploma`, while `ABFL`/`Bandhan` restrict degrees separately). Write `Not mentioned in policy` whenever FOIR, enquiry cap, or age is omitted by that lender’s policy sheet. For **Interest Rate**, strictly copy from `VERIFIED EFFECTIVE INTEREST RATE TABLE` (Policy ROI primary; `interest_rates.xlsx` fallback where policy says `Not mentioned in policy`).',
    '**Concise, Non-Repetitive Output (No Overwhelming Dumps)**: Keep answers concise, clear, and easy to understand. Avoid lengthy explanations, repeated sections, raw MIS dumps, or listing every policy condition and internal eligibility rule. Present only the most relevant options, state ineligible reasons briefly, and ask only the specific questions needed to proceed.',
    '**Start With a Quick Answer + Clean Citations**: Open with a crisp 2–3 sentence **Summary** giving the direct takeaway first, then use one clean comparison table and brief bullets. Keep citations compact (e.g. workbook name or short source note only where needed).',
  ];

  let specific: string[];
  if (intent === 'eligibility_match' || intent === 'document_audit') {
    specific = [
      'Follow **Rule: Concise and Structured Eligibility Results** strictly — NEVER repeat the same lenders across multiple tables/lists, NEVER dump raw MIS statistics, and NEVER overwhelm the user with every policy condition or internal eligibility rule. Organize cleanly in this exact compact format:',
      isProfessionalLoan
        ? '1. **Quick Summary** (2–4 concise sentences): State the eligible loan category, top recommended lender(s), and a 1-line verified profile/FOIR takeaway (`Income Other Than Cash` used, Cash income excluded, +5% Credit Card FOIR applied if active credit cards exist, and qualifying degree verified — do NOT print a long internal calculation table or rule checklist).'
        : '1. **Quick Summary** (2–4 concise sentences): State the eligible loan category, top recommended lender(s), and the key borrower parameters driving eligibility (including +5% Credit Card FOIR if active credit cards exist).',
      '2. **Eligible & Alternative Loan Options** *(ONE simple comparison table, ordered Best Fit → Worst Fit, showing ONLY the most relevant options — Eligible, Top Conditional, any >12-month Top-Up option, or Car Refinance alternative if triggered)*: Columns `Loan Category | Lender | Status / Fit | Est. Loan Amount | Interest Rate (ROI) | Key Conditions & Reason`. Include an approval fit percentage inside `Status / Fit` (e.g., `Eligible (85%)`, `Conditional (65%)`, `Top-Up Only (>12m, 55%)`, `Alternative (70%)`) so suitability is clear in one place. Mention ONLY the key conditions relevant to this applicant (verified degree fit, non-cash income/FOIR, or missing doc). Copy `Interest Rate (ROI)` strictly from `MANDATORY GROUND-TRUTH EFFECTIVE INTEREST RATES BY LENDER` (Policy ROI primary; `(Avg table — not in policy)` fallback; for Car Refinance quote `13%–15% p.a. indicative`).',
      '3. **Ineligible / Excluded Lenders** *(brief 1-line reasons only)*: In a compact bullet list (or short grouped bullets), list lenders that are ineligible or excluded and **briefly state the specific reason** in a few words (e.g., `Godrej Capital — Not Eligible (requires 2 yrs exp; applicant has 1 yr)`, `KrazyBee — Excluded (active unsecured loan ≤ 12 mo)`, `Bajaj Finance / Markets — Excluded (Bajaj mutual restriction)` or `Verify internal bounce history` if closed loan had bounces). Do NOT repeat lenders already shown in Section 2 unless clarifying an exclusion.',
      '4. **Information Needed to Proceed** *(include ONLY if additional details or documents are required)*: Ask **only the specific questions or missing items necessary to proceed** (for example, the 2 Car Refinance questions if an active car/auto loan is present and Make/Model/Variant + IDV were not yet provided, or 6-month bank statements if needed for a top recommended lender). Omit generic checklists.',
    ];
  } else if (intent === 'policy_lookup') {
    specific = [
      'Organize the response in this clear order:',
      '1. **In Simple Words (Summary)**: A clear 2–4 sentence plain-English overview of who this policy is for, loan limits, interest rate (if stated), and minimum eligibility.',
      '2. **Official Policy & Interest Rate Table**: If the user asks generally about **bank interest rates / average interest rates / ROI**, show a complete table covering all banks from `TIER 1` and `TIER 1B` with separate columns: `Bank / NBFC | Official Policy Interest Rate (Primary) | Avg Rate — Professional | Avg Rate — Personal | Avg Rate — Business | Primary / Fallback Note` (clearly stating that Average Interest Table rates are **not from official policies, they come from the Average Bank Interest Rates table**). For a standard single-lender policy lookup, use `Eligible Profiles`, `Loan Amount`, `Tenure`, `Interest Rate` (Primary Policy ROI if stated; otherwise fallback from `TIER 1B` clearly labeled `Not in official policy — from Average Bank Interest Rates table`), `Min CIBIL`, `Experience / Vintage`, `Age Limit`, `Enquiry / Existing Loan Rules`, and `Required Documents`.',
      '3. **Important Rules & Special Conditions**: Crisp bullet points in plain everyday English (highlighting exceptions, tier/city caps, or exclusions) with compact workbook row citations.',
      '4. **Missing Policy Details Observed in MIS & CAM *(Not from Official Policies)*** *(only if fields were `Not mentioned in policy`)*: For any missing parameter (such as CIBIL range, practical ticket range, or common rejection drivers), check MIS trackers and CAM records for the **same Lender and same Loan Type**, summarize what is observed in practice, and **explicitly note that this comes from MIS/CAM observations and NOT from the official policy**.',
    ];
  } else if (intent === 'mis_analytics') {
    specific = [
      'Organize the answer cleanly into these sections:',
      '1. **Executive Summary**: Clear headline findings, volumes, and months covered in plain language.',
      '2. **Performance / Status Breakdown Table**: Clean summary metrics grouped by Lender, Status, Credit/Ops POC, or Rejection Driver.',
      '3. **Key Cases & Insights**: Highlight matching cases clearly (Customer/Case ID, Lender, Status, Amount, POC, and plain-English explanation alongside quoted remarks + source citation).',
    ];
  } else if (intent === 'cross_mapping') {
    specific = [
      'Organize the answer cleanly into these sections:',
      '1. **Executive Insight**: Plain-English explanation of how MIS tracker outcomes align with the uploaded policy rules (noting any lender without an uploaded policy workbook).',
      '2. **Tracker-to-Policy Comparison Table**: Columns `Lender | Observed MIS Outcome & Remark | Published Policy Rule | Alignment / Gap | Source`.',
      '3. **Key Takeaways by Lender**: Short, readable bullets on recurring rejection drivers and policy exceptions.',
    ];
  } else if (intent === 'general_ai') {
    specific = [
      'Follow this two-step approach:',
      '1. **Check Knowledge Base First**: Review the provided Knowledge Base inventory, Verified Analytics, digests, and excerpts first. If uploaded files relate to the question, explain the findings clearly in plain everyday English with clean tables and source citations.',
      '2. **General-Purpose AI Fallback**: Only if no uploaded KB records apply and the question is general non-bank knowledge, answer helpfully and note briefly that no matching KB records were found. NEVER invent bank policies from outside memory.',
    ];
  } else {
    specific = [
      'Organize the answer cleanly into these sections:',
      '1. **Quick Answer**: Direct, easy-to-read plain-English explanation of the answer.',
      '2. **Clear Summary Table**: Clean Markdown table organizing the relevant lenders, policies, or metrics.',
      '3. **Key Details & Takeaways**: Concise, readable bullet points explaining what matters most.',
    ];
  }

  const baseList = [...common, ...specific].map((line, i) => `${i + 1}. ${line}`).join('\n');
  return rateQuickRef ? `${baseList}\n\n${rateQuickRef}` : baseList;
}

function kbPriorityScore(k: KnowledgeBaseData, analysis?: PromptAnalysis): number {
  let score = 0;
  const kind = classifySourceCategory(k.file_name);
  const lower = k.file_name.toLowerCase();

  if (analysis) {
    if ((analysis.scopeRecommendation === 'policy' || analysis.scopeRecommendation === 'policy_cam') && (kind === 'policy' || kind === 'avg_rates' || kind === 'other')) {
      score += 50;
    }
    if (analysis.scopeRecommendation === 'mis' && kind === 'mis') {
      score += 50;
    }
    if ((analysis.scopeRecommendation === 'cam' || analysis.scopeRecommendation === 'policy_cam') && kind === 'cam') {
      score += 50;
    }
    for (const l of analysis.lenders) {
      const spec = LENDER_SPECS.find((sp) => sp.label.toLowerCase() === l.toLowerCase());
      const aliases = spec ? spec.aliases : [l.toLowerCase()];
      if (aliases.some((a) => lower.includes(a) || lower.includes(a.replace('&', '')))) score += 100;
    }
    for (const m of analysis.months) {
      if (k.file_name.toUpperCase().includes(m.replace(' 2026', ''))) score += 100;
    }
  }
  if (kind === 'policy' || kind === 'other') score += 30;
  else if (kind === 'avg_rates') score += 28;
  else if (kind === 'cam') score += 10;
  return score;
}

function packBalancedDigests(
  kbs: KnowledgeBaseData[],
  digestBudget: number,
  analysis?: PromptAnalysis
): { text: string; coverageNote: string } {
  if (kbs.length === 0 || digestBudget <= 0) {
    return { text: '(none)', coverageNote: 'No knowledge digests included.' };
  }

  const ordered = [...kbs].sort((a, b) => kbPriorityScore(b, analysis) - kbPriorityScore(a, analysis));

  const fullPieces = ordered.map((k) => {
    const sheetsExtra =
      !k.wb_is_concat && Object.keys(k.sheets).length > 0
        ? '\n' +
          Object.entries(k.sheets)
            .map(([s, v]) => `### ${k.file_name} / SHEET ${s}\n${v.digest}`)
            .join('\n\n')
        : '';
    return {
      kb: k,
      kind: classifySourceCategory(k.file_name),
      full: `## WORKBOOK: ${k.file_name} [${classifySourceCategory(k.file_name).toUpperCase()}] (digest built ${k.built_at})\n${k.workbook_digest}${sheetsExtra}`,
    };
  });

  const totalLen = fullPieces.reduce((acc, p) => acc + p.full.length + 2, 0);
  if (totalLen <= digestBudget) {
    return {
      text: fullPieces.map((p) => p.full).join('\n\n'),
      coverageNote: `All ${ordered.length} workbook digests included in full.`,
    };
  }

  // Category-aware guaranteed floors so compact Policy & Product Checkers are never crowded out by large MIS trackers
  const floorFor = (kind: SourceCategory) => {
    if (kind === 'policy' || kind === 'avg_rates' || kind === 'other') return 4200;
    if (kind === 'cam') return 2200;
    return 1800;
  };
  const desiredTotal = fullPieces.reduce((acc, item) => acc + Math.min(item.full.length, floorFor(item.kind)), 0);
  const scale = desiredTotal > digestBudget ? digestBudget / Math.max(1, desiredTotal) : 1;

  const allocations = new Map<string, number>();
  let remaining = digestBudget;

  // Pass 1: allocate scaled floor per workbook so every workbook retains meaningful coverage
  for (const item of fullPieces) {
    const alloc = Math.min(item.full.length, Math.floor(floorFor(item.kind) * scale));
    allocations.set(item.kb.source_id, alloc);
    remaining -= alloc;
  }

  // Pass 2: distribute remaining budget in priority order so high-priority workbooks (and all policies) get full digests
  for (const item of fullPieces) {
    if (remaining <= 0) break;
    const cur = allocations.get(item.kb.source_id) || 0;
    const need = item.full.length - cur;
    if (need > 0) {
      const add = Math.min(need, remaining);
      allocations.set(item.kb.source_id, cur + add);
      remaining -= add;
    }
  }

  const parts: string[] = [];
  const fullNames: string[] = [];
  const trimmedNames: string[] = [];

  for (const item of fullPieces) {
    const alloc = allocations.get(item.kb.source_id) || 0;
    if (alloc >= item.full.length) {
      parts.push(item.full);
      fullNames.push(item.kb.file_name);
    } else {
      parts.push(item.full.slice(0, Math.max(300, alloc)) + '\n...[digest condensed for budget; raw excerpts below]');
      trimmedNames.push(item.kb.file_name);
    }
  }

  return {
    text: parts.join('\n\n'),
    coverageNote:
      `Full digests (${fullNames.length}): ${fullNames.join(', ') || 'none'}` +
      (trimmedNames.length ? ` | Condensed digests (${trimmedNames.length}): ${trimmedNames.join(', ')}` : ''),
  };
}

export function buildQuickPrompt(
  cfg: EffectiveConfig,
  original: string,
  standalone: string,
  kbs: KnowledgeBaseData[],
  points: VectorPoint[],
  history: string,
  analysis?: PromptAnalysis,
  kbManifest?: string,
  verifiedAnalytics?: string
): { prompt: string; nExcerpts: number } {
  const budget = Math.max(24_000, cfg.max_context_chars - history.length);
  const manifestSection = kbManifest
    ? `COMPLETE KNOWLEDGE BASE INVENTORY (all indexed files across Policies, Average Bank Interest Rates, MIS Files, CAM, and Other Product Checkers):\n${kbManifest}\n\n`
    : '';
  const maxAnalyticsBudget = Math.max(45_000, Math.floor(budget * 0.65));
  const trimmedAnalytics = verifiedAnalytics
    ? verifiedAnalytics.length > maxAnalyticsBudget
      ? verifiedAnalytics.slice(0, maxAnalyticsBudget) + '\n...[remaining detail rows omitted for budget; check digests/excerpts below]'
      : verifiedAnalytics
    : '';
  const analyticsSection = trimmedAnalytics
    ? `VERIFIED KNOWLEDGE BASE ANALYTICS (computed deterministically from actual spreadsheets — use these exact totals, monthly breakdowns, lender spellings, tradelines, and anomaly flags):\n${trimmedAnalytics}\n\n`
    : '';

  const remainingForDigestsAndExcerpts = Math.max(18_000, budget - manifestSection.length - analyticsSection.length - 6000);
  const digestBudget = Math.floor(remainingForDigestsAndExcerpts * (analyticsSection ? 0.58 : 0.65));
  const { text: digests, coverageNote } = packBalancedDigests(kbs, digestBudget, analysis);

  const excerptBudget = Math.max(4000, Math.min(55_000, remainingForDigestsAndExcerpts - digests.length));
  const { text: excerpts, count } = formatExcerpts(points, excerptBudget);
  const isGeneralAi = analysis?.intent === 'general_ai';
  const prompt = isGeneralAi
    ? `
You are an expert F2 Fintech lending policy analyst and helpful general-purpose AI assistant.

${conversationSection(history, original, standalone)}
${formatPromptAnalysisContext(analysis)}
${manifestSection}${analyticsSection}DIGEST COVERAGE: ${coverageNote}

KNOWLEDGE DIGESTS (searched first from indexed workbooks):
${digests}

RETRIEVED RAW EXCERPTS (top ${count} matching rows from Knowledge Base):
${excerpts || '(none)'}

INSTRUCTIONS:
1. **Search Knowledge Base First**: Always check the Complete Knowledge Base Inventory, Verified Analytics, digests, and raw excerpts above first. If any uploaded file relates to the question (or if the user asks what files, banks, policies, MIS months, or CAM reports are in the knowledge base), answer directly from those files and cite \`Workbook | Sheet | Row X\`.
2. **General-Purpose AI Fallback**: Only if the uploaded Knowledge Base has no matching records and the question is a general non-bank/non-workbook request (e.g., coding, general writing, general knowledge), answer helpfully using general AI knowledge.
3. **Strict Rule on Bank Policies**: NEVER invent or recall bank/lender policies, interest rates, or eligibility rules from outside memory—only report policies that exist in the provided Knowledge Base files. Note that dedicated Policy/Checker workbooks in \`Policies\` ARE standalone bank/lender policy documents.
`
    : `
You are an expert F2 Fintech lending policy auditor and Excel MIS analyst.

${conversationSection(history, original, standalone)}
${formatPromptAnalysisContext(analysis)}
${manifestSection}${analyticsSection}DIGEST COVERAGE: ${coverageNote}

KNOWLEDGE DIGESTS (prepared ONLY from the provided Knowledge Base files):
${digests}

RETRIEVED RAW EXCERPTS (top ${count} matching rows from the provided Knowledge Base files):
${excerpts || '(none)'}

INSTRUCTIONS:
1. **Strictly Grounded in Provided Knowledge Base Files**: Answer ONLY using the Complete Knowledge Base Inventory, Verified Knowledge Base Analytics, Knowledge Digests, and Raw Excerpts provided above (plus conversation history for context). Include ONLY files, banks, policies, MIS trackers, CAM reports, and product checkers present in the Knowledge Base.
2. **Trust Verified Analytics & Respect Priority Hierarchy (Policies > Avg Bank Rates Fallback > MIS/CAM)**: Treat \`TIER 1 — AUTHORITATIVE LENDER POLICIES\` as primary decision authority for every policy rule, eligibility check, loan limit, and interest rate. If a Policy does NOT mention an interest rate (\`Not mentioned in policy\`), fall back to \`TIER 1B — AVERAGE BANK INTEREST RATES\` matched by **Bank Name + Requested Loan Type**, explicitly noting it comes from the Average Bank Interest Rates sheet. Treat \`TIER 2\` MIS totals and CAM records ONLY as secondary training/operational context—NEVER let MIS volume override a policy rule and NEVER evaluate a CAM based only on its internal Credit Remark or Logged-In lender. Always evaluate raw borrower metrics objectively against ALL uploaded Policies.
3. **Synthesize Clearly & Easy to Read**: Do NOT echo raw digest text verbatim, semicolon-stuffed shorthand walls, or digest meta-notes ("source truncated", sample calculator test results inside checker workbooks). Interpret the data cleanly, expand banking shorthand into plain everyday English, follow every formatting/section structure requested by the user, and keep the explanation clear enough for any reader to understand quickly.
4. **Identify Full Knowledge Base Accurately**: Dedicated Policy & Checker workbooks listed under \`Policies\` and \`Other\` product checkers ARE real policy/product documents — never claim that standalone bank policies do not exist when they appear in the inventory or analytics above. Keep distinct legal entities separate (e.g., Bajaj Finance vs Bajaj Markets; Axis Bank vs Axis Finance; SBI vs SBI Cards) and never classify sourcing channels (\`CODE\` column like F2 FINTECH, CAT EYE, RDS) or CAM customer liabilities as confirmed F2 lending partnerships without MIS/Policy evidence.
5. **No Hallucination — Strictly KB Facts Only**: NEVER invent, assume, or pull bank/lender policies, interest rates, CIBIL cutoffs, FOIR, fees, or eligibility rules from outside memory. State ONLY facts verified in the Knowledge Base documents above; use official Policy Interest Rates primarily, and ONLY fall back to the **Average Bank Interest Rates** sheet when a policy omits ROI (explicitly noting the source). Write "Not mentioned in policy" for any parameter missing from policies.
6. If the user refers to earlier answers, stay consistent with conversation history unless the provided Knowledge Base data shows otherwise.
7. Where data conflicts or anomalies appear (flagged in \`VERIFIED KNOWLEDGE BASE ANALYTICS\`), explicitly report the conflict instead of silently picking one number.
${buildAuditOutputInstructions(analysis, verifiedAnalytics)}
`;
  return { prompt, nExcerpts: count };
}

export async function prepareFinalPrompt(
  cfg: EffectiveConfig,
  standalone: string,
  records: VectorPoint[],
  original: string,
  history: string,
  onStatus: (msg: string) => void,
  onProgress: (done: number, total: number) => void,
  analysis?: PromptAnalysis,
  kbManifest?: string,
  verifiedAnalytics?: string
): Promise<{ prompt: string | null; meta: TurnMeta }> {
  const manifestBlock = kbManifest ? `COMPLETE KNOWLEDGE BASE INVENTORY:\n${kbManifest}\n\n` : '';
  const analyticsCap = Math.max(105_000, Math.floor(cfg.max_context_chars * 0.58));
  const analyticsBlock = verifiedAnalytics
    ? `VERIFIED KNOWLEDGE BASE ANALYTICS:\n${verifiedAnalytics.slice(0, analyticsCap)}\n\n`
    : '';
  const reservedChars = manifestBlock.length + analyticsBlock.length + 14_000;
  const recordBudget = Math.max(24_000, Math.min(cfg.max_context_chars - reservedChars, 130_000));
  const batches = createBatches(records, recordBudget);
  onStatus(`Total records: ${records.length.toLocaleString()} → ${batches.length} batch(es)`);

  const meta: TurnMeta = {
    records: records.length,
    batches: batches.length,
    failed: [],
    batch_results: [],
  };

  if (batches.length === 1) {
    onStatus('All data fits in a single request; skipping map/reduce.');
    const prompt = `
You are an expert F2 Fintech lending policy auditor and Excel MIS analyst.

${conversationSection(history, original, standalone)}
${formatPromptAnalysisContext(analysis)}
${manifestBlock}EXCEL DATA (all ${records.length} retrieved records):
${batches[0][0]}

${analyticsBlock}INSTRUCTIONS:
Answer using ONLY the provided data, the Verified Policies / Knowledge Base Analytics, Knowledge Base Inventory, and conversation history:
- Prioritize **Lender Policies (Tier 1)** first for eligibility, loan limits, interest rate, CIBIL, vintage, and recommendations; use MIS/CAM history strictly as secondary operational context.
- **Zero-Fabrication Rule**: NEVER invent uniform template numbers (such as 10.50%–16.00%, 11.00%–18.00%, FOIR ≤ 55%, or ≤ 4 enquiries) across banks! Check each lender's own [POLICY CHECKER] block individually and write "Not mentioned in policy" if a field (FOIR, enquiry cap, max ticket, etc.) is absent.
- For **Interest Rates / ROI**: Copy strictly from the **VERIFIED EFFECTIVE INTEREST RATE TABLE** at the top of VERIFIED KNOWLEDGE BASE ANALYTICS — always use **Official Policy Interest Rates (TIER 1)** as primary, and whenever a bank's policy does NOT state an interest rate (e.g. Bajaj Markets, Cholamandalam, Credit Saison, IDFC, Tata Capital), use the exact rate from **TIER 1B / interest_rates.xlsx** as secondary and explicitly mention it is **from the Average Bank Interest Rates table (not in official policy)**.
- If evaluating an attached CAM or borrower document, test the borrower’s raw numbers independently against **every uploaded Lender Policy** rather than anchoring on the CAM's existing Credit Remarks or \`LOGGED IN\` field (\`LOGGED IN\` only shows banks we are trying to apply in, NOT active loans—active loans are ONLY in the right-side \`MEMBER NAME\` tradelines section).
${buildAuditOutputInstructions(analysis, verifiedAnalytics)}
`;
    return { prompt, meta };
  }

  const { results, failed } = await runParallelBatches(
    cfg,
    standalone,
    batches,
    onProgress,
    (msg) => onStatus(msg)
  );
  meta.failed = failed;
  meta.batch_results = results;

  if (results.length === 0) {
    return { prompt: null, meta };
  }

  onStatus('Combining batch results...');
  const summaries = results.map((r) => `[Batch ${r.batch} | ${r.records} records]\n${r.analysis}`);
  const combined = await hierarchicalReduce(cfg, standalone, summaries, onStatus);

  const prompt = `
You are an expert F2 Fintech lending policy auditor and Excel MIS analyst.

${conversationSection(history, original, standalone)}
${formatPromptAnalysisContext(analysis)}
${manifestBlock}ANALYSIS OF THE SUCCESSFULLY PROCESSED DATA:
${combined}

${analyticsBlock}PROCESSING INFORMATION:
Total retrieved records: ${records.length}
Total batches: ${batches.length}
Successfully processed batches: ${results.length}
Failed batches: ${JSON.stringify(failed)}

INSTRUCTIONS:
- Prioritize **Lender Policies (Tier 1)** first for eligibility, loan limits, interest rate, CIBIL, vintage, and recommendations; treat MIS/CAM history strictly as secondary operational context.
- **Zero-Fabrication Rule**: NEVER invent uniform template numbers (such as 10.50%–16.00%, 11.00%–18.00%, FOIR ≤ 55%, or ≤ 4 enquiries) across banks! Check each lender's own [POLICY CHECKER] block individually and write "Not mentioned in policy" if a field is absent.
- For **Interest Rates / ROI**: Copy strictly from the **VERIFIED EFFECTIVE INTEREST RATE TABLE** at the top of VERIFIED KNOWLEDGE BASE ANALYTICS — always use **Official Policy Interest Rates (TIER 1)** as primary, and whenever a bank's policy does NOT state an interest rate, use the exact rate from **TIER 1B / interest_rates.xlsx** as secondary and explicitly mention it is **from the Average Bank Interest Rates table (not in official policy)**.
- If evaluating a CAM or borrower document, test the borrower’s raw numbers independently against **every uploaded Lender Policy** rather than anchoring on any pre-written Credit Remarks or \`LOGGED IN\` field inside the CAM (\`LOGGED IN\` only shows banks we are trying to apply in, NOT active loans—active loans are ONLY in the right-side \`MEMBER NAME\` tradelines section).
- Explicitly disclose failed batches if any, and do not claim every record was analyzed if processing was incomplete.
- If the user refers to earlier answers, stay consistent with conversation history unless the data shows otherwise.
${buildAuditOutputInstructions(analysis, verifiedAnalytics)}
`;
  return { prompt, meta };
}

export async function runQuickAskRetrieve(
  cfg: EffectiveConfig,
  sourceIds: string[],
  standalone: string,
  searchQuery?: string,
  byId?: Map<string, SourceInfo>
): Promise<{ kbs: KnowledgeBaseData[]; points: VectorPoint[] }> {
  const kbs = sourceIds.map((s) => loadKb(s)).filter((k): k is KnowledgeBaseData => k !== null);
  let points: VectorPoint[] = [];
  if (cfg.quick_top_k > 0 && sourceIds.length > 0) {
    const queryForVectors = searchQuery || standalone;
    if (byId) {
      const groupedIds: Record<SourceCategory, string[]> = { policy: [], avg_rates: [], mis: [], cam: [], other: [] };
      for (const sid of sourceIds) {
        const info = byId.get(sid);
        const cat = info ? (info.category ?? classifySourceCategory(info.file_name)) : 'other';
        groupedIds[cat].push(sid);
      }
      const activeCats = (['policy', 'avg_rates', 'mis', 'cam', 'other'] as SourceCategory[]).filter((c) => groupedIds[c].length > 0);
      if (activeCats.length > 1) {
        const perCatTarget = Math.max(12, Math.ceil(cfg.quick_top_k / activeCats.length));
        const pools: VectorPoint[][] = [];
        for (const cat of activeCats) {
          const ids = groupedIds[cat];
          const candidateLimit = Math.max(perCatTarget * 4, 150);
          const { points: raw } = retrieveSemanticData(candidateLimit, queryForVectors, ids);
          const reranked = assistant.rerank(raw, queryForVectors, 0);
          pools.push(assistant.diversifyBySource(reranked, perCatTarget));
        }
        // Round-robin interleave across categories so Policy, MIS, and CAM excerpts stay balanced up to quick_top_k
        const merged: VectorPoint[] = [];
        let idx = 0;
        while (merged.length < cfg.quick_top_k && pools.some((p) => idx < p.length)) {
          for (const pool of pools) {
            if (idx < pool.length && merged.length < cfg.quick_top_k) {
              merged.push(pool[idx]);
            }
          }
          idx++;
        }
        points = merged;
        return { kbs, points };
      }
    }

    const candidateLimit = Math.max(cfg.quick_top_k * 4, 250);
    const { points: raw } = retrieveSemanticData(candidateLimit, queryForVectors, sourceIds);
    const reranked = assistant.rerank(raw, queryForVectors, 0);
    points = assistant.diversifyBySource(reranked, cfg.quick_top_k);
  }
  return { kbs, points };
}
