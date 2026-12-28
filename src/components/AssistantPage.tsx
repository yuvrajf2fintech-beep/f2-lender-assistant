import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Download, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { AssistantConfig, LearningData, SystemStatus } from '../types';
import { MarkdownView } from './MarkdownView';

interface AssistantPageProps {
  status: SystemStatus;
  config: AssistantConfig;
  learning: LearningData;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

type AssistantTab = 'identity' | 'rules' | 'policies' | 'learning';

export const AssistantPage: React.FC<AssistantPageProps> = ({
  status,
  config,
  learning,
  onRefresh,
  onToast,
}) => {
  const [tab, setTab] = useState<AssistantTab>('identity');

  const [name, setName] = useState(config.name);
  const [greetingsText, setGreetingsText] = useState(config.greetings.join('\n'));

  const [dosText, setDosText] = useState(config.dos.join('\n'));
  const [dontsText, setDontsText] = useState(config.donts.join('\n'));

  const [editPoliciesOpen, setEditPoliciesOpen] = useState(false);
  const [policiesText, setPoliciesText] = useState(config.policies);
  const [disclaimerText, setDisclaimerText] = useState(config.disclaimer);
  const [showDisclaimer, setShowDisclaimer] = useState(config.show_disclaimer);

  const [learningEnabled, setLearningEnabled] = useState(config.learning_enabled);
  const [autoReviewEvery, setAutoReviewEvery] = useState(config.auto_review_every);
  const [reviewing, setReviewing] = useState(false);
  const [openItems, setOpenItems] = useState<Record<string, boolean>>({});

  const splitLines = (txt: string) =>
    txt
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean);

  const savePartial = async (partial: Partial<AssistantConfig>, message: string) => {
    try {
      await api.saveAssistantConfig({ ...config, ...partial });
      await onRefresh();
      onToast(message, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const tabs: Array<{ id: AssistantTab; label: string }> = [
    { id: 'identity', label: 'Greetings & identity' },
    { id: 'rules', label: "Do's & Don'ts" },
    { id: 'policies', label: 'Legal & policies' },
    { id: 'learning', label: `Learning (${learning.pending.length} pending)` },
  ];

  const recentItems = [...learning.items].slice(-50).reverse();

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-white">Assistant</h1>
        <p className="text-sm text-zinc-400 mt-0.5">Greetings, rules, policies and learning.</p>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 p-1 bg-black/35 border border-white/[0.08] rounded-xl overflow-x-auto">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              tab === t.id
                ? 'bg-white/[0.12] text-white border border-white/[0.14] shadow-sm'
                : 'text-zinc-400 hover:text-zinc-100 border border-transparent'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="rounded-2xl border border-white/[0.09] bg-white/[0.04] backdrop-blur-xl p-4 sm:p-6">
        {tab === 'identity' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              savePartial(
                {
                  name: name.trim() || config.name,
                  greetings: splitLines(greetingsText).length ? splitLines(greetingsText) : config.greetings,
                },
                'Identity and greetings saved.'
              );
            }}
            className="space-y-4 max-w-2xl"
          >
            <div>
              <label className="block text-sm font-semibold text-zinc-100 mb-1.5">Assistant name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3 py-2 text-sm text-white focus:border-teal-400/60 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-zinc-100 mb-1.5">
                Saved greetings <span className="font-normal text-zinc-400">(one per line; {'{salutation}'} and {'{name}'} are filled in)</span>
              </label>
              <textarea
                rows={6}
                value={greetingsText}
                onChange={(e) => setGreetingsText(e.target.value)}
                className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3 py-2 text-sm font-mono text-zinc-100 focus:border-teal-400/60 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-5 py-2.5 text-sm font-semibold text-white hover:from-teal-500 hover:to-emerald-500"
            >
              Save
            </button>
          </form>
        )}

        {tab === 'rules' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              savePartial(
                { dos: splitLines(dosText), donts: splitLines(dontsText) },
                "Do's & Don'ts rules saved."
              );
            }}
            className="space-y-4 max-w-3xl"
          >
            <div>
              <label className="block text-sm font-semibold text-zinc-100 mb-1.5">Do (one per line)</label>
              <textarea
                rows={7}
                value={dosText}
                onChange={(e) => setDosText(e.target.value)}
                className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3 py-2 text-sm text-zinc-100 focus:border-teal-400/60 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-zinc-100 mb-1.5">Don't (one per line)</label>
              <textarea
                rows={7}
                value={dontsText}
                onChange={(e) => setDontsText(e.target.value)}
                className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3 py-2 text-sm text-zinc-100 focus:border-teal-400/60 focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="submit"
                className="rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-5 py-2.5 text-sm font-semibold text-white hover:from-teal-500 hover:to-emerald-500"
              >
                Save rules
              </button>
              <span className="text-xs text-zinc-400">
                These rules are sent to the model with every final answer.
              </span>
            </div>
          </form>
        )}

        {tab === 'policies' && (
          <div className="space-y-4">
            <div className="rounded-xl border border-white/[0.09] bg-black/30 p-4">
              <MarkdownView content={config.policies} />
            </div>

            <div className="border-t border-white/[0.08] pt-4">
              <button
                type="button"
                onClick={() => setEditPoliciesOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-teal-300 hover:text-teal-200"
              >
                <span>Edit policy text and disclaimer</span>
                {editPoliciesOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>

              {editPoliciesOpen && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    savePartial(
                      {
                        policies: policiesText,
                        disclaimer: disclaimerText,
                        show_disclaimer: showDisclaimer,
                      },
                      'Policies and disclaimer saved.'
                    );
                  }}
                  className="mt-4 space-y-4 max-w-3xl"
                >
                  <div>
                    <label className="block text-sm font-semibold text-zinc-100 mb-1.5">
                      Policies (Markdown)
                    </label>
                    <textarea
                      rows={10}
                      value={policiesText}
                      onChange={(e) => setPoliciesText(e.target.value)}
                      className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3 py-2 text-sm font-mono text-zinc-100 focus:border-teal-400/60 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-zinc-100 mb-1.5">
                      Disclaimer added to lending answers
                    </label>
                    <textarea
                      rows={3}
                      value={disclaimerText}
                      onChange={(e) => setDisclaimerText(e.target.value)}
                      className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3 py-2 text-sm text-zinc-100 focus:border-teal-400/60 focus:outline-none"
                    />
                  </div>
                  <label className="inline-flex items-center gap-2 text-sm text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showDisclaimer}
                      onChange={(e) => setShowDisclaimer(e.target.checked)}
                      className="rounded border-white/20 bg-black/40 text-teal-500"
                    />
                    <span>Add the disclaimer</span>
                  </label>
                  <div>
                    <button
                      type="submit"
                      className="rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-5 py-2.5 text-sm font-semibold text-white hover:from-teal-500 hover:to-emerald-500"
                    >
                      Save
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}

        {tab === 'learning' && (
          <div className="space-y-6">
            <p className="text-xs text-zinc-400">
              The hosted model is not retrained. The assistant improves by reusing feedback you save and suggestions you approve.
            </p>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                savePartial(
                  {
                    learning_enabled: learningEnabled,
                    auto_review_every: Math.max(0, Math.min(200, Number(autoReviewEvery) || 0)),
                  },
                  'Learning settings saved.'
                );
              }}
              className="space-y-4 max-w-xl"
            >
              <label className="inline-flex items-center gap-2 text-sm text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={learningEnabled}
                  onChange={(e) => setLearningEnabled(e.target.checked)}
                  className="rounded border-white/20 bg-black/40 text-teal-500"
                />
                <span>Learn from conversations</span>
              </label>

              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-1">
                  Review chats automatically after this many answers (0 = manual)
                </label>
                <input
                  type="number"
                  min={0}
                  max={200}
                  value={autoReviewEvery}
                  onChange={(e) => setAutoReviewEvery(Number(e.target.value) || 0)}
                  className="w-32 rounded-xl border border-white/[0.12] bg-black/35 px-3 py-2 text-sm text-white tabular-nums focus:border-teal-400/60 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  className="rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-4 py-2 text-sm font-semibold text-white hover:from-teal-500 hover:to-emerald-500"
                >
                  Save
                </button>
                <button
                  type="button"
                  disabled={!status.connected || !config.learning_enabled || reviewing}
                  onClick={async () => {
                    setReviewing(true);
                    try {
                      const res = await api.reviewChatsNow();
                      await onRefresh();
                      onToast(`${res.added} new suggestion(s).`, 'success');
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : String(err), 'error');
                    } finally {
                      setReviewing(false);
                    }
                  }}
                  className="rounded-xl border border-white/[0.12] bg-white/[0.06] px-4 py-2 text-sm font-semibold text-zinc-100 hover:bg-white/[0.12] disabled:opacity-40"
                >
                  {reviewing ? 'Reviewing…' : 'Review my chats now'}
                </button>
              </div>
            </form>

            {/* Pending Approval */}
            {learning.pending.length > 0 && (
              <div className="space-y-2.5 pt-2 border-t border-white/[0.08]">
                <h3 className="text-sm font-bold text-white">Waiting for your approval</h3>
                <div className="space-y-2">
                  {learning.pending.map((p) => (
                    <div
                      key={p.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-white/[0.09] bg-black/30 px-3.5 py-2.5"
                    >
                      <p className="text-sm text-zinc-200">{p.text}</p>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            await api.resolvePending(p.id, true);
                            await onRefresh();
                          }}
                          className="rounded-lg bg-gradient-to-r from-emerald-500 to-teal-600 px-3 py-1.5 text-xs font-semibold text-white hover:from-teal-500 hover:to-emerald-500"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await api.resolvePending(p.id, false);
                            await onRefresh();
                          }}
                          className="rounded-lg border border-white/[0.12] bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-white/[0.12]"
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Learned items */}
            <div className="space-y-3 pt-2 border-t border-white/[0.08]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white tabular-nums">
                  Learned items: {learning.items.length}
                </h3>
                <a
                  href={learning.items.length > 0 ? '/api/assistant/export' : undefined}
                  aria-disabled={learning.items.length === 0}
                  onClick={(e) => {
                    if (learning.items.length === 0) e.preventDefault();
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-xl border border-white/[0.12] bg-white/[0.06] px-3.5 py-2 text-xs font-semibold text-zinc-200 ${
                    learning.items.length === 0 ? 'opacity-40 cursor-not-allowed' : 'hover:bg-white/[0.12]'
                  }`}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export training data (JSONL)</span>
                </a>
              </div>

              {recentItems.length === 0 ? (
                <p className="text-xs text-zinc-400">
                  No learned items yet. Rate answers in Chat or run a chat review above.
                </p>
              ) : (
                <div className="space-y-2">
                  {recentItems.map((item) => {
                    const isOpen = Boolean(openItems[item.id]);
                    const label = `${item.kind.charAt(0).toUpperCase() + item.kind.slice(1)} · ${(item.question || item.text).slice(0, 80)}`;
                    return (
                      <div key={item.id} className="flex items-start gap-2">
                        <div className="flex-1 rounded-xl border border-white/[0.09] bg-black/25">
                          <button
                            type="button"
                            onClick={() => setOpenItems((p) => ({ ...p, [item.id]: !p[item.id] }))}
                            className="flex items-center justify-between w-full px-3.5 py-2 text-left text-xs font-medium text-zinc-200 hover:bg-white/[0.04]"
                          >
                            <span className="truncate pr-2">{label}</span>
                            {isOpen ? <ChevronUp className="w-3.5 h-3.5 shrink-0" /> : <ChevronDown className="w-3.5 h-3.5 shrink-0" />}
                          </button>
                          {isOpen && (
                            <div className="px-3.5 pb-3 pt-1 border-t border-white/[0.07]">
                              <MarkdownView content={item.text} className="text-xs" />
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteLearningItem(item.id);
                            await onRefresh();
                          }}
                          className="p-2 rounded-xl border border-white/[0.1] text-zinc-400 hover:text-red-400 hover:border-red-500/30"
                          aria-label="Delete learned item"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
