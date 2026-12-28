import React, { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, ArrowRight, LayoutGrid, RotateCw, Sparkles } from 'lucide-react';
import { BANKING_PARTNERS, hasDocumentedPolicyRate, type BankingPartnerCardData } from '../bankingPartners';
import type { PartnerLoanPartition, PartnerLoanPartitionKey } from '../types';

type PartitionFilter = 'all' | PartnerLoanPartitionKey;

const PARTITION_TABS: Array<{ id: PartitionFilter; label: string }> = [
  { id: 'all', label: 'All Loans' },
  { id: 'professional', label: 'Professional' },
  { id: 'personal', label: 'Personal' },
  { id: 'business', label: 'Business' },
];

function getDefaultPartitions(partner: BankingPartnerCardData): PartnerLoanPartition[] {
  if (partner.loanPartitions && partner.loanPartitions.length === 3) {
    return partner.loanPartitions;
  }
  const hasPolicyRate = partner.interestRateSource
    ? partner.interestRateSource === 'policy'
    : hasDocumentedPolicyRate(partner.minInterestRate);
  return [
    {
      key: 'professional',
      label: 'Professional',
      available: true,
      rate: hasPolicyRate ? partner.minInterestRate || '—' : partner.avgInterestRate || '—',
      rateSource: hasPolicyRate ? 'policy' : partner.avgInterestRate ? 'avg_rates' : 'none',
      hasPolicy: Boolean(partner.hasKbEvidence ?? true),
    },
    {
      key: 'personal',
      label: 'Personal',
      available: false,
      rate: '—',
      rateSource: 'none',
      hasPolicy: false,
    },
    {
      key: 'business',
      label: 'Business',
      available: false,
      rate: '—',
      rateSource: 'none',
      hasPolicy: false,
    },
  ];
}

function getPartnerPartition(
  partner: BankingPartnerCardData,
  key: PartnerLoanPartitionKey
): PartnerLoanPartition {
  const parts = getDefaultPartitions(partner);
  return parts.find((p) => p.key === key) || parts[0];
}

interface PartnerCardCarouselProps {
  partners?: BankingPartnerCardData[];
  activeIndex?: number;
  syncedAt?: string;
  isRefreshing?: boolean;
  onActiveChange?: (index: number, partner: BankingPartnerCardData) => void;
  onAskPartner?: (prompt: string) => void;
  onRefreshFromKb?: (partner: BankingPartnerCardData) => void | Promise<void>;
}

function circularDelta(index: number, activeIndex: number, length: number): number {
  let diff = ((index - activeIndex) % length + length) % length;
  if (diff > Math.floor(length / 2)) diff -= length;
  return diff;
}

export const PartnerCardCarousel: React.FC<PartnerCardCarouselProps> = ({
  partners = BANKING_PARTNERS,
  activeIndex: controlledIndex,
  syncedAt,
  isRefreshing = false,
  onActiveChange,
  onAskPartner,
  onRefreshFromKb,
}) => {
  const [internalIndex, setInternalIndex] = useState(0);
  const [partitionFilter, setPartitionFilter] = useState<PartitionFilter>('all');
  const [localRefreshing, setLocalRefreshing] = useState(false);
  const busyRefreshing = isRefreshing || localRefreshing;

  const partitionCounts = useMemo(() => {
    return {
      all: partners.length,
      professional: partners.filter((p) => getPartnerPartition(p, 'professional').available).length,
      personal: partners.filter((p) => getPartnerPartition(p, 'personal').available).length,
      business: partners.filter((p) => getPartnerPartition(p, 'business').available).length,
    };
  }, [partners]);

  const visibleEntries = useMemo(() => {
    const mapped = partners.map((partner, originalIdx) => ({ partner, originalIdx }));
    if (partitionFilter === 'all') return mapped;
    const filtered = mapped.filter(({ partner }) => getPartnerPartition(partner, partitionFilter).available);
    return filtered.length > 0 ? filtered : mapped;
  }, [partners, partitionFilter]);

  const totalCount = partners.length;
  const count = visibleEntries.length;
  const rawOriginalIdx = typeof controlledIndex === 'number'
    ? ((controlledIndex % Math.max(1, totalCount)) + totalCount) % Math.max(1, totalCount)
    : internalIndex;

  const activeVisIdx = useMemo(() => {
    const found = visibleEntries.findIndex((e) => e.originalIdx === rawOriginalIdx);
    return found >= 0 ? found : 0;
  }, [visibleEntries, rawOriginalIdx]);

  const setActive = (nextVisRaw: number) => {
    const nextVis = ((nextVisRaw % count) + count) % count;
    const target = visibleEntries[nextVis];
    if (!target) return;
    if (typeof controlledIndex !== 'number') {
      setInternalIndex(target.originalIdx);
    }
    onActiveChange?.(target.originalIdx, target.partner);
  };

  const handlePartitionSelect = (nextPart: PartitionFilter) => {
    setPartitionFilter(nextPart);
    if (nextPart !== 'all') {
      const nextVisible = partners
        .map((partner, originalIdx) => ({ partner, originalIdx }))
        .filter(({ partner }) => getPartnerPartition(partner, nextPart).available);
      if (nextVisible.length > 0 && !nextVisible.some((e) => e.originalIdx === rawOriginalIdx)) {
        const first = nextVisible[0];
        if (typeof controlledIndex !== 'number') {
          setInternalIndex(first.originalIdx);
        }
        onActiveChange?.(first.originalIdx, first.partner);
      }
    }
  };

  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [tilt, setTilt] = useState<{ x: number; y: number; sheenX: number; sheenY: number }>({
    x: 0,
    y: 0,
    sheenX: 50,
    sheenY: 50,
  });
  const [viewMode, setViewMode] = useState<'carousel' | 'grid'>('carousel');

  const activeEntry = visibleEntries[activeVisIdx] || visibleEntries[0];
  const activePartner = activeEntry?.partner || partners[0];

  const rotateBy = (step: number) => {
    setActive(activeVisIdx + step);
  };

  const handleRefreshFromKbClick = async () => {
    if (busyRefreshing || !onRefreshFromKb) return;
    setLocalRefreshing(true);
    try {
      await onRefreshFromKb(activePartner);
    } finally {
      setLocalRefreshing(false);
    }
  };

  const orderedCards = useMemo(
    () =>
      visibleEntries.map(({ partner, originalIdx }, visIdx) => ({
        partner,
        idx: visIdx,
        originalIdx,
        delta: circularDelta(visIdx, activeVisIdx, count),
      })),
    [visibleEntries, activeVisIdx, count]
  );

  const handleCardMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
    setTilt({
      x: (0.5 - ny) * 10,
      y: (nx - 0.5) * 12,
      sheenX: Math.round(nx * 100),
      sheenY: Math.round(ny * 100),
    });
  };

  const resetTilt = () => {
    setHoveredIdx(null);
    setTilt({ x: 0, y: 0, sheenX: 50, sheenY: 50 });
  };

  return (
    <div className="rounded-2xl border border-white/[0.11] bg-gradient-to-b from-[#0b1918]/90 via-[#081212]/95 to-[#060d0d]/95 p-4 sm:p-5 space-y-4 overflow-hidden shadow-[0_18px_48px_rgba(0,0,0,0.45)]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleRefreshFromKbClick}
              disabled={busyRefreshing || !onRefreshFromKb}
              title="Refresh partner cards & policies from the latest Knowledge Base"
              className="inline-flex items-center gap-1.5 rounded-full border border-teal-400/40 bg-teal-500/15 hover:bg-teal-500/30 hover:border-teal-300/70 active:scale-95 px-2.5 py-0.5 text-[11px] font-semibold text-teal-200 transition-all cursor-pointer disabled:opacity-60"
            >
              <RotateCw className={`w-3 h-3 text-teal-300 ${busyRefreshing ? 'animate-spin' : ''}`} />
              <span>{busyRefreshing ? 'Syncing KB & Policies…' : 'F2 Banking Partners'}</span>
            </button>
            <span className="text-xs text-zinc-400 tabular-nums">
              {count === totalCount ? `${count} verified partners` : `${count} of ${totalCount} partners (${partitionFilter})`}
              {syncedAt ? ` · KB synced` : ''}
            </span>
          </div>
          <h3 className="text-base sm:text-lg font-bold text-white mt-1">
            Interactive Circular Partner Deck
          </h3>
        </div>

        <button
          type="button"
          onClick={() => setViewMode((m) => (m === 'carousel' ? 'grid' : 'carousel'))}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.12] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors"
        >
          <LayoutGrid className="w-3.5 h-3.5 text-teal-300" />
          <span>{viewMode === 'carousel' ? `View all ${count}` : 'Circular deck'}</span>
        </button>
      </div>

      {/* Business / Professional / Personal Loan Partition Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {PARTITION_TABS.map((tab) => {
            const active = partitionFilter === tab.id;
            const tabCount = partitionCounts[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handlePartitionSelect(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  active
                    ? 'border-teal-400/55 bg-teal-500/20 text-teal-200 font-semibold shadow-sm'
                    : 'border-white/[0.09] bg-black/25 text-zinc-300 hover:bg-white/[0.08] hover:text-white'
                }`}
              >
                <span>{tab.label}</span>
                <span className="rounded-full bg-white/[0.09] px-1.5 py-0.2 text-[10.5px] tabular-nums text-zinc-200">
                  {tabCount}
                </span>
              </button>
            );
          })}
        </div>
        <span className="text-[11px] text-zinc-400 hidden sm:inline">
          <span className="text-amber-200/90">Amber</span> = Policy · <span className="text-cyan-200/90">Cyan</span> = Interest Rate sheet
        </span>
      </div>

      {viewMode === 'carousel' ? (
        <>
          {/* 3D Circular Arc Stage */}
          <div
            className="relative mx-auto h-[462px] sm:h-[476px] w-full flex items-center justify-center overflow-hidden"
            style={{ perspective: '1200px' }}
          >
            {/* Subtle circular orbit ring behind cards */}
            <div
              className="pointer-events-none absolute w-[540px] h-[540px] rounded-full border border-teal-400/10"
              style={{
                top: '56%',
                transform: `translateY(-50%) rotate(${activeVisIdx * -(360 / Math.max(1, count))}deg)`,
                transition: 'transform 0.65s cubic-bezier(0.22, 1, 0.36, 1)',
                background:
                  'radial-gradient(circle at 50% 50%, rgba(45, 212, 191, 0.05) 0%, transparent 65%)',
              }}
            />

            {orderedCards.map(({ partner, idx, delta }) => {
              const absD = Math.abs(delta);
              const isCenter = delta === 0;
              const isHovered = hoveredIdx === idx;
              const hiddenBack = absD > 2;

              // Circular arc coordinates so cards sweep along a curved ring when rotating
              const arcAngleRad = delta * 0.44;
              const radiusX = 430;
              const arcX = Math.sin(arcAngleRad) * radiusX;
              const arcY = (1 - Math.cos(arcAngleRad)) * 185;
              const rotateZ = delta * 7.5;
              const rotateY = delta * -18;
              const scale = isCenter
                ? isHovered
                  ? 1.03
                  : 1
                : absD === 1
                ? isHovered
                  ? 0.91
                  : 0.85
                : absD === 2
                ? 0.7
                : 0.52;

              const blurPx = isCenter ? 0 : absD === 1 ? (isHovered ? 0.6 : 2.6) : 5.5;
              const opacity = hiddenBack ? 0 : isCenter ? 1 : absD === 1 ? (isHovered ? 0.98 : 0.86) : 0.42;
              const zIndex = isCenter ? 30 : 25 - absD * 6;

              return (
                <motion.div
                  key={partner.id}
                  initial={false}
                  animate={{
                    x: arcX,
                    y: isCenter && isHovered ? arcY - 8 : arcY,
                    scale,
                    rotateZ,
                    rotateY: isCenter && isHovered ? tilt.y : rotateY,
                    rotateX: isCenter && isHovered ? tilt.x : 0,
                    opacity,
                    filter: `blur(${blurPx}px)`,
                  }}
                  transition={{
                    type: 'spring',
                    stiffness: 230,
                    damping: 26,
                    mass: 0.85,
                  }}
                  style={{
                    zIndex,
                    transformStyle: 'preserve-3d',
                    pointerEvents: hiddenBack ? 'none' : 'auto',
                  }}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onMouseMove={isCenter ? handleCardMouseMove : undefined}
                  onMouseLeave={resetTilt}
                  onClick={() => {
                    if (!isCenter && !hiddenBack) {
                      rotateBy(delta);
                    }
                  }}
                  className={`absolute w-[284px] sm:w-[318px] h-[430px] sm:h-[444px] rounded-[24px] border p-5 flex flex-col justify-between select-none overflow-hidden transition-shadow duration-300 ${
                    isCenter
                      ? 'border-white/30 cursor-default shadow-[0_24px_60px_rgba(0,0,0,0.65)]'
                      : 'border-white/15 cursor-pointer shadow-[0_14px_34px_rgba(0,0,0,0.45)]'
                  }`}
                >
                  {/* Mesh aurora background inspired by reference hover card */}
                  <div
                    className="pointer-events-none absolute inset-0"
                    style={{ background: partner.gradient }}
                  />
                  {/* Interactive hover radial spotlight */}
                  <div
                    className="pointer-events-none absolute inset-0 transition-opacity duration-300"
                    style={{
                      opacity: isHovered ? 0.9 : 0.35,
                      background: `radial-gradient(circle at ${tilt.sheenX}% ${tilt.sheenY}%, rgba(255,255,255,0.22) 0%, transparent 55%)`,
                    }}
                  />
                  {/* Subtle glass bottom contrast overlay for legibility */}
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/80 via-black/35 to-transparent" />

                  {/* Top Row: Classification & Position */}
                  <div className="relative z-10 flex items-center justify-between gap-2">
                    <span className="rounded-full border border-white/25 bg-black/35 backdrop-blur-md px-2.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wider text-white/95">
                      {partner.classification}
                    </span>
                    <span className="rounded-full bg-black/35 border border-white/15 px-2 py-0.5 text-[11px] font-mono text-white/80 tabular-nums">
                      {idx + 1} / {count}
                    </span>
                  </div>

                  {/* Center Logo Plaque */}
                  <div className="relative z-10 flex items-center justify-center my-2">
                    <motion.div
                      animate={{ scale: isCenter && isHovered ? 1.05 : 1 }}
                      transition={{ duration: 0.2 }}
                      className="w-full max-w-[215px] h-[74px] rounded-2xl border border-white/40 bg-white/95 px-4 py-2.5 flex items-center justify-center shadow-[0_10px_28px_rgba(0,0,0,0.35)]"
                    >
                      <img
                        src={partner.logoUrl}
                        alt={`${partner.name} logo`}
                        className="w-full h-full object-contain object-center"
                        loading="lazy"
                      />
                    </motion.div>
                  </div>

                  {/* Partner Name, Policy Summary & Metrics */}
                  <div className="relative z-10 space-y-2.5">
                    <div>
                      <h4 className="text-lg font-bold text-white leading-tight drop-shadow-sm">
                        {partner.name}
                      </h4>
                      <p className="text-xs text-white/80 mt-0.5 line-clamp-2 leading-snug">
                        {partner.tagline}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                      <div className="rounded-xl bg-black/45 border border-white/15 px-2.5 py-1.5 backdrop-blur-sm">
                        <div className="text-[10px] text-white/60">Ticket / Scope</div>
                        <div className="font-semibold text-white truncate" title={partner.loanRange}>
                          {partner.loanRange}
                        </div>
                      </div>
                      <div className="rounded-xl bg-black/45 border border-white/15 px-2.5 py-1.5 backdrop-blur-sm">
                        {(() => {
                          if (partitionFilter !== 'all') {
                            const part = getPartnerPartition(partner, partitionFilter);
                            const tooltip = `${part.label}: ${part.rate} (${
                              part.rateSource === 'policy'
                                ? 'Official Policy'
                                : part.rateSource === 'avg_rates'
                                ? partner.avgInterestRateSource || 'Average Interest Rate sheet'
                                : 'No rate stated'
                            })`;
                            if (part.rateSource === 'policy') {
                              return (
                                <>
                                  <div className="text-[10px] text-white/65">{part.label} · Policy</div>
                                  <div className="font-semibold truncate text-amber-200" title={tooltip}>
                                    {part.rate}
                                  </div>
                                </>
                              );
                            }
                            if (part.rateSource === 'avg_rates') {
                              return (
                                <>
                                  <div className="text-[10px] text-cyan-200/85">{part.label} · Avg Rate</div>
                                  <div className="font-semibold truncate text-cyan-200" title={tooltip}>
                                    {part.rate}
                                  </div>
                                </>
                              );
                            }
                            return (
                              <>
                                <div className="text-[10px] text-white/60">{part.label} Rate</div>
                                <div className="font-semibold truncate text-white/70" title={tooltip}>
                                  {part.rate}
                                </div>
                              </>
                            );
                          }

                          const hasPolicyRate = partner.interestRateSource
                            ? partner.interestRateSource === 'policy'
                            : hasDocumentedPolicyRate(partner.minInterestRate);
                          const hasAvgRate = Boolean(partner.avgInterestRate);
                          const tooltip = [
                            hasPolicyRate
                              ? `Policy Rate: ${partner.minInterestRate}`
                              : 'Policy Rate: —',
                            hasAvgRate
                              ? `Avg Interest Rate (${partner.avgInterestRateSource || 'KB Sheet'}): ${
                                  partner.avgInterestRateDetail || partner.avgInterestRate
                                }`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' | ');

                          if (hasPolicyRate) {
                            return (
                              <>
                                <div className="text-[10px] text-white/60">
                                  {hasAvgRate ? 'Interest Rate · Policy' : 'Interest Rate'}
                                </div>
                                <div className="font-semibold truncate text-amber-200" title={tooltip}>
                                  {partner.minInterestRate}
                                </div>
                                {hasAvgRate && (
                                  <div className="text-[9.5px] text-cyan-200/85 truncate" title={tooltip}>
                                    Avg: {partner.avgInterestRate}
                                  </div>
                                )}
                              </>
                            );
                          }
                          if (hasAvgRate) {
                            return (
                              <>
                                <div className="text-[10px] text-cyan-200/80">Avg Interest Rate</div>
                                <div className="font-semibold truncate text-cyan-200" title={tooltip}>
                                  {partner.avgInterestRate}
                                </div>
                                <div className="text-[9.5px] text-white/55 truncate" title={tooltip}>
                                  Interest Rate sheet
                                </div>
                              </>
                            );
                          }
                          return (
                            <>
                              <div className="text-[10px] text-white/60">Interest Rate</div>
                              <div className="font-semibold truncate text-white/70" title={tooltip}>
                                {partner.minInterestRate && !/not in policy/i.test(partner.minInterestRate)
                                  ? partner.minInterestRate
                                  : '—'}
                              </div>
                            </>
                          );
                        })()}
                      </div>
                    </div>

                    {/* Professional / Personal / Business Partitions */}
                    <div className="grid grid-cols-3 gap-1 text-[10px]">
                      {getDefaultPartitions(partner).map((part) => {
                        const isSelectedPart = partitionFilter === part.key;
                        const shortRate = part.rate.replace(/\s*p\.a\.?/i, '').trim();
                        const toneClass =
                          part.rateSource === 'policy'
                            ? 'text-amber-200'
                            : part.rateSource === 'avg_rates'
                            ? 'text-cyan-200'
                            : part.available
                            ? 'text-zinc-200'
                            : 'text-white/35';
                        return (
                          <div
                            key={part.key}
                            title={`${part.label}: ${part.rate} (${
                              part.rateSource === 'policy'
                                ? 'Official Policy'
                                : part.rateSource === 'avg_rates'
                                ? 'Avg Interest Rate sheet'
                                : part.available
                                ? 'Policy file uploaded'
                                : 'Not listed'
                            })`}
                            className={`rounded-lg px-2 py-1 border backdrop-blur-sm ${
                              isSelectedPart
                                ? 'bg-teal-500/25 border-teal-300/60'
                                : 'bg-black/40 border-white/12'
                            }`}
                          >
                            <div className="text-[9px] uppercase tracking-wide text-white/55 truncate">
                              {part.label}
                            </div>
                            <div className={`font-semibold truncate tabular-nums ${toneClass}`}>
                              {shortRate}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/15">
                      <span className="text-[10.5px] text-white/80 truncate max-w-[175px]" title={partner.cibilRule}>
                        {partner.cibilRule}
                      </span>
                      {onAskPartner ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onAskPartner(partner.suggestedPrompt);
                          }}
                          className="inline-flex items-center gap-1 rounded-full bg-white/15 hover:bg-white/25 border border-white/25 px-2.5 py-1 text-[11px] font-semibold text-white transition-all group"
                          title={`Ask AI about ${partner.name}`}
                        >
                          <Sparkles className="w-3 h-3 text-teal-200" />
                          <span>Details</span>
                          <ArrowRight className="w-3 h-3 transition-transform group-hover:translate-x-0.5" />
                        </button>
                      ) : (
                        <ArrowRight className="w-4 h-4 text-white/90" />
                      )}
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </div>

          {/* Circular Rotation Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={() => rotateBy(-1)}
              className="inline-flex items-center gap-2 rounded-xl border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.12] px-3.5 py-2 text-xs font-semibold text-zinc-100 transition-colors"
            >
              <ArrowLeft className="w-4 h-4 text-teal-300" />
              <span>Previous Bank</span>
            </button>

            <div className="text-center">
              <div className="text-xs font-semibold text-white">
                {activePartner.name}
              </div>
              <div className="text-[11px] text-zinc-400">
                Source: <span className="font-mono text-zinc-300">{activePartner.policySource}</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => rotateBy(1)}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-teal-500 hover:to-emerald-500 px-4 py-2 text-xs font-semibold text-white shadow-[0_6px_20px_rgba(20,184,166,0.3)] transition-all group"
            >
              <span>Next Bank</span>
              <RotateCw className="w-3.5 h-3.5 transition-transform duration-300 group-hover:rotate-90" />
            </button>
          </div>

          {/* Quick Clickable Logo Orbit Strip */}
          <div className="flex flex-wrap items-center justify-center gap-1.5 pt-2 border-t border-white/[0.08]">
            {visibleEntries.map(({ partner: p }, visIdx) => {
              const selected = visIdx === activeVisIdx;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setActive(visIdx)}
                  title={p.name}
                  className={`w-[78px] h-9 px-2 py-1.5 rounded-xl border bg-white/95 flex items-center justify-center transition-all ${
                    selected
                      ? 'border-teal-400 ring-2 ring-teal-400/50 scale-105 shadow-md'
                      : 'border-white/20 opacity-65 hover:opacity-100 hover:scale-105'
                  }`}
                >
                  <img
                    src={p.logoUrl}
                    alt={p.shortName}
                    className="w-full h-full object-contain object-center"
                    loading="lazy"
                  />
                </button>
              );
            })}
          </div>
        </>
      ) : (
        /* Grid Overview of Visible Partners */
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
          {visibleEntries.map(({ partner }, visIdx) => (
            <div
              key={partner.id}
              onClick={() => {
                setActive(visIdx);
                setViewMode('carousel');
              }}
              className="group relative rounded-2xl border border-white/20 p-4 overflow-hidden cursor-pointer hover:-translate-y-1 transition-all duration-300 shadow-lg"
              style={{ background: partner.gradient }}
            >
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/35 to-black/15" />
              <div className="relative z-10 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-full bg-black/40 border border-white/20 px-2 py-0.5 text-[10px] font-semibold text-white">
                    {partner.classification}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 text-white/75 group-hover:translate-x-0.5 transition-transform" />
                </div>
                <div className="h-12 rounded-xl bg-white/95 px-3 py-2 flex items-center justify-center shadow">
                  <img
                    src={partner.logoUrl}
                    alt={partner.name}
                    className="w-full h-full object-contain object-center"
                    loading="lazy"
                  />
                </div>
                <div>
                  <div className="text-sm font-bold text-white">{partner.name}</div>
                  <div className="text-[11px] text-white/75 line-clamp-1">{partner.tagline}</div>
                </div>
                <div className="grid grid-cols-3 gap-1 text-[10px]">
                  {getDefaultPartitions(partner).map((part) => {
                    const shortRate = part.rate.replace(/\s*p\.a\.?/i, '').trim();
                    const tone =
                      part.rateSource === 'policy'
                        ? 'text-amber-200'
                        : part.rateSource === 'avg_rates'
                        ? 'text-cyan-200'
                        : 'text-white/45';
                    return (
                      <div key={part.key} className="rounded-lg bg-black/40 border border-white/15 px-1.5 py-1">
                        <div className="text-[8.5px] uppercase text-white/55 truncate">{part.label.slice(0, 4)}</div>
                        <div className={`font-semibold truncate tabular-nums ${tone}`}>{shortRate}</div>
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] font-medium pt-1 border-t border-white/15">
                  <span className="truncate text-white/90">{partner.loanRange}</span>
                  {(() => {
                    if (partitionFilter !== 'all') {
                      const part = getPartnerPartition(partner, partitionFilter);
                      return (
                        <span
                          className={`shrink-0 ${
                            part.rateSource === 'policy'
                              ? 'text-amber-200'
                              : part.rateSource === 'avg_rates'
                              ? 'text-cyan-200'
                              : 'text-white/70'
                          }`}
                        >
                          {part.rate}
                        </span>
                      );
                    }
                    const hasPolicyRate = partner.interestRateSource
                      ? partner.interestRateSource === 'policy'
                      : hasDocumentedPolicyRate(partner.minInterestRate);
                    if (hasPolicyRate) {
                      return (
                        <span
                          className="shrink-0 text-amber-200"
                          title={
                            partner.avgInterestRate
                              ? `Policy: ${partner.minInterestRate} | Avg: ${partner.avgInterestRateDetail || partner.avgInterestRate}`
                              : partner.minInterestRate
                          }
                        >
                          {partner.minInterestRate}
                        </span>
                      );
                    }
                    if (partner.avgInterestRate) {
                      return (
                        <span
                          className="shrink-0 text-cyan-200"
                          title={partner.avgInterestRateDetail || partner.avgInterestRate}
                        >
                          Avg: {partner.avgInterestRate}
                        </span>
                      );
                    }
                    return (
                      <span className="shrink-0 text-white/70">
                        {partner.minInterestRate && !/not in policy/i.test(partner.minInterestRate)
                          ? partner.minInterestRate
                          : '—'}
                      </span>
                    );
                  })()}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
