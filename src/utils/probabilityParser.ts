import { findPartnerByName } from '../bankingPartners';

export interface LenderProbabilityEntry {
  rank: number;
  lender: string;
  logoUrl: string | null;
  score: number; // 0..100
  label: string;
  tier: 'Best' | 'Good' | 'Fair' | 'Poor' | 'Worst';
  reason: string;
}

export interface ParsedProbabilityRanking {
  entries: LenderProbabilityEntry[];
  unscored: Array<{ lender: string; reason: string }>;
}

function cleanCell(raw: string): string {
  return (raw || '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim();
}

function parseScoreFromText(probText: string, statusHint = ''): number | null {
  const combined = `${probText} ${statusHint}`.trim();
  const lower = combined.toLowerCase();

  if (/policy\s*not\s*uploaded|no\s*(?:matching\s*)?policy|cannot\s*score|not\s*evaluated/i.test(lower)) {
    return null;
  }

  // Match percentage range (e.g. "75%–90%" or "~45-65%")
  const rangeMatch = combined.match(/(\d{1,3})\s*%?\s*[–—-]\s*(\d{1,3})\s*%/);
  if (rangeMatch) {
    const a = Number(rangeMatch[1]);
    const b = Number(rangeMatch[2]);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      return Math.max(0, Math.min(100, Math.round((a + b) / 2)));
    }
  }

  // Match single percentage (e.g. "82%")
  const singleMatch = combined.match(/(\d{1,3})\s*%/);
  if (singleMatch) {
    const v = Number(singleMatch[1]);
    if (Number.isFinite(v) && v >= 0 && v <= 100) {
      return v;
    }
  }

  // Tier keyword fallback
  if (/\b(very\s*low|not\s*eligible|ineligible|fail|reject|worst)\b/i.test(lower)) return 8;
  if (/\blow\b|\bpoor\b/i.test(lower)) return 25;
  if (/\b(moderate|conditional|fair|review|needs\s*info|average)\b/i.test(lower)) return 56;
  if (/\b(high|strong|eligible|best|excellent|recommended|good)\b/i.test(lower)) return 84;
  return null;
}

export function tierForScore(score: number): LenderProbabilityEntry['tier'] {
  if (score >= 78) return 'Best';
  if (score >= 60) return 'Good';
  if (score >= 42) return 'Fair';
  if (score >= 22) return 'Poor';
  return 'Worst';
}

function extractMarkdownTables(markdown: string): Array<{ headers: string[]; rows: string[][] }> {
  const lines = (markdown || '').split(/\r?\n/);
  const tables: Array<{ headers: string[]; rows: string[][] }> = [];
  let i = 0;

  while (i < lines.length - 1) {
    const headerLine = lines[i].trim();
    const sepLine = lines[i + 1].trim();
    if (
      headerLine.includes('|') &&
      /^\|?[\s:-]+\|[\s|:-]*$/.test(sepLine)
    ) {
      const parseRow = (line: string) =>
        line
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map(cleanCell);

      const headers = parseRow(headerLine);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && lines[j].trim().includes('|') && lines[j].trim().length > 2) {
        const row = parseRow(lines[j].trim());
        if (row.some(Boolean)) rows.push(row);
        j++;
      }
      if (headers.length >= 2 && rows.length > 0) {
        tables.push({ headers, rows });
      }
      i = j;
      continue;
    }
    i++;
  }

  return tables;
}

export function parseLenderProbabilityRanking(markdown: string): ParsedProbabilityRanking | null {
  const tables = extractMarkdownTables(markdown);
  if (!tables.length) return null;

  // Prefer the dedicated Probability / Suitability ranking table over general comparison tables
  const scoredTables = tables
    .map((t) => {
      const hLower = t.headers.map((h) => h.toLowerCase());
      const bankIdx = hLower.findIndex((h) => /\b(bank|lender|nbfc|institution)\b/.test(h));
      const probIdx = hLower.findIndex((h) => /probabil|suitab|likelihood|\bfit\b/.test(h));
      const statusIdx = hLower.findIndex(
        (h) =>
          /\b(verdict|status|outcome|decision|result)\b/.test(h) ||
          (/eligib/.test(h) && !/profession|profile|degree|product|borrower/.test(h))
      );
      const priorityIdx = hLower.findIndex((h) => /\b(priority|sequence|order)\b/.test(h));
      const rankIdx = hLower.findIndex((h) => /^#?$|\brank\b/.test(h));
      const reasonIdx = hLower.findIndex((h) => /reason|gap|match|rule|note|detail|factor|rationale/.test(h));

      let priority = 0;
      if (bankIdx >= 0 && probIdx >= 0) priority = 100;
      else if (bankIdx >= 0 && statusIdx >= 0 && t.rows.length >= 2) priority = 50;
      else if (bankIdx >= 0 && priorityIdx >= 0 && t.rows.length >= 2) priority = 30;

      return { t, bankIdx, probIdx, statusIdx, priorityIdx, rankIdx, reasonIdx, priority };
    })
    .filter((x) => x.priority > 0)
    .sort((a, b) => b.priority - a.priority);

  if (scoredTables.length === 0) return null;

  const chosen = scoredTables[0];
  const entries: LenderProbabilityEntry[] = [];
  const unscored: Array<{ lender: string; reason: string }> = [];
  const seen = new Set<string>();

  for (const row of chosen.t.rows) {
    const lender = row[chosen.bankIdx] || '';
    if (!lender || /^[-–—]+$/.test(lender)) continue;
    const key = lender.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const probCell = chosen.probIdx >= 0
      ? row[chosen.probIdx] || ''
      : chosen.statusIdx >= 0
      ? row[chosen.statusIdx] || ''
      : row[chosen.priorityIdx] || '';
    const statusHint = chosen.statusIdx >= 0 ? row[chosen.statusIdx] || '' : '';
    const reason = chosen.reasonIdx >= 0 ? row[chosen.reasonIdx] || '' : '';
    let score = parseScoreFromText(probCell, statusHint);

    // Handle Priority-based tables (Priority 1, 2, 3, —) when no explicit % exists
    if (score === null && chosen.priorityIdx >= 0) {
      const pNum = Number((row[chosen.priorityIdx] || '').replace(/[^0-9]/g, ''));
      if (Number.isFinite(pNum) && pNum >= 1 && pNum <= 10) {
        score = Math.max(35, 92 - (pNum - 1) * 12);
      } else if (/^[-–—]+$/.test((row[chosen.priorityIdx] || '').trim())) {
        score = /do\s*not\s*apply|ineligible|not\s*viable/i.test(reason) ? 8 : null;
      }
    }

    if (score === null) {
      unscored.push({ lender, reason: probCell || reason || 'Policy not uploaded' });
      continue;
    }

    const partner = findPartnerByName(lender);
    const parsedRank = chosen.rankIdx >= 0 ? Number((row[chosen.rankIdx] || '').replace(/[^0-9]/g, '')) : NaN;

    entries.push({
      rank: Number.isFinite(parsedRank) && parsedRank > 0 ? parsedRank : entries.length + 1,
      lender,
      logoUrl: partner?.logoUrl || null,
      score,
      label: probCell || `${score}%`,
      tier: tierForScore(score),
      reason,
    });
  }

  if (entries.length < 2) return null;

  // Always order strictly Best -> Worst (highest score to lowest score)
  entries.sort((a, b) => b.score - a.score || a.rank - b.rank);
  entries.forEach((e, idx) => {
    e.rank = idx + 1;
  });

  return { entries, unscored };
}
