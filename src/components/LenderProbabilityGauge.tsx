import React, { useMemo, useState } from 'react';
import { Award, TrendingUp } from 'lucide-react';
import {
  parseLenderProbabilityRanking,
  type LenderProbabilityEntry,
} from '../utils/probabilityParser';

interface LenderProbabilityGaugeProps {
  markdown: string;
}

const ZONES: Array<{
  label: string;
  startPct: number;
  endPct: number;
  color: string;
  textColor: string;
}> = [
  { label: 'WORST', startPct: 0, endPct: 20, color: '#dc2626', textColor: 'text-red-300' },
  { label: 'POOR', startPct: 20, endPct: 40, color: '#ea580c', textColor: 'text-orange-300' },
  { label: 'FAIR', startPct: 40, endPct: 60, color: '#eab308', textColor: 'text-amber-300' },
  { label: 'GOOD', startPct: 60, endPct: 80, color: '#84cc16', textColor: 'text-lime-300' },
  { label: 'BEST', startPct: 80, endPct: 100, color: '#10b981', textColor: 'text-emerald-300' },
];

function zoneForScore(score: number) {
  if (score >= 80) return ZONES[4];
  if (score >= 60) return ZONES[3];
  if (score >= 40) return ZONES[2];
  if (score >= 20) return ZONES[1];
  return ZONES[0];
}

function polarToCartesian(cx: number, cy: number, r: number, pct: number): { x: number; y: number } {
  // pct 0 -> PI (left), pct 50 -> PI/2 (top), pct 100 -> 0 (right)
  const rad = Math.PI * (1 - pct / 100);
  return {
    x: cx + r * Math.cos(rad),
    y: cy - r * Math.sin(rad),
  };
}

function describeAnnularSector(
  cx: number,
  cy: number,
  rOuter: number,
  rInner: number,
  startPct: number,
  endPct: number
): string {
  const pad = 0.7; // small clean gap between color blocks
  const a0 = Math.min(endPct, startPct + pad);
  const a1 = Math.max(startPct, endPct - pad);

  const pOuterStart = polarToCartesian(cx, cy, rOuter, a0);
  const pOuterEnd = polarToCartesian(cx, cy, rOuter, a1);
  const pInnerEnd = polarToCartesian(cx, cy, rInner, a1);
  const pInnerStart = polarToCartesian(cx, cy, rInner, a0);

  return [
    `M ${pOuterStart.x.toFixed(2)} ${pOuterStart.y.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 0 1 ${pOuterEnd.x.toFixed(2)} ${pOuterEnd.y.toFixed(2)}`,
    `L ${pInnerEnd.x.toFixed(2)} ${pInnerEnd.y.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 0 0 ${pInnerStart.x.toFixed(2)} ${pInnerStart.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

export const LenderProbabilityGauge: React.FC<LenderProbabilityGaugeProps> = ({ markdown }) => {
  const parsed = useMemo(() => parseLenderProbabilityRanking(markdown), [markdown]);
  const [selectedIdx, setSelectedIdx] = useState(0);

  if (!parsed || parsed.entries.length < 2) return null;

  const { entries, unscored } = parsed;
  const safeIdx = selectedIdx >= 0 && selectedIdx < entries.length ? selectedIdx : 0;
  const active: LenderProbabilityEntry = entries[safeIdx];
  const activeZone = zoneForScore(active.score);

  // Needle SVG rotation angle: 0% -> -90deg (left), 50% -> 0deg (up), 100% -> +90deg (right)
  const needleDeg = -90 + (Math.max(0, Math.min(100, active.score)) / 100) * 180;

  const cx = 160;
  const cy = 148;
  const rOuter = 128;
  const rInner = 82;
  const rLabel = 105;

  return (
    <div className="rounded-2xl border border-teal-400/20 bg-gradient-to-br from-[#0a1816]/95 via-[#071110]/95 to-[#050b0b]/95 p-4 sm:p-5 space-y-4 shadow-[0_12px_36px_rgba(0,0,0,0.4)]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/[0.08]">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-teal-500/15 border border-teal-400/35 flex items-center justify-center text-teal-300">
            <TrendingUp className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-sm font-bold text-white leading-tight">
              Best-to-Worst Lender Approval Probability Meter
            </h4>
            <p className="text-[11px] text-zinc-400">
              Click or hover any lender below to swing the gauge dial ({entries.length} policy-evaluated lenders)
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-200">
          <Award className="w-3 h-3" />
          Top Fit: {entries[0].lender} ({entries[0].score}%)
        </span>
      </div>

      {/* Main Split: Speedometer Dial (left) + Best-to-Worst Lender Bars (right) */}
      <div className="grid grid-cols-1 lg:grid-cols-[320px_minmax(0,1fr)] gap-4 items-center">
        {/* Speedometer Gauge Dial */}
        <div className="rounded-xl border border-white/[0.08] bg-black/35 p-3.5 flex flex-col items-center">
          <svg viewBox="0 0 320 176" className="w-full max-w-[300px] overflow-visible select-none" aria-hidden="true">
            {/* Soft outer halo */}
            <defs>
              <filter id="needleShadow" x="-30%" y="-30%" width="160%" height="160%">
                <feDropShadow dx="0" dy="2" stdDeviation="2.5" floodColor="rgba(0,0,0,0.75)" />
              </filter>
            </defs>

            {/* 5 Performance Color Sectors */}
            {ZONES.map((z) => {
              const isActiveZone = activeZone.label === z.label;
              const midPct = (z.startPct + z.endPct) / 2;
              const labelPos = polarToCartesian(cx, cy, rLabel, midPct);
              const rotText = -90 + (midPct / 100) * 180;
              return (
                <g key={z.label}>
                  <path
                    d={describeAnnularSector(cx, cy, rOuter, rInner, z.startPct, z.endPct)}
                    fill={z.color}
                    fillOpacity={isActiveZone ? 0.96 : 0.68}
                    stroke={isActiveZone ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.12)'}
                    strokeWidth={isActiveZone ? 1.5 : 0.75}
                    className="transition-all duration-300"
                  />
                  <text
                    x={labelPos.x}
                    y={labelPos.y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    transform={`rotate(${rotText.toFixed(1)}, ${labelPos.x.toFixed(2)}, ${labelPos.y.toFixed(2)})`}
                    fill="#ffffff"
                    fontSize="8.5"
                    fontWeight="800"
                    letterSpacing="0.8"
                    style={{ textShadow: '0 1px 2px rgba(0,0,0,0.75)' }}
                  >
                    {z.label}
                  </text>
                </g>
              );
            })}

            {/* Subtle inner scale ticks */}
            {[0, 20, 40, 60, 80, 100].map((pct) => {
              const p1 = polarToCartesian(cx, cy, rInner - 3, pct);
              const p2 = polarToCartesian(cx, cy, rInner - 9, pct);
              return (
                <line
                  key={pct}
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  stroke="rgba(255,255,255,0.35)"
                  strokeWidth="1.2"
                />
              );
            })}

            {/* End Labels */}
            <text x="26" y="164" fill="#fca5a5" fontSize="9" fontWeight="600" textAnchor="middle">
              0% Worst
            </text>
            <text x="160" y="12" fill="#fde68a" fontSize="9" fontWeight="600" textAnchor="middle">
              50%
            </text>
            <text x="294" y="164" fill="#6ee7b7" fontSize="9" fontWeight="600" textAnchor="middle">
              100% Best
            </text>

            {/* Animated Speedometer Needle */}
            <g
              transform={`rotate(${needleDeg.toFixed(1)}, ${cx}, ${cy})`}
              style={{ transition: 'transform 0.55s cubic-bezier(0.22, 1, 0.36, 1)' }}
              filter="url(#needleShadow)"
            >
              <polygon
                points={`${cx - 5},${cy} ${cx},${cy - 98} ${cx + 5},${cy}`}
                fill="#f8fafc"
              />
              <circle cx={cx} cy={cy} r="10.5" fill="#0f172a" stroke="#f8fafc" strokeWidth="3.5" />
            </g>
          </svg>

          {/* Active Lender Readout */}
          <div className="w-full text-center space-y-1.5 pt-1 border-t border-white/[0.08]">
            <div className="flex items-center justify-center gap-2">
              {active.logoUrl && (
                <span className="h-6 w-12 rounded-md bg-white px-1.5 py-0.5 inline-flex items-center justify-center shrink-0">
                  <img
                    src={active.logoUrl}
                    alt={active.lender}
                    className="w-full h-full object-contain object-center"
                  />
                </span>
              )}
              <span className="text-sm font-bold text-white truncate">
                #{active.rank} {active.lender}
              </span>
            </div>
            <div className="flex items-center justify-center gap-2">
              <span className="text-2xl font-extrabold text-white tabular-nums">{active.score}%</span>
              <span
                className={`rounded-full border border-white/15 bg-white/[0.06] px-2 py-0.5 text-[11px] font-semibold ${activeZone.textColor}`}
              >
                {active.tier} Fit
              </span>
            </div>
            <div className="text-[11px] text-zinc-400 line-clamp-2 leading-snug px-1">
              {active.reason || active.label}
            </div>
          </div>
        </div>

        {/* Best -> Worst Ordered Lender Ladder */}
        <div className="space-y-1.5">
          {entries.map((entry, idx) => {
            const z = zoneForScore(entry.score);
            const selected = idx === safeIdx;
            return (
              <button
                key={entry.lender}
                type="button"
                onClick={() => setSelectedIdx(idx)}
                onMouseEnter={() => setSelectedIdx(idx)}
                className={`w-full text-left rounded-xl border px-3 py-2 transition-all flex items-center gap-3 ${
                  selected
                    ? 'border-teal-400/50 bg-teal-500/15 shadow-[0_0_16px_rgba(20,184,166,0.18)]'
                    : 'border-white/[0.07] bg-black/25 hover:bg-white/[0.05] hover:border-white/[0.15]'
                }`}
              >
                <span className="text-[11px] font-mono text-zinc-400 w-5 shrink-0 tabular-nums">
                  #{entry.rank}
                </span>

                {entry.logoUrl ? (
                  <span className="h-6 w-12 rounded-md bg-white/95 px-1.5 py-0.5 flex items-center justify-center shrink-0">
                    <img
                      src={entry.logoUrl}
                      alt={entry.lender}
                      className="w-full h-full object-contain object-center"
                    />
                  </span>
                ) : (
                  <span className="h-6 w-12 rounded-md bg-white/[0.08] border border-white/15 px-1 text-[10px] font-bold text-zinc-200 flex items-center justify-center shrink-0 truncate">
                    {entry.lender.slice(0, 6)}
                  </span>
                )}

                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-white truncate">{entry.lender}</span>
                    <span className={`font-bold tabular-nums shrink-0 ${z.textColor}`}>
                      {entry.score}% · {entry.tier}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-white/[0.08] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${Math.max(4, Math.min(100, entry.score))}%`,
                        backgroundColor: z.color,
                      }}
                    />
                  </div>
                </div>
              </button>
            );
          })}

          {unscored.length > 0 && (
            <div className="pt-1.5 text-[11px] text-zinc-500 flex flex-wrap items-center gap-1.5">
              <span>Not scored (Policy not uploaded):</span>
              {unscored.map((u) => (
                <span
                  key={u.lender}
                  className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-zinc-400"
                >
                  {u.lender}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
