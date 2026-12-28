import type { LivePartnerKbStats, PartnerLoanPartition } from './types';

export interface BankingPartnerCardData {
  id: string;
  name: string;
  shortName: string;
  classification: 'Private Bank' | 'NBFC' | 'Financial Marketplace';
  logoUrl: string;
  tagline: string;
  loanRange: string;
  minInterestRate?: string;
  avgInterestRate?: string;
  avgInterestRateDetail?: string;
  avgInterestRateSource?: string;
  loanPartitions?: PartnerLoanPartition[];
  policyRoiDetails?: string;
  interestRateSource?: 'policy' | 'avg_rates' | 'none';
  cibilRule: string;
  misApps: number;
  misDisbursed: number;
  misDisbursedNet: string;
  misMonthsCount?: number;
  camAppearances?: number;
  hasKbEvidence?: boolean;
  llmExtracted?: boolean;
  policySource: string;
  gradient: string;
  accentHex: string;
  suggestedPrompt: string;
}

export const BANKING_PARTNERS: BankingPartnerCardData[] = [
  {
    id: 'bajaj_finance',
    name: 'Bajaj Finance',
    shortName: 'Bajaj Finance',
    classification: 'NBFC',
    logoUrl: '/bank-logos/Bajaj.png',
    tagline: 'Bajaj Finance - Professional Loan',
    loanRange: '₹50K – ₹80L',
    minInterestRate: '8.5% p.a.',
    cibilRule: '12–108M Tenure · No CIBIL listed',
    misApps: 928,
    misDisbursed: 251,
    misDisbursedNet: '₹54.31 Cr',
    policySource: 'bajaj_finance.xlsx',
    gradient:
      'radial-gradient(circle at 18% 82%, rgba(251, 146, 60, 0.92) 0%, rgba(236, 72, 153, 0.82) 34%, rgba(56, 189, 248, 0.58) 68%, rgba(17, 24, 39, 0.96) 100%)',
    accentHex: '#38bdf8',
    suggestedPrompt: 'Explain Bajaj Finance Doctor Loan policy, variants, tenure, and MIS performance.',
  },
  {
    id: 'abfl',
    name: 'Aditya Birla Finance (ABFL)',
    shortName: 'ABFL / ABCL',
    classification: 'NBFC',
    logoUrl: '/bank-logos/ABFL.png',
    tagline: 'ABFL - Professional Loan',
    loanRange: '₹2L – ₹75L',
    minInterestRate: '14% p.a.',
    cibilRule: '750 CIBIL · 3Y Vintage',
    misApps: 792,
    misDisbursed: 227,
    misDisbursedNet: '₹59.69 Cr',
    policySource: 'ABFL_Professional_Loans_Checker.xlsx',
    gradient:
      'radial-gradient(circle at 80% 22%, rgba(244, 63, 94, 0.88) 0%, rgba(251, 146, 60, 0.72) 36%, rgba(124, 58, 237, 0.65) 70%, rgba(15, 23, 42, 0.96) 100%)',
    accentHex: '#fb7185',
    suggestedPrompt: 'Summarize ABFL Professional Loans eligibility rules, rates, and MIS disbursements.',
  },
  {
    id: 'chola',
    name: 'Cholamandalam Finance',
    shortName: 'Cholamandalam',
    classification: 'NBFC',
    logoUrl: '/bank-logos/Chola.png',
    tagline: 'Cholamandalam - Business & Professional Loan',
    loanRange: '₹3L – ₹75L',
    minInterestRate: 'Not in policy',
    cibilRule: '675+ CIBIL; ≤7 enq/3m (Dr/CA)',
    misApps: 483,
    misDisbursed: 128,
    misDisbursedNet: '₹20.91 Cr',
    policySource: 'Cholamandalam_Business_Loans_Checker.xlsx',
    gradient:
      'radial-gradient(circle at 22% 28%, rgba(45, 212, 191, 0.88) 0%, rgba(14, 165, 233, 0.75) 38%, rgba(79, 70, 229, 0.78) 72%, rgba(10, 18, 30, 0.96) 100%)',
    accentHex: '#2dd4bf',
    suggestedPrompt: 'Compare Cholamandalam DR/CA vs SENP business loan and Hybrid OD rules.',
  },
  {
    id: 'tata_capital',
    name: 'Tata Capital',
    shortName: 'Tata Capital',
    classification: 'NBFC',
    logoUrl: '/bank-logos/Tata_Capital.png',
    tagline: 'Tata - Professional Loan',
    loanRange: '₹5L – ₹30L',
    minInterestRate: 'Not in policy',
    cibilRule: '725+ CIBIL for MBBS/MD/CA/CS',
    misApps: 367,
    misDisbursed: 74,
    misDisbursedNet: '₹14.07 Cr',
    policySource: 'Tata Degree Checker.xlsx',
    gradient:
      'radial-gradient(circle at 75% 78%, rgba(59, 130, 246, 0.9) 0%, rgba(168, 85, 247, 0.78) 40%, rgba(20, 184, 166, 0.55) 75%, rgba(12, 19, 32, 0.96) 100%)',
    accentHex: '#60a5fa',
    suggestedPrompt: 'Show Tata Capital Degree Checker funding matrix, enquiry caps, and MIS performance.',
  },
  {
    id: 'lt_finance',
    name: 'L&T Finance',
    shortName: 'L&T Finance',
    classification: 'NBFC',
    logoUrl: '/bank-logos/L_and_T.png',
    tagline: 'L&T - Professional Loan',
    loanRange: 'Up to ₹1 Cr (ABB)',
    minInterestRate: '14.5% p.a.',
    cibilRule: '720+ CIBIL; 0/-1 not considered',
    misApps: 227,
    misDisbursed: 45,
    misDisbursedNet: '₹10.86 Cr',
    policySource: 'L&T_Degree_Checker.xlsx',
    gradient:
      'radial-gradient(circle at 20% 75%, rgba(250, 204, 21, 0.85) 0%, rgba(16, 185, 129, 0.78) 38%, rgba(14, 116, 144, 0.82) 74%, rgba(9, 20, 28, 0.96) 100%)',
    accentHex: '#34d399',
    suggestedPrompt: 'Explain L&T Finance professional degree policy, ABB exception, and USL rules.',
  },
  {
    id: 'godrej',
    name: 'Godrej Capital',
    shortName: 'Godrej Capital',
    classification: 'NBFC',
    logoUrl: '/bank-logos/Godrej_Capital.png',
    tagline: 'Godrej - Professional Loan',
    loanRange: 'Up to ₹2 Cr (Doctors)',
    minInterestRate: '13% p.a.',
    cibilRule: '700+ CIBIL; 650+ for Cat A/B',
    misApps: 152,
    misDisbursed: 15,
    misDisbursedNet: '₹3.85 Cr',
    policySource: 'Godrej_Degree_Checker.xlsx',
    gradient:
      'radial-gradient(circle at 82% 24%, rgba(192, 132, 252, 0.9) 0%, rgba(236, 72, 153, 0.78) 38%, rgba(20, 184, 166, 0.58) 74%, rgba(15, 23, 35, 0.96) 100%)',
    accentHex: '#e879f9',
    suggestedPrompt: 'Detail Godrej Capital professional degree policy, foreign degree rules, and CA limits.',
  },
  {
    id: 'poonawalla',
    name: 'Poonawalla Fincorp',
    shortName: 'Poonawalla Fincorp',
    classification: 'NBFC',
    logoUrl: '/bank-logos/Poonawalla.png',
    tagline: 'Poonawalla - Professional Loan',
    loanRange: '₹1L – ₹75L',
    minInterestRate: '13% p.a.',
    cibilRule: '750+ CIBIL · Clean repayment track',
    misApps: 112,
    misDisbursed: 14,
    misDisbursedNet: '₹3.01 Cr',
    policySource: 'Poonawalla_SEP_Checker.xlsx',
    gradient:
      'radial-gradient(circle at 25% 25%, rgba(52, 211, 153, 0.88) 0%, rgba(56, 189, 248, 0.75) 42%, rgba(99, 102, 241, 0.72) 76%, rgba(12, 18, 30, 0.96) 100%)',
    accentHex: '#22d3ee',
    suggestedPrompt: 'Show Poonawalla Fincorp SEP policy requirements for Doctors, CAs, and CSs.',
  },
  {
    id: 'bajaj_markets',
    name: 'Bajaj Markets',
    shortName: 'Bajaj Markets',
    classification: 'Financial Marketplace',
    logoUrl: '/bank-logos/Bajaj_Market.webp?v=2',
    tagline: 'Bajaj Market - CA & Doctor Professional Loan',
    loanRange: '₹2L – ₹50L',
    minInterestRate: 'Not in policy',
    cibilRule: 'CIBIL ≥685–775 per profile',
    misApps: 91,
    misDisbursed: 19,
    misDisbursedNet: '₹3.81 Cr',
    policySource: 'bajaj_market.xlsx + bajaj_market_ca_etc.xlsx',
    gradient:
      'radial-gradient(circle at 75% 20%, rgba(34, 211, 238, 0.9) 0%, rgba(168, 85, 247, 0.78) 40%, rgba(244, 63, 94, 0.72) 76%, rgba(14, 18, 32, 0.96) 100%)',
    accentHex: '#38bdf8',
    suggestedPrompt: 'Explain Bajaj Markets Doctor and CA/CS/CWA/CMA policy checkers separately from Bajaj Finance.',
  },
  {
    id: 'credit_saison',
    name: 'Credit Saison India',
    shortName: 'Credit Saison',
    classification: 'NBFC',
    logoUrl: '/bank-logos/Credit_Saison.png',
    tagline: 'Credit Saison - SEP Loan',
    loanRange: 'Not in policy',
    minInterestRate: 'Not in policy',
    cibilRule: 'Typically 650+ CIBIL score',
    misApps: 27,
    misDisbursed: 6,
    misDisbursedNet: '₹1.01 Cr',
    policySource: 'Credit_Saison_SEP_Checker.xlsx',
    gradient:
      'radial-gradient(circle at 20% 80%, rgba(16, 185, 129, 0.9) 0%, rgba(20, 184, 166, 0.76) 38%, rgba(139, 92, 246, 0.72) 74%, rgba(11, 20, 26, 0.96) 100%)',
    accentHex: '#10b981',
    suggestedPrompt: 'Summarize Credit Saison India SEP & business borrower eligibility policy and MIS presence.',
  },
  {
    id: 'icici',
    name: 'ICICI Bank',
    shortName: 'ICICI Bank',
    classification: 'Private Bank',
    logoUrl: '/bank-logos/ICICI.png',
    tagline: 'Policy document not uploaded yet in Knowledge Base',
    loanRange: 'Policy not uploaded',
    minInterestRate: 'Not in policy',
    cibilRule: 'Upload policy workbook in KB',
    misApps: 27,
    misDisbursed: 13,
    misDisbursedNet: '₹3.15 Cr',
    policySource: 'MIS (JAN–NOV 2026) & CAM Liability Records',
    gradient:
      'radial-gradient(circle at 78% 72%, rgba(249, 115, 22, 0.9) 0%, rgba(220, 38, 38, 0.78) 40%, rgba(124, 58, 237, 0.68) 76%, rgba(17, 17, 28, 0.96) 100%)',
    accentHex: '#fb923c',
    suggestedPrompt: 'Review ICICI Bank monthly MIS performance and customer liability appearances in CAM reports.',
  },
  {
    id: 'smfg',
    name: 'SMFG India Credit',
    shortName: 'SMFG India Credit',
    classification: 'NBFC',
    logoUrl: '/bank-logos/SMFG.png',
    tagline: 'SMFG - Professional Loan',
    loanRange: '₹1L – ₹30L',
    minInterestRate: 'Not in policy',
    cibilRule: 'Max 10 inquiries in 3 months',
    misApps: 27,
    misDisbursed: 4,
    misDisbursedNet: '₹61.55 L',
    policySource: 'SMFG_Policy_Checker.xlsx',
    gradient:
      'radial-gradient(circle at 25% 75%, rgba(34, 197, 94, 0.88) 0%, rgba(13, 148, 136, 0.8) 42%, rgba(234, 179, 8, 0.55) 76%, rgba(10, 22, 20, 0.96) 100%)',
    accentHex: '#4ade80',
    suggestedPrompt: 'Explain SMFG India Credit Delhi NCR policy checker FOIR slabs, BT rules, and MIS activity.',
  },
  {
    id: 'hdfc',
    name: 'HDFC Bank',
    shortName: 'HDFC Bank',
    classification: 'Private Bank',
    logoUrl: '/bank-logos/HDFC.png',
    tagline: 'HDFC Bank - Business Loan',
    loanRange: 'Up to ₹2 Cr (CGTMSE)',
    minInterestRate: 'Not in policy',
    cibilRule: 'Valid GST + 2Y vintage + profit',
    misApps: 21,
    misDisbursed: 10,
    misDisbursedNet: '₹1.66 Cr',
    policySource: 'HDFC_Business_Loan_Checker.xlsx',
    gradient:
      'radial-gradient(circle at 20% 25%, rgba(59, 130, 246, 0.92) 0%, rgba(239, 68, 68, 0.72) 44%, rgba(30, 58, 138, 0.84) 78%, rgba(11, 17, 32, 0.96) 100%)',
    accentHex: '#60a5fa',
    suggestedPrompt: 'Summarize HDFC Bank Business Loan & Doctor/CA product limits from HDFC Policy Checker.',
  },
  {
    id: 'idfc',
    name: 'IDFC First Bank',
    shortName: 'IDFC First Bank',
    classification: 'Private Bank',
    logoUrl: '/bank-logos/IDFC.png',
    tagline: 'Policy document not uploaded yet in Knowledge Base',
    loanRange: 'Policy not uploaded',
    minInterestRate: 'Not in policy',
    cibilRule: 'Upload policy workbook in KB',
    misApps: 20,
    misDisbursed: 6,
    misDisbursedNet: '₹1.58 Cr',
    policySource: 'MIS (10 Months) & CAM Liability Records',
    gradient:
      'radial-gradient(circle at 75% 25%, rgba(225, 29, 72, 0.9) 0%, rgba(190, 24, 93, 0.78) 40%, rgba(79, 70, 229, 0.72) 76%, rgba(19, 14, 28, 0.96) 100%)',
    accentHex: '#f43f5e',
    suggestedPrompt: 'Review IDFC First Bank MIS applications, disbursements, and CAM liability exposure.',
  },
  {
    id: 'axis',
    name: 'Axis Bank',
    shortName: 'Axis Bank',
    classification: 'Private Bank',
    logoUrl: '/bank-logos/Axis.png',
    tagline: 'Axis - Professional Loan',
    loanRange: '₹14L – ₹35L',
    minInterestRate: '9.99% p.a.',
    cibilRule: '700+ CIBIL · 5 Enq/30d',
    misApps: 14,
    misDisbursed: 2,
    misDisbursedNet: '₹27.00 L',
    policySource: 'Axis_Degree_Checker.xlsx',
    gradient:
      'radial-gradient(circle at 80% 78%, rgba(190, 24, 93, 0.92) 0%, rgba(249, 115, 22, 0.74) 38%, rgba(88, 28, 135, 0.8) 74%, rgba(18, 12, 26, 0.96) 100%)',
    accentHex: '#ec4899',
    suggestedPrompt: 'Explain Axis Bank Degree Programme Policy Checker (rates, DSCR multipliers, and MIS data).',
  },
  {
    id: 'bandhan',
    name: 'Bandhan Bank',
    shortName: 'Bandhan Bank',
    classification: 'Private Bank',
    logoUrl: '/bank-logos/Bandhan.png',
    tagline: 'Bandhan Bank - Professional Loan',
    loanRange: '₹2L – ₹40L',
    minInterestRate: 'Not in policy',
    cibilRule: 'Min 700 CIBIL · ≤5 Enq',
    misApps: 4,
    misDisbursed: 1,
    misDisbursedNet: '₹16.00 L',
    policySource: 'Bandhan_Bank_SEP_Doctor_Checker.xlsx',
    gradient:
      'radial-gradient(circle at 25% 28%, rgba(251, 191, 36, 0.88) 0%, rgba(239, 68, 68, 0.78) 40%, rgba(30, 64, 175, 0.8) 76%, rgba(15, 19, 32, 0.96) 100%)',
    accentHex: '#fbbf24',
    suggestedPrompt: 'Summarize Bandhan Bank SEP Doctor Program policy, FOIR deviations, and SEPT 2026 MIS activity.',
  },
];

export function hasDocumentedPolicyRate(rate?: string): boolean {
  return Boolean(rate && !/not in policy|no policy|not specified|not mentioned/i.test(rate));
}

export function mergePartnersWithLiveKb(liveStats?: LivePartnerKbStats[] | null): BankingPartnerCardData[] {
  if (!liveStats || liveStats.length === 0) return BANKING_PARTNERS;
  const byId = new Map(liveStats.map((s) => [s.id, s]));

  return BANKING_PARTNERS.map((partner) => {
    const live = byId.get(partner.id);
    if (!live) return partner;

    let livePolicySource = 'Not uploaded in Knowledge Base';
    if (live.matchedPolicyFiles.length > 0) {
      livePolicySource = live.matchedPolicyFiles.join(' + ');
    }

    const hasPolicy = live.matchedPolicyFiles.length > 0;
    const avgFallbackNote = live.avgInterestRateSource
      ? ` If the policy does not state an interest rate, use the secondary rate from the Knowledge Base interest-rate file (${live.avgInterestRateSource}) and clearly note it is from the Average Bank Interest Rates table rather than the official policy.`
      : ' If the policy does not state an interest rate, check any uploaded Average Bank Interest Rates / interest-rate file in the Knowledge Base as secondary fallback and clearly note it is not from the official policy.';
    const promptForPartner = hasPolicy
      ? `Using ${partner.name}'s uploaded policy document(s) in the Knowledge Base (${livePolicySource}) as primary authority, explain who can apply, loan limits, interest rate, CIBIL, vintage/age, and required documents in simple, easy-to-read plain English.${avgFallbackNote}`
      : `Check what verified details exist for ${partner.name} in the uploaded Knowledge Base documents (including any uploaded Average Bank Interest Rates / interest-rate file) in simple plain English, and clearly note if no standalone policy file is uploaded.`;

    const rawRate = live.minInterestRate || 'Not in policy';
    const hasPolicyRate = live.interestRateSource
      ? live.interestRateSource === 'policy'
      : hasDocumentedPolicyRate(rawRate);
    const interestRateSource: 'policy' | 'avg_rates' | 'none' = hasPolicyRate
      ? 'policy'
      : live.avgInterestRate
      ? 'avg_rates'
      : 'none';
    const minInterestRate = hasPolicyRate ? rawRate : live.avgInterestRate || rawRate;

    return {
      ...partner,
      tagline: live.tagline || partner.tagline,
      loanRange: live.loanRange || partner.loanRange,
      minInterestRate,
      avgInterestRate: live.avgInterestRate,
      avgInterestRateDetail: live.avgInterestRateDetail,
      avgInterestRateSource: live.avgInterestRateSource,
      loanPartitions: live.loanPartitions,
      policyRoiDetails: live.policyRoiDetails,
      interestRateSource,
      cibilRule: live.cibilRule || partner.cibilRule,
      misApps: live.misApps,
      misDisbursed: live.misDisbursed,
      misDisbursedNet: live.misDisbursedNet,
      misMonthsCount: live.misMonthsCount,
      camAppearances: live.camAppearances,
      hasKbEvidence: hasPolicy,
      llmExtracted: live.llmExtracted,
      policySource: livePolicySource,
      suggestedPrompt: promptForPartner,
    };
  });
}

export function findPartnerByName(name: string): BankingPartnerCardData | null {
  const lower = (name || '').toLowerCase().trim();
  if (!lower) return null;

  // Keep Bajaj Finance and Bajaj Markets strictly separate
  if (lower.includes('bajaj') && lower.includes('market')) {
    return BANKING_PARTNERS.find((p) => p.id === 'bajaj_markets') || null;
  }
  if (lower.includes('bajaj')) {
    return BANKING_PARTNERS.find((p) => p.id === 'bajaj_finance') || null;
  }

  for (const p of BANKING_PARTNERS) {
    if (
      lower.includes(p.shortName.toLowerCase()) ||
      lower.includes(p.name.toLowerCase()) ||
      lower.includes(p.id.replace(/_/g, ' '))
    ) {
      return p;
    }
  }
  if (/\b(abfl|abcl|aditya\s*birla)\b/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'abfl') || null;
  if (/chola/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'chola') || null;
  if (/tata/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'tata_capital') || null;
  if (/l\s*[&n]\s*t|lnt/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'lt_finance') || null;
  if (/godrej/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'godrej') || null;
  if (/poon/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'poonawalla') || null;
  if (/saison|kisetsu/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'credit_saison') || null;
  if (/smfg|fullerton/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'smfg') || null;
  if (/icici/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'icici') || null;
  if (/hdfc/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'hdfc') || null;
  if (/idfc/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'idfc') || null;
  if (/axis/i.test(lower) && !/axis\s*finance/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'axis') || null;
  if (/bandhan/i.test(lower)) return BANKING_PARTNERS.find((p) => p.id === 'bandhan') || null;
  return null;
}

export function isBankingPartnersPrompt(text: string): boolean {
  const q = (text || '').trim().toLowerCase();
  if (!q) return false;
  return /\b(bank(?:ing)?\s*pat?ners?|lending\s*pat?ners?|partner\s*banks?|our\s*banks?|banks?\s*(?:(?:do|does|are)\s+)?(?:we|f2(?:\s*fintech)?|you)\s*(?:deal|work|tie[- ]?up|partner)|which\s*banks?\s*(?:are|do|does)|show\s*(?:all\s*)?(?:our\s*)?(?:banks?|bank(?:ing)?\s*partners?|partners?)|list\s*(?:all\s*)?(?:our\s*)?(?:banks?|bank(?:ing)?\s*partners?)|who\s*are\s*(?:our|the)\s*(?:bank(?:ing)?\s*partners?|partner\s*banks?|lending\s*partners?|banks?))\b/i.test(
    q
  );
}
