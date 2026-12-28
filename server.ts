import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import type { AssistantConfig, ChatTurn, Conversation, ScopeSelection, SourceCategory, SourceInfo, SystemStatus } from './src/types.ts';
import { classifySourceCategory, resolveSourceCategory } from './src/sourceCategory.ts';
import {
  CHATS_FILE,
  KB_DIR,
  UPLOAD_DIR,
  VECTORS_FILE,
  clearMapCache,
  deleteKb,
  getPublicSettings,
  loadConversations,
  loadKb,
  loadUploads,
  makeCfg,
  makeTitle,
  nowTimestamp,
  resolveInside,
  saveConversations,
  saveKb,
  saveRawSettings,
} from './server/storage.ts';
import {
  fetchKbDigestFromSupabase,
  fetchRawFileFromSupabase,
  flushSupabaseSync,
  getSupabaseConfig,
  hydrateStorageFromSupabase,
  isSupabaseConfigured,
  rawUploadObjectKey,
  syncChatsFromSupabase,
} from './server/supabaseStorage.ts';
import * as assistant from './server/assistant.ts';
import {
  clearSessionCookie,
  getAuthUser,
  loginUser,
  logoutRequest,
  registerUser,
  requireAuth,
  resolveChatOwner,
  setSessionCookie,
} from './server/auth.ts';
import { deleteUpload, deleteUploadsByCategory, deleteUploadsPermanent, ingestFile } from './server/ingest.ts';
import {
  getChatAttachmentPoints,
  hydrateChatAttachmentsFromSupabase,
  ingestChatAttachment,
  listChatAttachmentEntries,
  loadChatAttachments,
} from './server/chatAttachments.ts';
import {
  discoverSources,
  formatCompleteKbManifest,
  getTotalVectors,
  invalidateVectorCache,
  retrieveCompleteRecords,
  retrieveSemanticData,
  scrollAllRecords,
} from './server/vectors.ts';
import {
  askNvidiaText,
  askNvidiaStream,
  buildHistoryBlock,
  buildKb,
  buildQuickPrompt,
  checkApi,
  listAvailableModels,
  prepareFinalPrompt,
  runQuickAskRetrieve,
  updateMemorySummary,
} from './server/nvidia.ts';
import {
  LOAN_TYPE_OPTIONS,
  analyzePrompt,
  detectAvailablePolicyLoanTypes,
  detectCamHeaderLoanType,
  doesPolicyCoverLoanType,
  extractLoanType,
  formatAnalysisLabel,
  isInterestRateTableQuery,
  routeQuickSources,
} from './server/promptAnalyzer.ts';
import { isBankingPartnersPrompt } from './src/bankingPartners.ts';
import {
  buildVerifiedAnalyticsContext,
  clearWorkbookCache,
  computeLivePartnersFromKb,
  dedupeAttachedTrackerRecords,
  detectMissingPolicyGatingQuestions,
  formatCamAttachSummaryMarkdown,
  isInterestRateSource,
  parseAverageRatesSources,
  parseCamIncomeAndDegreeFromFile,
} from './server/kbAnalytics.ts';
import { enrichPartnersWithLlmPolicies } from './server/partnerExtractor.ts';

const PORT = Number(process.env.PORT) || 3001;
const app = express();
app.use(express.json({ limit: '10mb' }));
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});
app.use('/bank-logos', express.static(path.resolve(process.cwd(), 'public/bank-logos')));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024, files: 200 },
});

function initSse(res: express.Response) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
}

function sendSse(res: express.Response, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function getSystemStatus(ownerKey?: string): SystemStatus {
  const cfg = makeCfg();
  const sources = discoverSources();
  const ready = sources.filter((s) => loadKb(s.source_id) !== null);
  const allConvs = loadConversations();
  const convs = ownerKey ? allConvs.filter((c) => c.ownerId === ownerKey) : allConvs;
  const totalVectors = getTotalVectors();

  let problem: string | null = null;
  if (!cfg.api_key) {
    problem = 'Add your NVIDIA API key in Settings (or set the NVIDIA_API_KEY environment variable).';
  }

  return {
    connected: problem === null,
    problem,
    totalVectors,
    model: cfg.model || 'no model',
    memoryEnabled: cfg.memory_enabled,
    workbooksCount: sources.length,
    readyCount: ready.length,
    chatsCount: convs.length,
  };
}

// =====================================================
// AUTHENTICATION
// =====================================================

app.get('/api/auth/me', (req, res) => {
  const owner = resolveChatOwner(req, res);
  res.json({ user: owner.user });
});

app.post('/api/auth/register', (req, res) => {
  const result = registerUser(req.body || {});
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  setSessionCookie(req, res, result.token);
  res.status(201).json({ user: result.user });
});

app.post('/api/auth/login', (req, res) => {
  const result = loginUser(req.body || {});
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  setSessionCookie(req, res, result.token);
  res.json({ user: result.user });
});

app.post('/api/auth/logout', (req, res) => {
  logoutRequest(req);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

// =====================================================
// SYSTEM & STATUS
// =====================================================

app.get('/api/status', (req, res) => {
  const owner = resolveChatOwner(req, res);
  res.json(getSystemStatus(owner.ownerKey));
});

app.get('/api/partners', async (_req, res) => {
  try {
    const cfg = makeCfg();
    const sources = discoverSources();
    const basePartners = computeLivePartnersFromKb(sources);
    const partners = await enrichPartnersWithLlmPolicies(cfg, basePartners, sources, false);
    const activeInKbCount = partners.filter((p) => p.hasKbEvidence).length;
    res.json({
      partners,
      count: partners.length,
      activeInKbCount,
      sourcesCount: sources.length,
      syncedAt: nowTimestamp(),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/interest-rates', async (_req, res) => {
  try {
    const cfg = makeCfg();
    const sources = discoverSources();
    const basePartners = computeLivePartnersFromKb(sources);
    const partners = await enrichPartnersWithLlmPolicies(cfg, basePartners, sources, false);
    const avgSources = sources.filter((s) => isInterestRateSource(s));
    const policyFilesCount = sources.filter((s) => {
      const cat = s.category ?? classifySourceCategory(s.file_name);
      return (cat === 'policy' || cat === 'other') && !isInterestRateSource(s);
    }).length;

    const { rows: avgRows } = parseAverageRatesSources(avgSources);
    const extraMap = new Map<
      string,
      { name: string; prof: string; pers: string; bus: string; sources: Set<string> }
    >();
    for (const r of avgRows) {
      if (r.partnerId) continue;
      const key = r.canonicalBank.toLowerCase();
      let entry = extraMap.get(key);
      if (!entry) {
        entry = { name: r.canonicalBank, prof: '', pers: '', bus: '', sources: new Set() };
        extraMap.set(key, entry);
      }
      entry.sources.add(r.sourceFile);
      const lt = r.loanType.toLowerCase();
      if (/prof|doctor|sep/i.test(lt)) entry.prof = entry.prof || r.rateDisplay;
      else if (/pers|\bpl\b/i.test(lt)) entry.pers = entry.pers || r.rateDisplay;
      else if (/bus|senp|\bbl\b/i.test(lt)) entry.bus = entry.bus || r.rateDisplay;
    }

    const extraRows = Array.from(extraMap.entries()).map(([k, v]) => ({
      id: `extra:${k}`,
      name: v.name,
      classification: 'Lender (Avg Sheet)',
      policyRoiDetails: 'Not mentioned in policy',
      policySource: 'No policy workbook uploaded',
      avgProf: v.prof || '—',
      avgPers: v.pers || '—',
      avgBus: v.bus || '—',
      avgSource: Array.from(v.sources).join(', '),
    }));

    res.json({
      partners,
      extraRows,
      avgRateFiles: avgSources.map((s) => s.file_name),
      policyFilesCount,
      syncedAt: nowTimestamp(),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// =====================================================
// SOURCES, UPLOADS & KNOWLEDGE BASE
// =====================================================

app.get('/api/sources', (_req, res) => {
  const sources = discoverSources();
  const index = loadUploads();
  const uploads = Object.entries(index).map(([sid, info]) => {
    const resolved = resolveInside(UPLOAD_DIR, info.path);
    return {
      source_id: sid,
      name: info.name,
      path: info.path,
      category: resolveSourceCategory({ name: info.name, category: info.category }),
      added: info.added,
      chunks: info.chunks,
      exists: Boolean(resolved && fs.existsSync(resolved)),
    };
  });
  res.json({ sources, uploads });
});

app.post(
  '/api/uploads',
  requireAuth,
  (req, res, next) => {
    upload.array('files', 200)(req, res, (err) => {
      if (err) {
        const msg =
          err instanceof multer.MulterError
            ? err.code === 'LIMIT_FILE_SIZE'
              ? 'A file exceeds the 50 MB size limit.'
              : err.code === 'LIMIT_FILE_COUNT'
              ? 'Too many files in a single request (max 200).'
              : err.message
            : err instanceof Error
            ? err.message
            : String(err);
        res.status(400).json({ error: msg });
        return;
      }
      next();
    });
  },
  async (req, res) => {
    const files = (req.files as Express.Multer.File[]) || [];
    if (!files.length) {
      res.status(400).json({ error: 'No files uploaded.' });
      return;
    }
    const ids: string[] = [];
    const messages: string[] = [];
    const errors: string[] = [];

    const rawCategory = String(req.body?.category || 'auto').trim().toLowerCase();
    const category: SourceCategory | 'auto' =
      rawCategory === 'mis' ||
      rawCategory === 'policy' ||
      rawCategory === 'cam' ||
      rawCategory === 'avg_rates' ||
      rawCategory === 'other'
        ? rawCategory
        : 'auto';

    for (const f of files) {
      try {
        const result = await ingestFile(f.originalname, f.buffer, category);
        ids.push(result.sourceId);
        messages.push(result.message);
      } catch (err) {
        errors.push(`${f.originalname}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    res.json({ ids, messages, errors });
  }
);

app.get('/api/uploads/:sourceId/download', async (req, res) => {
  const sid = decodeURIComponent(req.params.sourceId);
  const index = loadUploads();
  const info = index[sid];
  if (!info) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  const resolved = resolveInside(UPLOAD_DIR, info.path);
  if (resolved && fs.existsSync(resolved)) {
    res.download(resolved, info.name);
    return;
  }
  // Fallback: fetch straight from Supabase Storage if not cached locally
  try {
    const digest = sid.replace(/^upload:/i, '').trim();
    const remoteKey = info.remote_path || rawUploadObjectKey(digest, info.name);
    const buf = await fetchRawFileFromSupabase(remoteKey, resolved || undefined);
    if (buf) {
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(info.name)}"`);
      res.send(buf);
      return;
    }
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }
  res.status(404).json({ error: 'File missing in storage.' });
});

app.delete('/api/uploads/:sourceId', requireAuth, async (req, res) => {
  const sid = decodeURIComponent(req.params.sourceId);
  const removed = await deleteUpload(sid);
  res.json({ ok: removed });
});

const handleBulkDeleteUploads = async (req: express.Request, res: express.Response) => {
  const category = req.body?.category;
  if (
    category === 'mis' ||
    category === 'policy' ||
    category === 'cam' ||
    category === 'avg_rates' ||
    category === 'other'
  ) {
    const deletedIds = await deleteUploadsByCategory(category);
    res.json({ ok: true, deletedIds, deletedCount: deletedIds.length });
    return;
  }
  const sourceIds = Array.isArray(req.body?.sourceIds) ? (req.body.sourceIds as string[]) : [];
  if (!sourceIds.length) {
    res.status(400).json({ error: 'Provide sourceIds or a category to delete permanently.' });
    return;
  }
  const deletedIds = await deleteUploadsPermanent(sourceIds);
  res.json({ ok: true, deletedIds, deletedCount: deletedIds.length });
};

app.delete('/api/uploads', requireAuth, handleBulkDeleteUploads);
app.post('/api/uploads/delete', requireAuth, handleBulkDeleteUploads);

app.get('/api/kb/:sourceId', async (req, res) => {
  const sid = decodeURIComponent(req.params.sourceId);
  let kb = loadKb(sid);
  if (!kb) {
    try {
      const remoteKb = await fetchKbDigestFromSupabase<NonNullable<typeof kb>>(sid);
      if (remoteKb) {
        saveKb(sid, remoteKb);
        kb = remoteKb;
      }
    } catch {
      // ignore and return 404 below
    }
  }
  if (!kb) {
    res.status(404).json({ error: 'Knowledge base digest not found.' });
    return;
  }
  res.json(kb);
});

app.delete('/api/kb', requireAuth, async (req, res) => {
  const sourceIds = Array.isArray(req.body?.sourceIds) ? req.body.sourceIds : [];
  for (const sid of sourceIds) {
    if (typeof sid === 'string') deleteKb(sid);
  }
  await flushSupabaseSync();
  res.json({ ok: true });
});

app.post('/api/kb/build', requireAuth, async (req, res) => {
  initSse(res);
  try {
    const cfg = makeCfg();
    if (!cfg.api_key) {
      sendSse(res, 'error', { message: 'Add your NVIDIA API key in Settings before building knowledge bases.' });
      res.end();
      return;
    }

    const mode = req.body?.mode as 'selected' | 'missing' | 'first_n';
    const sourceIds = Array.isArray(req.body?.sourceIds) ? (req.body.sourceIds as string[]) : [];
    const firstN = Math.max(1, Number(req.body?.firstN) || 5);
    const skipReady = req.body?.skipReady !== false;
    const force = Boolean(req.body?.force);

    const allSources = discoverSources();
    const byId = new Map(allSources.map((s) => [s.source_id, s]));

    let toBuild: SourceInfo[] = [];
    if (mode === 'selected') {
      toBuild = sourceIds.map((id) => byId.get(id)).filter((s): s is NonNullable<typeof s> => Boolean(s));
    } else if (mode === 'missing') {
      toBuild = allSources.filter((s) => s.kb_status !== 'Ready');
    } else if (mode === 'first_n') {
      toBuild = allSources.slice(0, firstN);
      if (skipReady && !force) {
        toBuild = toBuild.filter((s) => s.kb_status !== 'Ready');
      }
    }

    if (toBuild.length === 0) {
      sendSse(res, 'log', { message: 'No workbooks need building for this selection.' });
      sendSse(res, 'done', { built: 0 });
      res.end();
      return;
    }

    sendSse(res, 'log', { message: `Building knowledge for ${toBuild.length} workbook(s)...` });
    const summary = await buildKb(
      cfg,
      toBuild,
      (ev) => {
        sendSse(res, ev.type, ev);
      },
      force
    );

    for (const s of toBuild) {
      const data = summary[s.source_id];
      if (!data) {
        sendSse(res, 'log', { message: `${s.file_name}: nothing could be built.` });
      } else if (!data.complete) {
        sendSse(res, 'log', {
          message: `${s.file_name}: incomplete (some batches failed). Click build again; finished work is reused.`,
        });
      } else {
        sendSse(res, 'log', { message: `${s.file_name} ready.` });
      }
    }
    await flushSupabaseSync();
    sendSse(res, 'done', { built: Object.keys(summary).length });
  } catch (err) {
    sendSse(res, 'error', { message: err instanceof Error ? err.message : String(err) });
  } finally {
    res.end();
  }
});

// =====================================================
// CONVERSATIONS & CHAT
// =====================================================

function getLanOrigin(req: express.Request): string {
  const hostHeader = (req.get('host') || '').trim();
  if (hostHeader && !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(hostHeader)) {
    return `${req.protocol}://${hostHeader}`;
  }
  const nets = os.networkInterfaces();
  let fallbackIp = '';
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (/wi-?fi|wlan|ethernet/i.test(name) && !/vethernet|virtual|vmware|vbox|hyper-v/i.test(name)) {
        return `http://${addr.address}:${PORT}`;
      }
      if (!fallbackIp && !addr.address.startsWith('169.254.')) {
        fallbackIp = addr.address;
      }
    }
  }
  if (fallbackIp) return `http://${fallbackIp}:${PORT}`;
  return `http://${hostHeader || `localhost:${PORT}`}`;
}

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
    if (!trimmed) {
      i++;
      continue;
    }
    if (/^---+$/.test(trimmed)) {
      out.push('<hr/>');
      i++;
      continue;
    }
    if (trimmed.startsWith('### ')) {
      out.push(`<h3>${formatInlineMarkdownHtml(trimmed.slice(4))}</h3>`);
      i++;
      continue;
    }
    if (trimmed.startsWith('## ')) {
      out.push(`<h2>${formatInlineMarkdownHtml(trimmed.slice(3))}</h2>`);
      i++;
      continue;
    }
    if (trimmed.startsWith('# ')) {
      out.push(`<h1>${formatInlineMarkdownHtml(trimmed.slice(2))}</h1>`);
      i++;
      continue;
    }
    if (trimmed.startsWith('|')) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        tableLines.push(lines[i].trim());
        i++;
      }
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

app.get('/api/network-origin', (req, res) => {
  res.json({ origin: getLanOrigin(req) });
});

app.get('/share/chat/:id', async (req, res) => {
  const id = req.params.id;
  await syncChatsFromSupabase(CHATS_FILE).catch(() => {});
  const conv = loadConversations().find((c) => c.id === id);
  if (!conv || !conv.turns.length) {
    res.status(404).send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Chat Not Found</title><style>body{font-family:system-ui,sans-serif;background:#071715;color:#e2e8f0;padding:32px;text-align:center}a{color:#2dd4bf}</style></head><body><h2>Conversation Not Found</h2><p>This shared chat could not be found or has no messages yet.</p><p><a href="/">Open F2 Lender Assistant</a></p></body></html>`);
    return;
  }
  const turnsHtml = conv.turns.map((t, idx) => `
    <section class="turn">
      <div class="q-card">
        <div class="q-meta">PROMPT ${idx + 1} · ${escapeHtml(t.mode || 'Quick Ask')} · ${escapeHtml(t.time || '')}</div>
        <div class="q-text">${escapeHtml(t.question)}</div>
      </div>
      <div class="a-badge">F2 LENDER ASSISTANT</div>
      <div class="a-body">${markdownToMobileHtml(t.answer)}</div>
    </section>
  `).join('\n');

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(conv.title || 'F2 Lender Assistant Report')}</title>
  <style>
    :root{color-scheme:dark}
    *{box-sizing:border-box}
    body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#061210;color:#e2e8f0;line-height:1.55}
    .topbar{position:sticky;top:0;z-index:10;background:#0b2b27;border-bottom:1px solid #134e4a;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px}
    .brand h1{margin:0;font-size:17px;color:#fff}
    .brand p{margin:2px 0 0;font-size:12px;color:#99f6e4}
    .btn{background:#14b8a6;color:#042f2e;border:none;border-radius:999px;padding:8px 14px;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}
    .wrap{max-width:860px;margin:0 auto;padding:16px}
    .turn{margin-bottom:24px;background:#0a1d1a;border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:14px}
    .q-card{background:#0f2e29;border:1px solid #115e59;border-radius:10px;padding:12px;margin-bottom:14px}
    .q-meta{font-size:11px;font-weight:700;color:#5eead4;letter-spacing:.03em;margin-bottom:4px}
    .q-text{font-size:15px;font-weight:600;color:#fff;white-space:pre-wrap}
    .a-badge{font-size:11px;font-weight:700;color:#2dd4bf;letter-spacing:.06em;border-left:3px solid #14b8a6;padding-left:8px;margin-bottom:10px}
    .a-body h1,.a-body h2,.a-body h3{color:#fff;margin:14px 0 8px}
    .a-body h2{font-size:16px}.a-body h3{font-size:14px}
    .a-body p{margin:8px 0;font-size:14px;color:#cbd5e1}
    .a-body ul{margin:8px 0;padding-left:20px;font-size:14px;color:#cbd5e1}
    .a-body li{margin:4px 0}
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
</html>`);
});

app.get('/api/chats', async (req, res) => {
  const owner = resolveChatOwner(req, res);
  await syncChatsFromSupabase(CHATS_FILE).catch(() => {});
  const conversations = loadConversations().filter((c) => c.ownerId === owner.ownerKey);
  const attachments = listChatAttachmentEntries(owner.ownerKey);
  res.json({ conversations, attachments });
});

// Public endpoint strictly for chatbox file attachments (isolated from Knowledge Base & raw uploads)
app.post(
  '/api/chat/attachments',
  (req, res, next) => {
    upload.array('files', 20)(req, res, (err) => {
      if (err) {
        const msg =
          err instanceof multer.MulterError
            ? err.code === 'LIMIT_FILE_SIZE'
              ? 'A file exceeds the 50 MB size limit.'
              : err.code === 'LIMIT_FILE_COUNT'
              ? 'Too many files in a single message (max 20).'
              : err.message
            : err instanceof Error
            ? err.message
            : String(err);
        res.status(400).json({ error: msg });
        return;
      }
      next();
    });
  },
  async (req, res) => {
    const files = (req.files as Express.Multer.File[]) || [];
    if (!files.length) {
      res.status(400).json({ error: 'No files attached.' });
      return;
    }
    const ids: string[] = [];
    const messages: string[] = [];
    const errors: string[] = [];

    const owner = resolveChatOwner(req, res);
    for (const f of files) {
      try {
        const result = await ingestChatAttachment(f.originalname, f.buffer, owner.ownerKey);
        ids.push(result.sourceId);
        messages.push(result.message);
      } catch (err) {
        errors.push(`${f.originalname}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    res.json({ ids, messages, errors });
  }
);

app.post('/api/chats/:id/rename', async (req, res) => {
  const owner = resolveChatOwner(req, res);
  const id = req.params.id;
  const title = makeTitle(String(req.body?.title || ''));
  if (!title) {
    res.status(400).json({ error: 'Title is required.' });
    return;
  }
  await syncChatsFromSupabase(CHATS_FILE).catch(() => {});
  const convs = loadConversations();
  const target = convs.find((c) => c.id === id && c.ownerId === owner.ownerKey);
  if (!target) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  target.title = title;
  saveConversations(convs);
  await flushSupabaseSync();
  res.json({ ok: true, title });
});

app.delete('/api/chats/:id', async (req, res) => {
  const owner = resolveChatOwner(req, res);
  const id = req.params.id;
  await syncChatsFromSupabase(CHATS_FILE).catch(() => {});
  const convs = loadConversations().filter((c) => !(c.id === id && c.ownerId === owner.ownerKey));
  saveConversations(convs);
  await flushSupabaseSync();
  res.json({ ok: true });
});

app.delete('/api/chats', async (req, res) => {
  const owner = resolveChatOwner(req, res);
  await syncChatsFromSupabase(CHATS_FILE).catch(() => {});
  const remaining = loadConversations().filter((c) => c.ownerId !== owner.ownerKey);
  saveConversations(remaining);
  await flushSupabaseSync();
  res.json({ ok: true });
});

app.post('/api/chats/:id/retry', async (req, res) => {
  const owner = resolveChatOwner(req, res);
  const id = req.params.id;
  await syncChatsFromSupabase(CHATS_FILE).catch(() => {});
  const convs = loadConversations();
  const target = convs.find((c) => c.id === id && c.ownerId === owner.ownerKey);
  if (!target || target.turns.length === 0) {
    res.status(404).json({ error: 'No turn to retry.' });
    return;
  }
  const popped = target.turns.pop()!;
  saveConversations(convs);
  await flushSupabaseSync();
  res.json({ question: popped.question, scope: popped.scope || null, conversation: target });
});

app.post('/api/chats/:id/attach', async (req, res) => {
  const owner = resolveChatOwner(req, res);
  const convId = req.params.id;
  const fileIds = Array.isArray(req.body?.fileIds) ? (req.body.fileIds as string[]) : [];
  if (!fileIds.length) {
    res.status(400).json({ error: 'No files provided.' });
    return;
  }

  const index = { ...loadUploads(), ...loadChatAttachments() };
  const validIds = fileIds.filter((fid) => Boolean(index[fid]));
  if (!validIds.length) {
    res.status(400).json({ error: 'Attached files were not found.' });
    return;
  }

  const names = validIds.map((fid) => index[fid].name).join(', ');
  const filePaths = validIds.map((fid) => index[fid]?.path).filter(Boolean);
  const camDetected = detectCamHeaderLoanType(filePaths);
  const parsedCams = validIds
    .map((fid) => parseCamIncomeAndDegreeFromFile(index[fid].path, index[fid].name))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));
  const isCamAttachment =
    Boolean(camDetected) ||
    parsedCams.length > 0 ||
    validIds.some((fid) => /cam|appraisal/i.test(index[fid]?.name || ''));
  const availableTypes = detectAvailablePolicyLoanTypes(discoverSources()).map((t) => `${t.loanType} (${t.files.length})`);
  const camPreviewMd = parsedCams.length > 0 ? `\n\n${formatCamAttachSummaryMarkdown(parsedCams)}` : '';

  const turn: ChatTurn = {
    question: `Attached: ${names}`,
    standalone: `Attached: ${names}`,
    answer: isCamAttachment
      ? `I've stored **${names}**.${
          camDetected ? ` The CAM header specifies **${camDetected}**.` : ''
        }${camPreviewMd}\n\nWhich **type of loan** would you like me to check policies and recommend lenders for? *(For **Professional Loan**, Cash income is excluded—only **Income (Other Than Cash)** is used to calculate FOIR, and **Degree Basis\\*** eligibility applies only to Professional Loan. Currently the Knowledge Base primarily contains ${
          availableTypes.join(', ') || 'Professional Loan'
        } policies; select a loan type below or type your question.)*`
      : `I've stored **${names}**. What would you like me to do with it? For example: summarise it, check policy rules, or choose a loan type below to evaluate lender eligibility.`,
    mode: 'Assistant',
    meta: {
      files: validIds,
      loanTypePrompt: {
        originalQuestion: `Evaluate the attached file (${names}) and recommend eligible lenders strictly from the Knowledge Base policies.`,
        attachedFileIds: validIds,
        camDetectedLoanType: camDetected,
        availableLoanTypesInKb: availableTypes,
        options: LOAN_TYPE_OPTIONS,
      },
    },
    time: nowTimestamp(),
  };

  await syncChatsFromSupabase(CHATS_FILE).catch(() => {});
  const convs = loadConversations();
  let conv = convs.find((c) => c.id === convId);
  if (conv && conv.ownerId !== owner.ownerKey) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  if (!conv) {
    conv = {
      id: convId || crypto.randomUUID().replace(/-/g, '').slice(0, 12),
      ownerId: owner.ownerKey,
      title: makeTitle(turn.question),
      created: nowTimestamp(),
      updated: nowTimestamp(),
      turns: [],
      summary: '',
      summarized_count: 0,
    };
    convs.push(conv);
  }
  conv.turns.push(turn);
  conv.updated = nowTimestamp();
  if (!conv.title) conv.title = makeTitle(turn.question);
  saveConversations(convs);
  await flushSupabaseSync();
  res.json({ conversation: conv, fileIds: validIds });
});

app.post('/api/chat/ask', async (req, res) => {
  const owner = resolveChatOwner(req, res);
  initSse(res);
  try {
    const convId = String(req.body?.conversationId || crypto.randomUUID().replace(/-/g, '').slice(0, 12));
    let question = String(req.body?.question || '').trim();
    const scope = (req.body?.scope || { mode: 'quick', sources: [], source: null, sheet: null }) as ScopeSelection;
    const attached = Array.isArray(req.body?.attached) ? (req.body.attached as string[]) : undefined;

    if (!question) {
      sendSse(res, 'error', { message: 'Please enter a question.' });
      res.end();
      return;
    }

    let maskedSecret = false;
    if (assistant.containsSecret(question)) {
      question = assistant.maskPii(question);
      maskedSecret = true;
      sendSse(res, 'toast', { message: 'A password, OTP or PIN was hidden from your message.' });
    }

    await syncChatsFromSupabase(CHATS_FILE).catch(() => {});
    const convs = loadConversations();
    let conv: Conversation | undefined = convs.find((c) => c.id === convId);
    if (conv && conv.ownerId !== owner.ownerKey) {
      sendSse(res, 'error', { message: 'Conversation not found.' });
      res.end();
      return;
    }
    if (!conv) {
      conv = {
        id: convId,
        ownerId: owner.ownerKey,
        title: makeTitle(question),
        created: nowTimestamp(),
        updated: nowTimestamp(),
        turns: [],
        summary: '',
        summarized_count: 0,
      };
      convs.push(conv);
    }

    const acfg = assistant.loadConfig();
    const cfg = makeCfg();

    const saveTurnAndFinish = async (
      answer: string,
      modeLabel: string,
      meta: ChatTurn['meta'],
      standalone: string,
      runAfterAnswer: boolean
    ) => {
      if (attached && attached.length > 0) {
        meta = { ...meta, files: attached };
      }
      const turn: ChatTurn = {
        question,
        standalone,
        answer,
        mode: modeLabel,
        meta,
        time: nowTimestamp(),
        scope,
      };
      conv!.turns.push(turn);
      conv!.updated = nowTimestamp();
      if (!conv!.title) conv!.title = makeTitle(question);
      saveConversations(convs);

      if (runAfterAnswer && cfg.api_key) {
        const updatedMem = await updateMemorySummary(cfg, conv!.turns, conv!.summary, conv!.summarized_count);
        if (updatedMem) {
          conv!.summary = updatedMem.summary;
          conv!.summarized_count = updatedMem.summarizedCount;
          saveConversations(convs);
        }
        try {
          if (assistant.loadConfig().learning_enabled && assistant.countTurn()) {
            const ownConvs = convs.filter((c) => c.ownerId === owner.ownerKey);
            const added = await assistant.reviewConversations(ownConvs, (p) => askNvidiaText(cfg, p, 600));
            if (added > 0) {
              sendSse(res, 'toast', {
                message: `${added} learning suggestion(s) waiting for approval on the Assistant page.`,
              });
            }
          }
        } catch {
          sendSse(res, 'toast', {
            message: 'Automatic chat review failed; it will be tried again after the next answer.',
          });
        }
      }

      await flushSupabaseSync();
      sendSse(res, 'done', {
        conversation: conv,
        turn,
        maskedSecret,
      });
    };

    // 1. Instant reply for greetings/help (no API key needed)
    const instant = assistant.instantReply(question, acfg);
    if (instant) {
      sendSse(res, 'token', { text: instant });
      await saveTurnAndFinish(instant, 'Assistant', {}, question, false);
      res.end();
      return;
    }

    if (!cfg.api_key) {
      sendSse(res, 'error', {
        message: 'Add your NVIDIA API key in Settings (or set the NVIDIA_API_KEY environment variable).',
      });
      res.end();
      return;
    }

    if (scope.useLatestKb) {
      invalidateVectorCache();
      clearWorkbookCache();
    }
    const uploads = { ...loadUploads(), ...loadChatAttachments() };
    let attachedFiles = (scope.files || []).filter((id) => Boolean(uploads[id]));
    const sources = discoverSources();
    const byId = new Map(sources.map((s) => [s.source_id, s]));
    const kbManifest = formatCompleteKbManifest(sources);
    const allPolicyIds = sources
      .filter((s) => {
        const cat = s.category ?? classifySourceCategory(s.file_name);
        return (cat === 'policy' || cat === 'other') && !isInterestRateSource(s);
      })
      .map((s) => s.source_id);
    const allAvgRateIds = sources
      .filter((s) => isInterestRateSource(s))
      .map((s) => s.source_id);
    const allMisIds = sources
      .filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'mis')
      .map((s) => s.source_id);
    const allCamIds = sources
      .filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'cam')
      .map((s) => s.source_id);

    // If user is replying to an immediate Loan Type or Profile clarification turn, carry over original question & attached files
    let effectiveQuestion = question;
    let explicitLoanType = (scope.loanType || '').trim() || extractLoanType(question) || undefined;
    const prevTurn = conv.turns.length > 0 ? conv.turns[conv.turns.length - 1] : null;
    const pendingClarification = prevTurn?.meta?.loanTypePrompt;
    const pendingProfileClarification = prevTurn?.meta?.profileClarificationPrompt;
    let answeredProfileClarification = false;

    if (pendingClarification) {
      const replyLoanType = extractLoanType(question) || (scope.loanType || '').trim();
      const wordCount = question.trim().split(/\s+/).length;
      if (replyLoanType && wordCount <= 10) {
        explicitLoanType = replyLoanType;
        effectiveQuestion = `${pendingClarification.originalQuestion} (Requested Loan Type: ${replyLoanType})`;
        if (pendingClarification.attachedFileIds && pendingClarification.attachedFileIds.length > 0) {
          attachedFiles = Array.from(
            new Set([...attachedFiles, ...pendingClarification.attachedFileIds.filter((id) => Boolean(uploads[id]))])
          );
        }
      }
    } else if (pendingProfileClarification) {
      answeredProfileClarification = true;
      explicitLoanType = explicitLoanType || pendingProfileClarification.loanType;
      const isSkip = /^(proceed|skip|continue|evaluate|go ahead|proceed with current details|use current|none|not available|na|n\/a)\b/i.test(
        question.trim()
      );
      effectiveQuestion = isSkip
        ? `${pendingProfileClarification.originalQuestion} (Requested Loan Type: ${explicitLoanType}; User chose to proceed with current CAM/profile details)`
        : `${pendingProfileClarification.originalQuestion} (Requested Loan Type: ${explicitLoanType}; Additional Borrower Details Provided: ${question})`;
      if (pendingProfileClarification.attachedFileIds && pendingProfileClarification.attachedFileIds.length > 0) {
        attachedFiles = Array.from(
          new Set([...attachedFiles, ...pendingProfileClarification.attachedFileIds.filter((id) => Boolean(uploads[id]))])
        );
      }
    }

    const history = buildHistoryBlock(cfg, conv.turns, conv.summary);
    if (history) sendSse(res, 'status', { message: 'Using conversation memory.' });

    sendSse(res, 'status', { message: 'Analyzing prompt intent and extracting entities...' });
    const analysis = await analyzePrompt(cfg, effectiveQuestion, history, attachedFiles.length > 0);
    if (explicitLoanType) {
      analysis.loanType = explicitLoanType;
      analysis.summaryLabel = formatAnalysisLabel(analysis);
    }
    const standalone = analysis.standalone;
    const analysisMeta = {
      intent: analysis.intent,
      lenders: analysis.lenders,
      months: analysis.months,
      loanType: analysis.loanType,
      scopeRecommendation: analysis.scopeRecommendation,
      summaryLabel: analysis.summaryLabel,
      showPartnerCards: analysis.showPartnerCards,
    };

    // Ask the user which Loan Type they want when uploading/querying a CAM or policy without specifying a loan type
    const isPolicyOrCamFlow =
      attachedFiles.length > 0 ||
      analysis.intent === 'policy_lookup' ||
      analysis.intent === 'eligibility_match' ||
      analysis.intent === 'document_audit';

    if (
      !analysis.loanType &&
      isPolicyOrCamFlow &&
      !isBankingPartnersPrompt(question) &&
      !isInterestRateTableQuery(question)
    ) {
      const attachedPaths = attachedFiles.map((id) => uploads[id]?.path).filter(Boolean) as string[];
      const qLower = question.toLowerCase();
      const matchedKbCamPaths = sources
        .filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'cam')
        .filter((s) => {
          const stemTokens = s.file_name.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 4 && t !== 'cam' && t !== 'report' && t !== 'xlsx');
          return stemTokens.some((t) => qLower.includes(t));
        })
        .map((s) => s.file_path);

      const camDetected = detectCamHeaderLoanType([...attachedPaths, ...matchedKbCamPaths]);
      const parsedAttachedCams = attachedFiles
        .map((id) => (uploads[id] ? parseCamIncomeAndDegreeFromFile(uploads[id].path, uploads[id].name) : null))
        .filter((p): p is NonNullable<typeof p> => Boolean(p));
      const camPreview = parsedAttachedCams.length > 0 ? `\n\n${formatCamAttachSummaryMarkdown(parsedAttachedCams)}\n` : '';
      const kbTypes = detectAvailablePolicyLoanTypes(sources).map((t) => `${t.loanType} (${t.files.length} file${t.files.length > 1 ? 's' : ''})`);
      const kbCoverageText = kbTypes.length > 0 ? kbTypes.join(', ') : 'Professional Loan policies';

      const clarifyReply = [
        camDetected
          ? `I noted **${camDetected}** in the CAM header, and before checking lender policies I want to confirm: **which type of loan** would you like me to evaluate?`
          : `Before I look up the lender policies, **which type of loan** are you asking about?`,
        camPreview,
        '- Options: **Professional Loan**, **Personal Loan**, **Business Loan**, **Doctor Loan**, **OD / DOD**, **Home Loan / LAP**, or **All Loan Types**',
        `- **Current Knowledge Base coverage**: ${kbCoverageText}. *(Confirming the loan type ensures I only apply policies matching that product—for **Professional Loan**, Cash income is excluded, Income (Other Than Cash) calculates FOIR, and **Degree Basis\\*** applies only to Professional Loan.)*`,
      ].join('\n');

      sendSse(res, 'analysis', { analysis: analysisMeta });
      sendSse(res, 'token', { text: clarifyReply });
      await saveTurnAndFinish(
        clarifyReply,
        'Loan Type Check',
        {
          files: attachedFiles.length > 0 ? attachedFiles : undefined,
          analysis: analysisMeta,
          loanTypePrompt: {
            originalQuestion: question,
            attachedFileIds: attachedFiles,
            camDetectedLoanType: camDetected,
            availableLoanTypesInKb: kbTypes,
            options: LOAN_TYPE_OPTIONS,
          },
        },
        standalone,
        false
      );
      res.end();
      return;
    }

    // Ask 2-3 basic policy-gating questions BEFORE running final eligibility prediction if key inputs are missing
    const isEligibilityEvaluation =
      analysis.intent === 'eligibility_match' || analysis.intent === 'document_audit';
    const userRequestedImmediateRun = /\b(skip|proceed|evaluate now|answer directly|without asking|use current)\b/i.test(question);
    const hasAlreadyAskedProfileBefore = conv.turns.some((t) => Boolean(t.meta?.profileClarificationPrompt));

    if (
      analysis.loanType &&
      isEligibilityEvaluation &&
      !answeredProfileClarification &&
      !hasAlreadyAskedProfileBefore &&
      !userRequestedImmediateRun &&
      !isBankingPartnersPrompt(question) &&
      !isInterestRateTableQuery(question)
    ) {
      const parsedAttachedCams = attachedFiles
        .map((id) => (uploads[id] ? parseCamIncomeAndDegreeFromFile(uploads[id].path, uploads[id].name) : null))
        .filter((p): p is NonNullable<typeof p> => Boolean(p));

      const qLower = effectiveQuestion.toLowerCase();
      const matchedKbCams =
        parsedAttachedCams.length === 0 && attachedFiles.length === 0
          ? sources
              .filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'cam')
              .filter((s) => {
                const stemTokens = s.file_name
                  .toLowerCase()
                  .split(/[^a-z0-9]+/)
                  .filter((t) => t.length >= 4 && t !== 'cam' && t !== 'report' && t !== 'xlsx');
                return stemTokens.some((t) => qLower.includes(t));
              })
              .map((s) => parseCamIncomeAndDegreeFromFile(s.file_path, s.file_name))
              .filter((p): p is NonNullable<typeof p> => Boolean(p))
          : [];

      const camsForMissingCheck = parsedAttachedCams.length > 0 ? parsedAttachedCams : matchedKbCams;

      // Only interrupt for attached/matched borrower CAMs (not multi-ticket MIS trackers) or text queries with partial borrower profile
      const isNonCamAttachment = attachedFiles.length > 0 && parsedAttachedCams.length === 0;
      if (!isNonCamAttachment) {
        const missingCheck = detectMissingPolicyGatingQuestions({
          loanType: analysis.loanType,
          parsedCams: camsForMissingCheck,
          profile: analysis.profile,
          questionAndHistory: `${history}\n${effectiveQuestion}`,
          maxQuestions: 4,
        });

        if (missingCheck.questions.length > 0) {
          const preReply = [
            missingCheck.knownSummary
              ? `Before I finalize **${analysis.loanType}** eligibility for **${missingCheck.knownSummary}**, a few key details needed by most bank policies are missing or not provided.`
              : `Before I finalize **${analysis.loanType}** eligibility, please share these quick details needed by most bank policies:`,
            '',
            'Please answer these quick questions for an accurate prediction:',
            ...missingCheck.questions.map((qText, idx) => `${idx + 1}. ${qText}`),
            '',
            '*(Reply with the details above, or type **"proceed"** / click **Proceed with current details** to evaluate with what we have.)*',
          ].join('\n');

          sendSse(res, 'analysis', { analysis: analysisMeta });
          sendSse(res, 'token', { text: preReply });
          await saveTurnAndFinish(
            preReply,
            'Quick Profile Check',
            {
              files: attachedFiles.length > 0 ? attachedFiles : undefined,
              analysis: analysisMeta,
              profileClarificationPrompt: {
                originalQuestion: effectiveQuestion,
                attachedFileIds: attachedFiles,
                loanType: analysis.loanType,
                questions: missingCheck.questions,
              },
            },
            standalone,
            false
          );
          res.end();
          return;
        }
      }
    }

    const attachedCamSources = attachedFiles
      .map((id) => {
        const u = uploads[id];
        return u ? { file_name: u.name, file_path: u.path } : null;
      })
      .filter((x): x is { file_name: string; file_path: string } => Boolean(x));
    const existingKbCamIds = allCamIds.filter((id) => !attachedFiles.includes(id));

    const allPolicyAnalytics =
      allPolicyIds.length > 0 || allAvgRateIds.length > 0 || existingKbCamIds.length > 0 || attachedCamSources.length > 0
        ? buildVerifiedAnalyticsContext(
            Array.from(new Set([...allPolicyIds, ...allAvgRateIds, ...allMisIds, ...existingKbCamIds])),
            byId,
            { ...analysis, scopeRecommendation: 'both' },
            sources,
            attachedCamSources
          )
        : '';

    if (standalone !== question) {
      sendSse(res, 'standalone', { standalone });
      sendSse(res, 'status', { message: `Interpreted as: ${standalone}` });
    }
    sendSse(res, 'analysis', { analysis: analysisMeta });
    sendSse(res, 'status', { message: `Prompt analysis: ${analysis.summaryLabel}` });

    let finalPrompt: string | null = null;
    let meta: ChatTurn['meta'] = {};
    let modeLabel = 'Quick Ask';

    if (attachedFiles.length > 0) {
      modeLabel = 'Attached files + KB Policies';
      sendSse(res, 'status', { message: 'Reading attached files and loading all Knowledge Base policies...' });
      const kbAttachedIds = attachedFiles.filter((id) => !id.startsWith('chatfile:'));
      const chatAttachedIds = attachedFiles.filter((id) => id.startsWith('chatfile:'));
      const rawRecords = [
        ...(kbAttachedIds.length > 0 ? scrollAllRecords({ source_ids: kbAttachedIds }) : []),
        ...(chatAttachedIds.length > 0 ? await getChatAttachmentPoints(chatAttachedIds) : []),
      ];
      if (!rawRecords.length) {
        sendSse(res, 'error', { message: 'No records available for the attached files.' });
        res.end();
        return;
      }
      const { records, skippedSheets } = dedupeAttachedTrackerRecords(rawRecords);
      if (skippedSheets.length > 0) {
        sendSse(res, 'status', {
          message: `Deduplicated ${skippedSheets.length} filtered mirror tab(s) (using master Summary + All Tickets sheets; ${records.length.toLocaleString()} chunks).`,
        });
      }

      sendSse(res, 'status', {
        message: `Retrieved ${records.length.toLocaleString()} record(s) from attached file(s) and ${allPolicyIds.length} policy workbook(s).`,
      });
      const prepared = await prepareFinalPrompt(
        cfg,
        standalone,
        records,
        effectiveQuestion,
        history,
        (msg) => sendSse(res, 'status', { message: msg }),
        (done, total) => sendSse(res, 'progress', { done, total }),
        analysis,
        kbManifest,
        allPolicyAnalytics
      );
      finalPrompt = prepared.prompt;
      meta = { ...prepared.meta, analysis: analysisMeta };
    } else if (scope.mode === 'quick') {
      modeLabel = analysis.intent === 'general_ai' ? 'KB + General AI' : 'Quick Ask';
      const chosen = scope.useLatestKb ? [] : (scope.sources || []).filter((id) => byId.has(id));
      const allReadyOrAvailable = sources
        .filter((s) => s.kb_status === 'Ready' || s.kb_status === 'Incomplete' || s.kb_status === 'Stale (data changed)')
        .map((s) => s.source_id);
      const fallbackReady = chosen.length > 0
        ? chosen
        : allReadyOrAvailable.length > 0
        ? allReadyOrAvailable
        : sources.map((s) => s.source_id);

      if (!fallbackReady.length && analysis.intent !== 'general_ai') {
        sendSse(res, 'error', {
          message: 'Select at least one workbook that has a knowledge base (build it in Knowledge Base).',
        });
        res.end();
        return;
      }

      const routedRaw = fallbackReady.length > 0 ? routeQuickSources(fallbackReady, byId, analysis) : [];
      // Whenever recommending lenders, auditing a CAM, or looking up policies, guarantee Policy files (matching Loan Type if selected) stay at the front
      const shouldEnsurePolicies =
        analysis.intent === 'eligibility_match' ||
        analysis.intent === 'policy_lookup' ||
        analysis.intent === 'document_audit' ||
        analysis.scopeRecommendation === 'policy' ||
        analysis.scopeRecommendation === 'policy_cam' ||
        analysis.scopeRecommendation === 'both';
      const filteredPolicyIds = analysis.loanType && analysis.loanType !== 'All Loan Types'
        ? allPolicyIds.filter((id) => {
            const s = byId.get(id);
            return s ? doesPolicyCoverLoanType(s, analysis.loanType!) : false;
          })
        : allPolicyIds;
      const routed = shouldEnsurePolicies
        ? Array.from(new Set([...(filteredPolicyIds.length > 0 ? filteredPolicyIds : allPolicyIds), ...allAvgRateIds, ...routedRaw]))
        : routedRaw;
      if (routed.length > 0 && routed.length < fallbackReady.length) {
        sendSse(res, 'status', {
          message: `Searching Knowledge Base first (${routed.length} of ${fallbackReady.length} workbook(s))...`,
        });
      } else if (routed.length > 0) {
        sendSse(res, 'status', { message: 'Searching Knowledge Base digests and relevant rows first...' });
      } else {
        sendSse(res, 'status', { message: 'No Knowledge Base selected; answering with General AI...' });
      }

      const { kbs, points } = routed.length > 0
        ? await runQuickAskRetrieve(cfg, routed, standalone, analysis.searchQuery, byId)
        : { kbs: [], points: [] };

      if (!kbs.length && !points.length && analysis.intent !== 'general_ai') {
        sendSse(res, 'error', {
          message: 'No knowledge base found for the selected workbooks. Build one in Knowledge Base.',
        });
        res.end();
        return;
      }

      sendSse(res, 'status', { message: 'Computing verified spreadsheet analytics & policy tables...' });
      const verifiedAnalytics = routed.length > 0
        ? buildVerifiedAnalyticsContext(routed, byId, analysis, sources)
        : '';

      const quick = buildQuickPrompt(cfg, effectiveQuestion, standalone, kbs, points, history, analysis, kbManifest, verifiedAnalytics);
      finalPrompt = quick.prompt;
      const incomplete = kbs.filter((k) => !k.complete).map((k) => k.file_name);
      meta = {
        records: quick.nExcerpts,
        batches: 0,
        failed: [],
        batch_results: [],
        analysis: analysisMeta,
        note:
          `${modeLabel}: ${kbs.length} digest(s) + ${quick.nExcerpts} excerpts` +
          (incomplete.length ? `. Incomplete knowledge bases: ${incomplete.join(', ')}` : ''),
      };
      sendSse(res, 'status', {
        message: `Checked ${kbs.length} KB digest(s) + ${quick.nExcerpts} raw excerpts${history ? ' + conversation memory' : ''}`,
      });
    } else if (scope.mode === 'search') {
      modeLabel = 'Deep search';
      const allSourceIds = sources.map((s) => s.source_id);
      const routedIds =
        analysis.scopeRecommendation !== 'both' || analysis.months.length > 0
          ? routeQuickSources(allSourceIds, byId, analysis)
          : allSourceIds;
      sendSse(res, 'status', {
        message:
          routedIds.length < allSourceIds.length
            ? `Searching vector index across ${routedIds.length} routed workbook(s)...`
            : 'Searching Knowledge Base vector index first...',
      });

      if (analysis.intent === 'general_ai') {
        modeLabel = 'KB + General AI';
        const quickSourceIds = sources
          .filter((s) => s.kb_status === 'Ready' || s.kb_status === 'Incomplete')
          .map((s) => s.source_id);
        const { kbs, points } = quickSourceIds.length > 0
          ? await runQuickAskRetrieve(cfg, quickSourceIds, standalone, analysis.searchQuery, byId)
          : { kbs: [], points: [] };
        const verifiedAnalytics = quickSourceIds.length > 0
          ? buildVerifiedAnalyticsContext(quickSourceIds, byId, analysis, sources)
          : '';
        const quick = buildQuickPrompt(cfg, effectiveQuestion, standalone, kbs, points, history, analysis, kbManifest, verifiedAnalytics);
        finalPrompt = quick.prompt;
        meta = {
          records: quick.nExcerpts,
          batches: 0,
          failed: [],
          batch_results: [],
          analysis: analysisMeta,
          note: `KB check (${kbs.length} digest(s) + ${quick.nExcerpts} excerpts) + General AI`,
        };
      } else {
        const { points: rawPoints, total } = retrieveSemanticData(
          cfg.semantic_top_k === 0 ? 0 : Math.max(cfg.semantic_top_k, 400),
          analysis.searchQuery,
          routedIds
        );
        const points = assistant.rerank(rawPoints, analysis.searchQuery, cfg.semantic_top_k);
        if (!points.length) {
          sendSse(res, 'error', { message: 'No indexed records available yet. Upload a workbook first.' });
          res.end();
          return;
        }
        sendSse(res, 'status', { message: `Searched ${total.toLocaleString()} vectors. Retrieved ${points.length.toLocaleString()} records.` });
        const ensurePoliciesInSearch =
          analysis.intent === 'eligibility_match' ||
          analysis.intent === 'policy_lookup' ||
          analysis.intent === 'document_audit' ||
          analysis.scopeRecommendation === 'policy' ||
          analysis.scopeRecommendation === 'policy_cam' ||
          analysis.scopeRecommendation === 'both';
        const analyticsIds = ensurePoliciesInSearch
          ? Array.from(new Set([...allPolicyIds, ...allAvgRateIds, ...routedIds]))
          : routedIds;
        const verifiedAnalytics = analyticsIds.length > 0
          ? buildVerifiedAnalyticsContext(analyticsIds, byId, analysis, sources)
          : '';
        const prepared = await prepareFinalPrompt(
          cfg,
          standalone,
          points,
          question,
          history,
          (msg) => sendSse(res, 'status', { message: msg }),
          (done, totalBatches) => sendSse(res, 'progress', { done, total: totalBatches }),
          analysis,
          kbManifest,
          verifiedAnalytics
        );
        finalPrompt = prepared.prompt;
        meta = { ...prepared.meta, analysis: analysisMeta };
      }
    } else {
      const src = scope.source ? byId.get(scope.source) : undefined;
      const sheet = scope.sheet;
      if (!src || (scope.mode === 'sheet' && !sheet)) {
        sendSse(res, 'error', {
          message: `Pick a workbook${scope.mode === 'sheet' ? ' and a worksheet' : ''} above the chat.`,
        });
        res.end();
        return;
      }
      modeLabel = scope.mode === 'sheet' ? 'Deep scan: worksheet' : 'Deep scan: workbook';
      sendSse(res, 'status', {
        message: scope.mode === 'sheet' ? 'Retrieving worksheet and analyzing...' : 'Retrieving workbook and analyzing...',
      });
      const records = retrieveCompleteRecords(src.source_id, scope.mode === 'sheet' ? sheet : null);
      if (!records.length) {
        sendSse(res, 'error', { message: 'No records found for this selection.' });
        res.end();
        return;
      }
      sendSse(res, 'status', { message: `Retrieved ${records.length.toLocaleString()} records.` });
      const needsPolicyCheck =
        analysis.intent === 'eligibility_match' ||
        analysis.intent === 'policy_lookup' ||
        analysis.intent === 'document_audit' ||
        analysis.scopeRecommendation === 'policy' ||
        analysis.scopeRecommendation === 'policy_cam' ||
        analysis.scopeRecommendation === 'both';
      const isSelectedCam = (src.category ?? classifySourceCategory(src.file_name)) === 'cam';
      const bookAnalytics = needsPolicyCheck
        ? isSelectedCam
          ? buildVerifiedAnalyticsContext(
              Array.from(new Set([...allPolicyIds, ...allAvgRateIds, ...allMisIds, ...allCamIds.filter((id) => id !== src.source_id)])),
              byId,
              { ...analysis, scopeRecommendation: 'both' },
              sources,
              [{ file_name: src.file_name, file_path: src.file_path }]
            )
          : allPolicyAnalytics
        : undefined;
      const prepared = await prepareFinalPrompt(
        cfg,
        standalone,
        records,
        question,
        history,
        (msg) => sendSse(res, 'status', { message: msg }),
        (done, totalBatches) => sendSse(res, 'progress', { done, total: totalBatches }),
        analysis,
        kbManifest,
        bookAnalytics
      );
      finalPrompt = prepared.prompt;
      meta = { ...prepared.meta, analysis: analysisMeta };
    }

    if (!finalPrompt) {
      sendSse(res, 'error', { message: 'No batches were successfully processed.' });
      res.end();
      return;
    }

    sendSse(res, 'status', { message: 'Generating answer...' });
    let fullAnswer = '';
    const guidance = assistant.guidanceFor(standalone, acfg);
    const sys = assistant.systemPrompt(acfg);

    for await (const delta of askNvidiaStream(cfg, finalPrompt + guidance, cfg.final_max_tokens, sys)) {
      fullAnswer += delta;
      sendSse(res, 'token', { text: delta });
    }

    const disc = assistant.withDisclaimer(question, fullAnswer, acfg);
    if (disc) {
      fullAnswer += disc;
      sendSse(res, 'token', { text: disc });
    }

    await saveTurnAndFinish(fullAnswer, modeLabel, meta, standalone, true);
  } catch (err) {
    sendSse(res, 'error', { message: err instanceof Error ? err.message : String(err) });
  } finally {
    res.end();
  }
});

// =====================================================
// ASSISTANT & LEARNING
// =====================================================

app.get('/api/assistant', (_req, res) => {
  res.json({
    config: assistant.loadConfig(),
    learning: assistant.loadLearning(),
  });
});

app.put('/api/assistant/config', (req, res) => {
  const saved = assistant.saveConfig(req.body as AssistantConfig);
  res.json({ config: saved });
});

app.post('/api/assistant/feedback', (req, res) => {
  const kind = req.body?.kind === 'correction' ? 'correction' : 'example';
  const text = String(req.body?.text || '');
  const question = String(req.body?.question || '');
  const saved = assistant.addItem(kind, text, question);
  res.json({ saved, learning: assistant.loadLearning() });
});

app.post('/api/assistant/review', async (_req, res) => {
  try {
    const cfg = makeCfg();
    const acfg = assistant.loadConfig();
    if (!cfg.api_key || !acfg.learning_enabled) {
      res.status(400).json({ error: 'API key and learning must be enabled to review chats.' });
      return;
    }
    const convs = loadConversations();
    const added = await assistant.reviewConversations(convs, (p) => askNvidiaText(cfg, p, 600));
    res.json({ added, learning: assistant.loadLearning() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/assistant/pending/:id', (req, res) => {
  const approve = Boolean(req.body?.approve);
  const learning = assistant.resolvePending(req.params.id, approve);
  res.json({ learning });
});

app.delete('/api/assistant/items/:id', (req, res) => {
  const learning = assistant.deleteItem(req.params.id);
  res.json({ learning });
});

app.get('/api/assistant/export', (_req, res) => {
  const acfg = assistant.loadConfig();
  const jsonl = assistant.trainingJsonl(acfg);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="f2_training.jsonl"');
  res.send(jsonl);
});

// =====================================================
// SETTINGS & MAINTENANCE
// =====================================================

app.get('/api/settings', (_req, res) => {
  res.json(getPublicSettings());
});

app.get('/api/models', async (_req, res) => {
  try {
    const cfg = makeCfg();
    const models = await listAvailableModels(cfg);
    res.json({ models });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.put('/api/settings', async (req, res) => {
  const testConnection = Boolean(req.body?.testConnection);
  const payload = { ...(req.body || {}) };
  delete payload.testConnection;

  // Only update API key if user explicitly sent a non-empty string
  if (typeof payload.api_key === 'string' && payload.api_key.trim() === '') {
    delete payload.api_key;
  }
  saveRawSettings(payload);

  let testResult: { ok: boolean; message: string } | null = null;
  if (testConnection) {
    const cfg = makeCfg();
    testResult = await checkApi({ ...cfg, api_timeout: 60 });
  }
  res.json({ settings: getPublicSettings(), testResult });
});

app.post('/api/maintenance/clear-cache', (_req, res) => {
  const removed = clearMapCache();
  res.json({ removed });
});

app.post('/api/maintenance/refresh', async (_req, res) => {
  try {
    if (isSupabaseConfigured()) {
      await hydrateStorageFromSupabase({
        kbDir: KB_DIR,
        uploadDir: UPLOAD_DIR,
        vectorsFile: VECTORS_FILE,
        chatsFile: CHATS_FILE,
        forceRaw: false,
        forceVectors: true,
        onVectorsUpdated: invalidateVectorCache,
      });
    }
    invalidateVectorCache();
    clearWorkbookCache();
    const clearedMapCache = clearMapCache();
    const cfg = makeCfg();
    const sources = discoverSources();
    const basePartners = computeLivePartnersFromKb(sources);
    const partners = await enrichPartnersWithLlmPolicies(cfg, basePartners, sources, true);
    const activeInKbCount = partners.filter((p) => p.hasKbEvidence).length;
    res.json({
      count: sources.length,
      partners,
      activeInKbCount,
      sourcesCount: sources.length,
      clearedMapCache,
      syncedAt: nowTimestamp(),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// =====================================================
// SERVER BOOTSTRAP (VITE DEV / PROD STATIC)
// =====================================================

app.use('/api', (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = err instanceof Error ? err.message : String(err);
  res.status(500).json({ error: message || 'Internal server error.' });
});

async function startServer() {
  if (isSupabaseConfigured()) {
    const sbCfg = getSupabaseConfig();
    console.log(`[supabase] Hydrating KB & chats from ${sbCfg.url} (buckets: ${sbCfg.kbBucket}, ${sbCfg.chatsBucket})...`);
    try {
      const stats = await hydrateStorageFromSupabase({
        kbDir: KB_DIR,
        uploadDir: UPLOAD_DIR,
        vectorsFile: VECTORS_FILE,
        chatsFile: CHATS_FILE,
        onVectorsUpdated: invalidateVectorCache,
      });
      const attachCount = await hydrateChatAttachmentsFromSupabase();
      console.log(
        `[supabase] Ready — chats: ${stats.chatsSynced ? 'synced' : 'empty/local'}, digests: ${stats.digestsSynced}, raw files downloaded: ${stats.rawFilesDownloaded}, chat attachments downloaded: ${attachCount}, caches: ${stats.cachesSynced}, vectors: ${stats.vectorsSynced ? 'synced' : 'local/unchanged'}.`
      );
    } catch (err) {
      console.warn('[supabase] Startup hydration failed (continuing with local cache):', err instanceof Error ? err.message : String(err));
    }
  } else {
    console.log('[supabase] SUPABASE_URL/key not set — using local file storage only.');
  }

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`F2 Lender Assistant running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
