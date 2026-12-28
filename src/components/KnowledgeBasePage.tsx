import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Download, Lock, LogIn, Trash2, UserPlus } from 'lucide-react';
import { api, streamSse } from '../api';
import { CATEGORY_LABELS, classifySourceCategory, sortSourcesByCategory } from '../sourceCategory';
import type { AuthUser, KnowledgeBaseData, SourceCategory, SourceInfo, SystemStatus, UploadEntry } from '../types';
import { FileUploader } from './FileUploader';
import { MarkdownView } from './MarkdownView';

interface KnowledgeBasePageProps {
  status: SystemStatus;
  sources: SourceInfo[];
  uploads: UploadEntry[];
  onRefreshAll: () => Promise<void>;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
  user: AuthUser | null;
  onOpenAuth: (mode?: 'login' | 'register', reason?: string) => void;
}

export const KnowledgeBasePage: React.FC<KnowledgeBasePageProps> = ({
  status,
  sources,
  uploads,
  onRefreshAll,
  onToast,
  user,
  onOpenAuth,
}) => {
  const [storedOpen, setStoredOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState<'all' | SourceCategory>('all');
  const [uploadCategory, setUploadCategory] = useState<SourceCategory | 'auto'>('auto');
  const [selectedTargets, setSelectedTargets] = useState<string[]>([]);
  const [forceRebuild, setForceRebuild] = useState(false);
  const [firstN, setFirstN] = useState(Math.min(5, Math.max(1, sources.length)));
  const [skipReady, setSkipReady] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<
    | { kind: 'single'; sourceId: string; name: string }
    | { kind: 'selected'; ids: string[] }
    | { kind: 'category'; category: SourceCategory; count: number }
    | null
  >(null);

  const sortedSources = useMemo(() => sortSourcesByCategory(sources), [sources]);

  const categoryCounts = useMemo(() => {
    const counts: Record<SourceCategory, number> = { mis: 0, policy: 0, cam: 0, avg_rates: 0, other: 0 };
    for (const s of sortedSources) {
      counts[s.category ?? classifySourceCategory(s.file_name)] += 1;
    }
    return counts;
  }, [sortedSources]);

  const visibleSources = useMemo(() => {
    if (activeCategory === 'all') return sortedSources;
    return sortedSources.filter(
      (s) => (s.category ?? classifySourceCategory(s.file_name)) === activeCategory
    );
  }, [sortedSources, activeCategory]);

  const groupedSources = useMemo(() => {
    const groups: Record<SourceCategory, SourceInfo[]> = { mis: [], policy: [], cam: [], avg_rates: [], other: [] };
    for (const s of sortedSources) {
      groups[s.category ?? classifySourceCategory(s.file_name)].push(s);
    }
    return groups;
  }, [sortedSources]);

  const visibleUploads = useMemo(() => {
    if (activeCategory === 'all') return uploads;
    return uploads.filter((u) => (u.category ?? classifySourceCategory(u.name)) === activeCategory);
  }, [uploads, activeCategory]);

  const [building, setBuilding] = useState(false);
  const [buildLogs, setBuildLogs] = useState<string[]>([]);
  const [buildProgress, setBuildProgress] = useState<{ done: number; total: number } | null>(null);

  const [inspectId, setInspectId] = useState('');
  const [inspectKb, setInspectKb] = useState<KnowledgeBaseData | null>(null);
  const [openSheets, setOpenSheets] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setFirstN((prev) => Math.min(Math.max(1, sources.length), Math.max(1, prev)));
  }, [sources.length]);

  useEffect(() => {
    if (!inspectId) {
      setInspectKb(null);
      return;
    }
    api
      .getKb(inspectId)
      .then(setInspectKb)
      .catch(() => setInspectKb(null));
  }, [inspectId]);

  const requireSignIn = (reason = 'Sign in or register to input data or modify the Knowledge Base.') => {
    if (!user) {
      onOpenAuth('login', reason);
      return false;
    }
    return true;
  };

  const runBuild = async (mode: 'selected' | 'missing' | 'first_n') => {
    if (building) return;
    if (!requireSignIn('Sign in or register to build or rebuild Knowledge Base digests.')) return;
    if (mode === 'selected' && selectedTargets.length === 0) {
      onToast('Select at least one workbook to build.', 'info');
      return;
    }

    setBuilding(true);
    setBuildLogs([]);
    setBuildProgress(null);

    try {
      await streamSse(
        '/api/kb/build',
        {
          mode,
          sourceIds: selectedTargets,
          firstN,
          skipReady,
          force: forceRebuild,
        },
        (ev, data) => {
          if (ev === 'log') {
            setBuildLogs((prev) => [...prev, String(data.message || '')]);
          } else if (ev === 'progress') {
            setBuildProgress({ done: Number(data.done || 0), total: Number(data.total || 1) });
            if (data.message) {
              setBuildLogs((prev) => [...prev, String(data.message)]);
            }
          } else if (ev === 'error') {
            onToast(String(data.message || 'Build error'), 'error');
            setBuildLogs((prev) => [...prev, `Error: ${String(data.message || '')}`]);
          }
        }
      );
      await onRefreshAll();
      if (inspectId) {
        api.getKb(inspectId).then(setInspectKb).catch(() => {});
      }
      onToast('Knowledge base build finished.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBuilding(false);
    }
  };

  const handleDeleteSelectedKbs = async () => {
    if (!requireSignIn('Sign in or register to clear Knowledge Base digests.')) return;
    if (selectedTargets.length === 0) return;
    try {
      await api.deleteKb(selectedTargets);
      setSelectedTargets([]);
      await onRefreshAll();
      onToast('Selected digests cleared (raw files & vectors preserved).', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const executePermanentDelete = async () => {
    if (!pendingDelete || deleting) return;
    if (!requireSignIn('Sign in or register to delete files from the Knowledge Base.')) return;
    setDeleting(true);
    try {
      let removedIds: string[] = [];
      if (pendingDelete.kind === 'single') {
        await api.deleteUpload(pendingDelete.sourceId);
        removedIds = [pendingDelete.sourceId];
        onToast(`Permanently deleted ${pendingDelete.name}.`, 'success');
      } else if (pendingDelete.kind === 'selected') {
        const res = await api.deleteUploadsPermanent({
          sourceIds: pendingDelete.ids,
          fallbackIds: pendingDelete.ids,
        });
        removedIds = res.deletedIds || pendingDelete.ids;
        onToast(`Permanently deleted ${res.deletedCount} workbook(s), vectors, and digests.`, 'success');
      } else if (pendingDelete.kind === 'category') {
        const fallbackIds = Array.from(
          new Set([
            ...sortedSources
              .filter((s) => (s.category ?? classifySourceCategory(s.file_name)) === pendingDelete.category)
              .map((s) => s.source_id),
            ...uploads
              .filter((u) => (u.category ?? classifySourceCategory(u.name)) === pendingDelete.category)
              .map((u) => u.source_id),
          ])
        );
        const res = await api.deleteUploadsPermanent({
          category: pendingDelete.category,
          fallbackIds,
        });
        removedIds = res.deletedIds || fallbackIds;
        onToast(
          `Permanently deleted all ${res.deletedCount} file(s) from ${CATEGORY_LABELS[pendingDelete.category]}.`,
          'success'
        );
      }
      if (removedIds.length > 0) {
        const removedSet = new Set(removedIds);
        setSelectedTargets((prev) => prev.filter((id) => !removedSet.has(id)));
        if (inspectId && removedSet.has(inspectId)) {
          setInspectId('');
          setInspectKb(null);
        }
      }
      setPendingDelete(null);
      await onRefreshAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setDeleting(false);
    }
  };

  const statusTone = (st: SourceInfo['kb_status']) => {
    if (st === 'Ready') return 'text-emerald-400 font-medium';
    if (st === 'Incomplete' || st === 'Stale (data changed)') return 'text-amber-400 font-medium';
    return 'text-zinc-500';
  };

  return (
    <div className="space-y-5">
      {/* Page header */}
      <div>
        <h1 className="text-xl sm:text-2xl font-bold text-white">Knowledge Base</h1>
        <p className="text-sm text-zinc-400 mt-0.5">
          Analyze each workbook once and reuse the digest for fast answers.
        </p>
      </div>

      {/* 4 KPI summary strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border border-white/[0.09] bg-white/[0.04] backdrop-blur-md px-4 py-3.5">
          <div className="text-xs font-medium text-zinc-400">Workbooks</div>
          <div className="text-2xl font-bold text-white tabular-nums mt-1">
            {status.workbooksCount.toLocaleString()}
          </div>
          <div className="text-xs text-zinc-500 mt-0.5">indexed in storage</div>
        </div>
        <div className="rounded-2xl border border-white/[0.09] bg-white/[0.04] backdrop-blur-md px-4 py-3.5">
          <div className="text-xs font-medium text-zinc-400">Knowledge bases</div>
          <div className="text-2xl font-bold text-white tabular-nums mt-1">
            {status.readyCount.toLocaleString()}
          </div>
          <div className="text-xs text-zinc-500 mt-0.5 tabular-nums">
            of {status.workbooksCount.toLocaleString()} built
          </div>
        </div>
        <div className="rounded-2xl border border-white/[0.09] bg-white/[0.04] backdrop-blur-md px-4 py-3.5">
          <div className="text-xs font-medium text-zinc-400">Vectors</div>
          <div className="text-2xl font-bold text-white tabular-nums mt-1">
            {status.totalVectors.toLocaleString()}
          </div>
          <div className="text-xs text-zinc-500 mt-0.5">indexed chunks</div>
        </div>
        <div className="rounded-2xl border border-white/[0.09] bg-white/[0.04] backdrop-blur-md px-4 py-3.5">
          <div className="text-xs font-medium text-zinc-400">Chats</div>
          <div className="text-2xl font-bold text-white tabular-nums mt-1">
            {status.chatsCount.toLocaleString()}
          </div>
          <div className="text-xs text-zinc-500 mt-0.5">saved conversations</div>
        </div>
      </div>

      {/* Upload & Stored Files */}
      <div className="rounded-2xl border border-white/[0.09] bg-white/[0.04] backdrop-blur-xl p-4 sm:p-6 space-y-5">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-white">Add data by category</h2>
              <p className="text-xs text-zinc-400">
                Choose a target category (or Auto-detect) to upload files directly into MIS Files, Policies, CAM, or Average Bank Interest Rates.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'auto', label: 'Auto-detect' },
                { id: 'mis', label: CATEGORY_LABELS.mis },
                { id: 'policy', label: CATEGORY_LABELS.policy },
                { id: 'cam', label: CATEGORY_LABELS.cam },
                { id: 'avg_rates', label: CATEGORY_LABELS.avg_rates },
                { id: 'other', label: CATEGORY_LABELS.other },
              ] as Array<{ id: SourceCategory | 'auto'; label: string }>
            ).map((opt) => {
              const active = uploadCategory === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setUploadCategory(opt.id)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    active
                      ? 'border-teal-400/60 bg-teal-500/20 text-teal-200 font-semibold'
                      : 'border-white/[0.09] bg-black/25 text-zinc-300 hover:bg-white/[0.07]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {user ? (
            <FileUploader
              targetCategory={uploadCategory}
              onUploaded={async (res) => {
                for (const m of res.messages) onToast(m, 'success');
                for (const e of res.errors) onToast(e, 'error');
                await onRefreshAll();
              }}
            />
          ) : (
            <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl border border-amber-400/35 bg-amber-500/15 flex items-center justify-center shrink-0">
                  <Lock className="w-4 h-4 text-amber-300" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-white">Authentication required to add or modify data</div>
                  <p className="text-xs text-zinc-300 mt-0.5">
                    You can inspect existing workbooks and digests below as a guest. Sign in or register to upload files, build digests, or delete records.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenAuth('login', 'Sign in to add data to the Knowledge Base.')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:from-teal-500 hover:to-emerald-500 transition-colors"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Sign in</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAuth('register', 'Create an account to add data to the Knowledge Base.')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.14] bg-white/[0.06] hover:bg-white/[0.12] px-3.5 py-2 text-xs font-semibold text-zinc-100 transition-colors"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Register</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {uploads.length > 0 && (
          <div className="border-t border-white/[0.08] pt-4">
            <button
              type="button"
              onClick={() => setStoredOpen((v) => !v)}
              className="flex items-center justify-between w-full text-sm font-semibold text-zinc-200 hover:text-white"
            >
              <span>
                Stored raw files ({visibleUploads.length}
                {activeCategory !== 'all' ? ` in ${CATEGORY_LABELS[activeCategory]}` : ''})
              </span>
              {storedOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {storedOpen && (
              <div className="mt-3 divide-y divide-white/[0.06] rounded-xl border border-white/[0.09] bg-black/25 max-h-80 overflow-y-auto">
                {visibleUploads.length === 0 ? (
                  <div className="px-3.5 py-3 text-xs text-zinc-400">
                    No stored files in this category.
                  </div>
                ) : (
                  visibleUploads.map((u) => {
                    const cat = u.category ?? classifySourceCategory(u.name);
                    return (
                      <div key={u.source_id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-zinc-100 truncate">{u.name}</span>
                            <span className="rounded-full border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-300 shrink-0">
                              {CATEGORY_LABELS[cat]}
                            </span>
                          </div>
                          <div className="text-xs text-zinc-500 tabular-nums">Added {u.added} · {u.chunks} chunks</div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {u.exists && (
                            <a
                              href={`/api/uploads/${encodeURIComponent(u.source_id)}/download`}
                              className="inline-flex items-center gap-1 rounded-lg border border-white/[0.12] bg-white/[0.05] px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.1]"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Download</span>
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              if (!requireSignIn('Sign in or register to delete stored raw files.')) return;
                              setPendingDelete({ kind: 'single', sourceId: u.source_id, name: u.name });
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/20"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete permanently</span>
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        )}

        <hr className="border-white/[0.08]" />

        {sources.length === 0 ? (
          <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            No records yet. Add a file above.
          </div>
        ) : (
          <div className="space-y-6">
            {/* Category Tabs & Category Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { id: 'all', label: 'All', count: sortedSources.length },
                    { id: 'mis', label: CATEGORY_LABELS.mis, count: categoryCounts.mis },
                    { id: 'policy', label: CATEGORY_LABELS.policy, count: categoryCounts.policy },
                    { id: 'cam', label: CATEGORY_LABELS.cam, count: categoryCounts.cam },
                    { id: 'avg_rates', label: CATEGORY_LABELS.avg_rates, count: categoryCounts.avg_rates },
                    ...(categoryCounts.other > 0
                      ? [{ id: 'other' as const, label: CATEGORY_LABELS.other, count: categoryCounts.other }]
                      : []),
                  ] as Array<{ id: 'all' | SourceCategory; label: string; count: number }>
                ).map((tab) => {
                  const isActive = activeCategory === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setActiveCategory(tab.id);
                        if (tab.id !== 'all') setUploadCategory(tab.id);
                      }}
                      className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors ${
                        isActive
                          ? 'border-teal-400/50 bg-teal-500/20 text-teal-200 font-semibold'
                          : 'border-white/[0.09] bg-black/25 text-zinc-300 hover:bg-white/[0.07]'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span className="rounded-full bg-white/[0.08] px-1.5 py-0.5 text-[11px] tabular-nums text-zinc-200">
                        {tab.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {activeCategory !== 'all' && visibleSources.length > 0 && (
                <button
                  type="button"
                  disabled={building || deleting}
                  onClick={() => {
                    if (!requireSignIn('Sign in or register to delete files from the Knowledge Base.')) return;
                    setPendingDelete({
                      kind: 'category',
                      category: activeCategory,
                      count: visibleSources.length,
                    });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/20 disabled:opacity-40 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    Delete all {CATEGORY_LABELS[activeCategory]} permanently ({visibleSources.length})
                  </span>
                </button>
              )}
            </div>

            {/* Inline Permanent Delete Confirmation */}
            {pendingDelete && (
              <div className="rounded-xl border border-red-500/40 bg-red-950/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs sm:text-sm text-red-100">
                  <strong className="text-red-300">Permanent delete:</strong>{' '}
                  {pendingDelete.kind === 'single' && (
                    <>
                      Remove <span className="font-semibold">{pendingDelete.name}</span>, its vector chunks, and its KB digest permanently?
                    </>
                  )}
                  {pendingDelete.kind === 'selected' && (
                    <>
                      Remove all <span className="font-semibold">{pendingDelete.ids.length}</span> selected file(s), their vector chunks, and their KB digests permanently?
                    </>
                  )}
                  {pendingDelete.kind === 'category' && (
                    <>
                      Remove all <span className="font-semibold">{pendingDelete.count}</span> file(s) in{' '}
                      <span className="font-semibold">{CATEGORY_LABELS[pendingDelete.category]}</span>, including raw files, vector chunks, and KB digests permanently?
                    </>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => setPendingDelete(null)}
                    className="rounded-lg border border-white/[0.14] bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.12] disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={executePermanentDelete}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{deleting ? 'Deleting…' : 'Confirm Permanent Delete'}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Workbooks Table */}
            <div className="overflow-x-auto rounded-xl border border-white/[0.09]">
              <table className="min-w-full border-collapse text-left text-sm">
                <thead className="bg-white/[0.05] border-b border-white/[0.09] text-xs text-zinc-300">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold w-10">
                      <input
                        type="checkbox"
                        aria-label="Select visible workbooks"
                        checked={
                          visibleSources.length > 0 &&
                          visibleSources.every((s) => selectedTargets.includes(s.source_id))
                        }
                        onChange={(e) => {
                          const visIds = visibleSources.map((s) => s.source_id);
                          if (e.target.checked) {
                            setSelectedTargets((prev) => Array.from(new Set([...prev, ...visIds])));
                          } else {
                            const visSet = new Set(visIds);
                            setSelectedTargets((prev) => prev.filter((id) => !visSet.has(id)));
                          }
                        }}
                        className="rounded border-white/25 bg-black/40 text-teal-500 focus:ring-teal-500"
                      />
                    </th>
                    <th className="px-3 py-2.5 font-semibold w-12">#</th>
                    <th className="px-3 py-2.5 font-semibold">Workbook</th>
                    <th className="px-3 py-2.5 font-semibold">Category</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Chunks</th>
                    <th className="px-3 py-2.5 font-semibold">Status</th>
                    <th className="px-3 py-2.5 font-semibold">Built at</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06] bg-black/25">
                  {visibleSources.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-6 text-center text-xs text-zinc-400">
                        No workbooks in {activeCategory === 'all' ? 'the Knowledge Base' : CATEGORY_LABELS[activeCategory]}. Add files above to populate this category.
                      </td>
                    </tr>
                  ) : (
                    visibleSources.map((s, idx) => {
                      const cat = s.category ?? classifySourceCategory(s.file_name);
                      const checked = selectedTargets.includes(s.source_id);
                      const badgeClass =
                        cat === 'mis'
                          ? 'border-sky-400/35 bg-sky-500/15 text-sky-200'
                          : cat === 'policy'
                          ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                          : cat === 'cam'
                          ? 'border-amber-400/35 bg-amber-500/15 text-amber-200'
                          : cat === 'avg_rates'
                          ? 'border-cyan-400/35 bg-cyan-500/15 text-cyan-200'
                          : 'border-white/15 bg-white/[0.06] text-zinc-300';
                      return (
                        <tr key={s.source_id} className="hover:bg-white/[0.04]">
                          <td className="px-3 py-2.5">
                            <input
                              type="checkbox"
                              aria-label={`Select ${s.file_name}`}
                              checked={checked}
                              onChange={() =>
                                setSelectedTargets((prev) =>
                                  checked ? prev.filter((id) => id !== s.source_id) : [...prev, s.source_id]
                                )
                              }
                              className="rounded border-white/25 bg-black/40 text-teal-500 focus:ring-teal-500"
                            />
                          </td>
                          <td className="px-3 py-2.5 text-zinc-500 tabular-nums">{idx + 1}</td>
                          <td className="px-3 py-2.5 font-medium text-zinc-100">{s.file_name}</td>
                          <td className="px-3 py-2.5">
                            <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${badgeClass}`}>
                              {CATEGORY_LABELS[cat]}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right text-zinc-300 tabular-nums">
                            {s.chunks.toLocaleString()}
                          </td>
                          <td className={`px-3 py-2.5 ${statusTone(s.kb_status)}`}>{s.kb_status}</td>
                          <td className="px-3 py-2.5 text-zinc-400 tabular-nums whitespace-nowrap">
                            {s.built_at || '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <button
                              type="button"
                              disabled={building || deleting}
                              onClick={() => {
                                if (!requireSignIn('Sign in or register to delete files from the Knowledge Base.')) return;
                                setPendingDelete({
                                  kind: 'single',
                                  sourceId: s.source_id,
                                  name: s.file_name,
                                });
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-xs font-medium text-red-300 hover:bg-red-500/20 disabled:opacity-40 whitespace-nowrap"
                              title={`Permanently delete ${s.file_name}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Build Controls */}
            <div className="space-y-4">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-sm font-semibold text-zinc-100">
                    Workbooks to build / rebuild
                  </label>
                  <div className="flex gap-3 text-xs text-zinc-400">
                    <button
                      type="button"
                      onClick={() => setSelectedTargets(visibleSources.map((s) => s.source_id))}
                      className="hover:text-white"
                    >
                      Select all{activeCategory !== 'all' ? ` (${CATEGORY_LABELS[activeCategory]})` : ''}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedTargets([])}
                      className="hover:text-white"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {visibleSources.map((s) => {
                    const checked = selectedTargets.includes(s.source_id);
                    return (
                      <button
                        key={s.source_id}
                        type="button"
                        onClick={() =>
                          setSelectedTargets((prev) =>
                            checked ? prev.filter((id) => id !== s.source_id) : [...prev, s.source_id]
                          )
                        }
                        className={`rounded-full border px-3 py-1.5 text-xs transition-colors ${
                          checked
                            ? 'border-teal-400/50 bg-teal-500/20 text-teal-200 font-semibold'
                            : 'border-white/[0.09] bg-black/25 text-zinc-300 hover:bg-white/[0.07]'
                        }`}
                      >
                        {s.file_name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-sm text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={forceRebuild}
                  onChange={(e) => setForceRebuild(e.target.checked)}
                  className="rounded border-white/20 bg-black/40 text-teal-500 focus:ring-teal-500"
                />
                <span>Force full rebuild (ignore existing digests)</span>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <button
                  type="button"
                  disabled={building || deleting}
                  onClick={() => runBuild('selected')}
                  className="rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-4 py-2.5 text-sm font-semibold text-white hover:from-teal-500 hover:to-emerald-500 disabled:opacity-50"
                >
                  Build selected ({selectedTargets.length})
                </button>
                <button
                  type="button"
                  disabled={building || deleting}
                  onClick={() => runBuild('missing')}
                  className="rounded-xl border border-white/[0.12] bg-white/[0.06] px-4 py-2.5 text-sm font-semibold text-zinc-100 hover:bg-white/[0.12] disabled:opacity-50"
                >
                  Build all not ready
                </button>
                <button
                  type="button"
                  disabled={building || deleting || selectedTargets.length === 0}
                  onClick={handleDeleteSelectedKbs}
                  className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-sm font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-40"
                >
                  Clear selected digests
                </button>
                <button
                  type="button"
                  disabled={building || deleting || selectedTargets.length === 0}
                  onClick={() => {
                    if (!requireSignIn('Sign in or register to delete files from the Knowledge Base.')) return;
                    setPendingDelete({ kind: 'selected', ids: selectedTargets });
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/40 bg-red-500/15 px-4 py-2.5 text-sm font-semibold text-red-200 hover:bg-red-500/25 disabled:opacity-40"
                >
                  <Trash2 className="w-4 h-4 shrink-0" />
                  <span>Delete permanently ({selectedTargets.length})</span>
                </button>
              </div>

              {/* Build first N */}
              <div className="pt-2 border-t border-white/[0.07] space-y-2.5">
                <div className="text-sm font-semibold text-zinc-100">
                  Build the first N workbooks <span className="font-normal text-zinc-400">(in the order of the table above)</span>
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="flex items-center gap-2">
                    <label htmlFor="first-n" className="text-xs font-medium text-zinc-400">
                      N
                    </label>
                    <input
                      id="first-n"
                      type="number"
                      min={1}
                      max={Math.max(1, sources.length)}
                      value={firstN}
                      onChange={(e) => setFirstN(Math.max(1, Number(e.target.value) || 1))}
                      className="w-20 rounded-xl border border-white/[0.12] bg-black/35 px-3 py-1.5 text-sm text-white tabular-nums focus:border-teal-400/60 focus:outline-none"
                    />
                  </div>
                  <label className="inline-flex items-center gap-2 text-sm text-zinc-300 cursor-pointer flex-1">
                    <input
                      type="checkbox"
                      checked={skipReady}
                      onChange={(e) => setSkipReady(e.target.checked)}
                      className="rounded border-white/20 bg-black/40 text-teal-500"
                    />
                    <span>Skip workbooks that are already ready</span>
                  </label>
                  <button
                    type="button"
                    disabled={building}
                    onClick={() => runBuild('first_n')}
                    className="rounded-xl border border-white/[0.12] bg-white/[0.06] px-4 py-2 text-sm font-semibold text-zinc-100 hover:bg-white/[0.12] disabled:opacity-50 shrink-0"
                  >
                    Build first N
                  </button>
                </div>
              </div>

              {/* Build Status & Logs */}
              {(building || buildLogs.length > 0) && (
                <div className="rounded-xl border border-white/[0.09] bg-black/35 p-4 space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-semibold text-zinc-200">
                    <span>{building ? 'Building knowledge base…' : 'Knowledge base build finished'}</span>
                    {buildProgress && (
                      <span className="tabular-nums">
                        {buildProgress.done} / {buildProgress.total} batches
                      </span>
                    )}
                  </div>
                  {buildProgress && (
                    <div className="h-2 w-full rounded-full bg-white/[0.08] overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-emerald-400 to-teal-400 transition-all"
                        style={{
                          width: `${Math.min(100, Math.round((buildProgress.done / Math.max(1, buildProgress.total)) * 100))}%`,
                        }}
                      />
                    </div>
                  )}
                  <div className="max-h-44 overflow-y-auto space-y-1 text-xs font-mono text-zinc-400">
                    {buildLogs.map((l, i) => (
                      <div key={i}>{l}</div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <hr className="border-white/[0.08]" />

            {/* Inspect a digest */}
            <div className="space-y-3">
              <label htmlFor="inspect-kb" className="block text-sm font-semibold text-zinc-100">
                Inspect a digest
              </label>
              <select
                id="inspect-kb"
                value={inspectId}
                onChange={(e) => setInspectId(e.target.value)}
                className="w-full sm:max-w-md rounded-xl border border-white/[0.12] bg-black/40 px-3 py-2 text-sm text-zinc-100 focus:border-teal-400/60 focus:outline-none"
              >
                <option value="" className="bg-[#0c1817]">—</option>
                {(['mis', 'policy', 'cam', 'avg_rates', 'other'] as SourceCategory[]).map((cat) => {
                  const items = groupedSources[cat];
                  if (items.length === 0) return null;
                  return (
                    <optgroup key={cat} label={`${CATEGORY_LABELS[cat]} (${items.length})`} className="bg-[#0c1817] text-zinc-300">
                      {items.map((s) => (
                        <option key={s.source_id} value={s.source_id} className="bg-[#0c1817] text-zinc-100">
                          {s.file_name}
                        </option>
                      ))}
                    </optgroup>
                  );
                })}
              </select>

              {inspectKb && (
                <div className="space-y-4 pt-2">
                  <div className="text-xs text-zinc-400">
                    Workbook digest · Model <span className="font-mono text-zinc-200">{inspectKb.model}</span> · Built {inspectKb.built_at}
                  </div>
                  <div className="rounded-xl border border-white/[0.09] bg-black/30 p-4">
                    <MarkdownView content={inspectKb.workbook_digest} />
                  </div>
                  <div className="space-y-2">
                    {Object.entries(inspectKb.sheets || {}).map(([sheetName, v]) => {
                      const isOpen = Boolean(openSheets[sheetName]);
                      return (
                        <div key={sheetName} className="rounded-xl border border-white/[0.09] bg-black/25">
                          <button
                            type="button"
                            onClick={() => setOpenSheets((p) => ({ ...p, [sheetName]: !p[sheetName] }))}
                            className="flex items-center justify-between w-full px-4 py-2.5 text-sm font-medium text-zinc-100 hover:bg-white/[0.04]"
                          >
                            <span>
                              Sheet: {sheetName} <span className="text-xs text-zinc-400 tabular-nums">({v.chunks} chunks)</span>
                            </span>
                            {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                          </button>
                          {isOpen && (
                            <div className="px-4 pb-4 pt-2 border-t border-white/[0.07]">
                              <MarkdownView content={v.digest} />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
