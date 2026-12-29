import * as XLSX from 'xlsx';
import type { ExtraInterestRateRow, LivePartnerKbStats, PartnerLoanPartition, PartnerLoanPartitionKey } from '../../src/types';
import { classifySourceCategory } from '../../src/sourceCategory';
import {
  nowTimestamp,
  rawUploadObjectKey,
  sbDownloadBytes,
  sbDownloadJson,
  sbUploadJson,
  type SbConfig,
} from './env';

export const UPLOADS_INDEX_KEY = 'uploads/index.json';
export const SOURCES_MANIFEST_KEY = 'config/sources_manifest.json';
export const VERIFIED_ANALYTICS_SNAPSHOT_KEY = 'config/verified_analytics_snapshot.json';
export const PARTNERS_SNAPSHOT_KEY = 'config/partners_snapshot.json';
export const INTEREST_RATES_SNAPSHOT_KEY = 'config/interest_rates_snapshot.json';

interface UploadRecord {
  name: string;
  path?: string;
  remote_path?: string;
  category?: string;
  added: string;
  chunks: number;
}

const norm = (v: unknown) => String(v ?? '').trim();

const PARTNER_DEFS: Array<{
  id: string;
  name: string;
  canonNames: string[];
  policyPattern: RegExp;
}> = [
  { id: 'bajaj_finance', name: 'Bajaj Finance', canonNames: ['Bajaj Finance'], policyPattern: /bajaj[\s_-]*fin/i },
  { id: 'abfl', name: 'Aditya Birla Finance (ABFL)', canonNames: ['ABCL / ABFL (Aditya Birla Capital)'], policyPattern: /(?:^|[^a-z])(abfl|abcl|aditya[\s_-]*birla)(?:[^a-z]|$)/i },
  { id: 'chola', name: 'Cholamandalam Finance', canonNames: ['Cholamandalam Finance'], policyPattern: /chola/i },
  { id: 'tata_capital', name: 'Tata Capital', canonNames: ['Tata Capital'], policyPattern: /tata/i },
  { id: 'lt_finance', name: 'L&T Finance', canonNames: ['L&T Finance'], policyPattern: /(?:l[\s&_]*t|lnt)/i },
  { id: 'godrej', name: 'Godrej Capital', canonNames: ['Godrej Capital'], policyPattern: /godrej/i },
  { id: 'poonawalla', name: 'Poonawalla Fincorp', canonNames: ['Poonawalla Fincorp'], policyPattern: /poon[ae]?wall?a/i },
  { id: 'bajaj_markets', name: 'Bajaj Markets', canonNames: ['Bajaj Markets'], policyPattern: /bajaj[\s_-]*market/i },
  { id: 'credit_saison', name: 'Credit Saison India', canonNames: ['Credit Saison India', 'Credit Saison India (Kisetsu Saison Finance)'], policyPattern: /credit[\s_-]*s[ai]+son|kisetsu/i },
  { id: 'icici', name: 'ICICI Bank', canonNames: ['ICICI Bank'], policyPattern: /(?:^|[^a-z])icici(?:[^a-z]|$)/i },
  { id: 'smfg', name: 'SMFG India Credit', canonNames: ['SMFG India Credit'], policyPattern: /(?:^|[^a-z])smfg(?:[^a-z]|$)/i },
  { id: 'hdfc', name: 'HDFC Bank', canonNames: ['HDFC Bank'], policyPattern: /(?:^|[^a-z])hdfc(?!.*credila)(?:[^a-z]|$)/i },
  { id: 'idfc', name: 'IDFC First Bank', canonNames: ['IDFC First Bank'], policyPattern: /(?:^|[^a-z])idfc(?:[^a-z]|$)/i },
  { id: 'axis', name: 'Axis Bank', canonNames: ['Axis Bank'], policyPattern: /(?:^|[^a-z])axis(?!.*finance)(?:[^a-z]|$)/i },
  { id: 'bandhan', name: 'Bandhan Bank', canonNames: ['Bandhan Bank'], policyPattern: /bandhan/i },
];

function matchPartnerDefForBank(bankName: string): (typeof PARTNER_DEFS)[number] | null {
  const raw = norm(bankName).toLowerCase();
  if (!raw) return null;
  if (raw.includes('bajaj') && raw.includes('market')) {
    return PARTNER_DEFS.find((p) => p.id === 'bajaj_markets') || null;
  }
  if (raw.includes('bajaj')) {
    return PARTNER_DEFS.find((p) => p.id === 'bajaj_finance') || null;
  }
  if (/\baxis\s*finance\b/i.test(raw)) return null;
  for (const def of PARTNER_DEFS) {
    if (def.policyPattern.test(raw)) return def;
    if (def.canonNames.some((c) => raw.includes(c.toLowerCase()) || c.toLowerCase().includes(raw))) {
      return def;
    }
  }
  return null;
}

function normalizeAvgLoanTypeLabel(raw: string): string {
  const s = norm(raw).replace(/\s+/g, ' ');
  if (!s) return 'General / Specified Loans';
  const lower = s.toLowerCase();
  if (/^(prof|professional)$/i.test(lower)) return 'Professional Loan';
  if (/^(pers|personal|pl)$/i.test(lower)) return 'Personal Loan';
  if (/^(bus|business|bl)$/i.test(lower)) return 'Business Loan';
  if (/^(doc|doctor)$/i.test(lower)) return 'Doctor Loan';
  if (/^(home|hl|housing)$/i.test(lower)) return 'Home Loan';
  if (/^(lap|mortgage)$/i.test(lower)) return 'Loan Against Property (LAP)';
  if (/^(od|dod)$/i.test(lower)) return 'OD / DOD';
  return s.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function formatNormalizedRate(raw: string): { display: string; nums: number[] } {
  const s = norm(raw).replace(/\s+/g, ' ');
  if (!s || /^(-+|n\/?a|nil|none|not\s+(?:available|mentioned|applicable))$/i.test(s)) {
    return { display: '', nums: [] };
  }
  const normalized = s.replace(/\s*[–—-]\s*/g, ' – ');
  const rawNums = normalized.match(/\d+(?:\.\d+)?/g) || [];
  const nums: number[] = [];
  for (const tok of rawNums) {
    let val = Number(tok);
    if (!Number.isFinite(val)) continue;
    if (!normalized.includes('%') && val > 0 && val < 0.8) {
      val = Number((val * 100).toFixed(2));
    }
    if (val >= 1 && val <= 60) nums.push(val);
  }
  if (normalized.includes('%')) {
    if (/p\.?\s*a\.?/i.test(normalized)) return { display: normalized, nums };
    if (/^(?:from|starting|approx\.?|~)?\s*\d+(?:\.\d+)?\s*(?:%|%?\s*–\s*\d+(?:\.\d+)?\s*%)(?:\s*onwards)?$/i.test(normalized)) {
      return { display: `${normalized} p.a.`, nums };
    }
    return { display: normalized, nums };
  }
  if (/^\d+(?:\.\d+)?(?:\s*–\s*\d+(?:\.\d+)?)?$/.test(normalized) && nums.length > 0) {
    return nums.length >= 2
      ? { display: `${nums[0]}% – ${nums[1]}% p.a.`, nums }
      : { display: `${nums[0]}% p.a.`, nums };
  }
  return { display: normalized, nums };
}

export function isRateUploadEntry(rec: UploadRecord): boolean {
  if (rec.category === 'avg_rates') return true;
  if (rec.category === 'policy' || rec.category === 'mis' || rec.category === 'cam') return false;
  return classifySourceCategory(rec.name) === 'avg_rates' || /(?:interest|avg.*rate|rate.*sheet|roi.*sheet)/i.test(rec.name);
}

export interface ParsedRateRow {
  sourceFile: string;
  sheetName: string;
  rowNumber: number;
  bankRaw: string;
  partnerId: string | null;
  canonicalBank: string;
  loanType: string;
  rateDisplay: string;
  nums: number[];
  extraNotes: string;
}

export function parseRatesFromBytes(fileName: string, bytes: Uint8Array): {
  rows: ParsedRateRow[];
  matrixSummaryLines: string[];
} {
  const rowsOut: ParsedRateRow[] = [];
  const matrixSummaryLines: string[] = [];

  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(bytes, { type: 'array', raw: false });
  } catch {
    return { rows: [], matrixSummaryLines: [] };
  }

  for (const sheetName of wb.SheetNames) {
    const sh = wb.Sheets[sheetName];
    if (!sh) continue;
    const sheetRows = XLSX.utils.sheet_to_json<unknown[]>(sh, { header: 1, defval: '' });

    let headerIdx = -1;
    let idxBank = -1;
    let idxRate = -1;
    let idxType = -1;
    let matrixTypeCols: Array<{ idx: number; label: string }> = [];

    for (let i = 0; i < Math.min(sheetRows.length, 10); i++) {
      const row = (sheetRows[i] || []).map((c) => norm(c));
      if (row.filter(Boolean).length < 2) continue;

      const b = row.findIndex((h) =>
        /\b(banks?(?:\s*name)?|lenders?(?:\s*name)?|name\s*of\s*bank|nbfcs?|institutions?|institutes?|financiers?|partners?)\b/i.test(h)
      );
      const rCol = row.findIndex((h) =>
        /\b(avg\.?\s*(?:bank\s*)?(?:interest|rate|roi)|average\s*(?:bank\s*)?(?:interest|rate|roi)|interest\s*rate|rate\s*of\s*interest|min\s*roi|roi|interest)\b/i.test(h)
      );
      const tCol = row.findIndex((h) =>
        /\b(loan\s*types?|types?\s*of\s*loans?|product(?:\s*type)?|loan\s*category|deals?\s*in|segment|scheme|category)\b/i.test(h)
      );

      if (b >= 0 && (rCol >= 0 || tCol >= 0)) {
        headerIdx = i;
        idxBank = b;
        idxRate = rCol;
        idxType = tCol;
        break;
      }

      if (rCol === -1) {
        const bankIdx = b >= 0 ? b : 0;
        const candidates = row
          .map((h, idx) => ({ idx, label: h }))
          .filter(
            (c) =>
              c.idx !== bankIdx &&
              c.label &&
              /(loan|od|dod|lap|pl|bl|prof|doctor|business|personal|home|mortgage|education|auto|credit)/i.test(c.label)
          );
        if (candidates.length >= 2 || (candidates.length >= 1 && b >= 0)) {
          headerIdx = i;
          idxBank = bankIdx;
          matrixTypeCols = candidates.map((c) => ({ idx: c.idx, label: normalizeAvgLoanTypeLabel(c.label) }));
          break;
        }
      }
    }

    if (headerIdx >= 0 && idxBank >= 0) {
      const headers = (sheetRows[headerIdx] || []).map((c) => norm(c));
      for (let r = headerIdx + 1; r < sheetRows.length; r++) {
        const row = sheetRows[r] || [];
        const bankRaw = norm(row[idxBank]);
        if (!bankRaw || /^(total|note|notes|source)\b/i.test(bankRaw)) continue;

        const def = matchPartnerDefForBank(bankRaw);
        const partnerId = def ? def.id : null;
        const canonicalBank = def ? def.name : bankRaw;

        if (matrixTypeCols.length > 0) {
          const activeLoans: string[] = [];
          const missingLoans: string[] = [];
          for (const col of matrixTypeCols) {
            const rateRes = formatNormalizedRate(norm(row[col.idx]));
            if (!rateRes.display) {
              missingLoans.push(col.label);
              continue;
            }
            activeLoans.push(`${col.label}: ${rateRes.display}`);
            rowsOut.push({
              sourceFile: fileName,
              sheetName,
              rowNumber: r + 1,
              bankRaw,
              partnerId,
              canonicalBank,
              loanType: col.label,
              rateDisplay: rateRes.display,
              nums: rateRes.nums,
              extraNotes: '',
            });
          }
          if (activeLoans.length > 0) {
            const notOffered = missingLoans.length > 0 ? ` | Not listed: ${missingLoans.join(', ')}` : '';
            matrixSummaryLines.push(`- **${canonicalBank}**: ${activeLoans.join('; ')}${notOffered}`);
          }
        } else {
          const rawRate = idxRate >= 0 ? norm(row[idxRate]) : '';
          const rateRes = formatNormalizedRate(rawRate);
          const loanType = idxType >= 0 ? norm(row[idxType]) || 'All Listed Loans' : 'General / Specified Loans';
          const extraParts: string[] = [];
          for (let c = 0; c < row.length; c++) {
            if (c === idxBank || c === idxRate || c === idxType) continue;
            const val = norm(row[c]);
            if (val) extraParts.push(`${headers[c] ? `${headers[c]}: ` : ''}${val}`);
          }
          if (!rateRes.display && !loanType && extraParts.length === 0) continue;
          rowsOut.push({
            sourceFile: fileName,
            sheetName,
            rowNumber: r + 1,
            bankRaw,
            partnerId,
            canonicalBank,
            loanType,
            rateDisplay: rateRes.display || 'Not specified',
            nums: rateRes.nums,
            extraNotes: extraParts.join(' | '),
          });
        }
      }
    }
  }

  return { rows: rowsOut, matrixSummaryLines };
}

function loanTypeKey(label: string): PartnerLoanPartitionKey | null {
  const lt = label.toLowerCase();
  if (/prof|doctor|sep/i.test(lt)) return 'professional';
  if (/pers|\bpl\b/i.test(lt)) return 'personal';
  if (/bus|senp|\bbl\b/i.test(lt)) return 'business';
  return null;
}

export function isPolicyUploadEntry(rec: UploadRecord): boolean {
  if (rec.category === 'policy') return true;
  if (rec.category === 'avg_rates' || rec.category === 'mis' || rec.category === 'cam') return false;
  return classifySourceCategory(rec.name) === 'policy' && !isRateUploadEntry(rec);
}

function buildPolicyExtractFromRows(fileName: string, sheets: Array<{ name: string; rows: unknown[][] }>): string {
  const sheetLines: string[] = [];
  for (const sh of sheets) {
    const lines: string[] = [];
    for (let i = 0; i < sh.rows.length; i++) {
      const row = sh.rows[i] || [];
      const cells = row.map((c) => norm(c)).filter(Boolean);
      if (!cells.length) continue;
      const fullUpper = cells.join(' ').toUpperCase();
      if (fullUpper.includes('AUTOMATIC POLICY CHECKS') || fullUpper.includes('AUTOMATIC CALCULATIONS')) continue;
      const rightVal = norm(row[4]);
      const col1 = norm(row[1]);
      if (/^(PASS|FAIL|REVIEW|ELIGIBLE|INELIGIBLE)$/i.test(rightVal) || /^(PASS|FAIL|REVIEW)$/i.test(col1)) continue;
      if (
        cells.length <= 2 &&
        ['CHECK', 'CHECK / STATUS', 'FINAL POLICY SCREENING RESULT', 'RESULT', 'POLICY REFERENCE – SOURCE WORKBOOK', 'POLICY REFERENCE - SOURCE WORKBOOK'].includes(
          cells[0].toUpperCase()
        )
      ) {
        continue;
      }
      lines.push(cells.length >= 2 ? `Row ${i + 1}: ${cells[0]} = ${cells.slice(1).join(' | ')}` : `Row ${i + 1}: ${cells[0]}`);
    }
    if (lines.length > 0) sheetLines.push(`Sheet \`${sh.name}\`:\n${lines.join('\n')}`);
  }
  return sheetLines.length > 0 ? `#### [POLICY CHECKER] ${fileName}\n${sheetLines.join('\n')}` : '';
}

function extractPolicyRoiLinesFromSheets(sheets: Array<{ name: string; rows: unknown[][] }>): string[] {
  const hits: string[] = [];
  for (const sh of sheets) {
    for (let i = 0; i < sh.rows.length; i++) {
      const row = sh.rows[i] || [];
      const rightVal = norm(row[4]);
      const col1 = norm(row[1]);
      if (/^(PASS|FAIL|REVIEW|ELIGIBLE|INELIGIBLE)$/i.test(rightVal) || /^(PASS|FAIL|REVIEW)$/i.test(col1)) continue;
      const cells = row.map((c) => norm(c)).filter(Boolean);
      if (cells.length < 2) continue;
      const label = cells[0];
      const subLabel = label.split(/[–—-]/).slice(-1)[0]?.trim() || label;
      const value = cells.slice(1).join(', ');
      if (
        /\b(tenure|fee|fees|charge|charges|amc|insurance|foir|net profit|obligation|minimum income|gross receipts?|abb|turnaround)\b/i.test(subLabel) &&
        !/rate\s*\/\s*tat/i.test(label)
      ) {
        continue;
      }
      if (/(?:\broi\b|\binterest\s*rate\b|\brates?\b|\bpricing\b)/i.test(label) && (/\d/.test(value) || /p\.?\s*a\.?|%/i.test(value))) {
        const cleanVal = value.replace(/\s*\[Remarks:[^\]]*\]/gi, '').replace(/\|/g, ', ').trim();
        hits.push(`${label.replace(/\|/g, '/')}: ${cleanVal}`);
      }
    }
  }
  return Array.from(new Set(hits));
}

export function buildAvgRatesExtractMarkdown(rows: ParsedRateRow[], matrixSummaryLines: string[]): string {
  if (!rows.length) return '';
  const sorted = [...rows].sort((a, b) => a.canonicalBank.localeCompare(b.canonicalBank));
  const lines: string[] = [
    '## AVERAGE BANK INTEREST RATES (Include Alongside Policy Rates / Fallback When Policy Omits ROI)',
    'RULE: Include interest rates from official Policy workbooks AND from this table. Show Policy ROI as primary where stated, and include/fallback to matching rates here. Keep output clean under "Interest Rate" without citing internal file names like "interest_rates.xlsx" or "interest_rates file only".',
    '',
    '| Bank / Lender | Loan Type | Interest Rate |',
    '|---|---|---|',
  ];
  for (const r of sorted) {
    const bankCol =
      r.canonicalBank.toLowerCase() !== r.bankRaw.toLowerCase()
        ? `${r.canonicalBank} (${r.bankRaw})`
        : r.canonicalBank;
    const extraCol = r.extraNotes ? ` — ${r.extraNotes}` : '';
    lines.push(`| ${bankCol} | ${r.loanType}${extraCol} | ${r.rateDisplay} |`);
  }
  if (matrixSummaryLines.length > 0) {
    lines.push('\nPer-Bank Rate Summary:');
    lines.push(...matrixSummaryLines);
  }
  return lines.join('\n');
}

export function getLiveAvgRateSourceIds(index: Record<string, UploadRecord>): string[] {
  return Object.entries(index)
    .filter(([, rec]) => isRateUploadEntry(rec))
    .sort((a, b) => (b[1].added || '').localeCompare(a[1].added || ''))
    .map(([sid]) => sid);
}

export function getLivePolicySourceIds(index: Record<string, UploadRecord>): string[] {
  return Object.entries(index)
    .filter(([, rec]) => isPolicyUploadEntry(rec))
    .sort((a, b) => a[1].name.localeCompare(b[1].name))
    .map(([sid]) => sid);
}

export function sameIdSet(a: string[] | undefined, b: string[]): boolean {
  const sa = Array.from(new Set(a || [])).sort();
  const sb = Array.from(new Set(b)).sort();
  if (sa.length !== sb.length) return false;
  return sa.every((v, i) => v === sb[i]);
}

export async function rebuildLiveRatesAndSnapshots(
  cfg: SbConfig,
  preloadedIndex?: Record<string, UploadRecord>
): Promise<{
  avgRatesSourceIds: string[];
  avgRateFiles: string[];
  avgRatesExtract: string;
  policySourceIds: string[];
  policyCount: number;
  policyExtract: string;
  partnersSnapshot: Record<string, unknown>;
  interestRatesSnapshot: Record<string, unknown>;
}> {
  const [index, manifest, prevPartnersSnap, prevVerifiedSnap] = await Promise.all([
    preloadedIndex
      ? Promise.resolve(preloadedIndex)
      : sbDownloadJson<Record<string, UploadRecord>>(cfg, cfg.kbBucket, UPLOADS_INDEX_KEY).then((x) => x || {}),
    sbDownloadJson<{ sources?: Array<{ source_id: string; file_name: string; category?: string }> }>(
      cfg,
      cfg.kbBucket,
      SOURCES_MANIFEST_KEY
    ).catch(() => null),
    sbDownloadJson<{ partners?: LivePartnerKbStats[]; activeInKbCount?: number; sourcesCount?: number }>(
      cfg,
      cfg.kbBucket,
      PARTNERS_SNAPSHOT_KEY
    ).catch(() => null),
    sbDownloadJson<Record<string, unknown>>(cfg, cfg.kbBucket, VERIFIED_ANALYTICS_SNAPSHOT_KEY).catch(() => null),
  ]);

  // 1. Parse ALL live avg_rates files (newest uploaded first so latest values take precedence)
  const rateEntries = Object.entries(index)
    .filter(([, rec]) => isRateUploadEntry(rec))
    .sort((a, b) => (b[1].added || '').localeCompare(a[1].added || ''));

  const avgRatesSourceIds = rateEntries.map(([sid]) => sid);
  const avgRateFiles = rateEntries.map(([, rec]) => rec.name);

  const allRows: ParsedRateRow[] = [];
  const allMatrixLines: string[] = [];
  const seenPartnerSlot = new Set<string>();
  const seenExtraSlot = new Set<string>();

  for (const [sid, rec] of rateEntries) {
    const digest = sid.replace(/^upload:/i, '').trim();
    const rKey = rec.remote_path || rawUploadObjectKey(digest, rec.name);
    const bytes = await sbDownloadBytes(cfg, cfg.kbBucket, rKey).catch(() => null);
    if (!bytes) continue;
    const { rows, matrixSummaryLines } = parseRatesFromBytes(rec.name, bytes);
    for (const r of rows) {
      const slot = loanTypeKey(r.loanType) || r.loanType.toLowerCase();
      if (r.partnerId) {
        const key = `${r.partnerId}:${slot}`;
        if (seenPartnerSlot.has(key)) continue;
        seenPartnerSlot.add(key);
      } else {
        const key = `${r.canonicalBank.toLowerCase()}:${slot}`;
        if (seenExtraSlot.has(key)) continue;
        seenExtraSlot.add(key);
      }
      allRows.push(r);
    }
    allMatrixLines.push(...matrixSummaryLines);
  }

  // 2. Parse ALL live policy files in real time (INCLUDING all ROI / interest rate rows!)
  const policyEntries = Object.entries(index)
    .filter(([, rec]) => isPolicyUploadEntry(rec))
    .sort((a, b) => a[1].name.localeCompare(b[1].name));
  const policySourceIds = policyEntries.map(([sid]) => sid);
  const policySections: string[] = [];
  const policyRoiByPartner = new Map<string, string[]>();
  const policyFilesByPartner = new Map<string, string[]>();

  await Promise.all(
    policyEntries.map(async ([sid, rec]) => {
      const digest = sid.replace(/^upload:/i, '').trim();
      const rKey = rec.remote_path || rawUploadObjectKey(digest, rec.name);
      const bytes = await sbDownloadBytes(cfg, cfg.kbBucket, rKey).catch(() => null);
      if (!bytes) return;
      const def = matchPartnerDefForBank(rec.name);
      if (def) {
        const files = policyFilesByPartner.get(def.id) || [];
        if (!files.includes(rec.name)) files.push(rec.name);
        policyFilesByPartner.set(def.id, files);
      }
      if (/\.(xlsx?|xlsm|csv)$/i.test(rec.name)) {
        try {
          const wb = XLSX.read(bytes, { type: 'array', raw: false });
          const sheets = wb.SheetNames.map((name) => ({
            name,
            rows: XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: '' }),
          }));
          const sec = buildPolicyExtractFromRows(rec.name, sheets);
          if (sec) policySections.push(sec);
          if (def) {
            const roiLines = extractPolicyRoiLinesFromSheets(sheets);
            if (roiLines.length > 0) {
              const cur = policyRoiByPartner.get(def.id) || [];
              for (const l of roiLines) if (!cur.includes(l)) cur.push(l);
              policyRoiByPartner.set(def.id, cur);
            }
          }
        } catch {
          // ignore unreadable policy file
        }
      } else {
        const txt = new TextDecoder().decode(bytes).trim();
        if (txt) {
          policySections.push(`#### [POLICY CHECKER] ${rec.name}\n${txt.slice(0, 20_000)}`);
        }
      }
    })
  );

  policySections.sort();
  const policyExtract =
    policySections.length > 0
      ? `### VERIFIED POLICY & PRODUCT CHECKER RULES (${policyEntries.length} workbooks, including Policy ROI)\n${policySections.join('\n\n')}`
      : '';

  // Group parsed rates by partnerId
  const byPartner = new Map<
    string,
    {
      byLoanType: Partial<Record<PartnerLoanPartitionKey, string>>;
      minNum: number | null;
      sources: Set<string>;
      detailParts: string[];
    }
  >();
  const extraMap = new Map<
    string,
    { name: string; prof: string; pers: string; bus: string; sources: Set<string> }
  >();

  for (const r of allRows) {
    if (r.partnerId) {
      let entry = byPartner.get(r.partnerId);
      if (!entry) {
        entry = { byLoanType: {}, minNum: null, sources: new Set(), detailParts: [] };
        byPartner.set(r.partnerId, entry);
      }
      entry.sources.add(r.sourceFile);
      const ltKey = loanTypeKey(r.loanType);
      if (ltKey && !entry.byLoanType[ltKey]) {
        entry.byLoanType[ltKey] = r.rateDisplay;
        entry.detailParts.push(`${ltKey === 'professional' ? 'Prof' : ltKey === 'personal' ? 'Pers' : 'Bus'}: ${r.rateDisplay}`);
      }
      for (const n of r.nums) {
        if (entry.minNum === null || n < entry.minNum) entry.minNum = n;
      }
    } else {
      const k = r.canonicalBank.toLowerCase();
      let e = extraMap.get(k);
      if (!e) {
        e = { name: r.canonicalBank, prof: '', pers: '', bus: '', sources: new Set() };
        extraMap.set(k, e);
      }
      e.sources.add(r.sourceFile);
      const ltKey = loanTypeKey(r.loanType);
      if (ltKey === 'professional') e.prof = e.prof || r.rateDisplay;
      else if (ltKey === 'personal') e.pers = e.pers || r.rateDisplay;
      else if (ltKey === 'business') e.bus = e.bus || r.rateDisplay;
    }
  }

  const basePartners = Array.isArray(prevPartnersSnap?.partners) && prevPartnersSnap.partners.length > 0
    ? prevPartnersSnap.partners
    : PARTNER_DEFS.map((d) => ({
        id: d.id,
        misApps: 0,
        misDisbursed: 0,
        misDisbursedNet: '₹0',
        misMonthsCount: 0,
        matchedPolicyFiles: [],
        camAppearances: 0,
        hasKbEvidence: false,
      } as LivePartnerKbStats));

  const updatedPartners: LivePartnerKbStats[] = basePartners.map((p) => {
    const rate = byPartner.get(p.id);
    const byType = rate?.byLoanType || {};
    const detail = rate?.detailParts.join(', ') || '';
    const displayAvgMin = rate?.minNum !== null && rate?.minNum !== undefined ? `${rate.minNum}% p.a.` : '';

    const policyRoiList = policyRoiByPartner.get(p.id) || [];
    const policyRoiText = policyRoiList.join(' ; ');
    const matchedFiles = policyFilesByPartner.get(p.id) || [];

    // Extract first numeric rate from policy ROI when available
    let policyRateDisplay = '';
    if (policyRoiList.length > 0) {
      const pctMatch = policyRoiList.join(' ').match(/\d+(?:\.\d+)?\s*%?(?:\s*[–—-]\s*\d+(?:\.\d+)?\s*%)?/);
      policyRateDisplay = pctMatch ? `${pctMatch[0].replace(/\s*%\s*$/, '')}%` : policyRoiList[0].slice(0, 24);
    }

    const partitions: PartnerLoanPartition[] = (
      [
        { key: 'professional', label: 'Professional' },
        { key: 'personal', label: 'Personal' },
        { key: 'business', label: 'Business' },
      ] as const
    ).map(({ key, label }) => {
      const r = byType[key];
      const hasPolicy = matchedFiles.length > 0 && (key === 'professional' ? matchedFiles.some((f) => /prof|doctor|dr|ca/i.test(f)) : matchedFiles.some((f) => new RegExp(key, 'i').test(f)));
      if (r) {
        return { key, label, available: true, rate: r, rateSource: 'avg_rates', hasPolicy };
      }
      if (hasPolicy && policyRateDisplay) {
        return { key, label, available: true, rate: policyRateDisplay, rateSource: 'policy', hasPolicy: true };
      }
      return { key, label, available: hasPolicy, rate: '—', rateSource: 'none', hasPolicy };
    });

    const hasPolicyRate = policyRoiList.length > 0;
    const interestRateSource: LivePartnerKbStats['interestRateSource'] = hasPolicyRate
      ? 'policy'
      : displayAvgMin
      ? 'avg_rates'
      : 'none';

    return {
      ...p,
      matchedPolicyFiles: matchedFiles,
      hasKbEvidence: p.misApps > 0 || p.camAppearances > 0 || matchedFiles.length > 0 || Boolean(rate),
      minInterestRate: hasPolicyRate ? policyRateDisplay : displayAvgMin || '—',
      avgInterestRate: displayAvgMin || undefined,
      avgInterestRateDetail: detail || undefined,
      avgInterestRateSource: rate ? Array.from(rate.sources).join(', ') : undefined,
      avgRatesByLoanType: byType,
      policyRoiDetails: policyRoiText || '',
      interestRateSource,
      loanPartitions: partitions,
    };
  });

  const extraRows: ExtraInterestRateRow[] = Array.from(extraMap.entries()).map(([k, v]) => ({
    id: `extra:${k}`,
    name: v.name,
    classification: 'Lender',
    policyRoiDetails: '—',
    policySource: '—',
    avgProf: v.prof || '—',
    avgPers: v.pers || '—',
    avgBus: v.bus || '—',
    avgSource: Array.from(v.sources).join(', '),
  }));

  const sourcesCount = manifest?.sources?.length ?? Object.keys(index).length;
  const policyFilesCount = policyEntries.length;
  const syncedAt = nowTimestamp();
  const avgRatesExtract = buildAvgRatesExtractMarkdown(allRows, allMatrixLines);

  const partnersSnapshot = {
    partners: updatedPartners,
    count: updatedPartners.length,
    activeInKbCount: updatedPartners.filter((p) => p.hasKbEvidence).length,
    sourcesCount,
    avgRatesSourceIds,
    policySourceIds,
    syncedAt,
  };

  const interestRatesSnapshot = {
    partners: updatedPartners,
    extraRows,
    avgRateFiles,
    avgRatesSourceIds,
    policySourceIds,
    policyFilesCount,
    syncedAt,
  };

  const verifiedSnapshot = {
    ...(prevVerifiedSnap || {}),
    updatedAt: syncedAt,
    policyCount: policyEntries.length,
    policySourceIds,
    policyExtract,
    avgRatesCount: avgRateFiles.length,
    avgRatesSourceIds,
    avgRatesExtract,
  };

  await Promise.all([
    sbUploadJson(cfg, cfg.kbBucket, PARTNERS_SNAPSHOT_KEY, partnersSnapshot),
    sbUploadJson(cfg, cfg.kbBucket, INTEREST_RATES_SNAPSHOT_KEY, interestRatesSnapshot),
    sbUploadJson(cfg, cfg.kbBucket, VERIFIED_ANALYTICS_SNAPSHOT_KEY, verifiedSnapshot),
  ]);

  return {
    avgRatesSourceIds,
    avgRateFiles,
    avgRatesExtract,
    policySourceIds,
    policyCount: policyEntries.length,
    policyExtract,
    partnersSnapshot,
    interestRatesSnapshot,
  };
}
