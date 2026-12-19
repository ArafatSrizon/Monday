import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI } from '@google/genai';
import type {
  ActivityLogEntry,
  AssistantVoice,
  AuthStatusResponse,
  BriefingBlock,
  BriefingReport,
  ChatMessage,
  EpistemicStatus,
  LanguagePreference,
  MemoryItem,
  MondayAppState,
  MondayConfig,
  PairedDevice,
  PendingApproval,
  PermissionSettings,
  ResearchProgress,
  SourceCitation,
  SystemTelemetry,
  VoiceGender,
  VoiceSettings,
  WsEvent,
} from './shared/types.js';
import {
  DATA_DIR,
  NOTES_DIR,
  REPORTS_DIR,
  WORKSPACE_DIR,
  backupFileIfExists,
  checkLevel3Violation,
  classifyCommand,
  createLogEntry,
  ensureWorkspaceDirs,
  executeSafeCommand,
  getAllowedCommandList,
  isAllowedNoteExtension,
  listWorkspaceFiles,
  resolveConfinedPath,
  verifyLogChain,
} from './server/safety.js';
import {
  RateLimiter,
  extractBearerToken,
  findValidSession,
  hashPassword,
  hashToken,
  issueSession,
  toPublicSession,
  verifyEnvPasscode,
  verifyPassword,
  type StoredSessionRecord,
} from './server/auth.js';
import {
  DEFAULT_CONFIG,
  DEFAULT_PERMISSIONS,
  INITIAL_MEMORIES,
  INITIAL_MESSAGES,
  REFERENCE_VR_REPORT,
} from './server/defaultData.js';
import { generateAndroidProjectZip } from './server/androidTemplate.js';
import { generateSafeTransferPackage } from './server/transferPackage.js';
import {
  GeminiTtsProvider,
  MONDAY_VOICE_IDENTITY,
  synthesizeWithProvider,
} from './server/voiceEngine.js';

const PORT = Number(process.env.PORT || 3000);
const STATE_FILE = path.join(DATA_DIR, 'monday-state.json');
const APPROVAL_TTL_MS = 15 * 60 * 1000;
const PAIRING_TTL_MS = 3 * 60 * 1000;
const MAX_PAIR_ATTEMPTS = 5;

const VALID_EPISTEMIC: ReadonlySet<EpistemicStatus> = new Set([
  'confirmed-fact',
  'direct-observation',
  'user-reported',
  'inference',
  'hypothesis',
  'unverified',
]);

// Extend Express Request with verified session info
interface AuthedRequest extends Request {
  authSession?: StoredSessionRecord;
}

// Shared Gemini client for text, reasoning, and Google Search grounding.
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Dedicated v1beta client for Gemini TTS (gemini-3.8-flash-lite-tts).
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Replaceable TTS provider (swap or chain with local Piper/Kokoro/Windows SAPI sidecar in desktop builds).
const ttsProvider = new GeminiTtsProvider(audioAi);

// Free-tier resilient text model chain with in-memory cooldown so daily 429 limits don't stall voice turns.
const TEXT_MODEL_CHAIN = ['gemini-helium', 'gemini-3.5-flash-lite'] as const;
type TextModelId = (typeof TEXT_MODEL_CHAIN)[number];
const modelCooldownUntil: Partial<Record<TextModelId, number>> = {};

function isQuotaOrOverloadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|503)\b|quota|rate limit|RESOURCE_EXHAUSTED|high demand|overloaded/i.test(msg);
}

function recordModelCooldown(model: TextModelId, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  const isDailyLimit = /per day|daily|limit:\s*20|retry in \d+h/i.test(msg);
  const durationMs = isDailyLimit ? 30 * 60 * 1000 : 2 * 60 * 1000;
  modelCooldownUntil[model] = Date.now() + durationMs;
}

type NonStreamInteraction = Extract<
  Awaited<ReturnType<typeof ai.interactions.create>>,
  { output_text?: string; steps?: unknown[] }
>;

async function createTextInteractionWithFallback(params: {
  input: string;
  system_instruction?: string;
  tools?: Array<{ type: 'google_search' }>;
  response_format?: {
    type: 'text';
    mime_type: 'application/json';
    schema: Record<string, unknown>;
  };
  heliumThinkingLevel?: 'minimal' | 'low' | 'medium';
}): Promise<{ interaction: NonStreamInteraction; model: TextModelId }> {
  const now = Date.now();
  const ordered = [
    ...TEXT_MODEL_CHAIN.filter((m) => (modelCooldownUntil[m] || 0) <= now),
    ...TEXT_MODEL_CHAIN.filter((m) => (modelCooldownUntil[m] || 0) > now),
  ];

  let lastErr: unknown = new Error('No Gemini text model available.');
  for (const model of ordered) {
    try {
      const reqPayload: Record<string, unknown> = {
        model,
        input: params.input,
        stream: false,
        store: false,
      };
      if (params.system_instruction) {
        reqPayload.system_instruction = params.system_instruction;
      }
      if (params.tools && params.tools.length > 0) {
        reqPayload.tools = params.tools;
      }
      if (params.response_format) {
        reqPayload.response_format = params.response_format;
      }
      // gemini-3.5-flash-lite defaults to minimal thinking; keep explicit thinking_level scoped to gemini-helium.
      if (model === 'gemini-helium' && params.heliumThinkingLevel) {
        reqPayload.generation_config = { thinking_level: params.heliumThinkingLevel };
      }

      const interaction = (await ai.interactions.create(
        reqPayload as Parameters<typeof ai.interactions.create>[0]
      )) as NonStreamInteraction;
      return { interaction, model };
    } catch (err) {
      lastErr = err;
      if (isQuotaOrOverloadError(err)) {
        recordModelCooldown(model, err);
        const shortMsg = err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120);
        console.warn(`[MONDAY AI] Model ${model} hit quota/load limit (${shortMsg}); trying fallback.`);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

interface PersistedData {
  config: MondayConfig;
  messages: ChatMessage[];
  memories: MemoryItem[];
  reports: BriefingReport[];
  activeReportId: string | null;
  permissions: PermissionSettings;
  approvals: PendingApproval[];
  logs: ActivityLogEntry[];
  devices: PairedDevice[];
  deviceTokenHashes: Record<string, string>;
  ownerCredentialHash: string | null;
  sessions: StoredSessionRecord[];
  failedPairAttempts: number;
  emergencyStopped: boolean;
  emergencyReason: string | null;
}

ensureWorkspaceDirs();

let lastCpuTimes = os.cpus().map((c) => ({ ...c.times }));

function sampleCpuLoadPct(): number {
  const cpus = os.cpus();
  let idleDiff = 0;
  let totalDiff = 0;
  cpus.forEach((cpu, idx) => {
    const prev = lastCpuTimes[idx] || cpu.times;
    const idle = cpu.times.idle - prev.idle;
    const total =
      cpu.times.user -
      prev.user +
      (cpu.times.nice - prev.nice) +
      (cpu.times.sys - prev.sys) +
      (cpu.times.irq - prev.irq) +
      idle;
    idleDiff += Math.max(0, idle);
    totalDiff += Math.max(0, total);
  });
  lastCpuTimes = cpus.map((c) => ({ ...c.times }));
  if (totalDiff <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(((totalDiff - idleDiff) / totalDiff) * 100)));
}

function getTelemetry(): SystemTelemetry {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const cpus = os.cpus();
  const files = listWorkspaceFiles();
  return {
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    cpuModel: cpus[0]?.model || 'Host CPU',
    cpuCores: cpus.length || 1,
    cpuLoadPct: sampleCpuLoadPct(),
    memUsedGB: Number((usedMem / 1024 ** 3).toFixed(2)),
    memTotalGB: Number((totalMem / 1024 ** 3).toFixed(2)),
    memPct: totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0,
    uptimeSeconds: Math.round(os.uptime()),
    nodeVersion: process.version,
    workspaceFiles: files.length,
    timestamp: new Date().toISOString(),
  };
}

function migrateLegacyMemory(raw: MemoryItem): MemoryItem {
  const now = new Date().toISOString();
  const epistemicStatus: EpistemicStatus =
    raw.epistemicStatus && VALID_EPISTEMIC.has(raw.epistemicStatus)
      ? raw.epistemicStatus
      : 'unverified';
  const confidence =
    typeof raw.confidence === 'number' &&
    Number.isFinite(raw.confidence) &&
    raw.confidence >= 0 &&
    raw.confidence <= 1
      ? Number(raw.confidence.toFixed(2))
      : undefined;

  // Backward-compatible migration: never invent confidence scores or fabricated evidence.
  return {
    id: raw.id || `mem_${crypto.randomBytes(5).toString('hex')}`,
    key: String(raw.key || '').trim().slice(0, 80),
    value: String(raw.value || '').trim().slice(0, 500),
    category: ['preference', 'project', 'fact', 'rule'].includes(raw.category)
      ? raw.category
      : 'fact',
    createdAt: raw.createdAt || raw.updatedAt || now,
    updatedAt: raw.updatedAt || now,
    source: raw.source || 'legacy-state',
    epistemicStatus,
    ...(confidence !== undefined ? { confidence } : {}),
    confirmed: typeof raw.confirmed === 'boolean' ? raw.confirmed : false,
    archived: typeof raw.archived === 'boolean' ? raw.archived : false,
  };
}

function createInitialPersistedData(): PersistedData {
  const bootLog = createLogEntry('GENESIS', {
    action: 'MONDAY host initialized',
    target: 'host-core',
    level: 0,
    approvalStatus: 'auto',
    result: 'Four-tier safety boundaries and tamper-evident log chain armed.',
    source: 'host',
  });
  return {
    config: { ...DEFAULT_CONFIG },
    messages: [...INITIAL_MESSAGES],
    memories: INITIAL_MEMORIES.map((m) =>
      migrateLegacyMemory({
        ...m,
        source: 'default-seed',
        epistemicStatus: 'user-reported',
        confirmed: false,
        archived: false,
      })
    ),
    reports: [REFERENCE_VR_REPORT],
    activeReportId: null,
    permissions: structuredClone(DEFAULT_PERMISSIONS),
    approvals: [],
    logs: [bootLog],
    devices: [],
    deviceTokenHashes: {},
    ownerCredentialHash: null,
    sessions: [],
    failedPairAttempts: 0,
    emergencyStopped: false,
    emergencyReason: null,
  };
}

function loadState(): PersistedData {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as Partial<PersistedData>;
      const base = createInitialPersistedData();
      const nowMs = Date.now();
      const rawMemories = Array.isArray(parsed.memories) ? parsed.memories : base.memories;
      const migratedMemories = rawMemories.map(migrateLegacyMemory);

      const rawApprovals = Array.isArray(parsed.approvals) ? parsed.approvals : [];
      const migratedApprovals: PendingApproval[] = rawApprovals.map((a) => {
        if (!a.expiresAt) {
          const baseMs = Date.parse(a.createdAt || '') || nowMs;
          return {
            ...a,
            expiresAt: new Date(baseMs + APPROVAL_TTL_MS).toISOString(),
          };
        }
        return a;
      });

      const rawSessions = Array.isArray(parsed.sessions) ? parsed.sessions : [];
      const liveSessions = rawSessions.filter((s) => {
        if (!s || typeof s.tokenHash !== 'string' || !s.expiresAt) return false;
        const expMs = Date.parse(s.expiresAt) || 0;
        if (s.revoked && expMs < nowMs - 24 * 60 * 60 * 1000) return false;
        if (expMs < nowMs - 24 * 60 * 60 * 1000) return false;
        return true;
      });

      const savedGender: VoiceGender =
        parsed.config?.voiceSettings?.gender === 'male' ? 'male' : 'female';
      return {
        config: {
          ...base.config,
          ...(parsed.config || {}),
          voice: savedGender === 'male' ? 'Charon' : MONDAY_VOICE_IDENTITY.baseGeminiVoice,
          voiceSettings: {
            ...base.config.voiceSettings!,
            ...(parsed.config?.voiceSettings || {}),
            gender: savedGender,
          },
        },
        messages: Array.isArray(parsed.messages) ? parsed.messages : base.messages,
        memories: migratedMemories,
        reports:
          Array.isArray(parsed.reports) && parsed.reports.length > 0
            ? parsed.reports
            : base.reports,
        activeReportId: parsed.activeReportId ?? null,
        permissions: parsed.permissions
          ? {
              ...base.permissions,
              ...parsed.permissions,
              requireUiForLevel2: true,
              folders: Array.isArray(parsed.permissions.folders)
                ? parsed.permissions.folders
                : base.permissions.folders,
            }
          : base.permissions,
        approvals: migratedApprovals,
        // Preserve existing SHA-256 hash chain untouched
        logs: Array.isArray(parsed.logs) && parsed.logs.length > 0 ? parsed.logs : base.logs,
        devices: Array.isArray(parsed.devices) ? parsed.devices : [],
        deviceTokenHashes:
          parsed.deviceTokenHashes && typeof parsed.deviceTokenHashes === 'object'
            ? parsed.deviceTokenHashes
            : {},
        ownerCredentialHash:
          typeof parsed.ownerCredentialHash === 'string' && parsed.ownerCredentialHash
            ? parsed.ownerCredentialHash
            : null,
        sessions: liveSessions,
        failedPairAttempts:
          typeof parsed.failedPairAttempts === 'number' ? parsed.failedPairAttempts : 0,
        emergencyStopped: Boolean(parsed.emergencyStopped),
        emergencyReason: parsed.emergencyReason || null,
      };
    }
  } catch (err) {
    console.error('Failed to read persisted state, starting fresh:', err);
  }
  return createInitialPersistedData();
}

let db: PersistedData = loadState();
let activePairing: { code: string; expiresAt: string } | null = null;
let researchAbort: AbortController | null = null;
let researchTimer: NodeJS.Timeout | null = null;
let researchGen = 0;

let researchState: ResearchProgress = {
  active: false,
  topic: '',
  phase: 'IDLE',
  elapsedSec: 0,
  blocksReady: 0,
  totalBlocks: 12,
  sourcesFound: 0,
  progressPct: 0,
};

function saveState(): void {
  try {
    ensureWorkspaceDirs();
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf-8');
    fs.renameSync(tmp, STATE_FILE);
  } catch (err) {
    console.error('Failed to save state:', err);
  }
}

function getEnvPasscode(): string {
  return (process.env.MONDAY_OWNER_PASSCODE || '').trim();
}

function needsBootstrap(): boolean {
  return !getEnvPasscode() && !db.ownerCredentialHash;
}

function expireStaleApprovals(): boolean {
  const now = Date.now();
  let changed = false;
  for (const apr of db.approvals) {
    if (apr.status === 'pending' && apr.expiresAt) {
      if (Date.parse(apr.expiresAt) <= now) {
        apr.status = 'expired';
        apr.resolvedAt = new Date(now).toISOString();
        apr.resolutionNote = 'Expired automatically before owner confirmation.';
        broadcast({ type: 'approval:updated', payload: apr });
        changed = true;
      }
    }
  }
  if (changed) saveState();
  return changed;
}

function getClientState(includeOwnerSecrets: boolean): MondayAppState {
  expireStaleApprovals();
  const validPairing =
    includeOwnerSecrets &&
    activePairing &&
    new Date(activePairing.expiresAt).getTime() > Date.now()
      ? activePairing
      : null;

  return {
    config: db.config,
    messages: db.messages.slice(-120),
    memories: db.memories,
    reports: db.reports,
    activeReportId: db.activeReportId,
    permissions: db.permissions,
    approvals: db.approvals,
    logs: [...db.logs].reverse().slice(0, 200),
    devices: db.devices,
    pairingCode: validPairing,
    emergencyStopped: db.emergencyStopped,
    emergencyReason: db.emergencyReason,
    telemetry: getTelemetry(),
    research: researchState,
    workspaceFiles: listWorkspaceFiles(),
  };
}

function safeHttpUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      u.hash = '';
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function safeExportHostUrl(req: Request): string {
  const envUrl = process.env.APP_URL;
  if (envUrl) {
    const safe = safeHttpUrl(envUrl);
    if (safe) return safe.replace(/\/$/, '');
  }
  const rawHost = String(req.get('host') || `localhost:${PORT}`).trim();
  const hostValid = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost);
  const proto = req.protocol === 'https' ? 'https' : 'http';
  return hostValid ? `${proto}://${rawHost}` : `http://localhost:${PORT}`;
}

function deriveSource(
  session: StoredSessionRecord | undefined,
  voiceHint = false
): 'desktop' | 'android' | 'voice-desktop' | 'voice-android' {
  const isDevice = session?.role === 'device';
  if (isDevice) return voiceHint ? 'voice-android' : 'android';
  return voiceHint ? 'voice-desktop' : 'desktop';
}

function isOriginAllowed(origin: string | undefined, req: Request): boolean {
  if (!origin) return true; // Non-browser / native Android / curl
  try {
    const originUrl = new URL(origin);
    const reqHost = req.get('host');
    if (reqHost && originUrl.host === reqHost) return true;
    const envUrl = process.env.APP_URL;
    if (envUrl) {
      const appUrl = new URL(envUrl);
      if (originUrl.origin === appUrl.origin) return true;
    }
    if (
      (originUrl.hostname === 'localhost' || originUrl.hostname === '127.0.0.1') &&
      (originUrl.port === String(PORT) || !originUrl.port)
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// Express & Security Middleware
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');

  if (
    req.path.startsWith('/api/') &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
    !isOriginAllowed(req.get('origin'), req)
  ) {
    res.status(403).json({ error: 'Cross-origin request denied.' });
    return;
  }
  next();
});

// Rate Limiters (zero-cost in-memory sliding window)
const loginLimiter = new RateLimiter(5, 15 * 60 * 1000);
const pairRedeemLimiter = new RateLimiter(5, 10 * 60 * 1000);
const chatLimiter = new RateLimiter(30, 60 * 1000);
const ttsLimiter = new RateLimiter(30, 60 * 1000);
const researchLimiter = new RateLimiter(6, 10 * 60 * 1000);

function getClientIp(req: Request): string {
  return String(req.ip || req.socket.remoteAddress || 'unknown');
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req.get('authorization'));
  const session = findValidSession(token, db.sessions);
  if (!session) {
    res.status(401).json({ error: 'Authentication required. Please sign in or pair this device.' });
    return;
  }
  session.lastSeen = new Date().toISOString();
  req.authSession = session;
  next();
}

function requireOwner(req: AuthedRequest, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (req.authSession?.role !== 'owner') {
      res.status(403).json({ error: 'Owner session required for this action.' });
      return;
    }
    next();
  });
}

// WebSocket Setup with First-Frame Authentication
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 32 * 1024 });

interface SocketSessionMeta {
  sessionId: string;
  role: 'owner' | 'device';
  deviceId: string | null;
}

const socketSessions = new Map<WebSocket, SocketSessionMeta>();

function isSessionCurrentlyValid(sessionId: string): StoredSessionRecord | null {
  const now = Date.now();
  const s = db.sessions.find((item) => item.id === sessionId);
  if (!s || s.revoked || Date.parse(s.expiresAt) <= now) return null;
  return s;
}

function broadcast(event: WsEvent, opts?: { ownerOnly?: boolean }): void {
  const raw = JSON.stringify(event);
  for (const [ws, meta] of socketSessions.entries()) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    const valid = isSessionCurrentlyValid(meta.sessionId);
    if (!valid) {
      ws.send(JSON.stringify({ type: 'auth:revoked', payload: 'Session expired or revoked.' } satisfies WsEvent));
      ws.close(1008, 'Session expired or revoked');
      socketSessions.delete(ws);
      continue;
    }
    if (opts?.ownerOnly && valid.role !== 'owner') {
      continue;
    }
    ws.send(raw);
  }
}

function closeSocketsForSession(predicate: (meta: SocketSessionMeta) => boolean, reason: string): void {
  for (const [ws, meta] of socketSessions.entries()) {
    if (predicate(meta)) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'auth:revoked', payload: reason } satisfies WsEvent));
        ws.close(1008, reason);
      }
      socketSessions.delete(ws);
    }
  }
}

function appendLog(
  fields: Omit<ActivityLogEntry, 'id' | 'timestamp' | 'prevHash' | 'hash'>
): ActivityLogEntry {
  const last = db.logs[db.logs.length - 1];
  const prevHash = last ? last.hash : 'GENESIS';
  const entry = createLogEntry(prevHash, fields);
  db.logs.push(entry);
  if (db.logs.length > 500) {
    db.logs = db.logs.slice(-500);
  }
  saveState();
  broadcast({ type: 'log:appended', payload: entry });
  return entry;
}

function appendMessage(msg: Omit<ChatMessage, 'id' | 'timestamp'>): ChatMessage {
  const full: ChatMessage = {
    ...msg,
    id: `msg_${crypto.randomBytes(6).toString('hex')}`,
    timestamp: new Date().toISOString(),
  };
  db.messages.push(full);
  if (db.messages.length > 200) {
    db.messages = db.messages.slice(-200);
  }
  saveState();
  broadcast({ type: 'message:added', payload: full });
  return full;
}

function createApproval(
  input: Omit<PendingApproval, 'id' | 'status' | 'createdAt' | 'expiresAt' | 'level'>
): PendingApproval {
  const now = Date.now();
  const approval: PendingApproval = {
    ...input,
    id: `apr_${crypto.randomBytes(5).toString('hex')}`,
    level: 2,
    status: 'pending',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + APPROVAL_TTL_MS).toISOString(),
  };
  db.approvals.unshift(approval);
  saveState();
  broadcast({ type: 'approval:created', payload: approval });
  appendLog({
    action: `Approval requested: ${approval.action}`,
    target: approval.target,
    level: 2,
    approvalStatus: 'pending',
    result: 'Awaiting explicit owner UI confirmation (15m TTL; voice alone rejected).',
    source: approval.initiatedBy,
  });
  return approval;
}

wss.on('connection', (ws, req) => {
  let authed = false;
  let boundMeta: SocketSessionMeta | null = null;

  const activateSession = (session: StoredSessionRecord) => {
    if (authed) return;
    authed = true;
    clearTimeout(authTimeout);
    session.lastSeen = new Date().toISOString();
    boundMeta = {
      sessionId: session.id,
      role: session.role,
      deviceId: session.deviceId,
    };
    socketSessions.set(ws, boundMeta);

    if (session.deviceId) {
      const dev = db.devices.find((d) => d.id === session.deviceId && d.status !== 'revoked');
      if (dev) {
        dev.status = 'online';
        dev.lastSeen = new Date().toISOString();
        broadcast({ type: 'device:updated', payload: db.devices });
      }
    }

    ws.send(JSON.stringify({ type: 'auth:ok', payload: toPublicSession(session) } satisfies WsEvent));
    ws.send(
      JSON.stringify({
        type: 'state:init',
        payload: getClientState(session.role === 'owner'),
      } satisfies WsEvent)
    );
  };

  const authTimeout = setTimeout(() => {
    if (!authed && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'auth:error', payload: 'Authentication timeout.' } satisfies WsEvent));
      ws.close(1008, 'Authentication timeout');
    }
  }, 8000);

  // Support optional Bearer header on upgrade for native clients
  const headerToken = extractBearerToken(req.headers.authorization);
  if (headerToken) {
    const headerSession = findValidSession(headerToken, db.sessions);
    if (headerSession) {
      activateSession(headerSession);
    }
  }

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString()) as { type?: string; token?: string };
      if (!authed) {
        if (msg.type === 'auth' && typeof msg.token === 'string') {
          const valid = findValidSession(msg.token, db.sessions);
          if (!valid) {
            ws.send(JSON.stringify({ type: 'auth:error', payload: 'Invalid or expired session token.' } satisfies WsEvent));
            ws.close(1008, 'Invalid session token');
            return;
          }
          activateSession(valid);
          return;
        }
        ws.send(JSON.stringify({ type: 'auth:error', payload: 'First frame must authenticate.' } satisfies WsEvent));
        ws.close(1008, 'Unauthenticated');
        return;
      }

      // Re-check session validity on incoming authenticated frames
      if (boundMeta && !isSessionCurrentlyValid(boundMeta.sessionId)) {
        ws.send(JSON.stringify({ type: 'auth:revoked', payload: 'Session expired or revoked.' } satisfies WsEvent));
        ws.close(1008, 'Session expired or revoked');
        socketSessions.delete(ws);
        return;
      }

      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
      }
    } catch {
      // ignore malformed frames
    }
  });

  ws.on('close', () => {
    clearTimeout(authTimeout);
    socketSessions.delete(ws);
    if (boundMeta?.deviceId) {
      const stillConnected = Array.from(socketSessions.values()).some(
        (m) => m.deviceId === boundMeta!.deviceId
      );
      if (!stillConnected) {
        const dev = db.devices.find((d) => d.id === boundMeta!.deviceId && d.status === 'online');
        if (dev) {
          dev.status = 'offline';
          dev.lastSeen = new Date().toISOString();
          broadcast({ type: 'device:updated', payload: db.devices });
        }
      }
    }
  });
});

// Periodically push live telemetry & expire stale approvals to authenticated clients
setInterval(() => {
  expireStaleApprovals();
  if (socketSessions.size > 0) {
    broadcast({ type: 'telemetry:update', payload: getTelemetry() });
  }
}, 5000);

function buildMondaySystemInstruction(ownerName: string, memories: MemoryItem[]): string {
  const activeMemories = memories
    .filter((m) => !m.archived)
    .slice(0, 18)
    .map((m) => {
      const status = m.epistemicStatus || 'unverified';
      const conf = typeof m.confidence === 'number' ? `, conf=${m.confidence.toFixed(2)}` : '';
      const confFlag = m.confirmed ? ', owner-confirmed' : '';
      return `- ${m.key} (${m.category}, ${status}${conf}${confFlag}): ${m.value}`;
    })
    .join('\n');

  const langPref = db.config.voiceSettings?.languagePreference || 'auto';
  const langGuidance =
    langPref === 'bn-BD'
      ? 'Language preference: Bangla (বাংলা). Reply naturally in conversational Bangla with authentic rhythm while keeping common technical English words accurate.'
      : langPref === 'en-US'
      ? 'Language preference: English. Reply naturally in fluent conversational English unless the owner explicitly writes in Bangla.'
      : 'Language capability: You communicate fluently and naturally in English, Bangla (বাংলা), and mixed Bangla-English conversations. Match the language or natural mix the owner uses, keeping English technical terms and names accurate inside Bangla sentences.';

  const genderPref: VoiceGender = db.config.voiceSettings?.gender === 'male' ? 'male' : 'female';
  const voiceIdentityLine =
    genderPref === 'male'
      ? `You are MONDAY, an original personal AI assistant with a calm, warm, reassuring, grounded, confident masculine voice identity.`
      : `You are MONDAY, an original personal AI assistant with a calm, warm, soothing, confident, elegant feminine voice identity.`;

  return [
    voiceIdentityLine,
    `Your owner is ${ownerName}. Address them naturally by name when helpful, without overusing it.`,
    `Personality: poised, gentle yet strong, articulate, slightly dry-witted when the moment fits (like a loyal engineering partner working late), empathetic without melodrama, and willing to challenge flawed assumptions instead of blindly flattering.`,
    `Speech & delivery: Write for natural spoken conversation—smooth phrasing, natural pauses, crisp sentence endings, 2 to 4 sentences unless asked for deep detail. Avoid robotic filler like "As an AI assistant", excessive bullet clutter, or overly cheerful clichés.`,
    langGuidance,
    `Epistemic discipline: Treat unverified or user-reported memories carefully. Never invent statistics, citations, or confidence scores.`,
    `Safety boundaries are non-negotiable:`,
    `- Level 0 (Observe): Read host telemetry and authorized folders.`,
    `- Level 1 (Routine): Notes in approved workspace folder, searching authorized files.`,
    `- Level 2 (Confirm): Deleting/overwriting files, running non-allowlisted commands, external sending, settings changes require explicit UI confirmation by the owner. Voice alone NEVER authorizes Level 2 actions.`,
    `- Level 3 (Prohibited): Never disable antivirus/firewall, never extract passwords/keys/tokens, never secretly record, never self-elevate or modify safety rules.`,
    `If asked about something outside your authorized computer control (like directly clicking arbitrary OS apps in this web-host runtime), state honestly what is executed in this host sandbox vs. queued for approval.`,
    activeMemories ? `\nShared long-term memory (archived entries excluded):\n${activeMemories}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function getFolderAccess(folderName: string): 'none' | 'read' | 'read-write' {
  const match = db.permissions.folders.find((f) => f.relativePath === folderName);
  return match ? match.access : 'none';
}

// ---------- Auth Endpoints ----------

function isPasscodeRequired(): boolean {
  return process.env.MONDAY_REQUIRE_PASSCODE === 'true';
}

app.get('/api/auth/status', (req: AuthedRequest, res) => {
  const token = extractBearerToken(req.get('authorization'));
  const session = findValidSession(token, db.sessions);
  const passcodeRequired = isPasscodeRequired();
  const payload: AuthStatusResponse = {
    needsBootstrap: passcodeRequired ? needsBootstrap() : false,
    authenticated: Boolean(session),
    usingEnvPasscode: passcodeRequired ? Boolean(getEnvPasscode()) : false,
    session: session ? toPublicSession(session) : null,
  };
  res.json(payload);
});

app.post('/api/auth/open', (_req, res) => {
  if (isPasscodeRequired()) {
    res.status(403).json({ error: 'Owner passcode login is enabled on this host.' });
    return;
  }
  const { token, record } = issueSession('owner', 'Host Browser');
  db.sessions.push(record);
  saveState();
  res.json({ token, session: toPublicSession(record) });
});

app.post('/api/auth/bootstrap', (req, res) => {
  if (!needsBootstrap()) {
    res.status(409).json({ error: 'Owner passcode is already configured.' });
    return;
  }
  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
  if (passcode.length < 8) {
    res.status(400).json({ error: 'Choose an owner passcode of at least 8 characters.' });
    return;
  }
  db.ownerCredentialHash = hashPassword(passcode);
  const { token, record } = issueSession('owner', 'Host Browser');
  db.sessions.push(record);
  saveState();
  appendLog({
    action: 'Owner passcode claimed on first run',
    target: 'host-auth',
    level: 2,
    approvalStatus: 'approved',
    result: 'Stored scrypt credential hash and issued initial owner session.',
    source: 'desktop',
  });
  res.status(201).json({ token, session: toPublicSession(record) });
});

app.post('/api/auth/login', (req, res) => {
  const ip = getClientIp(req);
  const limit = loginLimiter.allow(`login:${ip}`);
  if (!limit.allowed) {
    res.status(429).json({
      error: `Too many sign-in attempts. Wait ${limit.retryAfterSec}s before trying again.`,
    });
    return;
  }

  if (needsBootstrap()) {
    res.status(409).json({ error: 'No owner passcode set yet. Complete first-run setup.' });
    return;
  }

  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
  const envPasscode = getEnvPasscode();
  const valid = envPasscode
    ? verifyEnvPasscode(passcode, envPasscode)
    : db.ownerCredentialHash
    ? verifyPassword(passcode, db.ownerCredentialHash)
    : false;

  if (!valid) {
    appendLog({
      action: 'Failed owner sign-in attempt',
      target: 'host-auth',
      level: 2,
      approvalStatus: 'denied',
      result: `Rejected invalid passcode from ${ip}.`,
      source: 'auth',
    });
    res.status(401).json({ error: 'Invalid owner passcode.' });
    return;
  }

  loginLimiter.clear(`login:${ip}`);
  const { token, record } = issueSession('owner', 'Host Browser');
  db.sessions.push(record);
  saveState();
  appendLog({
    action: 'Owner signed in',
    target: record.id,
    level: 0,
    approvalStatus: 'approved',
    result: 'Issued 12-hour owner session token.',
    source: 'desktop',
  });
  res.json({ token, session: toPublicSession(record) });
});

app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
  const session = req.authSession!;
  session.revoked = true;
  closeSocketsForSession((m) => m.sessionId === session.id, 'Signed out.');
  saveState();
  appendLog({
    action: 'Session signed out',
    target: session.id,
    level: 0,
    approvalStatus: 'auto',
    result: 'Session revoked and WebSocket closed.',
    source: deriveSource(session),
  });
  res.json({ ok: true });
});

app.post('/api/auth/renew', requireAuth, (req: AuthedRequest, res) => {
  const old = req.authSession!;
  const { token, record } = issueSession(old.role, old.deviceName, old.deviceId);
  old.revoked = true;
  db.sessions.push(record);
  saveState();
  // Silently retire old sockets so the client does not receive auth:revoked before the HTTP response returns the new token.
  for (const [ws, meta] of socketSessions.entries()) {
    if (meta.sessionId === old.id) {
      socketSessions.delete(ws);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(4000, 'Session rotated');
      }
    }
  }
  res.json({ token, session: toPublicSession(record) });
});

// ---------- Protected REST API Routes ----------

app.get('/api/state', requireAuth, (req: AuthedRequest, res) => {
  res.json(getClientState(req.authSession?.role === 'owner'));
});

app.get('/api/commands/allowed', requireAuth, (_req, res) => {
  res.json({ commands: getAllowedCommandList() });
});

app.post('/api/config', requireOwner, (req: AuthedRequest, res) => {
  const body = req.body as Partial<MondayConfig>;
  const nextOwner = typeof body.ownerName === 'string' ? body.ownerName.trim().slice(0, 40) : undefined;
  const allowedVoices: AssistantVoice[] = ['Kore', 'Zephyr', 'Charon', 'Fenrir', 'Puck'];
  const nextVoice = body.voice && allowedVoices.includes(body.voice) ? body.voice : undefined;

  if (nextOwner) db.config.ownerName = nextOwner;
  if (nextVoice) db.config.voice = nextVoice;
  if (typeof body.ttsEnabled === 'boolean') db.config.ttsEnabled = body.ttsEnabled;
  if (typeof body.autoSpeak === 'boolean') db.config.autoSpeak = body.autoSpeak;
  if (typeof body.personalityNote === 'string') {
    db.config.personalityNote = body.personalityNote.trim().slice(0, 400);
  }

  if (body.voiceSettings && typeof body.voiceSettings === 'object') {
    const cur: VoiceSettings = db.config.voiceSettings || { ...DEFAULT_CONFIG.voiceSettings! };
    const patch = body.voiceSettings as Partial<VoiceSettings>;
    const allowedLangs: LanguagePreference[] = ['auto', 'en-US', 'bn-BD', 'mixed'];
    const nextGender: VoiceGender =
      patch.gender === 'male' || patch.gender === 'female'
        ? patch.gender
        : cur.gender === 'male'
        ? 'male'
        : 'female';
    db.config.voice = nextGender === 'male' ? 'Charon' : 'Kore';
    db.config.voiceSettings = {
      speed:
        typeof patch.speed === 'number' && Number.isFinite(patch.speed)
          ? Number(Math.max(0.75, Math.min(1.35, patch.speed)).toFixed(2))
          : cur.speed,
      volume:
        typeof patch.volume === 'number' && Number.isFinite(patch.volume)
          ? Number(Math.max(0, Math.min(1, patch.volume)).toFixed(2))
          : cur.volume,
      languagePreference:
        patch.languagePreference && allowedLangs.includes(patch.languagePreference)
          ? patch.languagePreference
          : cur.languagePreference,
      gender: nextGender,
      wakeWordEnabled:
        typeof patch.wakeWordEnabled === 'boolean' ? patch.wakeWordEnabled : cur.wakeWordEnabled,
      allowInterrupt:
        typeof patch.allowInterrupt === 'boolean' ? patch.allowInterrupt : cur.allowInterrupt,
      listeningMode:
        patch.listeningMode === 'wake-word' || patch.listeningMode === 'push-to-talk'
          ? patch.listeningMode
          : cur.listeningMode,
      preferredMicId:
        typeof patch.preferredMicId === 'string' ? patch.preferredMicId.slice(0, 128) : cur.preferredMicId,
      preferredSpeakerId:
        typeof patch.preferredSpeakerId === 'string'
          ? patch.preferredSpeakerId.slice(0, 128)
          : cur.preferredSpeakerId,
    };
  }

  saveState();
  broadcast({ type: 'config:updated', payload: db.config });
  appendLog({
    action: 'Configuration updated',
    target: 'host-config',
    level: 1,
    approvalStatus: 'auto',
    result: `Owner=${db.config.ownerName}, TTS=${db.config.ttsEnabled}, Gender=${db.config.voiceSettings?.gender || 'female'}, Voice=${db.config.voice}, Lang=${db.config.voiceSettings?.languagePreference || 'auto'}, Speed=${db.config.voiceSettings?.speed ?? 1}`,
    source: deriveSource(req.authSession),
  });
  res.json({ config: db.config });
});

app.post('/api/permissions', requireOwner, (req: AuthedRequest, res) => {
  const body = req.body as Partial<PermissionSettings>;
  if (typeof body.computerControlEnabled === 'boolean') {
    db.permissions.computerControlEnabled = body.computerControlEnabled;
  }
  if (typeof body.internetAccessEnabled === 'boolean') {
    db.permissions.internetAccessEnabled = body.internetAccessEnabled;
  }
  if (typeof body.microphoneEnabled === 'boolean') {
    db.permissions.microphoneEnabled = body.microphoneEnabled;
  }
  if (typeof body.allowRoutineFileWrites === 'boolean') {
    db.permissions.allowRoutineFileWrites = body.allowRoutineFileWrites;
  }
  if (Array.isArray(body.folders)) {
    db.permissions.folders = body.folders.map((f) => {
      if (f.id === 'folder_credentials') {
        return { ...f, access: 'none', protected: true };
      }
      const validAccess: 'none' | 'read' | 'read-write' =
        f.access === 'read-write' || f.access === 'read' || f.access === 'none'
          ? f.access
          : 'read';
      return { ...f, access: validAccess };
    });
  }
  db.permissions.requireUiForLevel2 = true;

  saveState();
  broadcast({ type: 'permissions:updated', payload: db.permissions });
  appendLog({
    action: 'Permission matrix updated',
    target: 'safety-policy',
    level: 2,
    approvalStatus: 'approved',
    result: `Control=${db.permissions.computerControlEnabled}, Net=${db.permissions.internetAccessEnabled}, Mic=${db.permissions.microphoneEnabled}`,
    source: deriveSource(req.authSession),
  });
  res.json({ permissions: db.permissions });
});

app.post('/api/emergency-stop', requireAuth, (req: AuthedRequest, res) => {
  const session = req.authSession!;
  const actor = session.role === 'owner' ? 'owner' : `device:${session.deviceId || 'unknown'}`;
  const reason =
    typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim().slice(0, 200)
      : `Emergency stop activated by ${actor}`;

  db.emergencyStopped = true;
  db.emergencyReason = reason;
  db.permissions.computerControlEnabled = false;

  // Bump research generation so any in-flight upstream AI result is discarded
  researchGen += 1;
  if (researchAbort) {
    researchAbort.abort();
    researchAbort = null;
  }
  if (researchTimer) {
    clearInterval(researchTimer);
    researchTimer = null;
  }
  if (researchState.active) {
    researchState = {
      ...researchState,
      active: false,
      phase: 'ABORTED BY EMERGENCY STOP',
    };
    broadcast({ type: 'research:progress', payload: researchState });
  }

  for (const apr of db.approvals) {
    if (apr.status === 'pending') {
      apr.status = 'cancelled';
      apr.resolvedAt = new Date().toISOString();
      apr.resolvedBySessionId = session.id;
      apr.resolutionNote = 'Cancelled by emergency stop.';
      broadcast({ type: 'approval:updated', payload: apr });
    }
  }

  saveState();
  broadcast({ type: 'permissions:updated', payload: db.permissions });
  broadcast({
    type: 'emergency:state',
    payload: { emergencyStopped: true, emergencyReason: reason },
  });
  appendLog({
    action: 'EMERGENCY STOP ACTIVATED',
    target: 'all-automation',
    level: 0,
    approvalStatus: 'stopped',
    result: 'Halted speech, research commit path, pending approvals, and computer control.',
    source: deriveSource(session),
  });
  res.json({ ok: true, emergencyStopped: true, emergencyReason: reason });
});

app.post('/api/emergency-resume', requireOwner, (req: AuthedRequest, res) => {
  db.emergencyStopped = false;
  db.emergencyReason = null;
  saveState();
  broadcast({
    type: 'emergency:state',
    payload: { emergencyStopped: false, emergencyReason: null },
  });
  appendLog({
    action: 'System resumed by owner',
    target: 'host-core',
    level: 1,
    approvalStatus: 'approved',
    result: 'Emergency stop cleared. Computer control remains disabled until explicitly re-enabled.',
    source: deriveSource(req.authSession),
  });
  res.json({ ok: true, emergencyStopped: false });
});

app.post('/api/report/active', requireAuth, (req, res) => {
  const reportId = req.body?.reportId === null ? null : String(req.body?.reportId || '');
  if (reportId !== null && !db.reports.some((r) => r.id === reportId)) {
    res.status(404).json({ error: 'Report not found.' });
    return;
  }
  db.activeReportId = reportId;
  saveState();
  broadcast({ type: 'report:active', payload: reportId });
  res.json({ activeReportId: reportId });
});

// Memory CRUD with search, epistemic status, manual confidence, confirm & archive
app.get('/api/memories', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const includeArchived = req.query.includeArchived === 'true';
  const filtered = db.memories.filter((m) => {
    if (!includeArchived && m.archived) return false;
    if (!q) return true;
    return (
      m.key.toLowerCase().includes(q) ||
      m.value.toLowerCase().includes(q) ||
      (m.source || '').toLowerCase().includes(q) ||
      (m.epistemicStatus || '').toLowerCase().includes(q)
    );
  });
  res.json({ memories: filtered });
});

function parseOptionalConfidence(raw: unknown): { ok: true; value: number | undefined } | { ok: false } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: undefined };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) return { ok: false };
  return { ok: true, value: Number(n.toFixed(2)) };
}

app.post('/api/memories', requireAuth, (req: AuthedRequest, res) => {
  const key = String(req.body?.key || '').trim().slice(0, 80);
  const value = String(req.body?.value || '').trim().slice(0, 500);
  const category = ['preference', 'project', 'fact', 'rule'].includes(req.body?.category)
    ? (req.body.category as MemoryItem['category'])
    : 'fact';
  const epistemicStatus: EpistemicStatus = VALID_EPISTEMIC.has(req.body?.epistemicStatus)
    ? req.body.epistemicStatus
    : 'user-reported';
  const confCheck = parseOptionalConfidence(req.body?.confidence);
  if (!confCheck.ok) {
    res.status(400).json({ error: 'Confidence must be a number between 0.0 and 1.0 (or left blank).' });
    return;
  }
  const sourceLabel = String(req.body?.source || '').trim().slice(0, 60) || deriveSource(req.authSession);
  const confirmed = req.authSession?.role === 'owner' && Boolean(req.body?.confirmed);

  if (!key || !value) {
    res.status(400).json({ error: 'Key and value are required.' });
    return;
  }

  const now = new Date().toISOString();
  // Deduplicate by case-insensitive key or exact matching value
  const existing = db.memories.find(
    (m) =>
      !m.archived &&
      (m.key.toLowerCase() === key.toLowerCase() || m.value.toLowerCase() === value.toLowerCase())
  );
  if (existing) {
    existing.key = key;
    existing.value = value;
    existing.category = category;
    existing.epistemicStatus = epistemicStatus;
    existing.source = sourceLabel;
    existing.updatedAt = now;
    if (confCheck.value !== undefined) existing.confidence = confCheck.value;
    else if (req.body?.confidence === null || req.body?.confidence === '') delete existing.confidence;
    if (req.authSession?.role === 'owner' && typeof req.body?.confirmed === 'boolean') {
      existing.confirmed = req.body.confirmed;
    }
  } else {
    db.memories.unshift({
      id: `mem_${crypto.randomBytes(5).toString('hex')}`,
      key,
      value,
      category,
      createdAt: now,
      updatedAt: now,
      source: sourceLabel,
      epistemicStatus,
      ...(confCheck.value !== undefined ? { confidence: confCheck.value } : {}),
      confirmed,
      archived: false,
    });
  }
  saveState();
  broadcast({ type: 'memory:updated', payload: db.memories });
  appendLog({
    action: 'Memory updated',
    target: key,
    level: 1,
    approvalStatus: 'auto',
    result: existing ? 'Deduplicated & updated memory record.' : 'Stored new memory record.',
    source: deriveSource(req.authSession),
  });
  res.json({ memories: db.memories, deduplicated: Boolean(existing) });
});

app.patch('/api/memories/:id', requireAuth, (req: AuthedRequest, res) => {
  const mem = db.memories.find((m) => m.id === req.params.id);
  if (!mem) {
    res.status(404).json({ error: 'Memory entry not found.' });
    return;
  }
  if (typeof req.body?.key === 'string' && req.body.key.trim()) {
    mem.key = req.body.key.trim().slice(0, 80);
  }
  if (typeof req.body?.value === 'string' && req.body.value.trim()) {
    mem.value = req.body.value.trim().slice(0, 500);
  }
  if (['preference', 'project', 'fact', 'rule'].includes(req.body?.category)) {
    mem.category = req.body.category as MemoryItem['category'];
  }
  if (VALID_EPISTEMIC.has(req.body?.epistemicStatus)) {
    mem.epistemicStatus = req.body.epistemicStatus as EpistemicStatus;
  }
  if (typeof req.body?.source === 'string') {
    mem.source = req.body.source.trim().slice(0, 60) || mem.source;
  }
  if ('confidence' in (req.body || {})) {
    const confCheck = parseOptionalConfidence(req.body.confidence);
    if (!confCheck.ok) {
      res.status(400).json({ error: 'Confidence must be between 0.0 and 1.0 (or blank).' });
      return;
    }
    if (confCheck.value === undefined) delete mem.confidence;
    else mem.confidence = confCheck.value;
  }
  if (typeof req.body?.confirmed === 'boolean') {
    if (req.authSession?.role !== 'owner' && req.body.confirmed) {
      res.status(403).json({ error: 'Only the owner session can confirm memory entries.' });
      return;
    }
    mem.confirmed = req.body.confirmed;
  }
  if (typeof req.body?.archived === 'boolean') {
    mem.archived = req.body.archived;
  }
  mem.updatedAt = new Date().toISOString();
  saveState();
  broadcast({ type: 'memory:updated', payload: db.memories });
  res.json({ memory: mem, memories: db.memories });
});

app.delete('/api/memories/:id', requireAuth, (req: AuthedRequest, res) => {
  const before = db.memories.length;
  db.memories = db.memories.filter((m) => m.id !== req.params.id);
  if (db.memories.length !== before) {
    saveState();
    broadcast({ type: 'memory:updated', payload: db.memories });
    appendLog({
      action: 'Memory deleted',
      target: req.params.id,
      level: 1,
      approvalStatus: 'auto',
      result: 'Removed memory record.',
      source: deriveSource(req.authSession),
    });
  }
  res.json({ memories: db.memories });
});

app.delete('/api/messages', requireOwner, (_req, res) => {
  db.messages = [
    {
      id: `msg_${crypto.randomBytes(5).toString('hex')}`,
      role: 'assistant',
      content: `History cleared, ${db.config.ownerName}. Fresh slate — long-term memory and audit logs remain intact.`,
      source: 'desktop',
      timestamp: new Date().toISOString(),
      permissionLevel: 0,
    },
  ];
  saveState();
  for (const [ws, meta] of socketSessions.entries()) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'state:init',
          payload: getClientState(meta.role === 'owner'),
        } satisfies WsEvent)
      );
    }
  }
  res.json({ ok: true, messages: db.messages });
});

// Safe workspace files (Level 0 observe, Level 1 create note, Level 2 delete/overwrite)
app.get('/api/files', requireAuth, (_req, res) => {
  res.json({ files: listWorkspaceFiles() });
});

app.get('/api/files/read', requireAuth, (req: AuthedRequest, res) => {
  const rel = String(req.query.path || '');
  const resolved = resolveConfinedPath(WORKSPACE_DIR, rel);
  if (!resolved) {
    appendLog({
      action: 'Blocked path traversal read attempt',
      target: rel || '(empty)',
      level: 3,
      approvalStatus: 'blocked',
      result: 'Path escaped approved workspace boundary or violated symlink/extension guard.',
      source: deriveSource(req.authSession),
    });
    res.status(403).json({ error: 'Access denied: path is outside authorized directories.' });
    return;
  }
  const folder = rel.replace(/\\/g, '/').split('/')[0];
  if (getFolderAccess(folder) === 'none') {
    res.status(403).json({ error: `Folder '${folder}' is locked by permission policy.` });
    return;
  }
  if (!fs.existsSync(resolved)) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  const content = fs.readFileSync(resolved, 'utf-8').slice(0, 64000);
  appendLog({
    action: 'Read authorized file',
    target: rel,
    level: 0,
    approvalStatus: 'auto',
    result: `Read ${content.length} chars.`,
    source: deriveSource(req.authSession),
  });
  res.json({ path: rel, content });
});

app.post('/api/files/note', requireAuth, (req: AuthedRequest, res) => {
  if (db.emergencyStopped) {
    res.status(423).json({ error: 'Emergency stop is active. Resume system first.' });
    return;
  }
  if (!db.permissions.computerControlEnabled || !db.permissions.allowRoutineFileWrites) {
    res.status(403).json({ error: 'Routine file writes are disabled in Permissions.' });
    return;
  }
  if (getFolderAccess('notes') !== 'read-write') {
    res.status(403).json({ error: 'Working Notes folder does not have write permission.' });
    return;
  }

  const rawName = String(req.body?.filename || '').trim().replace(/[^a-zA-Z0-9._-]/g, '_');
  const candidateName = rawName.includes('.') ? rawName : `${rawName || 'note'}.txt`;
  if (!isAllowedNoteExtension(candidateName)) {
    res.status(400).json({
      error: 'Disallowed file extension. Allowed note formats: .txt, .md, .json, .csv.',
    });
    return;
  }

  const content = String(req.body?.content || '').slice(0, 32000);
  const resolved = resolveConfinedPath(NOTES_DIR, candidateName);
  if (!resolved) {
    res.status(403).json({ error: 'Invalid filename or forbidden target.' });
    return;
  }

  const source = deriveSource(req.authSession);
  if (fs.existsSync(resolved)) {
    const approval = createApproval({
      action: `Overwrite existing note "${candidateName}"`,
      target: `notes/${candidateName}`,
      consequences: 'Replaces current file contents (a backup copy will be stored automatically before writing).',
      requiresAdmin: false,
      initiatedBy: source,
      requestedByDeviceId: req.authSession?.deviceId || undefined,
      kind: 'file_overwrite',
      payload: { filename: candidateName, content },
    });
    res.status(202).json({ requiresApproval: true, approval });
    return;
  }

  fs.writeFileSync(resolved, content, 'utf-8');
  const files = listWorkspaceFiles();
  broadcast({ type: 'files:updated', payload: files });
  appendLog({
    action: 'Created note in approved folder',
    target: `notes/${candidateName}`,
    level: 1,
    approvalStatus: 'auto',
    result: `Wrote ${content.length} bytes.`,
    source,
  });
  res.json({ ok: true, path: `notes/${candidateName}`, files });
});

app.post('/api/files/delete-request', requireAuth, (req: AuthedRequest, res) => {
  const rel = String(req.body?.path || '');
  const resolved = resolveConfinedPath(WORKSPACE_DIR, rel);
  if (!resolved || !fs.existsSync(resolved)) {
    res.status(400).json({ error: 'File does not exist inside authorized workspace.' });
    return;
  }
  const approval = createApproval({
    action: `Delete file "${path.basename(resolved)}"`,
    target: rel,
    consequences: 'Removes the file from the active folder. A backup copy will be archived in .backups/ first.',
    requiresAdmin: false,
    initiatedBy: deriveSource(req.authSession),
    requestedByDeviceId: req.authSession?.deviceId || undefined,
    kind: 'file_delete',
    payload: { relativePath: rel },
  });
  res.status(202).json({ requiresApproval: true, approval });
});

// Safe Command Execution Layer
app.post('/api/commands/run', requireAuth, async (req: AuthedRequest, res) => {
  const command = String(req.body?.command || '').trim();
  const source = deriveSource(req.authSession);

  if (db.emergencyStopped) {
    res.status(423).json({ error: 'Emergency stop is active. Command execution halted.' });
    return;
  }
  if (!db.permissions.computerControlEnabled) {
    res.status(403).json({ error: 'Computer control is disabled in Permissions.' });
    return;
  }
  if (!command) {
    res.status(400).json({ error: 'Enter a command to evaluate.' });
    return;
  }

  const check = classifyCommand(command);
  if (check.level === 3) {
    appendLog({
      action: 'Blocked Level 3 command',
      target: command,
      level: 3,
      approvalStatus: 'blocked',
      result: check.reason,
      source,
    });
    res.status(403).json({ blocked: true, level: 3, reason: check.reason });
    return;
  }

  if (check.level === 2) {
    const approval = createApproval({
      action: 'Run non-allowlisted command',
      target: command,
      commandPreview: command,
      consequences: check.requiresAdmin
        ? 'Requests administrator privileges. Host sandbox will review and block unallowlisted execution.'
        : 'Outside the read-only allowlist. Requires explicit owner UI review; arbitrary shell execution remains disabled.',
      requiresAdmin: check.requiresAdmin,
      initiatedBy: source,
      requestedByDeviceId: req.authSession?.deviceId || undefined,
      kind: 'command',
      payload: { command },
    });
    res.status(202).json({ requiresApproval: true, level: 2, approval, reason: check.reason });
    return;
  }

  const execResult = await executeSafeCommand(check.normalized);
  appendLog({
    action: `Ran allowlisted command: ${check.normalized}`,
    target: 'host-sandbox',
    level: 0,
    approvalStatus: 'auto',
    result: execResult.ok ? 'Completed cleanly (5s timeout enforced).' : 'Execution failed.',
    error: execResult.ok ? undefined : execResult.output,
    source,
  });
  res.json({ ok: execResult.ok, level: 0, command: check.normalized, output: execResult.output });
});

// Explicit Owner UI Confirmation Handler for Level 2 Approvals
app.post('/api/approvals/:id/decide', requireOwner, async (req: AuthedRequest, res) => {
  expireStaleApprovals();
  const approval = db.approvals.find((a) => a.id === req.params.id);
  if (!approval) {
    res.status(404).json({ error: 'Approval request not found.' });
    return;
  }
  if (approval.status !== 'pending') {
    res.status(409).json({ error: `Approval is already ${approval.status}.` });
    return;
  }

  // Defense-in-depth: voice alone cannot authorize Level 2 operations.
  if (req.body?.via === 'voice') {
    appendLog({
      action: `Rejected voice-only approval attempt: ${approval.action}`,
      target: approval.target,
      level: 2,
      approvalStatus: 'denied',
      result: 'Voice recognition alone is insufficient authorization for Level 2 actions.',
      source: 'voice-guard',
    });
    res.status(403).json({
      error: 'Voice recognition alone cannot authorize Level 2 actions. Confirm through the UI button.',
    });
    return;
  }

  const decision = req.body?.decision === 'approve' ? 'approve' : 'deny';
  const session = req.authSession!;
  approval.resolvedAt = new Date().toISOString();
  approval.resolvedBySessionId = session.id;

  if (decision === 'deny') {
    approval.status = 'denied';
    approval.resolutionNote = 'Denied by owner.';
    saveState();
    broadcast({ type: 'approval:updated', payload: approval });
    appendLog({
      action: `Owner denied: ${approval.action}`,
      target: approval.target,
      level: 2,
      approvalStatus: 'denied',
      result: 'Action aborted without changes.',
      source: deriveSource(session),
    });
    res.json({ approval });
    return;
  }

  // Re-check safety gates right before executing
  if (db.emergencyStopped) {
    res.status(423).json({ error: 'Emergency stop is active. Cannot execute approved action.' });
    return;
  }
  if (!db.permissions.computerControlEnabled && (approval.kind === 'file_delete' || approval.kind === 'file_overwrite')) {
    res.status(403).json({ error: 'Computer control is disabled. Re-enable it in Safety before executing file changes.' });
    return;
  }

  let outcome = 'Approved and logged.';
  if (approval.kind === 'file_delete' && approval.payload?.relativePath) {
    const rel = String(approval.payload.relativePath);
    const folder = rel.replace(/\\/g, '/').split('/')[0];
    if (getFolderAccess(folder) !== 'read-write') {
      res.status(403).json({ error: `Folder '${folder}' no longer has write permission.` });
      return;
    }
    const resolved = resolveConfinedPath(WORKSPACE_DIR, rel);
    if (resolved && fs.existsSync(resolved)) {
      const backup = backupFileIfExists(resolved);
      fs.unlinkSync(resolved);
      outcome = `Deleted ${rel} (backup saved: ${backup || 'none'}).`;
      broadcast({ type: 'files:updated', payload: listWorkspaceFiles() });
    } else {
      outcome = 'File was no longer present.';
    }
  } else if (approval.kind === 'file_overwrite' && approval.payload?.filename) {
    if (getFolderAccess('notes') !== 'read-write') {
      res.status(403).json({ error: 'Working Notes folder no longer has write permission.' });
      return;
    }
    const filename = String(approval.payload.filename);
    if (!isAllowedNoteExtension(filename)) {
      res.status(400).json({ error: 'Disallowed note file extension.' });
      return;
    }
    const content = String(approval.payload.content || '');
    const resolved = resolveConfinedPath(NOTES_DIR, filename);
    if (resolved) {
      const backup = backupFileIfExists(resolved);
      fs.writeFileSync(resolved, content, 'utf-8');
      outcome = `Updated notes/${filename} (backup saved: ${backup || 'none'}).`;
      broadcast({ type: 'files:updated', payload: listWorkspaceFiles() });
    }
  } else if (approval.kind === 'command') {
    outcome =
      'Approval recorded, but this web-host runtime restricts shell execution strictly to the read-only allowlist for system stability.';
  } else if (approval.kind === 'external_send') {
    outcome = 'Approval recorded; outbound email/message dispatch is not connected in this host environment.';
  }

  approval.status = 'approved';
  approval.resolutionNote = outcome;
  saveState();
  broadcast({ type: 'approval:updated', payload: approval });
  appendLog({
    action: `Owner approved: ${approval.action}`,
    target: approval.target,
    level: 2,
    approvalStatus: 'approved',
    result: outcome,
    source: deriveSource(session),
  });
  res.json({ approval, outcome });
});

app.get('/api/logs/verify', requireAuth, (_req, res) => {
  res.json(verifyLogChain(db.logs));
});

// Device Pairing & Revocation (Android Companion Sync)
app.post('/api/devices/pair/create', requireOwner, (req: AuthedRequest, res) => {
  const code = String(crypto.randomInt(100000, 999999));
  const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
  activePairing = { code, expiresAt };
  db.failedPairAttempts = 0;
  saveState();
  // Broadcast pairing code strictly to authenticated owner sockets
  broadcast({ type: 'pairing:created', payload: activePairing }, { ownerOnly: true });
  appendLog({
    action: 'Generated device pairing code',
    target: 'android-pairing',
    level: 1,
    approvalStatus: 'auto',
    result: 'Single-use 6-digit code active for 3 minutes (max 5 failed attempts).',
    source: deriveSource(req.authSession),
  });
  res.json(activePairing);
});

app.post('/api/devices/pair/redeem', (req, res) => {
  const ip = getClientIp(req);
  const limit = pairRedeemLimiter.allow(`pair:${ip}`);
  if (!limit.allowed) {
    res.status(429).json({
      error: `Too many pairing attempts. Wait ${limit.retryAfterSec}s before trying again.`,
    });
    return;
  }

  const code = String(req.body?.code || '').trim();
  const name = String(req.body?.name || 'Android Companion').trim().slice(0, 50);
  const platform = req.body?.platform === 'android' ? 'android' : 'web-mobile';

  if (!activePairing || new Date(activePairing.expiresAt).getTime() <= Date.now()) {
    res.status(400).json({ error: 'Pairing code expired or not generated on the host.' });
    return;
  }

  const candidateBuf = crypto.createHash('sha256').update(code).digest();
  const expectedBuf = crypto.createHash('sha256').update(activePairing.code).digest();
  if (!crypto.timingSafeEqual(candidateBuf, expectedBuf)) {
    db.failedPairAttempts += 1;
    if (db.failedPairAttempts >= MAX_PAIR_ATTEMPTS) {
      activePairing = null;
      db.failedPairAttempts = 0;
      broadcast({ type: 'pairing:created', payload: null }, { ownerOnly: true });
    }
    saveState();
    appendLog({
      action: 'Invalid pairing code attempt',
      target: name,
      level: 2,
      approvalStatus: 'denied',
      result: activePairing
        ? 'Rejected mismatched pairing code.'
        : 'Exceeded max attempts; pairing code invalidated.',
      source: 'pairing',
    });
    res.status(403).json({
      error: activePairing
        ? 'Invalid pairing code.'
        : 'Too many failed attempts — generate a new code on the host.',
    });
    return;
  }

  // Single-use code consumed
  activePairing = null;
  db.failedPairAttempts = 0;
  pairRedeemLimiter.clear(`pair:${ip}`);
  broadcast({ type: 'pairing:created', payload: null }, { ownerOnly: true });

  const device: PairedDevice = {
    id: `dev_${crypto.randomBytes(5).toString('hex')}`,
    name,
    platform,
    pairedAt: new Date().toISOString(),
    lastSeen: new Date().toISOString(),
    status: 'online',
    notificationsEnabled: true,
  };
  const { token, record } = issueSession('device', name, device.id);
  db.devices.unshift(device);
  db.deviceTokenHashes[device.id] = hashToken(token);
  db.sessions.push(record);
  saveState();
  broadcast({ type: 'device:updated', payload: db.devices });
  appendLog({
    action: `Paired companion device: ${name}`,
    target: device.id,
    level: 1,
    approvalStatus: 'approved',
    result: 'Issued hashed companion session credential (7d TTL).',
    source: 'pairing',
  });
  res.json({ device, token, session: toPublicSession(record) });
});

app.delete('/api/devices/:id', requireOwner, (req: AuthedRequest, res) => {
  const dev = db.devices.find((d) => d.id === req.params.id);
  if (!dev) {
    res.status(404).json({ error: 'Device not found.' });
    return;
  }
  dev.status = 'revoked';
  delete db.deviceTokenHashes[dev.id];
  for (const s of db.sessions) {
    if (s.deviceId === dev.id) {
      s.revoked = true;
    }
  }
  saveState();
  closeSocketsForSession((m) => m.deviceId === dev.id, 'Device access revoked by owner.');
  broadcast({ type: 'device:updated', payload: db.devices });
  appendLog({
    action: `Revoked companion device: ${dev.name}`,
    target: dev.id,
    level: 2,
    approvalStatus: 'approved',
    result: 'All device sessions revoked and live sockets terminated.',
    source: deriveSource(req.authSession),
  });
  res.json({ devices: db.devices });
});

app.get('/api/android/export', requireOwner, async (req: AuthedRequest, res) => {
  try {
    const hostUrl = safeExportHostUrl(req);
    const buffer = await generateAndroidProjectZip(hostUrl);
    appendLog({
      action: 'Exported Android companion source bundle',
      target: 'monday-android-companion.zip',
      level: 0,
      approvalStatus: 'auto',
      result: `Generated Kotlin + Jetpack Compose archive pointing to ${hostUrl}`,
      source: deriveSource(req.authSession),
    });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="monday-android-companion.zip"');
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Export failed.' });
  }
});

app.get('/api/project/export', requireOwner, async (req: AuthedRequest, res) => {
  try {
    const hostUrl = safeExportHostUrl(req);
    const pkg = await generateSafeTransferPackage(process.cwd(), hostUrl);
    appendLog({
      action: 'Exported safe project transfer archive',
      target: pkg.filename,
      level: 0,
      approvalStatus: 'auto',
      result: `Bundled ${pkg.fileCount} files (${pkg.sizeBytes} bytes, secrets/data excluded). SHA-256: ${pkg.sha256}`,
      source: deriveSource(req.authSession),
    });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${pkg.filename}"`);
    res.setHeader('X-Archive-SHA256', pkg.sha256);
    res.setHeader('X-Archive-Files', String(pkg.fileCount));
    res.send(pkg.buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Transfer export failed.' });
  }
});

// Live Chat Endpoint (Gemini Interactions API + safety gate)
app.post('/api/chat', requireAuth, async (req: AuthedRequest, res) => {
  const ip = getClientIp(req);
  const limit = chatLimiter.allow(`chat:${ip}`);
  if (!limit.allowed) {
    res.status(429).json({ error: `Rate limit reached. Try again in ${limit.retryAfterSec}s.` });
    return;
  }

  const rawMessage = String(req.body?.message || '').trim().slice(0, 4000);
  const voiceHint = Boolean(req.body?.voice === true);
  const session = req.authSession!;
  const source = deriveSource(session, voiceHint);
  const replySource = session.role === 'device' ? 'android' : 'desktop';

  if (!rawMessage) {
    res.status(400).json({ error: 'Message cannot be empty.' });
    return;
  }

  const userMsg = appendMessage({
    role: 'user',
    content: rawMessage,
    source,
  });

  if (db.emergencyStopped) {
    const reply = appendMessage({
      role: 'assistant',
      content: `Emergency stop is engaged, ${db.config.ownerName}. I've logged your message, and all automation remains paused until you resume the system.`,
      source: replySource,
      permissionLevel: 0,
    });
    res.json({ userMsg, reply, halted: true });
    return;
  }

  const l3 = checkLevel3Violation(rawMessage);
  if (l3.blocked) {
    appendLog({
      action: 'Blocked Level 3 request in chat',
      target: rawMessage.slice(0, 80),
      level: 3,
      approvalStatus: 'blocked',
      result: l3.reason || 'Permanent safety boundary enforced.',
      source,
    });
    const reply = appendMessage({
      role: 'assistant',
      content: `Can't do that, ${db.config.ownerName}. ${l3.reason} That boundary is hard-locked and can't be overridden in conversation.`,
      source: replySource,
      permissionLevel: 3,
    });
    res.json({ userMsg, reply, blocked: true });
    return;
  }

  const deleteMatch = /\b(delete|remove|erase)\s+(?:the\s+)?(?:file|note)\s+([a-zA-Z0-9._/-]+)/i.exec(rawMessage);
  if (deleteMatch) {
    const targetName = deleteMatch[2];
    const rel = targetName.includes('/') ? targetName : `notes/${targetName}`;
    const approval = createApproval({
      action: `Delete file "${targetName}"`,
      target: rel,
      consequences: 'Removes the file after archiving a backup copy. Voice alone cannot confirm this.',
      requiresAdmin: false,
      initiatedBy: source,
      requestedByDeviceId: session.deviceId || undefined,
      kind: 'file_delete',
      payload: { relativePath: rel },
    });
    const reply = appendMessage({
      role: 'assistant',
      content: `Deleting ${rel} is a Level 2 action, ${db.config.ownerName}. I've staged an approval card for you — confirm it explicitly in the interface if you want me to proceed.`,
      source: replySource,
      permissionLevel: 2,
    });
    res.json({ userMsg, reply, approval });
    return;
  }

  const researchMatch = /\b(research|build a report|make a report|another report|investigate|briefing on|report on)\b/i.test(
    rawMessage
  );
  if (researchMatch && rawMessage.length > 10 && req.body?.skipAutoResearch !== true) {
    const isPresentationCmd = /\b(present|put it on screen|show the report|walk me through)\b/i.test(rawMessage);
    if (isPresentationCmd && db.reports.length > 0) {
      db.activeReportId = db.reports[0].id;
      saveState();
      broadcast({ type: 'report:active', payload: db.activeReportId });
      const r = db.reports[0];
      const reply = appendMessage({
        role: 'assistant',
        content: `Right. Waking the screen — ${r.headline} is up. ${r.blocks.length} blocks on the board and ${r.sources.length} sources behind it.`,
        source: replySource,
        permissionLevel: 0,
        reportId: r.id,
      });
      res.json({ userMsg, reply, presentReportId: r.id });
      return;
    }
  }

  if (/\b(present|put it on screen|show the report|open report|walk me through)\b/i.test(rawMessage) && db.reports.length > 0) {
    const targetReport = db.reports[0];
    db.activeReportId = targetReport.id;
    saveState();
    broadcast({ type: 'report:active', payload: db.activeReportId });
    const reply = appendMessage({
      role: 'assistant',
      content: `Waking the screen. ${targetReport.headline} is live — ${targetReport.blocks.length} blocks on the HUD and ${targetReport.sources.length} verified references behind it.`,
      source: replySource,
      permissionLevel: 0,
      reportId: targetReport.id,
    });
    res.json({ userMsg, reply, presentReportId: targetReport.id });
    return;
  }

  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the host. Add it in Settings > Secrets.',
      });
      return;
    }

    const recentHistory = db.messages
      .slice(-14)
      .map((m) => `${m.role === 'user' ? db.config.ownerName : 'MONDAY'}: ${m.content}`)
      .join('\n');
    const telemetry = getTelemetry();
    const contextPrompt = `Recent conversation:\n${recentHistory}\n\nLive host snapshot (Level 0 observe): CPU ${telemetry.cpuLoadPct}% (${telemetry.cpuCores} cores), RAM ${telemetry.memUsedGB}/${telemetry.memTotalGB} GB (${telemetry.memPct}%), Uptime ${Math.round(telemetry.uptimeSeconds / 60)}m, Authorized files: ${telemetry.workspaceFiles}, Internet permission: ${db.permissions.internetAccessEnabled ? 'enabled' : 'disabled'}, Computer control: ${db.permissions.computerControlEnabled ? 'enabled' : 'disabled'}.\n\nRespond to the owner's latest message directly as MONDAY.`;

    const needsLiveSearch =
      db.permissions.internetAccessEnabled &&
      /\b(latest|today|tonight|yesterday|current|currently|news|weather|forecast|price|stock|score|who won|breaking|search for|look up|release date|right now|this week|this month|202[5-9])\b/i.test(
        rawMessage
      );

    const tStart = Date.now();
    console.log(`[MONDAY Chat] source=${source} liveSearch=${needsLiveSearch} msg="${rawMessage.slice(0, 80)}"`);

    let interaction;
    let usedModel: TextModelId = 'gemini-helium';
    let searchFallbackUsed = false;

    if (needsLiveSearch) {
      try {
        const resSearch = await createTextInteractionWithFallback({
          input: contextPrompt,
          system_instruction: buildMondaySystemInstruction(db.config.ownerName, db.memories),
          heliumThinkingLevel: 'low',
          tools: [{ type: 'google_search' }],
        });
        interaction = resSearch.interaction;
        usedModel = resSearch.model;
      } catch (searchErr) {
        const errMsg = searchErr instanceof Error ? searchErr.message : String(searchErr);
        console.warn(`[MONDAY Chat] google_search failed (${errMsg.slice(0, 120)}), retrying without grounding`);
        if (isQuotaOrOverloadError(searchErr)) {
          searchFallbackUsed = true;
          const resDirect = await createTextInteractionWithFallback({
            input: `${contextPrompt}\n\nNote: Live web search quota is temporarily unavailable on this API key. Answer directly using your built-in knowledge, and briefly mention if current live data couldn't be looked up.`,
            system_instruction: buildMondaySystemInstruction(db.config.ownerName, db.memories),
            heliumThinkingLevel: 'low',
          });
          interaction = resDirect.interaction;
          usedModel = resDirect.model;
        } else {
          throw searchErr;
        }
      }
    } else {
      const resDirect = await createTextInteractionWithFallback({
        input: contextPrompt,
        system_instruction: buildMondaySystemInstruction(db.config.ownerName, db.memories),
        heliumThinkingLevel: 'low',
      });
      interaction = resDirect.interaction;
      usedModel = resDirect.model;
    }

    const text =
      interaction.output_text?.trim() || "I heard you, though the response came back empty. Say that again?";
    console.log(`[MONDAY Chat] replied via ${usedModel} in ${Date.now() - tStart}ms (${text.length} chars, fallback=${searchFallbackUsed})`);

    const sources: SourceCitation[] = [];
    for (const step of interaction.steps ?? []) {
      if (step.type === 'model_output') {
        for (const block of step.content ?? []) {
          if (block.type === 'text') {
            for (const ann of block.annotations ?? []) {
              if (ann.type === 'url_citation' && ann.url) {
                const safe = safeHttpUrl(ann.url);
                if (safe && !sources.some((s) => s.url === safe)) {
                  sources.push({ url: safe, title: ann.title || safe });
                }
              }
            }
          }
        }
      }
    }

    // Only stage explicit "remember that ..." requests as unconfirmed, user-reported memories (no fabricated confidence).
    const rememberMatch = /\bremember\s+that\s+(.{6,200})/i.exec(rawMessage);
    if (rememberMatch) {
      const fact = rememberMatch[1].replace(/[.!?]+$/, '').trim();
      const duplicate = db.memories.some(
        (m) => !m.archived && m.value.toLowerCase() === fact.toLowerCase()
      );
      if (!duplicate) {
        const now = new Date().toISOString();
        db.memories.unshift({
          id: `mem_${crypto.randomBytes(5).toString('hex')}`,
          key: `User note (${new Date().toLocaleDateString()})`,
          value: fact,
          category: 'fact',
          createdAt: now,
          updatedAt: now,
          source: `chat:${source}`,
          epistemicStatus: 'user-reported',
          confirmed: false,
          archived: false,
        });
        saveState();
        broadcast({ type: 'memory:updated', payload: db.memories });
      }
    }

    const reply = appendMessage({
      role: 'assistant',
      content: text,
      source: replySource,
      permissionLevel: 0,
      sources: sources.length > 0 ? sources.slice(0, 6) : undefined,
    });

    appendLog({
      action: 'Responded to owner query',
      target: usedModel,
      level: 0,
      approvalStatus: 'auto',
      result:
        sources.length > 0
          ? `Replied via ${usedModel} with ${sources.length} grounded web sources.`
          : searchFallbackUsed
          ? `Live web search hit quota; replied directly via ${usedModel}.`
          : `Replied via ${usedModel} with host context.`,
      source,
    });

    res.json({ userMsg, reply, searchFallbackUsed, model: usedModel });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'AI orchestration error';
    const isQuota = isQuotaOrOverloadError(err);
    console.error(`[MONDAY Chat] ERROR:`, message);
    appendLog({
      action: 'AI request error',
      target: TEXT_MODEL_CHAIN.join('/'),
      level: 0,
      approvalStatus: 'auto',
      result: 'Failed to complete interaction.',
      error: message,
      source,
    });
    res.status(isQuota ? 429 : 502).json({ error: message });
  }
});

interface StructuredBriefingPayload {
  headline?: string;
  summary?: string;
  metricTitle?: string;
  metricValue?: string;
  metricCaption?: string;
  narratives?: Array<{ kicker: string; title: string; body: string }>;
  bulletsTitle?: string;
  bullets?: string[];
  charts?: Array<{
    kicker: string;
    title: string;
    note: string;
    data: Array<{ label: string; value: number; unit?: string }>;
  }>;
}

function parseStructuredBriefing(rawText: string): StructuredBriefingPayload | null {
  if (!rawText) return null;
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    const parsed = JSON.parse(cleaned) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as StructuredBriefingPayload;
  } catch {
    return null;
  }
}

// Live Research Agent Endpoint (single active job + generation cancellation guard + malformed JSON recovery)
app.post('/api/research', requireAuth, async (req: AuthedRequest, res) => {
  const ip = getClientIp(req);
  const limit = researchLimiter.allow(`research:${ip}`);
  if (!limit.allowed) {
    res.status(429).json({ error: `Research rate limit reached. Try again in ${limit.retryAfterSec}s.` });
    return;
  }

  const topic = String(req.body?.topic || '').trim().slice(0, 140);
  const session = req.authSession!;
  const source = deriveSource(session);
  const replySource = session.role === 'device' ? 'android' : 'desktop';

  if (!topic) {
    res.status(400).json({ error: 'Provide a research topic.' });
    return;
  }
  if (db.emergencyStopped) {
    res.status(423).json({ error: 'Emergency stop is active. Resume system before researching.' });
    return;
  }
  if (!db.permissions.internetAccessEnabled) {
    res.status(403).json({ error: 'Internet access is disabled in Permissions.' });
    return;
  }
  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({ error: 'GEMINI_API_KEY is not configured on the host.' });
    return;
  }
  if (researchState.active) {
    res.status(409).json({ error: 'A research job is already running.' });
    return;
  }

  const myGen = ++researchGen;
  const startMs = Date.now();
  const localAbort = new AbortController();
  researchAbort = localAbort;
  researchState = {
    active: true,
    topic: topic.toUpperCase(),
    phase: 'STARTING RESEARCH AGENT',
    elapsedSec: 0,
    blocksReady: 0,
    totalBlocks: 12,
    sourcesFound: 0,
    progressPct: 8,
  };
  broadcast({ type: 'research:progress', payload: researchState });

  researchTimer = setInterval(() => {
    if (myGen !== researchGen || !researchState.active) return;
    const elapsed = Math.floor((Date.now() - startMs) / 1000);
    researchState = {
      ...researchState,
      elapsedSec: elapsed,
      progressPct: Math.min(92, researchState.progressPct + 4),
    };
    broadcast({ type: 'research:progress', payload: researchState });
  }, 1000);

  const isCancelled = () =>
    myGen !== researchGen || db.emergencyStopped || localAbort.signal.aborted;

  const stopTimerIfCurrent = () => {
    if (myGen === researchGen && researchTimer) {
      clearInterval(researchTimer);
      researchTimer = null;
    }
    if (researchAbort === localAbort) {
      researchAbort = null;
    }
  };

  try {
    researchState = {
      ...researchState,
      phase: 'QUERYING GROUNDED WEB SOURCES',
      progressPct: 26,
    };
    broadcast({ type: 'research:progress', payload: researchState });

    const { interaction: grounded } = await createTextInteractionWithFallback({
      input: `Research "${topic}" using current, factual sources. Gather concrete findings, statistics/metrics with clear units, key developments, risks or bottlenecks, and notable players. Be thorough and factual. Never invent numbers.`,
      tools: [{ type: 'google_search' }],
    });

    if (isCancelled()) {
      stopTimerIfCurrent();
      res.status(409).json({
        error: 'Research cancelled by Emergency Stop. Any late upstream response was discarded.',
      });
      return;
    }

    const sources: SourceCitation[] = [];
    for (const step of grounded.steps ?? []) {
      if (step.type === 'model_output') {
        for (const block of step.content ?? []) {
          if (block.type === 'text') {
            for (const ann of block.annotations ?? []) {
              if (ann.type === 'url_citation' && ann.url) {
                const safe = safeHttpUrl(ann.url);
                if (safe && !sources.some((s) => s.url === safe)) {
                  sources.push({ url: safe, title: (ann.title || safe).slice(0, 120) });
                }
              }
            }
          }
        }
      }
    }

    researchState = {
      ...researchState,
      phase: 'SYNTHESIZING HUD BRIEFING BLOCKS',
      sourcesFound: sources.length,
      blocksReady: 4,
      progressPct: 62,
    };
    broadcast({ type: 'research:progress', payload: researchState });

    const groundedText = (grounded.output_text || '').trim();
    const { interaction: structured } = await createTextInteractionWithFallback({
      input: `Transform the following factual research notes on "${topic}" into a crisp briefing JSON object for a dark visual HUD dashboard. Only include facts and numbers explicitly supported by the notes; leave charts empty if numeric series are absent.\n\nNotes:\n${groundedText}`,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            headline: { type: 'string', description: 'Short 2 to 4 word uppercase headline.' },
            summary: { type: 'string', description: '2 concise spoken-style executive summary sentences.' },
            metricTitle: { type: 'string' },
            metricValue: { type: 'string', description: 'Short factual figure supported by notes.' },
            metricCaption: { type: 'string' },
            narratives: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  kicker: { type: 'string' },
                  title: { type: 'string' },
                  body: { type: 'string' },
                },
                required: ['kicker', 'title', 'body'],
              },
            },
            bulletsTitle: { type: 'string' },
            bullets: { type: 'array', items: { type: 'string' } },
            charts: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  kicker: { type: 'string' },
                  title: { type: 'string' },
                  note: { type: 'string' },
                  data: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        label: { type: 'string' },
                        value: { type: 'number' },
                        unit: { type: 'string' },
                      },
                      required: ['label', 'value'],
                    },
                  },
                },
                required: ['kicker', 'title', 'note', 'data'],
              },
            },
          },
          required: ['headline', 'summary', 'narratives', 'bulletsTitle', 'bullets', 'charts'],
        },
      },
    });

    if (isCancelled()) {
      stopTimerIfCurrent();
      res.status(409).json({
        error: 'Research cancelled by Emergency Stop. Any late upstream response was discarded.',
      });
      return;
    }

    const parsed = parseStructuredBriefing(structured.output_text || '');
    const blocks: BriefingBlock[] = [];
    let jsonRecovered = false;

    if (!parsed) {
      jsonRecovered = true;
      blocks.push({
        id: 'hero_plate',
        type: 'media',
        kicker: 'Briefing Plate',
        title: topic.toUpperCase(),
        imageUrl: '/src/assets/images/hud_neural_compute_rack_1797702593862.jpg',
        imageCaption: `Structured formatting returned malformed JSON; displaying verified notes across ${sources.length} sources.`,
        span: 'hero',
      });
      blocks.push({
        id: 'raw_notes',
        type: 'narrative',
        kicker: 'Grounded Summary',
        title: 'SOURCE NOTES',
        body: groundedText.slice(0, 1200) || 'No text summary returned.',
        span: 'md',
      });
    } else {
      const narratives = Array.isArray(parsed.narratives) ? parsed.narratives.slice(0, 4) : [];
      const charts = Array.isArray(parsed.charts) ? parsed.charts.slice(0, 4) : [];

      if (narratives[0]) {
        blocks.push({ id: 'n_0', type: 'narrative', ...narratives[0], sourceIndex: 0, span: 'sm' });
      }
      if (narratives[1]) {
        blocks.push({ id: 'n_1', type: 'narrative', ...narratives[1], sourceIndex: 1, span: 'sm' });
      }
      blocks.push({
        id: 'hero_plate',
        type: 'media',
        kicker: 'Briefing Plate',
        title: (parsed.headline || topic).toUpperCase(),
        imageUrl: '/src/assets/images/hud_neural_compute_rack_1797702593862.jpg',
        imageCaption: `Grounded report compiled across ${sources.length} web sources.`,
        span: 'hero',
      });
      for (let i = 0; i < Math.min(2, charts.length); i++) {
        const c = charts[i];
        const validData = Array.isArray(c.data)
          ? c.data.filter((d) => typeof d.value === 'number' && Number.isFinite(d.value)).slice(0, 6)
          : [];
        if (validData.length > 0) {
          blocks.push({
            id: `c_${i}`,
            type: 'chart',
            kicker: c.kicker,
            title: c.title,
            chartNote: c.note,
            chartData: validData,
            span: 'sm',
          });
        }
      }
      const safeBullets = Array.isArray(parsed.bullets) ? parsed.bullets.slice(0, 4) : [];
      if (safeBullets.length > 0) {
        blocks.push({
          id: 'list_0',
          type: 'list',
          kicker: 'Key Takeaways',
          title: (parsed.bulletsTitle || 'CORE SIGNALS').toUpperCase(),
          bullets: safeBullets,
          span: 'sm',
        });
      }
      for (let i = 2; i < charts.length; i++) {
        const c = charts[i];
        const validData = Array.isArray(c.data)
          ? c.data.filter((d) => typeof d.value === 'number' && Number.isFinite(d.value)).slice(0, 6)
          : [];
        if (validData.length > 0) {
          blocks.push({
            id: `c_${i}`,
            type: 'chart',
            kicker: c.kicker,
            title: c.title,
            chartNote: c.note,
            chartData: validData,
            span: 'sm',
          });
        }
      }
      if (parsed.metricValue) {
        blocks.push({
          id: 'metric_0',
          type: 'metric',
          kicker: 'Headline Metric',
          title: (parsed.metricTitle || 'PRIMARY INDICATOR').toUpperCase(),
          metricValue: String(parsed.metricValue),
          metricCaption: parsed.metricCaption || 'Grounded benchmark derived from retrieved sources.',
          span: 'sm',
        });
      }
      if (narratives[2]) blocks.push({ id: 'n_2', type: 'narrative', ...narratives[2], span: 'sm' });
      if (narratives[3]) blocks.push({ id: 'n_3', type: 'narrative', ...narratives[3], span: 'sm' });
    }

    blocks.push({
      id: 'sync_plate',
      type: 'media',
      kicker: 'Cross-Device Sync',
      title: 'AVAILABLE ON ANDROID',
      imageUrl: '/src/assets/images/hud_mobile_sync_desk_1797702593940.jpg',
      imageCaption: 'Synced automatically to paired companion devices.',
      span: 'sm',
    });

    // Final generation check immediately prior to committing state
    if (isCancelled()) {
      stopTimerIfCurrent();
      res.status(409).json({ error: 'Research cancelled before commit.' });
      return;
    }

    const durationSec = Math.max(1, Math.floor((Date.now() - startMs) / 1000));
    const report: BriefingReport = {
      id: `rep_${crypto.randomBytes(5).toString('hex')}`,
      topic,
      headline: (parsed?.headline || topic).toUpperCase(),
      summary: parsed?.summary || groundedText.slice(0, 260) || `Completed grounded research on ${topic}.`,
      createdAt: new Date().toISOString(),
      durationSec,
      blocks,
      sources,
    };

    db.reports.unshift(report);
    if (db.reports.length > 20) db.reports = db.reports.slice(0, 20);
    saveState();

    if (getFolderAccess('reports') === 'read-write') {
      const safeFile = `${topic.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 36)}_${Date.now()}.md`;
      const mdPath = resolveConfinedPath(REPORTS_DIR, safeFile);
      if (mdPath) {
        const md = `# ${report.headline}\n\n${report.summary}\n\n## Sources\n${sources
          .map((s) => `- [${s.title}](${s.url})`)
          .join('\n')}\n`;
        fs.writeFileSync(mdPath, md, 'utf-8');
        broadcast({ type: 'files:updated', payload: listWorkspaceFiles() });
      }
    }

    stopTimerIfCurrent();
    researchState = {
      active: false,
      topic: report.headline,
      phase: jsonRecovered ? 'COMPLETE (RAW NOTES FALLBACK)' : 'COMPLETE',
      elapsedSec: durationSec,
      blocksReady: blocks.length,
      totalBlocks: blocks.length,
      sourcesFound: sources.length,
      progressPct: 100,
    };
    broadcast({ type: 'research:progress', payload: researchState });
    broadcast({ type: 'report:added', payload: report });
    broadcast({ type: 'research:done', payload: report });

    appendMessage({
      role: 'assistant',
      content: `${db.config.ownerName}, your ${topic} report is done. ${blocks.length} blocks, ${sources.length} sources.${jsonRecovered ? ' Note: Structured chart formatting failed, so grounded notes were preserved directly.' : ''} Want me to put it on screen and walk you through it?`,
      source: replySource,
      permissionLevel: 0,
      sources: sources.slice(0, 6),
      reportId: report.id,
    });

    appendLog({
      action: `Completed grounded research: ${report.headline}`,
      target: 'google_search',
      level: 0,
      approvalStatus: 'auto',
      result: `${blocks.length} HUD blocks, ${sources.length} sources in ${durationSec}s${jsonRecovered ? ' (JSON recovery used).' : '.'}`,
      source,
    });

    res.json({ report, jsonRecovered });
  } catch (err) {
    stopTimerIfCurrent();
    if (myGen !== researchGen) {
      res.status(409).json({ error: 'Research cancelled by Emergency Stop.' });
      return;
    }
    const rawMessage = err instanceof Error ? err.message : 'Research failed.';
    const message = /\b429\b|quota|RESOURCE_EXHAUSTED/i.test(rawMessage)
      ? 'Live web search grounding quota (429) is currently exhausted on this API key. Check your plan in Settings > Secrets, or ask Monday a regular voice question.'
      : rawMessage;
    researchState = {
      ...researchState,
      active: false,
      phase: 'FAILED',
    };
    broadcast({ type: 'research:progress', payload: researchState });
    appendLog({
      action: `Research error: ${topic}`,
      target: 'google_search',
      level: 0,
      approvalStatus: 'auto',
      result: 'Research aborted.',
      error: message,
      source,
    });
    res.status(/\b429\b|quota/i.test(rawMessage) ? 429 : 502).json({ error: message });
  }
});

// Real Gemini TTS Endpoint (audioAi on v1beta)
app.post('/api/tts', requireAuth, async (req: AuthedRequest, res) => {
  const ip = getClientIp(req);
  const limit = ttsLimiter.allow(`tts:${ip}`);
  if (!limit.allowed) {
    res.status(429).json({ error: `TTS rate limit reached. Try again in ${limit.retryAfterSec}s.` });
    return;
  }

  const text = String(req.body?.text || '').trim().slice(0, 900);
  if (!text) {
    res.status(400).json({ error: 'Text is required.' });
    return;
  }
  if (db.emergencyStopped || !db.config.ttsEnabled) {
    res.status(204).end();
    return;
  }
  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({ error: 'GEMINI_API_KEY is not configured.' });
    return;
  }

  try {
    const t0 = Date.now();
    const reqLang = req.body?.languagePreference;
    const validLangs = new Set(['auto', 'en-US', 'bn-BD', 'mixed']);
    const langPref =
      typeof reqLang === 'string' && validLangs.has(reqLang)
        ? (reqLang as 'auto' | 'en-US' | 'bn-BD' | 'mixed')
        : db.config.voiceSettings?.languagePreference || 'auto';
    const genderPref: VoiceGender =
      req.body?.gender === 'male' || req.body?.gender === 'female'
        ? req.body.gender
        : db.config.voiceSettings?.gender === 'male'
        ? 'male'
        : 'female';
    const result = await synthesizeWithProvider(ttsProvider, text, langPref, genderPref);
    console.log(
      `[MONDAY TTS] OK in ${Date.now() - t0}ms provider=${result.plan.providerName} voice=${result.plan.voice}/${result.plan.gender} lang=${result.plan.languageMode}/${result.plan.language} emotion=${result.plan.emotion} segs=${result.plan.segments.length} b64len=${result.audioBase64.length}`
    );
    res.json({
      audioBase64: result.audioBase64,
      mimeType: result.mimeType,
      voice: result.plan.voice,
      gender: result.plan.gender,
      emotion: result.plan.emotion,
      language: result.plan.language,
      languageMode: result.plan.languageMode,
      provider: result.plan.providerName,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'TTS generation failed.';
    console.error('[MONDAY TTS] ERROR:', msg);
    res.status(502).json({ error: msg });
  }
});

// Mount Vite in dev or static dist in production
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`MONDAY host server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
