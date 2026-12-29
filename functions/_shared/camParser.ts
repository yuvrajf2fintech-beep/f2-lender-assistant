import * as XLSX from 'xlsx';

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

const norm = (v: unknown) => String(v ?? "").trim();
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

const formatInr = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");

export function readWorkbookRowsFromBytes(bytes: Uint8Array): Array<{ name: string; rows: unknown[][] }> | null {
  try {
    const wb = XLSX.read(bytes, { type: "array", raw: false });
    return wb.SheetNames.map((name) => ({
      name,
      rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: "" }) as unknown[][],
    }));
  } catch {
    return null;
  }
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

export function parseCamIncomeAndDegreeFromBytes(bytes: Uint8Array, fileName: string): CamProfessionalProfile | null {
  const sheets = readWorkbookRowsFromBytes(bytes);
  if (!sheets?.length) return null;
  const prof = parseCamIncomeAndDegreeFromRows(sheets[0].rows, fileName, sheets[0].name);
  return prof.isCamWorkbook ? prof : null;
}

export function detectMissingPolicyGatingQuestions(opts: {
  loanType?: string;
  parsedCams: CamProfessionalProfile[];
  profile: ExtractedProfile;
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
  parsedExcel: CamProfessionalProfile[],
  isProfessionalLoan: boolean
): string {
  const nonExcelOrUnparsed: string[] = [];
  if (parsedExcel.length === 0) return "";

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
