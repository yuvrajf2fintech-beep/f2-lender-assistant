import fs from 'fs';
import path from 'path';
import type { LivePartnerKbStats, PartnerLoanPartition, PartnerLoanPartitionKey, SourceCategory, SourceInfo } from '../src/types.ts';
import { classifySourceCategory } from '../src/sourceCategory.ts';
import { KB_DIR, atomicWriteJson, nowTimestamp, safeReadJson, type EffectiveConfig } from './storage.ts';
import {
  PARTNER_AVG_RATES_CACHE_KEY,
  PARTNER_PROFILES_CACHE_KEY,
  queueKbCacheUpload,
} from './supabaseStorage.ts';
import { PARTNER_DEFS, isInterestRateSource, readWorkbookCached } from './kbAnalytics.ts';
import { scrollAllRecords } from './vectors.ts';
import { askNvidiaText } from './nvidia.ts';

const PARTNER_CACHE_VERSION = 'partner-card-v6';
const PARTNER_CACHE_FILE = path.join(KB_DIR, 'partner_profiles_cache.json');
const AVG_RATES_CACHE_FILE = path.join(KB_DIR, 'partner_avg_rates_cache.json');

const KEEP_UPPER = new Set(['ABFL', 'ABCL', 'HDFC', 'ICICI', 'IDFC', 'SMFG', 'L&T', 'LNT', 'CA', 'CS', 'CMA', 'DR', 'SEP', 'SENP', 'BL', 'PL', 'OD', 'DOD', 'MBBS', 'MD', 'MS', 'BDS', 'MDS']);

function formatHeaderTitleCase(raw: string): string {
  const cleaned = raw.replace(/[–—]+/g, '-').replace(/\s+/g, ' ').trim();
  return cleaned
    .split(' ')
    .map((word) => {
      if (word === '-' || word === '&' || word === '/') return word;
      const upper = word.toUpperCase();
      if (KEEP_UPPER.has(upper)) return upper;
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

function headerFromFileName(fileName: string): string {
  const stem = fileName.replace(/\.(xlsx?|csv|pdf|docx?|txt|md|json)$/i, '');
  const tokens = stem
    .replace(/_Policy_Reference$/i, '')
    .replace(/_Policy_Checker$/i, '')
    .replace(/_Checker$/i, '')
    .split(/[_\s]+/)
    .filter(Boolean);
  if (tokens.length <= 1) return formatHeaderTitleCase(tokens.join(' '));
  // Split lender prefix before product keyword (e.g. L&T + PROFESSIONAL LOAN -> L&T - Professional Loan)
  const productIdx = tokens.findIndex((t) => /^(professional|business|personal|degree|sep|doctor|ca|dr)$/i.test(t));
  if (productIdx > 0) {
    const lenderPart = formatHeaderTitleCase(tokens.slice(0, productIdx).join(' '));
    const productPart = formatHeaderTitleCase(tokens.slice(productIdx).join(' '));
    return `${lenderPart} - ${productPart}`;
  }
  return formatHeaderTitleCase(tokens.join(' '));
}

function extractPolicyHeaderTitle(matchedSources: SourceInfo[]): string {
  const titles: string[] = [];
  for (const src of matchedSources) {
    const sheets = readWorkbookCached(src.file_path);
    const firstRowCells = (sheets?.[0]?.rows?.[0] || [])
      .map((c) => String(c ?? '').trim())
      .filter(Boolean);
    const rawHeader = firstRowCells.join(' - ').trim();
    if (
      rawHeader &&
      !/^policy reference\b/i.test(rawHeader) &&
      !/^check(?:\s*\/\s*status)?$/i.test(rawHeader)
    ) {
      titles.push(formatHeaderTitleCase(rawHeader));
    } else {
      titles.push(headerFromFileName(src.file_name));
    }
  }
  const unique = Array.from(new Set(titles.filter(Boolean)));
  if (unique.length === 0) return 'Lender Policy Document';
  if (unique.length === 1) return unique[0];
  // If multiple files share same lender prefix, combine cleanly (e.g. Bajaj Market - CA & Doctor Professional Loan)
  const parts = unique.map((t) => t.split(' - '));
  const prefix = parts[0]?.[0];
  if (prefix && parts.every((p) => p[0].toLowerCase() === prefix.toLowerCase() && p.length > 1)) {
    const combinedProducts = Array.from(
      new Set(parts.map((p) => p.slice(1).join(' - ').replace(/\s*Professional Loan$/i, '').trim()).filter(Boolean))
    );
    if (combinedProducts.length > 0) {
      return `${prefix} - ${combinedProducts.join(' & ')} Professional Loan`;
    }
  }
  return unique[0];
}

export interface ExtractedPartnerProfile {
  tagline: string;
  loanRange: string;
  minInterestRate: string;
  policyRoiDetails: string;
  cibilRule: string;
}

interface CachedPartnerEntry {
  version: string;
  fingerprint: string;
  updatedAt: string;
  profile: ExtractedPartnerProfile;
  llmExtracted: boolean;
}

function readPartnerDocumentText(source: SourceInfo): string {
  const sheets = readWorkbookCached(source.file_path);
  if (sheets && sheets.length > 0) {
    const sheetTexts: string[] = [];
    for (const sh of sheets) {
      const rowLines: string[] = [];
      for (let i = 0; i < sh.rows.length; i++) {
        const cells = (sh.rows[i] || []).map((c) => String(c ?? '').trim()).filter(Boolean);
        if (!cells.length) continue;
        rowLines.push(`Row ${i + 1}: ${cells.join(' | ')}`);
      }
      if (rowLines.length > 0) {
        sheetTexts.push(`[Sheet: ${sh.name}]\n${rowLines.join('\n')}`);
      }
    }
    if (sheetTexts.length > 0) {
      return `=== FILE: ${source.file_name} ===\n${sheetTexts.join('\n\n')}`;
    }
  }

  // Fallback for non-Excel files (PDF, DOCX, TXT, images) via vector chunks
  const records = scrollAllRecords({ source_id: source.source_id });
  if (records.length > 0) {
    const body = records
      .map((r) => `[${r.payload.sheet_name} Rows ${r.payload.start_row}-${r.payload.end_row}]\n${r.payload.text}`)
      .join('\n\n');
    return `=== FILE: ${source.file_name} ===\n${body}`;
  }

  return '';
}

function buildSourceFingerprint(matchedSources: SourceInfo[]): string {
  return matchedSources
    .map((s) => {
      let mtime = 0;
      let size = 0;
      try {
        if (s.file_path && fs.existsSync(s.file_path)) {
          const st = fs.statSync(s.file_path);
          mtime = Math.round(st.mtimeMs);
          size = st.size;
        }
      } catch {
        // ignore stat errors
      }
      return `${s.source_id}:${s.file_name}:${s.chunks}:${size}:${mtime}`;
    })
    .sort()
    .join('|');
}

function parseProfileJson(raw: string): ExtractedPartnerProfile | null {
  const cleaned = (raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;

  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    const pick = (k: string, fallback: string) => {
      const v = typeof obj[k] === 'string' ? obj[k].trim() : '';
      return v || fallback;
    };
    return {
      tagline: pick('tagline', 'Lender policy document'),
      loanRange: pick('loanRange', 'Not specified'),
      minInterestRate: pick('minInterestRate', 'Not in policy'),
      policyRoiDetails: pick('policyRoiDetails', 'Not mentioned in policy'),
      cibilRule: pick('cibilRule', 'See policy norms'),
    };
  } catch {
    return null;
  }
}

async function extractSinglePartnerWithLlm(
  cfg: EffectiveConfig,
  partnerName: string,
  matchedSources: SourceInfo[]
): Promise<ExtractedPartnerProfile | null> {
  const docs = matchedSources.map(readPartnerDocumentText).filter(Boolean).join('\n\n');
  if (!docs.trim()) return null;

  const trimmedDocs = docs.length > 18_000 ? `${docs.slice(0, 18_000)}\n...[truncated]` : docs;

  const headerTitle = extractPolicyHeaderTitle(matchedSources);
  const prompt = `You are a Senior Financial Policy Analyst at F2 Fintech.
Read the raw policy document(s) below for lender "${partnerName}" (Document Header: "${headerTitle}").
Notice every lender policy uses a different spreadsheet or document format—scan ALL sheets, columns, matrices, notes, and remarks carefully.

STRICT ANTI-HALLUCINATION RULE:
Extract ONLY verified facts explicitly present in the provided policy document(s). Never guess, extrapolate, or use outside banking memory.

Extract 5 concise, plain-English fields strictly from the provided policy document(s):
1. "tagline": Use the exact Document Header title "${headerTitle}" (clean Title Case, no invented phrasing or extra words).
2. "loanRange": Keep VERY SHORT (<= 24 chars so it never gets cut off!) showing the ticket/loan limit from the policy (e.g. "₹50K – ₹80L", "₹1L – ₹30L", "₹14L – ₹35L", "Up to ₹1 Cr (ABB)", "Up to ₹2 Cr (CGTMSE)", or "Case-based" if no amount appears).
3. "minInterestRate": Look for ANY normal/standard interest rate or minimum ROI explicitly stated anywhere in the policy (such as "Rate", "ROI", "Interest Rate", "Min ROI", "Fixed Rate", "Rates – ..."). Use the lowest/starting interest rate if slabs exist (e.g. "8.5% p.a.", "9.99% p.a.", "13% p.a.", "From 14% p.a.", "14.5% p.a."). If a rate row omits '%' (e.g. "Rates – More than ₹50 Lakhs: 14"), format as "14% p.a.". ONLY return "Not in policy" if ZERO interest rates exist anywhere in the policy (never confuse FOIR % or processing fee % with interest rate!).
4. "policyRoiDetails": Clear multi-slab or segment-wise summary of EVERY official Policy ROI / pricing rule stated in the policy workbook (use "\\n" between lines, e.g. "Slab-based:\\n• < ₹20 L → 20% (Term Loan)\\n• ≤ ₹30 L → 18%\\n• > ₹30 L → 16%–18%\\n• > ₹50 L → 14%" or "Segment-specific:\\n• General Degree → 9.99%\\n• BDS → 12%\\n• CA Degree → 12%\\n• CS/CMA/CA → 15%" or "Range: 8.5% – 17.5% (Standard)\\nECLGS Scheme: 8.5% – 13%"). If ZERO interest rates exist in the policy, return "Not mentioned in policy".
5. "cibilRule": Plain-English key requirement in <=44 chars (e.g. "700+ CIBIL · 5 Enq/30d", "750 CIBIL · 2–3Y Practice", "12–108M Tenure · No CIBIL listed"). Give a concrete verified fact from the policy rather than vague filler whenever possible.

Return ONLY valid JSON with keys tagline, loanRange, minInterestRate, policyRoiDetails, cibilRule. No markdown or explanation.

DOCUMENTS:
${trimmedDocs}`;

  try {
    const reply = await askNvidiaText(cfg, prompt, 380);
    const parsed = parseProfileJson(reply);
    if (!parsed) return null;
    return {
      ...parsed,
      tagline: headerTitle,
    };
  } catch {
    return null;
  }
}

function hasDocumentedRate(rate?: string): boolean {
  return Boolean(rate && !/not in policy|no policy|not specified|not mentioned/i.test(rate));
}

function policyFileCoversPartition(source: SourceInfo, part: PartnerLoanPartitionKey): boolean {
  const text = source.file_name.toLowerCase();
  if (part === 'professional') {
    return /(professional|doctor|sep|degree|\bca\b|\bdr\b)/i.test(text);
  }
  if (part === 'personal') {
    return /(personal|\bpl\b)/i.test(text);
  }
  return /(business|senp|\bbl\b)/i.test(text);
}

function buildLoanPartitions(
  stat: LivePartnerKbStats,
  matchedSources: SourceInfo[],
  policyRate?: string
): PartnerLoanPartition[] {
  const specs: Array<{ key: PartnerLoanPartitionKey; label: 'Professional' | 'Personal' | 'Business' }> = [
    { key: 'professional', label: 'Professional' },
    { key: 'personal', label: 'Personal' },
    { key: 'business', label: 'Business' },
  ];
  const hasDocRate = hasDocumentedRate(policyRate);

  return specs.map(({ key, label }) => {
    const hasPolicy = matchedSources.some((s) => policyFileCoversPartition(s, key));
    const avgRate = stat.avgRatesByLoanType?.[key];

    if (hasPolicy && hasDocRate && policyRate) {
      return { key, label, available: true, rate: policyRate, rateSource: 'policy', hasPolicy: true };
    }
    if (avgRate) {
      return { key, label, available: true, rate: avgRate, rateSource: 'avg_rates', hasPolicy };
    }
    if (hasPolicy) {
      return { key, label, available: true, rate: '—', rateSource: 'none', hasPolicy: true };
    }
    return { key, label, available: false, rate: '—', rateSource: 'none', hasPolicy: false };
  });
}

function withInterestSource(
  stat: LivePartnerKbStats,
  minInterestRate?: string,
  matchedSources: SourceInfo[] = []
): LivePartnerKbStats {
  const rate = minInterestRate || stat.minInterestRate;
  const hasPolicy = hasDocumentedRate(rate);
  const interestRateSource: 'policy' | 'avg_rates' | 'none' = hasPolicy
    ? 'policy'
    : stat.avgInterestRate
    ? 'avg_rates'
    : 'none';
  const policyRoiDetails = hasPolicy
    ? stat.policyRoiDetails && !/not mentioned in policy/i.test(stat.policyRoiDetails)
      ? stat.policyRoiDetails
      : rate || 'Not mentioned in policy'
    : 'Not mentioned in policy';
  return {
    ...stat,
    minInterestRate: hasPolicy ? rate : stat.avgInterestRate || rate || 'Not in policy',
    policyRoiDetails,
    interestRateSource,
    loanPartitions: buildLoanPartitions(stat, matchedSources, rate),
  };
}

interface CachedAvgRatesEntry {
  version: string;
  fingerprint: string;
  updatedAt: string;
  byPartner: Record<string, Partial<Record<PartnerLoanPartitionKey, string>>>;
}

function normalizeAiRateString(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  const s = String(raw).trim();
  if (!s || /^(-+|n\/?a|nil|none|null|not\s+(?:mentioned|available|listed))$/i.test(s)) return '';
  if (s.includes('%')) {
    return /p\.?\s*a\.?/i.test(s) ? s : `${s} p.a.`;
  }
  if (/^\d+(?:\.\d+)?(?:\s*[-–]\s*\d+(?:\.\d+)?)?$/.test(s)) {
    return `${s.replace(/\s*[-–]\s*/g, '% – ')}% p.a.`;
  }
  return s;
}

export async function extractAvgRatesWithAi(
  cfg: EffectiveConfig,
  avgRateSources: SourceInfo[],
  forceRefresh = false
): Promise<Record<string, Partial<Record<PartnerLoanPartitionKey, string>>>> {
  if (!avgRateSources.length || !cfg.api_key) return {};

  const fingerprint = buildSourceFingerprint(avgRateSources);
  const cached = forceRefresh ? null : safeReadJson<CachedAvgRatesEntry | null>(AVG_RATES_CACHE_FILE, null);
  if (cached && cached.version === PARTNER_CACHE_VERSION && cached.fingerprint === fingerprint) {
    return cached.byPartner || {};
  }

  const docs = avgRateSources.map(readPartnerDocumentText).filter(Boolean).join('\n\n');
  if (!docs.trim()) return {};
  const trimmedDocs = docs.length > 20_000 ? `${docs.slice(0, 20_000)}\n...[truncated]` : docs;
  const partnerIds = PARTNER_DEFS.map((d) => `${d.id} (${d.name})`).join(', ');

  const prompt = `You are a Senior Financial Data Analyst at F2 Fintech.
Search the uploaded interest rate document(s) below carefully.
Note: The first column typically lists the Bank / Institute name, and the column headers identify the type of loan (e.g., professional, personal, business).

Extract the exact interest rate for each partner below across three loan partitions: "professional", "personal", and "business".
Partner IDs to match: ${partnerIds}.
Keep Bajaj Finance ("bajaj_finance") and Bajaj Markets ("bajaj_markets") strictly separate.
If a bank has a blank cell or does not list a loan type, omit that key or use "".
Format rates cleanly (e.g. "14.5% p.a."). NEVER invent or guess numbers not present in the document.

Return ONLY valid JSON mapping partner_id to { "professional": "...", "personal": "...", "business": "..." }.

DOCUMENT(S):
${trimmedDocs}`;

  try {
    const reply = await askNvidiaText(cfg, prompt, 1200);
    const cleaned = reply.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0 || end <= start) return {};
    const rawObj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, Record<string, unknown>>;
    const byPartner: Record<string, Partial<Record<PartnerLoanPartitionKey, string>>> = {};
    const validIds = new Set(PARTNER_DEFS.map((d) => d.id));
    for (const [pid, val] of Object.entries(rawObj)) {
      if (!validIds.has(pid) || !val || typeof val !== 'object') continue;
      const entry: Partial<Record<PartnerLoanPartitionKey, string>> = {};
      for (const k of ['professional', 'personal', 'business'] as PartnerLoanPartitionKey[]) {
        const normRate = normalizeAiRateString(val[k]);
        if (normRate) entry[k] = normRate;
      }
      if (Object.keys(entry).length > 0) byPartner[pid] = entry;
    }

    const avgPayload: CachedAvgRatesEntry = {
      version: PARTNER_CACHE_VERSION,
      fingerprint,
      updatedAt: nowTimestamp(),
      byPartner,
    };
    atomicWriteJson(AVG_RATES_CACHE_FILE, avgPayload);
    queueKbCacheUpload(PARTNER_AVG_RATES_CACHE_KEY, avgPayload);

    return byPartner;
  } catch {
    return {};
  }
}

export async function enrichPartnersWithLlmPolicies(
  cfg: EffectiveConfig,
  baseStats: LivePartnerKbStats[],
  sources: SourceInfo[],
  forceRefresh = false
): Promise<LivePartnerKbStats[]> {
  const policySources = sources.filter((s) => {
    const cat: SourceCategory = s.category ?? classifySourceCategory(s.file_name);
    return (cat === 'policy' || cat === 'other') && !isInterestRateSource(s);
  });

  const avgRateSources = sources.filter((s) => isInterestRateSource(s));
  const deterministicCount = baseStats.filter((b) => Boolean(b.avgInterestRate)).length;
  let enrichedBase = baseStats;

  // Use AI search on interest-rate files automatically whenever deterministic parsing leaves any file/partner uncovered
  if (avgRateSources.length > 0 && cfg.api_key && (forceRefresh || deterministicCount === 0)) {
    const aiRates = await extractAvgRatesWithAi(cfg, avgRateSources, forceRefresh);
    const aiFileNames = avgRateSources.map((s) => s.file_name).join(' + ');
    enrichedBase = baseStats.map((stat) => {
      const aiRow = aiRates[stat.id];
      if (!aiRow) return stat;
      const mergedByType: Partial<Record<PartnerLoanPartitionKey, string>> = {
        ...aiRow,
        ...(stat.avgRatesByLoanType || {}),
      };
      const allVals = Object.values(mergedByType).filter((v): v is string => Boolean(v));
      const nums = allVals.flatMap((v) => (v.match(/\d+(?:\.\d+)?/g) || []).map(Number).filter((n) => Number.isFinite(n) && n >= 1 && n <= 60));
      const fallbackDisplay =
        stat.avgInterestRate ||
        (allVals.length === 1
          ? allVals[0]
          : nums.length > 0
          ? `${Math.min(...nums)}% – ${Math.max(...nums)}% p.a.`
          : allVals[0]);
      const fallbackDetail =
        stat.avgInterestRateDetail ||
        (['professional', 'personal', 'business'] as PartnerLoanPartitionKey[])
          .filter((k) => Boolean(mergedByType[k]))
          .map((k) => `${k.charAt(0).toUpperCase() + k.slice(1)} Loan: ${mergedByType[k]}`)
          .join(' · ');

      return {
        ...stat,
        avgRatesByLoanType: mergedByType,
        avgInterestRate: fallbackDisplay,
        avgInterestRateDetail: fallbackDetail,
        avgInterestRateSource: stat.avgInterestRateSource || aiFileNames,
      };
    });
  }

  const cache = forceRefresh
    ? {}
    : safeReadJson<Record<string, CachedPartnerEntry>>(PARTNER_CACHE_FILE, {});

  const jobs: Array<{
    stat: LivePartnerKbStats;
    partnerName: string;
    matchedSources: SourceInfo[];
    fingerprint: string;
  }> = [];

  const nextCache: Record<string, CachedPartnerEntry> = { ...cache };
  const resultMap = new Map<string, LivePartnerKbStats>();

  for (const stat of enrichedBase) {
    const def = PARTNER_DEFS.find((d) => d.id === stat.id);
    if (!def) {
      resultMap.set(stat.id, stat);
      continue;
    }

    const matchedSources = policySources.filter((s) => def.policyPattern.test(s.file_name));
    if (matchedSources.length === 0) {
      resultMap.set(
        stat.id,
        withInterestSource(
          {
            ...stat,
            tagline: 'Policy document not uploaded yet in Knowledge Base',
            loanRange: 'Policy not uploaded',
            minInterestRate: 'Not in policy',
            cibilRule: 'Upload policy workbook in KB',
            llmExtracted: false,
          },
          'Not in policy'
        )
      );
      continue;
    }

    const fingerprint = buildSourceFingerprint(matchedSources);
    const cached = cache[stat.id];
    if (
      !forceRefresh &&
      cached &&
      cached.version === PARTNER_CACHE_VERSION &&
      cached.fingerprint === fingerprint
    ) {
      resultMap.set(
        stat.id,
        withInterestSource(
          {
            ...stat,
            ...cached.profile,
            llmExtracted: cached.llmExtracted,
          },
          cached.profile.minInterestRate,
          matchedSources
        )
      );
      continue;
    }

    jobs.push({
      stat,
      partnerName: def.name,
      matchedSources,
      fingerprint,
    });
  }

  if (jobs.length > 0 && cfg.api_key) {
    const concurrency = 4;
    let cursor = 0;
    const worker = async () => {
      while (cursor < jobs.length) {
        const idx = cursor++;
        const job = jobs[idx];
        const extracted = await extractSinglePartnerWithLlm(cfg, job.partnerName, job.matchedSources);
        if (extracted) {
          nextCache[job.stat.id] = {
            version: PARTNER_CACHE_VERSION,
            fingerprint: job.fingerprint,
            updatedAt: nowTimestamp(),
            profile: extracted,
            llmExtracted: true,
          };
          resultMap.set(
            job.stat.id,
            withInterestSource(
              {
                ...job.stat,
                ...extracted,
                llmExtracted: true,
              },
              extracted.minInterestRate,
              job.matchedSources
            )
          );
        } else {
          const cached = cache[job.stat.id];
          resultMap.set(
            job.stat.id,
            cached
              ? withInterestSource(
                  { ...job.stat, ...cached.profile, llmExtracted: cached.llmExtracted },
                  cached.profile.minInterestRate,
                  job.matchedSources
                )
              : withInterestSource(job.stat, undefined, job.matchedSources)
          );
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, () => worker()));
    atomicWriteJson(PARTNER_CACHE_FILE, nextCache);
    queueKbCacheUpload(PARTNER_PROFILES_CACHE_KEY, nextCache);
  } else if (jobs.length > 0) {
    for (const job of jobs) {
      const cached = cache[job.stat.id];
      resultMap.set(
        job.stat.id,
        cached
          ? withInterestSource(
              { ...job.stat, ...cached.profile, llmExtracted: cached.llmExtracted },
              cached.profile.minInterestRate,
              job.matchedSources
            )
          : withInterestSource(job.stat, undefined, job.matchedSources)
      );
    }
  }

  return enrichedBase.map((s) => resultMap.get(s.id) || s);
}
