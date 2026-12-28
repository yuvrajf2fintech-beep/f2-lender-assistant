import type {
  AssistantConfig,
  AuthUser,
  Conversation,
  InterestRatesResponse,
  KnowledgeBaseData,
  LearningData,
  PartnersSyncResponse,
  PublicSettings,
  ScopeSelection,
  SourceCategory,
  SourceInfo,
  SystemStatus,
  UploadEntry,
} from './types';

export const ACCEPTED_EXTENSIONS = '.xlsx,.xlsm,.xls,.csv,.pdf,.docx,.txt,.md,.json,.png,.jpg,.jpeg,.webp';

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...init });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const err = new Error(body.error || `Request failed (${res.status})`) as Error & {
      status?: number;
      code?: string;
    };
    err.status = res.status;
    if (body.code) err.code = String(body.code);
    throw err;
  }
  return res.json() as Promise<T>;
}

export const api = {
  getMe: () => jsonReq<{ user: AuthUser | null }>('/api/auth/me'),
  register: (payload: { name: string; email: string; password: string }) =>
    jsonReq<{ user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  login: (payload: { email: string; password: string }) =>
    jsonReq<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  logout: () => jsonReq<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  getStatus: () => jsonReq<SystemStatus>('/api/status'),
  getSources: () => jsonReq<{ sources: SourceInfo[]; uploads: UploadEntry[] }>('/api/sources'),
  uploadFiles: async (
    files: File[],
    onProgress?: (done: number, total: number) => void,
    category: SourceCategory | 'auto' = 'auto'
  ) => {
    const BATCH_SIZE = 10;
    const ids: string[] = [];
    const messages: string[] = [];
    const errors: string[] = [];

    for (let i = 0; i < files.length; i += BATCH_SIZE) {
      const slice = files.slice(i, i + BATCH_SIZE);
      const fd = new FormData();
      if (category && category !== 'auto') {
        fd.append('category', category);
      }
      for (const f of slice) fd.append('files', f);
      const res = await jsonReq<{ ids: string[]; messages: string[]; errors: string[] }>('/api/uploads', {
        method: 'POST',
        body: fd,
      });
      ids.push(...res.ids);
      messages.push(...res.messages);
      errors.push(...res.errors);
      onProgress?.(Math.min(files.length, i + slice.length), files.length);
    }

    return { ids, messages, errors };
  },
  deleteUpload: (sourceId: string) =>
    jsonReq<{ ok: boolean }>(`/api/uploads/${encodeURIComponent(sourceId)}`, { method: 'DELETE' }),
  deleteUploadsPermanent: async (
    payload: { sourceIds?: string[]; category?: SourceCategory; fallbackIds?: string[] }
  ) => {
    const body = JSON.stringify({
      sourceIds: payload.sourceIds,
      category: payload.category,
    });
    const res = await fetch('/api/uploads/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    if (res.status !== 404) {
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Request failed (${res.status})`);
      }
      return res.json() as Promise<{ ok: boolean; deletedIds: string[]; deletedCount: number }>;
    }

    // Fallback when running against a backend instance that only has DELETE /api/uploads/:sourceId
    const idsToDelete = Array.from(new Set(payload.fallbackIds || payload.sourceIds || []));
    const deletedIds: string[] = [];
    for (const id of idsToDelete) {
      const r = await jsonReq<{ ok: boolean }>(`/api/uploads/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (r.ok) deletedIds.push(id);
    }
    return { ok: true, deletedIds, deletedCount: deletedIds.length };
  },
  getKb: (sourceId: string) => jsonReq<KnowledgeBaseData>(`/api/kb/${encodeURIComponent(sourceId)}`),
  deleteKb: (sourceIds: string[]) =>
    jsonReq<{ ok: boolean }>('/api/kb', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceIds }),
    }),
  uploadChatAttachments: async (files: File[], onProgress?: (done: number, total: number) => void) => {
    const BATCH_SIZE = 10;
    const ids: string[] = [];
    const messages: string[] = [];
    const errors: string[] = [];

    for (let i = 0; i < files.length; i += BATCH_SIZE) {
      const slice = files.slice(i, i + BATCH_SIZE);
      const fd = new FormData();
      for (const f of slice) fd.append('files', f);
      const res = await jsonReq<{ ids: string[]; messages: string[]; errors: string[] }>('/api/chat/attachments', {
        method: 'POST',
        body: fd,
      });
      ids.push(...res.ids);
      messages.push(...res.messages);
      errors.push(...res.errors);
      onProgress?.(Math.min(files.length, i + slice.length), files.length);
    }

    return { ids, messages, errors };
  },
  getChats: () => jsonReq<{ conversations: Conversation[]; attachments?: UploadEntry[] }>('/api/chats'),
  renameChat: (id: string, title: string) =>
    jsonReq<{ ok: boolean; title: string }>(`/api/chats/${encodeURIComponent(id)}/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    }),
  deleteChat: (id: string) =>
    jsonReq<{ ok: boolean }>(`/api/chats/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  deleteAllChats: () => jsonReq<{ ok: boolean }>('/api/chats', { method: 'DELETE' }),
  retryLastTurn: (id: string) =>
    jsonReq<{ question: string; scope: ScopeSelection | null; conversation: Conversation }>(
      `/api/chats/${encodeURIComponent(id)}/retry`,
      { method: 'POST' }
    ),
  attachToChat: (id: string, fileIds: string[]) =>
    jsonReq<{ conversation: Conversation; fileIds: string[] }>(
      `/api/chats/${encodeURIComponent(id)}/attach`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileIds }),
      }
    ),
  getAssistant: () => jsonReq<{ config: AssistantConfig; learning: LearningData }>('/api/assistant'),
  saveAssistantConfig: (cfg: AssistantConfig) =>
    jsonReq<{ config: AssistantConfig }>('/api/assistant/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cfg),
    }),
  sendFeedback: (kind: 'example' | 'correction', question: string, text: string) =>
    jsonReq<{ saved: boolean; learning: LearningData }>('/api/assistant/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, question, text }),
    }),
  reviewChatsNow: () =>
    jsonReq<{ added: number; learning: LearningData }>('/api/assistant/review', { method: 'POST' }),
  resolvePending: (id: string, approve: boolean) =>
    jsonReq<{ learning: LearningData }>(`/api/assistant/pending/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approve }),
    }),
  deleteLearningItem: (id: string) =>
    jsonReq<{ learning: LearningData }>(`/api/assistant/items/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  getSettings: () => jsonReq<PublicSettings>('/api/settings'),
  getModels: () => jsonReq<{ models: string[] }>('/api/models'),
  saveSettings: (payload: Record<string, unknown>) =>
    jsonReq<{ settings: PublicSettings; testResult: { ok: boolean; message: string } | null }>('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  clearMapCache: () => jsonReq<{ removed: number }>('/api/maintenance/clear-cache', { method: 'POST' }),
  getPartners: () => jsonReq<PartnersSyncResponse>('/api/partners'),
  getInterestRates: () => jsonReq<InterestRatesResponse>('/api/interest-rates'),
  refreshSources: () =>
    jsonReq<PartnersSyncResponse & { count: number; clearedMapCache: number }>('/api/maintenance/refresh', {
      method: 'POST',
    }),
};

export async function streamSse(
  url: string,
  body: unknown,
  onEvent: (event: string, data: Record<string, unknown>) => void,
  signal?: AbortSignal
) {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    const errBody = await res.json().catch(() => ({}));
    const err = new Error(errBody.error || `Streaming request failed (${res.status})`) as Error & {
      status?: number;
      code?: string;
    };
    err.status = res.status;
    if (errBody.code) err.code = String(errBody.code);
    throw err;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() || '';
    for (const chunk of chunks) {
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
      if (dataLines.length > 0) {
        try {
          const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
          onEvent(eventName, parsed);
        } catch {
          // ignore malformed partial packet
        }
      }
    }
  }
}
