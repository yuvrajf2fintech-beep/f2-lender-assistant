import React, { useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, RotateCw, Search } from 'lucide-react';
import { api } from '../api';
import { mergePartnersWithLiveKb, type BankingPartnerCardData } from '../bankingPartners';
import type { ExtraInterestRateRow } from '../types';

interface InterestRatesPageProps {
  partners: BankingPartnerCardData[];
  kbSyncedAt?: string;
  onRefreshLatestKb?: () => Promise<{ count: number; syncedAt: string }>;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

type RateFilterMode = 'all' | 'professional' | 'personal' | 'business';

interface UnifiedRateRow {
  id: string;
  name: string;
  classification: string;
  logoUrl?: string;
  avgProf: string;
  avgPers: string;
  avgBus: string;
}

function cleanCell(raw?: string): string {
  if (!raw || raw === '—') return '—';
  return raw;
}

export const InterestRatesPage: React.FC<InterestRatesPageProps> = ({
  partners,
  kbSyncedAt,
  onRefreshLatestKb,
  onToast,
}) => {
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<RateFilterMode>('all');
  const [refreshing, setRefreshing] = useState(false);
  const [livePartners, setLivePartners] = useState<BankingPartnerCardData[]>(partners);
  const [extraRows, setExtraRows] = useState<ExtraInterestRateRow[]>([]);
  const [syncedAt, setSyncedAt] = useState<string>(kbSyncedAt || '');

  useEffect(() => {
    setLivePartners(partners);
  }, [partners]);

  const loadInterestRates = async () => {
    try {
      const res = await api.getInterestRates();
      setLivePartners(mergePartnersWithLiveKb(res.partners));
      setExtraRows(res.extraRows || []);
      setSyncedAt(res.syncedAt || '');
    } catch {
      // Keep existing partners props if unavailable
    }
  };

  useEffect(() => {
    loadInterestRates();
  }, []);

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      if (onRefreshLatestKb) {
        await onRefreshLatestKb();
      }
      await loadInterestRates();
      onToast('Interest rates table refreshed from Knowledge Base.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setRefreshing(false);
    }
  };

  const rows: UnifiedRateRow[] = useMemo(() => {
    const partnerRows: UnifiedRateRow[] = livePartners.map((p) => {
      const parts = p.loanPartitions || [];
      const profPart = parts.find((x) => x.key === 'professional');
      const persPart = parts.find((x) => x.key === 'personal');
      const busPart = parts.find((x) => x.key === 'business');

      let resolvedAvgProf = profPart?.rateSource === 'avg_rates' ? profPart.rate : '—';
      let resolvedAvgPers = persPart?.rateSource === 'avg_rates' ? persPart.rate : '—';
      let resolvedAvgBus = busPart?.rateSource === 'avg_rates' ? busPart.rate : '—';

      if (p.avgInterestRateDetail) {
        const segments = p.avgInterestRateDetail.split(/[·,]/).map((s) => s.trim());
        for (const seg of segments) {
          const mProf = seg.match(/^(?:Professional|Prof)[^:]*:\s*(.+)$/i);
          const mPers = seg.match(/^(?:Personal|Pers)[^:]*:\s*(.+)$/i);
          const mBus = seg.match(/^(?:Business|Bus)[^:]*:\s*(.+)$/i);
          if (mProf && resolvedAvgProf === '—') resolvedAvgProf = mProf[1].trim();
          if (mPers && resolvedAvgPers === '—') resolvedAvgPers = mPers[1].trim();
          if (mBus && resolvedAvgBus === '—') resolvedAvgBus = mBus[1].trim();
        }
      }

      return {
        id: p.id,
        name: p.name,
        classification: p.classification,
        logoUrl: p.logoUrl,
        avgProf: cleanCell(resolvedAvgProf),
        avgPers: cleanCell(resolvedAvgPers),
        avgBus: cleanCell(resolvedAvgBus),
      };
    });

    const extra: UnifiedRateRow[] = extraRows.map((e) => ({
      id: e.id,
      name: e.name,
      classification: e.classification,
      avgProf: cleanCell(e.avgProf),
      avgPers: cleanCell(e.avgPers),
      avgBus: cleanCell(e.avgBus),
    }));

    return [...partnerRows, ...extra].sort((a, b) => a.name.localeCompare(b.name));
  }, [livePartners, extraRows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (filterMode === 'professional' && r.avgProf === '—') return false;
      if (filterMode === 'personal' && r.avgPers === '—') return false;
      if (filterMode === 'business' && r.avgBus === '—') return false;

      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.classification.toLowerCase().includes(q) ||
        r.avgProf.toLowerCase().includes(q) ||
        r.avgPers.toLowerCase().includes(q) ||
        r.avgBus.toLowerCase().includes(q)
      );
    });
  }, [rows, filterMode, search]);

  const stats = useMemo(() => {
    const profCount = rows.filter((r) => r.avgProf !== '—').length;
    const persCount = rows.filter((r) => r.avgPers !== '—').length;
    const busCount = rows.filter((r) => r.avgBus !== '—').length;
    return { total: rows.length, profCount, persCount, busCount };
  }, [rows]);

  const handleExportCsv = () => {
    const esc = (v: string) => `"${v.replace(/\r?\n/g, ' ; ').replace(/"/g, '""')}"`;
    const header = [
      'Bank / NBFC',
      'Classification',
      'Professional',
      'Personal',
      'Business',
    ];
    const lines = [
      header.map(esc).join(','),
      ...filteredRows.map((r) =>
        [r.name, r.classification, r.avgProf, r.avgPers, r.avgBus].map(esc).join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'f2-interest-rates.csv';
    a.click();
    URL.revokeObjectURL(url);
    onToast('Downloaded interest rates CSV.', 'success');
  };

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-white">Interest Rates</h1>
          <p className="text-sm text-zinc-400 mt-0.5">
            Bank and NBFC interest rates across <strong className="text-cyan-200 font-semibold">Professional</strong>,{' '}
            <strong className="text-cyan-200 font-semibold">Personal</strong>, and{' '}
            <strong className="text-cyan-200 font-semibold">Business</strong> loans.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.12] px-3 py-2 text-xs font-medium text-zinc-200 transition-colors"
          >
            <Download className="w-3.5 h-3.5 text-teal-300" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-teal-500 hover:to-emerald-500 px-3.5 py-2 text-xs font-semibold text-white shadow-[0_4px_16px_rgba(20,184,166,0.28)] disabled:opacity-60 transition-all"
          >
            <RotateCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Syncing KB…' : 'Refresh from KB'}</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border border-white/[0.09] bg-white/[0.04] backdrop-blur-md px-4 py-3.5">
          <div className="text-xs font-medium text-zinc-400">Banks &amp; NBFCs</div>
          <div className="text-2xl font-bold text-white tabular-nums mt-1">{stats.total}</div>
          <div className="text-xs text-zinc-500 mt-0.5">
            {syncedAt ? `Synced ${syncedAt.split(' ')[1] || syncedAt}` : 'tracked lenders'}
          </div>
        </div>
        <div className="rounded-2xl border border-cyan-400/20 bg-cyan-500/[0.06] backdrop-blur-md px-4 py-3.5">
          <div className="text-xs font-medium text-cyan-200/80">Professional Loan</div>
          <div className="text-2xl font-bold text-cyan-200 tabular-nums mt-1">{stats.profCount}</div>
          <div className="text-xs text-zinc-400 mt-0.5">lenders with rates</div>
        </div>
        <div className="rounded-2xl border border-cyan-400/20 bg-cyan-500/[0.06] backdrop-blur-md px-4 py-3.5">
          <div className="text-xs font-medium text-cyan-200/80">Personal Loan</div>
          <div className="text-2xl font-bold text-cyan-200 tabular-nums mt-1">{stats.persCount}</div>
          <div className="text-xs text-zinc-400 mt-0.5">lenders with rates</div>
        </div>
        <div className="rounded-2xl border border-cyan-400/20 bg-cyan-500/[0.06] backdrop-blur-md px-4 py-3.5">
          <div className="text-xs font-medium text-cyan-200/80">Business Loan</div>
          <div className="text-2xl font-bold text-cyan-200 tabular-nums mt-1">{stats.busCount}</div>
          <div className="text-xs text-zinc-400 mt-0.5">lenders with rates</div>
        </div>
      </div>

      {/* Table Card */}
      <div className="rounded-2xl border border-white/[0.1] bg-white/[0.04] backdrop-blur-xl p-4 sm:p-6 space-y-4 shadow-[0_14px_40px_rgba(0,0,0,0.35)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-white">Interest Rates</h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Rates updated automatically from the latest Knowledge Base interest-rate sheet.
            </p>
          </div>
        </div>

        {/* Filter Pills + Search */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `All Banks (${rows.length})` },
                { id: 'professional', label: 'Professional' },
                { id: 'personal', label: 'Personal' },
                { id: 'business', label: 'Business' },
              ] as Array<{ id: RateFilterMode; label: string }>
            ).map((tab) => {
              const active = filterMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterMode(tab.id)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    active
                      ? 'border-teal-400/55 bg-teal-500/20 text-teal-200 font-semibold'
                      : 'border-white/[0.09] bg-black/25 text-zinc-300 hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="relative w-full lg:w-72">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search bank or rate…"
              className="w-full rounded-xl border border-white/[0.12] bg-black/35 pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-zinc-500 focus:border-teal-400/60 focus:outline-none"
            />
          </div>
        </div>

        {/* Main Table */}
        <div className="overflow-x-auto rounded-xl border border-white/[0.09]">
          <table className="min-w-full border-collapse text-left text-sm">
            <thead className="bg-white/[0.05] border-b border-white/[0.09] text-xs text-zinc-200">
              <tr>
                <th className="px-4 py-3 font-semibold min-w-[220px]">Bank / NBFC</th>
                <th className="px-4 py-3 font-semibold min-w-[145px]">Professional</th>
                <th className="px-4 py-3 font-semibold min-w-[145px]">Personal</th>
                <th className="px-4 py-3 font-semibold min-w-[145px]">Business</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.07] bg-black/25">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-xs text-zinc-400">
                    No matching banks found for your filter.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => (
                  <tr key={row.id} className="hover:bg-white/[0.04] align-middle transition-colors">
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-2.5">
                        {row.logoUrl ? (
                          <div className="w-11 h-7 rounded-md bg-white/95 border border-white/25 px-1 py-0.5 flex items-center justify-center shrink-0 shadow-sm">
                            <img
                              src={row.logoUrl}
                              alt={row.name}
                              className="w-full h-full object-contain object-center"
                              loading="lazy"
                            />
                          </div>
                        ) : (
                          <div className="w-11 h-7 rounded-md bg-white/[0.08] border border-white/15 flex items-center justify-center shrink-0">
                            <FileSpreadsheet className="w-3.5 h-3.5 text-zinc-300" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="font-semibold text-white leading-snug">{row.name}</div>
                          <div className="text-[11px] text-zinc-400">{row.classification}</div>
                        </div>
                      </div>
                    </td>

                    <td className="px-4 py-3.5 tabular-nums text-xs">
                      {row.avgProf !== '—' ? (
                        <span className="font-semibold text-cyan-200">{row.avgProf}</span>
                      ) : (
                        <span className="text-zinc-500">—</span>
                      )}
                    </td>

                    <td className="px-4 py-3.5 tabular-nums text-xs">
                      {row.avgPers !== '—' ? (
                        <span className="font-semibold text-cyan-200">{row.avgPers}</span>
                      ) : (
                        <span className="text-zinc-500">—</span>
                      )}
                    </td>

                    <td className="px-4 py-3.5 tabular-nums text-xs">
                      {row.avgBus !== '—' ? (
                        <span className="font-semibold text-cyan-200">{row.avgBus}</span>
                      ) : (
                        <span className="text-zinc-500">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
