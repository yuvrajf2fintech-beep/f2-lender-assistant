export type PageId = 'chat' | 'partners' | 'rates' | 'kb' | 'assistant' | 'settings';
export type AnalysisMode = 'quick' | 'search' | 'book' | 'sheet';
export type SourceCategory = 'mis' | 'policy' | 'cam' | 'avg_rates' | 'other';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

export interface ScopeSelection {
  mode: AnalysisMode;
  sources: string[];
  source: string | null;
  sheet: string | null;
  files?: string[];
  useLatestKb?: boolean;
  loanType?: string;
}

export interface PendingLoanTypeClarification {
  originalQuestion: string;
  attachedFileIds?: string[];
  camDetectedLoanType?: string | null;
  availableLoanTypesInKb?: string[];
  options: string[];
}

export interface PendingProfileClarification {
  originalQuestion: string;
  attachedFileIds?: string[];
  loanType: string;
  questions: string[];
}

export interface BatchResult {
  batch: number;
  records: number;
  analysis: string;
}

export interface TurnAnalysisMeta {
  intent: string;
  lenders?: string[];
  months?: string[];
  loanType?: string;
  scopeRecommendation?: 'policy' | 'mis' | 'cam' | 'policy_cam' | 'both';
  summaryLabel?: string;
  showPartnerCards?: boolean;
}

export interface TurnMeta {
  records?: number;
  batches?: number;
  failed?: number[];
  batch_results?: BatchResult[];
  note?: string;
  files?: string[];
  analysis?: TurnAnalysisMeta;
  loanTypePrompt?: PendingLoanTypeClarification;
  profileClarificationPrompt?: PendingProfileClarification;
}

export interface ChatTurn {
  question: string;
  standalone: string;
  answer: string;
  mode: string;
  meta: TurnMeta;
  time: string;
  scope?: ScopeSelection;
}

export interface Conversation {
  id: string;
  ownerId?: string;
  title: string;
  created: string;
  updated: string;
  turns: ChatTurn[];
  summary: string;
  summarized_count: number;
}

export interface SourceInfo {
  source_id: string;
  file_name: string;
  file_path: string;
  category?: SourceCategory;
  sheet_chunks: Record<string, number>;
  sheets: string[];
  chunks: number;
  kb_status: 'Not built' | 'Incomplete' | 'Stale (data changed)' | 'Ready';
  built_at: string | null;
}

export interface UploadEntry {
  source_id: string;
  name: string;
  path: string;
  category?: SourceCategory;
  added: string;
  chunks: number;
  exists: boolean;
}

export interface KnowledgeBaseData {
  source_id: string;
  file_name: string;
  file_path: string;
  model: string;
  built_at: string;
  complete: boolean;
  wb_is_concat: boolean;
  workbook_digest: string;
  sheets: Record<string, {
    digest: string;
    chunks: number;
    batches?: number;
    failed_batches?: number[];
  }>;
}

export interface PublicSettings {
  hasApiKey: boolean;
  apiKeySource: 'env' | 'saved' | 'session' | 'none';
  apiKeyMasked: string;
  remember_key: boolean;
  model: string;
  memory_enabled: boolean;
  rewrite_followups: boolean;
  memory_turns: number;
  memory_chars: number;
  memory_answer_chars: number;
  max_workers: number;
  max_context_chars: number;
  map_tokens: number;
  reduce_tokens: number;
  final_tokens: number;
  top_k: number;
  quick_k: number;
  page_size: number;
  timeout: number;
  retries: number;
  rpm: number;
  kb_model: string;
  kb_workers: number;
  kb_batch: number;
  kb_tokens: number;
}

export interface AssistantConfig {
  name: string;
  greetings: string[];
  dos: string[];
  donts: string[];
  policies: string;
  disclaimer: string;
  show_disclaimer: boolean;
  learning_enabled: boolean;
  auto_review_every: number;
}

export interface LearningPendingItem {
  id: string;
  text: string;
  question?: string;
  created: string;
}

export interface LearningItem {
  id: string;
  kind: 'example' | 'correction' | 'rule';
  question: string;
  text: string;
  created: string;
}

export interface LearningData {
  pending: LearningPendingItem[];
  items: LearningItem[];
  turns_since_review: number;
}

export interface SystemStatus {
  connected: boolean;
  problem: string | null;
  totalVectors: number;
  model: string;
  memoryEnabled: boolean;
  workbooksCount: number;
  readyCount: number;
  chatsCount: number;
}

export type PartnerLoanPartitionKey = 'professional' | 'personal' | 'business';

export interface PartnerLoanPartition {
  key: PartnerLoanPartitionKey;
  label: 'Professional' | 'Personal' | 'Business';
  available: boolean;
  rate: string;
  rateSource: 'policy' | 'avg_rates' | 'none';
  hasPolicy: boolean;
}

export interface LivePartnerKbStats {
  id: string;
  misApps: number;
  misDisbursed: number;
  misDisbursedNet: string;
  misMonthsCount: number;
  matchedPolicyFiles: string[];
  camAppearances: number;
  hasKbEvidence: boolean;
  loanRange?: string;
  minInterestRate?: string;
  avgInterestRate?: string;
  avgInterestRateDetail?: string;
  avgInterestRateSource?: string;
  avgRatesByLoanType?: Partial<Record<PartnerLoanPartitionKey, string>>;
  loanPartitions?: PartnerLoanPartition[];
  policyRoiDetails?: string;
  interestRateSource?: 'policy' | 'avg_rates' | 'none';
  cibilRule?: string;
  tagline?: string;
  llmExtracted?: boolean;
}

export interface PartnersSyncResponse {
  partners: LivePartnerKbStats[];
  count: number;
  activeInKbCount: number;
  sourcesCount: number;
  syncedAt: string;
}

export interface ExtraInterestRateRow {
  id: string;
  name: string;
  classification: string;
  policyRoiDetails: string;
  policySource: string;
  avgProf: string;
  avgPers: string;
  avgBus: string;
  avgSource: string;
}

export interface InterestRatesResponse {
  partners: LivePartnerKbStats[];
  extraRows: ExtraInterestRateRow[];
  avgRateFiles: string[];
  policyFilesCount: number;
  syncedAt: string;
}
