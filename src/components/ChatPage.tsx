import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileDown,
  FileText,
  Lock,
  Paperclip,
  Pencil,
  Plus,
  QrCode,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import { ACCEPTED_EXTENSIONS, api, streamSse } from '../api';
import { CATEGORY_LABELS, classifySourceCategory, sortSourcesByCategory } from '../sourceCategory';
import { isBankingPartnersPrompt, type BankingPartnerCardData } from '../bankingPartners';
import { extractClipboardImages } from '../utils/clipboardImages';
import {
  copyTextToClipboard,
  downloadChatAsPdf,
  formatConversationMarkdown,
  formatConversationPlainText,
  generateShareQrDataUrl,
} from '../utils/chatExport';
import type {
  AnalysisMode,
  AuthUser,
  ChatTurn,
  Conversation,
  ScopeSelection,
  SourceCategory,
  SourceInfo,
  SystemStatus,
  UploadEntry,
} from '../types';
import { FileUploader } from './FileUploader';
import { InteractiveF2Logo3D } from './InteractiveF2Logo3D';
import { LenderProbabilityGauge } from './LenderProbabilityGauge';
import { MarkdownView } from './MarkdownView';
import { PartnerCardCarousel } from './PartnerCardCarousel';
import { PendingFilesStrip } from './PendingFilesStrip';

const MODES: Array<{ id: AnalysisMode; label: string; help: string }> = [
  {
    id: 'quick',
    label: 'Quick Ask',
    help: 'Fast answers from the saved knowledge base plus the most relevant raw rows.',
  },
  {
    id: 'search',
    label: 'Deep Search',
    help: 'Semantic search across every indexed row, then a full analysis.',
  },
  {
    id: 'book',
    label: 'Workbook',
    help: 'Reads every record of one workbook (slower, most thorough).',
  },
  {
    id: 'sheet',
    label: 'Worksheet',
    help: 'Reads every record of one worksheet (slower, most thorough).',
  },
];

const SUGGESTIONS = [
  'Who are our banking partners and what policies do they offer?',
  'Check lender eligibility for an MBBS doctor, 5Y experience, CIBIL 740, ₹25L loan',
  'Compare ABFL, Axis, Chola & HDFC business/professional loan policies',
  'Audit lender-wise rejection reasons and Credit POC remarks in 2026 MIS trackers',
];

function groupLabel(ts: string): string {
  try {
    const d = new Date(ts.slice(0, 10) + 'T00:00:00');
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diffDays = Math.round((today.getTime() - d.getTime()) / 86_400_000);
    if (diffDays <= 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    return diffDays <= 7 ? 'Previous 7 days' : 'Earlier';
  } catch {
    return 'Earlier';
  }
}

function conversationMarkdown(turns: ChatTurn[]): string {
  const lines = ['# Conversation\n'];
  for (const t of turns) {
    lines.push(`**You** (${t.mode || ''}, ${t.time || ''}):\n\n${t.question}\n`);
    lines.push(`**F2 Assistant:**\n\n${t.answer}\n\n---\n`);
  }
  return lines.join('\n');
}

interface ChatPageProps {
  status: SystemStatus;
  sources: SourceInfo[];
  uploads: UploadEntry[];
  chatAttachments?: UploadEntry[];
  conversations: Conversation[];
  partners?: BankingPartnerCardData[];
  kbSyncedAt?: string;
  activeChatId: string;
  learningEnabled: boolean;
  mobileChatsOpen: boolean;
  onCloseMobileChats: () => void;
  onSelectChat: (id: string) => void;
  onNewChat: () => void;
  onRefreshAll: () => Promise<void>;
  onRefreshLatestKb?: () => Promise<{ count: number; syncedAt: string }>;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
  onNavigateSettings: () => void;
  user: AuthUser | null;
  onOpenAuth: (mode?: 'login' | 'register', reason?: string) => void;
}

export const ChatPage: React.FC<ChatPageProps> = ({
  status,
  sources,
  uploads,
  chatAttachments = [],
  conversations,
  partners,
  kbSyncedAt,
  activeChatId,
  learningEnabled,
  mobileChatsOpen,
  onCloseMobileChats,
  onSelectChat,
  onNewChat,
  onRefreshAll,
  onRefreshLatestKb,
  onToast,
  onNavigateSettings,
  user,
  onOpenAuth,
}) => {
  const readySources = useMemo(
    () =>
      sortSourcesByCategory(
        sources.filter(
          (s) => s.kb_status === 'Ready' || s.kb_status === 'Incomplete' || s.kb_status === 'Stale (data changed)' || s.built_at
        )
      ),
    [sources]
  );

  const groupedReadySources = useMemo(() => {
    const groups: Record<SourceCategory, SourceInfo[]> = { policy: [], avg_rates: [], mis: [], cam: [], other: [] };
    for (const s of readySources) {
      groups[s.category ?? classifySourceCategory(s.file_name)].push(s);
    }
    return groups;
  }, [readySources]);

  const groupedAllSources = useMemo(() => {
    const groups: Record<SourceCategory, SourceInfo[]> = { mis: [], policy: [], cam: [], avg_rates: [], other: [] };
    for (const s of sortSourcesByCategory(sources)) {
      groups[s.category ?? classifySourceCategory(s.file_name)].push(s);
    }
    return groups;
  }, [sources]);

  // Remembered scope selection across navigation
  const [mode, setMode] = useState<AnalysisMode>('quick');
  const [quickSources, setQuickSources] = useState<string[]>([]);
  const [quickInitialized, setQuickInitialized] = useState(false);
  const [selectedBook, setSelectedBook] = useState<string>('');
  const [selectedSheetBook, setSelectedSheetBook] = useState<string>('');
  const [selectedSheet, setSelectedSheet] = useState<string>('');
  const [selectedLoanType, setSelectedLoanType] = useState<string>('');
  const [selectedAttachedFiles, setSelectedAttachedFiles] = useState<Record<string, string[]>>({});

  // UI toggles
  const [showQuickUpload, setShowQuickUpload] = useState(false);
  const [showQuickSources, setShowQuickSources] = useState(false);
  const [showCamera, setShowCamera] = useState(false);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [capturedPhoto, setCapturedPhoto] = useState<File | null>(null);
  const [capturedPreview, setCapturedPreview] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [chatSearch, setChatSearch] = useState('');

  // Composer & streaming state
  const [input, setInput] = useState('');
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const attachInputRef = useRef<HTMLInputElement>(null);

  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingQuestion, setStreamingQuestion] = useState<string | null>(null);
  const [streamingStandalone, setStreamingStandalone] = useState<string | null>(null);
  const [streamingAnalysis, setStreamingAnalysis] = useState<string | null>(null);
  const [streamingPartnerCards, setStreamingPartnerCards] = useState(false);
  const [streamingAnswer, setStreamingAnswer] = useState('');
  const [prepSteps, setPrepSteps] = useState<string[]>([]);
  const [prepProgress, setPrepProgress] = useState<{ done: number; total: number } | null>(null);
  const [prepOpen, setPrepOpen] = useState(true);
  const abortRef = useRef<AbortController | null>(null);

  // Smart auto-scroll state (prevents scroll flicker & user-scroll fighting while streaming)
  const autoScrollRef = useRef(true);
  const lastProgrammaticAtRef = useRef(0);
  const programmaticTargetYRef = useRef(0);
  const lastScrollYRef = useRef(0);
  const touchStartYRef = useRef<number | null>(null);
  const streamBufferRef = useRef('');
  const streamFlushTimerRef = useRef<number | null>(null);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);

  // Feedback forms
  const [correctionOpenIdx, setCorrectionOpenIdx] = useState<number | null>(null);
  const [correctionText, setCorrectionText] = useState('');
  const [expandedDetails, setExpandedDetails] = useState<Record<number, boolean>>({});
  const [copiedChat, setCopiedChat] = useState(false);
  const [copiedTurnIdx, setCopiedTurnIdx] = useState<number | null>(null);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareUrl, setShareUrl] = useState('');
  const [shareQrDataUrl, setShareQrDataUrl] = useState('');
  const [shareLoading, setShareLoading] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);

  const activeConv = useMemo(
    () => conversations.find((c) => c.id === activeChatId) || null,
    [conversations, activeChatId]
  );
  const turns = activeConv?.turns || [];

  const prevReadyIdsRef = useRef<Set<string>>(new Set());

  // Initialize quickSources once when readySources load, and auto-include newly built workbooks
  useEffect(() => {
    const validIds = new Set(readySources.map((s) => s.source_id));
    if (!quickInitialized && readySources.length > 0) {
      setQuickSources(readySources.map((s) => s.source_id));
      prevReadyIdsRef.current = validIds;
      setQuickInitialized(true);
    } else if (quickInitialized) {
      const newlyAdded = readySources
        .map((s) => s.source_id)
        .filter((id) => !prevReadyIdsRef.current.has(id));
      prevReadyIdsRef.current = validIds;
      setQuickSources((prev) => {
        const kept = prev.filter((id) => validIds.has(id));
        return newlyAdded.length > 0 ? Array.from(new Set([...kept, ...newlyAdded])) : kept;
      });
    }
  }, [readySources, quickInitialized]);

  // Initialize workbook/worksheet selectors
  useEffect(() => {
    if (sources.length > 0) {
      if (!selectedBook || !sources.some((s) => s.source_id === selectedBook)) {
        setSelectedBook(sources[0].source_id);
      }
      if (!selectedSheetBook || !sources.some((s) => s.source_id === selectedSheetBook)) {
        setSelectedSheetBook(sources[0].source_id);
      }
    }
  }, [sources, selectedBook, selectedSheetBook]);

  const sheetSourceObj = useMemo(
    () => sources.find((s) => s.source_id === selectedSheetBook) || null,
    [sources, selectedSheetBook]
  );

  useEffect(() => {
    if (sheetSourceObj && sheetSourceObj.sheets.length > 0) {
      if (!selectedSheet || !sheetSourceObj.sheets.includes(selectedSheet)) {
        setSelectedSheet(sheetSourceObj.sheets[0]);
      }
    } else {
      setSelectedSheet('');
    }
  }, [sheetSourceObj, selectedSheet]);

  // Attached files present in this conversation and still stored (KB uploads + chatbox attachments)
  const uploadMap = useMemo(() => {
    const m = new Map<string, UploadEntry>();
    for (const u of uploads) m.set(u.source_id, u);
    for (const a of chatAttachments) m.set(a.source_id, a);
    return m;
  }, [uploads, chatAttachments]);

  const chatFileIds = useMemo(() => {
    const ids: string[] = [];
    for (const t of turns) {
      for (const sid of t.meta?.files || []) {
        if (uploadMap.has(sid) && !ids.includes(sid)) {
          ids.push(sid);
        }
      }
    }
    return ids;
  }, [turns, uploadMap]);

  const activeAttachedSelection = useMemo(() => {
    if (selectedAttachedFiles[activeChatId] !== undefined) {
      return selectedAttachedFiles[activeChatId].filter((id) => chatFileIds.includes(id));
    }
    return chatFileIds;
  }, [selectedAttachedFiles, activeChatId, chatFileIds]);

  const toggleAttachedFile = (sid: string) => {
    setSelectedAttachedFiles((prev) => {
      const current = prev[activeChatId] !== undefined ? prev[activeChatId] : chatFileIds;
      const next = current.includes(sid) ? current.filter((x) => x !== sid) : [...current, sid];
      return { ...prev, [activeChatId]: next };
    });
  };

  // Camera handling
  useEffect(() => {
    if (!showCamera) {
      if (cameraStream) {
        cameraStream.getTracks().forEach((tr) => tr.stop());
        setCameraStream(null);
      }
      return;
    }
    let active = true;
    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({ video: { facingMode: 'environment' } })
        .then((stream) => {
          if (!active) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          setCameraStream(stream);
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
          }
        })
        .catch(() => {
          // User can still use the mobile photo capture input fallback
        });
    }
    return () => {
      active = false;
    };
  }, [showCamera]);

  useEffect(() => {
    if (videoRef.current && cameraStream) {
      videoRef.current.srcObject = cameraStream;
    }
  }, [cameraStream]);

  const captureFromVideo = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);
        const file = new File([blob], `camera_${ts}.jpg`, { type: 'image/jpeg' });
        setCapturedPhoto(file);
        setCapturedPreview(URL.createObjectURL(blob));
      },
      'image/jpeg',
      0.92
    );
  };

  const addCapturedPhotoToChat = async () => {
    if (!capturedPhoto) return;
    if (!user) {
      onOpenAuth('login', 'Sign in or register to upload captured files to the Knowledge Base.');
      return;
    }
    try {
      const up = await api.uploadFiles([capturedPhoto]);
      for (const m of up.messages) onToast(m, 'success');
      for (const e of up.errors) onToast(e, 'error');
      if (up.ids.length > 0) {
        await api.attachToChat(activeChatId, up.ids);
        setSelectedAttachedFiles((prev) => ({
          ...prev,
          [activeChatId]: Array.from(new Set([...(prev[activeChatId] ?? chatFileIds), ...up.ids])),
        }));
        setQuickSources((prev) => Array.from(new Set([...prev, ...up.ids])));
        await onRefreshAll();
        setCapturedPhoto(null);
        setCapturedPreview(null);
        setShowCamera(false);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const scrollToBottomNow = useCallback(() => {
    const doc = document.documentElement;
    const targetTop = Math.max(0, doc.scrollHeight - window.innerHeight);
    if (Math.abs(window.scrollY - targetTop) < 2) return;
    lastProgrammaticAtRef.current = performance.now();
    programmaticTargetYRef.current = targetTop;
    lastScrollYRef.current = targetTop;
    window.scrollTo({ top: targetTop, behavior: 'auto' });
  }, []);

  // Track user scroll intent so auto-scroll pauses the instant the user scrolls up
  useEffect(() => {
    lastScrollYRef.current = window.scrollY;

    const pauseAutoScroll = () => {
      if (autoScrollRef.current) {
        autoScrollRef.current = false;
        setShowJumpToBottom(true);
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) pauseAutoScroll();
    };

    const onTouchStart = (e: TouchEvent) => {
      touchStartYRef.current = e.touches[0]?.clientY ?? null;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (touchStartYRef.current === null) return;
      const currentY = e.touches[0]?.clientY ?? touchStartYRef.current;
      // Swiping finger downward scrolls page upward
      if (currentY - touchStartYRef.current > 8) {
        pauseAutoScroll();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')) return;
      if (e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === 'Home') {
        pauseAutoScroll();
      }
    };

    const onScroll = () => {
      const y = window.scrollY;
      const justProgrammatic =
        performance.now() - lastProgrammaticAtRef.current < 80 &&
        Math.abs(y - programmaticTargetYRef.current) < 8;
      if (justProgrammatic) {
        lastScrollYRef.current = y;
        return;
      }

      const distFromBottom = document.documentElement.scrollHeight - (y + window.innerHeight);
      if (y < lastScrollYRef.current - 2) {
        pauseAutoScroll();
      } else if (y > lastScrollYRef.current + 2 && distFromBottom <= 16) {
        autoScrollRef.current = true;
        setShowJumpToBottom(false);
      }
      lastScrollYRef.current = y;
    };

    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll);
      if (streamFlushTimerRef.current !== null) window.clearTimeout(streamFlushTimerRef.current);
    };
  }, []);

  // Reset auto-scroll when switching chats
  useEffect(() => {
    autoScrollRef.current = true;
    setShowJumpToBottom(false);
  }, [activeChatId]);

  // Keep pinned synchronously before browser paint when auto-scroll is active (zero post-paint flicker)
  useLayoutEffect(() => {
    if (!autoScrollRef.current) return;
    if (!isStreaming && turns.length === 0) return;
    scrollToBottomNow();
  }, [turns.length, streamingAnswer, prepSteps.length, isStreaming, scrollToBottomNow]);

  const buildCurrentScope = (): ScopeSelection => ({
    mode,
    sources: quickSources,
    source: mode === 'book' ? selectedBook : mode === 'sheet' ? selectedSheetBook : null,
    sheet: mode === 'sheet' ? selectedSheet : null,
    files: activeAttachedSelection,
    loanType: selectedLoanType || undefined,
  });

  const runAsk = async (questionText: string, overrideScope?: ScopeSelection, explicitAttached?: string[]) => {
    const q = questionText.trim();
    if (!q || isStreaming) return;

    const scopeToSend = overrideScope || buildCurrentScope();
    autoScrollRef.current = true;
    streamBufferRef.current = '';
    if (streamFlushTimerRef.current !== null) {
      window.clearTimeout(streamFlushTimerRef.current);
      streamFlushTimerRef.current = null;
    }
    setShowJumpToBottom(false);
    setIsStreaming(true);
    setStreamingQuestion(q);
    setStreamingStandalone(null);
    setStreamingAnalysis(null);
    setStreamingPartnerCards(isBankingPartnersPrompt(q));
    setStreamingAnswer('');
    setPrepSteps([]);
    setPrepProgress(null);
    setPrepOpen(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamSse(
        '/api/chat/ask',
        {
          conversationId: activeChatId,
          question: q,
          scope: scopeToSend,
          attached: explicitAttached,
        },
        (ev, data) => {
          if (ev === 'status') {
            setPrepSteps((prev) => [...prev, String(data.message || '')]);
          } else if (ev === 'progress') {
            setPrepProgress({ done: Number(data.done || 0), total: Number(data.total || 1) });
          } else if (ev === 'standalone') {
            setStreamingStandalone(String(data.standalone || ''));
          } else if (ev === 'analysis') {
            const info = data.analysis as { summaryLabel?: string; showPartnerCards?: boolean } | undefined;
            if (info?.summaryLabel) setStreamingAnalysis(info.summaryLabel);
            if (typeof info?.showPartnerCards === 'boolean') {
              setStreamingPartnerCards(info.showPartnerCards);
            }
          } else if (ev === 'token') {
            if (autoScrollRef.current) {
              setPrepOpen((prev) => (prev ? false : prev));
            }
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
          } else if (ev === 'toast') {
            onToast(String(data.message || ''), 'info');
          } else if (ev === 'error') {
            onToast(String(data.message || 'Analysis failed'), 'error');
          }
        },
        controller.signal
      );
      await onRefreshAll();
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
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
      setStreamingStandalone(null);
      setStreamingAnalysis(null);
      setStreamingPartnerCards(false);
      setStreamingAnswer('');
      setPrepSteps([]);
      setPrepProgress(null);
      abortRef.current = null;
    }
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isStreaming) return;
    const text = input.trim();
    const filesToUpload = [...pendingFiles];
    if (!text && filesToUpload.length === 0) return;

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
          if (text) {
            onToast(`Your message was not sent because the file could not be read: ${text}`, 'info');
          }
          return;
        }
        if (!text) {
          await api.attachToChat(activeChatId, newFileIds);
          setSelectedAttachedFiles((prev) => ({
            ...prev,
            [activeChatId]: Array.from(new Set([...(prev[activeChatId] ?? chatFileIds), ...newFileIds])),
          }));
          await onRefreshAll();
          return;
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : String(err), 'error');
        return;
      }
    }

    const baseScope = buildCurrentScope();
    if (newFileIds.length > 0) {
      const mergedFiles = Array.from(new Set([...(baseScope.files || []), ...newFileIds]));
      setSelectedAttachedFiles((prev) => ({ ...prev, [activeChatId]: mergedFiles }));
      await runAsk(text, { ...baseScope, files: newFileIds }, newFileIds);
    } else {
      await runAsk(text, baseScope);
    }
  };

  const handleRefreshPartnerDeckOnly = async () => {
    try {
      if (onRefreshLatestKb) {
        const sync = await onRefreshLatestKb();
        onToast(`Synced Partner Cards & Knowledge Base (${sync.count} workbooks).`, 'success');
      } else {
        await onRefreshAll();
        onToast('Synced Partner Cards with Knowledge Base.', 'success');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleRetry = async () => {
    if (!turns.length || isStreaming) return;
    try {
      const res = await api.retryLastTurn(activeChatId);
      await onRefreshAll();
      const retryScope: ScopeSelection | undefined = res.scope
        ? { ...res.scope, useLatestKb: res.scope.mode === 'quick' }
        : undefined;
      await runAsk(res.question, retryScope);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleExport = () => {
    const md = formatConversationMarkdown(turns, activeConv?.title || 'F2 Lender Assistant Chat');
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chat-${activeChatId}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyChat = async () => {
    if (!turns.length) return;
    try {
      const text = formatConversationPlainText(turns, activeConv?.title || 'F2 Lender Assistant Chat');
      await copyTextToClipboard(text);
      setCopiedChat(true);
      onToast('Copied entire chat to clipboard.', 'success');
      window.setTimeout(() => setCopiedChat(false), 2000);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDownloadPdf = async () => {
    if (!turns.length) return;
    try {
      await downloadChatAsPdf(
        turns,
        activeConv?.title || 'F2 Lender Assistant Chat',
        activeConv?.title || `chat-${activeChatId}`,
        { conversationId: activeChatId }
      );
      onToast('Downloaded chat as PDF with mobile QR code.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleOpenShareQr = async () => {
    if (turns.length === 0 || isStreaming) return;
    setShareModalOpen(true);
    setShareLoading(true);
    setShareCopied(false);
    try {
      const { shareUrl: url, qrDataUrl } = await generateShareQrDataUrl(activeChatId);
      setShareUrl(url);
      setShareQrDataUrl(qrDataUrl);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to generate QR code.', 'error');
      setShareModalOpen(false);
    } finally {
      setShareLoading(false);
    }
  };

  useEffect(() => {
    setShareModalOpen(false);
  }, [activeChatId]);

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

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameValue.trim()) return;
    try {
      await api.renameChat(activeChatId, renameValue.trim());
      setRenameOpen(false);
      await onRefreshAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDeleteChat = async (id: string) => {
    try {
      await api.deleteChat(id);
      if (id === activeChatId) onNewChat();
      await onRefreshAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  // Filtered & grouped chats
  const groupedChats = useMemo(() => {
    const q = chatSearch.trim().toLowerCase();
    const list = conversations
      .filter((c) => c.turns.length > 0)
      .filter(
        (c) =>
          !q ||
          c.title.toLowerCase().includes(q) ||
          c.turns.some((t) => t.question.toLowerCase().includes(q))
      )
      .sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));

    const groups: Array<{ label: string; items: Conversation[] }> = [];
    for (const c of list) {
      const label = groupLabel(c.updated || '');
      const last = groups[groups.length - 1];
      if (!last || last.label !== label) {
        groups.push({ label, items: [c] });
      } else {
        last.items.push(c);
      }
    }
    return groups;
  }, [conversations, chatSearch]);

  const activeModeObj = MODES.find((m) => m.id === mode)!;

  const historyPanelContent = (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-bold text-white">Chats</h2>
        {mobileChatsOpen && (
          <button
            type="button"
            onClick={onCloseMobileChats}
            className="xl:hidden p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
            aria-label="Close chats panel"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={() => {
          onNewChat();
          onCloseMobileChats();
        }}
        className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.12] bg-white/[0.08] hover:bg-white/[0.14] px-3 py-2 text-sm font-semibold text-white transition-colors min-h-[40px]"
      >
        <Plus className="w-4 h-4 text-teal-300" />
        <span>New chat</span>
      </button>

      <div className="relative mt-3">
        <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={chatSearch}
          onChange={(e) => setChatSearch(e.target.value)}
          placeholder="Search chats"
          className="w-full rounded-xl border border-white/[0.1] bg-black/30 pl-8 pr-3 py-2 text-xs text-zinc-200 placeholder:text-zinc-500 focus:bg-black/45 focus:border-teal-400/50 focus:outline-none"
        />
      </div>

      <div className="mt-4 flex-1 overflow-y-auto space-y-4 pr-0.5">
        {groupedChats.length === 0 ? (
          <p className="text-xs text-zinc-500 px-1">
            {chatSearch.trim() ? 'No chats match your search.' : 'No saved chats yet.'}
          </p>
        ) : (
          groupedChats.map((group) => (
            <div key={group.label}>
              <div className="text-[11px] font-semibold text-zinc-500 px-2 mb-1">{group.label}</div>
              <div className="space-y-0.5">
                {group.items.map((c) => {
                  const isActive = c.id === activeChatId;
                  return (
                    <div
                      key={c.id}
                      className={`group flex items-center gap-1 rounded-xl px-2 py-1.5 text-sm transition-colors ${
                        isActive
                          ? 'bg-teal-500/20 border border-teal-400/30 text-white font-semibold'
                          : 'text-zinc-300 hover:bg-white/[0.06] border border-transparent'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectChat(c.id);
                          onCloseMobileChats();
                        }}
                        className="flex-1 text-left truncate text-[13px] py-1 min-h-[32px]"
                        title={c.title || 'Untitled chat'}
                      >
                        {c.title || 'Untitled chat'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteChat(c.id)}
                        className="opacity-70 sm:opacity-0 sm:group-hover:opacity-100 p-1 text-zinc-500 hover:text-red-400 rounded transition-opacity"
                        title="Delete this chat"
                        aria-label="Delete chat"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_288px] gap-4 items-start">
      {/* Left main chat column */}
      <div className="flex flex-col min-w-0 space-y-3">
        {/* Connection setup banner if key missing */}
        {!status.connected && status.problem && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-amber-400/25 bg-amber-500/10 backdrop-blur-md px-4 py-3 text-sm text-amber-200">
            <span>{status.problem}</span>
            <button
              type="button"
              onClick={onNavigateSettings}
              className="shrink-0 self-start sm:self-auto rounded-full bg-gradient-to-r from-emerald-500 to-teal-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:from-teal-500 hover:to-emerald-500 whitespace-nowrap"
            >
              Open Settings
            </button>
          </div>
        )}

        {/* Chat Header + Scope Controls Card */}
        <div className="rounded-2xl border border-white/[0.09] bg-white/[0.04] backdrop-blur-xl p-4 space-y-3.5 shadow-[0_8px_32px_rgba(0,0,0,0.28)]">
          {/* Chat Header */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/[0.07]">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              {renameOpen ? (
                <form onSubmit={handleRenameSubmit} className="flex items-center gap-2 flex-1 max-w-md">
                  <input
                    type="text"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    placeholder="Chat title"
                    autoFocus
                    className="flex-1 rounded-xl border border-white/[0.14] bg-black/35 px-3 py-1.5 text-sm text-white focus:border-teal-400/60 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-3 py-1.5 text-xs font-semibold text-white hover:from-teal-500 hover:to-emerald-500"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenameOpen(false)}
                    className="rounded-xl border border-white/[0.12] px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-white/[0.08]"
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <h1 className="text-base sm:text-lg font-bold text-white truncate">
                  {activeConv?.title || 'New chat'}
                </h1>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleRetry}
                disabled={turns.length === 0 || isStreaming}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-black/30 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.1] disabled:opacity-40 whitespace-nowrap min-h-[34px] transition-colors"
                title="Answer the last question again"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
              <button
                type="button"
                onClick={handleCopyChat}
                disabled={turns.length === 0}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-black/30 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.1] disabled:opacity-40 whitespace-nowrap min-h-[34px] transition-colors"
                title="Copy full conversation to clipboard"
              >
                {copiedChat ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedChat ? 'Copied' : 'Copy chat'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadPdf}
                disabled={turns.length === 0}
                className="inline-flex items-center gap-1.5 rounded-full border border-teal-400/30 bg-teal-500/15 px-3 py-1.5 text-xs font-medium text-teal-200 hover:bg-teal-500/25 disabled:opacity-40 whitespace-nowrap min-h-[34px] transition-colors"
                title="Download full conversation as PDF"
              >
                <FileDown className="w-3.5 h-3.5" />
                <span>Download PDF</span>
              </button>
              <button
                type="button"
                onClick={handleExport}
                disabled={turns.length === 0}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-black/30 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.1] disabled:opacity-40 whitespace-nowrap min-h-[34px] transition-colors"
                title="Export conversation as Markdown"
              >
                <Download className="w-3.5 h-3.5" />
                <span>MD</span>
              </button>
              {turns.length > 0 && !renameOpen && (
                <button
                  type="button"
                  onClick={() => {
                    setRenameValue(activeConv?.title || '');
                    setRenameOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-black/30 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.1] whitespace-nowrap min-h-[34px] transition-colors"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Rename</span>
                </button>
              )}
            </div>
          </div>

          {/* Mode Selector (segmented controls) */}
          <div className="space-y-2">
            <div className="flex items-center gap-1 p-1 bg-black/35 border border-white/[0.07] rounded-xl overflow-x-auto">
              {MODES.map((m) => {
                const active = mode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMode(m.id)}
                    className={`flex-1 sm:flex-initial px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all whitespace-nowrap shrink-0 min-h-[34px] ${
                      active
                        ? 'bg-white/[0.12] text-white border border-white/[0.14] shadow-sm'
                        : 'text-zinc-400 hover:text-zinc-100 border border-transparent'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-zinc-400">{activeModeObj.help}</p>
          </div>

          {/* Mode-specific scope options */}
          {mode === 'quick' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (!user) {
                      onOpenAuth('login', 'Sign in or register to add raw files to the Knowledge Base.');
                      return;
                    }
                    setShowQuickUpload((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-300 hover:text-teal-200"
                >
                  {user ? <Plus className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5 text-amber-300" />}
                  <span>Add raw files (stored permanently)</span>
                  {user ? (
                    showQuickUpload ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                      Sign in
                    </span>
                  )}
                </button>
                {readySources.length > 0 && (
                  <div className="flex items-center gap-3 text-xs text-zinc-400">
                    <button
                      type="button"
                      onClick={() => setShowQuickSources((v) => !v)}
                      className="inline-flex items-center gap-1 hover:text-white"
                    >
                      <FileText className="w-3.5 h-3.5 text-teal-300" />
                      <span>
                        Stored files ({quickSources.length}/{readySources.length} selected)
                      </span>
                      {showQuickSources ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>
                    {showQuickSources && (
                      <>
                        <button
                          type="button"
                          onClick={() => setQuickSources(readySources.map((s) => s.source_id))}
                          className="hover:text-white"
                        >
                          Select all
                        </button>
                        <button
                          type="button"
                          onClick={() => setQuickSources([])}
                          className="hover:text-white"
                        >
                          Clear
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              {user && showQuickUpload && (
                <div className="pt-1">
                  <FileUploader
                    compact
                    onUploaded={async (res) => {
                      for (const m of res.messages) onToast(m, 'success');
                      for (const e of res.errors) onToast(e, 'error');
                      if (res.ids.length > 0) {
                        setQuickSources((prev) => Array.from(new Set([...prev, ...res.ids])));
                        await onRefreshAll();
                        setShowQuickUpload(false);
                      }
                    }}
                  />
                </div>
              )}

              {readySources.length === 0 ? (
                <div className="rounded-xl border border-white/[0.08] bg-black/25 px-3 py-2.5 text-xs text-zinc-400">
                  No knowledge base yet. Build one in <strong className="text-zinc-200">Knowledge Base</strong>, or use Deep Search / Workbook / Worksheet.
                </div>
              ) : (
                showQuickSources && (
                  <div className="space-y-3 pt-1 max-h-64 overflow-y-auto pr-1">
                    {(['policy', 'avg_rates', 'mis', 'cam', 'other'] as SourceCategory[]).map((cat) => {
                      const items = groupedReadySources[cat];
                      if (items.length === 0) return null;
                      const catIds = items.map((s) => s.source_id);
                      const selectedInCat = catIds.filter((id) => quickSources.includes(id)).length;
                      return (
                        <div key={cat} className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px] text-zinc-400">
                            <span className="font-semibold uppercase tracking-wider text-zinc-300">
                              {CATEGORY_LABELS[cat]} ({selectedInCat}/{items.length})
                            </span>
                            <div className="flex gap-2.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setQuickSources((prev) => Array.from(new Set([...prev, ...catIds])))
                                }
                                className="hover:text-white"
                              >
                                Select
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setQuickSources((prev) => prev.filter((id) => !catIds.includes(id)))
                                }
                                className="hover:text-white"
                              >
                                Clear
                              </button>
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {items.map((s) => {
                              const checked = quickSources.includes(s.source_id);
                              return (
                                <button
                                  key={s.source_id}
                                  type="button"
                                  onClick={() =>
                                    setQuickSources((prev) =>
                                      checked ? prev.filter((id) => id !== s.source_id) : [...prev, s.source_id]
                                    )
                                  }
                                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors max-w-full ${
                                    checked
                                      ? 'border-teal-400/50 bg-teal-500/20 text-teal-200 font-medium'
                                      : 'border-white/[0.09] bg-black/25 text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-200'
                                  }`}
                                >
                                  <FileText className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate max-w-[210px]">{s.file_name}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              )}
            </div>
          )}

          {mode === 'book' && (
            <div>
              {sources.length === 0 ? (
                <p className="text-xs text-zinc-400">No workbooks indexed yet. Upload files to begin.</p>
              ) : (
                <select
                  value={selectedBook}
                  onChange={(e) => setSelectedBook(e.target.value)}
                  className="w-full rounded-xl border border-white/[0.12] bg-black/40 px-3 py-2 text-sm text-zinc-100 focus:border-teal-400/60 focus:outline-none"
                >
                  {(['mis', 'policy', 'cam', 'avg_rates', 'other'] as SourceCategory[]).map((cat) => {
                    const items = groupedAllSources[cat];
                    if (items.length === 0) return null;
                    return (
                      <optgroup key={cat} label={`${CATEGORY_LABELS[cat]} (${items.length})`} className="bg-[#0c1817] text-zinc-300">
                        {items.map((s) => (
                          <option key={s.source_id} value={s.source_id} className="bg-[#0c1817] text-zinc-100">
                            {s.file_name} ({s.chunks.toLocaleString()} chunks)
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </select>
              )}
            </div>
          )}

          {mode === 'sheet' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {sources.length === 0 ? (
                <p className="text-xs text-zinc-400 sm:col-span-2">No workbooks indexed yet. Upload files to begin.</p>
              ) : (
                <>
                  <select
                    value={selectedSheetBook}
                    onChange={(e) => setSelectedSheetBook(e.target.value)}
                    className="w-full rounded-xl border border-white/[0.12] bg-black/40 px-3 py-2 text-sm text-zinc-100 focus:border-teal-400/60 focus:outline-none"
                  >
                    {(['mis', 'policy', 'cam', 'avg_rates', 'other'] as SourceCategory[]).map((cat) => {
                      const items = groupedAllSources[cat];
                      if (items.length === 0) return null;
                      return (
                        <optgroup key={cat} label={`${CATEGORY_LABELS[cat]} (${items.length})`} className="bg-[#0c1817] text-zinc-300">
                          {items.map((s) => (
                            <option key={s.source_id} value={s.source_id} className="bg-[#0c1817] text-zinc-100">
                              {s.file_name} ({s.chunks.toLocaleString()} chunks)
                            </option>
                          ))}
                        </optgroup>
                      );
                    })}
                  </select>
                  {sheetSourceObj && sheetSourceObj.sheets.length > 0 ? (
                    <select
                      value={selectedSheet}
                      onChange={(e) => setSelectedSheet(e.target.value)}
                      className="w-full rounded-xl border border-white/[0.12] bg-black/40 px-3 py-2 text-sm text-zinc-100 focus:border-teal-400/60 focus:outline-none"
                    >
                      {sheetSourceObj.sheets.map((sh) => (
                        <option key={sh} value={sh} className="bg-[#0c1817] text-zinc-100">
                          {sh}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                      No worksheets found for this workbook.
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* Attached files in current chat & camera toggle */}
          {(chatFileIds.length > 0 || showCamera) && (
            <div className="pt-2 border-t border-white/[0.07] space-y-2.5">
              {chatFileIds.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>Answer from these attached files (clear to use the mode above)</span>
                    <button
                      type="button"
                      onClick={() => setSelectedAttachedFiles((prev) => ({ ...prev, [activeChatId]: [] }))}
                      className="text-zinc-400 hover:text-white"
                    >
                      Clear
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {chatFileIds.map((sid) => {
                      const entry = uploadMap.get(sid);
                      const active = activeAttachedSelection.includes(sid);
                      return (
                        <button
                          key={sid}
                          type="button"
                          onClick={() => toggleAttachedFile(sid)}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                            active
                              ? 'border-teal-400/50 bg-teal-500/20 text-teal-200 font-medium'
                              : 'border-white/[0.09] bg-black/25 text-zinc-400'
                          }`}
                        >
                          <Paperclip className="w-3 h-3" />
                          <span className="truncate max-w-[180px]">{entry?.name || sid}</span>
                        </button>
                      );
                    })}
                  </div>
                  {activeAttachedSelection.length > 0 && (
                    <p className="text-[11px] text-teal-200/75">
                      For <strong className="text-teal-200">Professional Loan</strong>: Cash income is excluded, FOIR uses <strong className="text-teal-200">Income (other than cash)</strong>, and <strong className="text-teal-200">Degree basis*</strong> applies only to Professional Loan (alongside KB Policies, MIS &amp; existing CAMs).
                    </p>
                  )}
                </div>
              )}

              {showCamera && (
                <div className="rounded-xl border border-white/[0.1] bg-black/30 p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-zinc-200">Photograph a document</span>
                    <button
                      type="button"
                      onClick={() => {
                        setShowCamera(false);
                        setCapturedPhoto(null);
                        setCapturedPreview(null);
                      }}
                      className="text-xs text-zinc-400 hover:text-white"
                    >
                      Close camera
                    </button>
                  </div>
                  {capturedPreview ? (
                    <div className="space-y-2">
                      <img
                        src={capturedPreview}
                        alt="Captured document preview"
                        className="max-h-56 rounded-lg border border-white/[0.12] object-contain bg-black/40 mx-auto"
                      />
                      <div className="flex items-center gap-2 justify-center">
                        <button
                          type="button"
                          onClick={addCapturedPhotoToChat}
                          className="rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:from-teal-500 hover:to-emerald-500"
                        >
                          Add photo to chat
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCapturedPhoto(null);
                            setCapturedPreview(null);
                          }}
                          className="rounded-xl border border-white/[0.12] bg-white/[0.06] px-3 py-2 text-xs text-zinc-200 hover:bg-white/[0.12]"
                        >
                          Retake
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {cameraStream ? (
                        <div className="space-y-2 text-center">
                          <video
                            ref={videoRef}
                            autoPlay
                            playsInline
                            muted
                            className="max-h-56 w-full rounded-lg bg-black object-contain"
                          />
                          <button
                            type="button"
                            onClick={captureFromVideo}
                            className="rounded-xl bg-white/[0.12] border border-white/[0.15] px-4 py-2 text-xs font-semibold text-white hover:bg-white/[0.2]"
                          >
                            Capture photo
                          </button>
                        </div>
                      ) : (
                        <label className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.16] bg-white/[0.03] p-4 cursor-pointer text-center hover:bg-white/[0.06]">
                          <Camera className="w-5 h-5 text-teal-300 mb-1" />
                          <span className="text-xs font-medium text-zinc-200">
                            Take or select a photo of a document
                          </span>
                          <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) {
                                setCapturedPhoto(f);
                                setCapturedPreview(URL.createObjectURL(f));
                              }
                            }}
                          />
                        </label>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Camera Toggle Trigger */}
          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              onClick={() => {
                if (!user) {
                  onOpenAuth('login', 'Sign in or register to capture and store raw files.');
                  return;
                }
                setShowCamera((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>{showCamera ? 'Hide camera' : 'Use camera'}</span>
            </button>
          </div>
        </div>

        {/* Conversation Thread */}
        <div className="rounded-2xl border border-white/[0.09] bg-white/[0.03] backdrop-blur-xl p-4 sm:p-6 min-h-[380px] space-y-5 [overflow-anchor:none] shadow-[0_12px_40px_rgba(0,0,0,0.32)]">
          {turns.length === 0 && !isStreaming ? (
            <div className="py-10 sm:py-14 text-center max-w-2xl mx-auto flex flex-col items-center">
              <div className="mb-1">
                <InteractiveF2Logo3D size={118} />
              </div>
              <h2 className="text-2xl sm:text-3xl font-semibold text-white tracking-tight" style={{ textWrap: 'balance' }}>
                Ready to Audit Your Lending Data?
              </h2>
              <p className="text-sm text-zinc-400 mt-2 mb-7">
                Ask about borrower eligibility, lender policies, or monthly MIS trackers.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => runAsk(s)}
                    className="rounded-full border border-white/[0.11] bg-white/[0.05] hover:bg-teal-500/15 hover:border-teal-400/45 px-4 py-2 text-xs font-medium text-zinc-200 hover:text-white transition-all text-left leading-snug"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {turns.map((t, idx) => (
                <div key={`${t.time}-${idx}`} className="space-y-3">
                  {/* User Message */}
                  <div className="flex justify-end">
                    <div className="max-w-[90%] sm:max-w-[78%] rounded-2xl border border-teal-400/25 bg-teal-500/15 backdrop-blur-md px-4 py-3 text-sm text-white">
                      <p className="whitespace-pre-wrap leading-relaxed">{t.question}</p>
                      {t.standalone && t.standalone.trim() !== t.question.trim() && (
                        <p className="mt-1.5 text-xs text-teal-200/75">
                          Interpreted as: {t.standalone}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Assistant Message */}
                  <div className="rounded-2xl border border-white/[0.09] bg-black/30 backdrop-blur-md px-4 py-3.5 sm:px-5 sm:py-4 space-y-3">
                    {t.meta?.analysis?.summaryLabel && (
                      <div className="inline-flex flex-wrap items-center gap-1.5 rounded-full bg-teal-500/15 border border-teal-400/30 px-3 py-1 text-[11px] font-medium text-teal-200">
                        <span>{t.meta.analysis.summaryLabel}</span>
                      </div>
                    )}
                    {(t.meta?.analysis?.showPartnerCards ||
                      isBankingPartnersPrompt(t.question) ||
                      isBankingPartnersPrompt(t.standalone)) && (
                      <PartnerCardCarousel
                        partners={partners}
                        syncedAt={kbSyncedAt}
                        onAskPartner={(prompt) => runAsk(prompt, { ...buildCurrentScope(), useLatestKb: true })}
                        onRefreshFromKb={handleRefreshPartnerDeckOnly}
                      />
                    )}
                    <MarkdownView content={t.answer} />
                    <LenderProbabilityGauge markdown={t.answer} />

                    {t.meta?.profileClarificationPrompt && idx === turns.length - 1 && !isStreaming && (
                      <div className="rounded-xl border border-teal-400/25 bg-teal-500/[0.07] p-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[11px] text-teal-100/90">
                          Reply in chat with the details above for a more accurate match, or run with current details:
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            runAsk(
                              'Proceed with current details',
                              {
                                ...buildCurrentScope(),
                                loanType: t.meta.profileClarificationPrompt?.loanType,
                                files: t.meta.profileClarificationPrompt?.attachedFileIds || activeAttachedSelection,
                              },
                              t.meta.profileClarificationPrompt?.attachedFileIds
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-full border border-teal-400/45 bg-teal-500/20 px-3 py-1 text-xs font-medium text-teal-100 hover:bg-teal-500/30 hover:text-white transition-colors"
                        >
                          <span>Proceed with current details →</span>
                        </button>
                      </div>
                    )}

                    {t.meta?.loanTypePrompt && idx === turns.length - 1 && !isStreaming && (
                      <div className="rounded-xl border border-teal-400/25 bg-teal-500/[0.07] p-3 space-y-2">
                        <div className="text-[11px] font-semibold text-teal-200 flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>Select Loan Type to evaluate:</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {t.meta.loanTypePrompt.options.map((opt) => {
                            const inCamHeader =
                              t.meta.loanTypePrompt?.camDetectedLoanType &&
                              opt.toLowerCase() === t.meta.loanTypePrompt.camDetectedLoanType.toLowerCase();
                            return (
                              <button
                                key={opt}
                                type="button"
                                onClick={() =>
                                  runAsk(
                                    opt,
                                    {
                                      ...buildCurrentScope(),
                                      loanType: opt,
                                      files: t.meta.loanTypePrompt?.attachedFileIds || activeAttachedSelection,
                                    },
                                    t.meta.loanTypePrompt?.attachedFileIds
                                  )
                                }
                                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                                  inCamHeader
                                    ? 'border-emerald-400/55 bg-emerald-500/20 text-emerald-100 hover:bg-emerald-500/30'
                                    : 'border-white/[0.14] bg-white/[0.06] text-zinc-200 hover:bg-teal-500/20 hover:border-teal-400/45 hover:text-white'
                                }`}
                              >
                                <span>{opt}</span>
                                {inCamHeader && (
                                  <span className="rounded-full bg-emerald-500/25 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-200">
                                    In CAM Header
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 pt-2 border-t border-white/[0.07]">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="text-zinc-400">{t.mode}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{t.time}</span>
                        {t.meta?.note && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{t.meta.note}</span>
                          </>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopyTurn(idx, t.answer)}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.04] hover:bg-white/[0.1] px-2 py-1 text-[11px] font-medium text-zinc-300 hover:text-white transition-colors shrink-0"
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

                    {Boolean(t.meta?.batches) && (
                      <div>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedDetails((prev) => ({ ...prev, [idx]: !prev[idx] }))
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-zinc-400 hover:text-white"
                        >
                          {expandedDetails[idx] ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                          <span>Analysis details</span>
                        </button>
                        {expandedDetails[idx] && (
                          <div className="mt-2.5 space-y-3 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3">
                            <div className="grid grid-cols-3 gap-2 text-center">
                              <div className="rounded-lg bg-black/35 border border-white/[0.08] p-2">
                                <div className="text-[11px] text-zinc-400">Records</div>
                                <div className="text-base font-bold text-white tabular-nums">
                                  {(t.meta.records || 0).toLocaleString()}
                                </div>
                              </div>
                              <div className="rounded-lg bg-black/35 border border-white/[0.08] p-2">
                                <div className="text-[11px] text-zinc-400">Batches</div>
                                <div className="text-base font-bold text-white tabular-nums">
                                  {t.meta.batches || 0}
                                </div>
                              </div>
                              <div className="rounded-lg bg-black/35 border border-white/[0.08] p-2">
                                <div className="text-[11px] text-zinc-400">Failed batches</div>
                                <div className="text-base font-bold text-white tabular-nums">
                                  {(t.meta.failed || []).length}
                                </div>
                              </div>
                            </div>
                            {(t.meta.failed || []).length > 0 && (
                              <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                                Batches that failed and are NOT in the answer: {JSON.stringify(t.meta.failed)}
                              </div>
                            )}
                            {t.meta.batch_results && t.meta.batch_results.length > 0 && (
                              <div className="space-y-2">
                                {t.meta.batch_results.map((br) => (
                                  <div key={br.batch} className="rounded-lg bg-black/30 border border-white/[0.07] p-2.5 text-xs">
                                    <div className="font-semibold text-zinc-200 mb-1">
                                      Batch {br.batch} ({br.records} records)
                                    </div>
                                    <MarkdownView content={br.analysis} className="text-xs" />
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Feedback controls */}
                    {learningEnabled && t.mode !== 'Assistant' && (
                      <div className="pt-1 space-y-2">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await api.sendFeedback(
                                  'example',
                                  t.standalone || t.question,
                                  t.answer.split('\n\n---\n*')[0]
                                );
                                onToast('Saved as a good example.', 'success');
                              } catch (err) {
                                onToast(err instanceof Error ? err.message : String(err), 'error');
                              }
                            }}
                            className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.04] px-3 py-1 text-xs font-medium text-zinc-300 hover:bg-white/[0.1] hover:text-white"
                          >
                            <ThumbsUp className="w-3.5 h-3.5" />
                            <span>Good</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCorrectionOpenIdx(correctionOpenIdx === idx ? null : idx);
                              setCorrectionText('');
                            }}
                            className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.04] px-3 py-1 text-xs font-medium text-zinc-300 hover:bg-white/[0.1] hover:text-white"
                          >
                            <ThumbsDown className="w-3.5 h-3.5" />
                            <span>Correct it</span>
                          </button>
                        </div>

                        {correctionOpenIdx === idx && (
                          <div className="rounded-xl border border-white/[0.1] bg-black/35 p-3 space-y-2">
                            <label className="block text-xs font-medium text-zinc-300">
                              What should the answer have said or done?
                            </label>
                            <textarea
                              rows={2}
                              value={correctionText}
                              onChange={(e) => setCorrectionText(e.target.value)}
                              className="w-full rounded-xl border border-white/[0.12] bg-black/40 px-3 py-2 text-xs text-zinc-100 focus:border-teal-400/60 focus:outline-none"
                            />
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={async () => {
                                  if (!correctionText.trim()) return;
                                  try {
                                    const res = await api.sendFeedback(
                                      'correction',
                                      t.standalone || t.question,
                                      correctionText
                                    );
                                    onToast(
                                      res.saved
                                        ? 'Correction saved. It will be used for similar questions.'
                                        : 'Nothing new to save.',
                                      'info'
                                    );
                                    setCorrectionOpenIdx(null);
                                    setCorrectionText('');
                                  } catch (err) {
                                    onToast(err instanceof Error ? err.message : String(err), 'error');
                                  }
                                }}
                                className="rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-3 py-1.5 text-xs font-semibold text-white hover:from-teal-500 hover:to-emerald-500"
                              >
                                Save correction
                              </button>
                              <button
                                type="button"
                                onClick={() => setCorrectionOpenIdx(null)}
                                className="rounded-xl px-2.5 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.08] hover:text-white"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {/* Active Streaming Turn */}
              {isStreaming && streamingQuestion && (
                <div className="space-y-3">
                  <div className="flex justify-end">
                    <div className="max-w-[90%] sm:max-w-[78%] rounded-2xl border border-teal-400/25 bg-teal-500/15 backdrop-blur-md px-4 py-3 text-sm text-white">
                      <p className="whitespace-pre-wrap leading-relaxed">{streamingQuestion}</p>
                      {streamingStandalone && streamingStandalone !== streamingQuestion && (
                        <p className="mt-1.5 text-xs text-teal-200/75">
                          Interpreted as: {streamingStandalone}
                        </p>
                      )}
                      {streamingAnalysis && (
                        <p className="mt-1 text-[11px] font-medium text-teal-300">
                          {streamingAnalysis}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-white/[0.09] bg-black/30 backdrop-blur-md px-4 py-3.5 sm:px-5 sm:py-4 space-y-3">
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
                        {prepProgress && (
                          <div className="mt-2">
                            <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
                              <div
                                className="h-full bg-gradient-to-r from-emerald-400 to-teal-400 transition-all"
                                style={{
                                  width: `${Math.min(100, Math.round((prepProgress.done / Math.max(1, prepProgress.total)) * 100))}%`,
                                }}
                              />
                            </div>
                            <div className="mt-1 text-[11px] text-zinc-400 tabular-nums">
                              Analyzing batches ({prepProgress.done}/{prepProgress.total})
                            </div>
                          </div>
                        )}
                        {prepOpen && (
                          <div className="mt-2 space-y-1 text-zinc-400 border-t border-white/[0.07] pt-2">
                            {prepSteps.map((s, si) => (
                              <div key={si}>{s}</div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {(streamingPartnerCards || isBankingPartnersPrompt(streamingQuestion)) && (
                      <PartnerCardCarousel
                        partners={partners}
                        syncedAt={kbSyncedAt}
                        onAskPartner={(prompt) => runAsk(prompt, { ...buildCurrentScope(), useLatestKb: true })}
                        onRefreshFromKb={handleRefreshPartnerDeckOnly}
                      />
                    )}
                    {streamingAnswer ? (
                      <MarkdownView content={streamingAnswer} />
                    ) : (
                      <p className="text-xs text-zinc-400">Preparing response…</p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Jump to latest floating pill (fixed out-of-flow so toggling never shifts page height) */}
        {isStreaming && showJumpToBottom && (
          <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-30 pointer-events-none">
            <button
              type="button"
              onClick={() => {
                autoScrollRef.current = true;
                setShowJumpToBottom(false);
                scrollToBottomNow();
              }}
              className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-teal-400/35 bg-[#0e1d1b]/95 backdrop-blur-md px-3.5 py-1.5 text-xs font-semibold text-zinc-100 shadow-lg hover:bg-teal-500/20 hover:text-white transition-colors"
            >
              <ArrowDown className="w-3.5 h-3.5 text-teal-300" />
              <span>Jump to latest</span>
            </button>
          </div>
        )}

        {/* Sticky Bottom Chat Composer */}
        <form
          onSubmit={handleSend}
          onPaste={(e) => {
            const imgs = extractClipboardImages(e.clipboardData);
            if (imgs.length > 0) {
              if (!e.clipboardData.getData('text/plain')) e.preventDefault();
              setPendingFiles((prev) => [...prev, ...imgs]);
              onToast(`Pasted ${imgs.length} screenshot${imgs.length > 1 ? 's' : ''} ready to send.`, 'success');
            }
          }}
          className="sticky bottom-2 z-10 rounded-2xl border border-white/[0.12] bg-[#0c1917]/90 backdrop-blur-xl p-2.5 shadow-[0_12px_40px_rgba(0,0,0,0.45)] focus-within:border-teal-400/45 transition-colors"
        >
          <PendingFilesStrip
            files={pendingFiles}
            onRemove={(idx) => setPendingFiles((prev) => prev.filter((_, i) => i !== idx))}
          />

          {/* Compact Loan Type selector row */}
          <div className="flex items-center gap-1.5 overflow-x-auto px-2 pb-2 text-[11px]">
            <span className="text-zinc-400 shrink-0">Loan type:</span>
            {[
              { value: '', label: 'Ask me' },
              { value: 'Professional Loan', label: 'Professional' },
              { value: 'Personal Loan', label: 'Personal' },
              { value: 'Business Loan', label: 'Business' },
              { value: 'Doctor Loan', label: 'Doctor' },
              { value: 'OD / DOD', label: 'OD / DOD' },
              { value: 'Home Loan / LAP', label: 'Home / LAP' },
              { value: 'All Loan Types', label: 'All Types' },
            ].map((item) => {
              const active = selectedLoanType === item.value;
              return (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => setSelectedLoanType(item.value)}
                  title={
                    item.value === 'Professional Loan'
                      ? 'Cash excluded; FOIR uses Income (other than cash) + Degree basis* (Professional Loan only)'
                      : undefined
                  }
                  className={`rounded-full border px-2.5 py-0.5 font-medium whitespace-nowrap transition-colors shrink-0 ${
                    active
                      ? 'border-teal-400/50 bg-teal-500/20 text-teal-200'
                      : 'border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.08]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
            <span className="mx-1 h-4 w-px bg-white/[0.1] shrink-0" aria-hidden="true" />
            <button
              type="button"
              onClick={handleOpenShareQr}
              disabled={turns.length === 0 || isStreaming}
              title={
                turns.length === 0
                  ? 'Available once a chat conversation has started'
                  : 'Share this conversation via mobile QR scanner'
              }
              className="inline-flex items-center gap-1 rounded-full border border-teal-400/35 bg-teal-500/15 px-2.5 py-0.5 font-medium text-teal-200 hover:bg-teal-500/25 disabled:border-white/[0.08] disabled:bg-white/[0.02] disabled:text-zinc-500 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap transition-colors shrink-0"
            >
              <QrCode className="w-3 h-3" />
              <span>Share Chat</span>
            </button>
          </div>

          <div className="flex items-end gap-2">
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
              className="shrink-0 p-2.5 rounded-xl text-zinc-400 hover:bg-white/[0.08] hover:text-white disabled:opacity-40 min-h-[42px] min-w-[42px] flex items-center justify-center transition-colors"
              title="Attach files"
              aria-label="Attach files"
            >
              <Paperclip className="w-4 h-4" />
            </button>

            <div className="hidden sm:flex items-center justify-center self-center pl-0.5 text-teal-400/80" aria-hidden="true">
              <Sparkles className="w-4 h-4" />
            </div>

            <textarea
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder="Ask anything about F2 policies, eligibility, or paste screenshot (Ctrl+V)…"
              className="flex-1 resize-none bg-transparent py-2.5 px-1 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none max-h-36"
            />

            {isStreaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="shrink-0 rounded-xl border border-white/[0.14] bg-white/[0.1] px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/[0.18] min-h-[42px]"
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim() && pendingFiles.length === 0}
                className="shrink-0 rounded-xl bg-gradient-to-tr from-emerald-500 to-teal-500 px-3.5 py-2 text-white hover:from-teal-500 hover:to-emerald-400 disabled:opacity-35 transition-all min-h-[42px] min-w-[42px] flex items-center justify-center shadow-[0_0_16px_rgba(20,184,166,0.35)]"
                aria-label="Send message"
              >
                <Send className="w-4 h-4" />
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Right-side Chats Panel (Sticky on xl+, slide-over drawer on mobile/tablet) */}
      <aside className="hidden xl:block sticky top-[4.5rem] rounded-2xl border border-white/[0.08] bg-[#0b1615]/85 backdrop-blur-xl p-4 h-[calc(100vh-5.75rem)] shadow-[0_8px_32px_rgba(0,0,0,0.3)]">
        {historyPanelContent}
      </aside>

      {mobileChatsOpen && (
        <div className="xl:hidden fixed inset-0 z-50 flex justify-end">
          <div className="fixed inset-0 bg-black/70 backdrop-blur-sm" onClick={onCloseMobileChats} />
          <div className="relative z-10 w-80 max-w-[85vw] bg-[#0b1615] h-full p-4 shadow-2xl border-l border-white/[0.08]">
            {historyPanelContent}
          </div>
        </div>
      )}

      {shareModalOpen && turns.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          onClick={() => setShareModalOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-teal-500/30 bg-[#0b1817] p-5 shadow-2xl text-zinc-100"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <div className="inline-flex items-center gap-1.5 text-sm font-semibold text-white">
                  <QrCode className="w-4 h-4 text-teal-400" />
                  <span>Share Chat via QR Scanner</span>
                </div>
                <p className="text-xs text-zinc-400 mt-0.5 truncate max-w-[260px]">
                  {activeConv?.title || 'Current Conversation'} · {turns.length} exchange(s)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShareModalOpen(false)}
                className="rounded-lg p-1 text-zinc-400 hover:text-white hover:bg-white/[0.08]"
                aria-label="Close Share Chat QR modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-col items-center justify-center rounded-xl bg-white p-4 mb-4">
              {shareLoading ? (
                <div className="h-[220px] w-[220px] flex items-center justify-center text-xs font-medium text-slate-600">
                  Generating QR code...
                </div>
              ) : shareQrDataUrl ? (
                <img
                  src={shareQrDataUrl}
                  alt="Scan QR code to open conversation on mobile"
                  className="h-[220px] w-[220px] object-contain"
                />
              ) : null}
            </div>

            <p className="text-xs text-zinc-300 text-center mb-3">
              Scan this QR code with any phone camera or QR scanner (same Wi-Fi / network) to open and view this full conversation on mobile.
            </p>

            {shareUrl && (
              <div className="rounded-lg border border-white/[0.1] bg-black/40 px-2.5 py-2 text-[11px] font-mono text-teal-300 break-all mb-3">
                {shareUrl}
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  if (!shareUrl) return;
                  try {
                    await copyTextToClipboard(shareUrl);
                    setShareCopied(true);
                    onToast('Copied mobile share link.', 'success');
                    window.setTimeout(() => setShareCopied(false), 1800);
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : String(err), 'error');
                  }
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.12] px-3 py-2 text-xs font-medium text-zinc-100 transition-colors"
              >
                {shareCopied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{shareCopied ? 'Copied' : 'Copy Link'}</span>
              </button>
              <a
                href={shareUrl || '#'}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-teal-400/35 bg-teal-500/15 hover:bg-teal-500/25 px-3 py-2 text-xs font-medium text-teal-200 transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open View</span>
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
