import crypto from 'crypto';
import path from 'path';
import type { AssistantConfig, Conversation, LearningData, LearningItem } from '../src/types.ts';
import { atomicWriteJson, nowTimestamp, safeReadJson } from './storage.ts';

const CONFIG_FILE = path.resolve(process.cwd(), 'assistant_config.json');
const LEARNING_FILE = path.resolve(process.cwd(), 'assistant_learning.json');

export const DEFAULT_ASSISTANT_CONFIG: AssistantConfig = {
  name: 'F2 Lender Assistant',
  greetings: [
    '{salutation}! I am {name}. Share a borrower profile, lender policy question, or MIS tracker query to inspect.',
    '{salutation}! Ready to run a detailed lender eligibility check, policy comparison, or monthly MIS audit.',
    '{salutation}! Tell me the borrower profile, lender name, or workbook you want audited.',
  ],
  dos: [
    'Present loan eligibility results in a concise, clear, and easy-to-understand format—lead with a brief summary, use one simple comparison table for multiple options, and avoid lengthy explanations, repeated information, or irrelevant policy dumps.',
    'Show only the most relevant loan options (eligible loan category, recommended lender, estimated loan amount, applicable interest rate if available, and key conditions), briefly state reasons for ineligible lenders, and ask only the specific questions needed to proceed.',
    'Preserve exact verified numerical values (ROI %, CIBIL cutoffs, FOIR limits, vintage years, age caps, tenure months, ticket sizes) without inventing missing cells.',
    'Explicitly separate published lender policy rules from secondary Average Bank Interest Rates fallbacks and MIS tracker remarks only when relevant.',
    'Clearly note any missing borrower inputs or lenders without an uploaded policy workbook instead of guessing.',
  ],
  donts: [
    'Never invent lender rates, eligibility thresholds, policy exceptions, or missing spreadsheet cells.',
    'Never recommend another new unsecured loan from a bank/institution where the applicant already has an active unsecured loan (and never assume a top-up is available if that existing loan has been running for 12 months or less; only if it has been running for more than 12 months may a top-up loan be considered instead of a new unsecured loan). Never bypass the Bajaj Finance–Bajaj Markets mutual restriction by recommending the other Bajaj platform, and never treat the CAM `LOGGED IN` field (which only shows target banks we are trying to apply in) as an existing active loan.',
    'Never copy raw digest metadata (such as "source truncated" or condensed markers), semicolon-stuffed shorthand walls, or sample calculator check rows inside checker templates as if they were live user results.',
    'Never store or echo back user passwords, OTPs, PINs, or API secrets.',
  ],
  policies: [
    '### F2 Fintech Lending & Audit Standards',
    '- **Policy vs. MIS Separation**: Distinguish published lender policy matrices (ABFL, Axis, Cholamandalam, Credit Saison, Godrej, HDFC, L&T, Poonawalla, SMFG, Tata) from operational MIS tracker remarks (JAN–NOV 2026).',
    '- **Existing Unsecured Loan Restriction* & Bajaj Mutual Restriction**: Always identify all active running loans and their lenders first—in CAM sheets, active running loans and all their details are ONLY on the right side under the `MEMBER NAME` tradelines section (and surrounding summary rows around it), whereas `LOGGED IN` on the left only means the bank(s) we are trying to apply in (NOT a current active loan). If a customer already has an active unsecured loan with an institution, NEVER recommend another new unsecured loan from that same institution; always check how long the existing unsecured loan has been running (from its `START` date) before deciding on a top-up—if running > 12 months, that institution may offer a **top-up loan** instead of a new unsecured loan; if running ≤ 12 months (or running duration is unknown), do NOT recommend a new unsecured loan or assume a top-up is available. Apply the Bajaj Finance ↔ Bajaj Markets mutual restriction (active loan in one blocks new loans in both) before recommending alternative lenders.',
    '- **Previous Loan History & Internal Banking Records**: Before recommending a loan from an institution, check whether the customer has previously taken a loan (including closed loans) from that same institution. Never automatically assume a closed loan makes the customer eligible at that institution—if a closed previous loan experienced internal payment bounces or repayment irregularities, that bank may consider the customer ineligible internally, so flag that institution for lender-specific eligibility verification before recommending it. Do NOT treat internal bounces as an automatic rejection across all banks; evaluate other institutions under their own respective policies.',
    '- **Car Refinance as an Alternative Loan Option***: When a customer has multiple active loans across institutions including an active car or auto loan (or qualifies under available policies while holding an active car/auto loan), explore Car Refinance as an alternative option (assessed on vehicle IDV and applicable lender policies; indicative amount 150%–200% of IDV, indicative ROI 13%–15% p.a., subject to lender approval/LTV). When an active car/auto loan is present and vehicle details/IDV are not yet provided, ask for: (1) car make, model, and variant, and (2) Insured Declared Value (IDV) from the vehicle insurance policy.',
    '- **Credit Card / Card Loan Obligation (Minimum +5% FOIR)**: When a customer has an active Credit Card or Loan on Credit Card, add a minimum 5% obligation directly to the FOIR percentage while assessing financial obligations across all policies that evaluate existing obligations (do not confuse this 5% FOIR obligation with actual rupee EMI).',
    '- **Common Policy Factors & Recent Funding Cap**: Evaluate CIBIL score, compulsory NMC verification (for doctors), post-registration experience on degree, professional income, consultancy availability, enquiry count, age, ABB (where banking is needed), and recent funding limits (**no more than 2 recent fundings within 3 months and 3 within 6 months**, checked from CAM tradeline start dates first). Ask only missing policy-gating inputs before finalizing predictions.',
    '- **Eligibility Audits**: Evaluate all key borrower parameters (degree/profession, CIBIL, vintage, turnover/income/ABB, age, city/NCR tier, requested amount & product type) and classify each lender as Eligible, Conditional, Ineligible, Excluded (Active Loan), or Insufficient Info.',
    '- **Professional Loan Eligibility (Cash Excluded; Qualifying Degree Verified — Professional Loan Only)**: For Professional Loan evaluations from provided CAM files or borrower profiles, NEVER consider Cash income when calculating or assessing income eligibility (FOIR is calculated strictly on Income Other Than Cash), and evaluate eligibility based on the customer’s qualifying professional degree/educational qualification—explicitly verifying whether the customer’s degree meets each respective lender’s Professional Loan degree requirements. This restriction applies exclusively to Professional Loans; for all other loan categories, follow their respective income assessment policies.',
    '- **Confidentiality**: Treat all uploaded borrower financials, customer identifiers, and internal policy documents as strictly confidential.',
  ].join('\n'),
  disclaimer:
    'Note: Lender policies, interest rates, and eligibility criteria are subject to change by the respective institutions. Verify final terms against the latest official sanction matrix before submission.',
  show_disclaimer: true,
  learning_enabled: true,
  auto_review_every: 10,
};

export function loadConfig(): AssistantConfig {
  const saved = safeReadJson<Partial<AssistantConfig>>(CONFIG_FILE, {});
  return {
    name: typeof saved.name === 'string' && saved.name.trim() ? saved.name.trim() : DEFAULT_ASSISTANT_CONFIG.name,
    greetings: Array.isArray(saved.greetings) && saved.greetings.length > 0 ? saved.greetings : DEFAULT_ASSISTANT_CONFIG.greetings,
    dos: Array.isArray(saved.dos) ? saved.dos : DEFAULT_ASSISTANT_CONFIG.dos,
    donts: Array.isArray(saved.donts) ? saved.donts : DEFAULT_ASSISTANT_CONFIG.donts,
    policies: typeof saved.policies === 'string' ? saved.policies : DEFAULT_ASSISTANT_CONFIG.policies,
    disclaimer: typeof saved.disclaimer === 'string' ? saved.disclaimer : DEFAULT_ASSISTANT_CONFIG.disclaimer,
    show_disclaimer: typeof saved.show_disclaimer === 'boolean' ? saved.show_disclaimer : DEFAULT_ASSISTANT_CONFIG.show_disclaimer,
    learning_enabled: typeof saved.learning_enabled === 'boolean' ? saved.learning_enabled : DEFAULT_ASSISTANT_CONFIG.learning_enabled,
    auto_review_every: typeof saved.auto_review_every === 'number' ? saved.auto_review_every : DEFAULT_ASSISTANT_CONFIG.auto_review_every,
  };
}

export function saveConfig(cfg: AssistantConfig): AssistantConfig {
  const clean: AssistantConfig = {
    name: (cfg.name || DEFAULT_ASSISTANT_CONFIG.name).trim(),
    greetings: (cfg.greetings || []).map((g) => g.trim()).filter(Boolean),
    dos: (cfg.dos || []).map((d) => d.trim()).filter(Boolean),
    donts: (cfg.donts || []).map((d) => d.trim()).filter(Boolean),
    policies: cfg.policies ?? DEFAULT_ASSISTANT_CONFIG.policies,
    disclaimer: cfg.disclaimer ?? DEFAULT_ASSISTANT_CONFIG.disclaimer,
    show_disclaimer: Boolean(cfg.show_disclaimer),
    learning_enabled: Boolean(cfg.learning_enabled),
    auto_review_every: Math.max(0, Math.min(200, Math.round(Number(cfg.auto_review_every) || 0))),
  };
  if (clean.greetings.length === 0) clean.greetings = [...DEFAULT_ASSISTANT_CONFIG.greetings];
  atomicWriteJson(CONFIG_FILE, clean);
  return clean;
}

export function loadLearning(): LearningData {
  const data = safeReadJson<Partial<LearningData>>(LEARNING_FILE, {});
  return {
    pending: Array.isArray(data.pending) ? data.pending : [],
    items: Array.isArray(data.items) ? data.items : [],
    turns_since_review: typeof data.turns_since_review === 'number' ? data.turns_since_review : 0,
  };
}

export function saveLearning(data: LearningData) {
  atomicWriteJson(LEARNING_FILE, data);
}

export function addItem(kind: LearningItem['kind'], text: string, question = ''): boolean {
  const cleanText = (text || '').trim();
  if (!cleanText) return false;
  const data = loadLearning();
  const duplicate = data.items.some(
    (i) => i.kind === kind && i.text.trim() === cleanText && i.question.trim() === (question || '').trim()
  );
  if (duplicate) return false;
  data.items.push({
    id: crypto.randomUUID().slice(0, 8),
    kind,
    question: (question || '').trim(),
    text: cleanText,
    created: nowTimestamp(),
  });
  saveLearning(data);
  return true;
}

export function resolvePending(id: string, approve: boolean): LearningData {
  const data = loadLearning();
  const idx = data.pending.findIndex((p) => p.id === id);
  if (idx !== -1) {
    const [item] = data.pending.splice(idx, 1);
    if (approve && item.text.trim()) {
      data.items.push({
        id: crypto.randomUUID().slice(0, 8),
        kind: 'rule',
        question: item.question || '',
        text: item.text.trim(),
        created: nowTimestamp(),
      });
    }
    saveLearning(data);
  }
  return data;
}

export function deleteItem(id: string): LearningData {
  const data = loadLearning();
  data.items = data.items.filter((i) => i.id !== id);
  saveLearning(data);
  return data;
}

export function countTurn(): boolean {
  const cfg = loadConfig();
  if (!cfg.learning_enabled || cfg.auto_review_every <= 0) return false;
  const data = loadLearning();
  data.turns_since_review += 1;
  if (data.turns_since_review >= cfg.auto_review_every) {
    data.turns_since_review = 0;
    saveLearning(data);
    return true;
  }
  saveLearning(data);
  return false;
}

export function trainingJsonl(acfg: AssistantConfig): string {
  const data = loadLearning();
  const sys = systemPrompt(acfg);
  const lines: string[] = [];
  for (const item of data.items) {
    if (!item.question && !item.text) continue;
    lines.push(
      JSON.stringify({
        messages: [
          { role: 'system', content: sys },
          { role: 'user', content: item.question || 'Guidance rule' },
          { role: 'assistant', content: item.text },
        ],
      })
    );
  }
  return lines.join('\n');
}

function tokenize(text: string): Set<string> {
  return new Set(
    (text || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((t) => t.length > 2)
  );
}

const QUERY_SYNONYMS: Record<string, string[]> = {
  chola: ['cholamandalam'],
  cholamandalam: ['chola'],
  abfl: ['aditya', 'birla'],
  smfg: ['fullerton'],
  fullerton: ['smfg'],
  lnt: ['tata', 'ltfs'],
  saison: ['credit', 'kisetsu'],
  poonawalla: ['poona', 'fincorp'],
  doctor: ['mbbs', 'md', 'ms', 'bds', 'bams', 'bhms', 'sep', 'professional'],
  mbbs: ['doctor', 'sep', 'professional'],
  ca: ['chartered', 'accountant', 'sep', 'professional'],
  senp: ['business', 'self', 'employed'],
  sep: ['professional', 'doctor', 'ca'],
  reject: ['rejected', 'rejection', 'declined', 'decline'],
  rejected: ['reject', 'rejection', 'declined'],
  rejection: ['rejected', 'declined', 'remarks'],
  dod: ['dropline', 'hybrid', 'od'],
  roi: ['interest', 'rate', 'irr'],
};

function expandQueryTokens(query: string): Set<string> {
  const base = tokenize(query);
  const expanded = new Set(base);
  for (const tok of base) {
    const syns = QUERY_SYNONYMS[tok];
    if (syns) {
      for (const s of syns) expanded.add(s);
    }
  }
  return expanded;
}

export function rerank<T extends { payload: { text?: string; sheet_name?: string; file_name?: string }; score: number }>(
  points: T[],
  query: string,
  topK: number
): T[] {
  if (!points.length) return [];
  const qTokens = expandQueryTokens(query);
  const nums = new Set((query.match(/\b\d+(?:\.\d+)?\b/g) || []));

  const scored = points.map((p) => {
    const fileAndSheet = `${p.payload.file_name || ''} ${p.payload.sheet_name || ''}`.toLowerCase();
    const textLower = (p.payload.text || '').toLowerCase();
    const body = `${fileAndSheet} ${textLower}`;
    let boost = 0;
    let matchedTokens = 0;
    for (const tok of qTokens) {
      if (fileAndSheet.includes(tok)) {
        boost += 0.14;
        matchedTokens++;
      } else if (body.includes(tok)) {
        boost += 0.06;
        matchedTokens++;
      }
    }
    for (const num of nums) {
      if (body.includes(num)) boost += 0.12;
    }
    if (qTokens.size > 0) {
      boost += (matchedTokens / qTokens.size) * 0.12;
    }
    return { p, combined: p.score + boost };
  });

  scored.sort((a, b) => b.combined - a.combined);
  return (topK > 0 ? scored.slice(0, topK) : scored).map((x) => x.p);
}

export function diversifyBySource<T extends { payload: { source_id: string } }>(points: T[], topK: number): T[] {
  if (topK <= 0 || points.length <= topK) return points;
  const bySource = new Map<string, T[]>();
  for (const p of points) {
    const sid = p.payload.source_id;
    const arr = bySource.get(sid) || [];
    arr.push(p);
    bySource.set(sid, arr);
  }
  const queues = Array.from(bySource.values());
  const selected: T[] = [];
  let idx = 0;
  while (selected.length < topK && queues.some((q) => idx < q.length)) {
    for (const q of queues) {
      if (idx < q.length && selected.length < topK) {
        selected.push(q[idx]);
      }
    }
    idx++;
  }
  return selected;
}

export function looksLikeFollowup(question: string): boolean {
  const q = (question || '').trim().toLowerCase();
  if (!q) return false;
  if (q.split(/\s+/).length <= 7 && /\b(it|that|this|those|these|them|they|he|she|same|above|previous|earlier|more|else)\b/.test(q)) {
    return true;
  }
  return /^(and|also|what about|how about|same for|compare with|expand on|explain|why|which one|the first|the second|the third)\b/.test(q);
}

export function containsSecret(text: string): boolean {
  const t = text || '';
  return (
    /\b(?:nvapi-|sk-[a-zA-Z0-9]{10,}|ghp_[a-zA-Z0-9]{10,})\S*/i.test(t) ||
    /\b(?:password|passcode|otp|pin|secret|api[_\s-]?key)\s*(?:is|:|=)\s*\S+/i.test(t)
  );
}

export function maskPii(text: string): string {
  let out = text || '';
  out = out.replace(/\b(?:nvapi-|sk-|ghp_)[a-zA-Z0-9_-]{8,}\b/gi, '[REDACTED_KEY]');
  out = out.replace(
    /(\b(?:password|passcode|otp|pin|secret|api[_\s-]?key)\s*(?:is|:|=)\s*)([^\s,;]+)/gi,
    '$1[REDACTED]'
  );
  return out;
}

export function instantReply(question: string, acfg: AssistantConfig): string | null {
  const q = (question || '').trim().toLowerCase().replace(/[!?.]+$/, '').replace(/\s+/g, ' ');
  if (!q) return null;

  const greetingMatch =
    /^(hi|hello|hey|good morning|good afternoon|good evening|namaste|yo|hola|greetings)(?:\s+(?:ji|sir|ma'am|madam|there|team|f2|assistant|all))?$/.test(
      q
    );
  if (greetingMatch) {
    const hour = new Date().getHours();
    const salutation = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
    const tpl = acfg.greetings[Math.floor(Math.random() * acfg.greetings.length)] || DEFAULT_ASSISTANT_CONFIG.greetings[0];
    return tpl.replace(/\{salutation\}/g, salutation).replace(/\{name\}/g, acfg.name);
  }

  if (/^(thanks|thank you|thx|ty)(?:\s+(?:ji|sir|so much|a lot))?$/.test(q)) {
    return `You're welcome! Let me know if you'd like to audit another borrower profile, compare lender policies, or inspect a monthly MIS tracker.`;
  }

  if (/^(what can you do|who are you|help|how do you work|what do you do|tell me about your\s*self)$/.test(q)) {
    return [
      `I am **${acfg.name}**. I analyze your indexed lender policy workbooks, monthly MIS trackers, and uploaded borrower documents to deliver detailed audit reports.`,
      '',
      '### Core Capabilities',
      '- **Borrower Eligibility Audits**: Match CIBIL, degree/profession, business vintage, age, turnover, and loan amount against lender policy matrices (ABFL, Axis, Chola, Credit Saison, Godrej, HDFC, L&T, Poonawalla, SMFG, Tata).',
      '- **Policy Lookup & Side-by-Side Comparison**: Extract exact ROI, FOIR, ticket caps, tenure, deviations, and row-level policy clauses.',
      '- **Monthly MIS & Rejection Audits (JAN–NOV 2026)**: Break down pipeline statuses, verbatim Credit/Ops rejection remarks, Credit POC cases, and policy mappings.',
      '- **Document & Photo Inspection**: Upload PDFs, Word docs, Excel/CSV files, or camera photos in chat for extraction and policy cross-checks.',
      '',
      'Ask a question about a borrower profile, lender policy, or tracker sheet to get started.',
    ].join('\n');
  }
  return null;
}

export function withDisclaimer(question: string, answer: string, acfg: AssistantConfig): string {
  if (!acfg.show_disclaimer || !acfg.disclaimer.trim()) return '';
  const combined = `${question} ${answer}`.toLowerCase();
  const lendingRelevant = /\b(lender|loan|roi|interest|eligibility|cibil|foir|tenure|nbfc|bank|sanction|policy|doctor|professional|business loan|personal loan|lap|mortgage)\b/.test(
    combined
  );
  if (!lendingRelevant) return '';
  return `\n\n---\n*${acfg.disclaimer.trim()}*`;
}

export function systemPrompt(acfg: AssistantConfig): string {
  const parts = [
    `You are ${acfg.name}, an expert F2 Fintech lending advisor, credit policy analyst, and general-purpose AI assistant.`,
    'CORE OPERATING PRINCIPLE:\n' +
      '- **Knowledge Base First & Strict Bank Policy Grounding**: Always search and prioritize the provided Knowledge Base files first. All bank/lender policies, eligibility criteria, interest rates, FOIR/CIBIL cutoffs, ticket sizes, and MIS tracker data MUST come **strictly and exclusively from the files provided in the Knowledge Base**—never from outside memory or assumptions.\n' +
      '- **Synthesize Like an Expert Advisor (No Raw Dumps)**: Do NOT copy compressed digest text or semicolon-separated shorthand verbatim as your answer. Use your reasoning to organize, interpret, compare, and explain what the data means in clear, professional, easy-to-read English with Markdown headings, clean tables, and short bullet points. Expand abbreviations cleanly (`USL` → unsecured loan, `TAT` → turnaround time, `2y exp` → 2 years of experience) and ignore digest artifacts ("source truncated") or sample template rows inside calculator workbooks unless evaluating a matching borrower.\n' +
      '- If a bank or lender has no policy file in the provided Knowledge Base, state clearly that it is not in the provided files rather than guessing.\n' +
      '- **General-Purpose AI (Non-Bank/Non-Workbook Requests)**: Only when a prompt is a general-purpose request not covered by the uploaded files (e.g., coding, general non-banking questions, text formatting), check the Knowledge Base first and then answer helpfully using general AI knowledge—never inventing bank policies or workbook data.',
  ];
  if (acfg.dos.length > 0) {
    parts.push('DO:\n' + acfg.dos.map((d) => `- ${d}`).join('\n'));
  }
  if (acfg.donts.length > 0) {
    parts.push("DON'T:\n" + acfg.donts.map((d) => `- ${d}`).join('\n'));
  }
  if (acfg.policies.trim()) {
    parts.push(`POLICIES:\n${acfg.policies.trim()}`);
  }
  return parts.join('\n\n');
}

export function guidanceFor(question: string, acfg: AssistantConfig): string {
  if (!acfg.learning_enabled) return '';
  const data = loadLearning();
  if (!data.items.length) return '';

  const qTokens = tokenize(question);
  const ranked = data.items
    .map((item) => {
      const textTokens = tokenize(`${item.question} ${item.text}`);
      let overlap = 0;
      for (const tok of qTokens) {
        if (textTokens.has(tok)) overlap += 1;
      }
      if (item.kind === 'rule') overlap += 0.5;
      return { item, overlap };
    })
    .filter((x) => x.overlap > 0 || x.item.kind === 'rule')
    .sort((a, b) => b.overlap - a.overlap)
    .slice(0, 6);

  if (!ranked.length) return '';
  const lines = ranked.map(({ item }) => {
    if (item.kind === 'correction') return `- [Correction for "${item.question}"]: ${item.text}`;
    if (item.kind === 'example') return `- [Good example for "${item.question}"]: ${item.text.slice(0, 600)}`;
    return `- [Rule]: ${item.text}`;
  });
  return `\n\nLEARNED GUIDANCE FROM PAST FEEDBACK:\n${lines.join('\n')}`;
}

export async function reviewConversations(
  conversations: Conversation[],
  askFn: (prompt: string) => Promise<string>
): Promise<number> {
  const nonEmpty = conversations.filter((c) => c.turns.length > 0).slice(-5);
  if (!nonEmpty.length) return 0;

  const snippets = nonEmpty
    .map((c) =>
      c.turns
        .slice(-4)
        .map((t) => `Q: ${t.question}\nA: ${t.answer.slice(0, 500)}`)
        .join('\n')
    )
    .join('\n---\n');

  const prompt = `Review these recent conversations with a lender/financial data assistant and suggest up to 3 concise, reusable rules or domain facts worth remembering for future answers.
Output each suggestion on its own line starting with "- ". If nothing new is worth saving, output NONE.

CONVERSATIONS:
${snippets}`;

  const reply = (await askFn(prompt)).trim();
  if (!reply || reply.toUpperCase() === 'NONE') return 0;

  const data = loadLearning();
  const existing = new Set([
    ...data.pending.map((p) => p.text.toLowerCase()),
    ...data.items.map((i) => i.text.toLowerCase()),
  ]);

  let added = 0;
  for (const rawLine of reply.split('\n')) {
    const line = rawLine.replace(/^[-*•\d.)\s]+/, '').trim();
    if (!line || line.length < 12) continue;
    if (existing.has(line.toLowerCase())) continue;
    existing.add(line.toLowerCase());
    data.pending.push({
      id: crypto.randomUUID().slice(0, 8),
      text: line,
      created: nowTimestamp(),
    });
    added++;
    if (added >= 3) break;
  }
  if (added > 0) saveLearning(data);
  return added;
}
