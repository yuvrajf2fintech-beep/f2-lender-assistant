import type { SourceCategory } from './types';

const MONTH_ORDER: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export const CATEGORY_LABELS: Record<SourceCategory, string> = {
  mis: 'MIS Files',
  policy: 'Policies',
  cam: 'CAM',
  avg_rates: 'Average Bank Interest Rates',
  other: 'Other',
};

export function classifySourceCategory(fileName: string): SourceCategory {
  const lower = (fileName || '').toLowerCase();
  if (/(?:^|[^a-z])cam(?:[\s_-]?report|[^a-z]|$)|credit[\s_-]?appraisal/i.test(lower)) {
    return 'cam';
  }
  if (
    /((average|avg)[\s_-]*(bank[\s_-]*)?(interest|rates?|roi)|bank[\s_-]*(average|avg)?[\s_-]*(interest|rates?|roi)|interest[\s_-]*(?:rates?|table|sheet|chart|list)?|(?:^|[\s_-])(roi|rates?)([\s_.-]|$))/i.test(
      lower
    ) &&
    !/(policy|policies|checker|mis|tracker|cam)/i.test(lower)
  ) {
    return 'avg_rates';
  }
  if (/\b(jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)\s*20\d{2}\b/i.test(lower)) {
    return 'mis';
  }
  if (/(policy|policies|checker|degree|matrix|eligibility)/i.test(lower)) {
    return 'policy';
  }
  if (/\b(mis|tracker)\b/i.test(lower)) {
    return 'mis';
  }
  return 'other';
}

export function misSortKey(fileName: string): number {
  const m = (fileName || '').toLowerCase().match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s*(20\d{2})\b/);
  if (!m) return Number.MAX_SAFE_INTEGER;
  const year = Number(m[2]) || 0;
  const month = MONTH_ORDER[m[1]] || 99;
  return year * 100 + month;
}

const CATEGORY_RANK: Record<SourceCategory, number> = {
  mis: 0,
  policy: 1,
  cam: 2,
  avg_rates: 3,
  other: 4,
};

export function resolveSourceCategory(item: { file_name?: string; name?: string; category?: SourceCategory }): SourceCategory {
  const inferred = classifySourceCategory(item.file_name || item.name || '');
  if (item.category && !(item.category === 'other' && inferred !== 'other')) {
    return item.category;
  }
  return inferred;
}

export function sortSourcesByCategory<T extends { file_name: string; category?: SourceCategory }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const ca = a.category ?? classifySourceCategory(a.file_name);
    const cb = b.category ?? classifySourceCategory(b.file_name);
    if (ca !== cb) return CATEGORY_RANK[ca] - CATEGORY_RANK[cb];
    if (ca === 'mis') {
      const ka = misSortKey(a.file_name);
      const kb = misSortKey(b.file_name);
      if (ka !== kb) return ka - kb;
    }
    return a.file_name.toLowerCase().localeCompare(b.file_name.toLowerCase());
  });
}
