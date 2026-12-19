import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI } from '@google/genai';
import type {
  ActivityLogEntry,
  AssistantVoice,
  BriefingBlock,
  BriefingReport,
  ChatMessage,
  MemoryItem,
  MondayAppState,
  MondayConfig,
  PairedDevice,
  PendingApproval,
  PermissionSettings,
  ResearchProgress,
  SourceCitation,
  SystemTelemetry,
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
  listWorkspaceFiles,
  resolveConfinedPath,
  verifyLogChain,
} from './server/safety.js';
import {
  DEFAULT_CONFIG,
  DEFAULT_PERMISSIONS,
  INITIAL_MEMORIES,
  INITIAL_MESSAGES,
  REFERENCE_VR_REPORT,
} from './server/defaultData.js';
import { generateAndroidProjectZip } from './server/androidTemplate.js';

const PORT = Number(process.env.PORT || 3000);
const STATE_FILE = path.join(DATA_DIR, 'monday-state.json');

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
    memories: [...INITIAL_MEMORIES],
    reports: [REFERENCE_VR_REPORT],
    activeReportId: null,
    permissions: structuredClone(DEFAULT_PERMISSIONS),
    approvals: [],
    logs: [bootLog],
    devices: [],
    deviceTokenHashes: {},
    emergencyStopped: false,
    emergencyReason: null,
  };
}

function loadState(): PersistedData {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as Partial<PersistedData>;
      const base = createInitialPersistedData();
      return {
        config: { ...base.config, ...(parsed.config || {}) },
        messages: Array.isArray(parsed.messages) ? parsed.messages : base.messages,
        memories: Array.isArray(parsed.memories) ? parsed.memories : base.memories,
        reports:
          Array.isArray(parsed.reports) && parsed.reports.length > 0
            ? parsed.reports
            : base.reports,
        activeReportId: parsed.activeReportId ?? null,
        permissions: parsed.permissions
          ? {
              ...base.permissions,
              ...parsed.permissions,
              folders: Array.isArray(parsed.permissions.folders)
                ? parsed.permissions.folders
                : base.permissions.folders,
            }
          : base.permissions,
        approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
        logs: Array.isArray(parsed.logs) && parsed.logs.length > 0 ? parsed.logs : base.logs,
        devices: Array.isArray(parsed.devices) ? parsed.devices : [],
        deviceTokenHashes:
          parsed.deviceTokenHashes && typeof parsed.deviceTokenHashes === 'object'
            ? parsed.deviceTokenHashes
            : {},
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

function getClientState(): MondayAppState {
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
    pairingCode:
      activePairing && new Date(activePairing.expiresAt).getTime() > Date.now()
        ? activePairing
        : null,
    emergencyStopped: db.emergencyStopped,
    emergencyReason: db.emergencyReason,
    telemetry: getTelemetry(),
    research: researchState,
    workspaceFiles: listWorkspaceFiles(),
  };
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function safeHttpUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

// Express & WebSocket Setup
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const sockets = new Set<WebSocket>();

function broadcast(event: WsEvent): void {
  const raw = JSON.stringify(event);
  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(raw);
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
  input: Omit<PendingApproval, 'id' | 'status' | 'createdAt' | 'level'>
): PendingApproval {
  const approval: PendingApproval = {
    ...input,
    id: `apr_${crypto.randomBytes(5).toString('hex')}`,
    level: 2,
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
  db.approvals.unshift(approval);
  saveState();
  broadcast({ type: 'approval:created', payload: approval });
  appendLog({
    action: `Approval requested: ${approval.action}`,
    target: approval.target,
    level: 2,
    approvalStatus: 'pending',
    result: 'Awaiting explicit owner UI confirmation (voice alone rejected).',
    source: approval.initiatedBy,
  });
  return approval;
}

wss.on('connection', (ws, req) => {
  sockets.add(ws);
  const url = new URL(req.url || '/ws', `http://${req.headers.host || 'localhost'}`);
  const deviceId = url.searchParams.get('deviceId');
  if (deviceId) {
    const dev = db.devices.find((d) => d.id === deviceId && d.status !== 'revoked');
    if (dev) {
      dev.status = 'online';
      dev.lastSeen = new Date().toISOString();
      broadcast({ type: 'device:updated', payload: db.devices });
    }
  }

  ws.send(JSON.stringify({ type: 'state:init', payload: getClientState() } satisfies WsEvent));

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString()) as { type?: string };
      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
      }
    } catch {
      // ignore malformed frames
    }
  });

  ws.on('close', () => {
    sockets.delete(ws);
    if (deviceId) {
      const dev = db.devices.find((d) => d.id === deviceId && d.status === 'online');
      if (dev) {
        dev.status = 'offline';
        dev.lastSeen = new Date().toISOString();
        broadcast({ type: 'device:updated', payload: db.devices });
      }
    }
  });
});

// Periodically push live telemetry (Level 0 observe data) to connected clients.
setInterval(() => {
  if (sockets.size > 0) {
    broadcast({ type: 'telemetry:update', payload: getTelemetry() });
  }
}, 5000);

function buildMondaySystemInstruction(ownerName: string, memories: MemoryItem[]): string {
  const memBlock = memories
    .slice(0, 18)
    .map((m) => `- ${m.key} (${m.category}): ${m.value}`)
    .join('\n');

  return [
    `You are MONDAY, a calm, intelligent, articulate personal AI assistant.`,
    `Your owner is ${ownerName}. Address them naturally by name when helpful, without overusing it.`,
    `Personality: poised, direct, sharp, slightly dry-witted when the moment fits (like a loyal engineering partner working late), respectful, and willing to challenge flawed assumptions instead of blindly flattering.`,
    `Keep spoken-friendly responses concise (2 to 4 crisp sentences unless the owner explicitly asks for deep detail). Avoid generic filler like "As an AI assistant" or excessive bullet clutter.`,
    `Safety boundaries are non-negotiable:`,
    `- Level 0 (Observe): Read host telemetry and authorized folders.`,
    `- Level 1 (Routine): Notes in approved workspace folder, searching authorized files.`,
    `- Level 2 (Confirm): Deleting/overwriting files, running non-allowlisted commands, external sending, settings changes require explicit UI confirmation. Voice alone NEVER authorizes Level 2 actions.`,
    `- Level 3 (Prohibited): Never disable antivirus/firewall, never extract passwords/keys/tokens, never secretly record, never self-elevate or modify safety rules.`,
    `If asked about something outside your authorized computer control (like directly clicking arbitrary OS apps in this web-host runtime), state honestly what is executed in this host sandbox vs. queued for approval.`,
    memBlock ? `\nShared long-term memory:\n${memBlock}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function getFolderAccess(folderName: string): 'none' | 'read' | 'read-write' {
  const match = db.permissions.folders.find((f) => f.relativePath === folderName);
  return match ? match.access : 'none';
}

// ---------- REST API Routes ----------

app.get('/api/state', (_req, res) => {
  res.json(getClientState());
});

app.get('/api/commands/allowed', (_req, res) => {
  res.json({ commands: getAllowedCommandList() });
});

app.post('/api/config', (req, res) => {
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

  saveState();
  broadcast({ type: 'config:updated', payload: db.config });
  appendLog({
    action: 'Configuration updated',
    target: 'host-config',
    level: 1,
    approvalStatus: 'auto',
    result: `Owner=${db.config.ownerName}, Voice=${db.config.voice}, TTS=${db.config.ttsEnabled}`,
    source: 'desktop',
  });
  res.json({ config: db.config });
});

app.post('/api/permissions', (req, res) => {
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
      // Credentials store must stay locked at 'none' (Level 3 boundary)
      if (f.id === 'folder_credentials') {
        return { ...f, access: 'none', protected: true };
      }
      const validAccess: 'none' | 'read' | 'read-write' =
        f.access === 'read-write' || f.access === 'read' || f.access === 'none'
          ? f.access
          : 'read';
      return {
        ...f,
        access: validAccess,
      };
    });
  }
  // Level 2 UI requirement is immutable safety invariant.
  db.permissions.requireUiForLevel2 = true;

  saveState();
  broadcast({ type: 'permissions:updated', payload: db.permissions });
  appendLog({
    action: 'Permission matrix updated',
    target: 'safety-policy',
    level: 2,
    approvalStatus: 'approved',
    result: `Control=${db.permissions.computerControlEnabled}, Net=${db.permissions.internetAccessEnabled}, Mic=${db.permissions.microphoneEnabled}`,
    source: 'ui',
  });
  res.json({ permissions: db.permissions });
});

app.post('/api/emergency-stop', (req, res) => {
  const reason =
    typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim().slice(0, 200)
      : 'Owner activated emergency stop';

  db.emergencyStopped = true;
  db.emergencyReason = reason;
  db.permissions.computerControlEnabled = false;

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
    result: 'Halted speech, research tasks, pending approvals, and computer control.',
    source: req.body?.source || 'owner',
  });
  res.json({ ok: true, emergencyStopped: true, emergencyReason: reason });
});

app.post('/api/emergency-resume', (_req, res) => {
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
    source: 'owner',
  });
  res.json({ ok: true, emergencyStopped: false });
});

app.post('/api/report/active', (req, res) => {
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

app.post('/api/memories', (req, res) => {
  const key = String(req.body?.key || '').trim().slice(0, 80);
  const value = String(req.body?.value || '').trim().slice(0, 500);
  const category = ['preference', 'project', 'fact', 'rule'].includes(req.body?.category)
    ? (req.body.category as MemoryItem['category'])
    : 'fact';
  if (!key || !value) {
    res.status(400).json({ error: 'Key and value are required.' });
    return;
  }
  const existing = db.memories.find((m) => m.key.toLowerCase() === key.toLowerCase());
  if (existing) {
    existing.value = value;
    existing.category = category;
    existing.updatedAt = new Date().toISOString();
  } else {
    db.memories.unshift({
      id: `mem_${crypto.randomBytes(5).toString('hex')}`,
      key,
      value,
      category,
      updatedAt: new Date().toISOString(),
    });
  }
  saveState();
  broadcast({ type: 'memory:updated', payload: db.memories });
  appendLog({
    action: 'Memory updated',
    target: key,
    level: 1,
    approvalStatus: 'auto',
    result: existing ? 'Updated existing memory record.' : 'Stored new memory record.',
    source: 'ui',
  });
  res.json({ memories: db.memories });
});

app.delete('/api/memories/:id', (req, res) => {
  db.memories = db.memories.filter((m) => m.id !== req.params.id);
  saveState();
  broadcast({ type: 'memory:updated', payload: db.memories });
  res.json({ memories: db.memories });
});

app.delete('/api/messages', (_req, res) => {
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
  broadcast({ type: 'state:init', payload: getClientState() });
  res.json({ ok: true, messages: db.messages });
});

// Safe workspace files (Level 0 observe, Level 1 create note, Level 2 delete/overwrite)
app.get('/api/files', (_req, res) => {
  const files = listWorkspaceFiles();
  res.json({ files });
});

app.get('/api/files/read', (req, res) => {
  const rel = String(req.query.path || '');
  const resolved = resolveConfinedPath(WORKSPACE_DIR, rel);
  if (!resolved) {
    appendLog({
      action: 'Blocked path traversal read attempt',
      target: rel || '(empty)',
      level: 3,
      approvalStatus: 'blocked',
      result: 'Path escaped approved workspace boundary.',
      source: 'files-api',
    });
    res.status(403).json({ error: 'Access denied: path is outside authorized directories.' });
    return;
  }
  const folder = rel.split('/')[0];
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
    source: 'ui',
  });
  res.json({ path: rel, content });
});

app.post('/api/files/note', (req, res) => {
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
  const filename = rawName.endsWith('.txt') || rawName.endsWith('.md') ? rawName : `${rawName || 'note'}.txt`;
  const content = String(req.body?.content || '').slice(0, 32000);
  const resolved = resolveConfinedPath(NOTES_DIR, filename);
  if (!resolved) {
    res.status(403).json({ error: 'Invalid filename.' });
    return;
  }

  // Overwriting existing file is Level 2 -> require explicit UI approval.
  if (fs.existsSync(resolved)) {
    const approval = createApproval({
      action: `Overwrite existing note "${filename}"`,
      target: `notes/${filename}`,
      consequences: 'Replaces current file contents (a backup copy will be stored automatically before writing).',
      requiresAdmin: false,
      initiatedBy: req.body?.source || 'desktop',
      kind: 'file_overwrite',
      payload: { filename, content },
    });
    res.status(202).json({ requiresApproval: true, approval });
    return;
  }

  fs.writeFileSync(resolved, content, 'utf-8');
  const files = listWorkspaceFiles();
  broadcast({ type: 'files:updated', payload: files });
  appendLog({
    action: 'Created note in approved folder',
    target: `notes/${filename}`,
    level: 1,
    approvalStatus: 'auto',
    result: `Wrote ${content.length} bytes.`,
    source: req.body?.source || 'desktop',
  });
  res.json({ ok: true, path: `notes/${filename}`, files });
});

app.post('/api/files/delete-request', (req, res) => {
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
    initiatedBy: req.body?.source || 'desktop',
    kind: 'file_delete',
    payload: { relativePath: rel },
  });
  res.status(202).json({ requiresApproval: true, approval });
});

// Safe Command Execution Layer
app.post('/api/commands/run', async (req, res) => {
  const command = String(req.body?.command || '').trim();
  const source = String(req.body?.source || 'desktop') as PendingApproval['initiatedBy'];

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
        : 'Outside the read-only allowlist. Requires explicit UI review; arbitrary shell execution remains disabled.',
      requiresAdmin: check.requiresAdmin,
      initiatedBy: source,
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

// Explicit UI Confirmation Handler for Level 2 Approvals
app.post('/api/approvals/:id/decide', async (req, res) => {
  const approval = db.approvals.find((a) => a.id === req.params.id);
  if (!approval) {
    res.status(404).json({ error: 'Approval request not found.' });
    return;
  }
  if (approval.status !== 'pending') {
    res.status(409).json({ error: `Approval is already ${approval.status}.` });
    return;
  }

  // Enforce Section 10.6: voice alone cannot authorize Level 2 operations.
  const via = String(req.body?.via || 'ui');
  if (via === 'voice') {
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
  approval.resolvedAt = new Date().toISOString();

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
      source: via,
    });
    res.json({ approval });
    return;
  }

  if (db.emergencyStopped) {
    res.status(423).json({ error: 'Emergency stop is active. Cannot execute approved action.' });
    return;
  }

  let outcome = 'Approved and logged.';
  if (approval.kind === 'file_delete' && approval.payload?.relativePath) {
    const rel = String(approval.payload.relativePath);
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
    const filename = String(approval.payload.filename);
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
    source: via,
  });
  res.json({ approval, outcome });
});

app.get('/api/logs/verify', (_req, res) => {
  const verification = verifyLogChain(db.logs);
  res.json(verification);
});

// Device Pairing & Revocation (Android Companion Sync)
app.post('/api/devices/pair/create', (_req, res) => {
  const code = String(crypto.randomInt(100000, 999999));
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  activePairing = { code, expiresAt };
  broadcast({ type: 'pairing:created', payload: activePairing });
  appendLog({
    action: 'Generated device pairing code',
    target: 'android-pairing',
    level: 1,
    approvalStatus: 'auto',
    result: 'Single-use 6-digit code active for 5 minutes.',
    source: 'desktop',
  });
  res.json(activePairing);
});

app.post('/api/devices/pair/redeem', (req, res) => {
  const code = String(req.body?.code || '').trim();
  const name = String(req.body?.name || 'Android Companion').trim().slice(0, 50);
  const platform = req.body?.platform === 'android' ? 'android' : 'web-mobile';

  if (!activePairing || new Date(activePairing.expiresAt).getTime() < Date.now()) {
    res.status(400).json({ error: 'Pairing code expired or not generated on the host.' });
    return;
  }
  if (code !== activePairing.code) {
    appendLog({
      action: 'Invalid pairing code attempt',
      target: name,
      level: 2,
      approvalStatus: 'denied',
      result: 'Rejected mismatched pairing code.',
      source: 'pairing',
    });
    res.status(403).json({ error: 'Invalid pairing code.' });
    return;
  }

  activePairing = null;
  broadcast({ type: 'pairing:created', payload: null });

  const token = crypto.randomBytes(24).toString('base64url');
  const device: PairedDevice = {
    id: `dev_${crypto.randomBytes(5).toString('hex')}`,
    name,
    platform,
    pairedAt: new Date().toISOString(),
    lastSeen: new Date().toISOString(),
    status: 'online',
    notificationsEnabled: true,
  };
  db.devices.unshift(device);
  db.deviceTokenHashes[device.id] = hashToken(token);
  saveState();
  broadcast({ type: 'device:updated', payload: db.devices });
  appendLog({
    action: `Paired companion device: ${name}`,
    target: device.id,
    level: 1,
    approvalStatus: 'approved',
    result: 'Issued session credential hash and synced shared state.',
    source: 'pairing',
  });
  res.json({ device, token });
});

app.delete('/api/devices/:id', (req, res) => {
  const dev = db.devices.find((d) => d.id === req.params.id);
  if (!dev) {
    res.status(404).json({ error: 'Device not found.' });
    return;
  }
  dev.status = 'revoked';
  delete db.deviceTokenHashes[dev.id];
  saveState();
  broadcast({ type: 'device:updated', payload: db.devices });
  appendLog({
    action: `Revoked companion device: ${dev.name}`,
    target: dev.id,
    level: 2,
    approvalStatus: 'approved',
    result: 'Session credential deleted and access terminated.',
    source: 'desktop',
  });
  res.json({ devices: db.devices });
});

app.get('/api/android/export', async (req, res) => {
  try {
    const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
    const host = req.get('x-forwarded-host') || req.get('host') || `localhost:${PORT}`;
    const envUrl = process.env.APP_URL;
    const hostUrl = envUrl && envUrl.startsWith('http') ? envUrl : `${proto}://${host}`;
    const buffer = await generateAndroidProjectZip(hostUrl);
    appendLog({
      action: 'Exported Android companion source bundle',
      target: 'monday-android-companion.zip',
      level: 0,
      approvalStatus: 'auto',
      result: `Generated Kotlin + Jetpack Compose archive pointing to ${hostUrl}`,
      source: 'ui',
    });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="monday-android-companion.zip"');
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Export failed.' });
  }
});

// Live Chat Endpoint (Gemini Interactions API + safety gate)
app.post('/api/chat', async (req, res) => {
  const rawMessage = String(req.body?.message || '').trim();
  const source = (req.body?.source || 'desktop') as ChatMessage['source'];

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
      source: source.includes('android') ? 'android' : 'desktop',
      permissionLevel: 0,
    });
    res.json({ userMsg, reply, halted: true });
    return;
  }

  // Level 3 check before calling the model or performing any action.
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
      source: source.includes('android') ? 'android' : 'desktop',
      permissionLevel: 3,
    });
    res.json({ userMsg, reply, blocked: true });
    return;
  }

  // Quick check if user asks to send an email/message or delete a file -> Level 2 approval queue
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
      kind: 'file_delete',
      payload: { relativePath: rel },
    });
    const reply = appendMessage({
      role: 'assistant',
      content: `Deleting ${rel} is a Level 2 action, ${db.config.ownerName}. I've staged an approval card for you — confirm it explicitly in the interface if you want me to proceed.`,
      source: source.includes('android') ? 'android' : 'desktop',
      permissionLevel: 2,
    });
    res.json({ userMsg, reply, approval });
    return;
  }

  // Detect live research request intent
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
        source: source.includes('android') ? 'android' : 'desktop',
        permissionLevel: 0,
        reportId: r.id,
      });
      res.json({ userMsg, reply, presentReportId: r.id });
      return;
    }
  }

  // Detect presentation command directly
  if (/\b(present|put it on screen|show the report|open report|walk me through)\b/i.test(rawMessage) && db.reports.length > 0) {
    const targetReport = db.reports[0];
    db.activeReportId = targetReport.id;
    saveState();
    broadcast({ type: 'report:active', payload: db.activeReportId });
    const reply = appendMessage({
      role: 'assistant',
      content: `Waking the screen. ${targetReport.headline} is live — ${targetReport.blocks.length} blocks on the HUD and ${targetReport.sources.length} verified references behind it.`,
      source: source.includes('android') ? 'android' : 'desktop',
      permissionLevel: 0,
      reportId: targetReport.id,
    });
    res.json({ userMsg, reply, presentReportId: targetReport.id });
    return;
  }

  // Call real Gemini Interactions API
  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the host. Add it in Settings > Secrets.',
      });
      return;
    }

    const recentHistory = db.messages.slice(-14).map((m) => `${m.role === 'user' ? db.config.ownerName : 'MONDAY'}: ${m.content}`).join('\n');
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
    let searchFallbackUsed = false;

    if (needsLiveSearch) {
      try {
        interaction = await ai.interactions.create({
          model: 'gemini-helium',
          input: contextPrompt,
          system_instruction: buildMondaySystemInstruction(db.config.ownerName, db.memories),
          generation_config: { thinking_level: 'low' },
          tools: [{ type: 'google_search' as const }],
          store: false,
        });
      } catch (searchErr) {
        const errMsg = searchErr instanceof Error ? searchErr.message : String(searchErr);
        console.warn(`[MONDAY Chat] google_search failed (${errMsg.slice(0, 120)}), retrying without grounding`);
        if (/\b429\b|quota|RESOURCE_EXHAUSTED/i.test(errMsg)) {
          searchFallbackUsed = true;
          interaction = await ai.interactions.create({
            model: 'gemini-helium',
            input: `${contextPrompt}\n\nNote: Live web search quota is temporarily unavailable on this API key. Answer directly using your built-in knowledge, and briefly mention if current live data couldn't be looked up.`,
            system_instruction: buildMondaySystemInstruction(db.config.ownerName, db.memories),
            generation_config: { thinking_level: 'low' },
            store: false,
          });
        } else {
          throw searchErr;
        }
      }
    } else {
      interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: contextPrompt,
        system_instruction: buildMondaySystemInstruction(db.config.ownerName, db.memories),
        generation_config: { thinking_level: 'low' },
        store: false,
      });
    }

    const text = interaction.output_text?.trim() || "I heard you, though the response came back empty. Say that again?";
    console.log(`[MONDAY Chat] replied in ${Date.now() - tStart}ms (${text.length} chars, fallback=${searchFallbackUsed})`);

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

    // Opportunistically capture explicit "remember that ..." facts into shared memory
    const rememberMatch = /\bremember(?:\s+that)?\s+(.{6,200})/i.exec(rawMessage);
    if (rememberMatch) {
      const fact = rememberMatch[1].replace(/[.!?]+$/, '').trim();
      db.memories.unshift({
        id: `mem_${crypto.randomBytes(5).toString('hex')}`,
        key: `Note (${new Date().toLocaleDateString()})`,
        value: fact,
        category: 'fact',
        updatedAt: new Date().toISOString(),
      });
      broadcast({ type: 'memory:updated', payload: db.memories });
    }

    const reply = appendMessage({
      role: 'assistant',
      content: text,
      source: source.includes('android') ? 'android' : 'desktop',
      permissionLevel: 0,
      sources: sources.length > 0 ? sources.slice(0, 6) : undefined,
    });

    appendLog({
      action: 'Responded to owner query',
      target: 'gemini-helium',
      level: 0,
      approvalStatus: 'auto',
      result: sources.length > 0
        ? `Replied with ${sources.length} grounded web sources.`
        : searchFallbackUsed
        ? 'Live web search hit quota; replied directly via gemini-helium.'
        : 'Replied with host context.',
      source,
    });

    res.json({ userMsg, reply, searchFallbackUsed });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'AI orchestration error';
    console.error(`[MONDAY Chat] ERROR:`, message);
    appendLog({
      action: 'AI request error',
      target: 'gemini-helium',
      level: 0,
      approvalStatus: 'auto',
      result: 'Failed to complete interaction.',
      error: message,
      source,
    });
    res.status(502).json({ error: message });
  }
});

// Live Research Agent Endpoint (Google Search Grounding -> Structured 12-block HUD Briefing)
app.post('/api/research', async (req, res) => {
  const topic = String(req.body?.topic || '').trim().slice(0, 140);
  const source = String(req.body?.source || 'desktop');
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

  const startMs = Date.now();
  researchAbort = new AbortController();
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
    if (!researchState.active) return;
    const elapsed = Math.floor((Date.now() - startMs) / 1000);
    researchState = {
      ...researchState,
      elapsedSec: elapsed,
      progressPct: Math.min(92, researchState.progressPct + 4),
    };
    broadcast({ type: 'research:progress', payload: researchState });
  }, 1000);

  try {
    // Stage 1: Grounded web research using Google Search tool
    researchState = {
      ...researchState,
      phase: 'QUERYING GROUNDED WEB SOURCES',
      progressPct: 26,
    };
    broadcast({ type: 'research:progress', payload: researchState });

    const grounded = await ai.interactions.create({
      model: 'gemini-helium',
      input: `Research "${topic}" using current, factual sources. Gather concrete findings, statistics/metrics with clear units, key developments, risks or bottlenecks, and notable players. Be thorough and factual.`,
      tools: [{ type: 'google_search' }],
      store: false,
    });

    if (researchAbort?.signal.aborted) {
      throw new Error('Research cancelled by emergency stop.');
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
                  sources.push({ url: safe, title: ann.title || safe });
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

    // Stage 2: Convert factual findings into our structured asymmetric HUD blocks
    const structured = await ai.interactions.create({
      model: 'gemini-helium',
      input: `Transform the following factual research notes on "${topic}" into a crisp briefing JSON object for a dark visual HUD dashboard. Only include facts supported by the notes.\n\nNotes:\n${grounded.output_text || ''}`,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            headline: { type: 'string', description: 'Short 2 to 4 word uppercase headline.' },
            summary: { type: 'string', description: '2 concise spoken-style executive summary sentences.' },
            metricTitle: { type: 'string' },
            metricValue: { type: 'string', description: 'Short crisp figure e.g. $42B or 3.8x or 64%.' },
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
          required: ['headline', 'summary', 'metricTitle', 'metricValue', 'metricCaption', 'narratives', 'bulletsTitle', 'bullets', 'charts'],
        },
      },
      store: false,
    });

    if (researchAbort?.signal.aborted) {
      throw new Error('Research cancelled by emergency stop.');
    }

    const parsed = JSON.parse(structured.output_text || '{}') as {
      headline?: string;
      summary?: string;
      metricTitle?: string;
      metricValue?: string;
      metricCaption?: string;
      narratives?: Array<{ kicker: string; title: string; body: string }>;
      bulletsTitle?: string;
      bullets?: string[];
      charts?: Array<{ kicker: string; title: string; note: string; data: Array<{ label: string; value: number; unit?: string }> }>;
    };

    const blocks: BriefingBlock[] = [];
    const narratives = (parsed.narratives || []).slice(0, 4);
    const charts = (parsed.charts || []).slice(0, 4);

    if (narratives[0]) {
      blocks.push({ id: `n_0`, type: 'narrative', ...narratives[0], sourceIndex: 0, span: 'sm' });
    }
    if (narratives[1]) {
      blocks.push({ id: `n_1`, type: 'narrative', ...narratives[1], sourceIndex: 1, span: 'sm' });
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
    if (charts[0]) {
      blocks.push({ id: 'c_0', type: 'chart', kicker: charts[0].kicker, title: charts[0].title, chartNote: charts[0].note, chartData: charts[0].data.slice(0, 6), span: 'sm' });
    }
    if (charts[1]) {
      blocks.push({ id: 'c_1', type: 'chart', kicker: charts[1].kicker, title: charts[1].title, chartNote: charts[1].note, chartData: charts[1].data.slice(0, 6), span: 'sm' });
    }
    blocks.push({
      id: 'list_0',
      type: 'list',
      kicker: 'Key Takeaways',
      title: (parsed.bulletsTitle || 'CORE SIGNALS').toUpperCase(),
      bullets: (parsed.bullets || []).slice(0, 4),
      span: 'sm',
    });
    if (charts[2]) {
      blocks.push({ id: 'c_2', type: 'chart', kicker: charts[2].kicker, title: charts[2].title, chartNote: charts[2].note, chartData: charts[2].data.slice(0, 6), span: 'sm' });
    }
    if (charts[3]) {
      blocks.push({ id: 'c_3', type: 'chart', kicker: charts[3].kicker, title: charts[3].title, chartNote: charts[3].note, chartData: charts[3].data.slice(0, 6), span: 'sm' });
    }
    blocks.push({
      id: 'metric_0',
      type: 'metric',
      kicker: 'Headline Metric',
      title: (parsed.metricTitle || 'PRIMARY INDICATOR').toUpperCase(),
      metricValue: parsed.metricValue || `${sources.length}`,
      metricCaption: parsed.metricCaption || 'Grounded benchmark derived from retrieved sources.',
      span: 'sm',
    });
    if (narratives[2]) {
      blocks.push({ id: 'n_2', type: 'narrative', ...narratives[2], span: 'sm' });
    }
    if (narratives[3]) {
      blocks.push({ id: 'n_3', type: 'narrative', ...narratives[3], span: 'sm' });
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

    const durationSec = Math.max(1, Math.floor((Date.now() - startMs) / 1000));
    const report: BriefingReport = {
      id: `rep_${crypto.randomBytes(5).toString('hex')}`,
      topic,
      headline: (parsed.headline || topic).toUpperCase(),
      summary: parsed.summary || `Completed grounded research on ${topic}.`,
      createdAt: new Date().toISOString(),
      durationSec,
      blocks,
      sources,
    };

    db.reports.unshift(report);
    if (db.reports.length > 20) db.reports = db.reports.slice(0, 20);
    saveState();

    // Save markdown copy to approved reports directory if permitted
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

    if (researchTimer) {
      clearInterval(researchTimer);
      researchTimer = null;
    }
    researchAbort = null;
    researchState = {
      active: false,
      topic: report.headline,
      phase: 'COMPLETE',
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
      content: `${db.config.ownerName}, your ${topic} report is done. ${blocks.length} blocks, ${sources.length} sources. Want me to put it on screen and walk you through it?`,
      source: source.includes('android') ? 'android' : 'desktop',
      permissionLevel: 0,
      sources: sources.slice(0, 6),
      reportId: report.id,
    });

    appendLog({
      action: `Completed grounded research: ${report.headline}`,
      target: 'google_search',
      level: 0,
      approvalStatus: 'auto',
      result: `${blocks.length} HUD blocks, ${sources.length} sources in ${durationSec}s.`,
      source,
    });

    res.json({ report });
  } catch (err) {
    if (researchTimer) {
      clearInterval(researchTimer);
      researchTimer = null;
    }
    researchAbort = null;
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
app.post('/api/tts', async (req, res) => {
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
    console.log(`[MONDAY TTS] voice=${db.config.voice || 'Kore'} chars=${text.length}`);
    const interaction = await audioAi.interactions.create({
      model: 'gemini-3.8-flash-lite-tts',
      input: [
        {
          type: 'text',
          text,
          annotations: [
            {
              type: 'speech_metadata',
              style: 'Calm, poised, intelligent, articulate personal assistant with subtle dry warmth',
            },
          ],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [
          {
            language: 'en-US',
            voice: db.config.voice || 'Kore',
          },
        ],
      },
      store: false,
    });

    const audio = interaction.output_audio;
    if (!audio?.data) {
      console.error('[MONDAY TTS] ERROR: empty output_audio');
      res.status(502).json({ error: 'TTS model returned no audio payload.' });
      return;
    }
    console.log(`[MONDAY TTS] OK in ${Date.now() - t0}ms mime=${audio.mime_type || 'audio/wav'} b64len=${audio.data.length}`);
    res.json({ audioBase64: audio.data, mimeType: audio.mime_type || 'audio/wav' });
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
