import fs from 'fs';
import * as XLSX from 'xlsx';
import type { LivePartnerKbStats, PartnerLoanPartitionKey, SourceCategory, SourceInfo } from '../src/types.ts';
import { classifySourceCategory, sortSourcesByCategory } from '../src/sourceCategory.ts';
import { LENDER_SPECS, classifyPolicyLoanTypes, doesPolicyCoverLoanType, type PromptAnalysis } from './promptAnalyzer.ts';
import { resolveUploadFilePath } from './storage.ts';

interface CachedWorkbook {
  mtimeMs: number;
  sheets: Array<{ name: string; rows: unknown[][] }>;
}

const workbookCache = new Map<string, CachedWorkbook>();

export function dedupeAttachedTrackerRecords<
  T extends { payload: { source_id: string; sheet_name?: string } }
>(records: T[]): { records: T[]; skippedSheets: string[] } {
  const MIRROR_TABS = new Set([
    'has cam',
    'has cibil',
    'both cam + cibil',
    'cam only',
    'cibil only',
    'both unavailable',
    'not scanned',
  ]);
  const sheetsBySource = new Map<string, Set<string>>();
  for (const r of records) {
    const sid = r.payload?.source_id || '';
    const sh = (r.payload?.sheet_name || '').trim().toLowerCase();
    if (!sid || !sh) continue;
    if (!sheetsBySource.has(sid)) sheetsBySource.set(sid, new Set());
    sheetsBySource.get(sid)!.add(sh);
  }
  const hasMasterBySource = new Map<string, boolean>();
  for (const [sid, shSet] of sheetsBySource.entries()) {
    const hasAllTickets = shSet.has('all tickets');
    const hasMirrors = Array.from(shSet).some((s) => MIRROR_TABS.has(s));
    hasMasterBySource.set(sid, hasAllTickets && hasMirrors);
  }
  const skipped = new Set<string>();
  const kept = records.filter((r) => {
    const sid = r.payload?.source_id || '';
    const rawSh = (r.payload?.sheet_name || '').trim();
    if (hasMasterBySource.get(sid) && MIRROR_TABS.has(rawSh.toLowerCase())) {
      skipped.add(rawSh);
      return false;
    }
    return true;
  });
  return { records: kept, skippedSheets: Array.from(skipped) };
}

export function clearWorkbookCache() {
  workbookCache.clear();
}

export function readWorkbookCached(filePath: string): Array<{ name: string; rows: unknown[][] }> | null {
  try {
    const resolved = resolveUploadFilePath(filePath);
    if (!resolved || !fs.existsSync(resolved)) return null;
    const stat = fs.statSync(resolved);
    const cached = workbookCache.get(resolved);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached.sheets;
    }
    // Use fs.readFileSync + XLSX.read because SheetJS ESM namespace omits XLSX.readFile under "type": "module"
    const wb = XLSX.read(fs.readFileSync(resolved), { type: 'buffer', raw: false });
    const sheets = wb.SheetNames.map((name) => ({
      name,
      rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' }) as unknown[][],
    }));
    workbookCache.set(resolved, { mtimeMs: stat.mtimeMs, sheets });
    return sheets;
  } catch {
    return null;
  }
}

const norm = (v: unknown) => String(v ?? '').trim();
const formatInr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

const MIS_CANON_MAP: Record<string, string> = {
  'BAJAJ': 'Bajaj Finance',
  'BAJAJ MARKET': 'Bajaj Markets',
  'ABCL': 'ABCL / ABFL (Aditya Birla Capital)',
  'CHOLA': 'Cholamandalam Finance',
  'TATA': 'Tata Capital',
  'LNT': 'L&T Finance',
  'L&T': 'L&T Finance',
  'GODREJ': 'Godrej Capital',
  'POONEWALA': 'Poonawalla Fincorp',
  'POONAWALA': 'Poonawalla Fincorp',
  'POONAWALLA': 'Poonawalla Fincorp',
  'CREDIT SAISON': 'Credit Saison India',
  'CREDIT SIASON': 'Credit Saison India',
  'CREDITSAISON': 'Credit Saison India',
  'ICICI': 'ICICI Bank',
  'ICICI BANK': 'ICICI Bank',
  'SMFG': 'SMFG India Credit',
  'HDFC': 'HDFC Bank',
  'HDFC BANK': 'HDFC Bank',
  'IDFC': 'IDFC First Bank',
  'AXIS': 'Axis Bank',
  'AXIS BANK': 'Axis Bank',
  'AXIS FINANCE': 'Axis Finance',
  'BANDHAN BANK': 'Bandhan Bank',
  'CREDILA': 'Credila (HDFC Credila)',
  'FINNABLE': 'Finnable',
  'MAXEMO CAPITAL': 'Maxemo Capital',
  'MAXEMOCAPITAL': 'Maxemo Capital',
  'INCRED': 'InCred Finance',
  'PIRAMAL': 'Piramal Capital & Housing Finance',
  'KRAZYBEE': 'KrazyBee (KreditBee)',
  'INDUSIND BANK': 'IndusInd Bank',
  'INDUSLND': 'IndusInd Bank',
  'LENDING KART': 'Lendingkart',
  'PROPELLED': 'Propelld (PROPELLD)',
  'STPL': 'STPL (Unverified Code)',
};

const CAM_CANON_MAP: Record<string, string> = {
  'STATE BANK OF INDIA': 'State Bank of India (SBI)',
  'SBI': 'State Bank of India (SBI)',
  'SBI CARD': 'SBI Cards',
  'SBI CARDS': 'SBI Cards',
  'HDFC BANK': 'HDFC Bank',
  'HDFC BANK LTD': 'HDFC Bank',
  'BAJAJ FIN LTD': 'Bajaj Finance',
  'BAJAJ FINANCE LIMITED': 'Bajaj Finance',
  'ICICI BANK': 'ICICI Bank',
  'ICICI HOME': 'ICICI Home Finance',
  'RBL BANK': 'RBL Bank',
  'KISETSU': 'Credit Saison India (Kisetsu Saison Finance)',
  'KISETSU SAISON FINANCE': 'Credit Saison India (Kisetsu Saison Finance)',
  'IDFC FIRST BANK': 'IDFC First Bank',
  'AXIS BANK': 'Axis Bank',
  'ADITYA BIRLA CAPITAL LTD': 'ABCL / ABFL (Aditya Birla Capital)',
  'ADBIRLACAP': 'ABCL / ABFL (Aditya Birla Capital)',
  'CHOLA INVST FIN': 'Cholamandalam Finance',
  'CHOLAMANDALAM': 'Cholamandalam Finance',
  'TATA CAPITAL LTD': 'Tata Capital',
  'TCL': 'Tata Capital',
  'KRAZYBEE': 'KrazyBee (KreditBee)',
  'KRAZYBEE SERVICES PRIVATE LIMITED': 'KrazyBee (KreditBee)',
  'DHANLAXMI BANK': 'Dhanlaxmi Bank',
  'FEDERAL BANK': 'Federal Bank',
  'POONAWALLA FINCORP LIMITED': 'Poonawalla Fincorp',
  'POONAFIN': 'Poonawalla Fincorp',
  'PIRAMAL FINANCE LIMITED': 'Piramal Capital & Housing Finance',
  'PIRAMALFIN': 'Piramal Capital & Housing Finance',
  'PAYUFINAN': 'PayU Finance',
  'PAYU FINANCE INDIA PVT LTD': 'PayU Finance',
  'HARIANDCOMP': 'Hari & Co Investments Madras Pvt Ltd',
  'HARI AND COMPANY INVESTMENTS MADRAS PRIVATE LIMITED': 'Hari & Co Investments Madras Pvt Ltd',
  'SNAPMINT FINANCIAL SERVICES PVT LTD': 'Snapmint Financial Services',
  'SNAPMINTFIN': 'Snapmint Financial Services',
  'UNION BANK OF INDIA': 'Union Bank of India',
  'PNB': 'Punjab National Bank (PNB)',
  'PNB HSG': 'PNB Housing Finance',
  'CANARA BANK': 'Canara Bank',
  'FEDBANKFSL': 'Fedbank Financial Services',
  'L AND T FINANCE LIMITED': 'L&T Finance',
  'LNTFIN': 'L&T Finance',
  'SMICC': 'SMFG India Credit',
  'TECHFINO': 'Techfino Capital',
  'INCRED FINANCE': 'InCred Finance',
  'THE SURYODAY': 'Suryoday Small Finance Bank',
  'BANDHAN BANK': 'Bandhan Bank',
  'SOUTH INDIAN BK': 'South Indian Bank',
  'KARUR VYSYA': 'Karur Vysya Bank',
  'AXIO': 'Axio',
  'HDB FINANCIAL SERVICES LIMITED': 'HDB Financial Services',
  'EARLYSALARY SERVICES PVT LTD': 'EarlySalary (Fibe)',
  'LIC HSG': 'LIC Housing Finance',
  'INDUSIND BANK LIMITED': 'IndusInd Bank',
  'NAVI': 'Navi Finserv',
  'KOTAK MAHINDRA BANK LIMITED': 'Kotak Mahindra Bank',
  'NORTHERN ARC CAPITAL LIMITED': 'Northern Arc Capital',
  'AKARA CAPITAL ADVISORS PRIVATE LIMITED': 'Akara Capital Advisors',
  'BOBCARD': 'BOBCARD (Bank of Baroda Cards)',
};

function bucketRejectionReason(text: string, counts: Record<string, number>) {
  const t = text.toLowerCase();
  if (!t) return;
  if (/cibil|bureau|score|dpd|overdue|write[- ]?off|settled|sub|0\/-1/.test(t)) {
    counts['Bureau / CIBIL / DPD / Write-off'] = (counts['Bureau / CIBIL / DPD / Write-off'] || 0) + 1;
  }
  if (/enquir/.test(t)) counts['Excessive Enquiries'] = (counts['Excessive Enquiries'] || 0) + 1;
  if (/foir|oblig|over[- ]?lever|usl|multiple loan|rule ?1[467]|segment|prof ?9|prof ?10|high segment|exposure/.test(t)) {
    counts['FOIR / Over-leverage / Rule 14-17 / Segment'] = (counts['FOIR / Over-leverage / Rule 14-17 / Segment'] || 0) + 1;
  }
  if (/bounc|abb|bank|balanc|credit summ|turnover|receipt/.test(t)) {
    counts['Banking / ABB / Bounces / Turnover'] = (counts['Banking / ABB / Bounces / Turnover'] || 0) + 1;
  }
  if (/area|neg|pin|locat|geo|city|not mapped|non[- ]?service/.test(t)) {
    counts['Location / Negative Area / Mapping'] = (counts['Location / Negative Area / Mapping'] || 0) + 1;
  }
  if (/degree|bhms|bams|unani|vet|vintage|exp|age|co[- ]?app|husband/.test(t)) {
    counts['Degree / Vintage / Age / Co-applicant'] = (counts['Degree / Vintage / Age / Co-applicant'] || 0) + 1;
  }
  if (/doc|kyc|ohp|fi|verify|rcu|fraud|itr|gst|regist/.test(t)) {
    counts['Documentation / FI / RCU / KYC'] = (counts['Documentation / FI / RCU / KYC'] || 0) + 1;
  }
  if (/drop|not int|cust|client|roi|less amt/.test(t)) {
    counts['Customer Drop / Low Offer / ROI'] = (counts['Customer Drop / Low Offer / ROI'] || 0) + 1;
  }
}

export function stripPolicyInterestRateRow(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  // Drop rows whose label (left of '=') is purely an ROI / Interest Rate / Pricing row
  const eqIdx = trimmed.indexOf('=');
  if (eqIdx > 0) {
    const label = trimmed.slice(0, eqIdx);
    const val = trimmed.slice(eqIdx + 1);
    if (/\b(rate\s*of\s*interest|interest\s*rate|min\s*roi|max\s*roi|roi|rai|irr|pricing\s*[–-]\s*roi|rates\s*[–-]|comparison\s*[–-]\s*roi)\b/i.test(label) && !/\bpf\b|processing\s*fee|tenure|vintage|cibil|foir/i.test(label)) {
      return null;
    }
    // Redact ROI segments from mixed rows (keeps tenure, vintage, loan amount, PF, etc.)
    if (/\b(roi|rate\s*of\s*interest|interest\s*rate|irr)\b/i.test(label) || /\b(roi|rate\s*of\s*interest|interest\s*rate)\b/i.test(val)) {
      const cleanedVal = val
        .replace(/;?\s*(?:min|max)?\s*(?:rate\s*of\s*interest|interest\s*rate|roi|irr)\s*[:+\-]?\s*[^;|]+/gi, '')
        .replace(/^\s*[;|,–-]+\s*|\s*[;|,–-]+\s*$/g, '')
        .trim();
      const cleanedLabel = label
        .replace(/\s*\/\s*roi\b|\broi\s*\/\s*/gi, '')
        .replace(/\s*[–-]\s*roi\b/gi, '')
        .trim();
      if (!cleanedVal) return null;
      return `${cleanedLabel} = ${cleanedVal}`;
    }
  } else if (/\b(rate\s*of\s*interest|interest\s*rate|\broi\b|\birr\b)\b/i.test(trimmed)) {
    return null;
  }
  return line;
}

export function buildPolicyCheckerExtract(policySources: SourceInfo[]): string {
  if (!policySources.length) return '';
  const sections: string[] = [];

  for (const s of policySources) {
    const sheets = readWorkbookCached(s.file_path);
    if (!sheets?.length) continue;
    const sheetLines: string[] = [];

    for (const sh of sheets) {
      const lines: string[] = [];
      for (let i = 0; i < sh.rows.length; i++) {
        const row = sh.rows[i] || [];
        const cells = row.map((c) => norm(c)).filter(Boolean);
        if (!cells.length) continue;

        const fullUpper = cells.join(' ').toUpperCase();
        if (fullUpper.includes('AUTOMATIC POLICY CHECKS') || fullUpper.includes('AUTOMATIC CALCULATIONS')) {
          continue;
        }
        const rightVal = norm(row[4]);
        const col1 = norm(row[1]);
        if (/^(PASS|FAIL|REVIEW|ELIGIBLE|INELIGIBLE)$/i.test(rightVal) || /^(PASS|FAIL|REVIEW)$/i.test(col1)) {
          continue;
        }
        if (
          cells.length <= 2 &&
          ['CHECK', 'CHECK / STATUS', 'FINAL POLICY SCREENING RESULT', 'RESULT', 'POLICY REFERENCE – SOURCE WORKBOOK', 'POLICY REFERENCE - SOURCE WORKBOOK'].includes(
            cells[0].toUpperCase()
          )
        ) {
          continue;
        }

        const rawLine = cells.length >= 2
          ? `Row ${i + 1}: ${cells[0]} = ${cells.slice(1).join(' | ')}`
          : `Row ${i + 1}: ${cells[0]}`;
        // Interest rates must ONLY come from the interest_rates file, never from policy workbooks
        const cleanLine = stripPolicyInterestRateRow(rawLine);
        if (cleanLine) lines.push(cleanLine);
      }
      if (lines.length > 0) {
        sheetLines.push(`Sheet \`${sh.name}\`:\n${lines.join('\n')}`);
      }
    }
    if (sheetLines.length > 0) {
      const cat = s.category ?? classifySourceCategory(s.file_name);
      const label =
        cat === 'other'
          ? 'OTHER PRODUCT CHECKER'
          : cat === 'avg_rates'
          ? 'AVERAGE BANK INTEREST RATES'
          : 'POLICY CHECKER';
      sections.push(`#### [${label}] ${s.file_name}\n${sheetLines.join('\n')}`);
    }
  }

  if (!sections.length) return '';
  return `### VERIFIED POLICY & PRODUCT CHECKER RULES (${policySources.length} workbooks, dummy template checks stripped)\n${sections.join('\n\n')}`;
}

export function buildMisAnalyticsExtract(misSources: SourceInfo[], compact = false): string {
  if (!misSources.length) return '';

  let totalNonEmpty = 0;
  let totalNamed = 0;
  let totalBlank = 0;
  const codeCounts: Record<string, number> = {};
  const categoryCounts: Record<string, number> = {};
  const rejectDrivers: Record<string, number> = {};
  const anomalies: string[] = [];

  const lenderAgg = new Map<string, {
    rawVariants: Set<string>;
    months: Set<string>;
    total: number;
    disb: number;
    app: number;
    rej: number;
    hold: number;
    drop: number;
    login: number;
    other: number;
    disbNet: number;
    disbLoan: number;
    types: Set<string>;
  }>();

  const monthRows: string[] = [];
  const monthLenderMatrix: string[] = [];
  let totDisb = 0, totApp = 0, totRej = 0, totHold = 0, totDrop = 0, totLogin = 0, totOther = 0;
  let totDisbNet = 0, totDisbLoan = 0;

  for (const s of misSources) {
    const sheets = readWorkbookCached(s.file_path);
    if (!sheets?.length) continue;
    const sh = sheets[0];
    const rows = sh.rows;
    const headers = (rows[0] || []).map((h) => norm(h).toUpperCase());

    const idxLender = headers.findIndex((h) => h === 'LENDER');
    const idxStatus = headers.findIndex((h) => h === 'STATUS');
    const idxCode = headers.findIndex((h) => h === 'CODE');
    const idxType = headers.findIndex((h) => h === 'LOAN TYPE');
    const idxCat = headers.findIndex((h) => h === 'LOAN CATEGORY');
    const idxNet = headers.findIndex((h) => h === 'NET LOAN AMOUNT');
    const idxLoan = headers.findIndex((h) => h === 'LOAN AMOUNT');
    const idxCreRem = headers.findIndex((h) => h === 'CREDIT REMARKS' || h === 'CREDIT REMARK');
    const idxOpsRem = headers.findIndex((h) => h === 'OPS REMARKS');
    const idxAppDt = headers.findIndex((h) => h === 'APPROVAL DATE');
    const idxCust = headers.findIndex((h) => h === 'CUSTOMER NAME');

    const monthName = s.file_name.replace(/\.xlsx?$/i, '');
    let mNamed = 0, mBlank = 0, mDisb = 0, mApp = 0, mRej = 0, mHold = 0, mDrop = 0, mLogin = 0, mOther = 0;
    let mDisbNet = 0, mDisbLoan = 0;
    let approvalDateMismatch = 0;

    const perMonthLender = new Map<string, { tot: number; d: number; a: number; r: number; h: number; dr: number; l: number; net: number }>();

    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || !row.some((c) => norm(c) !== '')) continue;
      totalNonEmpty++;

      const rawLender = idxLender >= 0 ? norm(row[idxLender]).toUpperCase() : '';
      const rawStatus = idxStatus >= 0 ? norm(row[idxStatus]).toUpperCase() : '';
      const rawCode = idxCode >= 0 ? norm(row[idxCode]).toUpperCase() : '';
      const rawType = idxType >= 0 ? norm(row[idxType]).toUpperCase() : '';
      const rawCat = idxCat >= 0 ? norm(row[idxCat]).toUpperCase() : '';
      const rawNet = idxNet >= 0 ? norm(row[idxNet]) : '';
      const rawLoan = idxLoan >= 0 ? norm(row[idxLoan]) : '';
      const rawCre = idxCreRem >= 0 ? norm(row[idxCreRem]) : '';
      const rawOps = idxOpsRem >= 0 ? norm(row[idxOpsRem]) : '';
      const rawAppDt = idxAppDt >= 0 ? norm(row[idxAppDt]) : '';
      const rawCust = idxCust >= 0 ? norm(row[idxCust]) : '';

      if (rawCode) codeCounts[rawCode] = (codeCounts[rawCode] || 0) + 1;
      if (rawCat) categoryCounts[rawCat] = (categoryCounts[rawCat] || 0) + 1;

      if (!rawLender) {
        totalBlank++;
        mBlank++;
        if (!rawCust && (rawNet || rawLoan)) {
          anomalies.push(`${s.file_name} (${sh.name} Row ${r + 1}): Summary/blank-customer row carries Net=${rawNet}, Loan=${rawLoan}`);
        } else if (rawCust && (rawCode || rawStatus)) {
          anomalies.push(`${s.file_name} (${sh.name} Row ${r + 1}): "${rawCust}" has blank LENDER (CODE=${rawCode || '—'}, STATUS=${rawStatus || '—'})`);
        }
        continue;
      }

      if (rawAppDt && !rawStatus.includes('APPROVED') && !rawStatus.includes('DISBURSED')) {
        approvalDateMismatch++;
      }
      if (rawLender === 'STPL') {
        anomalies.push(`${s.file_name} (${sh.name} Row ${r + 1}): Unverified LENDER value "STPL" (Cust="${rawCust}", STATUS=${rawStatus})`);
      }

      const numNet = Number(rawNet.replace(/[₹,\s]/g, ''));
      const numLoan = Number(rawLoan.replace(/[₹,\s]/g, ''));
      if (rawNet && (!Number.isFinite(numNet) || (numNet > 0 && numNet < 1000))) {
        anomalies.push(`${s.file_name} (${sh.name} Row ${r + 1}): Unusual NET LOAN AMOUNT "${rawNet}" (Lender=${rawLender}, Status=${rawStatus})`);
      }
      if (rawLoan && (!Number.isFinite(numLoan) || (numLoan > 0 && numLoan < 1000))) {
        anomalies.push(`${s.file_name} (${sh.name} Row ${r + 1}): Unusual LOAN AMOUNT "${rawLoan}" (Lender=${rawLender}, Status=${rawStatus})`);
      }

      totalNamed++;
      mNamed++;
      const canon = MIS_CANON_MAP[rawLender] || rawLender;
      if (!lenderAgg.has(canon)) {
        lenderAgg.set(canon, {
          rawVariants: new Set(),
          months: new Set(),
          total: 0,
          disb: 0,
          app: 0,
          rej: 0,
          hold: 0,
          drop: 0,
          login: 0,
          other: 0,
          disbNet: 0,
          disbLoan: 0,
          types: new Set(),
        });
      }
      const la = lenderAgg.get(canon)!;
      la.rawVariants.add(rawLender);
      la.months.add(monthName);
      la.total++;
      if (rawType) la.types.add(rawType);

      if (!perMonthLender.has(canon)) {
        perMonthLender.set(canon, { tot: 0, d: 0, a: 0, r: 0, h: 0, dr: 0, l: 0, net: 0 });
      }
      const pm = perMonthLender.get(canon)!;
      pm.tot++;

      if (rawStatus === 'DISBURSED') {
        la.disb++; mDisb++; totDisb++; pm.d++;
        if (rawNet && Number.isFinite(numNet)) { la.disbNet += numNet; mDisbNet += numNet; totDisbNet += numNet; pm.net += numNet; }
        if (rawLoan && Number.isFinite(numLoan)) { la.disbLoan += numLoan; mDisbLoan += numLoan; totDisbLoan += numLoan; }
      } else if (rawStatus === 'APPROVED') {
        la.app++; mApp++; totApp++; pm.a++;
      } else if (rawStatus === 'REJECTED') {
        la.rej++; mRej++; totRej++; pm.r++;
        bucketRejectionReason(`${rawCre} ${rawOps}`, rejectDrivers);
      } else if (rawStatus === 'HOLD') {
        la.hold++; mHold++; totHold++; pm.h++;
      } else if (rawStatus === 'DROP') {
        la.drop++; mDrop++; totDrop++; pm.dr++;
      } else if (rawStatus === 'LOGIN') {
        la.login++; mLogin++; totLogin++; pm.l++;
      } else {
        la.other++; mOther++; totOther++;
      }
    }

    if (approvalDateMismatch > 0) {
      anomalies.push(`${s.file_name}: ${approvalDateMismatch} row(s) have APPROVAL DATE populated with non-APPROVED/DISBURSED status`);
    }

    monthRows.push(
      `| ${monthName} (${sh.name}) | ${mNamed} | ${mBlank} | ${mDisb} | ${mApp} | ${mRej} | ${mHold} | ${mDrop} | ${mLogin} | ${mOther} | ${formatInr(mDisbNet)} | ${formatInr(mDisbLoan)} |`
    );

    const mlItems = Array.from(perMonthLender.entries())
      .sort((a, b) => b[1].tot - a[1].tot)
      .map(([name, c]) => `${name}: ${c.tot} (D:${c.d}, A:${c.a}, R:${c.r}, H:${c.h}, Dr:${c.dr}, L:${c.l}${c.net ? `, Net ${formatInr(c.net)}` : ''})`)
      .join('; ');
    monthLenderMatrix.push(`- **${monthName}**: ${mlItems}`);
  }

  const lenderTableRows = Array.from(lenderAgg.entries())
    .sort((a, b) => b[1].total - a[1].total)
    .map(([name, v]) => {
      const variants = Array.from(v.rawVariants).join(', ');
      return `| ${name} | ${variants} | ${v.total} | ${v.months.size}/11 | ${v.disb} | ${v.app} | ${v.rej} | ${v.hold} | ${v.drop} | ${v.login} | ${v.other} | ${formatInr(v.disbNet)} | ${formatInr(v.disbLoan)} | ${Array.from(v.types).slice(0, 6).join(', ')} |`;
    });

  const codesSummary = Object.entries(codeCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k}: ${v}`)
    .join(', ');

  const rejSummary = Object.entries(rejectDrivers)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `- ${k}: ${v} mention(s) in rejected rows`)
    .join('\n');

  const sections = [
    `### VERIFIED MONTHLY MIS ANALYTICS (${misSources.length} workbooks, JAN–NOV 2026)`,
    `- **Row Coverage**: ${totalNonEmpty.toLocaleString('en-IN')} non-empty rows total = **${totalNamed.toLocaleString('en-IN')} named-lender case rows** + ${totalBlank.toLocaleString('en-IN')} blank-lender/trailing/summary rows.`,
    `- **Overall Status Totals (Named-Lender Rows)**: DISBURSED=${totDisb}, APPROVED=${totApp}, REJECTED=${totRej}, HOLD=${totHold}, DROP=${totDrop}, LOGIN=${totLogin}, RE-LOOK/CANCEL=${totOther} | Total Disbursed Net Amt=${formatInr(totDisbNet)} | Total Disbursed Loan Amt=${formatInr(totDisbLoan)}`,
    `- **CODE Column (Channels / Sourcing Teams — NOT Lenders)**: ${codesSummary}`,
    `- **Loan Category Column**: ${Object.entries(categoryCounts).map(([k, v]) => `${k}: ${v}`).join(', ') || 'None'}`,
    '',
    '#### 11-Month Canonical Lender Totals (Bajaj Finance & Bajaj Markets kept separate; Axis Bank & Axis Finance kept separate)',
    '| Canonical Lender | Raw MIS Spellings | Apps | Months | Disb | App | Rej | Hold | Drop | Login | Re-Look/Cancel | Disbursed Net (₹) | Disbursed Loan (₹) | Loan Types |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|',
    ...lenderTableRows,
  ];
  if (!compact) {
    sections.push(
      '',
      '#### Monthly Pipeline Summary (JAN–NOV 2026)',
      '| Month (Sheet) | Named Apps | Blank/Trailing | Disb | App | Rej | Hold | Drop | Login | Re-Look/Cancel | Disbursed Net (₹) | Disbursed Loan (₹) |',
      '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
      ...monthRows,
      '',
      '#### Monthly Lender-Wise Breakdown (Exact Counts)',
      ...monthLenderMatrix,
    );
  }
  sections.push(
    '',
    '#### Common Rejection Drivers (Keyword Mentions in REJECTED Credit/Ops Remarks)',
    rejSummary,
  );
  if (!compact) {
    sections.push(
      '',
      '#### MIS Data Quality & Conflict Flags',
      ...anomalies.slice(0, 25).map((a) => `- ${a}`),
    );
  }
  return sections.join('\n');
}

export interface CamIncomeComponent {
  rowNumber: number;
  label: string;
  amountRaw: string;
  modeRaw: string;
  minAmt: number;
  maxAmt: number;
  isCash: boolean;
}

export interface CamTradelineItem {
  rowNumber: number;
  ownership: string;
  loanType: string;
  loanCategory: 'secured' | 'unsecured' | 'credit_card';
  lenderRaw: string;
  canonicalLender: string;
  sanctionAmt: string;
  currentBalance: string;
  emiAmt: string;
  startDate?: string;
  tenureMonths?: string;
  endingDate?: string;
  runningMonths: number | null;
  over12Months: boolean | null;
  runningDurationDisplay: string;
  status: 'active' | 'closed' | 'unknown';
  isCreditCard: boolean;
}

export interface CamTopUpCandidate {
  lender: string;
  maxRunningMonths: number;
  minRunningMonths: number;
  mixedTenure: boolean;
  detail: string;
}

export interface CamNoTopUpExclusion {
  lender: string;
  maxRunningMonths: number | null;
  detail: string;
}

export interface CamProfessionalProfile {
  fileName: string;
  sheetName: string;
  camHeader: string;
  isCamWorkbook: boolean;
  borrower: string;
  loggedIn: string;
  employmentType: string;
  profession: string;
  highestDegree: string;
  experience: string;
  registrationYear: string;
  age: string;
  houseType: string;
  cibil: string;
  bankingBank: string;
  avgMonthlyCredit: string;
  abb6m: string;
  bounces6m: string;
  enq3m: string;
  enq6m: string;
  activeLoanCount: string;
  camStatedTotalIncome: string;
  camStatedFoir: string;
  camCaseEligibility: string;
  existingEmi: number;
  cashItems: CamIncomeComponent[];
  nonCashItems: CamIncomeComponent[];
  cashMin: number;
  cashMax: number;
  nonCashMin: number;
  nonCashMax: number;
  cashDisplay: string;
  nonCashDisplay: string;
  nonCashFoirDisplay: string;
  itrEntries: Array<{ label: string; value: string }>;
  grossSalaryNote: string;
  degreeBasisSummary: string;
  tradelineTotalsSummary?: string;
  bounceDataSummary?: string;
  repaymentIrregularities: string[];
  runningLoans: CamTradelineItem[];
  closedLoans: CamTradelineItem[];
  unknownLoans: CamTradelineItem[];
  activeCreditCards: CamTradelineItem[];
  excludedLenders: string[];
  unsecuredTopUpLenders: CamTopUpCandidate[];
  unsecuredNoTopUpLenders: CamNoTopUpExclusion[];
  securedActiveLenders: string[];
  activeAutoLoans: CamTradelineItem[];
  distinctActiveLenderCount: number;
  carRefinanceCandidate: boolean;
  hasActiveCreditCardOrCardLoan: boolean;
  creditCardObligationPct: number;
  nmcVerified: boolean | null;
  consultancyAvailable: boolean | null;
  recentFundings3M: number | null;
  recentFundings6M: number | null;
  recentFundingDetails: string[];
  recentFundingRuleBreach: boolean;
  bajajMutualRestriction: string | null;
  needsLoanVerification: boolean;
}

function parseIndianAmountRange(raw: string): { min: number; max: number } | null {
  const cleaned = norm(raw).replace(/[₹,]/g, '').replace(/\b(?:rs\.?|inr)\b/gi, '').trim();
  if (!cleaned || /^(nil|na|n\/a|none|-+)$/i.test(cleaned)) return null;

  const unitMult = (u?: string) => {
    const unit = (u || '').toLowerCase();
    if (unit === 'cr' || unit === 'crore' || unit === 'crores') return 1e7;
    if (unit === 'lakh' || unit === 'lakhs' || unit === 'lac' || unit === 'lacs' || unit === 'l') return 1e5;
    if (unit === 'k') return 1e3;
    return 1;
  };

  const rangeMatch = cleaned.match(
    /(\d+(?:\.\d+)?)\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?)\s*(cr|crore|crores|lakh|lakhs|lac|lacs|l|k)?\b/i
  );
  if (rangeMatch) {
    const a = Number(rangeMatch[1]);
    const b = Number(rangeMatch[2]);
    const mult = unitMult(rangeMatch[3]);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      return { min: Math.min(a, b) * mult, max: Math.max(a, b) * mult };
    }
  }

  const singleMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*(cr|crore|crores|lakh|lakhs|lac|lacs|l|k)?\b/i);
  if (singleMatch) {
    const val = Number(singleMatch[1]) * unitMult(singleMatch[2]);
    if (Number.isFinite(val) && val > 0) {
      return { min: val, max: val };
    }
  }
  return null;
}

function formatAmountRange(minVal: number, maxVal: number): string {
  if (minVal <= 0 && maxVal <= 0) return '₹0';
  if (Math.abs(minVal - maxVal) < 1) return formatInr(minVal);
  return `${formatInr(minVal)} – ${formatInr(maxVal)}`;
}

function formatCamFoirRaw(raw: string): string {
  const s = norm(raw);
  if (!s) return '—';
  const n = Number(s.replace(/[%]/g, ''));
  if (Number.isFinite(n) && !s.includes('%') && n > 0 && n <= 1.5) {
    return `${Math.round(n * 100)}%`;
  }
  return s;
}

function classifyCamTradelineCategory(loanType: string): 'secured' | 'unsecured' | 'credit_card' {
  if (/^credit\s*card$/i.test(loanType)) return 'credit_card';
  if (
    /\b(auto|car|vehicle|two[- ]?wheeler|home|housing|property|lap|mortgage|gold|secured|against\s*property)\b/i.test(
      loanType
    ) &&
    !/\bunsecured\b/i.test(loanType)
  ) {
    return 'secured';
  }
  return 'unsecured';
}

function isAutoOrCarLoan(loanType: string): boolean {
  if (!loanType || /\bcredit\s*card\b/i.test(loanType)) return false;
  return /\b(auto|car|used\s*car|vehicle)\b/i.test(loanType);
}

function isStartDateWithinMonths(startDateRaw: string, monthsLimit: number, refDate = new Date()): boolean | null {
  const parsed = parseCamDateYmd(startDateRaw);
  if (!parsed) return null;
  const startDt = new Date(parsed.year, parsed.month - 1, parsed.day);
  const cutoff = new Date(refDate.getFullYear(), refDate.getMonth() - monthsLimit, refDate.getDate());
  return startDt >= cutoff && startDt <= refDate;
}

function parseCamDateYmd(raw: string): { year: number; month: number; day: number } | null {
  const s = norm(raw);
  if (!s) return null;
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    const year = Number(iso[1]), month = Number(iso[2]), day = Number(iso[3]);
    if (year >= 1990 && month >= 1 && month <= 12 && day >= 1 && day <= 31) return { year, month, day };
  }
  const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmy) {
    const day = Number(dmy[1]), month = Number(dmy[2]), year = Number(dmy[3]);
    if (year >= 1990 && month >= 1 && month <= 12 && day >= 1 && day <= 31) return { year, month, day };
  }
  const ym = s.match(/^(\d{4})[-/](\d{1,2})$/);
  if (ym) {
    const year = Number(ym[1]), month = Number(ym[2]);
    if (year >= 1990 && month >= 1 && month <= 12) return { year, month, day: 1 };
  }
  return null;
}

function computeLoanRunningDuration(
  startDateRaw: string,
  refDate = new Date()
): { runningMonths: number | null; over12Months: boolean | null; display: string } {
  const parsed = parseCamDateYmd(startDateRaw);
  if (!parsed) {
    return { runningMonths: null, over12Months: null, display: 'Start date missing/unknown' };
  }
  const refY = refDate.getFullYear();
  const refM = refDate.getMonth() + 1;
  const refD = refDate.getDate();

  const fullMonths = (refY - parsed.year) * 12 + (refM - parsed.month);
  if (fullMonths < 0 || (fullMonths === 0 && refD < parsed.day)) {
    return { runningMonths: 0, over12Months: false, display: `0 mo (Start: ${startDateRaw}; <=12 mo)` };
  }
  const extraDays = refD - parsed.day;
  const completedMonths = extraDays < 0 ? Math.max(0, fullMonths - 1) : fullMonths;
  // Strictly > 12 months: e.g., 12 months exact = false (<=12 mo), 12 months + 1 day or 13+ months = true (>12 mo)
  const over12Months = completedMonths > 12 || (completedMonths === 12 && extraDays > 0);
  const tag = over12Months ? '>12 mo (Top-Up Check)' : '<=12 mo (No New Loan / No Top-Up)';
  const plusMark = extraDays > 0 && completedMonths === 12 ? '+' : '';
  return {
    runningMonths: completedMonths,
    over12Months,
    display: `${completedMonths}${plusMark} mo since ${startDateRaw} [${tag}]`,
  };
}

export function parseCamIncomeAndDegreeFromRows(
  rows: unknown[][],
  fileName: string,
  sheetName = 'Sheet1'
): CamProfessionalProfile {
  const getVal = (prefixes: string[]) => {
    for (let i = 0; i < Math.min(rows.length, 85); i++) {
      const k = norm(rows[i]?.[0]).toUpperCase();
      if (prefixes.some((p) => k.startsWith(p))) {
        const v = norm(rows[i]?.[1]);
        if (v) return v;
      }
    }
    return '';
  };
  const getRightVal = (prefixes: string[]) => {
    for (let i = 0; i < Math.min(rows.length, 45); i++) {
      const k = norm(rows[i]?.[4]).toUpperCase();
      if (prefixes.some((p) => k.startsWith(p))) {
        const v = norm(rows[i]?.[5]);
        if (v) return v;
      }
    }
    return '';
  };

  const camHeader = norm(rows[0]?.[0]);
  const borrower = getVal(['CUSTOMER NAME']) || fileName;
  const loggedIn = getVal(['LOGGED IN']) || '—';
  const employmentType = getVal(['EMPLOYMENT TYPE']) || '—';
  const profession = getVal(['DOCTOR / CA / CS', 'PROFESSION']) || '—';
  const highestDegree = getVal(['HIGHEST DEGREE']) || '—';
  const experience = getVal(['EXPEREINCE', 'EXPERIENCE']) || '—';
  const registrationYear = getVal(['REGISTRATION YEAR']) || '—';
  const age = getVal(["CUSTOMER'S AGE", 'CUSTOMER AGE', 'AGE']) || '—';
  const houseType = getVal(['HOUSE TYPE']) || '—';
  const cibil = getVal(['CIBIL SCORE']) || '—';
  const bankingBank = getVal(['BANKING']) || '—';
  const avgMonthlyCredit = getVal(['AVERAGE MONTHLY CREDIT']) || getRightVal(['AVERAGE MONTHLY CREDIT']) || '—';
  const abb6m = getVal(['ABB LAST 6 MONTH']) || getRightVal(['ABB (LAST 6M)', 'ABB']) || '—';
  const bounces6m = getVal(['TOTAL BOUNCING IN LAST 6']) || '—';
  const enq3m = getVal(['TOTAL ENQUIRY IN LAST 3']) || '—';
  const enq6m = getVal(['TOTAL ENQUIRY IN LAST 6']) || '—';
  const activeLoanCount = getVal(['TOTAL ACTIVE LOAN']) || '—';
  const camStatedTotalIncome = getVal(['TOTAL MONTHLY INCOME']) || getRightVal(['MONTHLY INCOME']) || '—';
  const camStatedFoir = formatCamFoirRaw(getRightVal(['FOIR']));
  const camCaseEligibility = getRightVal(['CASE ELIGIBILITY']) || '—';

  const rightEmiRaw = getRightVal(['EXISTING EMI']);
  const leftEmiRaw = getVal(['EMI PAYING PER MONTH']);
  const emiParsed = parseIndianAmountRange(rightEmiRaw) || parseIndianAmountRange(leftEmiRaw);
  const existingEmi = emiParsed ? emiParsed.max : 0;

  const isCamWorkbook = Boolean(
    /details\s+sheet/i.test(camHeader) ||
      (getVal(['CUSTOMER NAME']) && (getVal(['TOTAL MONTHLY INCOME']) || getVal(['CIBIL SCORE']) || getVal(['HIGHEST DEGREE'])))
  );

  let totalIncomeRowIdx = -1;
  for (let i = 0; i < Math.min(rows.length, 25); i++) {
    if (norm(rows[i]?.[0]).toUpperCase().startsWith('TOTAL MONTHLY INCOME')) {
      totalIncomeRowIdx = i;
      break;
    }
  }

  const startRow = totalIncomeRowIdx >= 0 ? totalIncomeRowIdx + 1 : 0;
  const cashItems: CamIncomeComponent[] = [];
  const nonCashItems: CamIncomeComponent[] = [];
  const itrEntries: Array<{ label: string; value: string }> = [];
  let grossSalaryNote = '';

  for (let i = startRow; i < Math.min(rows.length, 40); i++) {
    const label = norm(rows[i]?.[0]);
    const labelU = label.toUpperCase();
    const rawAmt = norm(rows[i]?.[1]);
    const modeRaw = [norm(rows[i]?.[2]), norm(rows[i]?.[3])].filter(Boolean).join(' ').trim();

    // Stop monthly income component scan once demographic/address section starts
    if (
      /^(DATE OF BIRTH|CUSTOMER'?S? AGE|HOUSE TYPE|CURRENT ADDRESS|CURRENT RESIDENCE|WORKING ADDRESS|PERMANENT ADDRESS|PROFESSION DETAILS|DOCTOR \/ CA \/ CS|HIGHEST DEGREE)/.test(
        labelU
      )
    ) {
      break;
    }

    if (/^(ITR\b|GROSS RECEIPT)/i.test(labelU)) {
      if (rawAmt) itrEntries.push({ label, value: rawAmt });
      continue;
    }

    if (!/^(MONTHLY SALARY|SALARY|ADDITIONAL INCOME|CONSULTANCY|RENTAL|OTHER INCOME|BONUS|INCENTIVE)/i.test(labelU)) {
      continue;
    }

    const parsedAmt = parseIndianAmountRange(rawAmt);
    if (!parsedAmt || parsedAmt.max <= 0) continue;

    const combinedText = `${label} ${modeRaw} ${rawAmt}`;
    const isCash = /\bcash\b/i.test(combinedText) && !/\bnon[-\s]?cash\b/i.test(combinedText);
    const comp: CamIncomeComponent = {
      rowNumber: i + 1,
      label,
      amountRaw: rawAmt,
      modeRaw: modeRaw || (isCash ? 'CASH' : 'Not specified (non-cash)'),
      minAmt: parsedAmt.min,
      maxAmt: parsedAmt.max,
      isCash,
    };
    if (isCash) cashItems.push(comp);
    else nonCashItems.push(comp);
  }

  for (let i = 0; i < Math.min(rows.length, 45); i++) {
    const labelU = norm(rows[i]?.[0]).toUpperCase();
    if (labelU.startsWith('GROSS SALARY')) {
      const val = norm(rows[i]?.[1]);
      if (val) grossSalaryNote = val;
      break;
    }
  }

  const cashMin = cashItems.reduce((acc, x) => acc + x.minAmt, 0);
  const cashMax = cashItems.reduce((acc, x) => acc + x.maxAmt, 0);
  const nonCashMin = nonCashItems.reduce((acc, x) => acc + x.minAmt, 0);
  const nonCashMax = nonCashItems.reduce((acc, x) => acc + x.maxAmt, 0);

  const cashDisplay = formatAmountRange(cashMin, cashMax);
  const nonCashDisplay =
    nonCashItems.length === 0 && cashItems.length === 0 && camStatedTotalIncome !== '—'
      ? `${camStatedTotalIncome} (Mode not itemized in CAM — verify non-cash proof)`
      : formatAmountRange(nonCashMin, nonCashMax);

  const degreeParts = [
    highestDegree !== '—' ? `Degree: ${highestDegree}` : null,
    profession !== '—' ? `Profession: ${profession}` : null,
    experience !== '—' ? `Experience: ${experience}` : null,
    employmentType !== '—' ? `Employment: ${employmentType}` : null,
    cibil !== '—' ? `CIBIL: ${cibil}` : null,
  ].filter(Boolean);

  // Extract running-loan lenders listed in BANK/NBFC NAME(FROM WHERE LOAN RUNNING) (left-side cols B-D only)
  const runningBankNamesRaw: string[] = [];
  for (let i = 0; i < Math.min(rows.length, 55); i++) {
    const k = norm(rows[i]?.[0]).toUpperCase();
    if (k.startsWith('BANK/NBFC NAME')) {
      const maxLeftCol = Math.min(rows[i]?.length || 0, 4);
      for (let c = 1; c < maxLeftCol; c++) {
        const cell = norm(rows[i]?.[c]);
        if (!cell) continue;
        for (const part of cell.split(/[|,]/)) {
          const clean = part.trim();
          if (clean) runningBankNamesRaw.push(clean);
        }
      }
      break;
    }
  }
  const runningBankUpperSet = new Set(runningBankNamesRaw.map((x) => x.toUpperCase()));

  // Parse right-side tradelines table under MEMBER NAME (plus surrounding loan details and TOTAL/Secured/Unsecured summary)
  let tlHeaderRow = -1;
  let colOwner = -1, colType = -1, colMember = -1, colSanct = -1, colBal = -1, colEmi = -1, colStart = -1, colTenure = -1, colEnd = -1, colStatus = -1;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const r = (rows[i] || []).map((c) => norm(c).toUpperCase());
    const idxM = r.findIndex((c) => c === 'MEMBER NAME');
    if (idxM >= 0) {
      tlHeaderRow = i;
      colOwner = r.findIndex((c) => c === 'OWNERSHIP');
      colType = r.findIndex((c) => c === 'TRADELINES');
      colMember = idxM;
      colSanct = r.findIndex((c) => c.includes('SANCTION'));
      colBal = r.findIndex((c) => c.includes('CURRENT BALANCE'));
      colEmi = r.findIndex((c) => c.includes('EMI'));
      colStart = r.findIndex((c) => c === 'START');
      colTenure = r.findIndex((c) => c.includes('TENURE'));
      colEnd = r.findIndex((c) => c.includes('ENDING'));
      colStatus = r.findIndex((c) => c.includes('STATUS'));
      break;
    }
  }

  // Parse right-side BOUNCE DATA table + any tradeline/credit-remark repayment irregularities
  const bounceEntries: string[] = [];
  const repaymentIrregularities: string[] = [];
  let inBounceTable = false;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || [];
    const colE = norm(r[4]).toUpperCase();
    if (colE === 'BOUNCE DATA') {
      inBounceTable = true;
      continue;
    }
    if (inBounceTable) {
      if (colE === 'RETURN CHARGES' || colE.startsWith('DATE')) {
        inBounceTable = false;
        continue;
      }
      const range = norm(r[4]);
      const countStr = norm(r[5]);
      const paidIn7 = norm(r[6]);
      const extraBounce = norm(r[7]);
      if (range && !/^MONTH\s*RANGE$/i.test(range) && (countStr || paidIn7 || extraBounce)) {
        const countNum = Number(countStr.replace(/[^0-9.]/g, ''));
        bounceEntries.push(
          `${range}: ${countStr || '0'} bounce(s)${paidIn7 ? `, Paid<=7d=${paidIn7}` : ''}${extraBounce ? `, Amt=${extraBounce}` : ''}`
        );
        if (Number.isFinite(countNum) && countNum > 0) {
          repaymentIrregularities.push(`Bounce Data (${range}): ${countStr} bounce(s)`);
        }
      }
    }
    // Check extra columns on tradeline rows (e.g. col 13+ OVERDUE--40099)
    if (tlHeaderRow >= 0 && i > tlHeaderRow && i < tlHeaderRow + 45) {
      const startExtraCol = colEnd >= 0 ? colEnd + 1 : 13;
      const extraCells = r.slice(startExtraCol).map((c) => norm(c)).filter(Boolean);
      for (const ec of extraCells) {
        if (/overdue|bounce|dpd|irregular|settled|written.?off/i.test(ec)) {
          const lenderCell = colMember >= 0 ? norm(r[colMember]) : '';
          repaymentIrregularities.push(`${lenderCell || `Row ${i + 1}`}: ${ec}`);
        }
      }
    }
  }
  if (bounces6m !== '—' && !/^(0|nil|none|no|na|n\/a|-+)$/i.test(bounces6m)) {
    repaymentIrregularities.push(`CAM Bounces (6M): ${bounces6m}`);
  }
  const creditRemarkText = getVal(['CREDIT REMARK']);
  if (creditRemarkText && /\b(bounce|bounces|bounced|overdue|dpd|irregular|write.?off|settled)\b/i.test(creditRemarkText)) {
    repaymentIrregularities.push('Credit Remark mentions bounce/overdue/irregularity — inspect remark details');
  }
  const bounceDataSummary = bounceEntries.join(' ; ') || undefined;
  const nmcVerified: boolean | null =
    /\b(nmc|smc|medical\s*council)\b/i.test(`${creditRemarkText} ${highestDegree} ${registrationYear}`)
      ? true
      : null;

  const canonicalizeCamLender = (rawName: string): string => {
    const u = rawName.toUpperCase();
    if (CAM_CANON_MAP[u]) return CAM_CANON_MAP[u];
    const partner = matchPartnerDefForBank(rawName);
    if (partner) return partner.name;
    return rawName;
  };

  const runningLoans: CamTradelineItem[] = [];
  const closedLoans: CamTradelineItem[] = [];
  const unknownLoans: CamTradelineItem[] = [];
  const activeCreditCards: CamTradelineItem[] = [];
  const summaryParts: string[] = [];

  if (tlHeaderRow >= 0) {
    for (let i = tlHeaderRow + 1; i < Math.min(rows.length, 120); i++) {
      const r = rows[i] || [];
      const owner = norm(r[colOwner]);
      const ownerU = owner.toUpperCase();
      if (/^(MONTHLY INCOME|FOIR|EXISTING EMI|SECURED CAP|UNSECURED CAP|CASE ELIGIBILITY|5TH|10TH|15TH|ABB|MONTHLY CREDIT REPORT|BOUNCE DATA)/.test(ownerU)) {
        break;
      }

      const loanType = norm(r[colType]);
      const lenderRaw = norm(r[colMember]);
      const sanctionAmt = norm(r[colSanct]);
      const currentBalance = norm(r[colBal]);
      const emiAmt = norm(r[colEmi]);
      const startDate = colStart >= 0 ? norm(r[colStart]) : '';
      const tenureMonths = colTenure >= 0 ? norm(r[colTenure]) : '';
      const endingDate = colEnd >= 0 ? norm(r[colEnd]) : '';
      const statusCol = colStatus >= 0 ? norm(r[colStatus]) : '';

      if (ownerU === 'TOTAL' || ownerU === 'SECURED' || ownerU === 'UNSECURED') {
        summaryParts.push(
          `${owner}: Accts=${lenderRaw || '0'}, Sanction=${sanctionAmt || '0'}, Bal=${currentBalance || '0'}, EMI=${emiAmt || '0'}`
        );
        if (ownerU === 'UNSECURED') break;
        continue;
      }

      if (!lenderRaw && !loanType) continue;

      const nS = Number(sanctionAmt.replace(/[₹,\s]/g, ''));
      const nB = Number(currentBalance.replace(/[₹,\s]/g, ''));
      const nE = Number(emiAmt.replace(/[₹,\s]/g, ''));
      const loanCategory = classifyCamTradelineCategory(loanType);
      const isCreditCard = loanCategory === 'credit_card';
      const dur = computeLoanRunningDuration(startDate);

      let status: CamTradelineItem['status'] = 'active';
      const combinedStatus = `${statusCol} ${loanType} ${lenderRaw}`.toLowerCase();
      if (/\b(closed|clsd|paid\s*off|settled|inactive|terminated)\b/i.test(combinedStatus)) {
        status = 'closed';
      } else if (
        !isCreditCard &&
        currentBalance !== '' &&
        Number.isFinite(nB) &&
        nB === 0 &&
        (emiAmt === '' || (Number.isFinite(nE) && nE === 0)) &&
        Number.isFinite(nS) &&
        nS > 0
      ) {
        status = 'closed';
      } else if (!lenderRaw || /^(unknown|na|n\/a|nil|-+|\?)$/i.test(lenderRaw)) {
        status = 'unknown';
      } else if (
        currentBalance === '' &&
        emiAmt === '' &&
        statusCol === '' &&
        !runningBankUpperSet.has(lenderRaw.toUpperCase())
      ) {
        status = 'unknown';
      }

      const canonicalLender = lenderRaw ? canonicalizeCamLender(lenderRaw) : 'Unknown Lender';
      const item: CamTradelineItem = {
        rowNumber: i + 1,
        ownership: owner || '—',
        loanType: loanType || 'Loan (Unspecified)',
        loanCategory,
        lenderRaw: lenderRaw || 'Unknown',
        canonicalLender,
        sanctionAmt: sanctionAmt || '—',
        currentBalance: currentBalance || '—',
        emiAmt: emiAmt || '—',
        startDate: startDate || undefined,
        tenureMonths: tenureMonths || undefined,
        endingDate: endingDate || undefined,
        runningMonths: dur.runningMonths,
        over12Months: dur.over12Months,
        runningDurationDisplay: dur.display,
        status,
        isCreditCard,
      };

      if (status === 'closed') {
        closedLoans.push(item);
      } else if (status === 'unknown') {
        unknownLoans.push(item);
      } else if (isCreditCard) {
        activeCreditCards.push(item);
      } else {
        runningLoans.push(item);
      }
    }
  }

  // Fallback: only if right-side MEMBER NAME tradelines table had no entries at all, fall back to BANK/NBFC NAME(FROM WHERE LOAN RUNNING)
  if (
    runningLoans.length === 0 &&
    activeCreditCards.length === 0 &&
    closedLoans.length === 0 &&
    unknownLoans.length === 0 &&
    runningBankNamesRaw.length > 0
  ) {
    for (const rawName of runningBankNamesRaw) {
      if (/^(nil|none|na|n\/a|-+)$/i.test(rawName)) continue;
      runningLoans.push({
        rowNumber: 0,
        ownership: '—',
        loanType: 'Running Loan (from CAM summary)',
        loanCategory: 'unsecured',
        lenderRaw: rawName,
        canonicalLender: canonicalizeCamLender(rawName),
        sanctionAmt: '—',
        currentBalance: '—',
        emiAmt: '—',
        runningMonths: null,
        over12Months: null,
        runningDurationDisplay: 'Start date not listed in CAM summary (verify tenure before assuming top-up)',
        status: 'active',
        isCreditCard: false,
      });
    }
  }

  let nonCashFoirDisplay = '—';
  const hasActiveCreditCardOrCardLoan =
    activeCreditCards.length > 0 ||
    runningLoans.some((rl) => /credit\s*card/i.test(rl.loanType) && !(Number(rl.emiAmt.replace(/[₹,\s]/g, '')) > 0));
  const creditCardObligationPct = hasActiveCreditCardOrCardLoan ? 5 : 0;

  if (existingEmi > 0 && nonCashMin > 0) {
    if (Math.abs(nonCashMin - nonCashMax) < 1) {
      const basePct = (existingEmi / nonCashMin) * 100;
      const totalPct = basePct + creditCardObligationPct;
      nonCashFoirDisplay =
        creditCardObligationPct > 0
          ? `${totalPct.toFixed(1)}% (Base EMI ${basePct.toFixed(1)}% [${formatInr(existingEmi)} / ${formatInr(nonCashMin)}] + 5.0% Credit Card FOIR obligation)`
          : `${basePct.toFixed(1)}% (${formatInr(existingEmi)} / ${formatInr(nonCashMin)})`;
    } else {
      const lowBase = (existingEmi / nonCashMax) * 100;
      const highBase = (existingEmi / nonCashMin) * 100;
      const lowTotal = lowBase + creditCardObligationPct;
      const highTotal = highBase + creditCardObligationPct;
      nonCashFoirDisplay =
        creditCardObligationPct > 0
          ? `${lowTotal.toFixed(1)}%–${highTotal.toFixed(1)}% (Base EMI ${lowBase.toFixed(1)}%–${highBase.toFixed(1)}% [${formatInr(existingEmi)} / ${nonCashDisplay}] + 5.0% Credit Card FOIR obligation)`
          : `${lowBase.toFixed(1)}%–${highBase.toFixed(1)}% (${formatInr(existingEmi)} / ${nonCashDisplay})`;
    }
  } else if (existingEmi > 0 && nonCashMin === 0) {
    nonCashFoirDisplay = `N/A — ₹0 non-cash income (EMI ${formatInr(existingEmi)}${creditCardObligationPct > 0 ? ' + 5.0% Credit Card FOIR obligation' : ''} cannot be serviced on non-cash income; check Degree Basis*)`;
  } else if (existingEmi === 0 && nonCashMin > 0) {
    nonCashFoirDisplay =
      creditCardObligationPct > 0
        ? `5.0% (0.0% Base EMI [₹0] + 5.0% minimum Credit Card FOIR obligation)`
        : '0.0% (₹0 existing EMI)';
  } else if (creditCardObligationPct > 0) {
    nonCashFoirDisplay = `Minimum 5.0% Credit Card FOIR obligation (verify non-cash income)`;
  }

  const excludedSet = new Set<string>();
  const unsecuredByLender = new Map<string, CamTradelineItem[]>();
  const securedSet = new Set<string>();
  const activeDistinctLenders = new Set<string>();
  const activeAutoLoans: CamTradelineItem[] = [];

  for (const rl of runningLoans) {
    if (rl.canonicalLender && rl.canonicalLender !== 'Unknown Lender') {
      excludedSet.add(rl.canonicalLender);
      activeDistinctLenders.add(rl.canonicalLender);
      if (rl.loanCategory === 'secured') {
        securedSet.add(rl.canonicalLender);
      } else if (rl.loanCategory === 'unsecured') {
        const list = unsecuredByLender.get(rl.canonicalLender) || [];
        list.push(rl);
        unsecuredByLender.set(rl.canonicalLender, list);
      }
    }
    if (isAutoOrCarLoan(rl.loanType)) {
      activeAutoLoans.push(rl);
    }
  }

  const unsecuredTopUpLenders: CamTopUpCandidate[] = [];
  const unsecuredNoTopUpLenders: CamNoTopUpExclusion[] = [];
  for (const [lender, loans] of unsecuredByLender.entries()) {
    const over12Loans = loans.filter((l) => l.over12Months === true);
    const underOrEq12Loans = loans.filter((l) => l.over12Months === false);
    const knownMonths = loans.map((l) => l.runningMonths).filter((m): m is number => m !== null);
    if (over12Loans.length > 0) {
      const maxM = Math.max(...over12Loans.map((l) => l.runningMonths ?? 0));
      const minM = Math.min(...(knownMonths.length ? knownMonths : [maxM]));
      const mixedTenure = underOrEq12Loans.length > 0;
      unsecuredTopUpLenders.push({
        lender,
        maxRunningMonths: maxM,
        minRunningMonths: minM,
        mixedTenure,
        detail: mixedTenure
          ? `${over12Loans.map((l) => `${l.loanType} (${l.runningDurationDisplay})`).join('; ')} — plus newer loan <=12 mo (${underOrEq12Loans.map((l) => `${l.loanType}: ${l.runningDurationDisplay}`).join('; ')}). No new unsecured loan; verify if top-up applies to the >12 mo loan.`
          : `${over12Loans.map((l) => `${l.loanType} (${l.runningDurationDisplay})`).join('; ')} — No new unsecured loan; Top-Up loan may be offered instead.`,
      });
    } else {
      const maxM = knownMonths.length ? Math.max(...knownMonths) : null;
      unsecuredNoTopUpLenders.push({
        lender,
        maxRunningMonths: maxM,
        detail: loans
          .map((l) => `${l.loanType} (${l.runningDurationDisplay})`)
          .join('; '),
      });
    }
  }

  const hasBajajFinance = Array.from(excludedSet).some((l) => /bajaj\s*fin/i.test(l));
  const hasBajajMarkets = Array.from(excludedSet).some((l) => /bajaj\s*market/i.test(l));
  let bajajMutualRestriction: string | null = null;
  if (hasBajajFinance && hasBajajMarkets) {
    bajajMutualRestriction = 'Applicant has active running loans with BOTH Bajaj Finance and Bajaj Markets → BOTH Bajaj Finance and Bajaj Markets are EXCLUDED.';
  } else if (hasBajajFinance) {
    excludedSet.add('Bajaj Markets');
    bajajMutualRestriction = 'Applicant has an active running loan from Bajaj Finance → BOTH Bajaj Finance AND Bajaj Markets are EXCLUDED (mutual restriction).';
  } else if (hasBajajMarkets) {
    excludedSet.add('Bajaj Finance');
    bajajMutualRestriction = 'Applicant has an active running loan from Bajaj Markets → BOTH Bajaj Markets AND Bajaj Finance are EXCLUDED (mutual restriction).';
  }

  const parsedActiveCount = Number(activeLoanCount.replace(/[^0-9]/g, ''));
  const needsLoanVerification =
    unknownLoans.length > 0 ||
    (Number.isFinite(parsedActiveCount) &&
      parsedActiveCount > 0 &&
      runningLoans.length === 0 &&
      activeCreditCards.length === 0);

  const hasNonCashConsultancy = nonCashItems.some((c) => /consult/i.test(c.label) || /consult/i.test(c.modeRaw));
  let clinicConsultancyName = '';
  for (let i = 15; i < Math.min(rows.length, 35); i++) {
    const k = norm(rows[i]?.[0]).toUpperCase();
    if (k.startsWith('CONSULTANCY')) {
      const v = norm(rows[i]?.[1]);
      if (v && !/^(nil|na|n\/a|none|no|-+)$/i.test(v) && !/^\d[\d,.\s]*$/.test(v)) {
        clinicConsultancyName = v;
        break;
      }
    }
  }
  const consultancyAvailable: boolean | null =
    hasNonCashConsultancy || /\bconsult/i.test(employmentType) || Boolean(clinicConsultancyName)
      ? true
      : employmentType !== '—'
      ? false
      : null;

  const nonCardLoansWithDates = [...runningLoans, ...closedLoans].filter(
    (l) => !l.isCreditCard && Boolean(l.startDate) && parseCamDateYmd(l.startDate || '') !== null
  );
  let recentFundings3M: number | null = null;
  let recentFundings6M: number | null = null;
  const recentFundingDetails: string[] = [];
  const allAccountsAccountedInCards =
    runningLoans.length === 0 &&
    closedLoans.length === 0 &&
    (!Number.isFinite(parsedActiveCount) || parsedActiveCount === 0 || activeCreditCards.length >= parsedActiveCount);
  if (tlHeaderRow >= 0 && (nonCardLoansWithDates.length > 0 || allAccountsAccountedInCards)) {
    recentFundings3M = 0;
    recentFundings6M = 0;
    for (const l of nonCardLoansWithDates) {
      const in3 = isStartDateWithinMonths(l.startDate || '', 3);
      const in6 = isStartDateWithinMonths(l.startDate || '', 6);
      if (in3) recentFundings3M++;
      if (in6) {
        recentFundings6M++;
        recentFundingDetails.push(`${l.canonicalLender} ${l.loanType} (Start: ${l.startDate})`);
      }
    }
  }
  const recentFundingRuleBreach =
    (recentFundings3M !== null && recentFundings3M > 2) || (recentFundings6M !== null && recentFundings6M > 3);

  return {
    fileName,
    sheetName,
    camHeader,
    isCamWorkbook,
    borrower,
    loggedIn,
    employmentType,
    profession,
    highestDegree,
    experience,
    registrationYear,
    age,
    houseType,
    cibil,
    bankingBank,
    avgMonthlyCredit,
    abb6m,
    bounces6m,
    enq3m,
    enq6m,
    activeLoanCount,
    camStatedTotalIncome,
    camStatedFoir,
    camCaseEligibility,
    existingEmi,
    cashItems,
    nonCashItems,
    cashMin,
    cashMax,
    nonCashMin,
    nonCashMax,
    cashDisplay,
    nonCashDisplay,
    nonCashFoirDisplay,
    itrEntries,
    grossSalaryNote,
    degreeBasisSummary: degreeParts.join(' | ') || '—',
    tradelineTotalsSummary: summaryParts.join(' | ') || undefined,
    bounceDataSummary,
    repaymentIrregularities: Array.from(new Set(repaymentIrregularities)),
    runningLoans,
    closedLoans,
    unknownLoans,
    activeCreditCards,
    excludedLenders: Array.from(excludedSet),
    unsecuredTopUpLenders,
    unsecuredNoTopUpLenders,
    securedActiveLenders: Array.from(securedSet),
    activeAutoLoans,
    distinctActiveLenderCount: activeDistinctLenders.size,
    carRefinanceCandidate: activeAutoLoans.length > 0,
    hasActiveCreditCardOrCardLoan,
    creditCardObligationPct,
    nmcVerified,
    consultancyAvailable,
    recentFundings3M,
    recentFundings6M,
    recentFundingDetails,
    recentFundingRuleBreach,
    bajajMutualRestriction,
    needsLoanVerification,
  };
}

export function parseCamIncomeAndDegreeFromFile(filePath: string, fileName: string): CamProfessionalProfile | null {
  const sheets = readWorkbookCached(filePath);
  if (!sheets?.length) return null;
  const prof = parseCamIncomeAndDegreeFromRows(sheets[0].rows, fileName, sheets[0].name);
  return prof.isCamWorkbook ? prof : null;
}

export function detectMissingPolicyGatingQuestions(opts: {
  loanType?: string;
  parsedCams: CamProfessionalProfile[];
  profile: PromptAnalysis['profile'];
  questionAndHistory: string;
  maxQuestions?: number;
}): { questions: string[]; knownSummary: string } {
  const { loanType, parsedCams, profile, questionAndHistory, maxQuestions = 4 } = opts;
  const ctx = (questionAndHistory || '').toLowerCase();
  const isProf = !loanType || loanType === 'Professional Loan' || loanType === 'Doctor Loan' || loanType === 'All Loan Types';
  const questions: string[] = [];

  if (parsedCams.length > 0) {
    const p = parsedCams[0];
    const isDoctor = /\b(doctor|mbbs|md|ms|mds|bds|bams|bhms|dnb|dm|mch)\b/i.test(
      `${p.profession} ${p.highestDegree} ${ctx}`
    );
    const hasNmcInCtx = /\b(nmc|smc|medical\s*council)\b/i.test(ctx);
    const hasExpInCtx = /\b\d+(?:\.\d+)?\s*(?:yr|yrs|year|years|month|months)\s*(?:of\s*)?(?:exp|experience|vintage|practice)\b/i.test(ctx);
    const hasRegInCtx = /\b(?:reg|registration)\s*(?:year|yr)?\s*[:=]?\s*(?:19|20)\d{2}\b/i.test(ctx);
    const hasConsultInCtx = /\b(consult|only\s*salaried|salaried\s*only|no\s*consult|clinic\s*practice)\b/i.test(ctx);
    const hasEnqInCtx = /\b\d+\s*(?:enquir|enq)\b|\benquir(?:y|ies)\s*[:=]?\s*\d+/i.test(ctx);
    const hasRecentInCtx = /\brecent\s*funding|\bfunding(?:s)?\s*in\s*(?:last\s*)?[36]\s*m/i.test(ctx);
    const hasAbbInCtx = /\b(?:abb|avg\.?\s*bank\s*balance|bank\s*statement|no\s*banking)\b/i.test(ctx);
    const hasIdvInCtx = /\b(?:idv|insured\s*declared\s*value)\b/i.test(ctx);

    if (isProf && isDoctor && p.nmcVerified !== true && !hasNmcInCtx) {
      questions.push('Is the applicant’s **NMC / Medical Council registration verified**? *(Compulsory for doctor policies)*');
    }
    if ((p.experience === '—' && !hasExpInCtx) || (isProf && p.registrationYear === '—' && !hasRegInCtx)) {
      questions.push('What is the applicant’s **experience on the degree after registration** (registration year & post-registration years)?');
    }
    if (p.cibil === '—' && !profile.cibil) {
      questions.push('What is the applicant’s current **CIBIL score**?');
    }
    if (p.nonCashMin === 0 && p.cashMin === 0 && p.camStatedTotalIncome === '—' && !profile.incomeOrTurnover) {
      questions.push('What is the applicant’s monthly **professional / non-cash income** (salary or bank-credited consultancy)?');
    }
    if (p.age === '—' && !profile.age) {
      questions.push('What is the applicant’s **age**?');
    }
    if (isProf && p.consultancyAvailable !== true && !hasConsultInCtx) {
      questions.push('Is **consultancy / clinic practice available** (with bank-credited payouts) alongside salary?');
    }
    if ((p.enq3m === '—' || p.enq6m === '—') && !hasEnqInCtx) {
      questions.push('What is the **CIBIL enquiry count** in the **last 3 months and last 6 months**?');
    }
    if (p.recentFundings3M === null && !hasRecentInCtx) {
      questions.push('How many **recent loan fundings** has the applicant taken in the **last 3 months and last 6 months**?');
    }
    if ((p.abb6m === '—' || /not provided|missing/i.test(p.abb6m)) && !hasAbbInCtx) {
      questions.push('If banking/ABB-based lender policies are needed, what is the approximate **6-month Average Bank Balance (ABB)**?');
    }
    if (p.carRefinanceCandidate && !hasIdvInCtx) {
      questions.push('Since an active **car/auto loan** is present, what is the **car make, model & variant** and its **Insured Declared Value (IDV)**?');
    }

    const parts = [
      p.highestDegree !== '—' ? p.highestDegree : null,
      p.experience !== '—' ? `${p.experience} exp` : null,
      p.nonCashDisplay !== '₹0' ? `${p.nonCashDisplay} non-cash income` : null,
      p.cibil !== '—' ? `CIBIL ${p.cibil}` : null,
    ].filter(Boolean);

    return {
      questions: questions.slice(0, maxQuestions),
      knownSummary: `${p.borrower}${parts.length ? ` (${parts.join(', ')})` : ''}`,
    };
  }

  // Text-only borrower profile query: only ask if user supplied some profile info but is missing key gating fields
  const hasAnyProfile = Boolean(
    profile.cibil || profile.degree || profile.profession || profile.vintageYears || profile.loanAmount || profile.incomeOrTurnover || profile.age
  );
  if (!hasAnyProfile) {
    return { questions: [], knownSummary: '' };
  }

  const isDoctor = /\b(doctor|mbbs|md|ms|mds|bds|bams|bhms|dnb|dm|mch)\b/i.test(`${profile.profession || ''} ${profile.degree || ''} ${ctx}`);
  if (isProf && isDoctor && !/\b(nmc|smc|medical\s*council)\b/i.test(ctx)) {
    questions.push('Is the applicant’s **NMC / Medical Council registration verified**? *(Compulsory for doctor policies)*');
  }
  if (!profile.vintageYears && !/\b(?:exp|experience|vintage|practice)\b/i.test(ctx)) {
    questions.push('What is the applicant’s **experience on the degree after registration** (registration year & post-registration years)?');
  }
  if (isProf && !profile.degree && !/\b(?:mbbs|md|ms|bds|mds|bams|bhms|ca|cs|cma|degree)\b/i.test(ctx)) {
    questions.push('What is the applicant’s **highest qualifying degree** (e.g., MBBS, MD/MS, BDS, CA, CS)?');
  }
  if (!profile.cibil) {
    questions.push('What is the applicant’s **CIBIL score**?');
  }
  if (!profile.incomeOrTurnover) {
    questions.push('What is the applicant’s monthly **professional / non-cash income** (salary or consultancy)?');
  }
  if (!profile.age) {
    questions.push('What is the applicant’s **age**?');
  }
  if (isProf && !/\b(consult|only\s*salaried|salaried\s*only)\b/i.test(ctx)) {
    questions.push('Is **consultancy / clinic practice available** alongside salary?');
  }
  if (!/\brecent\s*funding|\bfunding(?:s)?\s*in\s*(?:last\s*)?[36]\s*m/i.test(ctx)) {
    questions.push('How many **recent loan fundings** occurred in the **last 3 months and last 6 months**?');
  }
  if (!/\benquir/i.test(ctx)) {
    questions.push('What is the **enquiry count** (last 3 months / 6 months)?');
  }
  if (!/\b(?:abb|avg\.?\s*bank|bank\s*statement)\b/i.test(ctx)) {
    questions.push('If banking-based lender policies are needed, what is the approximate **6-month ABB**?');
  }

  return {
    questions: questions.slice(0, maxQuestions),
    knownSummary: Object.entries(profile)
      .filter(([, v]) => Boolean(v))
      .map(([k, v]) => `${k}: ${v}`)
      .join(', '),
  };
}

export function formatCamAttachSummaryMarkdown(
  profiles: CamProfessionalProfile[],
  isProfessionalLoan: boolean | null = null
): string {
  if (!profiles.length) return '';
  const blocks: string[] = [];
  for (const p of profiles) {
    const cashDetail = p.cashItems.length
      ? p.cashItems.map((c) => `${c.label}: ${formatAmountRange(c.minAmt, c.maxAmt)} (${c.modeRaw})`).join('; ')
      : 'None (₹0)';
    const nonCashDetail = p.nonCashItems.length
      ? p.nonCashItems.map((c) => `${c.label}: ${formatAmountRange(c.minAmt, c.maxAmt)} (${c.modeRaw})`).join('; ')
      : 'None (₹0)';
    const activeLendersList =
      p.runningLoans.length > 0
        ? Array.from(
            new Set(
              p.runningLoans.map(
                (l) => `${l.canonicalLender} (${l.loanType}, ${l.loanCategory.toUpperCase()}, ${l.runningDurationDisplay})`
              )
            )
          ).join('; ')
        : 'None detected';
    const excludedList = p.excludedLenders.length > 0 ? p.excludedLenders.join(', ') : 'None';
    const topUpList =
      p.unsecuredTopUpLenders.length > 0
        ? p.unsecuredTopUpLenders.map((t) => `${t.lender} (${t.maxRunningMonths}+ mo running)`).join('; ')
        : 'None';
    const noTopUpList =
      p.unsecuredNoTopUpLenders.length > 0
        ? p.unsecuredNoTopUpLenders
            .map((t) => `${t.lender} (${t.maxRunningMonths !== null ? `${t.maxRunningMonths} mo` : 'tenure unknown'})`)
            .join('; ')
        : 'None';

    const cashRuleText =
      isProfessionalLoan === false
        ? 'Recorded as Cash in CAM *(Cash exclusion applies ONLY to Professional Loan — for other loan types, follow the respective lender income policy)*'
        : '**EXCLUDED for Professional Loan — Cash is NOT considered** *(applies exclusively to Professional Loan)*';
    const nonCashRuleText =
      isProfessionalLoan === false
        ? 'Non-cash income in CAM *(for non-Professional loans, assess income per that loan category’s policy)*'
        : '**USED to calculate FOIR & Income Eligibility for Professional Loan**';
    const foirRuleText =
      isProfessionalLoan === false
        ? `Non-cash FOIR reference *(Raw CAM FOIR: ${p.camStatedFoir}; follow respective loan category’s income policy)*`
        : `Calculated strictly on Income (Other Than Cash) *(Raw CAM FOIR: ${p.camStatedFoir})*`;
    const degreeRuleText =
      isProfessionalLoan === false
        ? 'Degree info in CAM *(Degree-based Professional Loan check applies ONLY to Professional Loan)*'
        : '**Must be verified against each lender’s qualifying degree list (applies ONLY to Professional Loan)**';

    blocks.push(
      [
        `#### CAM Snapshot — ${p.borrower} (\`${p.fileName}\`)`,
        '| Parameter | Value | Rule |',
        '|---|---|---|',
        `| **Total Income in CAM** | ${p.camStatedTotalIncome} | Raw CAM total (includes cash if any) |`,
        `| **Cash Income** | **${p.cashDisplay}** (${cashDetail}) | ${cashRuleText} |`,
        `| **Income (Other Than Cash)** | **${p.nonCashDisplay}** (${nonCashDetail}) | ${nonCashRuleText} |`,
        `| **Existing Monthly EMI** | ${p.existingEmi > 0 ? formatInr(p.existingEmi) : '₹0 / Not listed'} | Existing term-loan EMIs (excludes Credit Card 5% FOIR add-on below) |`,
        `| **Credit Card / Card Loan Obligation** | ${p.creditCardObligationPct > 0 ? `**+${p.creditCardObligationPct}% added to FOIR%** (${p.activeCreditCards.length} active credit card(s))` : '0% (No active credit card / card loan)'} | Minimum **5%** added directly to FOIR % (do NOT confuse with actual rupee EMI) |`,
        `| **Recalculated FOIR (Other Than Cash)** | **${p.nonCashFoirDisplay}** | ${foirRuleText} |`,
        `| **Qualifying Degree / Qualification** | ${p.degreeBasisSummary} | ${degreeRuleText} |`,
        `| **NMC / Registration Verified** | ${p.nmcVerified ? 'Yes (Verified in CAM)' : 'Not confirmed in CAM'} | **Compulsory** for doctor Professional Loan policies |`,
        `| **Consultancy Available** | ${p.consultancyAvailable === true ? 'Yes (Consultancy / Non-cash consulting)' : p.consultancyAvailable === false ? 'Not indicated / Cash-only' : 'Not stated'} | Required by policies like Godrej (Salaried+Consultancy) & Bajaj Markets |`,
        `| **Recent Fundings (3M / 6M)** | ${p.recentFundings3M !== null ? `${p.recentFundings3M} in last 3M / ${p.recentFundings6M} in last 6M` : 'Not determinable from CAM'} | Cap: **≤ 2 fundings in 3 months** & **≤ 3 fundings in 6 months**${p.recentFundingRuleBreach ? ' (**EXCEEDED**)' : ''} |`,
        `| **CIBIL Enquiries (3M / 6M)** | ${p.enq3m} / ${p.enq6m} | Policy enquiry caps vary by lender |`,
        `| **Logged In (Trying to Apply)** | ${p.loggedIn} | Target bank(s) where application is being submitted — **NOT an existing active loan** |`,
        `| **Active Running Loans (Right-Side \`MEMBER NAME\`)** | ${activeLendersList} | **Excluded from New Unsecured Loans**: **${excludedList}** *(from right-side \`MEMBER NAME\` tradelines only)* |`,
        `| **Unsecured > 12 Mo (Top-Up Possible Only)** | ${topUpList} | **No new unsecured loan**; institution may offer a **Top-Up Loan** instead (>12 mo running) |`,
        `| **Unsecured ≤ 12 Mo / Unknown (No Top-Up)** | ${noTopUpList} | **No new unsecured loan AND do NOT assume top-up** (running ≤12 mo or unknown) |`,
        p.bajajMutualRestriction ? `| **Bajaj Mutual Restriction** | **TRIGGERED** | ${p.bajajMutualRestriction} |` : '',
        p.activeAutoLoans.length > 0
          ? `| **Active Car / Auto Loan (Car Refinance Option)** | ${p.activeAutoLoans.map((l) => `${l.canonicalLender} (${l.loanType}, Sanction: ${l.sanctionAmt}, Bal: ${l.currentBalance}, EMI: ${l.emiAmt})`).join('; ')} *(Active across ${p.distinctActiveLenderCount} institution(s))* | **Explore Car Refinance** (indicative **150%–200% of IDV** at **13%–15% p.a.**, subject to lender approval/LTV) — ask Car Make/Model/Variant & IDV if not provided |`
          : '',
        p.closedLoans.length > 0
          ? `| **Closed Loans (Prior Lender History)** | ${p.closedLoans.map((l) => `${l.canonicalLender} (${l.loanType})`).join('; ')} | **Do NOT assume automatic eligibility** — if internal bounces/repayment irregularities occurred, flag for lender-specific verification before recommending that institution (other banks remain eligible per their policies) |`
          : '',
        p.repaymentIrregularities.length > 0 || p.bounceDataSummary
          ? `| **Internal Bounces / Repayment Irregularities** | ${p.repaymentIrregularities.length > 0 ? p.repaymentIrregularities.join(' ; ') : p.bounceDataSummary} | Flag affected institution(s) for **lender-specific verification**; do NOT treat as an automatic rejection across all other banks |`
          : '',
        p.needsLoanVerification
          ? `| **Verification Required** | **Unknown lender or loan status detected** | Request verification before making a recommendation |`
          : '',
        p.itrEntries.length
          ? `| **ITR / Gross Receipts** | ${p.itrEntries.map((x) => `${x.label}: ${x.value}`).join(' ; ')} | Non-cash tax/receipt evidence |`
          : '',
      ]
        .filter(Boolean)
        .join('\n')
    );
  }
  return blocks.join('\n\n');
}

export function buildAttachedCamProfessionalExtract(
  attachedSources: Array<{ file_name: string; file_path: string }>,
  isProfessionalLoan: boolean
): string {
  if (!attachedSources.length) return '';

  const parsedExcel: CamProfessionalProfile[] = [];
  const nonExcelOrUnparsed: string[] = [];

  for (const s of attachedSources) {
    const prof = parseCamIncomeAndDegreeFromFile(s.file_path, s.file_name);
    if (prof) {
      parsedExcel.push(prof);
    } else if (!/\.(xlsx?|xlsm|csv)$/i.test(s.file_name) || /cam|appraisal/i.test(s.file_name)) {
      nonExcelOrUnparsed.push(s.file_name);
    }
  }

  if (parsedExcel.length === 0 && nonExcelOrUnparsed.length === 0) return '';

  const lines: string[] = [
    isProfessionalLoan
      ? '## ATTACHED CAM — EXISTING RUNNING LOANS, INCOME (OTHER THAN CASH), FOIR & DEGREE BASIS* (MANDATORY GROUND TRUTH)'
      : '## ATTACHED CAM — EXISTING RUNNING LOANS & LENDER EXCLUSIONS (MANDATORY GROUND TRUTH)',
    'MANDATORY RUNNING-LOAN & BAJAJ RESTRICTION RULES (APPLIES TO ALL LOAN PRODUCTS):',
    '0. **How to Read CAM Active Loans vs. `LOGGED IN` (CRITICAL)**: In CAM workbooks, **`LOGGED IN`** (left side, e.g. Row 3) only indicates the bank(s)/NBFC(s) where we are **trying to apply / logging in this new application** — it does **NOT** mean the customer has an existing active loan there, and MUST NEVER exclude a lender or trigger Bajaj mutual restriction. The customer’s actual **active running loans** and their banks/NBFCs are located **on the right side under the `MEMBER NAME` section** (along with surrounding details: `OWNERSHIP`, `TRADELINES`, `SANCTION AMOUNT`, `CURRENT BALANCE`, `EMI AMOUNT`, `START`, `Tenure`, `Ending Date`, and `TOTAL / Secured / Unsecured` summary).',
    '1. **Existing Unsecured Loan Restriction* (Same-Institution & 12-Month Top-Up Rule)**:',
    '   - If a customer already has an **active unsecured loan** with a bank/FI (from the right-side `MEMBER NAME` section), **DO NOT recommend another NEW unsecured loan** from that same institution.',
    '   - **Always check the loan’s running tenure (elapsed months since `START` date)** before determining whether a top-up can be recommended:',
    '     - **Running > 12 months**: Still **NO new unsecured loan**, **however** the institution **may offer a Top-Up Loan instead** (label it `No New Unsecured Loan — Top-Up Option Only (>12 Mo Running; Verify Top-Up)`).',
    '     - **Running ≤ 12 months** (or `START` date / running tenure is unknown): **Do NOT recommend a new unsecured loan AND do NOT assume a top-up is available** (label it `Excluded — Active Unsecured Loan ≤ 12 Mo (No New Loan or Top-Up)`).',
    '   - If a tradeline’s lender or active/closed status is unknown, **request verification before making a recommendation**.',
    '1B. **Previous Loan History & Internal Banking Records (Closed Loans & Internal Bounces)**:',
    '   - Before recommending a loan from a bank/FI, check whether the customer has **previously taken a loan** (including closed loans) from that same institution.',
    '   - **Do NOT automatically assume a closed loan makes the customer eligible** for a new loan at that institution: if a closed previous loan experienced **internal payment bounces or repayment irregularities**, that bank may consider the customer **ineligible** internally.',
    '   - If previous internal bounces or repayment irregularities are reported (in `BOUNCE DATA`, `TOTAL BOUNCING`, tradeline remarks, or user notes), **flag that institution for lender-specific eligibility verification** before recommending it.',
    '   - **Do NOT treat internal bounces as an automatic rejection across all banks**—other financial institutions may still be considered based on their own respective policies.',
    '1C. **Car Refinance as an Alternative Loan Option***:',
    '   - If a customer has multiple active loans from different banks/FIs including an **active car or auto loan** (or is eligible for any loan category and holds an active car/auto loan), evaluate **Car Refinance** as an alternative financing option.',
    '   - Assess Car Refinance based on the vehicle’s **Insured Declared Value (IDV)** and applicable lender policies. Indicative loan amount: **150%–200% of vehicle IDV** (subject to lender approval & LTV limits); indicative interest rate: **13%–15% p.a.** (subject to actual lender offer).',
    '   - **Mandatory Chatbot Questions when an active car/auto loan is present** (unless already answered in the conversation): Ask (1) *What car do you currently own? Please provide the make, model and variant.* and (2) *What is the insured declared value (IDV) mentioned in your vehicle insurance policy?* Once IDV is provided, calculate the 150%–200% indicative range and assess suitability.',
    '1D. **Credit Card / Loan on Credit Card Obligation (Minimum +5% to FOIR)**:',
    '   - If a customer has an active **Credit Card** (or active **Loan on Credit Card** without a separate rupee EMI), add a **minimum 5% obligation directly to the FOIR percentage** (e.g., `Effective FOIR = Base EMI FOIR % + 5%`, minimum `5%` even when term-loan EMI is `₹0`) instead of ignoring the credit card.',
    '   - **Do NOT confuse this 5% FOIR obligation with the actual rupee EMI.** Apply this +5% FOIR obligation consistently wherever the applicable lender policy evaluates existing financial obligations / FOIR.',
    '1E. **Common Policy Gates (NMC, Recent Funding ≤2 in 3M / ≤3 in 6M, Post-Registration Experience, Consultancy, Enquiries & ABB)**:',
    '   - **NMC Verification (Compulsory)** for doctor Professional Loans; **Experience on degree** is counted after registration (`Registration Year`).',
    '   - **Recent Funding Limit**: Applicant should **NOT have more than 2 recent fundings within 3 months** and **NOT more than 3 recent fundings within 6 months** (verified from CAM tradeline `START` dates when available).',
    '2. **Special Bajaj Finance & Bajaj Markets Mutual Restriction**: If the applicant has an active running loan from **Bajaj Finance** (in the right-side `MEMBER NAME` section), **DO NOT recommend a new loan from Bajaj Finance OR Bajaj Markets** (if the Bajaj Finance unsecured loan is >12 months running, only a Bajaj Finance top-up on that existing loan may be checked—never a new Bajaj Markets loan). If the applicant has an active running loan from **Bajaj Markets** (in the right-side `MEMBER NAME` section), **DO NOT recommend a new loan from Bajaj Markets OR Bajaj Finance** (only a Bajaj Markets top-up if >12 months running).',
    '3. **Mandatory Recommendation Priority**: (1) Identify all active running loans from the right-side `MEMBER NAME` section (ignoring `LOGGED IN` as an active loan) → (2) Check Secured vs. Unsecured and running duration (`START` date → elapsed months) for each active unsecured loan → (3) Exclude every lender with an active unsecured loan from **new** unsecured loans (flagging **Top-Up Possible** ONLY if running > 12 months; **never** assuming top-up if ≤ 12 months or unknown) → (4) Apply Bajaj Finance–Bajaj Markets mutual restriction → (5) Evaluate credit score, documented income, repayment history & eligibility → (6) Recommend only eligible alternative lenders (and clearly separate any >12-month Top-Up options).',
  ];

  if (isProfessionalLoan) {
    lines.push(
      '',
      'STRICT PROFESSIONAL LOAN ELIGIBILITY RULES (APPLIES EXCLUSIVELY TO PROFESSIONAL LOANS):',
      '1. **Cash Income MUST NOT Be Considered**: Do NOT consider Cash components (e.g. Cash Consultancy, Cash Additional Income, Own-Clinic Cash) when calculating or assessing the customer’s income eligibility or FOIR. Always display Cash Income separately as `EXCLUDED`.',
      '2. **Income (Other Than Cash) Is Considered to Calculate FOIR**: Use ONLY Income (Other Than Cash) (e.g. `ACCOUNT` salary, bank-credited consultancy/hospital payouts, ITR/Form 26AS/16A, non-cash credits) to compute FOIR (`Existing Monthly EMI ÷ Monthly Income Other Than Cash`) and Income/FOIR-based lender eligibility.',
      '3. **Verify Qualifying Professional Degree / Educational Qualification Per Lender**: Evaluate Professional Loan eligibility based on the customer’s qualifying professional degree or educational qualification (`Degree Basis*`: Degree Programme / Doctor Scorecard / Degree Surrogate / Vintage Matrix in Tier 1 Professional Loan policies). Explicitly verify whether the customer’s held degree meets EACH respective lender’s Professional Loan degree requirements—mark `Not Eligible (Degree Not Accepted)` if it does not qualify, or `Needs Info (Verify Degree)` if the degree is missing.',
      '4. **Exclusivity & KB Context**: This Cash-exclusion and qualifying-degree rule applies **exclusively to Professional Loans** (for all other loan categories, follow their respective income assessment policies). Cross-check against Tier 1 Policies (primary authority), Tier 1B Average Interest Rates (secondary ROI fallback), and Tier 2 MIS Trackers + Existing KB CAMs (secondary operational context).'
    );
  } else {
    lines.push(
      '',
      'LOAN CATEGORY INCOME & DEGREE BOUNDARY:',
      '- **Professional Loan Cash-Exclusion & Degree-Qualification Rules Apply EXCLUSIVELY to Professional Loans**: For non-Professional loan categories, do NOT automatically exclude cash income or enforce Professional Loan degree lists—follow the respective lender’s income assessment and eligibility policy for the requested loan category.'
    );
  }
  lines.push('');

  if (parsedExcel.length > 0) {
    lines.push(formatCamAttachSummaryMarkdown(parsedExcel, isProfessionalLoan));
    lines.push('');
    for (const p of parsedExcel) {
      lines.push(
        `- **${p.borrower}** (${p.fileName}): Logged In (Trying to Apply — NOT an active loan)=${p.loggedIn} | Age=${p.age} | RegYear=${p.registrationYear} | Exp=${p.experience} | NMC Verified=${p.nmcVerified ? 'Yes' : 'Not confirmed'} | Consultancy=${p.consultancyAvailable === true ? 'Yes' : p.consultancyAvailable === false ? 'No/Cash-only' : 'Unknown'} | Recent Fundings(3M/6M)=${p.recentFundings3M !== null ? `${p.recentFundings3M}/${p.recentFundings6M}${p.recentFundingRuleBreach ? ' [EXCEEDS 2-in-3M / 3-in-6M LIMIT]' : ''}` : 'Unknown'} | Banking=${p.bankingBank} | Avg Monthly Credit=${p.avgMonthlyCredit} | 6M ABB=${p.abb6m} | Bounces(6M)=${p.bounces6m} | Enq(3M/6M)=${p.enq3m}/${p.enq6m} | Active Loans=${p.activeLoanCount}${p.grossSalaryNote ? ` | Gross Salary Note=${p.grossSalaryNote}` : ''}`
      );
      if (p.tradelineTotalsSummary) {
        lines.push(`  **Right-Side Tradeline Summary (around \`MEMBER NAME\` section)**: ${p.tradelineTotalsSummary}`);
      }
      if (p.runningLoans.length > 0) {
        lines.push('  **Active Running Loans (from right-side `MEMBER NAME` section — Trigger Exclusion)**:');
        for (const rl of p.runningLoans) {
          const dateBits = [
            rl.startDate ? `Start: ${rl.startDate}` : '',
            rl.tenureMonths ? `Tenure: ${rl.tenureMonths}m` : '',
            rl.endingDate ? `End: ${rl.endingDate}` : '',
          ]
            .filter(Boolean)
            .join(' | ');
          lines.push(
            `  - ${rl.canonicalLender} (MEMBER NAME: "${rl.lenderRaw}") | Type: ${rl.loanType} [${rl.loanCategory.toUpperCase()}] | Ownership: ${rl.ownership} | Sanction: ${rl.sanctionAmt} | Balance: ${rl.currentBalance} | EMI: ${rl.emiAmt} | Running: ${rl.runningDurationDisplay}${dateBits ? ` | ${dateBits}` : ''}${rl.rowNumber ? ` | Row ${rl.rowNumber}` : ''}`
          );
        }
      }
      if (p.unsecuredTopUpLenders.length > 0) {
        lines.push('  **Existing Unsecured Loans > 12 Months (NO New Unsecured Loan — Top-Up Option Only)**:');
        for (const tu of p.unsecuredTopUpLenders) {
          lines.push(`  - ${tu.lender}: ${tu.detail}`);
        }
      }
      if (p.unsecuredNoTopUpLenders.length > 0) {
        lines.push('  **Existing Unsecured Loans ≤ 12 Months or Unknown Tenure (NO New Unsecured Loan & NO Top-Up)**:');
        for (const nt of p.unsecuredNoTopUpLenders) {
          lines.push(`  - ${nt.lender}: ${nt.detail}`);
        }
      }
      if (p.activeCreditCards.length > 0) {
        lines.push(
          `  **Active Credit Cards (Separate from Term Loans — Triggers Minimum +5% FOIR Obligation)**: ${p.activeCreditCards.map((cc) => `${cc.canonicalLender} (Bal: ${cc.currentBalance})`).join('; ')}`
        );
      }
      if (p.bounceDataSummary || p.repaymentIrregularities.length > 0) {
        lines.push(
          `  **Banking Bounces / Repayment Irregularities Reported**: ${p.repaymentIrregularities.length > 0 ? p.repaymentIrregularities.join(' ; ') : ''}${p.bounceDataSummary ? ` [Bounce Table: ${p.bounceDataSummary}]` : ''}`
        );
      }
      if (p.closedLoans.length > 0) {
        lines.push(
          `  **Closed Loans (Prior Institution History — Verify Internal Bounces Before Recommending)**: ${p.closedLoans.map((cl) => `${cl.canonicalLender} (${cl.loanType})`).join('; ')}`
        );
      }
      if (p.unknownLoans.length > 0) {
        lines.push(
          `  **Unknown Lender / Unknown Status (Verification Required)**: ${p.unknownLoans.map((ul) => `${ul.lenderRaw} (${ul.loanType}, Row ${ul.rowNumber})`).join('; ')}`
        );
      }
      lines.push(
        `  **EXCLUDED LENDERS FOR NEW RECOMMENDATIONS**: ${p.excludedLenders.length > 0 ? p.excludedLenders.join(', ') : 'None'}`
      );
      if (p.bajajMutualRestriction) {
        lines.push(`  **BAJAJ RESTRICTION**: ${p.bajajMutualRestriction}`);
      }
      if (p.activeAutoLoans.length > 0) {
        lines.push(
          `  **CAR REFINANCE ALTERNATIVE TRIGGERED**: Applicant has ${p.activeAutoLoans.length} active car/auto loan(s) (${p.activeAutoLoans.map((l) => `${l.canonicalLender} ${l.loanType}, Bal: ${l.currentBalance}, EMI: ${l.emiAmt}`).join('; ')}) across ${p.distinctActiveLenderCount} active lending institution(s). Explore Car Refinance (indicative 150%–200% of vehicle IDV at 13%–15% p.a., subject to lender approval/LTV). If Car Make/Model/Variant and IDV are not yet in conversation history, explicitly ask the 2 required Car Refinance questions.`
        );
      }
    }
  }

  if (nonExcelOrUnparsed.length > 0) {
    lines.push(
      `\n- **Non-Excel / Unstructured Attached CAM File(s) (${nonExcelOrUnparsed.join(', ')})**: First identify all active running loans and their lenders, exclude all active lenders (plus Bajaj Finance ↔ Bajaj Markets mutual restriction), and request verification if any lender or active/closed status is unknown.${isProfessionalLoan ? ' Also extract Cash Income (mark EXCLUDED), Income (Other Than Cash) (for FOIR), and Degree Basis*.' : ''}`
    );
  }

  return lines.join('\n');
}

export function buildCamAnalyticsExtract(camSources: SourceInfo[], compact = false): string {
  if (!camSources.length) return '';

  const borrowerRows: string[] = [];
  const tradelineDetails: string[] = [];
  const anomalies: string[] = [];

  const camAgg = new Map<string, {
    accounts: number;
    borrowers: Set<string>;
    categories: Set<string>;
    totalSanction: number;
    totalBal: number;
    totalEmi: number;
  }>();

  for (const s of camSources) {
    const sheets = readWorkbookCached(s.file_path);
    if (!sheets?.length) continue;
    const rows = sheets[0].rows;
    const shName = sheets[0].name;
    const parsed = parseCamIncomeAndDegreeFromRows(rows, s.file_name, shName);

    const borrower = parsed.borrower;
    const loggedIn = parsed.loggedIn;
    const degree = parsed.highestDegree;
    const income = parsed.camStatedTotalIncome;
    const cibil = parsed.cibil;
    const foir = parsed.camStatedFoir;
    const elig = parsed.camCaseEligibility;

    let headerRow = -1;
    let colOwner = -1, colType = -1, colMember = -1, colSanct = -1, colBal = -1, colEmi = -1, colStart = -1, colTenure = -1, colEnd = -1;
    for (let i = 0; i < Math.min(rows.length, 10); i++) {
      const r = (rows[i] || []).map((c) => norm(c).toUpperCase());
      const idxM = r.findIndex((c) => c === 'MEMBER NAME');
      if (idxM >= 0) {
        headerRow = i;
        colOwner = r.findIndex((c) => c === 'OWNERSHIP');
        colType = r.findIndex((c) => c === 'TRADELINES');
        colMember = idxM;
        colSanct = r.findIndex((c) => c.includes('SANCTION'));
        colBal = r.findIndex((c) => c.includes('CURRENT BALANCE'));
        colEmi = r.findIndex((c) => c.includes('EMI'));
        colStart = r.findIndex((c) => c === 'START');
        colTenure = r.findIndex((c) => c.includes('TENURE'));
        colEnd = r.findIndex((c) => c.includes('ENDING'));
        break;
      }
    }

    let summaryTotalRow = '';
    let summarySecuredCount = 0;
    let creditCardCount = 0;
    let rowEmiSum = 0;
    const seenSig = new Map<string, number>();

    if (headerRow >= 0) {
      for (let i = headerRow + 1; i < Math.min(rows.length, 55); i++) {
        const r = rows[i] || [];
        const owner = norm(r[colOwner]);
        const ownerU = owner.toUpperCase();
        const type = norm(r[colType]);
        const memberRaw = norm(r[colMember]);
        const sanct = norm(r[colSanct]);
        const bal = norm(r[colBal]);
        const emi = norm(r[colEmi]);
        const tenure = colTenure >= 0 ? norm(r[colTenure]) : '';
        const startDt = colStart >= 0 ? norm(r[colStart]) : '';
        const endDt = colEnd >= 0 ? norm(r[colEnd]) : '';

        if (ownerU === 'TOTAL') {
          summaryTotalRow = `Accts=${memberRaw}, Bal=${bal || '0'}, EMI=${emi || '0'}`;
          continue;
        }
        if (ownerU === 'SECURED') {
          summarySecuredCount = Number(memberRaw) || 0;
          continue;
        }
        if (ownerU === 'UNSECURED') break;
        if (!memberRaw && !type) continue;

        const mKey = memberRaw.toUpperCase() || '(BLANK)';
        const canon = CAM_CANON_MAP[mKey] || memberRaw;
        if (!camAgg.has(canon)) {
          camAgg.set(canon, { accounts: 0, borrowers: new Set(), categories: new Set(), totalSanction: 0, totalBal: 0, totalEmi: 0 });
        }
        const ca = camAgg.get(canon)!;
        ca.accounts++;
        ca.borrowers.add(s.file_name);
        if (type) ca.categories.add(type);

        const nS = Number(sanct.replace(/[₹,\s]/g, ''));
        const nB = Number(bal.replace(/[₹,\s]/g, ''));
        const nE = Number(emi.replace(/[₹,\s]/g, ''));
        if (sanct && Number.isFinite(nS)) ca.totalSanction += nS;
        if (bal && Number.isFinite(nB)) ca.totalBal += nB;
        if (emi && Number.isFinite(nE)) {
          ca.totalEmi += nE;
          rowEmiSum += nE;
        }

        if (/credit card/i.test(type)) creditCardCount++;
        if (Number.isFinite(nB) && nB < 0) {
          anomalies.push(`${s.file_name} (${shName} Row ${i + 1}): Negative Current Balance (${bal}) on ${memberRaw} (${type})`);
        }
        if (tenure && Number(tenure) < 0) {
          anomalies.push(`${s.file_name} (${shName} Row ${i + 1}): Negative tenure (${tenure}), Start=${startDt}, End=${endDt} on ${memberRaw}`);
        }
        const sig = `${mKey}|${type}|${sanct}|${bal}|${emi}`;
        seenSig.set(sig, (seenSig.get(sig) || 0) + 1);

        const loanCat = classifyCamTradelineCategory(type).toUpperCase();
        const dur = computeLoanRunningDuration(startDt);
        tradelineDetails.push(
          `| ${borrower} | ${memberRaw} | ${type} (${loanCat}) | ${sanct || '0'} | ${bal || '0'} | ${emi || '0'} | ${dur.display} | ${tenure || '—'} | ${s.file_name} (${shName} R${i + 1}) |`
        );
      }
    }

    for (const [sig, cnt] of seenSig.entries()) {
      if (cnt > 1 && !/\|0\|0\|0$/.test(sig)) {
        anomalies.push(`${s.file_name}: ${cnt} identical tradeline rows (${sig})`);
      }
    }
    if (creditCardCount > 0 && summarySecuredCount >= creditCardCount) {
      anomalies.push(`${s.file_name}: ${creditCardCount} Credit Card(s) counted under [Secured] (${summarySecuredCount}) in CAM summary block`);
    }
    if (income.includes('-')) {
      anomalies.push(`${s.file_name}: Income recorded as string range ("${income}") rather than fixed number`);
    }
    if (rowEmiSum === 0 && summaryTotalRow.includes('EMI=') && !summaryTotalRow.endsWith('EMI=0')) {
      anomalies.push(`${s.file_name}: Individual tradeline EMIs are 0 while TOTAL EMI is non-zero (${summaryTotalRow})`);
    }

    const autoFlag = parsed.carRefinanceCandidate
      ? ` [Car/Auto Loan Active (${parsed.distinctActiveLenderCount} lenders) — Explore Car Refinance]`
      : '';
    borrowerRows.push(
      `| ${borrower} | ${degree} | ${parsed.employmentType} | ${income} | ${parsed.cashDisplay} | ${parsed.nonCashDisplay} | ${cibil} | ${parsed.nonCashFoirDisplay} (CAM: ${foir}) | ${loggedIn} | ${elig} | ${summaryTotalRow || '—'}${autoFlag} | ${s.file_name} |`
    );
  }

  const camEntityRows = Array.from(camAgg.entries())
    .sort((a, b) => b[1].borrowers.size - a[1].borrowers.size || b[1].accounts - a[1].accounts)
    .map(([name, v]) => {
      return `| ${name} | ${v.borrowers.size} | ${v.accounts} | ${Array.from(v.categories).join(', ')} | ${formatInr(v.totalSanction)} | ${formatInr(v.totalBal)} | ${formatInr(v.totalEmi)} |`;
    });

  return [
    `### VERIFIED CAM BORROWER & LIABILITY ANALYTICS (${camSources.length} borrower CAM workbooks; ${tradelineDetails.length} tradelines across ${camAgg.size} canonical lenders)`,
    'Note: Active running loans and all their details are strictly in the right-side `MEMBER NAME` tradelines section (NOT `LOGGED IN`—`LOGGED IN` only means target bank(s) where F2 is trying to apply, NOT an existing loan). Tradeline appearances represent existing customer liabilities on CIBIL/CAM reports, NOT confirmed F2 Fintech lending partnerships. Exclusively for Professional Loans, Cash Income is EXCLUDED, FOIR is calculated strictly on Income (Other Than Cash), and eligibility must verify the customer’s qualifying professional degree against each lender’s policy; for all other loan categories, follow their respective income assessment policies.',
    '',
    `#### CAM Borrower Summary (${camSources.length} Workbooks)`,
    '| Borrower | Degree | Employment | CAM Total Income (₹/mo) | Cash Income (Excluded) | Income (Other Than Cash) | CIBIL | Non-Cash FOIR (vs CAM FOIR) | Logged In (Applying At — Not Active Loan) | Case Eligibility | Tradeline Summary | Source CAM |',
    '|---|---|---|---:|---:|---:|---:|---|---|---|---|---|',
    ...borrowerRows,
    '',
    '#### Deduplicated CAM Liability Lender Aggregation (Canonical Entities)',
    '| Canonical Lender / Credit Issuer | Unique Borrowers | Accounts | Loan Categories | Total Sanctioned (₹) | Total Current Balance (₹) | Total Monthly EMI (₹) |',
    '|---|---:|---:|---|---:|---:|---:|',
    ...camEntityRows,
    ...(compact
      ? []
      : [
          '',
          '#### Complete CAM Customer Liability Table (All Individual Tradeline Rows)',
          '| Borrower | Lender (As Written) | Category (Sec/Unsec) | Sanction (₹) | Current Bal (₹) | EMI (₹) | Running Duration (12-Mo Top-Up Check) | Sanctioned Tenure | Source Reference |',
          '|---|---|---|---:|---:|---:|---|---|---|',
          ...tradelineDetails,
        ]),
    '',
    '#### CAM Data Quality & Anomaly Flags',
    ...Array.from(new Set(anomalies)).slice(0, 30).map((a) => `- ${a}`),
  ].join('\n');
}

function normalizeMisLoanType(rawType: string): string {
  const t = rawType.trim().toUpperCase();
  if (!t) return 'UNSPECIFIED';
  if (t === 'PERSONAL LOAN' || t === 'PL') return 'PL';
  if (t === 'BUSINESS LOAN' || t === 'BL') return 'BL';
  if (t === 'TERM LOAN' || t === 'TL') return 'TL';
  if (/^TOP[\s-]*UP$/.test(t) || t === 'BL-TOP UP') return 'TOP-UP';
  if (t === 'SAL OD' || t === 'OD') return 'OD';
  if (t === 'DOD') return 'DOD';
  if (t === 'BT') return 'BT';
  if (t === 'EDUCATION LOAN' || t === 'EDU') return 'EDU';
  return t;
}

function formatCibilRange(scores: number[], ntcCount = 0): string {
  const valid = scores.filter((n) => n >= 300 && n <= 900);
  if (!valid.length) return ntcCount > 0 ? `0/-1 only (${ntcCount})` : '—';
  const min = Math.min(...valid);
  const max = Math.max(...valid);
  const sorted = [...valid].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const base = min === max ? `${min}` : `${min}–${max} (med ${med})`;
  return ntcCount > 0 ? `${base}; +${ntcCount}x NTC(0/-1)` : base;
}

function matchesTargetLender(canonLender: string, targetLenders: string[]): boolean {
  if (!targetLenders.length) return true;
  const canonLower = canonLender.toLowerCase();
  return targetLenders.some((tl) => {
    const tlLower = tl.toLowerCase();
    // Keep Bajaj Finance and Bajaj Markets strictly separate
    if (canonLower.includes('bajaj market') && tlLower.includes('bajaj finance')) return false;
    if (canonLower.includes('bajaj finance') && tlLower.includes('bajaj market')) return false;
    if (canonLower.includes('axis finance') && tlLower === 'axis bank') return false;
    if (canonLower === 'axis bank' && tlLower === 'axis finance') return false;

    const spec = LENDER_SPECS.find((s) => s.label.toLowerCase() === tlLower);
    const aliases = spec ? spec.aliases : [tlLower];
    return aliases.some((a) => canonLower.includes(a));
  });
}

export function buildLenderGapFillFromMisAndCam(
  allSources: SourceInfo[],
  targetLenders: string[] = []
): string {
  const misSources = sortSourcesByCategory(
    allSources.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'mis')
  );
  const camSources = sortSourcesByCategory(
    allSources.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'cam')
  );
  if (!misSources.length && !camSources.length) return '';

  const pairAgg = new Map<
    string,
    {
      lender: string;
      loanType: string;
      categories: Set<string>;
      apps: number;
      disbApp: number;
      rej: number;
      disbCibils: number[];
      disbNtc: number;
      rejCibils: number[];
      disbAmts: number[];
      rejDrivers: Record<string, number>;
    }
  >();

  for (const s of misSources) {
    const sheets = readWorkbookCached(s.file_path);
    if (!sheets?.length) continue;
    const rows = sheets[0].rows;
    const hdr = (rows[0] || []).map((h) => norm(h).toUpperCase());
    const idxLender = hdr.findIndex((h) => h === 'LENDER');
    const idxStatus = hdr.findIndex((h) => h === 'STATUS');
    const idxType = hdr.findIndex((h) => h === 'LOAN TYPE');
    const idxCat = hdr.findIndex((h) => h === 'LOAN CATEGORY');
    const idxCibil = hdr.findIndex((h) => h.includes('CIBIL'));
    const idxNet = hdr.findIndex((h) => h === 'NET LOAN AMOUNT');
    const idxLoan = hdr.findIndex((h) => h === 'LOAN AMOUNT');
    const idxCre = hdr.findIndex((h) => h === 'CREDIT REMARKS' || h === 'CREDIT REMARK');
    const idxOps = hdr.findIndex((h) => h === 'OPS REMARKS');

    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || !row.some((c) => norm(c) !== '')) continue;
      const rawLender = idxLender >= 0 ? norm(row[idxLender]).toUpperCase() : '';
      if (!rawLender) continue;
      const canonLender = MIS_CANON_MAP[rawLender] || rawLender;
      if (!matchesTargetLender(canonLender, targetLenders)) continue;

      const loanType = normalizeMisLoanType(idxType >= 0 ? norm(row[idxType]) : '');
      const status = idxStatus >= 0 ? norm(row[idxStatus]).toUpperCase() : '';
      const cat = idxCat >= 0 ? norm(row[idxCat]).toUpperCase() : '';
      const cibilNum = Number((idxCibil >= 0 ? norm(row[idxCibil]) : '').replace(/[^0-9-]/g, ''));
      const netAmt = Number((idxNet >= 0 ? norm(row[idxNet]) : '').replace(/[₹,\s]/g, ''));
      const loanAmt = Number((idxLoan >= 0 ? norm(row[idxLoan]) : '').replace(/[₹,\s]/g, ''));
      const chosenAmt = Number.isFinite(loanAmt) && loanAmt > 1000 ? loanAmt : netAmt;

      const key = `${canonLender}||${loanType}`;
      let agg = pairAgg.get(key);
      if (!agg) {
        agg = {
          lender: canonLender,
          loanType,
          categories: new Set(),
          apps: 0,
          disbApp: 0,
          rej: 0,
          disbCibils: [],
          disbNtc: 0,
          rejCibils: [],
          disbAmts: [],
          rejDrivers: {},
        };
        pairAgg.set(key, agg);
      }

      agg.apps++;
      if (cat) agg.categories.add(cat);

      if (status === 'DISBURSED' || status === 'APPROVED') {
        agg.disbApp++;
        if (Number.isFinite(cibilNum)) {
          if (cibilNum >= 300 && cibilNum <= 900) agg.disbCibils.push(cibilNum);
          else if (cibilNum === 0 || cibilNum === -1) agg.disbNtc++;
        }
        if (Number.isFinite(chosenAmt) && chosenAmt >= 10_000) {
          agg.disbAmts.push(chosenAmt);
        }
      } else if (status === 'REJECTED') {
        agg.rej++;
        if (Number.isFinite(cibilNum) && cibilNum >= 300 && cibilNum <= 900) {
          agg.rejCibils.push(cibilNum);
        }
        bucketRejectionReason(`${idxCre >= 0 ? norm(row[idxCre]) : ''} ${idxOps >= 0 ? norm(row[idxOps]) : ''}`, agg.rejDrivers);
      }
    }
  }

  // Also check CAM reports (matched by Lender in LOGGED IN or Tradelines + Loan Category)
  const camMatches = new Map<
    string,
    { lender: string; category: string; count: number; cibils: number[]; sanctions: number[] }
  >();
  for (const s of camSources) {
    const sheets = readWorkbookCached(s.file_path);
    if (!sheets?.length) continue;
    const rows = sheets[0].rows;
    let cibilVal = NaN;
    let loggedIn = '';
    for (let i = 0; i < Math.min(rows.length, 65); i++) {
      const k = norm(rows[i]?.[0]).toUpperCase();
      if (k.startsWith('CIBIL SCORE')) cibilVal = Number(norm(rows[i]?.[1]).replace(/[^0-9-]/g, ''));
      if (k.startsWith('LOGGED IN')) loggedIn = norm(rows[i]?.[1]);
    }
    if (loggedIn && !/^nil|no|na|-$/i.test(loggedIn)) {
      const canonLogged = MIS_CANON_MAP[loggedIn.toUpperCase()] || CAM_CANON_MAP[loggedIn.toUpperCase()] || loggedIn;
      if (matchesTargetLender(canonLogged, targetLenders)) {
        const key = `${canonLogged}||CAM Logged-In`;
        const entry = camMatches.get(key) || { lender: canonLogged, category: 'CAM Logged-In', count: 0, cibils: [], sanctions: [] };
        entry.count++;
        if (Number.isFinite(cibilVal) && cibilVal >= 300 && cibilVal <= 900) entry.cibils.push(cibilVal);
        camMatches.set(key, entry);
      }
    }
    let hdrRow = -1;
    let colOwner = -1, colType = -1, colMember = -1, colSanct = -1;
    for (let i = 0; i < Math.min(rows.length, 10); i++) {
      const r = (rows[i] || []).map((c) => norm(c).toUpperCase());
      const idxM = r.findIndex((c) => c === 'MEMBER NAME');
      if (idxM >= 0) {
        hdrRow = i;
        colOwner = r.findIndex((c) => c === 'OWNERSHIP');
        colType = r.findIndex((c) => c === 'TRADELINES');
        colMember = idxM;
        colSanct = r.findIndex((c) => c.includes('SANCTION'));
        break;
      }
    }
    if (hdrRow >= 0) {
      for (let i = hdrRow + 1; i < Math.min(rows.length, 55); i++) {
        const r = rows[i] || [];
        const ownerU = norm(r[colOwner]).toUpperCase();
        if (ownerU === 'TOTAL' || ownerU === 'SECURED') continue;
        if (ownerU === 'UNSECURED') break;
        const memberRaw = norm(r[colMember]);
        const loanCat = norm(r[colType]) || 'Loan';
        if (!memberRaw) continue;
        const canonCam = CAM_CANON_MAP[memberRaw.toUpperCase()] || memberRaw;
        if (!matchesTargetLender(canonCam, targetLenders)) continue;
        const sanct = Number(norm(r[colSanct]).replace(/[₹,\s]/g, ''));
        const key = `${canonCam}||${loanCat}`;
        const entry = camMatches.get(key) || { lender: canonCam, category: loanCat, count: 0, cibils: [], sanctions: [] };
        entry.count++;
        if (Number.isFinite(cibilVal) && cibilVal >= 300 && cibilVal <= 900) entry.cibils.push(cibilVal);
        if (Number.isFinite(sanct) && sanct >= 10_000) entry.sanctions.push(sanct);
        camMatches.set(key, entry);
      }
    }
  }

  const misRows = Array.from(pairAgg.values())
    .sort((a, b) => b.apps - a.apps)
    .slice(0, targetLenders.length > 0 ? 40 : 28)
    .map((v) => {
      const amtStr = v.disbAmts.length
        ? `${formatCompactInr(Math.min(...v.disbAmts))} – ${formatCompactInr(Math.max(...v.disbAmts))}`
        : '—';
      const topRej = Object.entries(v.rejDrivers)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 2)
        .map(([k, c]) => `${k} (${c})`)
        .join('; ') || '—';
      return `| ${v.lender} | ${v.loanType} | ${Array.from(v.categories).join(', ') || '—'} | ${v.apps} (${v.disbApp} Disb/App, ${v.rej} Rej) | ${formatCibilRange(v.disbCibils, v.disbNtc)} | ${formatCibilRange(v.rejCibils)} | ${amtStr} | ${topRej} |`;
    });

  const camRows = Array.from(camMatches.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, targetLenders.length > 0 ? 25 : 15)
    .map((v) => {
      const sancStr = v.sanctions.length
        ? `${formatCompactInr(Math.min(...v.sanctions))} – ${formatCompactInr(Math.max(...v.sanctions))}`
        : '—';
      return `| ${v.lender} | ${v.category} | ${v.count} | ${formatCibilRange(v.cibils)} | ${sancStr} |`;
    });

  if (!misRows.length && !camRows.length) return '';

  const out: string[] = [
    '## TIER 2 — SECONDARY OBSERVATIONAL DATA FROM MIS & CAM (Matched by Lender & Loan Type — NOT Official Policy)',
    'NOTE: Use these MIS/CAM benchmarks ONLY AFTER generating the Official Policy section, and ONLY to explain fields missing (`Not mentioned in policy`) for the SAME Lender and Loan Type. Always state explicitly that these figures come from historical MIS/CAM observations and NOT from the lender\'s official policy document.',
  ];
  if (misRows.length > 0) {
    out.push(
      '',
      '#### Observed MIS Benchmarks by Lender & Loan Type (Not Official Policy)',
      '| Canonical Lender | Loan Type | Categories Seen | Apps (Disb/App, Rej) | Disbursed/Approved CIBIL Observed | Rejected CIBIL Observed | Disb/App Ticket Range Observed | Top Observed Rejection Drivers |',
      '|---|---|---|---:|---|---|---|---|',
      ...misRows
    );
  }
  if (camRows.length > 0) {
    out.push(
      '',
      '#### Observed CAM Liability / Logged-In Benchmarks by Lender & Category (Not Official Policy)',
      '*(Note: `CAM Logged-In` = target bank where application was submitted, NOT an existing active loan; active customer loans are only from the right-side `MEMBER NAME` tradelines section.)*',
      '| Canonical Lender | CAM Loan Category | Occurrences | Borrower CIBIL Observed | Sanction Amount Observed |',
      '|---|---|---:|---|---|',
      ...camRows
    );
  }
  return out.join('\n');
}

export function buildVerifiedAnalyticsContext(
  routedIds: string[],
  byId: Map<string, SourceInfo>,
  analysis?: PromptAnalysis,
  allSourcesForGapFill?: SourceInfo[],
  attachedCamSources?: Array<{ file_name: string; file_path: string }>
): string {
  const routedSources = sortSourcesByCategory(
    routedIds.map((id) => byId.get(id)).filter((s): s is SourceInfo => Boolean(s))
  );
  if (!routedSources.length && !(attachedCamSources && attachedCamSources.length > 0)) return '';

  const policySources = routedSources.filter((s) => {
    const cat: SourceCategory = s.category ?? classifySourceCategory(s.file_name);
    return (cat === 'policy' || cat === 'other') && !isInterestRateSource(s);
  });
  const avgRateSources = sortSourcesByCategory(
    Array.from(
      new Map(
        [...routedSources, ...(allSourcesForGapFill || [])]
          .filter((s) => isInterestRateSource(s))
          .map((s) => [s.source_id, s])
      ).values()
    )
  );
  const misSources = routedSources.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'mis');
  const camSources = routedSources.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'cam');

  const parts: string[] = [];
  const scope = analysis?.scopeRecommendation || 'both';
  const isProfessionalLoan = analysis?.loanType === 'Professional Loan';

  if (attachedCamSources && attachedCamSources.length > 0) {
    const attachedBlock = buildAttachedCamProfessionalExtract(attachedCamSources, isProfessionalLoan);
    if (attachedBlock) parts.push(attachedBlock);
  }

  // Pre-computed Ground-Truth Policy vs. Average Interest Rate Table (prevents ROI fabrication & guarantees fallback usage)
  if ((policySources.length > 0 || avgRateSources.length > 0) && (scope === 'policy' || scope === 'policy_cam' || scope === 'both')) {
    const rateSummaryBlock = buildVerifiedEffectiveRateTable(policySources, avgRateSources, analysis?.loanType);
    if (rateSummaryBlock) parts.push(rateSummaryBlock);
  }

  // Tier 1 (Primary Authority): Always include deterministic Policy rules FIRST (filtered by requested Loan Type when specified)
  if (policySources.length > 0 && (scope === 'policy' || scope === 'policy_cam' || scope === 'both')) {
    const reqLoanType = analysis?.loanType;
    if (reqLoanType && reqLoanType !== 'All Loan Types') {
      const matchingPolicies = policySources.filter((s) => doesPolicyCoverLoanType(s, reqLoanType));
      const otherPolicies = policySources.filter((s) => !doesPolicyCoverLoanType(s, reqLoanType));
      const polText = matchingPolicies.length > 0 ? buildPolicyCheckerExtract(matchingPolicies) : '';
      const otherSummary = otherPolicies
        .map((s) => `${s.file_name} (${classifyPolicyLoanTypes(s).join('/') || 'Other'})`)
        .join(', ');
      parts.push(
        [
          `## TIER 1 — AUTHORITATIVE LENDER POLICIES FOR LOAN TYPE: "${reqLoanType}"`,
          `- Matching Policy Workbooks (${matchingPolicies.length}): ${matchingPolicies.map((s) => s.file_name).join(', ') || 'NONE currently uploaded for ' + reqLoanType}`,
          otherPolicies.length > 0
            ? `- Other-Type Policy Workbooks Excluded from "${reqLoanType}" Eligibility (${otherPolicies.length}): ${otherSummary}. NOTE: Do NOT apply those Professional/other loan rules to a "${reqLoanType}" request—state clearly that no "${reqLoanType}" policy is uploaded yet for those lenders.`
            : '',
          polText,
        ]
          .filter(Boolean)
          .join('\n')
      );
    } else {
      const polText = buildPolicyCheckerExtract(policySources);
      if (polText) parts.push(`## TIER 1 — AUTHORITATIVE LENDER POLICIES (Primary Eligibility & Decision Authority)\n${polText}`);
    }
  }

  // Tier 1B (Secondary Interest Rate Reference): Policy ROI is always primary; Average Bank Interest Rates fills missing policy ROIs & lists loan types dealt in
  const compactMode =
    (analysis?.intent === 'eligibility_match' || analysis?.intent === 'document_audit') &&
    (!analysis?.months || analysis.months.length === 0);
  if (avgRateSources.length > 0 && (scope === 'policy' || scope === 'policy_cam' || scope === 'both')) {
    const avgRatesText = buildAverageRatesExtract(avgRateSources, analysis?.lenders || [], analysis?.loanType, compactMode);
    if (avgRatesText) parts.push(avgRatesText);
  }
  // Tier 2 (Secondary Operational Context): MIS & CAM never override published Policy rules, and are included when evaluating lender probabilities
  const includeMisForProbability =
    scope === 'mis' ||
    scope === 'both' ||
    analysis?.intent === 'eligibility_match' ||
    analysis?.intent === 'document_audit';
  const effectiveMisSources =
    misSources.length > 0
      ? misSources
      : includeMisForProbability && allSourcesForGapFill
      ? sortSourcesByCategory(allSourcesForGapFill.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'mis'))
      : [];
  if (effectiveMisSources.length > 0 && includeMisForProbability) {
    const misText = buildMisAnalyticsExtract(effectiveMisSources, compactMode);
    if (misText) parts.push(`## TIER 2 — OPERATIONAL MIS CONTEXT (Historical Approval/Rejection Patterns Only — Never Override Tier 1 Policies)\n${misText}`);
  }
  if (camSources.length > 0 && (scope === 'cam' || scope === 'policy_cam' || scope === 'both')) {
    const camText = buildCamAnalyticsExtract(camSources, compactMode);
    if (camText) parts.push(`## TIER 2 — CAM BORROWER RECORDS (Extract Objective Financial Facts Only — Do Not Bias Recommendations on Existing CAM Remarks or Logged-In Lender)\n${camText}`);
  }

  // Tier 2 Gap-Fill (matched strictly by Lender + Loan Type for missing policy fields)
  if ((scope === 'policy' || scope === 'policy_cam' || scope === 'both' || includeMisForProbability) && allSourcesForGapFill && allSourcesForGapFill.length > 0) {
    const gapText = buildLenderGapFillFromMisAndCam(allSourcesForGapFill, analysis?.lenders || []);
    if (gapText) parts.push(gapText);
  }

  return parts.join('\n\n');
}

export const PARTNER_DEFS: Array<{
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

function formatNormalizedRate(raw: string): { display: string; nums: number[] } {
  const s = norm(raw).replace(/\s+/g, ' ');
  if (!s || /^(-+|n\/?a|nil|none|not\s+(?:available|mentioned|applicable))$/i.test(s)) {
    return { display: '', nums: [] };
  }
  const normalized = s.replace(/\s*[–—-]\s*/g, ' – ');
  const nums: number[] = [];
  const numMatches = normalized.match(/\d+(?:\.\d+)?/g) || [];
  for (const m of numMatches) {
    let val = Number(m);
    if (!Number.isFinite(val)) continue;
    // Handle decimal fraction in spreadsheets without '%' formatting (e.g. 0.125 -> 12.5)
    if (!normalized.includes('%') && val > 0 && val < 0.8) {
      val = Number((val * 100).toFixed(2));
    }
    if (val >= 1 && val <= 60) nums.push(val);
  }

  if (normalized.includes('%')) {
    if (/p\.?\s*a\.?/i.test(normalized)) {
      return { display: normalized, nums };
    }
    if (/^(?:from|starting|approx\.?|~)?\s*\d+(?:\.\d+)?\s*(?:%|%?\s*–\s*\d+(?:\.\d+)?\s*%)(?:\s*onwards)?$/i.test(normalized)) {
      return { display: `${normalized} p.a.`, nums };
    }
    return { display: normalized, nums };
  }

  // Plain numbers or ranges like "12.5" or "11 – 14"
  if (/^\d+(?:\.\d+)?(?:\s*–\s*\d+(?:\.\d+)?)?$/.test(normalized) && nums.length > 0) {
    if (nums.length >= 2) {
      return { display: `${nums[0]}% – ${nums[1]}% p.a.`, nums };
    }
    return { display: `${nums[0]}% p.a.`, nums };
  }

  return { display: normalized, nums };
}

export function matchPartnerDefForBank(bankName: string): (typeof PARTNER_DEFS)[number] | null {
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

export interface AvgBankRateRow {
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

export function parseAverageRatesSources(avgRateSources: SourceInfo[]): {
  rows: AvgBankRateRow[];
  rawFallbackLines: string[];
  matrixSummaryLines: string[];
} {
  const parsed: AvgBankRateRow[] = [];
  const rawFallbackLines: string[] = [];
  const matrixSummaryLines: string[] = [];

  for (const s of avgRateSources) {
    const sheets = readWorkbookCached(s.file_path);
    if (!sheets?.length) continue;

    for (const sh of sheets) {
      const sheetRows = sh.rows || [];
      let headerIdx = -1;
      let idxBank = -1;
      let idxRate = -1;
      let idxType = -1;
      let matrixTypeCols: Array<{ idx: number; label: string }> = [];

      for (let i = 0; i < Math.min(sheetRows.length, 10); i++) {
        const row = (sheetRows[i] || []).map((c) => norm(c));
        const nonEmptyCount = row.filter(Boolean).length;
        if (nonEmptyCount < 2) continue;

        const b = row.findIndex((h) =>
          /\b(banks?(?:\s*name)?|lenders?(?:\s*name)?|name\s*of\s*bank|nbfcs?|institutions?|institutes?|financiers?|partners?)\b/i.test(
            h
          )
        );
        const rCol = row.findIndex((h) =>
          /\b(avg\.?\s*(?:bank\s*)?(?:interest|rate|roi)|average\s*(?:bank\s*)?(?:interest|rate|roi)|interest\s*rate|rate\s*of\s*interest|min\s*roi|roi|interest)\b/i.test(
            h
          )
        );
        const tCol = row.findIndex((h) =>
          /\b(loan\s*types?|types?\s*of\s*loans?|product(?:\s*type)?|loan\s*category|deals?\s*in|segment|scheme|category)\b/i.test(
            h
          )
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
              parsed.push({
                sourceFile: s.file_name,
                sheetName: sh.name,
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
              const notOffered = missingLoans.length > 0 ? ` | Not listed in matrix: ${missingLoans.join(', ')}` : '';
              matrixSummaryLines.push(
                `- **${canonicalBank}** (${bankRaw}): Deals in ${activeLoans.join('; ')}${notOffered} *(Row ${r + 1})*`
              );
            }
          } else {
            const rawRate = idxRate >= 0 ? norm(row[idxRate]) : '';
            const rateRes = formatNormalizedRate(rawRate);
            const loanType = idxType >= 0 ? norm(row[idxType]) || 'All Listed Loans' : 'General / Specified Loans';
            const extraParts: string[] = [];
            for (let c = 0; c < row.length; c++) {
              if (c === idxBank || c === idxRate || c === idxType) continue;
              const val = norm(row[c]);
              if (val) {
                const hdrLabel = headers[c] ? `${headers[c]}: ` : '';
                extraParts.push(`${hdrLabel}${val}`);
              }
            }
            if (!rateRes.display && !loanType && extraParts.length === 0) continue;
            parsed.push({
              sourceFile: s.file_name,
              sheetName: sh.name,
              rowNumber: r + 1,
              bankRaw,
              partnerId,
              canonicalBank,
              loanType,
              rateDisplay: rateRes.display || rawRate || 'Not specified',
              nums: rateRes.nums,
              extraNotes: extraParts.join(' | '),
            });
          }
        }
      } else {
        // Generic fallback dump if header names don't match standard columns
        for (let r = 0; r < sheetRows.length; r++) {
          const cells = (sheetRows[r] || []).map((c) => norm(c)).filter(Boolean);
          if (cells.length >= 2) {
            rawFallbackLines.push(`${s.file_name} | ${sh.name} | Row ${r + 1}: ${cells.join(' | ')}`);
          }
        }
      }
    }
  }

  return { rows: parsed, rawFallbackLines, matrixSummaryLines };
}

export function buildAverageRatesExtract(
  avgRateSources: SourceInfo[],
  targetLenders: string[] = [],
  requestedLoanType?: string,
  compact = false
): string {
  if (!avgRateSources.length) return '';
  const { rows, rawFallbackLines, matrixSummaryLines } = parseAverageRatesSources(avgRateSources);
  if (!rows.length && !rawFallbackLines.length) return '';

  const filteredOrPrioritized = [...rows].sort((a, b) => {
    const aMatch = matchesTargetLender(a.canonicalBank, targetLenders) || matchesTargetLender(a.bankRaw, targetLenders) ? 0 : 1;
    const bMatch = matchesTargetLender(b.canonicalBank, targetLenders) || matchesTargetLender(b.bankRaw, targetLenders) ? 0 : 1;
    if (aMatch !== bMatch) return aMatch - bMatch;
    if (requestedLoanType && requestedLoanType !== 'All Loan Types') {
      const reqTok = requestedLoanType.toLowerCase().replace(/\s*loan\b/i, '').trim();
      const aLoan = a.loanType.toLowerCase().includes(reqTok) ? 0 : 1;
      const bLoan = b.loanType.toLowerCase().includes(reqTok) ? 0 : 1;
      if (aLoan !== bLoan) return aLoan - bLoan;
    }
    return a.canonicalBank.localeCompare(b.canonicalBank);
  });

  const lines: string[] = [
    `## INTEREST RATES — ONLY AUTHORIZED SOURCE (interest_rates file)`,
    `FILES: ${avgRateSources.map((s) => s.file_name).join(', ')} (${rows.length} rate row(s) extracted)`,
    `STRICT RULE: Interest rates / ROI MUST be fetched EXCLUSIVELY from this interest_rates file. NEVER show, quote, or mention interest rates or ROI from any policy workbook. If a lender or loan type is not listed here, write "Not available in interest_rates file".`,
  ];

  if (filteredOrPrioritized.length > 0) {
    lines.push('\n| Bank / Lender (As Listed) | Loan Types Dealt In | Average Interest Rate | Source |');
    lines.push('|---|---|---|---|');
    for (const r of filteredOrPrioritized) {
      const bankCol =
        r.canonicalBank.toLowerCase() !== r.bankRaw.toLowerCase()
          ? `${r.canonicalBank} (${r.bankRaw})`
          : r.canonicalBank;
      const extraCol = r.extraNotes ? ` — ${r.extraNotes}` : '';
      lines.push(
        `| ${bankCol} | ${r.loanType}${extraCol} | ${r.rateDisplay} | ${r.sourceFile} · ${r.sheetName} Row ${r.rowNumber} |`
      );
    }
  }

  if (!compact && matrixSummaryLines.length > 0) {
    lines.push('\nPer-Bank Loan Coverage & Average Rates Matrix Summary:');
    lines.push(...matrixSummaryLines);
  }

  if (rawFallbackLines.length > 0) {
    lines.push('\nAdditional Unstructured Rate Rows:');
    for (const line of rawFallbackLines.slice(0, 120)) {
      lines.push(`- ${line}`);
    }
  }

  return lines.join('\n');
}

export function isInterestRateSource(s: SourceInfo): boolean {
  const cat = s.category ?? classifySourceCategory(s.file_name);
  if (cat === 'avg_rates') return true;
  if (cat === 'mis' || cat === 'cam') return false;
  const lower = (s.file_name || '').toLowerCase();
  return /(interest|roi|\brates?\b)/i.test(lower) && !/(policy|policies|checker)/i.test(lower);
}

function extractDeterministicPolicyRoiLines(policyFiles: SourceInfo[]): string[] {
  const hits: string[] = [];
  for (const f of policyFiles) {
    const sheets = readWorkbookCached(f.file_path);
    if (!sheets?.length) continue;
    for (const sh of sheets) {
      for (let i = 0; i < sh.rows.length; i++) {
        const row = sh.rows[i] || [];
        const rightVal = norm(row[4]);
        const col1 = norm(row[1]);
        if (/^(PASS|FAIL|REVIEW|ELIGIBLE|INELIGIBLE)$/i.test(rightVal) || /^(PASS|FAIL|REVIEW)$/i.test(col1)) {
          continue;
        }
        const cells = row.map((c) => norm(c)).filter(Boolean);
        if (cells.length < 2) continue;
        const label = cells[0];
        const subLabel = label.split(/[–—-]/).slice(-1)[0]?.trim() || label;
        const value = cells.slice(1).join(', ');
        if (
          /\b(tenure|fee|fees|charge|charges|amc|insurance|foir|net profit|obligation|minimum income|gross receipts?|abb|turnaround)\b/i.test(
            subLabel
          ) &&
          !/rate\s*\/\s*tat/i.test(label)
        ) {
          continue;
        }
        if (
          /(?:\broi\b|\binterest\s*rate\b|\brates?\b|\bpricing\b)/i.test(label) &&
          (/\d/.test(value) || /p\.?\s*a\.?|%/i.test(value))
        ) {
          const cleanVal = value.replace(/\s*\[Remarks:[^\]]*\]/gi, '').replace(/\|/g, ', ').trim();
          hits.push(`${label.replace(/\|/g, '/')}: ${cleanVal}`);
        }
      }
    }
  }
  return Array.from(new Set(hits));
}

export function buildVerifiedEffectiveRateTable(
  policySources: SourceInfo[],
  avgRateSources: SourceInfo[],
  requestedLoanType?: string
): string {
  const entries = resolveEffectiveRateEntries(policySources, avgRateSources, requestedLoanType);
  if (!entries.length) return '';

  const lines: string[] = [
    `## VERIFIED INTEREST RATE TABLE (EXCLUSIVELY FROM interest_rates FILE — DO NOT USE POLICY ROI)`,
    `Loan Type Context: ${requestedLoanType || 'All Loan Types'} | ONLY Authorized Rate Source: ${avgRateSources.map((s) => s.file_name).join(', ') || 'None uploaded'}`,
    `RULE: NEVER display or quote interest rates from policy workbooks. Fetch EVERY Interest Rate / ROI strictly from the interest_rates file below. If a bank or loan type is missing from interest_rates, write "Not available in interest_rates file".`,
    '',
    '| Lender | Policy Workbook(s) | Avg Interest Rate File (Prof / Pers / Bus) | Interest Rate to Report |',
    '|---|---|---|---|',
  ];

  for (const e of entries) {
    lines.push(`| ${e.name} | ${e.fileCol} | ${e.avgSummary} | ${e.effectiveRate} |`);
  }

  return lines.join('\n');
}

export function buildVerifiedEffectiveRateQuickLines(
  policySources: SourceInfo[],
  avgRateSources: SourceInfo[],
  requestedLoanType?: string
): string {
  const entries = resolveEffectiveRateEntries(policySources, avgRateSources, requestedLoanType);
  if (!entries.length) return '';
  return entries
    .map((e) => `- **${e.name}**: ${e.effectiveRate}`)
    .join('\n');
}

function resolveEffectiveRateEntries(
  policySources: SourceInfo[],
  avgRateSources: SourceInfo[],
  requestedLoanType?: string
) {
  if (!policySources.length && !avgRateSources.length) return [];
  const avgMap = extractAverageRatesForPartners(avgRateSources);
  const req = (requestedLoanType || '').toLowerCase();
  const targetPart: PartnerLoanPartitionKey | 'all' =
    req.includes('personal')
      ? 'personal'
      : req.includes('business')
      ? 'business'
      : req && !req.includes('all')
      ? 'professional'
      : 'all';

  return PARTNER_DEFS.map((def) => {
    const allMatched = policySources.filter((s) => def.policyPattern.test(s.file_name));
    const matched =
      requestedLoanType && requestedLoanType !== 'All Loan Types'
        ? allMatched.filter((s) => doesPolicyCoverLoanType(s, requestedLoanType))
        : allMatched;

    const policyRoiText = 'Excluded — use interest_rates file only';
    const avgEntry = avgMap.get(def.id);
    const byType = avgEntry?.byLoanType || {};
    const avgSummary = avgEntry
      ? [
          byType.professional ? `Prof: ${byType.professional}` : null,
          byType.personal ? `Pers: ${byType.personal}` : null,
          byType.business ? `Bus: ${byType.business}` : null,
        ]
          .filter(Boolean)
          .join(', ') || avgEntry.displayRate
      : 'Not in interest_rates file';

    let effectiveRate: string;
    if (targetPart !== 'all') {
      const fallbackPartRate = byType[targetPart];
      if (fallbackPartRate) {
        effectiveRate = `${fallbackPartRate} *(from ${avgEntry?.sourceFile || 'interest_rates.xlsx'})*`;
      } else if (avgEntry) {
        effectiveRate = `Not listed for ${targetPart} in ${avgEntry.sourceFile} (sheet has ${avgSummary})`;
      } else {
        effectiveRate = 'Not available in interest_rates file';
      }
    } else if (avgEntry) {
      effectiveRate = `${avgSummary} *(from ${avgEntry.sourceFile})*`;
    } else {
      effectiveRate = 'Not available in interest_rates file';
    }

    const fileCol = matched.length > 0 ? matched.map((m) => m.file_name).join(', ') : allMatched.length > 0 ? `(No ${requestedLoanType} policy; uploaded: ${allMatched.map((m) => m.file_name).join(', ')})` : 'None';
    return { id: def.id, name: def.name, fileCol, policyRoiText, avgSummary, effectiveRate };
  });
}

export function extractAverageRatesForPartners(
  sources: SourceInfo[]
): Map<
  string,
  {
    displayRate: string;
    detailSummary: string;
    sourceFile: string;
    byLoanType: Partial<Record<PartnerLoanPartitionKey, string>>;
  }
> {
  const avgSources = sources.filter((s) => isInterestRateSource(s));
  const out = new Map<
    string,
    {
      displayRate: string;
      detailSummary: string;
      sourceFile: string;
      byLoanType: Partial<Record<PartnerLoanPartitionKey, string>>;
    }
  >();
  if (!avgSources.length) return out;

  const { rows } = parseAverageRatesSources(avgSources);
  const byPartner = new Map<string, AvgBankRateRow[]>();
  for (const r of rows) {
    if (!r.partnerId || !r.rateDisplay || r.rateDisplay === 'Not specified') continue;
    const list = byPartner.get(r.partnerId) || [];
    list.push(r);
    byPartner.set(r.partnerId, list);
  }

  for (const [partnerId, pRows] of byPartner.entries()) {
    const allNums = pRows.flatMap((r) => r.nums);
    const detailItems = pRows.map((r) => `${r.loanType}: ${r.rateDisplay}`);
    const detailSummary = Array.from(new Set(detailItems)).join(' · ');

    const byLoanType: Partial<Record<PartnerLoanPartitionKey, string>> = {};
    for (const r of pRows) {
      const lt = r.loanType.toLowerCase();
      if (/prof|doctor|sep/i.test(lt)) byLoanType.professional = byLoanType.professional || r.rateDisplay;
      else if (/pers|\bpl\b/i.test(lt)) byLoanType.personal = byLoanType.personal || r.rateDisplay;
      else if (/bus|senp|\bbl\b/i.test(lt)) byLoanType.business = byLoanType.business || r.rateDisplay;
    }

    // Prefer a short display string for the card pill
    let displayRate = pRows[0].rateDisplay;
    if (pRows.length === 1) {
      const shortLoan = pRows[0].loanType.replace(/\s*Loan$/i, '').trim();
      displayRate = `${pRows[0].rateDisplay} (${shortLoan})`;
    } else if (pRows.length > 1) {
      if (allNums.length > 0) {
        const minN = Math.min(...allNums);
        const maxN = Math.max(...allNums);
        displayRate = minN === maxN ? `${minN}% p.a.` : `${minN}% – ${maxN}% p.a.`;
      } else {
        const profRow = pRows.find((r) => /prof|doctor|sep/i.test(r.loanType));
        displayRate = profRow ? profRow.rateDisplay : pRows[0].rateDisplay;
      }
    }

    out.set(partnerId, {
      displayRate,
      detailSummary,
      sourceFile: Array.from(new Set(pRows.map((r) => r.sourceFile))).join(' + '),
      byLoanType,
    });
  }

  return out;
}

function formatCompactInr(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '₹0';
  if (amount >= 1e7) return `₹${(amount / 1e7).toFixed(2)} Cr`;
  if (amount >= 1e5) return `₹${(amount / 1e5).toFixed(2)} L`;
  return formatInr(amount);
}

export function computeLivePartnersFromKb(sources: SourceInfo[]): LivePartnerKbStats[] {
  const misSources = sources.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'mis');
  const policySources = sources.filter((s) => {
    const cat = s.category ?? classifySourceCategory(s.file_name);
    return cat === 'policy' || cat === 'other';
  });
  const camSources = sources.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'cam');

  const misMap = new Map<string, { apps: number; disb: number; disbNet: number; months: Set<string> }>();
  for (const s of misSources) {
    const sheets = readWorkbookCached(s.file_path);
    if (!sheets?.length) continue;
    const rows = sheets[0].rows;
    const headers = (rows[0] || []).map((h) => norm(h).toUpperCase());
    const idxLender = headers.findIndex((h) => h === 'LENDER');
    const idxStatus = headers.findIndex((h) => h === 'STATUS');
    const idxNet = headers.findIndex((h) => h === 'NET LOAN AMOUNT');
    const monthName = s.file_name.replace(/\.xlsx?$/i, '');

    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || !row.some((c) => norm(c) !== '')) continue;
      const rawLender = idxLender >= 0 ? norm(row[idxLender]).toUpperCase() : '';
      if (!rawLender) continue;
      const canon = MIS_CANON_MAP[rawLender] || rawLender;
      const status = idxStatus >= 0 ? norm(row[idxStatus]).toUpperCase() : '';
      const rawNet = idxNet >= 0 ? norm(row[idxNet]) : '';
      const numNet = Number(rawNet.replace(/[₹,\s]/g, ''));

      let entry = misMap.get(canon);
      if (!entry) {
        entry = { apps: 0, disb: 0, disbNet: 0, months: new Set() };
        misMap.set(canon, entry);
      }
      entry.apps++;
      entry.months.add(monthName);
      if (status === 'DISBURSED') {
        entry.disb++;
        if (rawNet && Number.isFinite(numNet)) entry.disbNet += numNet;
      }
    }
  }

  const camMap = new Map<string, Set<string>>();
  for (const s of camSources) {
    const sheets = readWorkbookCached(s.file_path);
    if (!sheets?.length) continue;
    const rows = sheets[0].rows;
    let headerRow = -1;
    let colOwner = -1;
    let colMember = -1;
    for (let i = 0; i < Math.min(rows.length, 10); i++) {
      const r = (rows[i] || []).map((c) => norm(c).toUpperCase());
      const idxM = r.findIndex((c) => c === 'MEMBER NAME');
      if (idxM >= 0) {
        headerRow = i;
        colOwner = r.findIndex((c) => c === 'OWNERSHIP');
        colMember = idxM;
        break;
      }
    }
    if (headerRow < 0) continue;
    for (let i = headerRow + 1; i < Math.min(rows.length, 55); i++) {
      const r = rows[i] || [];
      const ownerU = norm(r[colOwner]).toUpperCase();
      if (ownerU === 'TOTAL' || ownerU === 'SECURED') continue;
      if (ownerU === 'UNSECURED') break;
      const memberRaw = norm(r[colMember]);
      if (!memberRaw) continue;
      const canon = CAM_CANON_MAP[memberRaw.toUpperCase()] || memberRaw;
      let borrowers = camMap.get(canon);
      if (!borrowers) {
        borrowers = new Set();
        camMap.set(canon, borrowers);
      }
      borrowers.add(s.source_id);
    }
  }

  const avgRateMap = extractAverageRatesForPartners(sources);

  return PARTNER_DEFS.map((def) => {
    let misApps = 0;
    let misDisbursed = 0;
    let disbNet = 0;
    const months = new Set<string>();
    const camBorrowers = new Set<string>();

    for (const cName of def.canonNames) {
      const m = misMap.get(cName);
      if (m) {
        misApps += m.apps;
        misDisbursed += m.disb;
        disbNet += m.disbNet;
        for (const mo of m.months) months.add(mo);
      }
      const cSet = camMap.get(cName);
      if (cSet) {
        for (const b of cSet) camBorrowers.add(b);
      }
    }

    const matchedPolicyFiles = policySources
      .filter((s) => def.policyPattern.test(s.file_name))
      .map((s) => s.file_name);
    const avgRate = avgRateMap.get(def.id);

    return {
      id: def.id,
      misApps,
      misDisbursed,
      misDisbursedNet: formatCompactInr(disbNet),
      misMonthsCount: months.size,
      matchedPolicyFiles,
      camAppearances: camBorrowers.size,
      hasKbEvidence: misApps > 0 || matchedPolicyFiles.length > 0,
      avgInterestRate: avgRate?.displayRate,
      avgInterestRateDetail: avgRate?.detailSummary,
      avgInterestRateSource: avgRate?.sourceFile,
      avgRatesByLoanType: avgRate?.byLoanType,
    };
  });
}
