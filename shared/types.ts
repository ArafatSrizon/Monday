export type PermissionLevel = 0 | 1 | 2 | 3;

export type DevicePlatform = 'windows-host' | 'android-companion';

export type AssistantVoice = 'Kore' | 'Zephyr' | 'Charon' | 'Fenrir' | 'Puck';

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'cancelled' | 'blocked';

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
  updatedAt: string;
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
  status: ApprovalStatus;
  createdAt: string;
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

export interface MondayConfig {
  ownerName: string;
  voice: AssistantVoice;
  ttsEnabled: boolean;
  autoSpeak: boolean;
  personalityNote: string;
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
