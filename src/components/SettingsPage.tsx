import React, { useState } from 'react';
import { api } from '../api';
import type { PublicSettings } from '../types';

interface SettingsPageProps {
  settings: PublicSettings;
  onRefreshAll: () => Promise<void>;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

type SettingsTab = 'connection' | 'conversation' | 'performance' | 'kb';

export const SettingsPage: React.FC<SettingsPageProps> = ({
  settings,
  onRefreshAll,
  onToast,
}) => {
  const [tab, setTab] = useState<SettingsTab>('connection');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [form, setForm] = useState({
    remember_key: settings.remember_key,
    model: settings.model,
    memory_enabled: settings.memory_enabled,
    rewrite_followups: settings.rewrite_followups,
    memory_turns: settings.memory_turns,
    memory_chars: settings.memory_chars,
    memory_answer_chars: settings.memory_answer_chars,
    max_workers: settings.max_workers,
    max_context_chars: settings.max_context_chars,
    timeout: settings.timeout,
    map_tokens: settings.map_tokens,
    reduce_tokens: settings.reduce_tokens,
    final_tokens: settings.final_tokens,
    top_k: settings.top_k,
    quick_k: settings.quick_k,
    page_size: settings.page_size,
    retries: settings.retries,
    rpm: settings.rpm,
    kb_workers: settings.kb_workers,
    kb_model: settings.kb_model,
    kb_batch: settings.kb_batch,
    kb_tokens: settings.kb_tokens,
  });

  const [saving, setSaving] = useState(false);
  const [flash, setFlash] = useState<{ ok: boolean; message: string } | null>(null);
  const [confirmDeleteChats, setConfirmDeleteChats] = useState(false);
  const [liveModels, setLiveModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);

  const recommendedModels = [
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
    'nvidia/nemotron-3.5-lightning-30b-a3b',
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  ];

  const handleLoadModels = async () => {
    setLoadingModels(true);
    try {
      const res = await api.getModels();
      setLiveModels(res.models || []);
      onToast(`Loaded ${res.models?.length || 0} available model(s).`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoadingModels(false);
    }
  };

  const handleSave = async (testConnection: boolean) => {
    setSaving(true);
    setFlash(null);
    try {
      const payload: Record<string, unknown> = { ...form, testConnection };
      if (apiKeyInput.trim()) {
        payload.api_key = apiKeyInput.trim();
      }
      const res = await api.saveSettings(payload);
      setApiKeyInput('');
      await onRefreshAll();
      if (res.testResult) {
        setFlash(res.testResult);
      } else {
        setFlash({ ok: true, message: 'Settings saved.' });
      }
    } catch (err) {
      setFlash({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  };

  const tabs: Array<{ id: SettingsTab; label: string }> = [
    { id: 'connection', label: 'Connection' },
    { id: 'conversation', label: 'Conversation' },
    { id: 'performance', label: 'Performance' },
    { id: 'kb', label: 'Knowledge base build' },
  ];

  const numField = (
    label: string,
    key: keyof typeof form,
    min: number,
    max: number,
    step = 1,
    help?: string
  ) => (
    <div>
      <label className="block text-xs font-semibold text-zinc-300 mb-1">{label}</label>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number(form[key])}
        onChange={(e) => setForm((p) => ({ ...p, [key]: Number(e.target.value) }))}
        className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3 py-2 text-sm text-white tabular-nums focus:border-teal-400/60 focus:outline-none"
      />
      {help && <p className="text-[11px] text-zinc-500 mt-1">{help}</p>}
    </div>
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-white">Settings</h1>
        <p className="text-sm text-zinc-400 mt-0.5">
          API key, model, conversation memory and performance options.
        </p>
      </div>

      {flash && (
        <div
          className={`rounded-2xl border px-4 py-3 text-sm backdrop-blur-md ${
            flash.ok
              ? 'border-emerald-500/30 bg-emerald-950/60 text-emerald-200'
              : 'border-red-500/30 bg-red-950/60 text-red-200'
          }`}
        >
          {flash.message}
        </div>
      )}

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

      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSave(false);
        }}
        className="rounded-2xl border border-white/[0.09] bg-white/[0.04] backdrop-blur-xl p-4 sm:p-6 space-y-6"
      >
        {tab === 'connection' && (
          <div className="space-y-4 max-w-2xl">
            <div>
              <label className="block text-sm font-semibold text-zinc-100 mb-1">NVIDIA API key</label>
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={settings.hasApiKey ? `Configured (${settings.apiKeyMasked}) — enter new key to replace` : 'nvapi-…'}
                autoComplete="off"
                className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3 py-2 text-sm font-mono text-white placeholder:text-zinc-500 focus:border-teal-400/60 focus:outline-none"
              />
              <p className="text-xs text-zinc-400 mt-1">
                Leave empty to keep the current key or use the NVIDIA_API_KEY server environment variable.
                {settings.apiKeySource === 'env' && ' Currently using NVIDIA_API_KEY from environment.'}
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="block text-sm font-semibold text-zinc-100">LLM model</label>
                <button
                  type="button"
                  onClick={handleLoadModels}
                  disabled={loadingModels}
                  className="text-xs text-teal-300 hover:text-teal-200 underline underline-offset-2 disabled:opacity-50"
                >
                  {loadingModels ? 'Loading models…' : 'Fetch live models'}
                </button>
              </div>
              <input
                type="text"
                value={form.model}
                onChange={(e) => setForm((p) => ({ ...p, model: e.target.value }))}
                className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3 py-2 text-sm font-mono text-white focus:border-teal-400/60 focus:outline-none"
              />
              <div className="flex flex-wrap gap-1.5 mt-2">
                {Array.from(new Set([...recommendedModels, ...liveModels])).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setForm((p) => ({ ...p, model: m }))}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-mono transition-colors ${
                      form.model === m
                        ? 'border-teal-400/60 bg-teal-500/20 text-teal-100'
                        : 'border-white/[0.12] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09] hover:text-white'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-sm text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={form.remember_key}
                onChange={(e) => setForm((p) => ({ ...p, remember_key: e.target.checked }))}
                className="rounded border-white/20 bg-black/40 text-teal-500"
              />
              <span>Remember the API key on this server (saved in settings.json)</span>
            </label>
          </div>
        )}

        {tab === 'conversation' && (
          <div className="space-y-4 max-w-3xl">
            <label className="flex items-start gap-2.5 text-sm text-zinc-200 cursor-pointer">
              <input
                type="checkbox"
                checked={form.memory_enabled}
                onChange={(e) => setForm((p) => ({ ...p, memory_enabled: e.target.checked }))}
                className="mt-0.5 rounded border-white/20 bg-black/40 text-teal-500"
              />
              <span>
                <strong className="text-white">Remember the conversation</strong>
                <span className="block text-xs text-zinc-400">
                  Earlier questions and answers of the open chat are used as context.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-sm text-zinc-200 cursor-pointer">
              <input
                type="checkbox"
                checked={form.rewrite_followups}
                onChange={(e) => setForm((p) => ({ ...p, rewrite_followups: e.target.checked }))}
                className="mt-0.5 rounded border-white/20 bg-black/40 text-teal-500"
              />
              <span>
                <strong className="text-white">Rewrite follow-ups into standalone questions</strong>
                <span className="block text-xs text-zinc-400">
                  One small extra LLM call per question so retrieval finds the right rows for follow-ups like "and for March?".
                </span>
              </span>
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
              {numField(
                'Recent turns kept word-for-word',
                'memory_turns',
                1,
                50,
                1,
                'Older turns are condensed into a rolling summary.'
              )}
              {numField('Max history chars in a prompt', 'memory_chars', 2000, 200000, 1000)}
              {numField('Max chars kept per previous answer', 'memory_answer_chars', 500, 20000, 500)}
            </div>
          </div>
        )}

        {tab === 'performance' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {numField('Concurrent requests', 'max_workers', 1, 64)}
            {numField('Max context chars / call', 'max_context_chars', 10000, 2000000, 10000)}
            {numField('API timeout (s)', 'timeout', 30, 3600, 30)}
            {numField('Map max tokens', 'map_tokens', 256, 32768, 256)}
            {numField('Reduce max tokens', 'reduce_tokens', 256, 32768, 256)}
            {numField('Final max tokens', 'final_tokens', 256, 65536, 256)}
            {numField('Deep-search top-K (0 = all vectors)', 'top_k', 0, 1000000, 500)}
            {numField('Quick Ask raw excerpts (0 = digests only)', 'quick_k', 0, 5000, 25)}
            {numField('Scroll page size', 'page_size', 100, 20000, 100)}
            {numField('Max retries', 'retries', 1, 10)}
          </div>
        )}

        {tab === 'kb' && (
          <div className="space-y-4 max-w-2xl">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {numField(
                'Max requests per minute (0 = unlimited)',
                'rpm',
                0,
                5000,
                1,
                "Your NVIDIA plan's limit. A 429 error means this is set too high."
              )}
              {numField(
                'Parallel requests',
                'kb_workers',
                1,
                128,
                1,
                'Lower it if you see 429 / rate-limit warnings.'
              )}
            </div>
            <div>
              <label className="block text-xs font-semibold text-zinc-300 mb-1">
                Build model (blank = same as above)
              </label>
              <input
                type="text"
                value={form.kb_model}
                onChange={(e) => setForm((p) => ({ ...p, kb_model: e.target.value }))}
                className="w-full rounded-xl border border-white/[0.12] bg-black/35 px-3 py-2 text-sm font-mono text-white focus:border-teal-400/60 focus:outline-none"
              />
              <p className="text-[11px] text-zinc-500 mt-1">
                A smaller/faster model makes the one-time build much quicker.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {numField('Chars per call', 'kb_batch', 10000, 400000, 10000)}
              {numField('Output tokens per call', 'kb_tokens', 256, 8192, 100)}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-white/[0.08]">
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-5 py-2.5 text-sm font-semibold text-white hover:from-teal-500 hover:to-emerald-500 disabled:opacity-50"
          >
            Save settings
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSave(true)}
            className="rounded-xl border border-white/[0.12] bg-white/[0.06] px-5 py-2.5 text-sm font-semibold text-zinc-100 hover:bg-white/[0.12] disabled:opacity-50"
          >
            {saving ? 'Testing…' : 'Save & test connection'}
          </button>
        </div>
      </form>

      {/* Data & Maintenance */}
      <div className="rounded-2xl border border-white/[0.09] bg-white/[0.04] backdrop-blur-xl p-4 sm:p-6 space-y-4">
        <h2 className="text-base font-bold text-white">Data & maintenance</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-start">
          <button
            type="button"
            onClick={async () => {
              const res = await api.clearMapCache();
              onToast(`Removed ${res.removed} cached batch analyses.`, 'success');
            }}
            className="rounded-xl border border-white/[0.12] bg-white/[0.06] px-4 py-2.5 text-sm font-semibold text-zinc-100 hover:bg-white/[0.12]"
          >
            Clear map cache
          </button>
          <button
            type="button"
            onClick={async () => {
              await api.refreshSources();
              await onRefreshAll();
              onToast('Workbook list reloaded.', 'success');
            }}
            className="rounded-xl border border-white/[0.12] bg-white/[0.06] px-4 py-2.5 text-sm font-semibold text-zinc-100 hover:bg-white/[0.12]"
          >
            Refresh workbook list
          </button>
          <div className="space-y-2">
            <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmDeleteChats}
                onChange={(e) => setConfirmDeleteChats(e.target.checked)}
                className="rounded border-white/20 bg-black/40 text-red-500"
              />
              <span>Confirm deleting all chats</span>
            </label>
            <button
              type="button"
              disabled={!confirmDeleteChats}
              onClick={async () => {
                await api.deleteAllChats();
                setConfirmDeleteChats(false);
                await onRefreshAll();
                onToast('All conversations deleted.', 'info');
              }}
              className="w-full rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm font-semibold text-red-300 hover:bg-red-500/20 disabled:opacity-40"
            >
              Delete all chats
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
