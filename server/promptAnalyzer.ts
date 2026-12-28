import fs from 'fs';
import * as XLSX from 'xlsx';
import type { KnowledgeBaseData, SourceCategory, SourceInfo } from '../src/types.ts';
import { classifySourceCategory } from '../src/sourceCategory.ts';
import { isBankingPartnersPrompt } from '../src/bankingPartners.ts';
import { loadKb, resolveUploadFilePath, type EffectiveConfig } from './storage.ts';
import { askNvidiaText } from './nvidia.ts';
import * as assistant from './assistant.ts';

export type QueryIntent =
  | 'general_ai'
  | 'eligibility_match'
  | 'policy_lookup'
  | 'mis_analytics'
  | 'cross_mapping'
  | 'document_audit'
  | 'general_workbook';

export type SourceGroup = SourceCategory;

export interface ExtractedProfile {
  profession?: string;
  degree?: string;
  cibil?: string;
  vintageYears?: string;
  loanAmount?: string;
  incomeOrTurnover?: string;
  age?: string;
  cityOrState?: string;
  productType?: string;
}

export interface PromptAnalysis {
  intent: QueryIntent;
  standalone: string;
  lenders: string[];
  months: string[];
  pocs: string[];
  statuses: string[];
  loanType?: string;
  profile: ExtractedProfile;
  scopeRecommendation: 'policy' | 'mis' | 'cam' | 'policy_cam' | 'both';
  isOffTopic: boolean;
  offTopicReason?: string;
  searchQuery: string;
  summaryLabel: string;
  showPartnerCards: boolean;
}

export const LOAN_TYPE_OPTIONS: string[] = [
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

export function isInterestRateTableQuery(text: string): boolean {
  const q = (text || '').toLowerCase();
  if (!q) return false;
  const asksRate = /\b(interest\s*rates?|avg\.?\s*(?:bank\s*)?(?:interest|rates?|roi)|average\s*(?:bank\s*)?(?:interest|rates?|roi)|rate\s*of\s*interest|roi)\b/i.test(
    q
  );
  if (!asksRate) return false;
  // Do not bypass CAM / borrower eligibility loan-type checks if a borrower profile or CAM is being evaluated
  const hasCamOrBorrowerCue =
    /(?:^|[^a-z0-9])(cam|appraisal|cibil|vintage|turnover|income|abb|borrower|applicant|proceed|recommend|suggest|eligible|eligibility)\b/i.test(
      q
    );
  return !hasCamOrBorrowerCue;
}

export function extractLoanType(text: string): string | null {
  const raw = (text || '').trim();
  if (!raw) return null;
  for (const item of LOAN_TYPE_PATTERNS) {
    if (item.rx.test(raw)) return item.canonical;
  }
  return null;
}

export function detectCamHeaderLoanType(filePaths: string[]): string | null {
  for (const rawFp of filePaths) {
    const fp = resolveUploadFilePath(rawFp);
    if (!fp || !fs.existsSync(fp)) continue;
    try {
      // Use fs.readFileSync + XLSX.read because SheetJS ESM namespace omits XLSX.readFile under "type": "module"
      const wb = XLSX.read(fs.readFileSync(fp), { type: 'buffer', raw: false, sheetRows: 6 });
      const sh = wb.SheetNames[0];
      if (!sh) continue;
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[sh], { header: 1, defval: '' }) as unknown[][];
      const topText = rows
        .slice(0, 6)
        .flatMap((r) => (r || []).slice(0, 4).map((c) => String(c ?? '').trim()))
        .filter(Boolean)
        .join(' | ');
      const found = extractLoanType(topText);
      if (found) return found;
    } catch {
      // ignore non-Excel or unreadable files
    }
  }
  return null;
}

export function classifyPolicyLoanTypes(source: SourceInfo): string[] {
  const found = new Set<string>();
  const addFromText = (txt: string) => {
    for (const item of LOAN_TYPE_PATTERNS) {
      if (item.canonical !== 'All Loan Types' && item.rx.test(txt)) {
        found.add(item.canonical);
      }
    }
  };
  addFromText(source.file_name);

  const resolvedPath = resolveUploadFilePath(source.file_path, source.source_id, source.file_name);
  if (resolvedPath && fs.existsSync(resolvedPath) && /\.(xlsx?|csv)$/i.test(source.file_name)) {
    try {
      const wb = XLSX.read(fs.readFileSync(resolvedPath), { type: 'buffer', raw: false, sheetRows: 12 });
      const sh = wb.SheetNames[0];
      if (sh) {
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[sh], { header: 1, defval: '' }) as unknown[][];
        const preview = rows
          .slice(0, 12)
          .flatMap((r) => (r || []).map((c) => String(c ?? '').trim()))
          .filter(Boolean)
          .join(' | ');
        addFromText(preview);
      }
    } catch {
      // ignore
    }
  } else {
    const kb = loadKb(source.source_id);
    if (kb?.workbook_digest) addFromText(kb.workbook_digest.slice(0, 1500));
  }

  return Array.from(found);
}

export function doesPolicyCoverLoanType(source: SourceInfo, requestedLoanType: string): boolean {
  if (!requestedLoanType || requestedLoanType === 'All Loan Types') return true;
  const covered = classifyPolicyLoanTypes(source);
  if (covered.includes(requestedLoanType)) return true;
  // Doctor Loan is covered cleanly by Professional Loan policies for Doctors
  if (requestedLoanType === 'Doctor Loan' && covered.includes('Professional Loan')) return true;
  if (requestedLoanType === 'Professional Loan' && covered.includes('Doctor Loan')) return true;
  return false;
}

export function detectAvailablePolicyLoanTypes(sources: SourceInfo[]): Array<{ loanType: string; files: string[] }> {
  const policySources = sources.filter((s) => {
    const cat = s.category ?? classifySourceCategory(s.file_name);
    return cat === 'policy' || cat === 'other';
  });
  const byType = new Map<string, string[]>();
  for (const s of policySources) {
    const types = classifyPolicyLoanTypes(s);
    for (const t of types) {
      const arr = byType.get(t) || [];
      arr.push(s.file_name);
      byType.set(t, arr);
    }
  }
  return Array.from(byType.entries())
    .sort((a, b) => b[1].length - a[1].length)
    .map(([loanType, files]) => ({ loanType, files }));
}

export interface LenderSpec {
  id: string;
  label: string;
  aliases: string[];
}

export const LENDER_SPECS: LenderSpec[] = [
  { id: 'abfl', label: 'ABFL', aliases: ['abfl', 'abcl', 'aditya birla', 'aditya birla finance', 'aditya birla capital', 'adbirlacap'] },
  { id: 'axis', label: 'Axis Bank', aliases: ['axis bank', 'axis'] },
  { id: 'axis_finance', label: 'Axis Finance', aliases: ['axis finance'] },
  { id: 'bandhan', label: 'Bandhan Bank', aliases: ['bandhan', 'bandhan bank'] },
  { id: 'cholamandalam', label: 'Cholamandalam', aliases: ['cholamandalam', 'chola'] },
  { id: 'credit_saison', label: 'Credit Saison', aliases: ['credit saison', 'credit siason', 'creditsaison', 'saison', 'kisetsu'] },
  { id: 'godrej', label: 'Godrej', aliases: ['godrej', 'godrej capital'] },
  { id: 'hdfc', label: 'HDFC', aliases: ['hdfc', 'hdfc bank'] },
  { id: 'lt', label: 'L&T Finance', aliases: ['l&t', 'lnt', 'l and t', 'ltfs'] },
  { id: 'poonawalla', label: 'Poonawalla', aliases: ['poonawalla', 'poonawala', 'poonewala', 'poonafin', 'poona', 'poonawalla fincorp'] },
  { id: 'smfg', label: 'SMFG', aliases: ['smfg', 'fullerton', 'smfg india'] },
  { id: 'tata', label: 'Tata Capital', aliases: ['tata', 'tata capital', 'tcl'] },
  { id: 'bajaj_finance', label: 'Bajaj Finance', aliases: ['bajaj finance', 'bajaj fin', 'bajaj finserv', 'bajaj_finance', 'bajaj'] },
  { id: 'bajaj_market', label: 'Bajaj Markets', aliases: ['bajaj market', 'bajaj markets', 'bajaj_market'] },
  { id: 'icici', label: 'ICICI Bank', aliases: ['icici', 'icici bank', 'icici home'] },
  { id: 'kotak', label: 'Kotak', aliases: ['kotak', 'kotak mahindra'] },
  { id: 'idfc', label: 'IDFC First Bank', aliases: ['idfc', 'idfc first'] },
  { id: 'indusind', label: 'IndusInd Bank', aliases: ['indusind', 'induslnd'] },
  { id: 'sbi', label: 'SBI', aliases: ['sbi', 'state bank of india', 'sbi card', 'sbi cards'] },
  { id: 'rbl', label: 'RBL Bank', aliases: ['rbl', 'rbl bank'] },
  { id: 'federal', label: 'Federal Bank', aliases: ['federal bank'] },
  { id: 'yes_bank', label: 'Yes Bank', aliases: ['yes bank'] },
  { id: 'piramal', label: 'Piramal', aliases: ['piramal', 'piramalfin'] },
  { id: 'incred', label: 'InCred Finance', aliases: ['incred'] },
  { id: 'credila', label: 'Credila', aliases: ['credila'] },
  { id: 'finnable', label: 'Finnable', aliases: ['finnable'] },
  { id: 'maxemo', label: 'Maxemo Capital', aliases: ['maxemo'] },
  { id: 'krazybee', label: 'KrazyBee', aliases: ['krazybee', 'kreditbee'] },
  { id: 'propelld', label: 'Propelld', aliases: ['propelld', 'propelled'] },
  { id: 'clix', label: 'Clix Capital', aliases: ['clix'] },
  { id: 'protium', label: 'Protium', aliases: ['protium'] },
  { id: 'iifl', label: 'IIFL', aliases: ['iifl'] },
  { id: 'lendingkart', label: 'Lendingkart', aliases: ['lendingkart', 'lending kart'] },
];

const MONTH_ALIASES: Array<{ canonical: string; patterns: RegExp[] }> = [
  { canonical: 'JAN 2026', patterns: [/\bjan(?:uary)?\b/i] },
  { canonical: 'FEB 2026', patterns: [/\bfeb(?:ruary)?\b/i] },
  { canonical: 'MAR 2026', patterns: [/\bmar(?:ch)?\b/i] },
  { canonical: 'APR 2026', patterns: [/\bapr(?:il)?\b/i] },
  { canonical: 'MAY 2026', patterns: [/\bmay\b/i] },
  { canonical: 'JUNE 2026', patterns: [/\bjun(?:e)?\b/i] },
  { canonical: 'JULY 2026', patterns: [/\bjul(?:y)?\b/i] },
  { canonical: 'AUG 2026', patterns: [/\baug(?:ust)?\b/i] },
  { canonical: 'SEPT 2026', patterns: [/\bsep(?:t|tember)?\b/i] },
  { canonical: 'OCT 2026', patterns: [/\boct(?:ober)?\b/i] },
  { canonical: 'NOV 2026', patterns: [/\bnov(?:ember)?\b/i] },
  { canonical: 'DEC 2026', patterns: [/\bdec(?:ember)?\b/i] },
];

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractLenders(text: string): string[] {
  const lower = (text || '').toLowerCase();
  const found: string[] = [];
  for (const spec of LENDER_SPECS) {
    const matched = spec.aliases.some((alias) => {
      const rx = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(alias)}(?:$|[^a-z0-9])`, 'i');
      return rx.test(lower);
    });
    if (matched) found.push(spec.label);
  }
  return found;
}

export function extractMonths(text: string): string[] {
  const lower = (text || '').toLowerCase();
  const found: string[] = [];
  for (const m of MONTH_ALIASES) {
    if (m.patterns.some((rx) => rx.test(lower))) {
      found.push(m.canonical);
    }
  }
  if (/\bq1\b/i.test(lower)) {
    for (const m of ['JAN 2026', 'FEB 2026', 'MAR 2026']) if (!found.includes(m)) found.push(m);
  }
  if (/\bq2\b/i.test(lower)) {
    for (const m of ['APR 2026', 'MAY 2026', 'JUNE 2026']) if (!found.includes(m)) found.push(m);
  }
  if (/\bq3\b/i.test(lower)) {
    for (const m of ['JULY 2026', 'AUG 2026', 'SEPT 2026']) if (!found.includes(m)) found.push(m);
  }
  if (/\bq4\b/i.test(lower)) {
    for (const m of ['OCT 2026', 'NOV 2026']) if (!found.includes(m)) found.push(m);
  }
  return found;
}

export function extractBorrowerProfile(text: string): ExtractedProfile {
  const q = text || '';
  const profile: ExtractedProfile = {};

  const cibilMatch =
    q.match(/\bcibil(?:\s*score)?\s*(?:of|is|:|=|-)?\s*(\d{3}|-1|0)\b/i) ||
    q.match(/\b(\d{3})\s*cibil\b/i);
  if (cibilMatch) profile.cibil = cibilMatch[1];

  const degreeMatches = q.match(/\b(mbbs|md|ms|mds|bds|bams|bhms|dm|mch|dnb|ca|cs|cma|icwa|doctor|doctors|dentist|architect|engineer|chartered accountant|sep|senp|salaried)\b/gi);
  if (degreeMatches && degreeMatches.length > 0) {
    const uniq = Array.from(new Set(degreeMatches.map((d) => d.toUpperCase())));
    const profTerms = uniq.filter((x) => ['DOCTOR', 'DOCTORS', 'DENTIST', 'ARCHITECT', 'ENGINEER', 'CHARTERED ACCOUNTANT', 'SEP', 'SENP', 'SALARIED'].includes(x));
    const degTerms = uniq.filter((x) => !['DOCTOR', 'DOCTORS', 'DENTIST', 'ARCHITECT', 'ENGINEER', 'CHARTERED ACCOUNTANT', 'SEP', 'SENP', 'SALARIED'].includes(x));
    if (degTerms.length > 0) profile.degree = degTerms.join(', ');
    if (profTerms.length > 0) profile.profession = profTerms.join(', ');
  }

  const vintageMatch =
    q.match(/(\d+(?:\.\d+)?)\s*\+?\s*(?:yrs?|years?)\s*(?:of\s*)?(?:practice|exp|experience|vintage|business)/i) ||
    q.match(/(?:vintage|experience|practice)\s*(?:of|is|:|=)?\s*(\d+(?:\.\d+)?)\s*\+?\s*(?:yrs?|years?)/i);
  if (vintageMatch) profile.vintageYears = `${vintageMatch[1]} years`;

  const amtMatch = q.match(/(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(lakh|lakhs|lac|lacs|l|cr|crore|crores)\b(?:\s*(?:loan|requirement|ticket|amount))?/i);
  if (amtMatch) profile.loanAmount = `${amtMatch[1]} ${amtMatch[2]}`;

  const incomeMatch = q.match(/(?:turnover|income|itr|abb|gross\s*receipts?|salary)\s*(?:of|is|:|=)?\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(k|lakh|lakhs|lac|l|cr|crore|crores)?/i);
  if (incomeMatch) profile.incomeOrTurnover = `${incomeMatch[1]}${incomeMatch[2] ? ' ' + incomeMatch[2] : ''}`;

  const ageMatch = q.match(/\bage\s*(?:of|is|:|=)?\s*(\d{2})\b/i) || q.match(/\b(\d{2})\s*(?:yrs?|years?)\s*old\b/i);
  if (ageMatch) profile.age = ageMatch[1];

  const prodMatch = q.match(/\b(professional loan|business loan|personal loan|term loan|dod|dropline od|drop-line od|hybrid od|od|bt|balance transfer|lap|unsecured|secured)\b/gi);
  if (prodMatch) profile.productType = Array.from(new Set(prodMatch.map((p) => p.toUpperCase()))).join(', ');

  const cityMatch = q.match(/\b(delhi|ncr|delhi ncr|noida|gurgaon|gurugram|faridabad|ghaziabad|mumbai|pune|bangalore|bengaluru|chennai|hyderabad|kolkata|ahmedabad|jaipur|tier\s*[123])\b/i);
  if (cityMatch) profile.cityOrState = cityMatch[1];

  return profile;
}

export function classifySourceKind(fileName: string): SourceGroup {
  return classifySourceCategory(fileName);
}

export function hasDomainKeywords(text: string): boolean {
  const lower = (text || '').toLowerCase();
  if (extractLenders(lower).length > 0 || extractMonths(lower).length > 0) return true;
  return /\b(f2|lender|lenders|bank|banks|nbfc|loan|loans|policy|policies|eligibility|eligible|suit|suits|cibil|foir|roi|interest|tenure|vintage|degree|mbbs|md|bds|ca|doctor|sep|senp|od|dod|tl|bt|lap|abb|itr|turnover|tracker|mis|sheet|workbook|excel|row|rows|reject|rejected|rejection|declined|disbursed|disbursement|approved|approval|login|sanction|poc|credit|ops|remark|remarks|customer|borrower|applicant|ticket|cam|tvr|pipeline|case|cases|fintech|file|files|document|pdf|image|photo|self|yourself|knowledge|trained|training|appraisal|memo|idv|refinance|car|auto|vehicle|insured|insurance)\b/i.test(
    lower
  );
}

export function looksObviouslyOffTopic(text: string): boolean {
  const lower = (text || '').trim().toLowerCase();
  if (!lower || hasDomainKeywords(lower)) return false;
  return (
    /\b(president|prime minister|capital of|who won|cricket|football|movie|song|lyrics|recipe|weather|horoscope|joke|poem|story|essay)\b/i.test(
      lower
    ) ||
    /\b(python|javascript|typescript|java|c\+\+|html|css|sql query|armstrong|fibonacci|palindrome|bubble sort|react component|write a code|write code|program for)\b/i.test(
      lower
    )
  );
}

function heuristicIntent(
  question: string,
  hasAttachedFiles: boolean,
  lenders: string[],
  months: string[],
  profile: ExtractedProfile
): { intent: QueryIntent; scope: PromptAnalysis['scopeRecommendation'] } {
  const q = (question || '').toLowerCase();

  const hasMappingCue =
    /\b(map|mapping|align|correspond|cross[- ]?check)\b/i.test(q) &&
    /\b(policy|policies|rule|rules)\b/i.test(q) &&
    /\b(reject|rejected|rejection|tracker|sheet|mis|case|cases|remark)\b/i.test(q);

  const hasCamCue = /(?:^|[^a-z0-9])(cam(?:[\s_-]?report)?|credit[\s_-]+appraisal|appraisal[\s_-]+memo)(?:[^a-z0-9]|_|$)/i.test(q);

  const hasTrackerCue =
    months.length > 0 ||
    /\b(mis|tracker|pipeline|reject|rejected|rejection|declined|disbursed|disbursement|approved|approval|login|poc|credit poc|ops poc|credit remarks|ops remarks|status|tvr|ticket|sanchi|emp name|tl name|manager|how many banks do we deal)\b/i.test(
      q
    );

  const hasProfileFields = Boolean(
    profile.cibil ||
      profile.degree ||
      profile.profession ||
      profile.vintageYears ||
      profile.loanAmount ||
      profile.incomeOrTurnover ||
      profile.age
  );

  const hasEligibilityCue =
    /\b(eligib|suit|suits|suitable|suitability|qualify|eligible|recommend|recommendation|suggest|suggestion|best lender|which lender|which bank|what bank|apply|proceed|lender meter|meter|probabil|chance|bank comparison|compare bank|compare lender|who can fund|can get|match|borrower|profile|applicant|check for|pitch|approve|approval|refinanc|idv)\b/i.test(
      q
    ) || hasProfileFields;

  const hasPolicyCue =
    /\b(policy|policies|criteria|matrix|checker|roi|rate of interest|interest rate|processing fee|foir|ltv|tenure|age limit|vintage|cutoff|minimum|maximum|max cap|deviation|documents required|degree|compare)\b/i.test(
      q
    );

  if (hasAttachedFiles) {
    return {
      intent: hasEligibilityCue || hasPolicyCue ? 'eligibility_match' : 'document_audit',
      scope: 'policy_cam',
    };
  }
  if (hasMappingCue) {
    return { intent: 'cross_mapping', scope: 'both' };
  }

  if (hasCamCue && hasTrackerCue) {
    return { intent: hasMappingCue ? 'cross_mapping' : hasEligibilityCue ? 'eligibility_match' : 'general_workbook', scope: 'both' };
  }
  if (
    /\b(all available knowledge base|complete lender directory|portfolio intelligence|lender portfolio|full report|comprehensive.*report|other product checkers)\b/i.test(
      q
    )
  ) {
    return { intent: 'general_workbook', scope: 'both' };
  }
  if (hasCamCue && !hasTrackerCue && (hasEligibilityCue || hasPolicyCue)) {
    return { intent: 'eligibility_match', scope: 'policy_cam' };
  }
  if (hasCamCue && !hasTrackerCue) {
    return { intent: 'document_audit', scope: 'policy_cam' };
  }
  if (hasEligibilityCue) {
    return { intent: 'eligibility_match', scope: 'policy' };
  }
  if (hasTrackerCue && hasPolicyCue) {
    return { intent: 'cross_mapping', scope: 'both' };
  }
  if (hasTrackerCue) {
    return { intent: 'mis_analytics', scope: 'mis' };
  }
  if (hasPolicyCue || (lenders.length > 0 && !hasTrackerCue)) {
    return { intent: 'policy_lookup', scope: 'policy' };
  }
  return { intent: 'general_workbook', scope: 'both' };
}

function buildSearchQuery(standalone: string, lenders: string[], months: string[], profile: ExtractedProfile): string {
  const extras: string[] = [];
  for (const l of lenders) {
    const spec = LENDER_SPECS.find((s) => s.label === l);
    if (spec) extras.push(...spec.aliases);
  }
  if (months.length > 0) extras.push(...months);
  if (profile.degree) extras.push(profile.degree);
  if (profile.profession) extras.push(profile.profession);
  if (profile.cibil) extras.push(`CIBIL ${profile.cibil}`);
  if (profile.productType) extras.push(profile.productType);
  if (profile.cityOrState) extras.push(profile.cityOrState);

  const suffix = Array.from(new Set(extras)).join(' ');
  return suffix ? `${standalone} ${suffix}` : standalone;
}

export function formatAnalysisLabel(analysis: PromptAnalysis): string {
  const intentNames: Record<QueryIntent, string> = {
    general_ai: 'KB check + General AI',
    eligibility_match: 'Borrower eligibility audit',
    policy_lookup: 'Lender policy audit',
    mis_analytics: 'MIS tracker & pipeline audit',
    cross_mapping: 'Tracker-to-policy mapping audit',
    document_audit: 'Document / photo audit',
    general_workbook: 'Workbook audit',
  };

  const parts = [intentNames[analysis.intent]];
  if (analysis.loanType) parts.push(`Loan Type: ${analysis.loanType}`);
  if (analysis.lenders.length > 0) parts.push(`Lenders: ${analysis.lenders.join(', ')}`);
  if (analysis.months.length > 0) parts.push(`Months: ${analysis.months.join(', ')}`);
  const profileParts: string[] = [];
  if (analysis.profile.degree) profileParts.push(analysis.profile.degree);
  if (analysis.profile.profession && !analysis.profile.degree) profileParts.push(analysis.profile.profession);
  if (analysis.profile.cibil) profileParts.push(`CIBIL ${analysis.profile.cibil}`);
  if (analysis.profile.vintageYears) profileParts.push(analysis.profile.vintageYears);
  if (analysis.profile.loanAmount) profileParts.push(analysis.profile.loanAmount);
  if (profileParts.length > 0) parts.push(`Profile: ${profileParts.join(', ')}`);
  if (analysis.scopeRecommendation !== 'both') {
    const scopeLabels: Record<Exclude<PromptAnalysis['scopeRecommendation'], 'both'>, string> = {
      policy: 'Policy & checker workbooks',
      mis: 'Monthly MIS trackers',
      cam: 'CAM reports',
      policy_cam: 'CAM reports + Policy workbooks',
    };
    parts.push(`Focus: ${scopeLabels[analysis.scopeRecommendation]}`);
  }
  return parts.join(' · ');
}

export async function analyzePrompt(
  cfg: EffectiveConfig,
  question: string,
  history: string,
  hasAttachedFiles: boolean
): Promise<PromptAnalysis> {
  const lenders = extractLenders(question);
  const months = extractMonths(question);
  const profile = extractBorrowerProfile(question);

  // Fast local classification for clearly general-purpose prompts (still checked against KB first in server.ts)
  if (!hasAttachedFiles && !history && looksObviouslyOffTopic(question)) {
    const analysis: PromptAnalysis = {
      intent: 'general_ai',
      standalone: question,
      lenders: [],
      months: [],
      pocs: [],
      statuses: [],
      profile: {},
      scopeRecommendation: 'both',
      isOffTopic: false,
      searchQuery: question,
      summaryLabel: 'KB check + General AI',
      showPartnerCards: isBankingPartnersPrompt(question),
    };
    return analysis;
  }

  const heur = heuristicIntent(question, hasAttachedFiles, lenders, months, profile);
  let standalone = question;
  let intent = heur.intent;
  let scopeRecommendation = heur.scope;
  let isOffTopic = false;
  let offTopicReason: string | undefined;
  let mergedLenders = [...lenders];
  let mergedMonths = [...months];
  const mergedProfile: ExtractedProfile = { ...profile };
  let pocs: string[] = [];
  let statuses: string[] = [];

  const isExplicitMultiSource =
    heur.scope === 'both' &&
    question.trim().split(/\s+/).length >= 12 &&
    hasDomainKeywords(question);

  const needsLlmRewrite = Boolean(cfg.memory_enabled && cfg.rewrite_followups && history && assistant.looksLikeFollowup(question));
  const needsLlmClassification =
    Boolean(cfg.api_key) &&
    !hasAttachedFiles &&
    !isExplicitMultiSource &&
    (needsLlmRewrite || (!hasDomainKeywords(question) && question.trim().split(/\s+/).length >= 3) || heur.intent === 'general_workbook');

  if (cfg.api_key && (needsLlmRewrite || needsLlmClassification)) {
    const llmPrompt = `You are a prompt analyzer for F2 Fintech's Lender Assistant.
Available workbook families:
1) Policy & Eligibility Checkers (Policies): ABFL, Axis, Bajaj Finance, Bajaj Markets, Bandhan, Cholamandalam, Credit Saison, Godrej, HDFC, ICICI, IDFC, L&T, Poonawalla, SMFG, Tata.
2) Average Bank Interest Rates (avg_rates): average interest rates & loan types dealt in by bank/institution (Professional, Personal, Business) used as secondary ROI reference when official policies omit ROI.
3) Monthly MIS Operational Trackers (JAN 2026 to NOV 2026): loan applications, statuses (Disbursed/Approved/Rejected/Login), Credit/Ops POCs, CIBIL, remarks.
4) Credit Appraisal Memos (CAM Reports): CAM_Report_*.xlsx borrower appraisal workbooks.

${history ? `CONVERSATION HISTORY:\n${history}\n\n` : ''}LATEST USER MESSAGE:
${question}

Return ONLY valid JSON (no markdown fences) with these keys:
{
  "standalone": "Standalone rewritten question resolving any pronouns from history; keep exact numbers, names, dates, or return the original message unchanged.",
  "intent": "one of: eligibility_match | policy_lookup | mis_analytics | cross_mapping | general_workbook | general_ai",
  "scope": "one of: policy | mis | cam | policy_cam | both",
  "lenders": ["canonical lender names mentioned or implied, e.g. HDFC, Cholamandalam, Bajaj"],
  "months": ["months mentioned or implied like OCT 2026, NOV 2026"],
  "pocs": ["any staff/Credit POC/Ops POC names mentioned, e.g. Sanchi"],
  "statuses": ["any pipeline status like Rejected, Disbursed, Approved, Login"],
  "profile": {
    "profession": "",
    "degree": "",
    "cibil": "",
    "vintageYears": "",
    "loanAmount": "",
    "incomeOrTurnover": "",
    "age": "",
    "cityOrState": "",
    "productType": ""
  },
  "isGeneralAi": false
}
Rules:
- Set "intent": "general_ai" and "isGeneralAi": true ONLY if the message is purely a general-purpose question (coding, general knowledge, general finance definitions, drafting, writing, math) unrelated to the uploaded Knowledge Base, workbooks, lenders, MIS trackers, or CAM reports.
- Questions like "tell me about yourself", "what workbooks do you have", "identify the knowledge base", or "what banks/files/policies are trained/uploaded/indexed" MUST use "general_workbook" (or "policy_lookup" if specifically asking about uploaded bank policies).`;

    try {
      const raw = await askNvidiaText(cfg, llmPrompt, 500);
      const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
      const parsed = JSON.parse(cleaned) as Partial<{
        standalone: string;
        intent: QueryIntent;
        scope: 'policy' | 'mis' | 'cam' | 'policy_cam' | 'both' | 'tracker';
        lenders: string[];
        months: string[];
        pocs: string[];
        statuses: string[];
        profile: Partial<ExtractedProfile>;
        isGeneralAi: boolean;
      }>;

      if (typeof parsed.standalone === 'string' && parsed.standalone.trim()) {
        standalone = parsed.standalone.trim();
      }
      if (parsed.intent && ['general_ai', 'eligibility_match', 'policy_lookup', 'mis_analytics', 'cross_mapping', 'general_workbook'].includes(parsed.intent)) {
        intent = parsed.intent;
      }
      if (parsed.scope === 'tracker') {
        scopeRecommendation = 'mis';
      } else if (parsed.scope && ['policy', 'mis', 'cam', 'policy_cam', 'both'].includes(parsed.scope)) {
        scopeRecommendation = parsed.scope;
      }
      if (Array.isArray(parsed.lenders)) {
        const extra = extractLenders(parsed.lenders.join(' '));
        mergedLenders = Array.from(new Set([...mergedLenders, ...extra, ...parsed.lenders.map((x) => x.trim()).filter(Boolean)]));
      }
      if (Array.isArray(parsed.months)) {
        const extraM = extractMonths(parsed.months.join(' '));
        mergedMonths = Array.from(new Set([...mergedMonths, ...extraM]));
      }
      if (Array.isArray(parsed.pocs)) {
        pocs = parsed.pocs.map((x) => x.trim()).filter(Boolean);
      }
      if (Array.isArray(parsed.statuses)) {
        statuses = parsed.statuses.map((x) => x.trim()).filter(Boolean);
      }
      if (parsed.profile && typeof parsed.profile === 'object') {
        for (const k of Object.keys(parsed.profile) as (keyof ExtractedProfile)[]) {
          const v = parsed.profile[k];
          if (typeof v === 'string' && v.trim() && !mergedProfile[k]) {
            mergedProfile[k] = v.trim();
          }
        }
      }
      if (parsed.isGeneralAi && !hasDomainKeywords(standalone)) {
        intent = 'general_ai';
      }
    } catch {
      // Fallback cleanly to deterministic heuristics
    }
  }

  // Re-run deterministic extraction on standalone question in case follow-up resolution added entities
  if (standalone !== question) {
    mergedLenders = Array.from(new Set([...mergedLenders, ...extractLenders(standalone)]));
    mergedMonths = Array.from(new Set([...mergedMonths, ...extractMonths(standalone)]));
    const extraProf = extractBorrowerProfile(standalone);
    for (const k of Object.keys(extraProf) as (keyof ExtractedProfile)[]) {
      if (extraProf[k] && !mergedProfile[k]) mergedProfile[k] = extraProf[k];
    }
    if (intent === 'general_workbook') {
      const reHeur = heuristicIntent(standalone, hasAttachedFiles, mergedLenders, mergedMonths, mergedProfile);
      intent = reHeur.intent;
      scopeRecommendation = reHeur.scope;
    }
  }

  // Also extract common status tokens deterministically
  const statusHits = standalone.match(/\b(rejected|declined|disbursed|approved|sanctioned|login|pending|hold)\b/gi);
  if (statusHits) {
    statuses = Array.from(new Set([...statuses, ...statusHits.map((s) => s.toUpperCase())]));
  }

  const loanType = extractLoanType(standalone) || extractLoanType(question) || undefined;
  const analysis: PromptAnalysis = {
    intent,
    standalone,
    lenders: mergedLenders,
    months: mergedMonths,
    pocs,
    statuses,
    loanType,
    profile: mergedProfile,
    scopeRecommendation,
    isOffTopic,
    offTopicReason,
    searchQuery: buildSearchQuery(standalone, mergedLenders, mergedMonths, mergedProfile),
    summaryLabel: '',
    showPartnerCards: isBankingPartnersPrompt(question) || isBankingPartnersPrompt(standalone),
  };
  analysis.summaryLabel = formatAnalysisLabel(analysis);
  return analysis;
}

export function routeQuickSources(allChosenIds: string[], byId: Map<string, SourceInfo>, analysis: PromptAnalysis): string[] {
  if (allChosenIds.length <= 1) return allChosenIds;

  const chosenInfos = allChosenIds
    .map((id) => byId.get(id))
    .filter((s): s is SourceInfo => Boolean(s));

  const policySources = chosenInfos.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'policy');
  const avgRateSources = chosenInfos.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'avg_rates');
  const misSources = chosenInfos.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'mis');
  const camSources = chosenInfos.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'cam');
  const otherSources = chosenInfos.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'other');
  const allPolicyAndCheckerSources = [...policySources, ...otherSources];

  // Helper: check if a policy filename matches any extracted lender
  const matchesLender = (fileName: string) => {
    if (analysis.lenders.length === 0) return true;
    const lower = fileName.toLowerCase();
    return analysis.lenders.some((l) => {
      const spec = LENDER_SPECS.find((sp) => sp.label.toLowerCase() === l.toLowerCase());
      const aliases = spec ? spec.aliases : [l.toLowerCase()];
      return aliases.some((a) => lower.includes(a.replace('&', '')) || lower.includes(a));
    });
  };

  // Helper: check if an MIS filename matches any extracted month
  const matchesMonth = (fileName: string) => {
    if (analysis.months.length === 0) return true;
    const upper = fileName.toUpperCase();
    return analysis.months.some((m) => upper.includes(m.replace(' 2026', '')));
  };

  // Helper: check if a CAM filename matches any borrower/entity token in the question
  const camTokens = (analysis.standalone || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !['report', 'reports', 'borrower', 'policy', 'policies', 'check', 'eligibility', 'eligible', 'lender', 'lenders', 'loan', 'about', 'which', 'what', 'with', 'from', 'that', 'this'].includes(w));

  const matchesCam = (fileName: string) => {
    if (camTokens.length === 0) return false;
    const lower = fileName.toLowerCase();
    return camTokens.some((t) => lower.includes(t));
  };

  const prioritizedPolicies = [
    ...allPolicyAndCheckerSources.filter((s) => matchesLender(s.file_name)),
    ...allPolicyAndCheckerSources.filter((s) => !matchesLender(s.file_name)),
  ];
  const prioritizedMis = [
    ...misSources.filter((s) => matchesMonth(s.file_name)),
    ...misSources.filter((s) => !matchesMonth(s.file_name)),
  ];
  const matchedCams = camSources.filter((s) => matchesCam(s.file_name));
  const prioritizedCams = [...matchedCams, ...camSources.filter((s) => !matchedCams.includes(s))];

  if (analysis.scopeRecommendation === 'policy' && allPolicyAndCheckerSources.length > 0) {
    const lenderMatched = allPolicyAndCheckerSources.filter((s) => matchesLender(s.file_name));
    if (analysis.lenders.length > 0 && lenderMatched.length === 0) {
      return [...allPolicyAndCheckerSources, ...avgRateSources, ...misSources].map((s) => s.source_id);
    }
    return [...prioritizedPolicies, ...avgRateSources].map((s) => s.source_id);
  }

  if (analysis.scopeRecommendation === 'mis' && misSources.length > 0) {
    const monthMatched = misSources.filter((s) => matchesMonth(s.file_name));
    const selectedMis = monthMatched.length > 0 ? monthMatched : misSources;
    return selectedMis.map((s) => s.source_id);
  }

  if (analysis.scopeRecommendation === 'cam' && camSources.length > 0) {
    return (matchedCams.length > 0 ? matchedCams : prioritizedCams).map((s) => s.source_id);
  }

  if (analysis.scopeRecommendation === 'policy_cam') {
    const camsToUse = matchedCams.length > 0 ? matchedCams : prioritizedCams;
    // Always prioritize Policies FIRST ahead of CAM records so eligibility is never biased by CAM remarks alone
    return [...prioritizedPolicies, ...avgRateSources, ...camsToUse].map((s) => s.source_id);
  }

  // 'both' (e.g. cross_mapping or general_workbook): keep Policies + Avg Bank Interest Rates + MIS ahead of CAMs
  return [...prioritizedPolicies, ...avgRateSources, ...prioritizedMis, ...prioritizedCams].map((s) => s.source_id);
}

export function buildOffTopicReply(analysis: PromptAnalysis, sources: SourceInfo[]): string {
  const policyBooks = sources
    .filter((s) => classifySourceCategory(s.file_name) === 'policy')
    .map((s) => s.file_name);
  const avgRateCount = sources.filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === 'avg_rates').length;
  const misCount = sources.filter((s) => classifySourceCategory(s.file_name) === 'mis').length;
  const camCount = sources.filter((s) => classifySourceCategory(s.file_name) === 'cam').length;

  return [
    `### Scope Notice — Request Outside Indexed Data`,
    '',
    analysis.offTopicReason ||
      'I am **F2 Lender Assistant**, and my answers are strictly grounded in your uploaded F2 Fintech lender policy workbooks, average bank interest rate sheets, monthly MIS trackers, and CAM reports.',
    '',
    '### What I Can Analyze Right Now',
    `- **Lender Policy & Checker Workbooks (${policyBooks.length}):** ${policyBooks.length ? policyBooks.join(', ') : 'None indexed yet'}`,
    `- **Average Bank Interest Rates (${avgRateCount}):** Secondary bank-wise & loan-type interest rate benchmarks when policy workbooks omit ROI`,
    `- **Monthly MIS Operational Trackers (${misCount}):** Pipeline statuses, rejection remarks, Credit/Ops POCs, CIBIL, and disbursement data`,
    `- **CAM Reports (${camCount}):** Borrower credit appraisal memos and financial profiles`,
    '- **Borrower Documents & Photos:** Upload PDFs, Word docs, spreadsheets, or camera photos in chat for extraction and policy matching',
    '',
    '> **Tip:** Ask about borrower eligibility (e.g. CIBIL, degree, vintage, loan amount), lender policy comparisons, CAM appraisals, or MIS rejection/POC breakdowns.',
  ].join('\n');
}

export function formatKbOverview(kbs: KnowledgeBaseData[]): string {
  const policies = kbs.filter((k) => classifySourceCategory(k.file_name) === 'policy').map((k) => k.file_name);
  const avgRates = kbs.filter((k) => classifySourceCategory(k.file_name) === 'avg_rates').map((k) => k.file_name);
  const mis = kbs.filter((k) => classifySourceCategory(k.file_name) === 'mis').map((k) => k.file_name);
  const cams = kbs.filter((k) => classifySourceCategory(k.file_name) === 'cam').map((k) => k.file_name);
  return `Policies (${policies.length}): ${policies.join(', ') || 'none'} | Avg Rates (${avgRates.length}): ${avgRates.join(', ') || 'none'} | MIS Files (${mis.length}): ${mis.join(', ') || 'none'} | CAM (${cams.length}): ${cams.join(', ') || 'none'}`;
}
