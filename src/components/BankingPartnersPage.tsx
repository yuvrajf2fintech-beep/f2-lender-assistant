import React, { useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, FileDown, Paperclip, RotateCcw, Send, Sparkles, X } from 'lucide-react';
import { ACCEPTED_EXTENSIONS, api, streamSse } from '../api';
import { BANKING_PARTNERS, hasDocumentedPolicyRate, type BankingPartnerCardData } from '../bankingPartners';
import { copyTextToClipboard, downloadChatAsPdf, formatConversationPlainText } from '../utils/chatExport';
import { extractClipboardImages } from '../utils/clipboardImages';
import type { AuthUser, Conversation, ScopeSelection, SourceInfo } from '../types';
import { LenderProbabilityGauge } from './LenderProbabilityGauge';
import { MarkdownView } from './MarkdownView';
import { PartnerCardCarousel } from './PartnerCardCarousel';
import { PendingFilesStrip } from './PendingFilesStrip';

interface BankingPartnersPageProps {
  sources: SourceInfo[];
  conversations: Conversation[];
  partners?: BankingPartnerCardData[];
  kbSyncedAt?: string;
  onRefreshAll: () => Promise<void>;
  onRefreshLatestKb?: () => Promise<{ count: number; syncedAt: string }>;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
  user: AuthUser | null;
  onOpenAuth: (mode?: 'login' | 'register', reason?: string) => void;
}

function makePartnerChatId() {
  return `partner-${Math.random().toString(16).slice(2, 10)}`;
}

export const BankingPartnersPage: React.FC<BankingPartnersPageProps> = ({
  sources,
  conversations,
  partners,
  kbSyncedAt,
  onRefreshAll,
  onRefreshLatestKb,
  onToast,
  user,
  onOpenAuth,
}) => {
  const deckPartners = partners && partners.length > 0 ? partners : BANKING_PARTNERS;
  const [activeIndex, setActiveIndex] = useState(0);
  const [focusActiveCard, setFocusActiveCard] = useState(true);
  const [partnerChatId, setPartnerChatId] = useState<string>(() => makePartnerChatId());
  const [input, setInput] = useState('');
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingQuestion, setStreamingQuestion] = useState<string | null>(null);
  const [streamingAnalysis, setStreamingAnalysis] = useState<string | null>(null);
  const [streamingAnswer, setStreamingAnswer] = useState('');
  const [prepSteps, setPrepSteps] = useState<string[]>([]);
  const [prepOpen, setPrepOpen] = useState(true);
  const [copiedChat, setCopiedChat] = useState(false);
  const [copiedTurnIdx, setCopiedTurnIdx] = useState<number | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const streamBufferRef = useRef('');
  const streamFlushTimerRef = useRef<number | null>(null);
  const chatBoxRef = useRef<HTMLDivElement>(null);

  const activePartner = deckPartners[activeIndex] || deckPartners[0];

  const readySourceIds = useMemo(
    () =>
      sources
        .filter((s) => s.kb_status === 'Ready' || s.kb_status === 'Incomplete' || s.kb_status === 'Stale (data changed)' || s.built_at)
        .map((s) => s.source_id),
    [sources]
  );

  const activeConv = useMemo(
    () => conversations.find((c) => c.id === partnerChatId) || null,
    [conversations, partnerChatId]
  );
  const turns = activeConv?.turns || [];

  const cardQuickPrompts = useMemo(
    () => [
      `Explain ${activePartner.shortName}'s policy rules in simple plain English (who can apply, loan limits, interest rate, CIBIL, documents)`,
      `Check if a Doctor or Business owner qualifies for ${activePartner.shortName} using only the uploaded policy`,
      `Compare ${activePartner.shortName}'s policy terms with other banking partners in simple language`,
      `Show ${activePartner.shortName}'s 2026 MIS applications, disbursements, and rejection reasons`,
    ],
    [activePartner]
  );

  const runPartnerAsk = async (
    rawQuestion: string,
    forceRaw = false,
    loanTypeOverride?: string,
    explicitAttached?: string[]
  ) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed || isStreaming) return;

    // If user is focused on the front card and didn't type the partner name explicitly,
    // bind the prompt clearly to the active card so answers stay centered on that partner.
    const lower = trimmed.toLowerCase();
    const mentionsPartner =
      lower.includes(activePartner.shortName.toLowerCase()) ||
      lower.includes(activePartner.name.toLowerCase().split(' ')[0]);

    const questionToSend =
      !forceRaw && focusActiveCard && !mentionsPartner
        ? `Regarding banking partner ${activePartner.name} (reference: ${activePartner.policySource}): ${trimmed}`
        : trimmed;

    const scopeToSend: ScopeSelection = {
      mode: 'quick',
      sources: readySourceIds,
      source: null,
      sheet: null,
      files: explicitAttached && explicitAttached.length > 0 ? explicitAttached : [],
      useLatestKb: true,
      loanType: loanTypeOverride,
    };

    setIsStreaming(true);
    setStreamingQuestion(trimmed);
    setStreamingAnalysis(null);
    setStreamingAnswer('');
    setPrepSteps([]);
    setPrepOpen(true);
    streamBufferRef.current = '';

    chatBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamSse(
        '/api/chat/ask',
        {
          conversationId: partnerChatId,
          question: questionToSend,
          scope: scopeToSend,
          attached: explicitAttached,
        },
        (ev, data) => {
          if (ev === 'status') {
            setPrepSteps((prev) => [...prev, String(data.message || '')]);
          } else if (ev === 'analysis') {
            const info = data.analysis as { summaryLabel?: string } | undefined;
            if (info?.summaryLabel) setStreamingAnalysis(info.summaryLabel);
          } else if (ev === 'token') {
            setPrepOpen((prev) => (prev ? false : prev));
            streamBufferRef.current += String(data.text || '');
            if (streamFlushTimerRef.current === null) {
              streamFlushTimerRef.current = window.setTimeout(() => {
                streamFlushTimerRef.current = null;
                const chunk = streamBufferRef.current;
                if (chunk) {
                  streamBufferRef.current = '';
                  setStreamingAnswer((prev) => prev + chunk);
                }
              }, 50);
            }
          } else if (ev === 'done') {
            if (streamFlushTimerRef.current !== null) {
              window.clearTimeout(streamFlushTimerRef.current);
              streamFlushTimerRef.current = null;
            }
            if (streamBufferRef.current) {
              const rem = streamBufferRef.current;
              streamBufferRef.current = '';
              setStreamingAnswer((prev) => prev + rem);
            }
          } else if (ev === 'error') {
            onToast(String(data.message || 'Partner query failed'), 'error');
          }
        },
        controller.signal
      );
      await onRefreshAll();
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        onToast(err instanceof Error ? err.message : String(err), 'error');
      }
    } finally {
      if (streamFlushTimerRef.current !== null) {
        window.clearTimeout(streamFlushTimerRef.current);
        streamFlushTimerRef.current = null;
      }
      streamBufferRef.current = '';
      setIsStreaming(false);
      setStreamingQuestion(null);
      setStreamingAnalysis(null);
      setStreamingAnswer('');
      setPrepSteps([]);
      abortRef.current = null;
    }
  };

  const handleRefreshPartnerKb = async () => {
    try {
      if (onRefreshLatestKb) {
        const res = await onRefreshLatestKb();
        onToast(`Synced Partner Cards & KB (${res.count} workbooks) with LLM policy extraction.`, 'success');
      } else {
        await onRefreshAll();
        onToast('Synced Partner Cards with Knowledge Base.', 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = input.trim();
    const filesToUpload = [...pendingFiles];
    if ((!q && filesToUpload.length === 0) || isStreaming) return;
    setInput('');
    setPendingFiles([]);

    let newFileIds: string[] = [];
    if (filesToUpload.length > 0) {
      try {
        const up = await api.uploadChatAttachments(filesToUpload);
        for (const m of up.messages) onToast(m, 'success');
        for (const eMsg of up.errors) onToast(eMsg, 'error');
        newFileIds = up.ids;
        if (newFileIds.length === 0) {
          if (q) {
            onToast(`Your message was not sent because the file could not be read: ${q}`, 'info');
          }
          return;
        }
        if (!q) {
          await api.attachToChat(partnerChatId, newFileIds);
          await onRefreshAll();
          return;
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err), 'error');
        return;
      }
    }

    await runPartnerAsk(q, false, undefined, newFileIds.length > 0 ? newFileIds : undefined);
  };

  const handleCopyPartnerChat = async () => {
    if (!turns.length) return;
    try {
      const text = formatConversationPlainText(turns, `Banking Partners — ${activePartner.name}`);
      await copyTextToClipboard(text);
      setCopiedChat(true);
      onToast('Copied partner chat to clipboard.', 'success');
      window.setTimeout(() => setCopiedChat(false), 2000);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDownloadPartnerPdf = async () => {
    if (!turns.length) return;
    try {
      await downloadChatAsPdf(
        turns,
        `Banking Partners — ${activePartner.name}`,
        `f2-partner-chat-${activePartner.id}`,
        { conversationId: partnerChatId }
      );
      onToast('Downloaded partner chat as PDF with mobile QR code.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleCopyTurn = async (idx: number, text: string) => {
    try {
      await copyTextToClipboard(text);
      setCopiedTurnIdx(idx);
      onToast('Copied answer to clipboard.', 'success');
      window.setTimeout(() => setCopiedTurnIdx((prev) => (prev === idx ? null : prev)), 1800);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-white">Banking Partners</h1>
          <p className="text-sm text-zinc-400 mt-0.5">
            Rotate through all 15 F2 Fintech banking &amp; NBFC partners and chat directly on any partner card.
          </p>
        </div>
      </div>

      {/* Circular Partner Card Deck shown from the start */}
      <PartnerCardCarousel
        partners={deckPartners}
        activeIndex={activeIndex}
        syncedAt={kbSyncedAt}
        isRefreshing={isStreaming}
        onActiveChange={(idx) => setActiveIndex(idx)}
        onAskPartner={(prompt) => runPartnerAsk(prompt, true)}
        onRefreshFromKb={handleRefreshPartnerKb}
      />

      {/* Card-Based Partner Chat Workspace */}
      <div
        ref={chatBoxRef}
        className="rounded-2xl border border-white/[0.09] bg-white/[0.04] backdrop-blur-xl p-4 sm:p-5 space-y-4 shadow-[0_12px_40px_rgba(0,0,0,0.32)]"
      >
        {/* Active Card Context Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-white/[0.08]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-20 rounded-xl bg-white/95 border border-white/30 px-2 py-1.5 flex items-center justify-center shrink-0 shadow">
              <img
                src={activePartner.logoUrl}
                alt={activePartner.name}
                className="w-full h-full object-contain object-center"
              />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-bold text-white truncate">{activePartner.name}</span>
                <span className="rounded-full border border-teal-400/35 bg-teal-500/15 px-2 py-0.5 text-[10px] font-semibold text-teal-200">
                  {activePartner.classification}
                </span>
              </div>
              <p className="text-xs text-zinc-400 truncate mt-0.5">
                {(() => {
                  const hasPolicy = hasDocumentedPolicyRate(activePartner.minInterestRate);
                  const parts: string[] = [];
                  if (hasPolicy && activePartner.minInterestRate) parts.push(`${activePartner.minInterestRate} (policy)`);
                  if (activePartner.avgInterestRate && activePartner.avgInterestRate !== activePartner.minInterestRate) {
                    parts.push(`${activePartner.avgInterestRate} (avg)`);
                  }
                  const ratePart = parts.length > 0 ? parts.join(' / ') : '—';
                  return `${activePartner.loanRange} · Interest: ${ratePart} · ${activePartner.cibilRule}`;
                })()}
              </p>
              {activePartner.loanPartitions && activePartner.loanPartitions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 mt-1">
                  {activePartner.loanPartitions.map((part) => (
                    <span
                      key={part.key}
                      className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                        part.rateSource === 'policy'
                          ? 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                          : part.rateSource === 'avg_rates'
                          ? 'border-cyan-400/35 bg-cyan-500/10 text-cyan-200'
                          : 'border-white/10 bg-white/[0.03] text-zinc-400'
                      }`}
                    >
                      {part.label}: {part.rateSource === 'policy' || part.rateSource === 'avg_rates' ? part.rate : '—'}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setFocusActiveCard((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                focusActiveCard
                  ? 'border-teal-400/50 bg-teal-500/20 text-teal-200'
                  : 'border-white/[0.12] bg-black/30 text-zinc-300 hover:text-white'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{focusActiveCard ? `Focused on ${activePartner.shortName}` : 'All 15 Partners'}</span>
            </button>
            {turns.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleCopyPartnerChat}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.12] px-3 py-1 text-xs font-medium text-zinc-200"
                  title="Copy partner conversation"
                >
                  {copiedChat ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedChat ? 'Copied' : 'Copy chat'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadPartnerPdf}
                  className="inline-flex items-center gap-1.5 rounded-full border border-teal-400/35 bg-teal-500/15 hover:bg-teal-500/25 px-3 py-1 text-xs font-medium text-teal-200"
                  title="Download partner conversation as PDF"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  <span>Download PDF</span>
                </button>
                <button
                  type="button"
                  disabled={isStreaming}
                  onClick={() => setPartnerChatId(makePartnerChatId())}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.12] px-3 py-1 text-xs font-medium text-zinc-200 disabled:opacity-40"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>New partner chat</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Dynamic Quick Prompts for Active Card */}
        <div className="flex flex-wrap gap-2">
          {cardQuickPrompts.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={isStreaming}
              onClick={() => runPartnerAsk(prompt, true)}
              className="rounded-full border border-white/[0.1] bg-black/25 hover:bg-teal-500/15 hover:border-teal-400/45 px-3.5 py-1.5 text-xs text-zinc-200 hover:text-white transition-colors text-left disabled:opacity-45"
            >
              {prompt}
            </button>
          ))}
        </div>

        {/* Partner Conversation Messages */}
        {(turns.length > 0 || isStreaming) && (
          <div className="space-y-4 pt-2 max-h-[540px] overflow-y-auto pr-1">
            {turns.map((t, idx) => (
              <div key={`${t.time}-${idx}`} className="space-y-2.5">
                <div className="flex justify-end">
                  <div className="max-w-[90%] sm:max-w-[78%] rounded-2xl border border-teal-400/25 bg-teal-500/15 px-4 py-2.5 text-sm text-white">
                    <p className="whitespace-pre-wrap leading-relaxed">{t.question}</p>
                  </div>
                </div>
                <div className="rounded-2xl border border-white/[0.09] bg-black/30 px-4 py-3.5 sm:px-5 space-y-2.5">
                  {t.meta?.analysis?.summaryLabel && (
                    <div className="inline-flex rounded-full bg-teal-500/15 border border-teal-400/30 px-2.5 py-0.5 text-[11px] font-medium text-teal-200">
                      {t.meta.analysis.summaryLabel}
                    </div>
                  )}
                  <MarkdownView content={t.answer} />
                  <LenderProbabilityGauge markdown={t.answer} />
                  {t.meta?.loanTypePrompt && idx === turns.length - 1 && !isStreaming && (
                    <div className="rounded-xl border border-teal-400/25 bg-teal-500/[0.07] p-3 space-y-2">
                      <div className="text-[11px] font-semibold text-teal-200 flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Select Loan Type to evaluate:</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {t.meta.loanTypePrompt.options.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => runPartnerAsk(opt, true, opt)}
                            className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.14] bg-white/[0.06] hover:bg-teal-500/20 hover:border-teal-400/45 px-3 py-1 text-xs font-medium text-zinc-200 hover:text-white transition-colors"
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 pt-1.5 border-t border-white/[0.07]">
                    <span>
                      {t.mode} · {t.time}
                      {t.meta?.note ? ` · ${t.meta.note}` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyTurn(idx, t.answer)}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.04] hover:bg-white/[0.1] px-2 py-1 text-[11px] font-medium text-zinc-300 hover:text-white transition-colors"
                      title="Copy this answer"
                    >
                      {copiedTurnIdx === idx ? (
                        <Check className="w-3 h-3 text-emerald-400" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>{copiedTurnIdx === idx ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                </div>
              </div>
            ))}

            {isStreaming && streamingQuestion && (
              <div className="space-y-2.5">
                <div className="flex justify-end">
                  <div className="max-w-[90%] sm:max-w-[78%] rounded-2xl border border-teal-400/25 bg-teal-500/15 px-4 py-2.5 text-sm text-white">
                    <p className="whitespace-pre-wrap leading-relaxed">{streamingQuestion}</p>
                    {streamingAnalysis && (
                      <p className="mt-1 text-[11px] text-teal-300">{streamingAnalysis}</p>
                    )}
                  </div>
                </div>
                <div className="rounded-2xl border border-white/[0.09] bg-black/30 px-4 py-3.5 sm:px-5 space-y-2.5">
                  {prepSteps.length > 0 && (
                    <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-xs">
                      <button
                        type="button"
                        onClick={() => setPrepOpen((v) => !v)}
                        className="flex items-center justify-between w-full font-semibold text-zinc-200"
                      >
                        <span>{prepSteps[prepSteps.length - 1]}</span>
                        {prepOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                      {prepOpen && (
                        <div className="mt-2 space-y-1 text-zinc-400 border-t border-white/[0.07] pt-2">
                          {prepSteps.map((s, i) => (
                            <div key={i}>{s}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {streamingAnswer ? (
                    <MarkdownView content={streamingAnswer} />
                  ) : (
                    <p className="text-xs text-zinc-400">Analyzing {activePartner.name} in Knowledge Base…</p>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Chat Input Bar */}
        <form
          onSubmit={handleSubmit}
          onPaste={(e) => {
            const imgs = extractClipboardImages(e.clipboardData);
            if (imgs.length > 0) {
              if (!e.clipboardData.getData('text/plain')) e.preventDefault();
              setPendingFiles((prev) => [...prev, ...imgs]);
              onToast(`Pasted ${imgs.length} screenshot${imgs.length > 1 ? 's' : ''} ready to send.`, 'success');
            }
          }}
          className="pt-1 space-y-1.5"
        >
          <PendingFilesStrip
            files={pendingFiles}
            onRemove={(idx) => setPendingFiles((prev) => prev.filter((_, i) => i !== idx))}
          />
          <div className="flex items-center gap-2">
            <input
              ref={attachInputRef}
              type="file"
              multiple
              accept={ACCEPTED_EXTENSIONS}
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files || []);
                if (files.length) setPendingFiles((prev) => [...prev, ...files]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => attachInputRef.current?.click()}
              disabled={isStreaming}
              className="shrink-0 p-2.5 rounded-xl border border-white/[0.1] bg-black/30 text-zinc-400 hover:bg-white/[0.08] hover:text-white disabled:opacity-40 flex items-center justify-center transition-colors"
              title="Attach file or image (or press Ctrl+V to paste a screenshot)"
              aria-label="Attach files"
            >
              <Paperclip className="w-4 h-4" />
            </button>
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                focusActiveCard
                  ? `Ask anything about ${activePartner.name} (or press Ctrl+V to paste screenshot)…`
                  : 'Ask about any of our 15 banking partners (or press Ctrl+V to paste screenshot)…'
              }
              disabled={isStreaming}
              className="flex-1 rounded-xl border border-white/[0.12] bg-black/40 px-4 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-teal-400/60 focus:outline-none disabled:opacity-50"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/40 bg-red-500/15 px-4 py-2.5 text-sm font-semibold text-red-200 hover:bg-red-500/25 shrink-0"
              >
                <X className="w-4 h-4" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim() && pendingFiles.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-teal-500 hover:to-emerald-500 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40 transition-colors shrink-0"
              >
                <Send className="w-4 h-4" />
                <span>Ask</span>
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
