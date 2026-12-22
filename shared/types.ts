export type PermissionLevel = 0 | 1 | 2 | 3;

export type DevicePlatform = 'windows-host' | 'android-companion';

export type AssistantVoice = 'Kore' | 'Zephyr' | 'Charon' | 'Fenrir' | 'Puck';

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'cancelled' | 'blocked' | 'expired';

export type EpistemicStatus =
  | 'confirmed-fact'
  | 'direct-observation'
  | 'user-reported'
  | 'inference'
  | 'hypothesis'
  | 'unverified';

export interface AuthSessionInfo {
  id: string;
  role: 'owner' | 'device';
  deviceId: string | null;
  deviceName: string;
  createdAt: string;
  expiresAt: string;
  lastSeen: string;
}

export interface AuthStatusResponse {
  needsBootstrap: boolean;
  authenticated: boolean;
  usingEnvPasscode: boolean;
  session: AuthSessionInfo | null;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  source: 'desktop' | 'android' | 'voice-desktop' | 'voice-android';
  timestamp: string;
  permissionLevel?: PermissionLevel;
  sources?: SourceCitation[];
  reportId?: string;
}

export interface MemoryItem {
  id: string;
  key: string;
  value: string;
  category: 'preference' | 'project' | 'fact' | 'rule';
  createdAt?: string;
  updatedAt: string;
  source?: string;
  epistemicStatus?: EpistemicStatus;
  confidence?: number; // 0.0 to 1.0 manually supplied/confirmed; omitted for legacy unverified entries
  confirmed?: boolean;
  archived?: boolean;
}

export interface SourceCitation {
  title: string;
  url: string;
}

export interface BriefingChartDatum {
  label: string;
  value: number;
  unit?: string;
}

export type BriefingBlockType = 'narrative' | 'chart' | 'metric' | 'media' | 'list';

export interface BriefingBlock {
  id: string;
  type: BriefingBlockType;
  kicker?: string;
  title: string;
  body?: string;
  bullets?: string[];
  metricValue?: string;
  metricCaption?: string;
  chartData?: BriefingChartDatum[];
  chartNote?: string;
  imageUrl?: string;
  imageCaption?: string;
  sourceIndex?: number;
  span?: 'sm' | 'md' | 'hero';
}

export interface BriefingReport {
  id: string;
  topic: string;
  headline: string;
  summary: string;
  createdAt: string;
  durationSec: number;
  blocks: BriefingBlock[];
  sources: SourceCitation[];
  isReferenceSample?: boolean;
}

export interface FolderPermission {
  id: string;
  label: string;
  relativePath: string;
  access: 'none' | 'read' | 'read-write';
  protected: boolean;
}

export interface PermissionSettings {
  computerControlEnabled: boolean;
  internetAccessEnabled: boolean;
  microphoneEnabled: boolean;
  allowRoutineFileWrites: boolean;
  requireUiForLevel2: boolean;
  folders: FolderPermission[];
}

export interface PendingApproval {
  id: string;
  action: string;
  target: string;
  consequences: string;
  commandPreview?: string;
  requiresAdmin: boolean;
  level: 2;
  initiatedBy: 'desktop' | 'android' | 'voice-desktop' | 'voice-android';
  requestedByDeviceId?: string;
  resolvedBySessionId?: string;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt?: string;
  resolvedAt?: string;
  resolutionNote?: string;
  kind: 'command' | 'file_delete' | 'file_overwrite' | 'external_send' | 'setting_change';
  payload?: Record<string, unknown>;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  action: string;
  target: string;
  level: PermissionLevel;
  approvalStatus: 'auto' | 'approved' | 'denied' | 'pending' | 'blocked' | 'stopped';
  result: string;
  error?: string;
  source: string;
  prevHash: string;
  hash: string;
}

export interface PairedDevice {
  id: string;
  name: string;
  platform: 'android' | 'web-mobile';
  pairedAt: string;
  lastSeen: string;
  status: 'online' | 'offline' | 'revoked';
  notificationsEnabled: boolean;
}

export interface PairingCode {
  code: string;
  expiresAt: string;
}

export interface SystemTelemetry {
  hostname: string;
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  cpuLoadPct: number;
  memUsedGB: number;
  memTotalGB: number;
  memPct: number;
  uptimeSeconds: number;
  nodeVersion: string;
  workspaceFiles: number;
  timestamp: string;
}

export type LanguagePreference = 'auto' | 'en-US' | 'bn-BD' | 'mixed';

export type VoiceGender = 'female' | 'male';

export type VoiceConsistencyStatus =
  | 'primary-starting-point'
  | 'secondary-model-unverified'
  | 'local-female-matched'
  | 'local-no-compatible-voice';

export type ListeningMode = 'push-to-talk' | 'wake-word';

export type EmotionContext =
  | 'normal'
  | 'technical'
  | 'question'
  | 'instruction'
  | 'amused'
  | 'sarcastic'
  | 'concerned'
  | 'serious'
  | 'encouraging'
  | 'urgent';

export type VoiceEngineMode = 'auto' | 'free-neural' | 'cloud-only';

export interface VoiceSettings {
  speed: number; // 0.75 to 1.35
  volume: number; // 0.0 to 1.0
  languagePreference: LanguagePreference;
  gender?: VoiceGender;
  wakeWordEnabled: boolean;
  allowInterrupt: boolean;
  listeningMode: ListeningMode;
  preferredMicId: string;
  preferredSpeakerId: string;
  localTtsFallback?: boolean;
  voiceEngineMode?: VoiceEngineMode;
  lockedLocalVoiceURI?: string;
  chimesEnabled?: boolean;
  endpointSilenceMs?: number; // 500 to 2200ms VAD silence endpoint
  ttsFirstChunkTimeoutMs?: number; // 1000 to 8000ms cloud TTS first-chunk timeout
}

export interface FreeSearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface FreeSearchResponse {
  query: string;
  summary: string;
  results: FreeSearchResult[];
  provider: string;
}

export interface YouTubeVideoItem {
  videoId: string;
  title: string;
  channel: string;
  duration: string;
  thumbnail: string;
  url: string;
  embedUrl: string;
}

export interface YouTubeSearchResponse {
  query: string;
  videos: YouTubeVideoItem[];
  searchUrl: string;
  scraped: boolean;
}

export type CircuitState = 'closed' | 'open' | 'half-open';
export type CooldownReason = 'daily-quota' | 'rate-limit' | 'overload' | 'timeout' | 'error';

export interface ProviderHealthState {
  id: string;
  label: string;
  role: 'primary' | 'secondary' | 'search' | 'tts' | 'tts-secondary';
  state: CircuitState;
  consecutiveFailures: number;
  cooldownUntil: number; // unix ms, 0 if none
  cooldownReason?: CooldownReason | null;
  lastStatusCode?: number | null;
  lastError: string | null;
  lastErrorAt: string | null;
  lastSuccessAt: string | null;
  totalRequests: number;
  totalFailures: number;
  fallbackCount: number;
  avgLatencyMs: number | null;
}

export interface PipelineMetricSample {
  id: string;
  turnId: string;
  timestamp: string;
  source: string;
  model: string;
  fallbackUsed: boolean;
  searchAttempted: boolean;
  searchFallbackUsed: boolean;
  searchSkippedReason?: string;
  ttsProvider: string;
  ttsFallbackUsed: boolean;
  sttMs: number | null;
  firstTokenMs: number | null;
  aiCompleteMs: number | null;
  firstAudioMs: number | null;
  totalMs: number | null;
  interruptMs: number | null;
  sentenceCount: number;
  ttsFailures: number;
  contextChars: number;
  memoriesInjected: number;
  cancelled: boolean;
}

export interface PipelineHealthSummary {
  totalTurns: number;
  avgSttMs: number | null;
  avgFirstTokenMs: number | null;
  avgAiCompleteMs: number | null;
  avgFirstAudioMs: number | null;
  avgTotalMs: number | null;
  avgInterruptMs: number | null;
  modelFallbackCount: number;
  modelFallbackRatePct: number;
  ttsFailureCount: number;
  ttsFallbackCount: number;
  searchFallbackCount: number;
}

export interface PipelineHealthSnapshot {
  updatedAt: string;
  primaryModel: string;
  secondaryModel: string;
  providers: ProviderHealthState[];
  summary: PipelineHealthSummary;
  recentSamples: PipelineMetricSample[];
}

export interface AudioMetrics {
  rms: number; // 0..1
  peak: number; // 0..1
  bass: number; // 0..1
  mid: number; // 0..1
  treble: number; // 0..1
  centroid: number; // 0..1 normalized spectral brightness
  active: boolean;
}

export interface MondayConfig {
  ownerName: string;
  voice: AssistantVoice;
  ttsEnabled: boolean;
  autoSpeak: boolean;
  personalityNote: string;
  voiceSettings?: VoiceSettings;
}

export interface ResearchProgress {
  active: boolean;
  topic: string;
  phase: string;
  elapsedSec: number;
  blocksReady: number;
  totalBlocks: number;
  sourcesFound: number;
  progressPct: number;
}

export interface MondayAppState {
  config: MondayConfig;
  messages: ChatMessage[];
  memories: MemoryItem[];
  reports: BriefingReport[];
  activeReportId: string | null;
  permissions: PermissionSettings;
  approvals: PendingApproval[];
  logs: ActivityLogEntry[];
  devices: PairedDevice[];
  pairingCode: PairingCode | null;
  emergencyStopped: boolean;
  emergencyReason: string | null;
  telemetry: SystemTelemetry;
  research: ResearchProgress;
  workspaceFiles: WorkspaceFileInfo[];
}

export interface WorkspaceFileInfo {
  name: string;
  relativePath: string;
  sizeBytes: number;
  modifiedAt: string;
  folder: string;
}

export interface WsEvent {
  type:
    | 'auth:ok'
    | 'auth:error'
    | 'auth:revoked'
    | 'state:init'
    | 'message:added'
    | 'memory:updated'
    | 'report:added'
    | 'report:active'
    | 'research:progress'
    | 'research:done'
    | 'approval:created'
    | 'approval:updated'
    | 'log:appended'
    | 'permissions:updated'
    | 'config:updated'
    | 'device:updated'
    | 'pairing:created'
    | 'emergency:state'
    | 'telemetry:update'
    | 'files:updated';
  payload: unknown;
}

export type SocialProviderId = 'discord' | 'reddit';

export interface SocialConnectionStatus {
  provider: SocialProviderId;
  configured: boolean;
  connected: boolean;
  username?: string;
  displayName?: string;
}

export interface SocialStatusResponse {
  callbackUrl: string;
  providers: SocialConnectionStatus[];
}

export type SocialPlatformId =
  | 'x'
  | 'instagram'
  | 'facebook'
  | 'linkedin'
  | 'reddit'
  | 'discord'
  | 'whatsapp'
  | 'telegram'
  | 'tiktok'
  | 'youtube';

export interface GmailVoiceCommand {
  id: number;
  kind: 'inbox' | 'unread' | 'starred' | 'sent' | 'drafts' | 'search' | 'read-index' | 'compose' | 'reply' | 'star-index' | 'trash-index';
  query?: string;
  index?: number;
  to?: string;
  subject?: string;
  body?: string;
}

export interface SocialVoiceCommand {
  id: number;
  kind: 'open' | 'focus-platform' | 'draft';
  platform?: SocialPlatformId;
  text?: string;
}

