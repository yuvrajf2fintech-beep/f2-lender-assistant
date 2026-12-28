import React, { useCallback, useEffect, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import {
  Bot,
  Brain,
  History,
  Landmark,
  LogIn,
  LogOut,
  Menu,
  MessageSquare,
  Percent,
  Plus,
  Settings as SettingsIcon,
  UserCheck,
  X,
} from 'lucide-react';
import { api } from './api';
import { BANKING_PARTNERS, mergePartnersWithLiveKb, type BankingPartnerCardData } from './bankingPartners';
import { AssistantPage } from './components/AssistantPage';
import { AuthModal } from './components/AuthModal';
import { BankingPartnersPage } from './components/BankingPartnersPage';
import { ChatPage } from './components/ChatPage';
import { InterestRatesPage } from './components/InterestRatesPage';
import { IntroSplash } from './components/IntroSplash';
import { KnowledgeBasePage } from './components/KnowledgeBasePage';
import { SettingsPage } from './components/SettingsPage';
import type {
  AssistantConfig,
  AuthUser,
  Conversation,
  LearningData,
  PageId,
  PublicSettings,
  SourceInfo,
  SystemStatus,
  UploadEntry,
} from './types';

const F2_LOGO_URL = 'https://s3.ap-south-1.amazonaws.com/assets.ynos.in/startup-logos/YNOS471125.jpg';

function makeLocalId() {
  return Math.random().toString(16).slice(2, 14);
}

const NAV_GROUPS: Array<{
  group: string;
  items: Array<{ id: PageId; label: string; icon: React.ComponentType<{ className?: string }> }>;
}> = [
  {
    group: 'Workspace',
    items: [
      { id: 'chat', label: 'Chat', icon: MessageSquare },
      { id: 'partners', label: 'Banking Partners', icon: Landmark },
      { id: 'rates', label: 'Interest Rates', icon: Percent },
      { id: 'kb', label: 'Knowledge Base', icon: Brain },
    ],
  },
  {
    group: 'System',
    items: [
      { id: 'assistant', label: 'Assistant', icon: Bot },
      { id: 'settings', label: 'Settings', icon: SettingsIcon },
    ],
  },
];

export default function App() {
  const [showIntro, setShowIntro] = useState(true);
  const [page, setPage] = useState<PageId>('chat');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [mobileChatsOpen, setMobileChatsOpen] = useState(false);

  const [status, setStatus] = useState<SystemStatus>({
    connected: false,
    problem: null,
    totalVectors: 0,
    model: 'nvidia/nemotron-3-ultra-550b-a55b',
    memoryEnabled: true,
    workbooksCount: 0,
    readyCount: 0,
    chatsCount: 0,
  });
  const [sources, setSources] = useState<SourceInfo[]>([]);
  const [uploads, setUploads] = useState<UploadEntry[]>([]);
  const [chatAttachments, setChatAttachments] = useState<UploadEntry[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeChatId, setActiveChatId] = useState<string>(() => makeLocalId());
  const [assistantCfg, setAssistantCfg] = useState<AssistantConfig | null>(null);
  const [learning, setLearning] = useState<LearningData>({ pending: [], items: [], turns_since_review: 0 });
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [partners, setPartners] = useState<BankingPartnerCardData[]>(BANKING_PARTNERS);
  const [kbSyncedAt, setKbSyncedAt] = useState<string>('');
  const [backendStale, setBackendStale] = useState(false);
  const [loading, setLoading] = useState(true);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register'>('login');
  const [authModalReason, setAuthModalReason] = useState('');
  const [toasts, setToasts] = useState<Array<{ id: string; text: string; kind: 'info' | 'success' | 'error' }>>([]);

  const pushToast = useCallback((text: string, kind: 'info' | 'success' | 'error' = 'info') => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev.slice(-3), { id, text, kind }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const openAuthModal = useCallback((mode: 'login' | 'register' = 'login', reason = '') => {
    setAuthModalMode(mode);
    setAuthModalReason(reason);
    setAuthModalOpen(true);
  }, []);

  const refreshAll = useCallback(async () => {
    // Resolve auth/guest identity cookie first so parallel calls share the exact same owner cookie
    const meRes = await api.getMe().catch(() => ({ user: null }));
    setAuthUser(meRes.user);
    const [st, srcRes, chatRes, asstRes, setRes, partnerRes] = await Promise.all([
      api.getStatus(),
      api.getSources(),
      api.getChats(),
      api.getAssistant(),
      api.getSettings(),
      api.getPartners().catch((err) => {
        console.warn('Could not fetch live /api/partners:', err);
        pushToast('Restart the app server (npm run dev) so live Banking Partners KB sync is active.', 'error');
        return null;
      }),
    ]);
    setStatus(st);
    setSources(srcRes.sources);
    setUploads(srcRes.uploads);
    setConversations(chatRes.conversations);
    setChatAttachments(chatRes.attachments || []);
    setAssistantCfg(asstRes.config);
    setLearning(asstRes.learning);
    setSettings(setRes);
    if (partnerRes) {
      const stale = partnerRes.partners.length > 0 && partnerRes.partners.every((p) => !p.loanPartitions);
      setBackendStale(stale);
      if (stale) {
        pushToast('Backend server is running older code — stop it (Ctrl+C) and run "npm run dev" again to load interest-rate partitions.', 'error');
      }
      setPartners(mergePartnersWithLiveKb(partnerRes.partners));
      setKbSyncedAt(partnerRes.syncedAt);
    }
  }, [pushToast]);

  const handleAuthenticated = useCallback(
    async (user: AuthUser, mode: 'login' | 'register') => {
      setAuthUser(user);
      setAuthModalOpen(false);
      setAuthModalReason('');
      setActiveChatId(makeLocalId());
      await refreshAll().catch(() => {});
      pushToast(
        mode === 'register'
          ? `Account created. Welcome, ${user.name}!`
          : `Signed in as ${user.name}.`,
        'success'
      );
    },
    [pushToast, refreshAll]
  );

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
      setAuthUser(null);
      setActiveChatId(makeLocalId());
      await refreshAll().catch(() => {});
      pushToast('Signed out.', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [pushToast, refreshAll]);

  const refreshLatestKb = useCallback(async () => {
    const syncRes = await api.refreshSources();
    setPartners(mergePartnersWithLiveKb(syncRes.partners));
    setKbSyncedAt(syncRes.syncedAt);
    await refreshAll();
    return { count: syncRes.count, syncedAt: syncRes.syncedAt };
  }, [refreshAll]);

  useEffect(() => {
    refreshAll()
      .catch((err) => pushToast(err instanceof Error ? err.message : String(err), 'error'))
      .finally(() => setLoading(false));
  }, [refreshAll, pushToast]);

  const handleNewChat = () => {
    setActiveChatId(makeLocalId());
    setPage('chat');
    setSidebarOpen(false);
  };

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#0a1312] text-zinc-300 px-3.5 py-5 select-none border-r border-white/[0.07]">
      <div className="px-2 mb-5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src={F2_LOGO_URL}
            alt="F2 logo"
            className="w-8 h-8 rounded-lg object-contain bg-white p-0.5 shrink-0 ring-1 ring-white/15"
          />
          <div className="min-w-0">
            <div className="font-display font-bold text-[15px] text-white leading-tight truncate">
              F2 Lender Assistant
            </div>
            <div className="text-[11px] text-zinc-400 mt-0.5 truncate">Lender intelligence</div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setSidebarOpen(false)}
          className="lg:hidden p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <button
        type="button"
        onClick={handleNewChat}
        className="w-full flex items-center gap-2.5 rounded-xl border border-white/[0.1] bg-white/[0.07] hover:bg-white/[0.12] px-3.5 py-2.5 text-sm font-medium text-white transition-colors min-h-[42px]"
      >
        <Plus className="w-4 h-4 shrink-0 text-teal-300" />
        <span className="whitespace-nowrap">New Chat</span>
      </button>

      <nav className="mt-6 flex-1 space-y-5">
        {NAV_GROUPS.map((grp) => (
          <div key={grp.group}>
            <div className="px-3 mb-1.5 text-[11px] font-semibold tracking-wide text-zinc-500">
              {grp.group}
            </div>
            <div className="space-y-1">
              {grp.items.map((item) => {
                const Icon = item.icon;
                const active = page === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setPage(item.id);
                      setSidebarOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors min-h-[42px] whitespace-nowrap ${
                      active
                        ? 'bg-white/[0.1] text-white border border-white/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                        : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100 border border-transparent'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-teal-300' : ''}`} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="mt-4 pt-4 border-t border-white/[0.08]">
        {authUser ? (
          <div className="rounded-xl border border-white/[0.1] bg-white/[0.04] p-2.5 space-y-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-teal-500/20 border border-teal-400/30 flex items-center justify-center shrink-0">
                <UserCheck className="w-3.5 h-3.5 text-teal-300" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-white truncate">{authUser.name}</div>
                <div className="text-[10px] text-zinc-400 truncate">{authUser.email}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setSidebarOpen(false);
                handleLogout();
              }}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.05] hover:bg-white/[0.1] px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out</span>
            </button>
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="px-1 text-[11px] text-zinc-500">
              Guest mode · Chat enabled
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setSidebarOpen(false);
                  openAuthModal('login');
                }}
                className="inline-flex items-center justify-center gap-1 rounded-xl border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.12] px-2.5 py-2 text-xs font-semibold text-white transition-colors"
              >
                <LogIn className="w-3.5 h-3.5 text-teal-300" />
                <span>Sign in</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSidebarOpen(false);
                  openAuthModal('register');
                }}
                className="inline-flex items-center justify-center rounded-xl border border-teal-400/35 bg-teal-500/15 hover:bg-teal-500/25 px-2.5 py-2 text-xs font-semibold text-teal-200 transition-colors"
              >
                Register
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  const handleIntroComplete = useCallback(() => {
    setPage('chat');
    setShowIntro(false);
  }, []);

  return (
    <div className="min-h-screen flex obsidian-stage text-zinc-100">
      <AnimatePresence>
        {showIntro && <IntroSplash logoUrl={F2_LOGO_URL} onComplete={handleIntroComplete} />}
      </AnimatePresence>

      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Slide-Over Sidebar */}
      {sidebarOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="fixed inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setSidebarOpen(false)} />
          <aside className="relative z-10 w-64 max-w-[82vw] h-full shadow-2xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 h-14 bg-[#0a1312]/75 backdrop-blur-xl border-b border-white/[0.07] px-3 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 -ml-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 min-h-[40px] min-w-[40px] flex items-center justify-center"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>

            <img
              src={F2_LOGO_URL}
              alt="F2 logo"
              className="w-8 h-8 rounded-lg object-contain bg-white border border-white/15 p-0.5 shrink-0"
            />
            <span className="font-display font-bold text-sm sm:text-base text-white whitespace-nowrap shrink-0">
              F2 Lender Assistant
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {page === 'chat' && (
              <button
                type="button"
                onClick={() => setMobileChatsOpen(true)}
                className="xl:hidden inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.06] px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.12] min-h-[36px] whitespace-nowrap"
              >
                <History className="w-3.5 h-3.5" />
                <span>Chats</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleNewChat}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.07] hover:bg-white/[0.14] px-3.5 py-1.5 text-xs font-medium text-white min-h-[36px] whitespace-nowrap transition-colors"
            >
              <Plus className="w-3.5 h-3.5 text-teal-300" />
              <span>New chat</span>
            </button>
            {authUser ? (
              <div className="inline-flex items-center gap-1.5">
                <span
                  className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-teal-400/30 bg-teal-500/15 px-3 py-1.5 text-xs font-medium text-teal-100 max-w-[160px]"
                  title={authUser.email}
                >
                  <UserCheck className="w-3.5 h-3.5 text-teal-300 shrink-0" />
                  <span className="truncate">{authUser.name}</span>
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.14] px-3 py-1.5 text-xs font-medium text-zinc-200 min-h-[36px] whitespace-nowrap transition-colors"
                  title="Sign out"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Sign out</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => openAuthModal('login')}
                className="inline-flex items-center gap-1.5 rounded-full border border-teal-400/40 bg-teal-500/15 hover:bg-teal-500/25 px-3.5 py-1.5 text-xs font-semibold text-teal-100 min-h-[36px] whitespace-nowrap transition-colors"
              >
                <LogIn className="w-3.5 h-3.5 text-teal-300" />
                <span>Sign in</span>
              </button>
            )}
          </div>
        </header>

        {/* Page Viewport */}
        <main className="flex-1 w-full max-w-[1380px] mx-auto px-3 sm:px-6 py-4 sm:py-6">
          {backendStale && (
            <div className="mb-4 rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-2.5 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>Backend restart needed:</strong> Your UI updated, but the Node server is still running older code without interest-rate partitions. Stop the terminal (<code className="px-1 py-0.5 rounded bg-black/30">Ctrl + C</code>) and run <code className="px-1 py-0.5 rounded bg-black/30">npm run dev</code>, then reload this page.
              </span>
              <button
                type="button"
                onClick={() => setBackendStale(false)}
                className="text-amber-200 hover:text-white underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}
          {loading ? (
            <div className="space-y-4">
              <div className="h-24 rounded-2xl bg-white/[0.04] border border-white/[0.08] animate-pulse" />
              <div className="h-72 rounded-2xl bg-white/[0.04] border border-white/[0.08] animate-pulse" />
            </div>
          ) : (
            <>
              {page === 'chat' && (
                <ChatPage
                  status={status}
                  sources={sources}
                  uploads={uploads}
                  chatAttachments={chatAttachments}
                  conversations={conversations}
                  partners={partners}
                  kbSyncedAt={kbSyncedAt}
                  activeChatId={activeChatId}
                  learningEnabled={assistantCfg?.learning_enabled ?? true}
                  mobileChatsOpen={mobileChatsOpen}
                  onCloseMobileChats={() => setMobileChatsOpen(false)}
                  onSelectChat={(id) => {
                    setActiveChatId(id);
                    setPage('chat');
                  }}
                  onNewChat={handleNewChat}
                  onRefreshAll={refreshAll}
                  onRefreshLatestKb={refreshLatestKb}
                  onToast={pushToast}
                  onNavigateSettings={() => setPage('settings')}
                  user={authUser}
                  onOpenAuth={openAuthModal}
                />
              )}

              {page === 'partners' && (
                <BankingPartnersPage
                  sources={sources}
                  conversations={conversations}
                  partners={partners}
                  kbSyncedAt={kbSyncedAt}
                  onRefreshAll={refreshAll}
                  onRefreshLatestKb={refreshLatestKb}
                  onToast={pushToast}
                  user={authUser}
                  onOpenAuth={openAuthModal}
                />
              )}

              {page === 'rates' && (
                <InterestRatesPage
                  partners={partners}
                  kbSyncedAt={kbSyncedAt}
                  onRefreshLatestKb={refreshLatestKb}
                  onToast={pushToast}
                />
              )}

              {page === 'kb' && (
                <KnowledgeBasePage
                  status={status}
                  sources={sources}
                  uploads={uploads}
                  onRefreshAll={refreshAll}
                  onToast={pushToast}
                  user={authUser}
                  onOpenAuth={openAuthModal}
                />
              )}

              {page === 'assistant' && assistantCfg && (
                <AssistantPage
                  status={status}
                  config={assistantCfg}
                  learning={learning}
                  onRefresh={refreshAll}
                  onToast={pushToast}
                />
              )}

              {page === 'settings' && settings && (
                <SettingsPage
                  settings={settings}
                  onRefreshAll={refreshAll}
                  onToast={pushToast}
                />
              )}
            </>
          )}
        </main>
      </div>

      <AuthModal
        open={authModalOpen}
        initialMode={authModalMode}
        reason={authModalReason}
        onClose={() => {
          setAuthModalOpen(false);
          setAuthModalReason('');
        }}
        onAuthenticated={handleAuthenticated}
      />

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)]">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`rounded-xl border px-4 py-3 text-xs font-medium shadow-xl backdrop-blur-md flex items-center justify-between gap-3 ${
                t.kind === 'error'
                  ? 'border-red-500/30 bg-red-950/80 text-red-200'
                  : t.kind === 'success'
                  ? 'border-emerald-500/30 bg-emerald-950/80 text-emerald-200'
                  : 'border-white/[0.12] bg-[#0e1d1b]/90 text-zinc-200'
              }`}
            >
              <span>{t.text}</span>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
                className="text-zinc-400 hover:text-white shrink-0"
                aria-label="Dismiss notification"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
