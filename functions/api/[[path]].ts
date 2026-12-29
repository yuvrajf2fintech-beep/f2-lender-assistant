import * as XLSX from 'xlsx';
import type {
  AssistantConfig,
  ChatTurn,
  Conversation,
  KnowledgeBaseData,
  LearningData,
  PublicSettings,
  ScopeSelection,
  SourceCategory,
  SourceInfo,
  SystemStatus,
} from '../../src/types';
import { classifySourceCategory, resolveSourceCategory } from '../../src/sourceCategory';
import { isBankingPartnersPrompt } from '../../src/bankingPartners';
import {
  buildAttachedCamProfessionalExtract,
  detectMissingPolicyGatingQuestions,
  formatCamAttachSummaryMarkdown,
  parseCamIncomeAndDegreeFromBytes,
  type CamProfessionalProfile,
} from '../_shared/camParser';
import {
  getLiveAvgRateSourceIds,
  rebuildLiveRatesAndSnapshots,
  sameIdSet,
} from '../_shared/avgRates';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  getAuthUser,
  loginUser,
  logoutUser,
  registerUser,
  resolveChatOwner,
} from '../_shared/auth';
import {
  DEFAULT_MODEL,
  NVIDIA_BASE_URL,
  errorJson,
  getSbConfig,
  guessContentType,
  jsonResponse,
  kbDigestObjectKey,
  makeTitle,
  nowTimestamp,
  rawUploadObjectKey,
  sanitizeFilename,
  sanitizeStorageSegment,
  sbDeleteObjects,
  sbDownloadBytes,
  sbDownloadJson,
  sbUploadBytes,
  sbUploadJson,
  sha256Hex,
  type Env,
  type PagesContext,
  type SbConfig,
} from '../_shared/env';

const CHATS_KEY = 'chats.json';
const CHAT_ATTACH_INDEX_KEY = 'attachments/index.json';
const UPLOADS_INDEX_KEY = 'uploads/index.json';
const SOURCES_MANIFEST_KEY = 'config/sources_manifest.json';
const VERIFIED_ANALYTICS_SNAPSHOT_KEY = 'config/verified_analytics_snapshot.json';
const PARTNERS_SNAPSHOT_KEY = 'config/partners_snapshot.json';
const INTEREST_RATES_SNAPSHOT_KEY = 'config/interest_rates_snapshot.json';
const ASSISTANT_CONFIG_KEY = 'config/assistant_config.json';
const ASSISTANT_LEARNING_KEY = 'config/assistant_learning.json';
const SETTINGS_KEY = 'config/settings.json';
const KB_DIGEST_CAP = 24_000;
const CHUNK_CHARS = 1500;

interface UploadRecord {
  name: string;
  path?: string;
  remote_path?: string;
  category?: SourceCategory;
  ownerIds?: string[];
  added: string;
  chunks: number;
}

interface SourcesManifest {
  sources: SourceInfo[];
  totalVectors: number;
  syncedAt: string;
}

interface StoredSettings {
  model: string;
  remember_key: boolean;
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

interface ChunkPoint {
  id: string;
  vector: number[];
  payload: {
    source_id: string;
    file_name: string;
    file_path: string;
    sheet_name: string;
    start_row: number;
    end_row: number;
    text: string;
  };
}

const DEFAULT_SETTINGS: StoredSettings = {
  model: DEFAULT_MODEL,
  remember_key: false,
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

const DEFAULT_ASSISTANT_CONFIG: AssistantConfig = {
  name: 'F2 Lender Assistant',
  greetings: ['Hello! I am F2 Lender Assistant. Ask me about lender policies, eligibility, interest rates, or MIS insights.'],
  dos: ['Base every policy figure strictly on the uploaded Knowledge Base documents.'],
  donts: ['Do not fabricate lender policies or interest rates.'],
  policies: 'Answer accurately from F2 Knowledge Base documents and uploaded borrower CAM files.',
  disclaimer: 'Note: Lender policies, ROI, and eligibility terms are subject to bank approval.',
  show_disclaimer: false,
  learning_enabled: true,
  auto_review_every: 5,
};

const DEFAULT_LEARNING: LearningData = { pending: [], items: [], turns_since_review: 0 };

function maskKey(k: string): string {
  if (!k) return '';
  if (k.length <= 10) return '••••••';
  return `${k.slice(0, 6)}••••${k.slice(-4)}`;
}

async function loadManifest(cfg: SbConfig): Promise<SourcesManifest> {
  const m = await sbDownloadJson<SourcesManifest>(cfg, cfg.kbBucket, SOURCES_MANIFEST_KEY).catch(() => null);
  return m && Array.isArray(m.sources) ? m : { sources: [], totalVectors: 0, syncedAt: nowTimestamp() };
}

async function saveManifest(cfg: SbConfig, manifest: SourcesManifest): Promise<void> {
  await sbUploadJson(cfg, cfg.kbBucket, SOURCES_MANIFEST_KEY, {
    ...manifest,
    syncedAt: nowTimestamp(),
  });
}

async function loadChats(cfg: SbConfig): Promise<Conversation[]> {
  const data = await sbDownloadJson<{ conversations?: Conversation[] }>(cfg, cfg.chatsBucket, CHATS_KEY).catch(() => null);
  return (data?.conversations || []).filter((c) => Array.isArray(c.turns) && c.turns.length > 0);
}

async function saveChats(cfg: SbConfig, convs: Conversation[]): Promise<void> {
  const nonEmpty = convs.filter((c) => Array.isArray(c.turns) && c.turns.length > 0);
  await sbUploadJson(cfg, cfg.chatsBucket, CHATS_KEY, { conversations: nonEmpty });
}

async function loadSettings(cfg: SbConfig): Promise<StoredSettings> {
  const saved = await sbDownloadJson<Partial<StoredSettings>>(cfg, cfg.kbBucket, SETTINGS_KEY).catch(() => null);
  return { ...DEFAULT_SETTINGS, ...(saved || {}) };
}

function toPublicSettings(raw: StoredSettings, env: Env): PublicSettings {
  const apiKey = (env.NVIDIA_API_KEY || '').trim();
  return {
    ...raw,
    hasApiKey: Boolean(apiKey),
    apiKeySource: apiKey ? 'env' : 'none',
    apiKeyMasked: maskKey(apiKey),
  };
}

async function loadAssistantConfig(cfg: SbConfig): Promise<AssistantConfig> {
  const saved = await sbDownloadJson<AssistantConfig>(cfg, cfg.kbBucket, ASSISTANT_CONFIG_KEY).catch(() => null);
  return saved ? { ...DEFAULT_ASSISTANT_CONFIG, ...saved } : DEFAULT_ASSISTANT_CONFIG;
}

async function loadLearning(cfg: SbConfig): Promise<LearningData> {
  const saved = await sbDownloadJson<LearningData>(cfg, cfg.kbBucket, ASSISTANT_LEARNING_KEY).catch(() => null);
  return saved || DEFAULT_LEARNING;
}

async function extractTextSections(name: string, bytes: Uint8Array): Promise<Array<[string, Array<[number, string]>]>> {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const toLines = (text: string): Array<[number, string]> => {
    const out: Array<[number, string]> = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t) out.push([i + 1, t]);
    }
    return out;
  };

  if (['xlsx', 'xlsm', 'xls', 'csv'].includes(ext)) {
    const wb = XLSX.read(bytes, { type: 'array', raw: false });
    const out: Array<[string, Array<[number, string]>]> = [];
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      if (!sheet) continue;
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
      const rows: Array<[number, string]> = [];
      for (let i = 0; i < matrix.length; i++) {
        const arr = Array.isArray(matrix[i]) ? matrix[i] : [];
        const cells = arr.map((v) => String(v ?? '').trim());
        if (cells.some(Boolean)) rows.push([i + 1, cells.join(' | ')]);
      }
      if (rows.length > 0) out.push([ext === 'csv' && wb.SheetNames.length === 1 ? 'CSV' : String(sheetName), rows]);
    }
    return out;
  }

  if (['txt', 'md', 'json'].includes(ext)) {
    const rows = toLines(new TextDecoder().decode(bytes));
    return rows.length > 0 ? [['Text', rows]] : [];
  }

  throw new Error(
    `".${ext}" extraction requires the Node.js backend (Excel, CSV, TXT, MD, and JSON are supported directly on Cloudflare Pages).`
  );
}

function chunkSections(name: string, sections: Array<[string, Array<[number, string]>]>) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const isTable = ['xlsx', 'xlsm', 'xls', 'csv'].includes(ext);
  const out: Array<{ sheet_name: string; start_row: number; end_row: number; text: string }> = [];

  for (const [section, rows] of sections) {
    const header = isTable && rows.length > 0 ? rows[0][1] : '';
    let current: Array<[number, string]> = [];
    let size = 0;
    const flush = () => {
      if (!current.length) return;
      let body = current.map(([n, t]) => (isTable ? `Row ${n}: ${t}` : t)).join('\n');
      if (header && current[0][1] !== header) body = `Columns: ${header}\n${body}`;
      out.push({
        sheet_name: section,
        start_row: current[0][0],
        end_row: current[current.length - 1][0],
        text: body,
      });
      current = [];
      size = 0;
    };
    for (const [n, text] of rows) {
      if (current.length > 0 && size + text.length > CHUNK_CHARS) flush();
      current.push([n, text]);
      size += text.length;
    }
    flush();
  }
  return out;
}

function buildSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function requireAuth(cfg: SbConfig, request: Request) {
  const user = await getAuthUser(cfg, request);
  if (!user) {
    return {
      user: null,
      response: errorJson(
        'Authentication required. Please sign in or register to modify the Knowledge Base or add raw files.',
        401,
        'AUTH_REQUIRED'
      ),
    };
  }
  return { user, response: null };
}

function scoreSourceRelevance(source: SourceInfo, queryTokens: string[]): number {
  const nameLower = source.file_name.toLowerCase();
  const cat = source.category ?? classifySourceCategory(source.file_name);
  let score = 0;
  if (cat === 'policy') score += 3;
  else if (cat === 'avg_rates') score += 2.5;
  else if (cat === 'mis') score += 1.5;
  else if (cat === 'cam') score += 1.2;

  for (const tok of queryTokens) {
    if (nameLower.includes(tok)) score += 6;
    if (source.sheets.some((s) => s.toLowerCase().includes(tok))) score += 2;
  }
  return score;
}

interface VerifiedAnalyticsSnapshot {
  updatedAt: string;
  policyCount: number;
  policySourceIds: string[];
  avgRatesCount: number;
  avgRatesSourceIds: string[];
  misCount: number;
  misSourceIds: string[];
  policyExtract: string;
  avgRatesExtract: string;
  misExtract: string;
}

async function loadCamProfileForId(
  cfg: SbConfig,
  fid: string,
  kbIdx: Record<string, UploadRecord>,
  chatIdx: Record<string, UploadRecord>
): Promise<CamProfessionalProfile | null> {
  const isChat = fid.startsWith('chatfile:');
  const rec = isChat ? chatIdx[fid] : kbIdx[fid];
  if (!rec || !/\.(xlsx?|xlsm|csv)$/i.test(rec.name)) return null;

  const digest = fid.replace(/^(chatfile|upload):/i, '').trim();
  if (!digest) return null;
  const cacheBucket = isChat ? cfg.chatsBucket : cfg.kbBucket;
  const cacheKey = isChat ? `attachments/${digest}/cam_profile.json` : `config/cam_profiles/${digest}.json`;

  const cached = await sbDownloadJson<{ parsed: CamProfessionalProfile | null }>(cfg, cacheBucket, cacheKey).catch(() => null);
  if (cached && 'parsed' in cached) return cached.parsed;

  const remoteKey = rec.remote_path || (isChat ? `attachments/${digest}/${sanitizeStorageSegment(rec.name)}` : rawUploadObjectKey(digest, rec.name));
  const rawBucket = isChat ? cfg.chatsBucket : cfg.kbBucket;
  const bytes = await sbDownloadBytes(cfg, rawBucket, remoteKey).catch(() => null);
  if (!bytes) return null;

  const parsed = parseCamIncomeAndDegreeFromBytes(bytes, rec.name);
  await sbUploadJson(cfg, cacheBucket, cacheKey, { parsed }).catch(() => {});
  return parsed;
}

function stripPolicyInterestRateLines(text: string): string {
  return (text || '')
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0) {
        const label = trimmed.slice(0, eqIdx);
        const val = trimmed.slice(eqIdx + 1);
        if (/\b(rate\s*of\s*interest|interest\s*rate|min\s*roi|max\s*roi|roi|rai|irr|pricing\s*[–-]\s*roi|rates\s*[–-]|comparison\s*[–-]\s*roi)\b/i.test(label) && !/\bpf\b|processing\s*fee|tenure|vintage|cibil|foir/i.test(label)) {
          return null;
        }
        if (/\b(roi|rate\s*of\s*interest|interest\s*rate|irr)\b/i.test(label) || /\b(roi|rate\s*of\s*interest|interest\s*rate)\b/i.test(val)) {
          const cleanedVal = val
            .replace(/;?\s*(?:min|max)?\s*(?:rate\s*of\s*interest|interest\s*rate|roi|irr)\s*[:+\-]?\s*[^;|]+/gi, '')
            .replace(/^\s*[;|,–-]+\s*|\s*[;|,–-]+\s*$/g, '')
            .trim();
          const cleanedLabel = label
            .replace(/\s*\/\s*roi\b|\broi\s*\/\s*/gi, '')
            .replace(/\s*[–-]\s*roi\b/gi, '')
            .trim();
          return cleanedVal ? `${cleanedLabel} = ${cleanedVal}` : null;
        }
      } else if (/\b(rate\s*of\s*interest|interest\s*rate|\broi\b|\birr\b)\b/i.test(trimmed)) {
        return null;
      }
      return line;
    })
    .filter((l): l is string => l !== null)
    .join('\n');
}

function buildSystemPrompt(acfg: AssistantConfig, loanType?: string): string {
  const isProf = !loanType || loanType === 'Professional Loan' || loanType === 'Doctor Loan' || loanType === 'All Loan Types';
  const lines = [
    `You are ${acfg.name || 'F2 Lender Assistant'}, an expert financial and lending policy analyst for F2 Fintech.`,
    'STRICT ZERO-HALLUCINATION POLICY RULE: Answer strictly using ONLY verified facts from the provided Policy Checker tables (eligibility rules), the internal `interest_rates` reference table (interest rates ONLY), MIS summary, and parsed CAM/attached files.',
    'STRICT INTEREST RATE RULE (INTERNAL): Fetch interest rates / ROI EXCLUSIVELY from the provided `INTEREST RATES` section — NEVER from policy workbooks. In the user-facing answer, do NOT mention "interest_rates.xlsx", "from interest_rates file", or "interest_rates file only" — simply show the clean rate under `Interest Rate` (and write `—` or `Not available` if a rate is not listed).',
    'Do NOT invent, estimate, or alter any interest rate, CIBIL threshold, FOIR limit, loan amount, vintage, degree list, or borrower figure. When a non-rate field is missing, explicitly mark it "Not mentioned in policy".',
    'MANDATORY EXISTING RUNNING LOANS & BAJAJ MUTUAL RESTRICTION (APPLIES TO ALL LOAN PRODUCTS):',
    '  0. CAM Layout Rule: `LOGGED IN` is NOT an active loan; verify active vs closed tradelines strictly from the right-side `MEMBER NAME` / tradeline section.',
    '  1. Existing Unsecured Loan Restriction: If the applicant has an active unsecured loan with a lender running > 12 months, DO NOT recommend a new unsecured loan from that lender (suggest Top-Up only if eligible). If running <= 12 months or tenure/status is unknown, DO NOT recommend either a new loan or top-up — mark Excluded/Hold and request verification.',
    '  2. Closed Loans & Internal Bounces: Highlight any closed loan history with a lender and caution to verify internal track record/NOC/bounces before finalizing.',
    '  3. Special Bajaj Finance & Bajaj Markets Mutual Restriction: Active Bajaj Finance loan blocks Bajaj Markets (and vice versa).',
    ...(isProf
      ? [
          'PROFESSIONAL LOAN RULES (APPLIES ONLY TO PROFESSIONAL / DOCTOR LOAN):',
          '  - Separate Cash Income vs. Income (Other Than Cash) from the CAM.',
          '  - DO NOT consider Cash income for eligibility or FOIR.',
          '  - Calculate FOIR strictly on Income (Other Than Cash).',
          '  - Verify qualifying Professional Degree / Educational Qualification (Degree Basis*) per lender verbatim from each bank policy table.',
        ]
      : [
          `LOAN PRODUCT BOUNDARY: User selected "${loanType}". Do NOT apply Professional Loan Cash-exclusion or Degree Basis* rules unless the lender policy explicitly requires them for ${loanType}.`,
        ]),
    'OUTPUT FORMAT (MANDATORY FOR ELIGIBILITY / BORROWER / CAM CHECKS):',
    '  1. **Quick Summary** (2–4 concise sentences): Key borrower profile, top recommended lender(s), FOIR/income takeaway (Cash excluded for Professional Loan), and major blockers.',
    '  2. **Lender Eligibility & Fit Ranking** — ALWAYS include ONE complete Markdown table with these EXACT column headers (this powers the interactive eligibility gauge meters in the UI, so NEVER omit the `%` score in `Status / Fit` or drop lenders from the table):',
    '     `| Loan Category | Lender | Status / Fit | Est. Loan Amount | Interest Rate | Key Conditions & Reason |`',
    '     - Include **EVERY lender from the provided Policy Checker tables** ordered strictly **Best Fit → Worst Fit** (Eligible, Conditional, Top-Up Only, Ineligible, and Excluded).',
    '     - Format `Status / Fit` with an explicit percentage score from `0%` to `100%` grounded in the borrower vs policy match: e.g. `Eligible (88%)`, `Eligible (78%)`, `Conditional (62%)`, `Top-Up Only (>12m, 52%)`, `Not Eligible (15%)`, `Excluded (5%)`.',
    '     - Show clean `Interest Rate` values exclusively from the provided Interest Rates table (or `Not available` if missing) — do NOT mention "interest_rates file" or "interest_rates.xlsx" anywhere in the output.',
    '  3. **Information Needed to Proceed** *(only if specific missing docs or clarifications are needed)*.',
    '  For non-eligibility questions (general policy lookup, MIS analytics, partner overview, or interest rate tables), use clean structured Markdown tables and concise bullet points.',
  ];
  if (acfg.dos?.length) lines.push('Workspace Do Rules:', ...acfg.dos.map((d) => `- ${d}`));
  if (acfg.donts?.length) lines.push('Workspace Don\'t Rules:', ...acfg.donts.map((d) => `- ${d}`));
  if (acfg.policies?.trim()) lines.push(`Workspace Policy:\n${acfg.policies.trim()}`);
  return lines.join('\n');
}

const LOAN_TYPE_OPTIONS: string[] = [
  'Professional Loan',
  'Personal Loan',
  'Business Loan',
  'Doctor Loan',
  'OD / DOD',
  'Home Loan / LAP',
  'All Loan Types',
];

const LOAN_TYPE_PATTERNS: Array<{ canonical: string; rx: RegExp }> = [
  { canonical: 'Professional Loan', rx: /(?:^|[^a-z0-9])(professional[\s_-]*loans?|prof(?:essional)?[\s_-]*programme|degree[\s_-]*programme)(?:[^a-z0-9]|$)/i },
  { canonical: 'Doctor Loan', rx: /(?:^|[^a-z0-9])(doctor[\s_-]*loans?|sep[\s_-]*doctor)(?:[^a-z0-9]|$)/i },
  { canonical: 'Personal Loan', rx: /(?:^|[^a-z0-9])(personal[\s_-]*loans?|pl[\s_-]*loan)(?:[^a-z0-9]|$)/i },
  { canonical: 'Business Loan', rx: /(?:^|[^a-z0-9])(business[\s_-]*loans?|bl[\s_-]*loan|senp[\s_-]*business)(?:[^a-z0-9]|$)/i },
  { canonical: 'OD / DOD', rx: /(?:^|[^a-z0-9])(overdraft|drop[\s-]?line[\s_-]*od|hybrid[\s_-]*od|dod|gst[\s_-]*od|od[\s_-]*loan)(?:[^a-z0-9]|$)/i },
  { canonical: 'Home Loan / LAP', rx: /(?:^|[^a-z0-9])(home[\s_-]*loans?|housing[\s_-]*loans?|loan[\s_-]*against[\s_-]*property|lap)(?:[^a-z0-9]|$)/i },
  { canonical: 'Education Loan', rx: /(?:^|[^a-z0-9])education[\s_-]*loans?(?:[^a-z0-9]|$)/i },
  { canonical: 'Car Refinance', rx: /(?:^|[^a-z0-9])(?:car|auto|vehicle)[\s_-]*refinanc(?:e|ing)(?:[^a-z0-9]|$)/i },
  { canonical: 'Auto Loan', rx: /(?:^|[^a-z0-9])(auto|car)[\s_-]*loans?(?:[^a-z0-9]|$)/i },
  { canonical: 'Professional Loan', rx: /(?:^|[^a-z0-9])degree[\s_-]*basis\*?(?:[^a-z0-9]|$)/i },
  { canonical: 'All Loan Types', rx: /(?:^|[^a-z0-9])(?:all[\s_-]*(?:the[\s_-]*)?(?:loan[\s_-]*types|loans|available[\s_-]*policies|bank[\s_-]*policies|lender[\s_-]*policies|policies)|every[\s_-]*(?:bank[\s_-]*)?policy)(?:[^a-z0-9]|$)/i },
];

function extractLoanType(text: string): string | null {
  const raw = (text || '').trim();
  if (!raw) return null;
  for (const item of LOAN_TYPE_PATTERNS) {
    if (item.rx.test(raw)) return item.canonical;
  }
  return null;
}

function isInterestRateTableQuery(text: string): boolean {
  const q = (text || '').toLowerCase();
  if (!q) return false;
  const asksRate = /\b(interest\s*rates?|avg\.?\s*(?:bank\s*)?(?:interest|rates?|roi)|average\s*(?:bank\s*)?(?:interest|rates?|roi)|rate\s*of\s*interest|roi)\b/i.test(q);
  if (!asksRate) return false;
  const hasCamOrBorrowerCue = /(?:^|[^a-z0-9])(cam|appraisal|cibil|vintage|turnover|income|abb|borrower|applicant|proceed|recommend|suggest|eligible|eligibility)\b/i.test(q);
  return !hasCamOrBorrowerCue;
}

function isPolicyOrEligibilityQuestion(text: string): boolean {
  const q = (text || '').toLowerCase();
  return /\b(polic(?:y|ies)|eligib(?:le|ility)|recommend|suggest|lenders?\s+(?:for|match|check|accept|allow)|cibil|foir|vintage|turnover|degree\s*basis|cam|appraisal|document|audit|compare|criteria|norm|check\s+profile|best\s+(?:bank|lender))\b/i.test(q);
}

function isGreetingMessage(text: string): string | null {
  const q = (text || '').trim().toLowerCase().replace(/[!.,?]+$/g, '');
  if (/^(hi|hello|hey|good morning|good afternoon|good evening|hii+|hola)$/.test(q)) {
    return 'Hello! I am **F2 Lender Assistant**. Ask me about lender policies, eligibility checks, interest rates, banking partners, or attach a borrower CAM file to evaluate.';
  }
  return null;
}

function summarizeKbLoanTypes(sources: SourceInfo[]): string[] {
  const counts = new Map<string, number>();
  for (const s of sources) {
    const cat = s.category ?? classifySourceCategory(s.file_name);
    if (cat !== 'policy' && cat !== 'other') continue;
    const found = new Set<string>();
    for (const item of LOAN_TYPE_PATTERNS) {
      if (item.canonical !== 'All Loan Types' && item.rx.test(s.file_name)) {
        found.add(item.canonical);
      }
    }
    if (found.size === 0) found.add('Professional Loan');
    for (const t of found) counts.set(t, (counts.get(t) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([t, n]) => `${t} (${n} file${n > 1 ? 's' : ''})`);
}

async function handleChatAsk(context: PagesContext, cfg: SbConfig): Promise<Response> {
  const body = (await context.request.json().catch(() => ({}))) as {
    conversationId?: string;
    question?: string;
    scope?: ScopeSelection;
    attached?: string[];
  };
  const convId = String(body.conversationId || crypto.randomUUID().replace(/-/g, '').slice(0, 12));
  const question = String(body.question || '').trim();
  const scope = body.scope || { mode: 'quick', sources: [], source: null, sheet: null };
  const explicitAttached = Array.isArray(body.attached) ? body.attached : [];

  if (!question) return errorJson('Please enter a question.', 400);

  const apiKey = (context.env.NVIDIA_API_KEY || '').trim();
  const owner = await resolveChatOwner(cfg, context.request);
  const settings = await loadSettings(cfg);
  const acfg = await loadAssistantConfig(cfg);
  const convs = await loadChats(cfg);
  let conv = convs.find((c) => c.id === convId);
  if (conv && conv.ownerId !== owner.ownerKey) {
    return errorJson('Conversation not found.', 404);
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

  const encoder = new TextEncoder();
  const readable = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(buildSseEvent(event, data)));
      };
      try {
        // 1. Instant reply for simple greetings
        const instant = isGreetingMessage(question);
        if (instant && explicitAttached.length === 0 && !(scope.files || []).length) {
          send('token', { text: instant });
          const turn: ChatTurn = {
            question,
            standalone: question,
            answer: instant,
            mode: 'Assistant',
            meta: {},
            time: nowTimestamp(),
            scope,
          };
          conv!.turns.push(turn);
          conv!.updated = nowTimestamp();
          await saveChats(cfg, convs);
          send('done', { conversation: conv, turn, maskedSecret: false });
          return;
        }

        if (!apiKey) {
          send('error', { message: 'NVIDIA_API_KEY is not configured in Cloudflare Pages environment secrets.' });
          return;
        }

        send('status', { message: 'Loading Knowledge Base metadata from Supabase Storage...' });
        const [manifest, kbIdx, chatIdx] = await Promise.all([
          loadManifest(cfg),
          sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY).then((x) => x || {}).catch(() => ({} as Record<string, UploadRecord>)),
          sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.chatsBucket, CHAT_ATTACH_INDEX_KEY).then((x) => x || {}).catch(() => ({} as Record<string, UploadRecord>)),
        ]);
        const allSources = manifest.sources || [];

        // Carry over pending Loan Type or Profile clarification if user is replying to it
        let effectiveQuestion = question;
        let attachedIds = Array.from(new Set([...(scope.files || []), ...explicitAttached]));
        let explicitLoanType = (scope.loanType || '').trim() || extractLoanType(question) || undefined;
        const prevTurn = conv!.turns.length > 0 ? conv!.turns[conv!.turns.length - 1] : null;
        const pendingClarification = prevTurn?.meta?.loanTypePrompt;
        const pendingProfileClarification = prevTurn?.meta?.profileClarificationPrompt;
        let answeredProfileClarification = false;

        if (pendingClarification) {
          const replyLoanType = extractLoanType(question) || (scope.loanType || '').trim();
          const wordCount = question.trim().split(/\s+/).length;
          if (replyLoanType && wordCount <= 10) {
            explicitLoanType = replyLoanType;
            effectiveQuestion = `${pendingClarification.originalQuestion} (Requested Loan Type: ${replyLoanType})`;
            if (pendingClarification.attachedFileIds?.length) {
              attachedIds = Array.from(new Set([...attachedIds, ...pendingClarification.attachedFileIds]));
            }
          }
        } else if (pendingProfileClarification) {
          answeredProfileClarification = true;
          explicitLoanType = explicitLoanType || pendingProfileClarification.loanType;
          const isSkip = /^(proceed|skip|continue|evaluate|go ahead|proceed with current details|use current|none|not available|na|n\/a)\b/i.test(question.trim());
          effectiveQuestion = isSkip
            ? `${pendingProfileClarification.originalQuestion} (Requested Loan Type: ${explicitLoanType}; User chose to proceed with current CAM/profile details)`
            : `${pendingProfileClarification.originalQuestion} (Requested Loan Type: ${explicitLoanType}; Additional Borrower Details Provided: ${question})`;
          if (pendingProfileClarification.attachedFileIds?.length) {
            attachedIds = Array.from(new Set([...attachedIds, ...pendingProfileClarification.attachedFileIds]));
          }
        }

        // Parse any attached CAMs AND any KB CAM explicitly referenced by name in the question
        const parsedAttachedCams = (
          await Promise.all(attachedIds.map((fid) => loadCamProfileForId(cfg, fid, kbIdx, chatIdx)))
        ).filter((p): p is CamProfessionalProfile => Boolean(p));

        const qLower = effectiveQuestion.toLowerCase();
        const matchedKbCamIds =
          parsedAttachedCams.length === 0 && attachedIds.length === 0
            ? allSources
                .filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'cam' || /^cam_report_/i.test(s.file_name))
                .filter((s) => {
                  const stemTokens = s.file_name.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 4 && t !== 'cam' && t !== 'report' && t !== 'xlsx' && t !== 'copy');
                  return stemTokens.some((t) => qLower.includes(t));
                })
                .slice(0, 2)
                .map((s) => s.source_id)
            : [];
        const parsedMatchedKbCams = (
          await Promise.all(matchedKbCamIds.map((sid) => loadCamProfileForId(cfg, sid, kbIdx, chatIdx)))
        ).filter((p): p is CamProfessionalProfile => Boolean(p));
        const activeParsedCams = parsedAttachedCams.length > 0 ? parsedAttachedCams : parsedMatchedKbCams;
        const camDetectedLoanType =
          activeParsedCams.map((c) => extractLoanType(c.camHeader || '')).find(Boolean) || null;

        // Ask which type of loan before checking policies / CAM / eligibility when not yet specified
        const isPolicyOrCamFlow = attachedIds.length > 0 || activeParsedCams.length > 0 || isPolicyOrEligibilityQuestion(effectiveQuestion);
        if (
          !explicitLoanType &&
          isPolicyOrCamFlow &&
          !isBankingPartnersPrompt(question) &&
          !isInterestRateTableQuery(question)
        ) {
          const kbTypes = summarizeKbLoanTypes(allSources);
          const kbCoverageText = kbTypes.length > 0 ? kbTypes.join(', ') : 'Professional Loan policies';
          const camPreview = activeParsedCams.length > 0 ? `\n\n${formatCamAttachSummaryMarkdown(activeParsedCams)}\n` : '';
          const clarifyReply = [
            camDetectedLoanType
              ? `I noted **${camDetectedLoanType}** in the CAM header, and before checking lender policies I want to confirm: **which type of loan** would you like me to evaluate?`
              : 'Before I look up the lender policies, **which type of loan** are you asking about?',
            camPreview,
            '- Options: **Professional Loan**, **Personal Loan**, **Business Loan**, **Doctor Loan**, **OD / DOD**, **Home Loan / LAP**, or **All Loan Types**',
            `- **Current Knowledge Base coverage**: ${kbCoverageText}. *(Confirming the loan type ensures I only apply policies matching that product—for **Professional Loan**, Cash income is excluded, Income (Other Than Cash) calculates FOIR, and **Degree Basis\\*** applies only to Professional Loan.)*`,
          ].join('\n');

          const analysisMeta = {
            intent: attachedIds.length > 0 || activeParsedCams.length > 0 ? 'document_audit' : 'policy_lookup',
            summaryLabel: 'Confirm loan type before policy lookup',
            showPartnerCards: false,
          };
          send('analysis', { analysis: analysisMeta });
          send('token', { text: clarifyReply });

          const turn: ChatTurn = {
            question,
            standalone: question,
            answer: clarifyReply,
            mode: 'Loan Type Check',
            meta: {
              ...(attachedIds.length > 0 ? { files: attachedIds } : {}),
              analysis: analysisMeta,
              loanTypePrompt: {
                originalQuestion: question,
                attachedFileIds: attachedIds,
                camDetectedLoanType,
                availableLoanTypesInKb: kbTypes,
                options: LOAN_TYPE_OPTIONS,
              },
            },
            time: nowTimestamp(),
            scope,
          };
          conv!.turns.push(turn);
          conv!.updated = nowTimestamp();
          if (!conv!.title) conv!.title = makeTitle(question);
          await saveChats(cfg, convs);
          send('done', { conversation: conv, turn, maskedSecret: false });
          return;
        }

        // Quick Profile Check for missing policy-gating fields on CAM / borrower evaluations
        const userRequestedImmediateRun = /\b(skip|proceed|evaluate now|answer directly|without asking|use current)\b/i.test(question);
        const hasAlreadyAskedProfileBefore = conv!.turns.some((t) => Boolean(t.meta?.profileClarificationPrompt));
        const isEligibilityEval = activeParsedCams.length > 0 || /\b(eligib|recommend|suggest|check\s+profile|best\s+(?:bank|lender))\b/i.test(effectiveQuestion);

        if (
          explicitLoanType &&
          isEligibilityEval &&
          !answeredProfileClarification &&
          !hasAlreadyAskedProfileBefore &&
          !userRequestedImmediateRun &&
          !isBankingPartnersPrompt(question) &&
          !isInterestRateTableQuery(question) &&
          !(attachedIds.length > 0 && parsedAttachedCams.length === 0)
        ) {
          const historyText = conv!.turns.slice(-6).map((t) => `${t.question}\n${t.answer}`).join('\n');
          const missingCheck = detectMissingPolicyGatingQuestions({
            loanType: explicitLoanType,
            parsedCams: activeParsedCams,
            profile: {},
            questionAndHistory: `${historyText}\n${effectiveQuestion}`,
            maxQuestions: 4,
          });
          if (missingCheck.questions.length > 0) {
            const preReply = [
              missingCheck.knownSummary
                ? `Before I finalize **${explicitLoanType}** eligibility for **${missingCheck.knownSummary}**, a few key details needed by most bank policies are missing or not provided.`
                : `Before I finalize **${explicitLoanType}** eligibility, please share these quick details needed by most bank policies:`,
              '',
              'Please answer these quick questions for an accurate prediction:',
              ...missingCheck.questions.map((qText, idx) => `${idx + 1}. ${qText}`),
              '',
              '*(Reply with the details above, or type **"proceed"** / click **Proceed with current details** to evaluate with what we have.)*',
            ].join('\n');

            const analysisMeta = {
              intent: 'eligibility_match',
              loanType: explicitLoanType,
              summaryLabel: `Quick Profile Check (${explicitLoanType})`,
              showPartnerCards: false,
            };
            send('analysis', { analysis: analysisMeta });
            send('token', { text: preReply });

            const turn: ChatTurn = {
              question,
              standalone: effectiveQuestion,
              answer: preReply,
              mode: 'Quick Profile Check',
              meta: {
                ...(attachedIds.length > 0 ? { files: attachedIds } : {}),
                analysis: analysisMeta,
                profileClarificationPrompt: {
                  originalQuestion: effectiveQuestion,
                  attachedFileIds: attachedIds,
                  loanType: explicitLoanType,
                  questions: missingCheck.questions,
                },
              },
              time: nowTimestamp(),
              scope,
            };
            conv!.turns.push(turn);
            conv!.updated = nowTimestamp();
            if (!conv!.title) conv!.title = makeTitle(question);
            await saveChats(cfg, convs);
            send('done', { conversation: conv, turn, maskedSecret: false });
            return;
          }
        }

        const analysisMeta = {
          intent: isBankingPartnersPrompt(effectiveQuestion) ? 'general_ai' : attachedIds.length > 0 || activeParsedCams.length > 0 ? 'eligibility_match' : 'policy_lookup',
          loanType: explicitLoanType,
          summaryLabel: explicitLoanType ? `Loan Type: ${explicitLoanType}` : 'Verified KB Policy Analysis',
          showPartnerCards: isBankingPartnersPrompt(effectiveQuestion),
        };
        send('analysis', { analysis: analysisMeta });
        send('status', { message: 'Loading ALL verbatim policy tables, average rates, and MIS analytics from Supabase...' });

        // 1. Always load the complete verified analytics snapshot — and auto-rebuild if avg_rates files changed!
        let verifiedSnap = await sbDownloadJson<VerifiedAnalyticsSnapshot>(cfg, cfg.kbBucket, VERIFIED_ANALYTICS_SNAPSHOT_KEY).catch(() => null);
        const liveAvgRateIds = getLiveAvgRateSourceIds(kbIdx);
        if (!verifiedSnap || !sameIdSet(verifiedSnap.avgRatesSourceIds, liveAvgRateIds)) {
          const rebuilt = await rebuildLiveRatesAndSnapshots(cfg, kbIdx).catch(() => null);
          if (rebuilt) {
            verifiedSnap = {
              ...(verifiedSnap || {
                updatedAt: nowTimestamp(),
                policyCount: 0,
                policySourceIds: [],
                misCount: 0,
                misSourceIds: [],
                policyExtract: '',
                misExtract: '',
              }),
              avgRatesCount: rebuilt.avgRateFiles.length,
              avgRatesSourceIds: rebuilt.avgRatesSourceIds,
              avgRatesExtract: rebuilt.avgRatesExtract,
            };
          }
        }
        const snapPolicyIds = new Set(verifiedSnap?.policySourceIds || []);
        const snapAvgIds = new Set(verifiedSnap?.avgRatesSourceIds || []);

        // 2. Also fetch digests for any NEW policy / avg_rates files uploaded after the snapshot (or explicitly selected book/sheet)
        const extraSources = allSources.filter((s) => {
          const cat = s.category ?? classifySourceCategory(s.file_name);
          if (scope.mode === 'book' || scope.mode === 'sheet') {
            return s.source_id === scope.source;
          }
          if (cat === 'policy' && !snapPolicyIds.has(s.source_id)) return true;
          if (cat === 'avg_rates' && !snapAvgIds.has(s.source_id)) return true;
          return false;
        });

        const extraDigestParts: string[] = [];
        const loadedExtra = await Promise.all(
          extraSources.slice(0, 12).map(async (s) => {
            const key = await kbDigestObjectKey(s.source_id);
            const kb = await sbDownloadJson<KnowledgeBaseData>(cfg, cfg.kbBucket, key).catch(() => null);
            return { s, kb };
          })
        );
        for (const { s, kb } of loadedExtra) {
          if (!kb?.workbook_digest) continue;
          const bodyText = scope.mode === 'sheet' && scope.sheet && kb.sheets?.[scope.sheet]?.digest
            ? kb.sheets[scope.sheet].digest
            : kb.workbook_digest;
          const cat = s.category ?? classifySourceCategory(s.file_name);
          const sanitizedBody = cat === 'policy' ? stripPolicyInterestRateLines(bodyText) : bodyText;
          extraDigestParts.push(`\n### SOURCE: ${s.file_name} (${cat})\n${sanitizedBody.slice(0, 24_000)}`);
        }

        // 3. Exact structured CAM extraction for attached files (or matched KB CAMs!)
        const isProfLoan = !explicitLoanType || explicitLoanType === 'Professional Loan' || explicitLoanType === 'Doctor Loan' || explicitLoanType === 'All Loan Types';
        const structuredCamExtract = activeParsedCams.length > 0
          ? buildAttachedCamProfessionalExtract(activeParsedCams, isProfLoan)
          : '';

        // 4. Raw chunks for non-CAM attached files (or supplemental detail for attached CAMs)
        const attachParts: string[] = [];
        for (const fid of attachedIds) {
          if (fid.startsWith('chatfile:')) {
            const digest = fid.slice('chatfile:'.length).trim();
            const pts = await sbDownloadJson<ChunkPoint[]>(cfg, cfg.chatsBucket, `attachments/${digest}/chunks.json`).catch(() => null);
            if (pts && pts.length > 0) {
              const txt = pts.map((p) => `[${p.payload.sheet_name}]\n${p.payload.text}`).join('\n\n').slice(0, 40_000);
              attachParts.push(`\n### ATTACHED FILE RAW DATA: ${pts[0].payload.file_name}\n${txt}`);
            }
          } else {
            const key = await kbDigestObjectKey(fid);
            const kb = await sbDownloadJson<KnowledgeBaseData>(cfg, cfg.kbBucket, key).catch(() => null);
            if (kb?.workbook_digest) {
              attachParts.push(`\n### ATTACHED FILE RAW DATA: ${kb.file_name}\n${kb.workbook_digest.slice(0, 40_000)}`);
            }
          }
        }

        const partnersSnap = await sbDownloadJson<{ partners?: Array<{ id: string; loanRange?: string; minInterestRate?: string; avgInterestRate?: string; policyRoiDetails?: string; cibilRule?: string; misApps?: number; misDisbursed?: number }> }>(
          cfg,
          cfg.kbBucket,
          PARTNERS_SNAPSHOT_KEY
        ).catch(() => null);
        const partnerSummary = (partnersSnap?.partners || [])
          .map(
            (p) =>
              `- ${p.id}: Range=${p.loanRange || '—'}, InterestRate=${p.avgInterestRate || 'Not available'}, CIBIL=${p.cibilRule || '—'}, MIS Apps=${p.misApps ?? 0}, Disb=${p.misDisbursed ?? 0}`
          )
          .join('\n');

        const historyBlock = conv!.turns
          .slice(-Math.max(1, settings.memory_turns || 6))
          .map((t) => `User: ${t.question}\nAssistant: ${t.answer.slice(0, 1500)}`)
          .join('\n\n');

        const manifestLines = allSources
          .map((s) => `- ${s.file_name} [${s.category || classifySourceCategory(s.file_name)}] (${s.chunks} chunks, ${s.kb_status})`)
          .join('\n');

        const needsMis = /\b(mis|tracker|disburs|reject|bounce|login|pipeline|month|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|2026|remark|poc|trend)\b/i.test(effectiveQuestion);

        const userPrompt = [
          explicitLoanType ? `Requested Loan Type: ${explicitLoanType}` : '',
          structuredCamExtract ? `## VERIFIED STRUCTURED CAM EXTRACTION (EXACT VALUES — TRUST FIRST)\n${structuredCamExtract}` : '',
          attachParts.length ? `## ATTACHED FILE CONTENT\n${attachParts.join('\n')}` : '',
          verifiedSnap?.policyExtract ? `## VERBATIM LENDER POLICY CHECKER TABLES (${verifiedSnap.policyCount} WORKBOOKS — ELIGIBILITY RULES ONLY; INTEREST RATES REMOVED)\n${stripPolicyInterestRateLines(verifiedSnap.policyExtract)}` : '',
          verifiedSnap?.avgRatesExtract ? `## INTEREST RATES (INTERNAL ONLY SOURCE — DO NOT CITE FILE NAME IN OUTPUT)\n${verifiedSnap.avgRatesExtract}` : '',
          (needsMis || !explicitLoanType) && verifiedSnap?.misExtract ? `## MONTHLY MIS TRACKER SUMMARY (${verifiedSnap.misCount} FILES)\n${verifiedSnap.misExtract}` : '',
          extraDigestParts.length ? `## ADDITIONAL KNOWLEDGE BASE SOURCES\n${extraDigestParts.join('\n')}` : '',
          partnerSummary ? `## LIVE BANKING PARTNERS SUMMARY\n${partnerSummary}` : '',
          `## Knowledge Base Manifest (${allSources.length} files)\n${manifestLines}`,
          historyBlock ? `## Recent Conversation Memory\n${historyBlock}` : '',
          `## User Question\n${effectiveQuestion}`,
          isEligibilityEval
            ? `REMINDER: Include the complete ranked Markdown table "| Loan Category | Lender | Status / Fit | Est. Loan Amount | Interest Rate | Key Conditions & Reason |" with EVERY lender from the Policy Checker tables (Best Fit -> Worst Fit) and an explicit % score inside Status / Fit (e.g. "Eligible (85%)", "Conditional (60%)", "Not Eligible (15%)") so the interactive eligibility gauge meters render properly.`
            : '',
        ]
          .filter(Boolean)
          .join('\n\n');

        const policyCountLoaded = (verifiedSnap?.policyCount || 0) + loadedExtra.filter((d) => d.kb).length;
        send('status', {
          message: `Loaded ${policyCountLoaded} policy/KB source(s)${activeParsedCams.length ? ` + ${activeParsedCams.length} parsed CAM profile(s)` : ''}${attachParts.length ? ` + ${attachParts.length} attached file(s)` : ''}. Generating answer...`,
        });

        const model = settings.model || DEFAULT_MODEL;
        const aiRes = await fetch(`${NVIDIA_BASE_URL}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            stream: true,
            temperature: 0.1,
            top_p: 0.9,
            max_tokens: Math.min(8192, Math.max(512, settings.final_tokens || 4096)),
            chat_template_kwargs: { enable_thinking: false },
            messages: [
              { role: 'system', content: buildSystemPrompt(acfg, explicitLoanType) },
              { role: 'user', content: userPrompt },
            ],
          }),
        });

        if (!aiRes.ok || !aiRes.body) {
          const errBody = await aiRes.text().catch(() => '');
          send('error', { message: `AI API error (HTTP ${aiRes.status}): ${errBody.slice(0, 300)}` });
          return;
        }

        const reader = aiRes.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        let fullAnswer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (payload === '[DONE]') continue;
            try {
              const parsed = JSON.parse(payload) as {
                choices?: Array<{ delta?: { content?: string } }>;
              };
              const delta = parsed.choices?.[0]?.delta?.content || '';
              if (delta) {
                fullAnswer += delta;
                send('token', { text: delta });
              }
            } catch {
              // ignore partial SSE line
            }
          }
        }

        if (!fullAnswer.trim()) {
          send('error', { message: 'Model returned an empty response. Please try again or check the selected model in Settings.' });
          return;
        }

        if (acfg.show_disclaimer && acfg.disclaimer && !fullAnswer.includes(acfg.disclaimer)) {
          const disc = `\n\n---\n*${acfg.disclaimer}*`;
          fullAnswer += disc;
          send('token', { text: disc });
        }

        const turn: ChatTurn = {
          question,
          standalone: effectiveQuestion,
          answer: fullAnswer,
          mode: attachedIds.length > 0 ? 'Attached files + KB' : scope.mode === 'quick' ? 'Quick Ask' : scope.mode === 'search' ? 'Deep search' : scope.mode,
          meta: {
            ...(attachedIds.length > 0 ? { files: attachedIds } : {}),
            analysis: analysisMeta,
            note: `Supabase KB: ${policyCountLoaded} policy/KB source(s)${activeParsedCams.length ? ` + ${activeParsedCams.length} parsed CAM` : ''}`,
          },
          time: nowTimestamp(),
          scope,
        };
        conv!.turns.push(turn);
        conv!.updated = nowTimestamp();
        if (!conv!.title) conv!.title = makeTitle(question);
        await saveChats(cfg, convs);

        send('done', { conversation: conv, turn, maskedSecret: false });
      } catch (err) {
        send('error', { message: err instanceof Error ? err.message : String(err) });
      } finally {
        controller.close();
      }
    },
  });

  const sseHeaders: Record<string, string> = {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  };
  if (owner.setGuestCookie) sseHeaders['Set-Cookie'] = owner.setGuestCookie;

  return new Response(readable, { headers: sseHeaders });
}

async function handleKbBuild(context: PagesContext, cfg: SbConfig): Promise<Response> {
  const auth = await requireAuth(cfg, context.request);
  if (auth.response) return auth.response;

  const body = (await context.request.json().catch(() => ({}))) as {
    mode?: 'selected' | 'missing' | 'first_n';
    sourceIds?: string[];
    firstN?: number;
    skipReady?: boolean;
    force?: boolean;
  };

  const encoder = new TextEncoder();
  const readable = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(buildSseEvent(event, data)));
      };
      try {
      const apiKey = (context.env.NVIDIA_API_KEY || '').trim();
      if (!apiKey) {
        await send('error', { message: 'NVIDIA_API_KEY is not configured in Cloudflare Pages environment secrets.' });
        return;
      }

      const manifest = await loadManifest(cfg);
      const index = (await sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY).catch(() => null)) || {};
      const byId = new Map(manifest.sources.map((s) => [s.source_id, s]));
      const mode = body.mode || 'missing';
      let targets: SourceInfo[] = [];

      if (mode === 'selected') {
        targets = (body.sourceIds || []).map((id) => byId.get(id)).filter((s): s is SourceInfo => Boolean(s));
      } else if (mode === 'missing') {
        targets = manifest.sources.filter((s) => s.kb_status !== 'Ready');
      } else {
        targets = manifest.sources.slice(0, Math.max(1, Number(body.firstN) || 5));
        if (body.skipReady !== false && !body.force) {
          targets = targets.filter((s) => s.kb_status !== 'Ready');
        }
      }

      if (targets.length === 0) {
        await send('log', { message: 'No workbooks need building for this selection.' });
        await send('done', { built: 0 });
        return;
      }

      const settings = await loadSettings(cfg);
      const model = settings.kb_model || settings.model || DEFAULT_MODEL;
      let built = 0;

      for (let i = 0; i < targets.length; i++) {
        const src = targets[i];
        await send('progress', { done: i, total: targets.length, message: `Processing ${src.file_name}...` });
        const rec = index[src.source_id];
        if (!rec) {
          await send('log', { message: `${src.file_name}: upload metadata not found.` });
          continue;
        }
        const digest = src.source_id.replace(/^upload:/i, '').trim();
        const remoteKey = rec.remote_path || rawUploadObjectKey(digest, rec.name);
        const bytes = await sbDownloadBytes(cfg, cfg.kbBucket, remoteKey).catch(() => null);
        if (!bytes) {
          await send('log', { message: `${src.file_name}: raw file missing in Supabase Storage.` });
          continue;
        }

        try {
          const sections = await extractTextSections(rec.name, bytes);
          const chunks = chunkSections(rec.name, sections);
          const sheets: Record<string, { digest: string; chunks: number; failed_batches: number[] }> = {};
          for (const c of chunks) {
            if (!sheets[c.sheet_name]) sheets[c.sheet_name] = { digest: '', chunks: 0, failed_batches: [] };
            sheets[c.sheet_name].digest += `${c.text}\n`;
            sheets[c.sheet_name].chunks += 1;
          }
          const combined = Object.entries(sheets)
            .map(([n, v]) => `[Sheet: ${n}]\n${v.digest}`)
            .join('\n\n');

          let wbDigest = combined;
          if (combined.length > KB_DIGEST_CAP) {
            const prompt = `Summarize this financial workbook faithfully, preserving lender names, ROI rates, CIBIL rules, totals, and exact figures.\n\nWorkbook: ${rec.name}\n\n${combined.slice(0, 60_000)}`;
            const aiRes = await fetch(`${NVIDIA_BASE_URL}/chat/completions`, {
              method: 'POST',
              headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                model,
                messages: [{ role: 'user', content: prompt }],
                max_tokens: 1800,
                temperature: 0.1,
                top_p: 0.9,
                chat_template_kwargs: { enable_thinking: false },
              }),
            });
            if (aiRes.ok) {
              const aiJson = (await aiRes.json()) as { choices?: Array<{ message?: { content?: string } }> };
              wbDigest = aiJson.choices?.[0]?.message?.content || combined.slice(0, KB_DIGEST_CAP);
            } else {
              wbDigest = combined.slice(0, KB_DIGEST_CAP);
            }
          }

          const builtAt = nowTimestamp();
          const kbKey = await kbDigestObjectKey(src.source_id);
          await sbUploadJson(cfg, cfg.kbBucket, kbKey, {
            source_id: src.source_id,
            file_name: src.file_name,
            file_path: src.file_path,
            model: combined.length <= KB_DIGEST_CAP ? 'raw text' : model,
            built_at: builtAt,
            complete: true,
            wb_is_concat: combined.length <= KB_DIGEST_CAP,
            workbook_digest: wbDigest,
            sheets,
          } satisfies KnowledgeBaseData);

          src.kb_status = 'Ready';
          src.built_at = builtAt;
          built++;
          await send('log', { message: `${src.file_name} ready.` });
        } catch (err) {
          await send('log', { message: `${src.file_name}: ${err instanceof Error ? err.message : String(err)}` });
        }
      }

      await saveManifest(cfg, manifest);
      await send('progress', { done: targets.length, total: targets.length });
      await send('done', { built });
    } catch (err) {
      send('error', { message: err instanceof Error ? err.message : String(err) });
    } finally {
      controller.close();
    }
    },
  });

  const sseHeaders: Record<string, string> = {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  };
  return new Response(readable, { headers: sseHeaders });
}

async function handleApi(context: PagesContext): Promise<Response> {
  const { request, env } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();
  const cfg = getSbConfig(env);

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }

  // ---- AUTH ----
  if (path === '/api/auth/me' && method === 'GET') {
    const owner = await resolveChatOwner(cfg, request);
    return jsonResponse(
      { user: owner.user },
      200,
      owner.setGuestCookie ? { 'Set-Cookie': owner.setGuestCookie } : undefined
    );
  }

  if (path === '/api/auth/register' && method === 'POST') {
    if (!cfg.enabled) return errorJson('Supabase is not configured on this deployment.', 500);
    const body = (await request.json().catch(() => ({}))) as { name?: unknown; email?: unknown; password?: unknown };
    const result = await registerUser(cfg, body);
    if (!result.ok) return errorJson(result.error, result.status);
    return jsonResponse({ user: result.user }, 201, { 'Set-Cookie': buildSessionCookie(result.token, request) });
  }

  if (path === '/api/auth/login' && method === 'POST') {
    if (!cfg.enabled) return errorJson('Supabase is not configured on this deployment.', 500);
    const body = (await request.json().catch(() => ({}))) as { email?: unknown; password?: unknown };
    const result = await loginUser(cfg, body);
    if (!result.ok) return errorJson(result.error, result.status);
    return jsonResponse({ user: result.user }, 200, { 'Set-Cookie': buildSessionCookie(result.token, request) });
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    await logoutUser(cfg, request);
    return jsonResponse({ ok: true }, 200, { 'Set-Cookie': buildClearSessionCookie(request) });
  }

  // ---- SYSTEM & STATUS ----
  if (path === '/api/status' && method === 'GET') {
    const [manifest, convs, settings, owner] = await Promise.all([
      loadManifest(cfg),
      loadChats(cfg),
      loadSettings(cfg),
      resolveChatOwner(cfg, request),
    ]);
    const apiKey = (env.NVIDIA_API_KEY || '').trim();
    const readyCount = manifest.sources.filter((s) => s.kb_status === 'Ready').length;
    const ownerChatsCount = convs.filter((c) => c.ownerId === owner.ownerKey).length;
    const problem = !cfg.enabled
      ? 'Supabase environment variables are missing in Cloudflare Pages.'
      : !apiKey
      ? 'Add NVIDIA_API_KEY to Cloudflare Pages environment secrets.'
      : null;

    const status: SystemStatus = {
      connected: problem === null,
      problem,
      totalVectors: manifest.totalVectors,
      model: settings.model || DEFAULT_MODEL,
      memoryEnabled: settings.memory_enabled,
      workbooksCount: manifest.sources.length,
      readyCount,
      chatsCount: ownerChatsCount,
    };
    return jsonResponse(
      status,
      200,
      owner.setGuestCookie ? { 'Set-Cookie': owner.setGuestCookie } : undefined
    );
  }

  if (path === '/api/network-origin' && method === 'GET') {
    return jsonResponse({ origin: url.origin });
  }

  // ---- PARTNERS & INTEREST RATES (auto-rebuilds from live interest_rates file whenever changed) ----
  if (path === '/api/partners' && method === 'GET') {
    const [index, snap] = await Promise.all([
      sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY).then((x) => x || {}).catch(() => ({} as Record<string, UploadRecord>)),
      sbDownloadJson<Record<string, unknown> & { avgRatesSourceIds?: string[] }>(cfg, cfg.kbBucket, PARTNERS_SNAPSHOT_KEY).catch(() => null),
    ]);
    const liveIds = getLiveAvgRateSourceIds(index);
    if (!snap || !sameIdSet(snap.avgRatesSourceIds, liveIds)) {
      const rebuilt = await rebuildLiveRatesAndSnapshots(cfg, index).catch(() => null);
      if (rebuilt) return jsonResponse(rebuilt.partnersSnapshot);
    }
    if (snap) return jsonResponse(snap);
    return jsonResponse({ partners: [], count: 0, activeInKbCount: 0, sourcesCount: 0, syncedAt: nowTimestamp() });
  }

  if (path === '/api/interest-rates' && method === 'GET') {
    const [index, snap] = await Promise.all([
      sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY).then((x) => x || {}).catch(() => ({} as Record<string, UploadRecord>)),
      sbDownloadJson<Record<string, unknown> & { avgRatesSourceIds?: string[] }>(cfg, cfg.kbBucket, INTEREST_RATES_SNAPSHOT_KEY).catch(() => null),
    ]);
    const liveIds = getLiveAvgRateSourceIds(index);
    if (!snap || !sameIdSet(snap.avgRatesSourceIds, liveIds)) {
      const rebuilt = await rebuildLiveRatesAndSnapshots(cfg, index).catch(() => null);
      if (rebuilt) return jsonResponse(rebuilt.interestRatesSnapshot);
    }
    if (snap) return jsonResponse(snap);
    return jsonResponse({ partners: [], extraRows: [], avgRateFiles: [], policyFilesCount: 0, syncedAt: nowTimestamp() });
  }

  // ---- SOURCES, UPLOADS & KB ----
  if (path === '/api/sources' && method === 'GET') {
    const [manifest, index] = await Promise.all([
      loadManifest(cfg),
      sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY).then((x) => x || {}).catch(() => ({} as Record<string, UploadRecord>)),
    ]);
    const uploads = Object.entries(index || {}).map(([sid, info]) => ({
      source_id: sid,
      name: info.name,
      path: info.remote_path || info.path || '',
      category: resolveSourceCategory({ name: info.name, category: info.category }),
      added: info.added,
      chunks: info.chunks,
      exists: true,
    }));
    return jsonResponse({ sources: manifest.sources, uploads });
  }

  if (path === '/api/uploads' && method === 'POST') {
    const auth = await requireAuth(cfg, request);
    if (auth.response) return auth.response;

    const form = await request.formData();
    const files = form.getAll('files').filter((f): f is File => typeof f !== 'string');
    if (!files.length) return errorJson('No files uploaded.', 400);

    const rawCat = String(form.get('category') || 'auto').trim().toLowerCase();
    const explicitCategory: SourceCategory | undefined =
      rawCat === 'mis' || rawCat === 'policy' || rawCat === 'cam' || rawCat === 'avg_rates' || rawCat === 'other'
        ? rawCat
        : undefined;

    const [index, manifest] = await Promise.all([
      sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY).then((x) => x || {}),
      loadManifest(cfg),
    ]);

    const ids: string[] = [];
    const messages: string[] = [];
    const errors: string[] = [];

    for (const file of files) {
      try {
        const name = sanitizeFilename(file.name);
        const bytes = new Uint8Array(await file.arrayBuffer());
        const digest = (await sha256Hex(bytes)).slice(0, 16);
        const sid = `upload:${digest}`;
        const category = explicitCategory ?? classifySourceCategory(name);

        if (index[sid]) {
          if (explicitCategory && index[sid].category !== explicitCategory) {
            index[sid].category = explicitCategory;
            const sEntry = manifest.sources.find((s) => s.source_id === sid);
            if (sEntry) sEntry.category = explicitCategory;
          }
          ids.push(sid);
          messages.push(`${index[sid].name} is already stored.`);
          continue;
        }

        const sections = await extractTextSections(name, bytes);
        const chunks = chunkSections(name, sections);
        if (!chunks.length) {
          errors.push(`${name}: No readable text found.`);
          continue;
        }

        const remotePath = rawUploadObjectKey(digest, name);
        await sbUploadBytes(cfg, cfg.kbBucket, remotePath, bytes, guessContentType(name));

        const sheets: Record<string, { digest: string; chunks: number; failed_batches: number[] }> = {};
        const sheetCounts: Record<string, number> = {};
        for (const c of chunks) {
          if (!sheets[c.sheet_name]) sheets[c.sheet_name] = { digest: '', chunks: 0, failed_batches: [] };
          sheets[c.sheet_name].digest += `${c.text}\n`;
          sheets[c.sheet_name].chunks += 1;
          sheetCounts[c.sheet_name] = (sheetCounts[c.sheet_name] || 0) + 1;
        }
        const whole = Object.entries(sheets)
          .map(([n, v]) => `[Sheet: ${n}]\n${v.digest}`)
          .join('\n\n');
        const ready = whole.length <= KB_DIGEST_CAP;
        const builtAt = ready ? nowTimestamp() : null;

        if (ready) {
          await sbUploadJson(cfg, cfg.kbBucket, await kbDigestObjectKey(sid), {
            source_id: sid,
            file_name: name,
            file_path: remotePath,
            model: 'raw text',
            built_at: builtAt!,
            complete: true,
            wb_is_concat: true,
            workbook_digest: whole,
            sheets,
          } satisfies KnowledgeBaseData);
        }

        index[sid] = {
          name,
          remote_path: remotePath,
          category,
          added: nowTimestamp(),
          chunks: chunks.length,
        };
        manifest.sources.push({
          source_id: sid,
          file_name: name,
          file_path: remotePath,
          category,
          sheet_chunks: sheetCounts,
          sheets: Object.keys(sheetCounts).sort(),
          chunks: chunks.length,
          kb_status: ready ? 'Ready' : 'Not built',
          built_at: builtAt,
        });
        manifest.totalVectors += chunks.length;

        ids.push(sid);
        messages.push(`${name} stored (${ready ? 'ready for Quick Ask' : 'build it on the Knowledge Base page'}).`);
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    await Promise.all([
      sbUploadJson(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY, index),
      saveManifest(cfg, manifest),
    ]);
    // Immediately rebuild live interest rates, partner cards, and chat rate table if any avg_rates file changed
    await rebuildLiveRatesAndSnapshots(cfg, index).catch(() => {});
    return jsonResponse({ ids, messages, errors });
  }

  const downloadMatch = path.match(/^\/api\/uploads\/([^/]+)\/download$/);
  if (downloadMatch && method === 'GET') {
    const sid = decodeURIComponent(downloadMatch[1]);
    const index = (await sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY).catch(() => null)) || {};
    const info = index[sid];
    if (!info) return errorJson('File not found.', 404);
    const digest = sid.replace(/^upload:/i, '').trim();
    const remoteKey = info.remote_path || rawUploadObjectKey(digest, info.name);
    const bytes = await sbDownloadBytes(cfg, cfg.kbBucket, remoteKey);
    if (!bytes) return errorJson('File missing in Supabase Storage.', 404);
    return new Response(bytes as BodyInit, {
      headers: {
        'Content-Type': guessContentType(info.name),
        'Content-Disposition': `attachment; filename="${encodeURIComponent(info.name)}"`,
      },
    });
  }

  const deleteOneMatch = path.match(/^\/api\/uploads\/([^/]+)$/);
  if (deleteOneMatch && method === 'DELETE') {
    const auth = await requireAuth(cfg, request);
    if (auth.response) return auth.response;
    const sid = decodeURIComponent(deleteOneMatch[1]);
    const [index, manifest] = await Promise.all([
      sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY).then((x) => x || {}),
      loadManifest(cfg),
    ]);
    const toDeleteKeys: string[] = [await kbDigestObjectKey(sid)];
    if (index[sid]) {
      const digest = sid.replace(/^upload:/i, '').trim();
      toDeleteKeys.push(index[sid].remote_path || rawUploadObjectKey(digest, index[sid].name));
      delete index[sid];
    }
    const removedSrc = manifest.sources.find((s) => s.source_id === sid);
    manifest.sources = manifest.sources.filter((s) => s.source_id !== sid);
    if (removedSrc) manifest.totalVectors = Math.max(0, manifest.totalVectors - removedSrc.chunks);
    await Promise.all([
      sbDeleteObjects(cfg, cfg.kbBucket, toDeleteKeys).catch(() => {}),
      sbUploadJson(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY, index),
      saveManifest(cfg, manifest),
    ]);
    await rebuildLiveRatesAndSnapshots(cfg, index).catch(() => {});
    return jsonResponse({ ok: true });
  }

  if ((path === '/api/uploads' && method === 'DELETE') || (path === '/api/uploads/delete' && method === 'POST')) {
    const auth = await requireAuth(cfg, request);
    if (auth.response) return auth.response;
    const body = (await request.json().catch(() => ({}))) as { sourceIds?: string[]; category?: SourceCategory };
    const [index, manifest] = await Promise.all([
      sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY).then((x) => x || {}),
      loadManifest(cfg),
    ]);
    let targetIds: string[] = [];
    if (body.category) {
      const set = new Set<string>();
      for (const s of manifest.sources) {
        if ((s.category ?? classifySourceCategory(s.file_name)) === body.category) set.add(s.source_id);
      }
      for (const [sid, info] of Object.entries(index)) {
        if ((info.category ?? classifySourceCategory(info.name)) === body.category) set.add(sid);
      }
      targetIds = Array.from(set);
    } else if (Array.isArray(body.sourceIds)) {
      targetIds = Array.from(new Set(body.sourceIds));
    }
    if (!targetIds.length) return errorJson('Provide sourceIds or a category to delete permanently.', 400);

    const keysToDelete: string[] = [];
    for (const sid of targetIds) {
      keysToDelete.push(await kbDigestObjectKey(sid));
      if (index[sid]) {
        const digest = sid.replace(/^upload:/i, '').trim();
        keysToDelete.push(index[sid].remote_path || rawUploadObjectKey(digest, index[sid].name));
        delete index[sid];
      }
    }
    const targetSet = new Set(targetIds);
    const removedChunks = manifest.sources
      .filter((s) => targetSet.has(s.source_id))
      .reduce((acc, s) => acc + s.chunks, 0);
    manifest.sources = manifest.sources.filter((s) => !targetSet.has(s.source_id));
    manifest.totalVectors = Math.max(0, manifest.totalVectors - removedChunks);

    await Promise.all([
      sbDeleteObjects(cfg, cfg.kbBucket, keysToDelete).catch(() => {}),
      sbUploadJson(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY, index),
      saveManifest(cfg, manifest),
    ]);
    await rebuildLiveRatesAndSnapshots(cfg, index).catch(() => {});
    return jsonResponse({ ok: true, deletedIds: targetIds, deletedCount: targetIds.length });
  }

  const kbMatch = path.match(/^\/api\/kb\/([^/]+)$/);
  if (kbMatch && method === 'GET') {
    const sid = decodeURIComponent(kbMatch[1]);
    const kb = await sbDownloadJson<KnowledgeBaseData>(cfg, cfg.kbBucket, await kbDigestObjectKey(sid));
    if (!kb) return errorJson('Knowledge base digest not found.', 404);
    return jsonResponse(kb);
  }

  if (path === '/api/kb' && method === 'DELETE') {
    const auth = await requireAuth(cfg, request);
    if (auth.response) return auth.response;
    const body = (await request.json().catch(() => ({}))) as { sourceIds?: string[] };
    const sourceIds = Array.isArray(body.sourceIds) ? body.sourceIds.filter((s) => typeof s === 'string') : [];
    const keys = await Promise.all(sourceIds.map((s) => kbDigestObjectKey(s)));
    const manifest = await loadManifest(cfg);
    const set = new Set(sourceIds);
    for (const s of manifest.sources) {
      if (set.has(s.source_id)) {
        s.kb_status = 'Not built';
        s.built_at = null;
      }
    }
    await Promise.all([sbDeleteObjects(cfg, cfg.kbBucket, keys).catch(() => {}), saveManifest(cfg, manifest)]);
    return jsonResponse({ ok: true });
  }

  if (path === '/api/kb/build' && method === 'POST') {
    return handleKbBuild(context, cfg);
  }

  // ---- CHATS & PUBLIC CHATBOX ATTACHMENTS ----
  if (path === '/api/chats' && method === 'GET') {
    const [allConversations, attachIndex, owner] = await Promise.all([
      loadChats(cfg),
      sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.chatsBucket, CHAT_ATTACH_INDEX_KEY).then((x) => x || {}).catch(() => ({} as Record<string, UploadRecord>)),
      resolveChatOwner(cfg, request),
    ]);
    const conversations = allConversations.filter((c) => c.ownerId === owner.ownerKey);
    const attachments = Object.entries(attachIndex || {})
      .filter(([, info]) => Array.isArray(info.ownerIds) && info.ownerIds.includes(owner.ownerKey))
      .map(([sid, info]) => ({
        source_id: sid,
        name: info.name,
        path: info.remote_path || info.path || '',
        added: info.added,
        chunks: info.chunks,
        exists: true,
      }));
    return jsonResponse(
      { conversations, attachments },
      200,
      owner.setGuestCookie ? { 'Set-Cookie': owner.setGuestCookie } : undefined
    );
  }

  if (path === '/api/chat/attachments' && method === 'POST') {
    const owner = await resolveChatOwner(cfg, request);
    const form = await request.formData();
    const files = form.getAll('files').filter((f): f is File => typeof f !== 'string');
    if (!files.length) return errorJson('No files attached.', 400);

    const index = (await sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.chatsBucket, CHAT_ATTACH_INDEX_KEY).catch(() => null)) || {};
    const ids: string[] = [];
    const messages: string[] = [];
    const errors: string[] = [];

    for (const file of files) {
      try {
        const name = sanitizeFilename(file.name);
        const bytes = new Uint8Array(await file.arrayBuffer());
        const digest = (await sha256Hex(bytes)).slice(0, 16);
        const sid = `chatfile:${digest}`;
        if (index[sid]) {
          const owners = Array.isArray(index[sid].ownerIds) ? index[sid].ownerIds! : [];
          if (!owners.includes(owner.ownerKey)) index[sid].ownerIds = [...owners, owner.ownerKey];
          ids.push(sid);
          messages.push(`${index[sid].name} attached.`);
          continue;
        }
        const sections = await extractTextSections(name, bytes);
        const chunks = chunkSections(name, sections);
        if (!chunks.length) {
          errors.push(`${name}: No readable text found.`);
          continue;
        }
        const rKey = `attachments/${digest}/${sanitizeStorageSegment(name)}`;
        const pts: ChunkPoint[] = chunks.map((c, idx) => ({
          id: `${digest}-${idx}`,
          vector: [],
          payload: {
            source_id: sid,
            file_name: name,
            file_path: rKey,
            ...c,
          },
        }));
        const camParsed = /\.(xlsx?|xlsm|csv)$/i.test(name) ? parseCamIncomeAndDegreeFromBytes(bytes, name) : null;
        await Promise.all([
          sbUploadBytes(cfg, cfg.chatsBucket, rKey, bytes, guessContentType(name)),
          sbUploadJson(cfg, cfg.chatsBucket, `attachments/${digest}/chunks.json`, pts),
          sbUploadJson(cfg, cfg.chatsBucket, `attachments/${digest}/cam_profile.json`, { parsed: camParsed }),
        ]);
        index[sid] = {
          name,
          remote_path: rKey,
          ownerIds: [owner.ownerKey],
          added: nowTimestamp(),
          chunks: chunks.length,
        };
        ids.push(sid);
        messages.push(`${name} attached to chat.`);
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    await sbUploadJson(cfg, cfg.chatsBucket, CHAT_ATTACH_INDEX_KEY, index);
    return jsonResponse(
      { ids, messages, errors },
      200,
      owner.setGuestCookie ? { 'Set-Cookie': owner.setGuestCookie } : undefined
    );
  }

  if (path === '/api/chats' && method === 'DELETE') {
    const owner = await resolveChatOwner(cfg, request);
    const remaining = (await loadChats(cfg)).filter((c) => c.ownerId !== owner.ownerKey);
    await saveChats(cfg, remaining);
    return jsonResponse(
      { ok: true },
      200,
      owner.setGuestCookie ? { 'Set-Cookie': owner.setGuestCookie } : undefined
    );
  }

  const renameMatch = path.match(/^\/api\/chats\/([^/]+)\/rename$/);
  if (renameMatch && method === 'POST') {
    const owner = await resolveChatOwner(cfg, request);
    const id = decodeURIComponent(renameMatch[1]);
    const body = (await request.json().catch(() => ({}))) as { title?: string };
    const title = makeTitle(String(body.title || ''));
    if (!title) return errorJson('Title is required.', 400);
    const convs = await loadChats(cfg);
    const target = convs.find((c) => c.id === id && c.ownerId === owner.ownerKey);
    if (!target) return errorJson('Conversation not found.', 404);
    target.title = title;
    await saveChats(cfg, convs);
    return jsonResponse({ ok: true, title });
  }

  const retryMatch = path.match(/^\/api\/chats\/([^/]+)\/retry$/);
  if (retryMatch && method === 'POST') {
    const owner = await resolveChatOwner(cfg, request);
    const id = decodeURIComponent(retryMatch[1]);
    const convs = await loadChats(cfg);
    const target = convs.find((c) => c.id === id && c.ownerId === owner.ownerKey);
    if (!target || target.turns.length === 0) return errorJson('No turn to retry.', 404);
    const popped = target.turns.pop()!;
    await saveChats(cfg, convs);
    return jsonResponse({ question: popped.question, scope: popped.scope || null, conversation: target });
  }

  const attachMatch = path.match(/^\/api\/chats\/([^/]+)\/attach$/);
  if (attachMatch && method === 'POST') {
    const owner = await resolveChatOwner(cfg, request);
    const convId = decodeURIComponent(attachMatch[1]);
    const body = (await request.json().catch(() => ({}))) as { fileIds?: string[] };
    const fileIds = Array.isArray(body.fileIds) ? body.fileIds : [];
    if (!fileIds.length) return errorJson('No files provided.', 400);
    const [kbIdx, chatIdx, convs] = await Promise.all([
      sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY).then((x) => x || {}),
      sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.chatsBucket, CHAT_ATTACH_INDEX_KEY).then((x) => x || {}),
      loadChats(cfg),
    ]);
    const existingConv = convs.find((c) => c.id === convId);
    if (existingConv && existingConv.ownerId !== owner.ownerKey) {
      return errorJson('Conversation not found.', 404);
    }
    const merged: Record<string, UploadRecord> = { ...kbIdx, ...chatIdx };
    const validIds = fileIds.filter((fid) => Boolean(merged[fid]));
    if (!validIds.length) return errorJson('Attached files were not found.', 400);
    const names = validIds.map((fid) => merged[fid].name).join(', ');
    const manifest = await loadManifest(cfg);
    const kbTypes = summarizeKbLoanTypes(manifest.sources || []);
    const parsedCams = (
      await Promise.all(validIds.map((fid) => loadCamProfileForId(cfg, fid, kbIdx, chatIdx)))
    ).filter((p): p is CamProfessionalProfile => Boolean(p));
    const camDetected = parsedCams.map((c) => extractLoanType(c.camHeader || '')).find(Boolean) || null;
    const isCamAttachment = Boolean(camDetected) || parsedCams.length > 0 || validIds.some((fid) => /cam|appraisal/i.test(merged[fid]?.name || ''));
    const camPreviewMd = parsedCams.length > 0 ? `\n\n${formatCamAttachSummaryMarkdown(parsedCams)}` : '';
    const turn: ChatTurn = {
      question: `Attached: ${names}`,
      standalone: `Attached: ${names}`,
      answer: isCamAttachment
        ? `I've stored **${names}**.${camDetected ? ` The CAM header specifies **${camDetected}**.` : ''}${camPreviewMd}\n\nWhich **type of loan** would you like me to check policies and recommend lenders for? *(For **Professional Loan**, Cash income is excluded—only **Income (Other Than Cash)** is used to calculate FOIR, and **Degree Basis\\*** eligibility applies only to Professional Loan. Currently the Knowledge Base primarily contains ${kbTypes.join(', ') || 'Professional Loan'} policies; select a loan type below or type your question.)*`
        : `I've attached **${names}**.\n\nWhich **type of loan** would you like me to check policies and recommend lenders for? *(Currently the Knowledge Base primarily contains ${kbTypes.join(', ') || 'Professional Loan'} policies; select a loan type below or type your question.)*`,
      mode: 'Assistant',
      meta: {
        files: validIds,
        loanTypePrompt: {
          originalQuestion: `Evaluate the attached file (${names}) and recommend eligible lenders strictly from the Knowledge Base policies.`,
          attachedFileIds: validIds,
          camDetectedLoanType: camDetected,
          availableLoanTypesInKb: kbTypes,
          options: LOAN_TYPE_OPTIONS,
        },
      },
      time: nowTimestamp(),
    };
    let conv = existingConv;
    if (!conv) {
      conv = {
        id: convId,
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
    await saveChats(cfg, convs);
    return jsonResponse(
      { conversation: conv, fileIds: validIds },
      200,
      owner.setGuestCookie ? { 'Set-Cookie': owner.setGuestCookie } : undefined
    );
  }

  const chatDeleteMatch = path.match(/^\/api\/chats\/([^/]+)$/);
  if (chatDeleteMatch && method === 'DELETE') {
    const owner = await resolveChatOwner(cfg, request);
    const id = decodeURIComponent(chatDeleteMatch[1]);
    const convs = (await loadChats(cfg)).filter((c) => !(c.id === id && c.ownerId === owner.ownerKey));
    await saveChats(cfg, convs);
    return jsonResponse({ ok: true });
  }

  if (path === '/api/chat/ask' && method === 'POST') {
    return handleChatAsk(context, cfg);
  }

  // ---- ASSISTANT & LEARNING ----
  if (path === '/api/assistant' && method === 'GET') {
    const [config, learning] = await Promise.all([loadAssistantConfig(cfg), loadLearning(cfg)]);
    return jsonResponse({ config, learning });
  }

  if (path === '/api/assistant/config' && method === 'PUT') {
    const body = (await request.json().catch(() => ({}))) as AssistantConfig;
    const saved = { ...DEFAULT_ASSISTANT_CONFIG, ...body };
    await sbUploadJson(cfg, cfg.kbBucket, ASSISTANT_CONFIG_KEY, saved);
    return jsonResponse({ config: saved });
  }

  if (path === '/api/assistant/feedback' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { kind?: string; question?: string; text?: string };
    const learning = await loadLearning(cfg);
    const kind = body.kind === 'correction' ? 'correction' : 'example';
    const text = String(body.text || '').trim();
    if (!text) return jsonResponse({ saved: false, learning });
    learning.items.push({
      id: crypto.randomUUID().replace(/-/g, '').slice(0, 12),
      kind,
      question: String(body.question || ''),
      text,
      created: nowTimestamp(),
    });
    await sbUploadJson(cfg, cfg.kbBucket, ASSISTANT_LEARNING_KEY, learning);
    return jsonResponse({ saved: true, learning });
  }

  const pendingMatch = path.match(/^\/api\/assistant\/pending\/([^/]+)$/);
  if (pendingMatch && method === 'POST') {
    const id = decodeURIComponent(pendingMatch[1]);
    const body = (await request.json().catch(() => ({}))) as { approve?: boolean };
    const learning = await loadLearning(cfg);
    const idx = learning.pending.findIndex((p) => p.id === id);
    if (idx >= 0) {
      const [item] = learning.pending.splice(idx, 1);
      if (body.approve) {
        learning.items.push({
          id: item.id,
          kind: 'rule',
          question: item.question || '',
          text: item.text,
          created: item.created,
        });
      }
      await sbUploadJson(cfg, cfg.kbBucket, ASSISTANT_LEARNING_KEY, learning);
    }
    return jsonResponse({ learning });
  }

  const itemDeleteMatch = path.match(/^\/api\/assistant\/items\/([^/]+)$/);
  if (itemDeleteMatch && method === 'DELETE') {
    const id = decodeURIComponent(itemDeleteMatch[1]);
    const learning = await loadLearning(cfg);
    learning.items = learning.items.filter((i) => i.id !== id);
    await sbUploadJson(cfg, cfg.kbBucket, ASSISTANT_LEARNING_KEY, learning);
    return jsonResponse({ learning });
  }

  if (path === '/api/assistant/review' && method === 'POST') {
    const learning = await loadLearning(cfg);
    return jsonResponse({ added: 0, learning });
  }

  if (path === '/api/assistant/export' && method === 'GET') {
    const [acfg, learning] = await Promise.all([loadAssistantConfig(cfg), loadLearning(cfg)]);
    const sys = buildSystemPrompt(acfg);
    const lines = learning.items.map((it) =>
      JSON.stringify({
        messages: [
          { role: 'system', content: sys },
          { role: 'user', content: it.question || it.kind },
          { role: 'assistant', content: it.text },
        ],
      })
    );
    return new Response(lines.join('\n'), {
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Content-Disposition': 'attachment; filename="f2_training.jsonl"',
      },
    });
  }

  // ---- SETTINGS & MAINTENANCE ----
  if (path === '/api/settings' && method === 'GET') {
    const raw = await loadSettings(cfg);
    return jsonResponse(toPublicSettings(raw, env));
  }

  if (path === '/api/settings' && method === 'PUT') {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const current = await loadSettings(cfg);
    const next: StoredSettings = { ...current };
    const nextRecord = next as unknown as Record<string, unknown>;
    for (const k of Object.keys(DEFAULT_SETTINGS) as Array<keyof StoredSettings>) {
      if (body[k] !== undefined && body[k] !== null) {
        nextRecord[k] = body[k];
      }
    }
    await sbUploadJson(cfg, cfg.kbBucket, SETTINGS_KEY, next);
    let testResult: { ok: boolean; message: string } | null = null;
    if (body.testConnection) {
      const apiKey = (env.NVIDIA_API_KEY || '').trim();
      if (!apiKey) {
        testResult = { ok: false, message: 'NVIDIA_API_KEY is not set in Cloudflare Pages secrets.' };
      } else {
        const res = await fetch(`${NVIDIA_BASE_URL}/models`, {
          headers: { Authorization: `Bearer ${apiKey}` },
        }).catch(() => null);
        testResult = res?.ok
          ? { ok: true, message: 'Connected to NVIDIA API successfully.' }
          : { ok: false, message: `NVIDIA API check failed (HTTP ${res?.status ?? 'network error'}).` };
      }
    }
    return jsonResponse({ settings: toPublicSettings(next, env), testResult });
  }

  if (path === '/api/models' && method === 'GET') {
    const apiKey = (env.NVIDIA_API_KEY || '').trim();
    if (!apiKey) return errorJson('NVIDIA_API_KEY is not set in Cloudflare Pages secrets.', 400);
    const res = await fetch(`${NVIDIA_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return errorJson(`Failed to fetch models (HTTP ${res.status}).`, 400);
    const data = (await res.json()) as { data?: Array<{ id: string }> };
    const models = (data.data || []).map((m) => m.id).sort();
    return jsonResponse({ models });
  }

  if (path === '/api/maintenance/clear-cache' && method === 'POST') {
    return jsonResponse({ removed: 0 });
  }

  if (path === '/api/maintenance/refresh' && method === 'POST') {
    const manifest = await loadManifest(cfg);
    const rebuilt = await rebuildLiveRatesAndSnapshots(cfg).catch(() => null);
    const snap = rebuilt?.partnersSnapshot || (await sbDownloadJson<Record<string, unknown>>(cfg, cfg.kbBucket, PARTNERS_SNAPSHOT_KEY).catch(() => null));
    return jsonResponse({
      count: manifest.sources.length,
      partners: (snap?.partners as unknown[]) || [],
      activeInKbCount: Number(snap?.activeInKbCount || 0),
      sourcesCount: manifest.sources.length,
      clearedMapCache: 0,
      syncedAt: nowTimestamp(),
    });
  }

  return errorJson(`API route not found: ${method} ${path}`, 404);
}

export const onRequest: (context: PagesContext) => Promise<Response> = async (context) => {
  try {
    return await handleApi(context);
  } catch (err) {
    return errorJson(err instanceof Error ? err.message : String(err), 500);
  }
};
