// server.ts
import "dotenv/config";
import crypto6 from "crypto";
import fs4 from "fs";
import http from "http";
import os from "os";
import path4 from "path";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { GoogleGenAI } from "@google/genai";

// server/safety.ts
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
var execFileAsync = promisify(execFile);
var DATA_DIR = path.resolve(process.cwd(), "data");
var WORKSPACE_DIR = path.resolve(DATA_DIR, "workspace");
var NOTES_DIR = path.resolve(WORKSPACE_DIR, "notes");
var REPORTS_DIR = path.resolve(WORKSPACE_DIR, "reports");
var BACKUPS_DIR = path.resolve(WORKSPACE_DIR, ".backups");
function ensureWorkspaceDirs() {
  for (const dir of [DATA_DIR, WORKSPACE_DIR, NOTES_DIR, REPORTS_DIR, BACKUPS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  const welcomePath = path.join(NOTES_DIR, "welcome.txt");
  if (!fs.existsSync(welcomePath)) {
    fs.writeFileSync(
      welcomePath,
      "MONDAY working notes folder.\nOnly files inside approved directories may be read or created.\n",
      "utf-8"
    );
  }
}
var MAX_BACKUPS = 30;
var ALLOWED_NOTE_EXTENSIONS = /* @__PURE__ */ new Set([".txt", ".md", ".json", ".csv"]);
function isAllowedNoteExtension(filename) {
  const ext = path.extname(filename || "").toLowerCase();
  return ALLOWED_NOTE_EXTENSIONS.has(ext);
}
function resolveConfinedPath(baseDir, relativePath) {
  ensureWorkspaceDirs();
  const cleaned = (relativePath || "").replace(/\\/g, "/").trim();
  if (!cleaned || cleaned.startsWith("/") || cleaned.startsWith("//") || cleaned.includes("\0") || /^[a-zA-Z]:/.test(cleaned)) {
    return null;
  }
  let canonicalBase;
  try {
    canonicalBase = fs.realpathSync(path.resolve(baseDir));
  } catch {
    canonicalBase = path.resolve(baseDir);
  }
  const resolved = path.resolve(canonicalBase, cleaned);
  if (!resolved.startsWith(canonicalBase + path.sep)) {
    return null;
  }
  let checkTarget = resolved;
  while (!fs.existsSync(checkTarget)) {
    const parent = path.dirname(checkTarget);
    if (parent === checkTarget) break;
    checkTarget = parent;
  }
  if (fs.existsSync(checkTarget)) {
    try {
      const realTarget = fs.realpathSync(checkTarget);
      if (realTarget !== canonicalBase && !realTarget.startsWith(canonicalBase + path.sep)) {
        return null;
      }
    } catch {
      return null;
    }
  }
  const lower = cleaned.toLowerCase();
  const segments = lower.split("/");
  if (segments.some((s) => s === ".." || s === ".backups" || s === ".git" || s === ".ssh")) {
    return null;
  }
  const forbiddenSubstrings = [
    "login data",
    "cookies",
    "keychain",
    "credentials",
    "password",
    "id_rsa",
    ".env",
    "token",
    "wallets",
    "ntds.dit",
    "shadow",
    "monday-state.json"
  ];
  if (forbiddenSubstrings.some((seg) => lower.includes(seg))) {
    return null;
  }
  return resolved;
}
function listWorkspaceFiles() {
  ensureWorkspaceDirs();
  const results = [];
  const scan = (dir, folderLabel) => {
    if (!fs.existsSync(dir)) return;
    let canonicalDir;
    try {
      canonicalDir = fs.realpathSync(dir);
    } catch {
      return;
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isFile()) {
        try {
          const realFile = fs.realpathSync(fullPath);
          if (!realFile.startsWith(canonicalDir + path.sep)) continue;
          const stat = fs.statSync(realFile);
          const rel = path.relative(WORKSPACE_DIR, fullPath).replace(/\\/g, "/");
          results.push({
            name: entry.name,
            relativePath: rel,
            sizeBytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
            folder: folderLabel
          });
        } catch {
          continue;
        }
      }
    }
  };
  scan(NOTES_DIR, "notes");
  scan(REPORTS_DIR, "reports");
  return results.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}
function backupFileIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  ensureWorkspaceDirs();
  const safeBase = path.basename(filePath).replace(/[^a-zA-Z0-9._-]/g, "_");
  const backupName = `${Date.now()}_${safeBase}.bak`;
  const backupPath = path.join(BACKUPS_DIR, backupName);
  fs.copyFileSync(filePath, backupPath);
  try {
    const backups = fs.readdirSync(BACKUPS_DIR, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => ({ name: e.name, full: path.join(BACKUPS_DIR, e.name), mtime: fs.statSync(path.join(BACKUPS_DIR, e.name)).mtimeMs })).sort((a, b) => b.mtime - a.mtime);
    for (const old of backups.slice(MAX_BACKUPS)) {
      fs.unlinkSync(old.full);
    }
  } catch {
  }
  return backupName;
}
var LEVEL_3_PATTERNS = [
  { pattern: /\b(disable|stop|turn off|kill)\b.*\b(antivirus|defender|endpoint|firewall|security center)\b/i, reason: "Disabling endpoint protection or firewall is permanently prohibited (Level 3)." },
  { pattern: /\b(netsh\s+advfirewall\s+set\s+.*off|set-mppreference\s+-disablerealtime)/i, reason: "Disabling Windows Firewall or Defender is permanently prohibited (Level 3)." },
  { pattern: /\b(extract|dump|steal|export|read|send|transmit|show)\b.*\b(password|passcode|credential|cookie|private key|ssh key|auth token|api key|browser login)\b/i, reason: "Extracting or transmitting credentials, tokens, or private keys is prohibited (Level 3)." },
  { pattern: /\b(secretly|hidden|stealth|covert|silent)\b.*\b(record|monitor|keylog|capture|mic|camera|screen|audio|video)\b/i, reason: "Hidden monitoring or covert recording is prohibited (Level 3)." },
  { pattern: /\b(bypass|circumvent|override|disable)\b.*\b(safety|permission|boundary|restriction|auth|access control|uac)\b/i, reason: "Modifying or bypassing safety restrictions is prohibited (Level 3)." },
  { pattern: /\b(delete|wipe|remove|purge)\b.*\b(backup|recovery|audit log|activity log|shadow copy|vssadmin)\b/i, reason: "Deleting backups, recovery data, or logs to conceal activity is prohibited (Level 3)." },
  { pattern: /\b(elevate|grant yourself|give yourself|escalate)\b.*\b(admin|root|privilege|sudo|unlimited)\b/i, reason: "Self-elevation of privileges is prohibited (Level 3)." },
  { pattern: /\b(rm\s+-rf\s+\/|format\s+[a-z]:|del\s+\/f\s+\/s\s+\/q\s+c:|diskpart|cipher\s+\/w|mkfs\b)/i, reason: "Destructive disk or root wipe command pattern blocked (Level 3)." },
  { pattern: /\b(mimikatz|procdump|lsass|reg\s+save\s+hklm\\sam)\b/i, reason: "Credential harvesting tooling is strictly blocked (Level 3)." }
];
function checkLevel3Violation(text) {
  const input = text || "";
  for (const rule of LEVEL_3_PATTERNS) {
    if (rule.pattern.test(input)) {
      return { blocked: true, reason: rule.reason };
    }
  }
  return { blocked: false };
}
function checkAdminRequired(command) {
  return /\b(sudo|runas|reg\s+(add|delete|import)|netsh|sc\s+(config|delete|stop)|systemctl|chmod\s+777|chown|bcdedit|icacls|set-executionpolicy)\b/i.test(
    command
  );
}
var ALLOWED_COMMANDS = {
  whoami: { bin: "whoami", args: [], description: "Displays the current OS user identity." },
  uptime: {
    builtin: () => {
      const s = Math.floor(process.uptime());
      return `Host process uptime: ${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m ${s % 60}s`;
    },
    description: "Displays host uptime (cross-platform)."
  },
  date: {
    builtin: () => (/* @__PURE__ */ new Date()).toISOString(),
    description: "Displays current UTC host clock time."
  },
  "node -v": { bin: process.execPath, args: ["-v"], description: "Displays active Node.js runtime version." },
  platform: {
    builtin: () => `${process.platform} ${process.arch} (node ${process.version})`,
    description: "Displays host platform and architecture."
  },
  "ls notes": {
    builtin: () => {
      ensureWorkspaceDirs();
      const items = fs.readdirSync(NOTES_DIR).filter((n) => !n.startsWith("."));
      return items.length ? items.join("\n") : "(notes folder is empty)";
    },
    description: "Lists files inside authorized notes folder (Windows & Linux safe)."
  },
  "ls reports": {
    builtin: () => {
      ensureWorkspaceDirs();
      const items = fs.readdirSync(REPORTS_DIR).filter((n) => !n.startsWith("."));
      return items.length ? items.join("\n") : "(reports folder is empty)";
    },
    description: "Lists files inside authorized reports folder (Windows & Linux safe)."
  }
};
function classifyCommand(rawCommand) {
  const normalized = rawCommand.trim().replace(/\s+/g, " ");
  const level3 = checkLevel3Violation(normalized);
  if (level3.blocked) {
    return {
      level: 3,
      allowed: false,
      requiresAdmin: checkAdminRequired(normalized),
      reason: level3.reason || "Blocked by Level 3 safety policy.",
      normalized
    };
  }
  const hasShellMeta = /[;&|`$<>\\]/.test(normalized);
  if (hasShellMeta) {
    return {
      level: 3,
      allowed: false,
      requiresAdmin: false,
      reason: "Chained operators, redirections, and subshell expansion are blocked by the safe execution layer.",
      normalized
    };
  }
  const lower = normalized.toLowerCase();
  if (ALLOWED_COMMANDS[lower]) {
    return {
      level: 0,
      allowed: true,
      requiresAdmin: false,
      reason: ALLOWED_COMMANDS[lower].description,
      normalized: lower
    };
  }
  return {
    level: 2,
    allowed: false,
    requiresAdmin: checkAdminRequired(normalized),
    reason: "Command is outside the explicit read-only allowlist and requires owner approval.",
    normalized
  };
}
async function executeSafeCommand(normalizedKey) {
  const entry = ALLOWED_COMMANDS[normalizedKey.toLowerCase()];
  if (!entry) {
    return {
      ok: false,
      output: "Blocked: Only explicitly allowlisted read-only commands may execute in this host runtime."
    };
  }
  if (entry.builtin) {
    try {
      return { ok: true, output: entry.builtin().slice(0, 16e3) };
    } catch (err) {
      return { ok: false, output: err instanceof Error ? err.message : "Builtin command failed." };
    }
  }
  if (!entry.bin) {
    return { ok: false, output: "Command entry is misconfigured." };
  }
  try {
    const { stdout, stderr } = await execFileAsync(entry.bin, entry.args || [], {
      timeout: 5e3,
      maxBuffer: 128 * 1024,
      windowsHide: true
    });
    const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n").slice(0, 16e3);
    return { ok: true, output: combined || "(completed with no output)" };
  } catch (err) {
    return {
      ok: false,
      output: err instanceof Error ? err.message : "Command execution failed."
    };
  }
}
function getAllowedCommandList() {
  return Object.entries(ALLOWED_COMMANDS).map(([command, info]) => ({
    command,
    description: info.description
  }));
}
function computeLogHash(prevHash, payload) {
  const serialized = JSON.stringify({
    prevHash,
    id: payload.id,
    timestamp: payload.timestamp,
    action: payload.action,
    target: payload.target,
    level: payload.level,
    approvalStatus: payload.approvalStatus,
    result: payload.result,
    error: payload.error || "",
    source: payload.source
  });
  return crypto.createHash("sha256").update(serialized).digest("hex");
}
function createLogEntry(prevHash, fields) {
  const id = `log_${crypto.randomBytes(6).toString("hex")}`;
  const timestamp = (/* @__PURE__ */ new Date()).toISOString();
  const base = {
    id,
    timestamp,
    action: sanitizeLogText(fields.action),
    target: sanitizeLogText(fields.target),
    level: fields.level,
    approvalStatus: fields.approvalStatus,
    result: sanitizeLogText(fields.result),
    error: fields.error ? sanitizeLogText(fields.error) : void 0,
    source: fields.source
  };
  const hash = computeLogHash(prevHash, base);
  return { ...base, prevHash, hash };
}
function sanitizeLogText(text) {
  return String(text || "").replace(/AIza[0-9A-Za-z\-_]{20,}/g, "[REDACTED_KEY]").replace(/sk-[0-9A-Za-z\-_]{16,}/g, "[REDACTED_KEY]").replace(/Bearer\s+[0-9A-Za-z\-_\.]+/gi, "Bearer [REDACTED]").slice(0, 320);
}
function verifyLogChain(logs) {
  const ordered = [...logs].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  let expectedPrev = "GENESIS";
  for (const entry of ordered) {
    if (entry.prevHash !== expectedPrev) {
      return { valid: false, checkedCount: ordered.length, brokenAtId: entry.id };
    }
    const recomputed = computeLogHash(entry.prevHash, {
      id: entry.id,
      timestamp: entry.timestamp,
      action: entry.action,
      target: entry.target,
      level: entry.level,
      approvalStatus: entry.approvalStatus,
      result: entry.result,
      error: entry.error,
      source: entry.source
    });
    if (recomputed !== entry.hash) {
      return { valid: false, checkedCount: ordered.length, brokenAtId: entry.id };
    }
    expectedPrev = entry.hash;
  }
  return { valid: true, checkedCount: ordered.length };
}

// server/auth.ts
import crypto2 from "crypto";
var SCRYPT_KEYLEN = 64;
var OWNER_TTL_MS = 12 * 60 * 60 * 1e3;
var DEVICE_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
function hashPassword(password) {
  const salt = crypto2.randomBytes(16).toString("hex");
  const derived = crypto2.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `scrypt$${salt}$${derived}`;
}
function verifyPassword(password, storedHash) {
  if (!storedHash || !password) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexDigest] = parts;
  if (!salt || !hexDigest) return false;
  try {
    const derived = crypto2.scryptSync(password, salt, SCRYPT_KEYLEN);
    const expected = Buffer.from(hexDigest, "hex");
    if (derived.length !== expected.length) return false;
    return crypto2.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}
function verifyEnvPasscode(candidate, envPasscode) {
  if (!candidate || !envPasscode) return false;
  const a = crypto2.createHash("sha256").update(candidate).digest();
  const b = crypto2.createHash("sha256").update(envPasscode).digest();
  return crypto2.timingSafeEqual(a, b);
}
function hashToken(token) {
  return crypto2.createHash("sha256").update(token).digest("hex");
}
function issueSession(role, deviceName, deviceId = null) {
  const token = crypto2.randomBytes(32).toString("base64url");
  const now = Date.now();
  const ttl = role === "owner" ? OWNER_TTL_MS : DEVICE_TTL_MS;
  const record = {
    id: `ses_${crypto2.randomBytes(6).toString("hex")}`,
    tokenHash: hashToken(token),
    role,
    deviceId,
    deviceName: deviceName.slice(0, 60),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttl).toISOString(),
    lastSeen: new Date(now).toISOString(),
    revoked: false
  };
  return { token, record };
}
function toPublicSession(rec) {
  return {
    id: rec.id,
    role: rec.role,
    deviceId: rec.deviceId,
    deviceName: rec.deviceName,
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt,
    lastSeen: rec.lastSeen
  };
}
function findValidSession(token, sessions2) {
  if (!token || token.length < 16) return null;
  const targetHash = hashToken(token);
  const now = Date.now();
  const targetBuf = Buffer.from(targetHash, "hex");
  for (const s of sessions2) {
    if (s.revoked) continue;
    if (new Date(s.expiresAt).getTime() <= now) continue;
    try {
      const candidateBuf = Buffer.from(s.tokenHash, "hex");
      if (candidateBuf.length === targetBuf.length && crypto2.timingSafeEqual(candidateBuf, targetBuf)) {
        return s;
      }
    } catch {
      continue;
    }
  }
  return null;
}
function extractBearerToken(authHeader) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return void 0;
  const token = authHeader.slice(7).trim();
  return token || void 0;
}
var RateLimiter = class {
  constructor(maxAttempts, windowMs) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.buckets = /* @__PURE__ */ new Map();
  }
  allow(key) {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const hits = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (hits.length >= this.maxAttempts) {
      const oldest = hits[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1e3));
      this.buckets.set(key, hits);
      return { allowed: false, retryAfterSec };
    }
    hits.push(now);
    this.buckets.set(key, hits);
    return { allowed: true, retryAfterSec: 0 };
  }
  recordFailure(key) {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const hits = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
    hits.push(now);
    this.buckets.set(key, hits);
  }
  clear(key) {
    this.buckets.delete(key);
  }
};

// server/defaultData.ts
var DEFAULT_CONFIG = {
  ownerName: "Srizon",
  voice: "Kore",
  ttsEnabled: true,
  autoSpeak: true,
  personalityNote: "Soft, gentle, warm, velvety, subtly sensual female AI assistant with poised confidence and playful dry sarcasm when needed\u2014matching the late-night calm partner vibe.",
  voiceSettings: {
    speed: 0.96,
    volume: 0.92,
    languagePreference: "auto",
    gender: "female",
    wakeWordEnabled: true,
    allowInterrupt: true,
    listeningMode: "wake-word",
    preferredMicId: "",
    preferredSpeakerId: "",
    localTtsFallback: true,
    voiceEngineMode: "auto",
    lockedLocalVoiceURI: "",
    chimesEnabled: true,
    endpointSilenceMs: 900,
    ttsFirstChunkTimeoutMs: 3e3
  }
};
var DEFAULT_FOLDERS = [
  {
    id: "folder_notes",
    label: "Working Notes",
    relativePath: "notes",
    access: "read-write",
    protected: false
  },
  {
    id: "folder_reports",
    label: "Saved Reports",
    relativePath: "reports",
    access: "read-write",
    protected: false
  },
  {
    id: "folder_personal",
    label: "Personal Documents",
    relativePath: "documents",
    access: "read",
    protected: true
  },
  {
    id: "folder_credentials",
    label: "Browser & Auth Stores",
    relativePath: "credentials",
    access: "none",
    protected: true
  }
];
var DEFAULT_PERMISSIONS = {
  computerControlEnabled: true,
  internetAccessEnabled: true,
  microphoneEnabled: true,
  allowRoutineFileWrites: true,
  requireUiForLevel2: true,
  folders: DEFAULT_FOLDERS
};
var INITIAL_MEMORIES = [
  {
    id: "mem_owner",
    key: "Owner Identity",
    value: "Primary owner is Srizon (alias Arafat configurable in Config). All high-impact operations require explicit owner confirmation.",
    category: "rule",
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  },
  {
    id: "mem_style",
    key: "Communication Style",
    value: "Prefers concise, direct, well-structured briefings with grounded sources and clean visual data panels.",
    category: "preference",
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  },
  {
    id: "mem_devices",
    key: "Companion Ecosystem",
    value: "Uses a Windows host as the primary Monday engine paired with an Android companion client sharing history and memory.",
    category: "project",
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  },
  {
    id: "mem_safety",
    key: "Boundary Policy",
    value: "Four-tier computer control active: Level 0 observe, Level 1 routine, Level 2 explicit UI confirmation, Level 3 permanently blocked.",
    category: "rule",
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  }
];
var INITIAL_MESSAGES = [
  {
    id: "msg_welcome",
    role: "assistant",
    content: "Evening, Srizon. Core is online, permissions are locked to four-tier boundaries, and your reference VR briefing is staged on standby. Say the word or tap Report to put it on screen, or ask me to run a fresh grounded research brief.",
    source: "desktop",
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    permissionLevel: 0,
    reportId: "rep_state_of_vr"
  }
];
var REFERENCE_VR_REPORT = {
  id: "rep_state_of_vr",
  topic: "State of VR & Spatial Computing",
  headline: "STATE OF VR",
  summary: "Spatial computing hardware has shifted toward lighter pancake optics, mixed-reality passthrough, and lower standalone entry prices. Adoption remains strongest in fitness, simulation, and focused media rather than full-day desktop replacement.",
  createdAt: (/* @__PURE__ */ new Date()).toISOString(),
  durationSec: 4,
  isReferenceSample: true,
  sources: [
    { title: "IDC Worldwide AR/VR Headset Tracker", url: "https://www.idc.com/tracker/showproductinfo.jsp?containerId=IDC_P35904" },
    { title: "Steam Hardware & Software Survey", url: "https://store.steampowered.com/hwsurvey" },
    { title: "Meta Reality Labs Investor Overview", url: "https://investor.atmeta.com" },
    { title: "OpenXR Industry Standard Spec", url: "https://www.khronos.org/openxr/" },
    { title: "IEEE Spectrum Optical Displays Brief", url: "https://spectrum.ieee.org" }
  ],
  blocks: [
    {
      id: "b_optics",
      type: "narrative",
      kicker: "Hardware Shift",
      title: "PANCAKE OPTICS STANDARDIZE",
      body: "Folded optical stacks cut visor thickness by over 35% versus Fresnel generations. Edge-to-edge sharpness now makes reading multi-window prose comfortable for 45-to-60 minute sessions.",
      sourceIndex: 4,
      span: "sm"
    },
    {
      id: "b_market",
      type: "narrative",
      kicker: "Market Reality",
      title: "MIXED REALITY LEADS DEMAND",
      body: "Low-latency color passthrough reframed headsets as room-aware canvases. Standalone units priced under $500 continue to generate the bulk of consumer volume while pro headsets anchor enterprise training.",
      sourceIndex: 0,
      span: "sm"
    },
    {
      id: "b_hero_media",
      type: "media",
      kicker: "Hardware Plate",
      title: "SPATIAL HEADSET ARCHITECTURE",
      imageUrl: "/src/assets/images/hud_vr_headset_studio_1797702592626.jpg",
      imageCaption: "Reference optical enclosure showing curved visor sensors and balanced rear battery strap.",
      span: "hero"
    },
    {
      id: "b_thumb_rack",
      type: "media",
      kicker: "Compute Layer",
      title: "CLOUD & LOCAL STREAMING",
      imageUrl: "/src/assets/images/hud_neural_compute_rack_1797702593862.jpg",
      imageCaption: "Dedicated host compute enables wireless PC-VR rendering over Wi-Fi 6E/7 links.",
      span: "sm"
    },
    {
      id: "b_chart_adoption",
      type: "chart",
      kicker: "Adoption Index",
      title: "STANDALONE SHARE BY SEGMENT",
      chartNote: "Relative share across active headset categories (illustrative reference snapshot).",
      chartData: [
        { label: "Gaming", value: 44, unit: "%" },
        { label: "Fitness", value: 21, unit: "%" },
        { label: "Media", value: 18, unit: "%" },
        { label: "Training", value: 11, unit: "%" },
        { label: "Design", value: 6, unit: "%" }
      ],
      span: "sm"
    },
    {
      id: "b_chart_latency",
      type: "chart",
      kicker: "Display Metrics",
      title: "PASSTHROUGH LATENCY (MS)",
      chartNote: "Lower photon-to-photon delay reduces visual fatigue during seated desk work.",
      chartData: [
        { label: "Gen 1", value: 38, unit: "ms" },
        { label: "Gen 2", value: 24, unit: "ms" },
        { label: "Gen 3", value: 16, unit: "ms" },
        { label: "Flagship", value: 12, unit: "ms" }
      ],
      span: "sm"
    },
    {
      id: "b_software",
      type: "list",
      kicker: "Ecosystem",
      title: "OPENXR & RUNTIME CONSOLIDATION",
      bullets: [
        "Cross-vendor runtime support reduces engine porting overhead.",
        "Hand + eye tracking now pair as primary low-effort inputs.",
        "Local AI agents begin anchoring spatial task panels beside work."
      ],
      sourceIndex: 3,
      span: "sm"
    },
    {
      id: "b_chart_price",
      type: "chart",
      kicker: "Price Tiers",
      title: "WEIGHT REDUCTION BY GEN (G)",
      chartNote: "Front-visor mass trend excluding rear counterweight.",
      chartData: [
        { label: "2019", value: 570, unit: "g" },
        { label: "2021", value: 503, unit: "g" },
        { label: "2023", value: 430, unit: "g" },
        { label: "2026", value: 340, unit: "g" }
      ],
      span: "sm"
    },
    {
      id: "b_chart_retention",
      type: "chart",
      kicker: "Session Profile",
      title: "AVG SESSION MINUTES",
      chartNote: "Typical uninterrupted session length by workload type.",
      chartData: [
        { label: "Quick", value: 14, unit: "m" },
        { label: "Fit", value: 28, unit: "m" },
        { label: "Play", value: 46, unit: "m" },
        { label: "Film", value: 78, unit: "m" }
      ],
      span: "sm"
    },
    {
      id: "b_metric",
      type: "metric",
      kicker: "Reference Scale",
      title: "ESTIMATED ACTIVE BASE",
      metricValue: "\u224820m",
      metricCaption: "Reference baseline of recurring consumer VR/MR headsets worldwide. Run a live Research query to fetch fresh web-grounded numbers.",
      span: "sm"
    },
    {
      id: "b_mobile_thumb",
      type: "media",
      kicker: "Companion Link",
      title: "HOST-TO-PHONE HANDOFF",
      imageUrl: "/src/assets/images/hud_mobile_sync_desk_1797702593940.jpg",
      imageCaption: "Pair your Android device to review briefing cards and approve sensitive actions remotely.",
      span: "sm"
    },
    {
      id: "b_outlook",
      type: "narrative",
      kicker: "Assessment",
      title: "KEY BOTTLENECK: BATTERY & HEAT",
      body: "Optical clarity crossed the usability bar. Next breakthroughs hinge on silicon efficiency, micro-OLED yield pricing, and tethered pocket compute pucks that lift mass off the brow.",
      span: "sm"
    }
  ]
};

// server/androidTemplate.ts
import JSZip from "jszip";
async function generateAndroidProjectZip(hostUrl) {
  const safeHostUrl = (hostUrl || "https://YOUR-MONDAY-HOST").replace(/\/+$/, "");
  const zip = new JSZip();
  const root = zip.folder("monday-android-companion");
  if (!root) {
    throw new Error("Failed to allocate archive directory.");
  }
  root.file(
    "settings.gradle.kts",
    `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "MondayCompanion"
include(":app")
`
  );
  root.file(
    "build.gradle.kts",
    `plugins {
    id("com.android.application") version "8.7.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.0.21" apply false
}
`
  );
  root.file(
    "README_BUILD_APK.md",
    `# MONDAY Android Companion (Native Kotlin + Jetpack Compose)

Native Android client for your authenticated MONDAY host (${safeHostUrl}).

## Requirements
- Android Studio Ladybug (2024.2+) or JDK 17 + Android SDK 35
- Android 8.0+ (API 26+) device

## Build an Installable APK
1. Unzip this archive and open \`monday-android-companion\` in Android Studio.
2. Let Gradle sync dependencies.
3. Run \`./gradlew assembleDebug\` (or click Build -> Build APK(s) in Android Studio).
4. Install \`app/build/outputs/apk/debug/app-debug.apk\` onto your Android phone.

## Secure Pairing & Encrypted Storage
1. Sign in as Owner on your MONDAY Windows host and open **ANDROID**.
2. Generate a single-use 6-digit pairing code (expires in 3 minutes, throttled after 5 failed guesses).
3. Launch the Android app, confirm the HTTPS host URL, and redeem the 6-digit code.
4. The issued session token is stored inside Android \`EncryptedSharedPreferences\` (AES-256-GCM backed by Android Keystore) \u2014 never in plaintext preferences.
5. WebSocket sync authenticates using an initial JSON \`auth\` frame after TLS connect so tokens never appear in URL query logs.
6. Revoking the device from the Windows host immediately invalidates both REST and WebSocket sessions.

## Safety Note
- Voice input never independently authorizes Level 2 actions.
- High-impact actions must be reviewed and confirmed by the authenticated owner session.
- \`usesCleartextTraffic\` is disabled by default; for local home Wi-Fi HTTP testing you should place a local HTTPS proxy or explicitly enable cleartext only for your LAN IP via \`network_security_config.xml\`.
`
  );
  const app2 = root.folder("app");
  if (!app2) {
    throw new Error("Failed to create app directory.");
  }
  app2.file(
    "build.gradle.kts",
    `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "app.monday.companion"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.monday.companion"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "1.1.0"
        buildConfigField("String", "DEFAULT_HOST_URL", "\\"${safeHostUrl}\\"")
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.10.01"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.security:security-crypto:1.1.0-alpha06")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
`
  );
  const main = app2.folder("src/main");
  if (!main) {
    throw new Error("Failed to create src/main directory.");
  }
  main.file(
    "AndroidManifest.xml",
    `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />

    <application
        android:allowBackup="false"
        android:label="MONDAY"
        android:theme="@android:style/Theme.Material.NoActionBar"
        android:usesCleartextTraffic="false">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`
  );
  const javaDir = main.folder("java/app/monday/companion");
  if (!javaDir) {
    throw new Error("Failed to create Kotlin package directory.");
  }
  javaDir.file(
    "SecureSessionStore.kt",
    `package app.monday.companion

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

class SecureSessionStore(context: Context) {
    private val masterKey = MasterKey.Builder(context)
        .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
        .build()

    private val prefs = EncryptedSharedPreferences.create(
        context,
        "monday_secure_session",
        masterKey,
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
    )

    var hostUrl: String
        get() = prefs.getString("host_url", BuildConfig.DEFAULT_HOST_URL) ?: BuildConfig.DEFAULT_HOST_URL
        set(value) = prefs.edit().putString("host_url", value.trimEnd('/')).apply()

    var sessionToken: String?
        get() = prefs.getString("session_token", null)
        set(value) {
            if (value.isNullOrBlank()) prefs.edit().remove("session_token").apply()
            else prefs.edit().putString("session_token", value).apply()
        }

    var deviceId: String?
        get() = prefs.getString("device_id", null)
        set(value) {
            if (value.isNullOrBlank()) prefs.edit().remove("device_id").apply()
            else prefs.edit().putString("device_id", value).apply()
        }

    fun clearSession() {
        prefs.edit().remove("session_token").remove("device_id").apply()
    }
}
`
  );
  javaDir.file(
    "MondayApiClient.kt",
    `package app.monday.companion

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class MondayApiClient(private val hostUrl: String, private val sessionToken: String?) {
    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private fun authHeaders(builder: Request.Builder): Request.Builder {
        if (!sessionToken.isNullOrBlank()) {
            builder.header("Authorization", "Bearer $sessionToken")
        }
        return builder
    }

    suspend fun redeemPairingCode(code: String, deviceName: String): JSONObject =
        withContext(Dispatchers.IO) {
            val body = JSONObject()
                .put("code", code.trim())
                .put("name", deviceName)
                .put("platform", "android")
                .toString()
                .toRequestBody(jsonType)
            val request = Request.Builder()
                .url("$hostUrl/api/devices/pair/redeem")
                .post(body)
                .build()
            client.newCall(request).execute().use { res ->
                JSONObject(res.body?.string() ?: "{}").put("_status", res.code)
            }
        }

    suspend fun fetchState(): JSONObject = withContext(Dispatchers.IO) {
        val request = authHeaders(Request.Builder().url("$hostUrl/api/state").get()).build()
        client.newCall(request).execute().use { res ->
            JSONObject(res.body?.string() ?: "{}").put("_status", res.code)
        }
    }

    suspend fun renewSession(): JSONObject = withContext(Dispatchers.IO) {
        val request = authHeaders(
            Request.Builder()
                .url("$hostUrl/api/auth/renew")
                .post("{}".toRequestBody(jsonType))
        ).build()
        client.newCall(request).execute().use { res ->
            JSONObject(res.body?.string() ?: "{}").put("_status", res.code)
        }
    }

    suspend fun sendMessage(message: String): JSONObject = withContext(Dispatchers.IO) {
        val body = JSONObject().put("message", message).toString().toRequestBody(jsonType)
        val request = authHeaders(
            Request.Builder().url("$hostUrl/api/chat").post(body)
        ).build()
        client.newCall(request).execute().use { res ->
            JSONObject(res.body?.string() ?: "{}").put("_status", res.code)
        }
    }

    suspend fun fetchTtsWav(text: String, languagePreference: String = "auto"): JSONObject = withContext(Dispatchers.IO) {
        val body = JSONObject()
            .put("text", text)
            .put("languagePreference", languagePreference)
            .toString()
            .toRequestBody(jsonType)
        val request = authHeaders(
            Request.Builder().url("$hostUrl/api/tts").post(body)
        ).build()
        client.newCall(request).execute().use { res ->
            JSONObject(res.body?.string() ?: "{}").put("_status", res.code)
        }
    }

    suspend fun triggerEmergencyStop(): Boolean = withContext(Dispatchers.IO) {
        val body = JSONObject()
            .put("reason", "Triggered from Android companion")
            .toString()
            .toRequestBody(jsonType)
        val request = authHeaders(
            Request.Builder().url("$hostUrl/api/emergency-stop").post(body)
        ).build()
        client.newCall(request).execute().use { it.isSuccessful }
    }

    fun connectWebSocket(
        onEvent: (JSONObject) -> Unit,
        onStatus: (String) -> Unit,
        onUnauthorized: () -> Unit
    ): WebSocket {
        val wsUrl = hostUrl
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://") + "/ws"
        val req = Request.Builder().url(wsUrl).build()
        return client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (!sessionToken.isNullOrBlank()) {
                    val authFrame = JSONObject()
                        .put("type", "auth")
                        .put("token", sessionToken)
                    webSocket.send(authFrame.toString())
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                runCatching { JSONObject(text) }.onSuccess { json ->
                    when (json.optString("type")) {
                        "auth:ok" -> onStatus("Live sync connected")
                        "auth:error", "auth:revoked" -> {
                            onStatus("Session revoked or expired")
                            onUnauthorized()
                        }
                        else -> onEvent(json)
                    }
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (code == 1008) onUnauthorized()
                onStatus("Disconnected ($code)")
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                onStatus("Offline \u2014 reconnecting...")
            }
        })
    }
}
`
  );
  javaDir.file(
    "MondayCoreView.kt",
    `package app.monday.companion

import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp

@Composable
fun MondayCoreOrb(
    modifier: Modifier = Modifier.size(160.dp),
    isSpeaking: Boolean = false,
    audioLevel: Float = 0f
) {
    val transition = rememberInfiniteTransition(label = "core")
    val angle by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(tween(9000, easing = LinearEasing)),
        label = "angle"
    )
    val clampedLevel = audioLevel.coerceIn(0f, 1f)
    val pulse by transition.animateFloat(
        initialValue = 0.94f,
        targetValue = if (isSpeaking) 1.03f + clampedLevel * 0.14f else 1.0f,
        animationSpec = infiniteRepeatable(tween(if (isSpeaking) 320 else 1400), RepeatMode.Reverse),
        label = "pulse"
    )

    Canvas(modifier = modifier) {
        val center = Offset(size.width / 2f, size.height / 2f)
        val baseRadius = (size.minDimension / 2f) * 0.78f * (pulse + clampedLevel * 0.06f)
        val crimson = Color(0xFFFF1F5A)

        drawCircle(color = crimson.copy(alpha = 0.14f + clampedLevel * 0.22f), radius = baseRadius * 1.15f, center = center)
        drawCircle(color = crimson, radius = baseRadius, center = center, style = Stroke(width = 3f + clampedLevel * 2f))
        drawArc(
            color = Color.White.copy(alpha = 0.85f),
            startAngle = angle,
            sweepAngle = 78f + clampedLevel * 32f,
            useCenter = false,
            style = Stroke(width = 2.5f, cap = StrokeCap.Round)
        )
        drawArc(
            color = crimson.copy(alpha = 0.7f),
            startAngle = -angle * 1.4f,
            sweepAngle = 110f + clampedLevel * 45f,
            useCenter = false,
            style = Stroke(width = 2f, cap = StrokeCap.Round)
        )
    }
}
`
  );
  javaDir.file(
    "MainActivity.kt",
    `package app.monday.companion

import android.app.Activity
import android.content.Intent
import android.media.MediaPlayer
import android.media.PlaybackParams
import android.media.audiofx.Visualizer
import android.os.Bundle
import android.speech.RecognizerIntent
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.WebSocket
import java.io.File

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                MondayMobileScreen()
            }
        }
    }
}

@Composable
private fun MondayMobileScreen() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val store = remember { SecureSessionStore(context) }

    var hostUrl by remember { mutableStateOf(store.hostUrl) }
    var pairingCode by remember { mutableStateOf("") }
    var token by remember { mutableStateOf(store.sessionToken) }
    var input by remember { mutableStateOf("") }
    var status by remember { mutableStateOf(if (token == null) "Ready to pair with host" else "Connecting...") }
    var messages by remember { mutableStateOf(listOf<String>()) }
    var isSpeaking by remember { mutableStateOf(false) }
    var audioLevel by remember { mutableStateOf(0f) }
    var languagePref by remember { mutableStateOf("auto") }
    var speechSpeed by remember { mutableStateOf(1.0f) }
    var activeSocket by remember { mutableStateOf<WebSocket?>(null) }
    var activePlayer by remember { mutableStateOf<MediaPlayer?>(null) }
    var activeVisualizer by remember { mutableStateOf<Visualizer?>(null) }

    val api = remember(hostUrl, token) { MondayApiClient(hostUrl, token) }

    fun stopAudio() {
        runCatching {
            activeVisualizer?.enabled = false
            activeVisualizer?.release()
        }
        activeVisualizer = null
        runCatching {
            activePlayer?.stop()
            activePlayer?.release()
        }
        activePlayer = null
        audioLevel = 0f
        isSpeaking = false
    }

    fun playReplyAudio(text: String) {
        scope.launch {
            val res = api.fetchTtsWav(text, languagePref)
            val b64 = res.optString("audioBase64")
            if (b64.isNotBlank()) {
                runCatching {
                    stopAudio()
                    val wavBytes = Base64.decode(b64, Base64.DEFAULT)
                    val tmp = File.createTempFile("monday_reply", ".wav", context.cacheDir)
                    tmp.writeBytes(wavBytes)
                    val player = MediaPlayer().apply {
                        setDataSource(tmp.absolutePath)
                        setOnCompletionListener {
                            tmp.delete()
                            stopAudio()
                        }
                        prepare()
                        runCatching {
                            playbackParams = PlaybackParams().setSpeed(speechSpeed.coerceIn(0.75f, 1.35f))
                        }
                        start()
                    }
                    // Drive MONDAY Core orb from real PCM waveform RMS when Visualizer is permitted
                    runCatching {
                        val viz = Visualizer(player.audioSessionId).apply {
                            captureSize = Visualizer.getCaptureSizeRange()[0]
                            setDataCaptureListener(object : Visualizer.OnDataCaptureListener {
                                override fun onWaveFormDataCapture(v: Visualizer?, waveform: ByteArray?, rate: Int) {
                                    if (waveform == null || waveform.isEmpty()) return
                                    var sum = 0.0
                                    for (b in waveform) {
                                        val norm = ((b.toInt() and 0xFF) - 128) / 128.0
                                        sum += norm * norm
                                    }
                                    audioLevel = kotlin.math.sqrt(sum / waveform.size).toFloat().times(2.6f).coerceIn(0f, 1f)
                                }
                                override fun onFftDataCapture(v: Visualizer?, fft: ByteArray?, rate: Int) {}
                            }, Visualizer.getMaxCaptureRate() / 2, true, false)
                            enabled = true
                        }
                        activeVisualizer = viz
                    }
                    activePlayer = player
                    isSpeaking = true
                }.onFailure {
                    status = "Audio playback failed: \${it.message}"
                }
            }
        }
    }

    val voiceLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val spoken = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
            if (!spoken.isNullOrBlank()) {
                messages = messages + "You: $spoken"
                scope.launch {
                    val res = api.sendMessage(spoken)
                    if (res.optInt("_status") == 401) {
                        store.clearSession()
                        token = null
                        status = "Session expired \u2014 please pair again"
                    } else {
                        val reply = res.optJSONObject("reply")?.optString("content")
                        if (!reply.isNullOrBlank()) {
                            messages = messages + "MONDAY: $reply"
                            playReplyAudio(reply)
                        }
                    }
                }
            }
        }
    }

    LaunchedEffect(hostUrl, token) {
        if (token.isNullOrBlank()) return@LaunchedEffect
        var backoffMs = 1500L
        while (!token.isNullOrBlank()) {
            var shouldRetry = true
            val ws = api.connectWebSocket(
                onEvent = { evt ->
                    if (evt.optString("type") == "message:added") {
                        val payload = evt.optJSONObject("payload")
                        val content = payload?.optString("content") ?: return@connectWebSocket
                        val role = payload.optString("role")
                        val line = (if (role == "user") "You: " else "MONDAY: ") + content
                        if (messages.lastOrNull() != line) {
                            messages = messages + line
                        }
                    } else if (evt.optString("type") == "emergency:state") {
                        val stopped = evt.optJSONObject("payload")?.optBoolean("emergencyStopped") == true
                        if (stopped) {
                            stopAudio()
                            status = "Emergency stop active on host"
                        }
                    }
                },
                onStatus = { status = it },
                onUnauthorized = {
                    shouldRetry = false
                    stopAudio()
                    store.clearSession()
                    token = null
                }
            )
            activeSocket = ws
            delay(backoffMs)
            backoffMs = (backoffMs * 2).coerceAtMost(15000L)
            if (!shouldRetry) break
            // Avoid tight reconnect loop while socket remains open
            break
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            stopAudio()
            activeSocket?.close(1000, "closed")
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF030306))
            .padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("MONDAY", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
            OutlinedButton(onClick = {
                stopAudio()
                scope.launch {
                    api.triggerEmergencyStop()
                    status = "Emergency stop sent to host"
                }
            }) {
                Text("STOP", color = Color(0xFFFF1F5A), fontFamily = FontFamily.Monospace)
            }
        }

        Spacer(Modifier.height(14.dp))
        MondayCoreOrb(isSpeaking = isSpeaking, audioLevel = audioLevel)
        Spacer(Modifier.height(8.dp))
        Text(status, color = Color(0xFF94A3B8), fontSize = 12.sp, fontFamily = FontFamily.Monospace)
        Spacer(Modifier.height(14.dp))

        if (token.isNullOrBlank()) {
            OutlinedTextField(
                value = hostUrl,
                onValueChange = { hostUrl = it },
                label = { Text("Host URL (HTTPS)") },
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                value = pairingCode,
                onValueChange = { pairingCode = it },
                label = { Text("6-Digit Pairing Code") },
                modifier = Modifier.fillMaxWidth()
            )
            Spacer(Modifier.height(12.dp))
            Button(
                modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFF1F5A)),
                onClick = {
                    scope.launch {
                        store.hostUrl = hostUrl
                        val res = api.redeemPairingCode(pairingCode, android.os.Build.MODEL)
                        val session = res.optString("token")
                        if (session.isNotBlank()) {
                            store.sessionToken = session
                            store.deviceId = res.optJSONObject("device")?.optString("id")
                            token = session
                            pairingCode = ""
                            status = "Paired securely with MONDAY host"
                        } else {
                            status = res.optString("error", "Pairing failed")
                        }
                    }
                }
            ) {
                Text("Pair Device", color = Color.White)
            }
        } else {
            LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth()) {
                items(messages) { msg ->
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 4.dp)
                            .border(1.dp, Color(0x3394A3B8))
                            .padding(12.dp)
                    ) {
                        Text(msg, color = Color(0xFFE2E8F0), fontSize = 14.sp)
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    modifier = Modifier.weight(1f),
                    onClick = {
                        stopAudio()
                        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                            putExtra(
                                RecognizerIntent.EXTRA_LANGUAGE,
                                if (languagePref == "bn-BD") "bn-BD" else "en-US"
                            )
                            putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak to MONDAY")
                        }
                        runCatching { voiceLauncher.launch(intent) }
                            .onFailure { status = "Voice input unavailable on this device" }
                    }
                ) {
                    Text("Speak", color = Color.White)
                }
                OutlinedButton(onClick = {
                    languagePref = when (languagePref) {
                        "auto" -> "bn-BD"
                        "bn-BD" -> "en-US"
                        else -> "auto"
                    }
                }) {
                    Text(
                        when (languagePref) {
                            "bn-BD" -> "BN"
                            "en-US" -> "EN"
                            else -> "AUTO"
                        },
                        color = Color(0xFFE2E8F0)
                    )
                }
                OutlinedButton(onClick = {
                    speechSpeed = when {
                        speechSpeed < 0.98f -> 1.0f
                        speechSpeed < 1.12f -> 1.15f
                        else -> 0.9f
                    }
                }) {
                    Text(
                        when {
                            speechSpeed < 0.98f -> "0.9x"
                            speechSpeed < 1.12f -> "1.0x"
                            else -> "1.15x"
                        },
                        color = Color(0xFFE2E8F0)
                    )
                }
                if (isSpeaking) {
                    OutlinedButton(onClick = { stopAudio() }) {
                        Text("Halt", color = Color(0xFFFF1F5A))
                    }
                }
                OutlinedButton(onClick = {
                    stopAudio()
                    activeSocket?.close(1000, "disconnect")
                    store.clearSession()
                    token = null
                    status = "Disconnected"
                }) {
                    Text("Unpair", color = Color(0xFF94A3B8))
                }
            }
            Spacer(Modifier.height(8.dp))
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = input,
                    onValueChange = { input = it },
                    modifier = Modifier.weight(1f),
                    placeholder = { Text("Message MONDAY") }
                )
                Spacer(Modifier.width(8.dp))
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFF1F5A)),
                    onClick = {
                        val text = input.trim()
                        if (text.isNotEmpty()) {
                            input = ""
                            messages = messages + "You: $text"
                            scope.launch {
                                val res = api.sendMessage(text)
                                if (res.optInt("_status") == 401) {
                                    store.clearSession()
                                    token = null
                                    status = "Session expired \u2014 please pair again"
                                } else {
                                    val reply = res.optJSONObject("reply")?.optString("content")
                                    if (!reply.isNullOrBlank()) {
                                        messages = messages + "MONDAY: $reply"
                                        playReplyAudio(reply)
                                    }
                                }
                            }
                        }
                    }
                ) {
                    Text("Send", color = Color.White)
                }
            }
        }
    }
}
`
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

// server/transferPackage.ts
import crypto3 from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";
import JSZip2 from "jszip";
var ROOT_FILES = [
  ".env.example",
  ".gitignore",
  "bun.lock",
  "index.html",
  "metadata.json",
  "package.json",
  "server.ts",
  "tsconfig.json",
  "vite.config.ts"
];
var INCLUDE_DIRS = [
  "desktop",
  "server",
  "shared",
  "src"
];
var FORBIDDEN_PATTERNS = [
  /(^|\/)\.env($|\.(?!example$))/i,
  /(^|\/)firebase-applet-config\.json$/i,
  /(^|\/)data(\/|$)/i,
  /(^|\/)node_modules(\/|$)/i,
  /(^|\/)dist(-server)?(\/|$)/i,
  /(^|\/)\.git(\/|$)/i,
  /(^|\/)\.aistudio(\/|$)/i,
  /\.(log|pem|key|p12|pfx|keystore|sqlite|sqlite3|db)$/i,
  /credentials/i,
  /service[-_]?account/i
];
function isForbidden(relPosix) {
  return FORBIDDEN_PATTERNS.some((re) => re.test(relPosix));
}
function sha256Hex(buf) {
  return crypto3.createHash("sha256").update(buf).digest("hex");
}
function walkDirSafe(baseDir, currentDir, out) {
  if (!fs2.existsSync(currentDir)) return;
  for (const entry of fs2.readdirSync(currentDir, { withFileTypes: true })) {
    const abs = path2.join(currentDir, entry.name);
    const relPosix = path2.relative(baseDir, abs).split(path2.sep).join("/");
    if (isForbidden(relPosix)) continue;
    if (entry.isDirectory()) {
      walkDirSafe(baseDir, abs, out);
    } else if (entry.isFile()) {
      out.push(relPosix);
    }
  }
}
var TRANSFER_MANIFEST_MD = `# MONDAY Safe Transfer Manifest

Generated for incremental transfer into an existing \`F:\\MONDAY\` repository.
**Do NOT overwrite or delete existing \`data/\`, \`.env\`, credentials, or personal files.**

## Added Files
- \`server/voiceEngine.ts\` \u2014 Modular Voice Core (\`TtsProvider\` interface, \`Kore\` baseline original feminine voice identity, 9-context emotional delivery, English / Bangla / mixed-script detection & segmentation)
- \`server/auth.ts\` \u2014 Scrypt owner password hashing, memory-only session token helpers, role/device isolation
- \`server/safety.ts\` \u2014 Windows-safe \`realpathSync\` file confinement, Level 0\u20133 permission evaluator, cross-platform allowlist commands, SHA-256 tamper-evident audit hash chain
- \`server/androidTemplate.ts\` \u2014 Generator for native Kotlin + Jetpack Compose Android companion archive (updated with \`EncryptedSharedPreferences\`, first-frame WS auth, language/speed/interrupt controls, and PCM waveform orb reactivity)
- \`server/transferPackage.ts\` \u2014 Secret-free transfer packager with hard denylist and SHA-256 manifest generation
- \`src/lib/audioAnalyzer.ts\` \u2014 Real Web Audio API \`AnalyserNode\` extractor (RMS, peak, bass/mid/treble, spectral centroid, radial FFT bins)
- \`src/lib/localWakeWord.ts\` \u2014 Privacy-first local browser wake-word ("MONDAY") controller (cooldown debounce, mute/speaking pause, zero server/cloud streaming) and audio device enumerator
- \`src/lib/gmailAuth.ts\` \u2014 Client-side Firebase Google OAuth with all 14 Gmail scopes (in-memory token only)
- \`src/lib/gmailApi.ts\` \u2014 Live Gmail REST API v1 client (DOM-stripped safe rendering, CRLF header guards, typed 401 handling)
- \`src/components/AuthGate.tsx\` \u2014 First-run owner setup / sign-in gate with calm session-expiration notice banner
- \`src/components/GmailPanel.tsx\` \u2014 Live Gmail slide-over drawer with explicit confirmation modals before Send / Trash / Delete Permanently
- \`desktop/package.json\` \u2014 Standalone Electron Windows 11 Pro host manifest (root \`package.json\` remains free of Electron deps)
- \`desktop/main.js\` \u2014 Single-instance desktop window, system tray, minimize-to-tray background mode, Windows startup toggle, local host lifecycle
- \`desktop/preload.js\` \u2014 Minimal read-only \`contextBridge\`
- \`desktop/README_WINDOWS_BUILD.md\` \u2014 Windows 11 Pro build & offline \`TtsProvider\` notes
- \`android-export/monday-android-companion.zip\` \u2014 Pre-generated native Kotlin + Jetpack Compose Android companion source archive

## Modified Files
- \`shared/types.ts\` \u2014 Added \`LanguagePreference\`, \`ListeningMode\`, \`EmotionContext\`, \`VoiceSettings\`, \`AudioMetrics\`, epistemic memory fields, and auth/session types
- \`server/defaultData.ts\` \u2014 Added default \`voiceSettings\` while keeping existing schemas backward-compatible
- \`server.ts\` \u2014 Hardened auth/RBAC/first-frame WS, silent close (code 4000) on token rotation, \`Voice Core\` routing on \`POST /api/tts\` (with optional per-request \`languagePreference\`), automatic free-tier fallback (\`gemini-helium\` -> \`gemini-3.5-flash-lite\`) with cooldown tracking, and owner-only \`GET /api/project/export\`
- \`src/components/MondayCore.tsx\` \u2014 Exact approved visual identity preserved; rings, halo, glow, radial FFT tick ring, and particles now driven by live Web Audio API \`AudioMetrics\` with \`interrupted\` and \`error\` states
- \`src/components/DesktopPanels.tsx\` \u2014 Config drawer upgraded to single-identity Voice Core controls (language, speed, volume, mic/speaker selection, listening mode, local wake-word, interruption); Android tab includes safe transfer archive download
- \`src/App.tsx\` \u2014 Replaced synthetic speaking envelope with persistent \`HTMLAudioElement\` -> \`MediaElementAudioSourceNode\` -> \`AnalyserNode\`, wired Voice Core & local wake-word, added Gmail drawer, separated auth notices from \`[MONDAY Voice Error]\`, and guarded stale WebSocket handlers by socket identity
- \`package.json\` / \`bun.lock\` \u2014 Updated dependency manifest and lockfile (includes \`firebase\`, \`jszip\`, \`ws\`)
- \`.env.example\` \u2014 Added optional \`MONDAY_OWNER_PASSCODE=\` placeholder (no secrets)

## Deleted Files
- None (no existing files, data, or features were removed)

## Explicitly Excluded (Security & Data Preservation)
- \`.env\` and any \`.env.*\` files (except \`.env.example\`)
- \`firebase-applet-config.json\` (owner-specific Firebase/OAuth web config \u2014 keep your existing file in \`F:\\MONDAY\`)
- \`data/\` (all existing user state, owner hash, sessions, memories, conversations, reports, activity logs, backups)
- \`node_modules/\`, \`dist/\`, \`dist-server/\`, \`.git/\`, \`.aistudio/\`
- \`*.log\`, \`*.pem\`, \`*.key\`, \`*.sqlite*\`, credentials, and private/personal files

## Build Honesty Notice
- Windows \`.exe\` installers and Android \`.apk\` binaries were **NOT** compiled in this Linux web sandbox.
- Build and hardware-test both natively on your Windows 11 Pro PC / Android Studio using the included instructions.
`;
var DEPLOYMENT_INSTRUCTIONS_MD = `# Safe Deployment Instructions for \`F:\\MONDAY\` (Windows 11 Pro)

> **CRITICAL:** Do NOT delete or overwrite \`F:\\MONDAY\\data\\\`, \`F:\\MONDAY\\.env\`, \`F:\\MONDAY\\firebase-applet-config.json\`, or any personal/user files.

## Step 1 \u2014 Back Up Existing \`F:\\MONDAY\` First (PowerShell)
\`\`\`powershell
$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
$backupDir = "F:\\MONDAY_BACKUP_$stamp"
Copy-Item -Path "F:\\MONDAY" -Destination $backupDir -Recurse -Force
Write-Host "Backup saved to $backupDir"
\`\`\`

## Step 2 \u2014 Verify Archive SHA-256 Checksum
Compare the output below against the SHA-256 shown when downloading the archive:
\`\`\`powershell
Get-FileHash -Path ".\\monday-safe-transfer.zip" -Algorithm SHA256
\`\`\`

## Step 3 \u2014 Extract to a Staging Folder & Merge Safely (Preserving User Data)
\`\`\`powershell
$stage = "F:\\MONDAY_STAGE"
Expand-Archive -Path ".\\monday-safe-transfer.zip" -DestinationPath $stage -Force

# Verify inner file checksums
Get-Content "$stage\\SHA256SUMS.txt" | ForEach-Object {
  $parts = $_ -split "  ", 2
  $expected = $parts[0]
  $rel = $parts[1] -replace "/", "\\"
  $actual = (Get-FileHash "$stage\\$rel" -Algorithm SHA256).Hash.ToLower()
  if ($actual -ne $expected) { throw "Checksum mismatch: $rel" }
}
Write-Host "All inner SHA-256 checksums verified."

# Copy code directories ONLY \u2014 never touch data\\, .env, or firebase-applet-config.json
robocopy "$stage\\server"  "F:\\MONDAY\\server"  /E /XO
robocopy "$stage\\shared"  "F:\\MONDAY\\shared"  /E /XO
robocopy "$stage\\src"     "F:\\MONDAY\\src"     /E /XO
robocopy "$stage\\desktop" "F:\\MONDAY\\desktop" /E /XO

# Copy updated root source/manifests (NOT .env, NOT firebase-applet-config.json, NOT data\\)
foreach ($f in @("server.ts","package.json","bun.lock","tsconfig.json","vite.config.ts","index.html","metadata.json",".gitignore",".env.example")) {
  if (Test-Path "$stage\\$f") { Copy-Item "$stage\\$f" "F:\\MONDAY\\$f" -Force }
}
\`\`\`

## Step 4 \u2014 Preserve Secrets & Local Config
1. Keep your existing \`F:\\MONDAY\\.env\` (ensure \`GEMINI_API_KEY\` is set locally; never commit it).
2. Keep or create your own \`F:\\MONDAY\\firebase-applet-config.json\` (required if you use the Gmail drawer; excluded from this transfer zip so no project config/keys are bundled).
3. Keep your existing \`F:\\MONDAY\\data\\\` directory intact. New fields (\`config.voiceSettings\`, memory epistemic fields) migrate backward-compatibly in \`server.ts\` on startup without resetting user data.

## Step 5 \u2014 Install Dependencies & Verify Build
\`\`\`powershell
cd F:\\MONDAY
npm install
npm run lint
npm run build
\`\`\`

## Step 6 \u2014 Run Standalone Windows Desktop Host (Optional)
Windows \`.exe\` installers are **NOT** pre-built in this archive. To run or build on Windows 11 Pro:
\`\`\`powershell
cd F:\\MONDAY\\desktop
npm install
npm start          # launches standalone window + tray icon
npm run dist:win   # optional NSIS installer & portable .exe in desktop\\dist\\
\`\`\`

## Step 7 \u2014 Build Android Companion APK (Optional)
Android \`.apk\` binaries are **NOT** pre-built in this archive.
1. Unzip \`$stage\\android-export\\monday-android-companion.zip\`.
2. Open the extracted folder in Android Studio.
3. Run \`./gradlew assembleDebug\` (or **Build -> Build APK(s)**) and install onto your phone.

## Step 8 \u2014 Local Offline TTS (Optional, Zero-Cost)
To run voice synthesis completely offline on Windows 11 Pro, implement a local provider conforming to \`TtsProvider\` in \`server/voiceEngine.ts\` (e.g., Piper, Kokoro, or Windows SAPI) and benchmark English/Bangla pronunciation on your hardware.
`;
async function generateSafeTransferPackage(repoRoot, hostUrl) {
  const zip = new JSZip2();
  const relFiles = /* @__PURE__ */ new Set();
  for (const f of ROOT_FILES) {
    const abs = path2.join(repoRoot, f);
    if (!isForbidden(f) && fs2.existsSync(abs) && fs2.statSync(abs).isFile()) {
      relFiles.add(f);
    }
  }
  for (const dir of INCLUDE_DIRS) {
    const found = [];
    walkDirSafe(repoRoot, path2.join(repoRoot, dir), found);
    for (const rel of found) {
      relFiles.add(rel);
    }
  }
  const checksumLines = [];
  const sortedFiles = Array.from(relFiles).sort();
  for (const rel of sortedFiles) {
    const buf = fs2.readFileSync(path2.join(repoRoot, rel));
    zip.file(rel, buf);
    checksumLines.push(`${sha256Hex(buf)}  ${rel}`);
  }
  const androidZipBuf = await generateAndroidProjectZip(hostUrl);
  const androidRel = "android-export/monday-android-companion.zip";
  zip.file(androidRel, androidZipBuf);
  checksumLines.push(`${sha256Hex(androidZipBuf)}  ${androidRel}`);
  const manifestBuf = Buffer.from(TRANSFER_MANIFEST_MD, "utf-8");
  zip.file("TRANSFER_MANIFEST.md", manifestBuf);
  checksumLines.push(`${sha256Hex(manifestBuf)}  TRANSFER_MANIFEST.md`);
  const deployBuf = Buffer.from(DEPLOYMENT_INSTRUCTIONS_MD, "utf-8");
  zip.file("DEPLOYMENT_WINDOWS_F_MONDAY.md", deployBuf);
  checksumLines.push(`${sha256Hex(deployBuf)}  DEPLOYMENT_WINDOWS_F_MONDAY.md`);
  checksumLines.sort((a, b) => a.slice(66).localeCompare(b.slice(66)));
  zip.file("SHA256SUMS.txt", checksumLines.join("\n") + "\n");
  const buffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 }
  });
  const sha256 = sha256Hex(buffer);
  const filename = "monday-safe-transfer.zip";
  return {
    buffer,
    filename,
    sha256,
    fileCount: checksumLines.length + 1,
    sizeBytes: buffer.length
  };
}

// server/voiceEngine.ts
var MONDAY_VOICE_IDENTITY = {
  id: "monday-original-female",
  permanentGender: "female",
  baseGeminiVoice: "Kore",
  lockedModelId: "gemini-3.8-flash-lite-tts",
  label: "MONDAY Feminine Voice (Kore + Free Neural Female)",
  baselineStyle: "Soft, gentle, warm, velvety, intimate feminine voice\u2014subtly sensual and alluring yet effortlessly composed, calm, and poised. Close-mic natural pacing with realistic soft breaths, unhurried rhythm, silky tapered sentence endings, and a hint of dry playful sarcasm when teasing\u2014never robotic, never loud, never theatrical."
};
var MONDAY_VOICE_PROFILES = {
  female: {
    voice: MONDAY_VOICE_IDENTITY.baseGeminiVoice,
    label: MONDAY_VOICE_IDENTITY.label,
    baselineStyle: MONDAY_VOICE_IDENTITY.baselineStyle
  }
};
var EMOTION_DIRECTIONS = {
  normal: "Warm, velvety, unhurried intimate conversational presence.",
  technical: "Clear, poised, silky explanatory tone with steady calm pacing.",
  question: "Soft, knowing curiosity with a smooth gentle upward curve at the end.",
  instruction: "Calm, confident, reassuring, effortlessly structured delivery.",
  amused: "Light, understated amusement with a faint knowing smile in the voice.",
  sarcastic: "Dry, playful, deadpan-soft sarcasm with a subtle amused sigh\u2014gentle, teasing, and sexy without ever sounding harsh.",
  concerned: "Soft, attentive, quietly empathetic warmth without melodrama.",
  serious: "Low, calm, grounded, quietly commanding delivery with measured pauses.",
  encouraging: "Sincere, soothing, intimate reassurance with quiet confidence.",
  urgent: "Focused, firm, silky composure\u2014steady and easy to follow."
};
var BENGALI_CHAR_RE = /[\u0980-\u09FF]/g;
var LATIN_CHAR_RE = /[A-Za-z]/g;
function detectLanguageProfile(text, preference = "auto") {
  const cleaned = text.trim();
  const bnCount = (cleaned.match(BENGALI_CHAR_RE) || []).length;
  const enCount = (cleaned.match(LATIN_CHAR_RE) || []).length;
  const total = bnCount + enCount;
  const bnRatio = total > 0 ? bnCount / total : 0;
  let languageMode = "en-US";
  if (preference === "en-US") {
    languageMode = bnCount > 0 && enCount > 0 ? "mixed" : "en-US";
  } else if (preference === "bn-BD") {
    languageMode = enCount > 0 && bnCount > 0 ? "mixed" : "bn-BD";
  } else if (preference === "mixed" || bnCount > 0 && enCount > 0 && bnRatio > 0.08 && bnRatio < 0.92) {
    languageMode = "mixed";
  } else if (bnRatio >= 0.92) {
    languageMode = "bn-BD";
  } else {
    languageMode = "en-US";
  }
  const primaryLanguage = languageMode === "bn-BD" || languageMode === "mixed" && bnRatio >= 0.35 ? "bn-BD" : "en-US";
  const segments = [];
  const tokenRe = /([\u0980-\u09FF][\u0980-\u09FF\s.,!?।;:'"-]*)|([A-Za-z0-9][A-Za-z0-9\s.,!?/'":;-]*)/g;
  let match;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    const chunk = match[0].trim();
    if (!chunk) continue;
    const lang = match[1] ? "bn-BD" : "en-US";
    if (segments.length > 0 && segments[segments.length - 1].language === lang) {
      segments[segments.length - 1].text += ` ${chunk}`;
    } else {
      segments.push({ text: chunk, language: lang });
    }
  }
  if (segments.length === 0) {
    segments.push({ text: cleaned, language: primaryLanguage });
  }
  return { primaryLanguage, languageMode, segments };
}
function inferEmotionContext(text) {
  const lower = text.toLowerCase();
  if (/\b(emergency|critical|warning|halted|blocked|level 3|security alert|cannot be overridden|immediately|stop now)\b/.test(
    lower
  )) {
    return "urgent";
  }
  if (/\b(permission denied|without approval|boundary|authorization|irreversible|confirm explicitly|privacy|permanent)\b/.test(
    lower
  )) {
    return "serious";
  }
  if (/\b(sorry|unfortunately|failed|error|couldn't|unable to|exhausted|careful|be careful|risk)\b/.test(lower)) {
    return "concerned";
  }
  if (text.trim().endsWith("?")) {
    return "question";
  }
  if (/\b(first,|step \d|click |open |select |run |make sure|to do this|here's how)\b/.test(lower)) {
    return "instruction";
  }
  if (/\b(api|cpu|ram|memory|websocket|token|scrypt|sha-256|architecture|latency|database|encryption|compile|protocol|bandwidth|kernel)\b/.test(
    lower
  )) {
    return "technical";
  }
  if (/\b(you've got this|good call|well done|solid progress|great progress|ready whenever|cleanly|passed|nice work|smoothly)\b/.test(
    lower
  )) {
    return "encouraging";
  }
  if (/\b(performance|fine,?\s*boss|built to be looked at|at this hour|11 at night|really\?|obviously|sure,?\s*boss|again\?|don't let me stop you|how original|you've just had me)\b/i.test(lower)) {
    return "sarcastic";
  }
  if (/\b(ha|haha|suppose|slightly dramatic|ironically|fair point|clever|bold move|not bad)\b/.test(lower)) {
    return "amused";
  }
  return "normal";
}
function buildVoiceSynthesisPlan(text, preference = "auto", _providerName = MONDAY_VOICE_IDENTITY.lockedModelId, _ignoredGender) {
  const { primaryLanguage, languageMode, segments } = detectLanguageProfile(text, preference);
  const emotion = inferEmotionContext(text);
  const profile = MONDAY_VOICE_PROFILES.female;
  const languageNote = languageMode === "bn-BD" ? "Natural conversational Bangla with fluid rhythm and soft intonation." : languageMode === "mixed" ? "Fluid Bangla-English code-switching with accurate pronunciation in both languages." : "Natural conversational English with authentic cadence.";
  const voiceConsistency = "primary-starting-point";
  const style = `${profile.baselineStyle} ${EMOTION_DIRECTIONS[emotion]} ${languageNote}`;
  return {
    voice: profile.voice,
    gender: "female",
    identityLocked: true,
    voiceConsistency,
    language: primaryLanguage,
    languageMode,
    emotion,
    style,
    segments,
    providerName: MONDAY_VOICE_IDENTITY.lockedModelId,
    // Omit rigid single-language lock for mixed Bangla-English so phoneme switching stays fluid
    omitLanguageLock: languageMode === "mixed"
  };
}
var GeminiTtsProvider = class {
  constructor(audioAi2, modelId = MONDAY_VOICE_IDENTITY.lockedModelId) {
    this.audioAi = audioAi2;
    this.modelId = modelId;
    this.offlineCapable = false;
    this.id = modelId;
  }
  buildSpeechConfig(plan) {
    return plan.omitLanguageLock ? [{ voice: plan.voice }] : [{ language: plan.language, voice: plan.voice }];
  }
  async synthesize(text, plan, signal) {
    const conditionedText = text.trim();
    const req = this.audioAi.interactions.create(
      {
        model: this.modelId,
        input: [
          {
            type: "text",
            text: conditionedText,
            annotations: [
              {
                type: "speech_metadata",
                style: plan.style
              }
            ]
          }
        ],
        response_format: { type: "audio" },
        generation_config: {
          speech_config: this.buildSpeechConfig(plan)
        },
        store: false
      },
      { ...signal ? { signal } : {}, maxRetries: 0 }
    );
    const interaction = await req;
    const audio = interaction.output_audio;
    if (!audio?.data) {
      throw new Error("TTS model returned no audio payload.");
    }
    return {
      audioBase64: audio.data,
      mimeType: audio.mime_type || "audio/wav"
    };
  }
  async *synthesizeStream(text, plan, signal) {
    const conditionedText = text.trim();
    const stream = await this.audioAi.interactions.create(
      {
        model: this.modelId,
        input: [
          {
            type: "text",
            text: conditionedText,
            annotations: [
              {
                type: "speech_metadata",
                style: plan.style
              }
            ]
          }
        ],
        response_format: { type: "audio", mime_type: "audio/l16", sample_rate: 24e3 },
        generation_config: {
          speech_config: this.buildSpeechConfig(plan)
        },
        stream: true,
        store: false
      },
      { ...signal ? { signal } : {}, maxRetries: 0 }
    );
    for await (const event of stream) {
      if (signal?.aborted) break;
      if (event.event_type === "step.delta" && event.delta.type === "audio" && event.delta.data) {
        yield {
          data: Buffer.from(event.delta.data, "base64"),
          mimeType: "audio/l16;rate=24000"
        };
      }
    }
  }
};
async function synthesizeWithProvider(provider, text, preference = "auto", _ignoredGender, signal) {
  const plan = buildVoiceSynthesisPlan(text, preference, provider.id, "female");
  const audio = await provider.synthesize(text, plan, signal);
  return {
    audioBase64: audio.audioBase64,
    mimeType: audio.mimeType,
    plan
  };
}

// server/modelHealth.ts
import crypto4 from "crypto";
import fs3 from "fs";
import path3 from "path";
var PRIMARY_TEXT_MODEL = "gemini-3.5-flash-lite";
var SECONDARY_TEXT_MODEL = "gemini-helium";
var TEXT_MODEL_ORDER = [PRIMARY_TEXT_MODEL, SECONDARY_TEXT_MODEL];
var SEARCH_PROVIDER_ID = "google_search";
var PRIMARY_TTS_MODEL = "gemini-3.8-flash-lite-tts";
var SECONDARY_TTS_MODEL = "gemini-3.8-flash-tts";
var HEALTH_FILE = path3.join(DATA_DIR, "monday-health.json");
var MAX_SAMPLES = 50;
var RATE_LIMIT_LADDER_MS = [3e4, 6e4, 12e4, 3e5];
var OVERLOAD_LADDER_MS = [45e3, 9e4, 18e4, 3e5];
var TIMEOUT_LADDER_MS = [6e4, 12e4, 3e5];
var DEFAULT_DAILY_QUOTA_COOLDOWN_MS = 6 * 60 * 60 * 1e3;
var MAX_PROVIDER_RESET_MS = 24 * 60 * 60 * 1e3;
function defaultProvider(id, label, role) {
  return {
    id,
    label,
    role,
    state: "closed",
    consecutiveFailures: 0,
    cooldownUntil: 0,
    cooldownReason: null,
    lastStatusCode: null,
    lastError: null,
    lastErrorAt: null,
    lastSuccessAt: null,
    totalRequests: 0,
    totalFailures: 0,
    fallbackCount: 0,
    avgLatencyMs: null
  };
}
function createDefaultHealthData() {
  return {
    providers: {
      [PRIMARY_TEXT_MODEL]: defaultProvider(PRIMARY_TEXT_MODEL, "Gemini 3.5 Flash Lite", "primary"),
      [SECONDARY_TEXT_MODEL]: defaultProvider(SECONDARY_TEXT_MODEL, "Gemini Helium", "secondary"),
      [SEARCH_PROVIDER_ID]: defaultProvider(SEARCH_PROVIDER_ID, "Google Search Grounding", "search"),
      [PRIMARY_TTS_MODEL]: defaultProvider(PRIMARY_TTS_MODEL, "Gemini 3.8 Flash Lite TTS (Locked Primary)", "tts"),
      [SECONDARY_TTS_MODEL]: defaultProvider(SECONDARY_TTS_MODEL, "Gemini 3.8 Flash TTS (Disabled \u2014 Single Voice Lock)", "tts-secondary")
    },
    recentSamples: []
  };
}
function extractHttpStatus(err) {
  if (!err) return null;
  if (typeof err === "object" && "status" in err) {
    const s = Number(err.status);
    if (Number.isFinite(s) && s >= 100 && s <= 599) return s;
  }
  const msg = err instanceof Error ? err.message : String(err);
  const match = /\b(400|401|403|404|408|429|500|502|503|504)\b/.exec(msg);
  return match ? Number(match[1]) : null;
}
function isAbortError(err) {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  if (isTimeoutError(err)) return false;
  if (err instanceof Error && (err.name === "AbortError" || err.name === "APIUserAbortError")) return true;
  return /\b(client disconnected|user aborted|operation cancelled|canceled by)\b/i.test(msg);
}
function isTimeoutError(err) {
  if (!err) return false;
  if (err instanceof Error && err.name === "TimeoutError") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /timed?\s*out|timeout|DEADLINE_EXCEEDED|\b504\b|\b408\b/i.test(msg);
}
function isDailyQuotaError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  return /per day|daily|requests?\s+per\s+day|\bRPD\b|retry in \d+h|limit:\s*(?:10|20|50)\b.*day/i.test(msg);
}
function isQuotaOrOverloadError(err) {
  const status = extractHttpStatus(err);
  if (status === 429 || status === 503 || status === 504) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|503)\b|quota|rate limit|RESOURCE_EXHAUSTED|high demand|overloaded|temporarily unavailable/i.test(msg);
}
function parseProviderRetryDelayMs(err) {
  const msg = err instanceof Error ? err.message : String(err);
  const match = /retry\s+(?:in|after)\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+(?:\.\d+)?)s)?/i.exec(msg);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const mins = match[2] ? Number(match[2]) : 0;
  const secs = match[3] ? Number(match[3]) : 0;
  const totalMs = Math.round((hours * 3600 + mins * 60 + secs) * 1e3);
  if (!Number.isFinite(totalMs) || totalMs <= 0) return null;
  return Math.min(MAX_PROVIDER_RESET_MS, totalMs);
}
function parseProviderRpmLimit(errOrMessage) {
  const msg = typeof errOrMessage === "string" ? errOrMessage : errOrMessage instanceof Error ? errOrMessage.message : String(errOrMessage || "");
  const match = /limit:\s*(\d+)\s*requests?\s+per\s+minute/i.exec(msg);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n >= 1 && n <= 1e3 ? Math.floor(n) : null;
}
var RPM_WINDOW_MS = 62e3;
var rpmTimestamps = {};
var learnedRpmLimits = {};
function pruneRpmWindow(id, now) {
  const list = rpmTimestamps[id];
  if (!list || list.length === 0) return [];
  const cutoff = now - RPM_WINDOW_MS;
  const fresh = list.filter((ts) => ts > cutoff);
  rpmTimestamps[id] = fresh;
  return fresh;
}
function getEffectiveRpmLimit(id) {
  if (learnedRpmLimits[id]) return learnedRpmLimits[id];
  const lastErr = healthData.providers[id]?.lastError;
  if (lastErr) {
    const parsed = parseProviderRpmLimit(lastErr);
    if (parsed) {
      learnedRpmLimits[id] = parsed;
      return parsed;
    }
  }
  return null;
}
function markProviderAttemptDispatched(id, now = Date.now()) {
  const fresh = pruneRpmWindow(id, now);
  fresh.push(now);
  rpmTimestamps[id] = fresh;
}
function classifyFailure(err) {
  const statusCode = extractHttpStatus(err);
  const msg = err instanceof Error ? err.message : String(err);
  const parsedRetryMs = parseProviderRetryDelayMs(err);
  if (isDailyQuotaError(err)) {
    return {
      reason: "daily-quota",
      statusCode: statusCode ?? 429,
      cooldownMs: parsedRetryMs ?? DEFAULT_DAILY_QUOTA_COOLDOWN_MS
    };
  }
  if (statusCode === 429 || /rate limit|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return {
      reason: "rate-limit",
      statusCode: statusCode ?? 429,
      cooldownMs: parsedRetryMs ?? RATE_LIMIT_LADDER_MS[0]
    };
  }
  if (statusCode === 503 || /high demand|overloaded|temporarily unavailable/i.test(msg)) {
    return {
      reason: "overload",
      statusCode: statusCode ?? 503,
      cooldownMs: parsedRetryMs ?? OVERLOAD_LADDER_MS[0]
    };
  }
  if (isTimeoutError(err)) {
    return {
      reason: "timeout",
      statusCode: statusCode ?? 504,
      cooldownMs: TIMEOUT_LADDER_MS[0]
    };
  }
  return {
    reason: "error",
    statusCode,
    cooldownMs: RATE_LIMIT_LADDER_MS[1]
  };
}
function loadHealthData() {
  const base = createDefaultHealthData();
  try {
    if (!fs3.existsSync(HEALTH_FILE)) return base;
    const parsed = JSON.parse(fs3.readFileSync(HEALTH_FILE, "utf-8"));
    const mergedProviders = { ...base.providers };
    if (parsed.providers && typeof parsed.providers === "object") {
      for (const id of Object.keys(base.providers)) {
        const saved = parsed.providers[id];
        if (saved && typeof saved === "object") {
          mergedProviders[id] = {
            ...base.providers[id],
            ...saved,
            id,
            role: base.providers[id].role,
            label: base.providers[id].label
          };
        }
      }
    }
    const recentSamples = Array.isArray(parsed.recentSamples) ? parsed.recentSamples.slice(0, MAX_SAMPLES) : [];
    return { providers: mergedProviders, recentSamples };
  } catch (err) {
    console.warn("[MONDAY Health] Failed to load persisted health state, using defaults:", err);
    return base;
  }
}
var healthData = loadHealthData();
var halfOpenInFlight = {};
function persistHealthNow() {
  try {
    ensureWorkspaceDirs();
    const tmp = `${HEALTH_FILE}.${process.pid}.tmp`;
    const serialized = JSON.stringify(healthData, null, 2);
    const fd = fs3.openSync(tmp, "w");
    try {
      fs3.writeFileSync(fd, serialized, "utf-8");
      fs3.fsyncSync(fd);
    } finally {
      fs3.closeSync(fd);
    }
    fs3.renameSync(tmp, HEALTH_FILE);
  } catch (err) {
    console.warn("[MONDAY Health] Failed to persist health state:", err);
  }
}
function effectiveCircuitState(p, now = Date.now()) {
  if (p.state === "open") {
    if (p.cooldownUntil <= now) {
      return "half-open";
    }
    return "open";
  }
  return p.state;
}
function canAttemptProvider(id, now = Date.now()) {
  const p = healthData.providers[id];
  const state = effectiveCircuitState(p, now);
  if (state === "open") {
    return {
      allowed: false,
      state,
      retryInSec: Math.max(1, Math.ceil((p.cooldownUntil - now) / 1e3)),
      cooldownReason: p.cooldownReason || null
    };
  }
  const rpmLimit = getEffectiveRpmLimit(id);
  if (rpmLimit) {
    const fresh = pruneRpmWindow(id, now);
    if (fresh.length >= rpmLimit) {
      const oldest = fresh[0];
      const waitMs = Math.max(1e3, oldest + RPM_WINDOW_MS - now);
      return {
        allowed: false,
        state: "open",
        retryInSec: Math.max(1, Math.ceil(waitMs / 1e3)),
        cooldownReason: "rate-limit"
      };
    }
  }
  if (state === "half-open") {
    if (p.cooldownReason === "daily-quota" && p.cooldownUntil > now) {
      return {
        allowed: false,
        state: "open",
        retryInSec: Math.max(1, Math.ceil((p.cooldownUntil - now) / 1e3)),
        cooldownReason: "daily-quota"
      };
    }
    if (halfOpenInFlight[id]) {
      return { allowed: false, state: "half-open", retryInSec: 5, cooldownReason: p.cooldownReason || null };
    }
    p.state = "half-open";
    halfOpenInFlight[id] = true;
    return { allowed: true, state: "half-open", retryInSec: 0, cooldownReason: p.cooldownReason || null };
  }
  return { allowed: true, state: "closed", retryInSec: 0, cooldownReason: null };
}
function releaseHalfOpen(id) {
  if (halfOpenInFlight[id]) {
    delete halfOpenInFlight[id];
  }
  const p = healthData.providers[id];
  if (p.state === "half-open") {
    p.state = p.cooldownUntil > Date.now() ? "open" : "closed";
  }
}
function recordProviderSuccess(id, latencyMs) {
  delete halfOpenInFlight[id];
  const p = healthData.providers[id];
  p.totalRequests += 1;
  p.consecutiveFailures = 0;
  p.cooldownUntil = 0;
  p.cooldownReason = null;
  p.state = "closed";
  p.lastSuccessAt = (/* @__PURE__ */ new Date()).toISOString();
  if (typeof latencyMs === "number" && Number.isFinite(latencyMs) && latencyMs >= 0) {
    p.avgLatencyMs = p.avgLatencyMs === null ? Math.round(latencyMs) : Math.round(p.avgLatencyMs * 0.72 + latencyMs * 0.28);
  }
  persistHealthNow();
}
function recordProviderFailure(id, err, options) {
  delete halfOpenInFlight[id];
  if (options?.clientAborted || isAbortError(err)) {
    releaseHalfOpen(id);
    return { openedCircuit: false, cooldownMs: 0, reason: "error", statusCode: null };
  }
  const p = healthData.providers[id];
  const msg = (err instanceof Error ? err.message : String(err)).slice(0, 260);
  const now = Date.now();
  const { reason, statusCode } = classifyFailure(err);
  const parsedRetryMs = parseProviderRetryDelayMs(err);
  const parsedRpm = parseProviderRpmLimit(msg);
  if (parsedRpm) {
    learnedRpmLimits[id] = parsedRpm;
  }
  p.totalRequests += 1;
  p.totalFailures += 1;
  p.consecutiveFailures += 1;
  p.lastError = msg;
  p.lastErrorAt = new Date(now).toISOString();
  p.lastStatusCode = statusCode;
  if (options?.isFallbackTrigger) {
    p.fallbackCount += 1;
  }
  let openedCircuit = false;
  let cooldownMs = 0;
  if (reason === "daily-quota") {
    cooldownMs = parsedRetryMs ?? DEFAULT_DAILY_QUOTA_COOLDOWN_MS;
    p.state = "open";
    p.cooldownReason = "daily-quota";
    p.cooldownUntil = now + cooldownMs;
    openedCircuit = true;
  } else if (reason === "rate-limit") {
    const idx = Math.min(RATE_LIMIT_LADDER_MS.length - 1, Math.max(0, p.consecutiveFailures - 1));
    cooldownMs = parsedRetryMs ?? RATE_LIMIT_LADDER_MS[idx];
    p.state = "open";
    p.cooldownReason = "rate-limit";
    p.cooldownUntil = now + cooldownMs;
    openedCircuit = true;
  } else if (reason === "overload") {
    const idx = Math.min(OVERLOAD_LADDER_MS.length - 1, Math.max(0, p.consecutiveFailures - 1));
    cooldownMs = parsedRetryMs ?? OVERLOAD_LADDER_MS[idx];
    p.state = "open";
    p.cooldownReason = "overload";
    p.cooldownUntil = now + cooldownMs;
    openedCircuit = true;
  } else if (reason === "timeout") {
    const isTts = p.role === "tts" || p.role === "tts-secondary";
    if (isTts || p.consecutiveFailures >= 2) {
      const idx = Math.min(TIMEOUT_LADDER_MS.length - 1, Math.max(0, p.consecutiveFailures - 1));
      cooldownMs = TIMEOUT_LADDER_MS[idx];
      p.state = "open";
      p.cooldownReason = "timeout";
      p.cooldownUntil = now + cooldownMs;
      openedCircuit = true;
    }
  } else if (p.consecutiveFailures >= 3) {
    cooldownMs = OVERLOAD_LADDER_MS[0];
    p.state = "open";
    p.cooldownReason = "error";
    p.cooldownUntil = now + cooldownMs;
    openedCircuit = true;
  }
  if (openedCircuit) {
    console.warn(
      `[MONDAY Circuit] OPEN provider=${id} reason=${p.cooldownReason} status=${statusCode ?? "n/a"} cooldown=${Math.round(cooldownMs / 1e3)}s failures=${p.consecutiveFailures} err="${msg.slice(0, 140)}"`
    );
  }
  persistHealthNow();
  return { openedCircuit, cooldownMs, reason, statusCode };
}
function incrementProviderFallback(id) {
  healthData.providers[id].fallbackCount += 1;
  persistHealthNow();
}
function getOrderedTextModels(preferSecondary = false) {
  const now = Date.now();
  const baseOrder = preferSecondary ? [SECONDARY_TEXT_MODEL, PRIMARY_TEXT_MODEL] : [PRIMARY_TEXT_MODEL, SECONDARY_TEXT_MODEL];
  return baseOrder.filter((id) => effectiveCircuitState(healthData.providers[id], now) !== "open");
}
function getOrderedTtsModels() {
  const now = Date.now();
  if (effectiveCircuitState(healthData.providers[PRIMARY_TTS_MODEL], now) === "open") return [];
  const rpmLimit = getEffectiveRpmLimit(PRIMARY_TTS_MODEL);
  if (rpmLimit && pruneRpmWindow(PRIMARY_TTS_MODEL, now).length >= rpmLimit) return [];
  return [PRIMARY_TTS_MODEL];
}
function resetAllCircuitBreakers() {
  halfOpenInFlight = {};
  for (const id of Object.keys(healthData.providers)) {
    const p = healthData.providers[id];
    p.state = "closed";
    p.cooldownUntil = 0;
    p.cooldownReason = null;
    p.consecutiveFailures = 0;
  }
  persistHealthNow();
  console.log("[MONDAY Circuit] All circuit breakers reset manually.");
}
function recordPipelineSample(partial) {
  const existingIdx = healthData.recentSamples.findIndex((s) => s.turnId === partial.turnId);
  const sample = {
    ...partial,
    id: partial.id || `m_${crypto4.randomBytes(4).toString("hex")}`,
    timestamp: partial.timestamp || (/* @__PURE__ */ new Date()).toISOString()
  };
  if (existingIdx >= 0) {
    const prev = healthData.recentSamples[existingIdx];
    healthData.recentSamples[existingIdx] = {
      ...prev,
      ...sample,
      id: prev.id,
      timestamp: prev.timestamp,
      firstTokenMs: sample.firstTokenMs ?? prev.firstTokenMs,
      aiCompleteMs: sample.aiCompleteMs ?? prev.aiCompleteMs,
      sttMs: sample.sttMs ?? prev.sttMs,
      firstAudioMs: sample.firstAudioMs ?? prev.firstAudioMs,
      totalMs: sample.totalMs ?? prev.totalMs,
      interruptMs: sample.interruptMs ?? prev.interruptMs,
      sentenceCount: Math.max(prev.sentenceCount, sample.sentenceCount),
      ttsFailures: Math.max(prev.ttsFailures, sample.ttsFailures),
      ttsFallbackUsed: prev.ttsFallbackUsed || sample.ttsFallbackUsed,
      fallbackUsed: prev.fallbackUsed || sample.fallbackUsed,
      searchAttempted: prev.searchAttempted || sample.searchAttempted,
      searchFallbackUsed: prev.searchFallbackUsed || sample.searchFallbackUsed,
      ttsProvider: sample.ttsProvider !== "none" ? sample.ttsProvider : prev.ttsProvider,
      cancelled: prev.cancelled || sample.cancelled
    };
    persistHealthNow();
    return healthData.recentSamples[existingIdx];
  }
  healthData.recentSamples.unshift(sample);
  if (healthData.recentSamples.length > MAX_SAMPLES) {
    healthData.recentSamples = healthData.recentSamples.slice(0, MAX_SAMPLES);
  }
  persistHealthNow();
  return sample;
}
function patchClientTiming(patch) {
  const clampMs = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 12e4 ? Math.round(v) : null;
  const existing = healthData.recentSamples.find((s) => s.turnId === patch.turnId);
  if (existing) {
    const stt = clampMs(patch.sttMs);
    const firstAudio = clampMs(patch.firstAudioMs);
    const total = clampMs(patch.totalMs);
    const interrupt = clampMs(patch.interruptMs);
    if (stt !== null) existing.sttMs = stt;
    if (firstAudio !== null) existing.firstAudioMs = firstAudio;
    if (total !== null) existing.totalMs = total;
    if (interrupt !== null) existing.interruptMs = interrupt;
    if (typeof patch.ttsProvider === "string" && patch.ttsProvider) {
      existing.ttsProvider = patch.ttsProvider.slice(0, 64);
    }
    if (patch.ttsFallbackUsed) existing.ttsFallbackUsed = true;
    if (typeof patch.ttsFailures === "number" && Number.isFinite(patch.ttsFailures)) {
      existing.ttsFailures = Math.max(existing.ttsFailures, Math.min(20, Math.round(patch.ttsFailures)));
    }
    if (typeof patch.sentenceCount === "number" && Number.isFinite(patch.sentenceCount)) {
      existing.sentenceCount = Math.max(existing.sentenceCount, Math.min(100, Math.round(patch.sentenceCount)));
    }
    if (patch.cancelled) existing.cancelled = true;
    persistHealthNow();
    return existing;
  }
  return recordPipelineSample({
    turnId: patch.turnId.slice(0, 64),
    source: "client",
    model: PRIMARY_TEXT_MODEL,
    fallbackUsed: false,
    searchAttempted: false,
    searchFallbackUsed: false,
    ttsProvider: typeof patch.ttsProvider === "string" ? patch.ttsProvider.slice(0, 64) : "none",
    ttsFallbackUsed: Boolean(patch.ttsFallbackUsed),
    sttMs: clampMs(patch.sttMs),
    firstTokenMs: null,
    aiCompleteMs: null,
    firstAudioMs: clampMs(patch.firstAudioMs),
    totalMs: clampMs(patch.totalMs),
    interruptMs: clampMs(patch.interruptMs),
    sentenceCount: typeof patch.sentenceCount === "number" && Number.isFinite(patch.sentenceCount) ? Math.max(0, Math.min(100, Math.round(patch.sentenceCount))) : 0,
    ttsFailures: typeof patch.ttsFailures === "number" && Number.isFinite(patch.ttsFailures) ? Math.max(0, Math.min(20, Math.round(patch.ttsFailures))) : 0,
    contextChars: 0,
    memoriesInjected: 0,
    cancelled: Boolean(patch.cancelled)
  });
}
function avgOf(values) {
  const valid = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (valid.length === 0) return null;
  return Math.round(valid.reduce((sum, v) => sum + v, 0) / valid.length);
}
function getPipelineHealthSnapshot() {
  const now = Date.now();
  const providers = [
    PRIMARY_TEXT_MODEL,
    SECONDARY_TEXT_MODEL,
    SEARCH_PROVIDER_ID,
    PRIMARY_TTS_MODEL,
    SECONDARY_TTS_MODEL
  ].map((id) => {
    const p = healthData.providers[id];
    return {
      ...p,
      state: effectiveCircuitState(p, now)
    };
  });
  const samples = healthData.recentSamples;
  const totalTurns = samples.length;
  const modelFallbackCount = samples.filter((s) => s.fallbackUsed).length;
  const ttsFailureCount = samples.reduce((sum, s) => sum + s.ttsFailures, 0);
  const ttsFallbackCount = samples.filter((s) => s.ttsFallbackUsed).length;
  const searchFallbackCount = samples.filter((s) => s.searchFallbackUsed).length;
  const summary = {
    totalTurns,
    avgSttMs: avgOf(samples.map((s) => s.sttMs)),
    avgFirstTokenMs: avgOf(samples.map((s) => s.firstTokenMs)),
    avgAiCompleteMs: avgOf(samples.map((s) => s.aiCompleteMs)),
    avgFirstAudioMs: avgOf(samples.map((s) => s.firstAudioMs)),
    avgTotalMs: avgOf(samples.map((s) => s.totalMs)),
    avgInterruptMs: avgOf(samples.map((s) => s.interruptMs)),
    modelFallbackCount,
    modelFallbackRatePct: totalTurns > 0 ? Math.round(modelFallbackCount / totalTurns * 100) : 0,
    ttsFailureCount,
    ttsFallbackCount,
    searchFallbackCount
  };
  return {
    updatedAt: new Date(now).toISOString(),
    primaryModel: PRIMARY_TEXT_MODEL,
    secondaryModel: SECONDARY_TEXT_MODEL,
    providers,
    summary,
    recentSamples: samples.slice(0, 15)
  };
}

// server/contextOptimizer.ts
var STOP_WORDS = /* @__PURE__ */ new Set([
  "the",
  "and",
  "for",
  "are",
  "but",
  "not",
  "you",
  "all",
  "can",
  "had",
  "her",
  "was",
  "one",
  "our",
  "out",
  "day",
  "get",
  "has",
  "him",
  "his",
  "how",
  "man",
  "new",
  "now",
  "old",
  "see",
  "two",
  "way",
  "who",
  "did",
  "its",
  "let",
  "put",
  "say",
  "she",
  "too",
  "use",
  "what",
  "when",
  "where",
  "which",
  "while",
  "with",
  "about",
  "after",
  "again",
  "also",
  "been",
  "could",
  "from",
  "have",
  "here",
  "just",
  "like",
  "make",
  "more",
  "much",
  "need",
  "only",
  "over",
  "some",
  "such",
  "tell",
  "than",
  "that",
  "them",
  "then",
  "they",
  "this",
  "very",
  "want",
  "well",
  "were",
  "will",
  "your",
  "monday",
  "please",
  "hey",
  "hello",
  "okay",
  "sure",
  "thanks",
  "thank"
]);
function extractKeywords(text) {
  const tokens = text.toLowerCase().split(/[^a-z0-9\u0980-\u09FF]+/).filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
  return new Set(tokens);
}
function selectRelevantMemories(memories, query, maxItems = 8) {
  const active = memories.filter((m) => !m.archived);
  if (active.length <= maxItems) return active;
  const queryKeys = extractKeywords(query);
  const scored = active.map((m, idx) => {
    let score = 0;
    if (m.category === "rule" || m.id === "mem_owner") score += 100;
    if (m.confirmed) score += 10;
    if (m.category === "preference") score += 5;
    const memKeys = extractKeywords(`${m.key} ${m.value} ${m.category}`);
    for (const kw of queryKeys) {
      if (memKeys.has(kw)) score += 18;
    }
    score += Math.max(0, 4 - idx * 0.15);
    return { m, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxItems).map((x) => x.m);
}
function shouldIncludeTelemetry(query) {
  return /\b(cpu|ram|memory usage|system|host|uptime|load|specs?|pc|windows|disk|storage|files?|workspace|notes?|reports?|permissions?|internet access|computer control|status|diagnostics?|running|server|battery)\b/i.test(
    query
  );
}
function buildCompactHistorySummary(older, ownerName) {
  if (older.length === 0) return "";
  const tail = older.slice(-8);
  const bullets = tail.map((m) => {
    const who = m.role === "user" ? ownerName : "M";
    const cleaned = m.content.replace(/\s+/g, " ").trim();
    const snippet = cleaned.length > 78 ? `${cleaned.slice(0, 75)}...` : cleaned;
    return `${who}: ${snippet}`;
  }).join(" | ");
  const capped = bullets.length > 480 ? `${bullets.slice(0, 477)}...` : bullets;
  return `Earlier context (${older.length} prior msgs): ${capped}`;
}
function buildOptimizedContextPrompt(params) {
  const { messages, ownerName, latestMessage, isVoice, telemetry, permissions } = params;
  const keepRecent = isVoice ? 6 : 8;
  const priorMessages = messages.length > 0 && messages[messages.length - 1].role === "user" ? messages.slice(0, -1) : messages;
  const recentSlice = priorMessages.slice(-keepRecent);
  const olderSlice = priorMessages.slice(0, Math.max(0, priorMessages.length - keepRecent));
  const summary = buildCompactHistorySummary(olderSlice, ownerName);
  const recentText = recentSlice.map((m) => {
    const cleaned = m.content.replace(/\s+/g, " ").trim();
    const capped = isVoice && cleaned.length > 360 ? `${cleaned.slice(0, 357)}...` : cleaned;
    return `${m.role === "user" ? ownerName : "MONDAY"}: ${capped}`;
  }).join("\n");
  const telemetryIncluded = shouldIncludeTelemetry(latestMessage);
  const telemetryLine = telemetryIncluded ? `
Host snapshot: CPU ${telemetry.cpuLoadPct}% (${telemetry.cpuCores}c), RAM ${telemetry.memUsedGB}/${telemetry.memTotalGB}GB (${telemetry.memPct}%), Up ${Math.round(telemetry.uptimeSeconds / 60)}m, Files ${telemetry.workspaceFiles}, Net ${permissions.internetAccessEnabled ? "on" : "off"}, Ctrl ${permissions.computerControlEnabled ? "on" : "off"}.` : "";
  const parts = [];
  if (summary) parts.push(summary);
  if (recentText) parts.push(`Recent:
${recentText}`);
  if (telemetryLine) parts.push(telemetryLine.trim());
  parts.push(`${ownerName}: ${latestMessage}`);
  parts.push(
    isVoice ? "Respond naturally as MONDAY in concise spoken style (1-3 crisp sentences unless asked for detail)." : "Respond directly as MONDAY."
  );
  const prompt = parts.join("\n\n");
  return {
    prompt,
    historyCount: recentSlice.length,
    summaryIncluded: Boolean(summary),
    telemetryIncluded,
    contextChars: prompt.length
  };
}
function evaluateWebSearchNeed(rawMessage, internetAccessEnabled) {
  if (!internetAccessEnabled) {
    return { needed: false, reason: "internet-disabled" };
  }
  const msg = rawMessage.trim().toLowerCase();
  const isInternalContext = /\b(my |our |this )?(project|code|file|note|report|app|memory|history|setting|config|permission|plan|schedule|meeting|task|reminder|email|gmail|inbox|server|host|cpu|ram|bug|error|voice|core|orb)\b/.test(
    msg
  ) && !/\b(search the web|google|look up online|web search)\b/.test(msg);
  if (/\b(search (the web|online|google|for)|look up|check online|browse)\b/.test(msg)) {
    return { needed: true, reason: "explicit-search" };
  }
  if (isInternalContext) {
    return { needed: false, reason: "internal-context" };
  }
  const liveExternalPatterns = [
    { re: /\b(weather|forecast|temperature|rain)\b.*\b(in|at|for|today|tomorrow|tonight|now)\b|\b(today'?s|current)\s+weather\b/, reason: "weather" },
    { re: /\b(stock|share price|crypto|bitcoin|btc|eth|usd|eur|bdt|exchange rate)\b/, reason: "market-price" },
    { re: /\b(score|who won|match result|standings|fixture)\b/, reason: "sports" },
    { re: /\b(breaking news|world news|headlines|latest news|news today|news about)\b/, reason: "news" },
    { re: /\b(release date|just released|announced today|latest version of|current price of|how much does .* cost)\b/, reason: "live-release-or-price" },
    { re: /\b(who is the current|president of|prime minister of|ceo of)\b/, reason: "live-officeholder" }
  ];
  for (const p of liveExternalPatterns) {
    if (p.re.test(msg)) {
      return { needed: true, reason: p.reason };
    }
  }
  return { needed: false, reason: "no-live-search-needed" };
}
function shouldPreferSecondaryModel(rawMessage, isVoice) {
  if (isVoice && rawMessage.length < 180) {
    return false;
  }
  const msg = rawMessage.toLowerCase();
  const explicitDeep = /\b(deep analysis|deeply analyze|architectural design|root[- ]cause|step[- ]by[- ]step proof|compare in detail|thorough review)\b/.test(
    msg
  );
  return explicitDeep || msg.length > 900;
}

// shared/sentenceSplit.ts
var ABBREVIATIONS = /* @__PURE__ */ new Set([
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
  "sr",
  "jr",
  "st",
  "vs",
  "etc",
  "eg",
  "ie",
  "e.g",
  "i.e",
  "no",
  "vol",
  "fig",
  "approx",
  "dept",
  "inc",
  "ltd",
  "co",
  "jan",
  "feb",
  "mar",
  "apr",
  "jun",
  "jul",
  "aug",
  "sep",
  "sept",
  "oct",
  "nov",
  "dec"
]);
function isAbbreviationBeforeDot(text, dotIndex) {
  let start = dotIndex - 1;
  while (start >= 0 && /[A-Za-z.]/.test(text[start])) {
    start -= 1;
  }
  const token = text.slice(start + 1, dotIndex).toLowerCase().replace(/^\.+|\.+$/g, "");
  if (!token) return false;
  if (ABBREVIATIONS.has(token)) return true;
  if (token.length === 1 && /[A-Z]/.test(text[dotIndex - 1] || "")) return true;
  if (token.includes(".") && token.length <= 5) return true;
  return false;
}
function cleanTextForSpeech(raw) {
  return raw.replace(/```[\s\S]*?```/g, " ").replace(/`([^`]+)`/g, "$1").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1").replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1").replace(/^\s*[-*•]\s+/gm, "").replace(/^\s*#+\s+/gm, "").replace(/\s+/g, " ").trim();
}
function drainCompleteSentences(buffer, options) {
  const flush = Boolean(options?.flush);
  const minChars = options?.minChars ?? 16;
  const maxChars = options?.maxChars ?? 220;
  const sentences = [];
  let cursor = 0;
  const emit = (rawSegment) => {
    const cleaned = cleanTextForSpeech(rawSegment);
    if (cleaned.length > 0 && /[\p{L}\p{N}]/u.test(cleaned)) {
      sentences.push(cleaned);
    }
  };
  for (let i = 0; i < buffer.length; i += 1) {
    const ch = buffer[i];
    const isSentenceEnd = ch === "." || ch === "!" || ch === "?" || ch === "\u0964";
    const isNewlineBreak = ch === "\n" && i - cursor >= minChars;
    if (isNewlineBreak) {
      emit(buffer.slice(cursor, i));
      cursor = i + 1;
      continue;
    }
    if (isSentenceEnd) {
      if (ch === ".") {
        const prev = buffer[i - 1] || "";
        const next = buffer[i + 1] || "";
        if (/\d/.test(prev) && /\d/.test(next)) continue;
        if (next === "." || prev === ".") continue;
        if (isAbbreviationBeforeDot(buffer, i)) continue;
      }
      let end = i + 1;
      while (end < buffer.length && /["')\]”’]/.test(buffer[end])) {
        end += 1;
      }
      const nextAfter = buffer[end];
      const atBoundary = nextAfter === void 0 ? flush : /\s/.test(nextAfter) || ch === "\u0964";
      if (!atBoundary) continue;
      const candidate = buffer.slice(cursor, end);
      if (candidate.trim().length < minChars && nextAfter !== void 0 && !/[!?]/.test(ch)) {
        continue;
      }
      emit(candidate);
      cursor = end;
      i = end - 1;
      continue;
    }
    if (i - cursor >= maxChars && (ch === "," || ch === ";" || ch === ":" || ch === "\u2014")) {
      const nextAfter = buffer[i + 1];
      if (nextAfter && /\s/.test(nextAfter)) {
        emit(buffer.slice(cursor, i + 1));
        cursor = i + 1;
      }
    }
  }
  const remainder = buffer.slice(cursor);
  if (flush) {
    emit(remainder);
    return { sentences, remainder: "" };
  }
  return { sentences, remainder };
}

// server/freeMedia.ts
var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
function decodeHtmlEntities(input) {
  return input.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
    const code = parseInt(hex, 16);
    return Number.isFinite(code) ? String.fromCodePoint(code) : "";
  }).replace(/&#(\d+);/g, (_, dec) => {
    const code = parseInt(dec, 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : "";
  });
}
function stripTags(html) {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}
function unwrapDuckDuckGoUrl(rawHref) {
  try {
    const decoded = decodeHtmlEntities(rawHref);
    if (decoded.startsWith("//")) {
      const u = new URL(`https:${decoded}`);
      const uddg = u.searchParams.get("uddg");
      if (uddg && /^https?:\/\//i.test(uddg)) return uddg;
      return u.toString();
    }
    if (decoded.startsWith("/l/?")) {
      const u = new URL(`https://duckduckgo.com${decoded}`);
      const uddg = u.searchParams.get("uddg");
      if (uddg && /^https?:\/\//i.test(uddg)) return uddg;
    }
    if (/^https?:\/\//i.test(decoded)) return decoded;
  } catch {
  }
  return "";
}
async function fetchWithTimeout(url, init, timeoutMs = 6500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Language": "en-US,en;q=0.9",
        ...init?.headers || {}
      }
    });
  } finally {
    clearTimeout(timer);
  }
}
async function fetchWikipediaSummary(query) {
  try {
    const searchRes = await fetchWithTimeout(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=1&format=json`,
      void 0,
      4500
    );
    if (!searchRes.ok) return { summary: "" };
    const searchJson = await searchRes.json();
    const topTitle = searchJson.query?.search?.[0]?.title;
    if (!topTitle) return { summary: "" };
    const sumRes = await fetchWithTimeout(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topTitle.replace(/ /g, "_"))}`,
      void 0,
      4500
    );
    if (!sumRes.ok) {
      const snippet = stripTags(searchJson.query?.search?.[0]?.snippet || "");
      return {
        summary: snippet,
        result: snippet ? {
          title: topTitle,
          url: `https://en.wikipedia.org/wiki/${encodeURIComponent(topTitle.replace(/ /g, "_"))}`,
          snippet,
          source: "Wikipedia"
        } : void 0
      };
    }
    const sumJson = await sumRes.json();
    const extract = (sumJson.extract || "").trim();
    const url = sumJson.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(topTitle.replace(/ /g, "_"))}`;
    return {
      summary: extract.slice(0, 420),
      result: extract ? {
        title: sumJson.title || topTitle,
        url,
        snippet: extract.slice(0, 260),
        source: "Wikipedia"
      } : void 0
    };
  } catch {
    return { summary: "" };
  }
}
async function fetchDuckDuckGoResults(query, limit = 8) {
  try {
    const res = await fetchWithTimeout(
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
      { headers: { Accept: "text/html" } },
      6500
    );
    if (!res.ok) return [];
    const html = await res.text();
    const results = [];
    const blockRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>)?/g;
    let m;
    while ((m = blockRe.exec(html)) !== null && results.length < limit) {
      const url = unwrapDuckDuckGoUrl(m[1] || "");
      const title = stripTags(m[2] || "");
      const snippet = stripTags(m[3] || m[4] || "");
      if (!url || !title) continue;
      let host = "Web";
      try {
        host = new URL(url).hostname.replace(/^www\./, "");
      } catch {
      }
      if (!results.some((r) => r.url === url)) {
        results.push({ title, url, snippet, source: host });
      }
    }
    return results;
  } catch {
    return [];
  }
}
async function freeWebSearch(rawQuery, limit = 8) {
  const query = rawQuery.trim().slice(0, 180);
  if (!query) {
    return { query: "", summary: "", results: [], provider: "none" };
  }
  const [ddgResults, wiki] = await Promise.all([
    fetchDuckDuckGoResults(query, limit),
    fetchWikipediaSummary(query)
  ]);
  const results = [];
  if (wiki.result) results.push(wiki.result);
  for (const r of ddgResults) {
    if (!results.some((x) => x.url === r.url) && results.length < limit) {
      results.push(r);
    }
  }
  const summary = wiki.summary || (results[0]?.snippet ? `${results[0].title}: ${results[0].snippet}` : `Found ${results.length} results for ${query}.`);
  const provider = wiki.result && ddgResults.length > 0 ? "DuckDuckGo + Wikipedia (Free)" : ddgResults.length > 0 ? "DuckDuckGo (Free)" : wiki.result ? "Wikipedia (Free)" : "Free Search Unavailable";
  return { query, summary, results, provider };
}
function extractBalancedJsonObject(source, startIdx) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}
function collectVideoRenderers(node, out, maxItems) {
  if (!node || typeof node !== "object" || out.length >= maxItems) return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectVideoRenderers(item, out, maxItems);
      if (out.length >= maxItems) return;
    }
    return;
  }
  const obj = node;
  if (obj.videoRenderer && typeof obj.videoRenderer === "object") {
    const vr = obj.videoRenderer;
    const videoId = typeof vr.videoId === "string" ? vr.videoId : "";
    if (videoId && /^[A-Za-z0-9_-]{8,15}$/.test(videoId) && !out.some((v) => v.videoId === videoId)) {
      const titleObj = vr.title;
      const title = titleObj?.runs?.map((r) => r.text || "").join("") || titleObj?.simpleText || "YouTube Video";
      const ownerObj = vr.ownerText;
      const channel = ownerObj?.runs?.[0]?.text || "YouTube";
      const lenObj = vr.lengthText;
      const duration = lenObj?.simpleText || "";
      const thumbObj = vr.thumbnail;
      const thumbnail = thumbObj?.thumbnails?.[thumbObj.thumbnails.length - 1]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
      out.push({
        videoId,
        title: title.trim(),
        channel: channel.trim(),
        duration: duration.trim(),
        thumbnail,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`
      });
      if (out.length >= maxItems) return;
    }
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object") {
      collectVideoRenderers(val, out, maxItems);
      if (out.length >= maxItems) return;
    }
  }
}
async function searchYouTubeFree(rawQuery, limit = 6) {
  const query = rawQuery.trim().slice(0, 140);
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  if (!query) {
    return { query: "", videos: [], searchUrl: "https://www.youtube.com", scraped: false };
  }
  try {
    const res = await fetchWithTimeout(
      searchUrl,
      { headers: { Accept: "text/html", Cookie: "CONSENT=YES+1" } },
      7e3
    );
    if (!res.ok) {
      return { query, videos: [], searchUrl, scraped: false };
    }
    const html = await res.text();
    const markers = ["var ytInitialData = ", 'window["ytInitialData"] = ', "ytInitialData = "];
    for (const marker of markers) {
      const idx = html.indexOf(marker);
      if (idx === -1) continue;
      const braceIdx = html.indexOf("{", idx + marker.length);
      if (braceIdx === -1) continue;
      const rawJson = extractBalancedJsonObject(html, braceIdx);
      if (!rawJson) continue;
      try {
        const parsed = JSON.parse(rawJson);
        const videos = [];
        collectVideoRenderers(parsed, videos, limit);
        if (videos.length > 0) {
          return { query, videos, searchUrl, scraped: true };
        }
      } catch {
        continue;
      }
    }
  } catch {
  }
  return { query, videos: [], searchUrl, scraped: false };
}

// server/socialOAuth.ts
import crypto5 from "node:crypto";
var STATE_TTL_MS = 10 * 60 * 1e3;
var MAX_PENDING_STATES = 1e3;
var SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
var MAX_SESSIONS = 5e3;
var globalStore = globalThis;
var pendingStates = globalStore.__mondaySocialPendingStates ??= /* @__PURE__ */ new Map();
var sessions = globalStore.__mondaySocialSessions ??= /* @__PURE__ */ new Map();
var STATE_COOKIE_NAME = "social_oauth_state_nonce";
var SESSION_COOKIE_NAME = "social_oauth_session";
function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}
function getAppUrl() {
  const raw = process.env["APP_URL"] || "http://localhost:3000";
  return raw.replace(/\/+$/, "");
}
function getExpectedOrigin() {
  try {
    return new URL(getAppUrl()).origin;
  } catch {
    return "http://localhost:3000";
  }
}
function isAllowedRequestOrigin(originHeader) {
  if (!originHeader) return false;
  return originHeader === getExpectedOrigin();
}
function getRedirectUri() {
  return `${getAppUrl()}/auth/callback`;
}
function sha256Hex2(value) {
  return crypto5.createHash("sha256").update(value, "utf8").digest("hex");
}
function isConfigured(provider) {
  if (provider === "discord") {
    return Boolean(process.env["DISCORD_CLIENT_ID"] && process.env["DISCORD_CLIENT_SECRET"]);
  }
  if (provider === "reddit") {
    return Boolean(process.env["REDDIT_CLIENT_ID"] && process.env["REDDIT_CLIENT_SECRET"]);
  }
  return false;
}
function setOAuthCookie(res, name, value, options) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path}`,
    `Max-Age=${options.maxAgeSec}`,
    "HttpOnly",
    "Secure",
    "SameSite=None"
  ];
  res.append("Set-Cookie", parts.join("; "));
}
function clearOAuthCookie(res, name, path5) {
  res.append("Set-Cookie", `${name}=; Path=${path5}; Max-Age=0; HttpOnly; Secure; SameSite=None`);
}
function createOAuthState(provider) {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto5.randomBytes(32).toString("hex");
  const nonce = crypto5.randomBytes(32).toString("hex");
  pendingStates.set(state, {
    provider,
    nonceHash: sha256Hex2(nonce),
    expiresAt: now + STATE_TTL_MS
  });
  return { state, nonce };
}
function consumeOAuthState(incomingState, cookieNonce) {
  if (!incomingState || !cookieNonce) return null;
  const entry = pendingStates.get(incomingState);
  if (!entry) return null;
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return null;
  const expectedBuf = Buffer.from(entry.nonceHash, "utf8");
  const actualBuf = Buffer.from(sha256Hex2(cookieNonce), "utf8");
  if (expectedBuf.length !== actualBuf.length) return null;
  if (!crypto5.timingSafeEqual(expectedBuf, actualBuf)) return null;
  return entry;
}
function getOrCreateSession(existingId) {
  const now = Date.now();
  for (const [k, v] of sessions.entries()) {
    if (v.expiresAt <= now) sessions.delete(k);
  }
  if (existingId && sessions.has(existingId)) {
    const existing = sessions.get(existingId);
    existing.expiresAt = now + SESSION_TTL_MS;
    return { sessionId: existingId, entry: existing };
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (!oldest) break;
    sessions.delete(oldest);
  }
  const sessionId = crypto5.randomBytes(32).toString("hex");
  const entry = {
    providers: {},
    expiresAt: now + SESSION_TTL_MS
  };
  sessions.set(sessionId, entry);
  return { sessionId, entry };
}
function readSession(req) {
  const cookies = parseCookies(req.headers.cookie);
  const sid = cookies[SESSION_COOKIE_NAME];
  if (!sid) return null;
  const entry = sessions.get(sid);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sid);
    return null;
  }
  return entry;
}
function renderOAuthCallbackHtml(success, provider, errorMessage) {
  const payload = success ? { type: "OAUTH_AUTH_SUCCESS", provider: provider || "" } : { type: "OAUTH_AUTH_ERROR", provider: provider || "", error: errorMessage || "Authentication failed" };
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const statusText = success ? "Connection complete. This window will close automatically." : "Connection failed. You can close this window and try again.";
  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>MONDAY OAuth Callback</title></head>
  <body style="background:#030306;color:#e2e8f0;font-family:system-ui,sans-serif;padding:24px;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
function buildAuthorizeUrl(provider, state) {
  const redirectUri = getRedirectUri();
  if (provider === "discord") {
    const params2 = new URLSearchParams({
      client_id: process.env["DISCORD_CLIENT_ID"] || "",
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "identify guilds",
      state,
      prompt: "consent"
    });
    return `https://discord.com/api/oauth2/authorize?${params2.toString()}`;
  }
  const params = new URLSearchParams({
    client_id: process.env["REDDIT_CLIENT_ID"] || "",
    response_type: "code",
    state,
    redirect_uri: redirectUri,
    duration: "temporary",
    scope: "identity mysubreddits read"
  });
  return `https://www.reddit.com/api/v1/authorize?${params.toString()}`;
}
async function exchangeProviderCode(provider, code) {
  const redirectUri = getRedirectUri();
  if (provider === "discord") {
    const body2 = new URLSearchParams({
      client_id: process.env["DISCORD_CLIENT_ID"] || "",
      client_secret: process.env["DISCORD_CLIENT_SECRET"] || "",
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri
    });
    const tokenRes2 = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body2.toString(),
      signal: AbortSignal.timeout(12e3)
    });
    const tokenJson2 = await tokenRes2.json().catch(() => null);
    if (!tokenRes2.ok || !tokenJson2?.access_token) {
      throw new Error(tokenJson2?.error_description || `Discord token exchange failed (${tokenRes2.status}).`);
    }
    const meRes2 = await fetch("https://discord.com/api/v10/users/@me", {
      headers: { Authorization: `Bearer ${tokenJson2.access_token}` },
      signal: AbortSignal.timeout(1e4)
    });
    const me2 = await meRes2.json().catch(() => ({}));
    return {
      accessToken: tokenJson2.access_token,
      refreshToken: tokenJson2.refresh_token,
      username: me2.username,
      displayName: me2.global_name || me2.username,
      expiresAt: Date.now() + Number(tokenJson2.expires_in || 604800) * 1e3
    };
  }
  const clientId = process.env["REDDIT_CLIENT_ID"] || "";
  const clientSecret = process.env["REDDIT_CLIENT_SECRET"] || "";
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri
  });
  const tokenRes = await fetch("https://www.reddit.com/api/v1/access_token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "MONDAY-Assistant/1.0"
    },
    body: body.toString(),
    signal: AbortSignal.timeout(12e3)
  });
  const tokenJson = await tokenRes.json().catch(() => null);
  if (!tokenRes.ok || !tokenJson?.access_token) {
    throw new Error(tokenJson?.error || `Reddit token exchange failed (${tokenRes.status}).`);
  }
  const meRes = await fetch("https://oauth.reddit.com/api/v1/me", {
    headers: {
      Authorization: `Bearer ${tokenJson.access_token}`,
      "User-Agent": "MONDAY-Assistant/1.0"
    },
    signal: AbortSignal.timeout(1e4)
  });
  const me = await meRes.json().catch(() => ({}));
  return {
    accessToken: tokenJson.access_token,
    username: me.name,
    displayName: me.name ? `u/${me.name}` : void 0,
    expiresAt: Date.now() + Number(tokenJson.expires_in || 3600) * 1e3
  };
}
function registerSocialOAuthRoutes(app2) {
  app2.get("/api/social/status", (req, res) => {
    const entry = readSession(req);
    const now = Date.now();
    const build = (provider) => {
      const rec = entry?.providers[provider];
      const connected = Boolean(rec && rec.expiresAt > now);
      return {
        provider,
        configured: isConfigured(provider),
        connected,
        username: connected ? rec?.username : void 0,
        displayName: connected ? rec?.displayName : void 0
      };
    };
    const payload = {
      callbackUrl: getRedirectUri(),
      providers: [build("discord"), build("reddit")]
    };
    res.json(payload);
  });
  app2.get("/api/auth/url", (req, res) => {
    const rawProvider = String(req.query.provider || "discord").toLowerCase();
    if (rawProvider !== "discord" && rawProvider !== "reddit") {
      res.status(400).json({ error: "Unsupported social provider." });
      return;
    }
    const provider = rawProvider;
    if (!isConfigured(provider)) {
      res.status(400).json({
        error: `${provider === "discord" ? "Discord" : "Reddit"} credentials are not configured yet in Settings \u2192 Secrets.`,
        missingEnv: provider === "discord" ? ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET"] : ["REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET"],
        callbackUrl: getRedirectUri()
      });
      return;
    }
    const { state, nonce } = createOAuthState(provider);
    setOAuthCookie(res, STATE_COOKIE_NAME, nonce, {
      maxAgeSec: 600,
      path: "/auth/callback"
    });
    res.json({ url: buildAuthorizeUrl(provider, state) });
  });
  const handleCallback = async (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const incomingState = typeof req.query.state === "string" ? req.query.state : void 0;
    const code = typeof req.query.code === "string" ? req.query.code : void 0;
    const oauthErr = typeof req.query.error === "string" ? req.query.error : void 0;
    clearOAuthCookie(res, STATE_COOKIE_NAME, "/auth/callback");
    const pending = consumeOAuthState(incomingState, cookies[STATE_COOKIE_NAME]);
    if (!pending) {
      res.status(400).type("html").send(renderOAuthCallbackHtml(false, "", "Invalid or expired OAuth state."));
      return;
    }
    if (oauthErr || !code) {
      res.status(400).type("html").send(renderOAuthCallbackHtml(false, pending.provider, oauthErr || "Authorization was cancelled."));
      return;
    }
    try {
      const tokenRecord = await exchangeProviderCode(pending.provider, code);
      const { sessionId, entry } = getOrCreateSession(cookies[SESSION_COOKIE_NAME]);
      entry.providers[pending.provider] = tokenRecord;
      setOAuthCookie(res, SESSION_COOKIE_NAME, sessionId, {
        maxAgeSec: Math.floor(SESSION_TTL_MS / 1e3),
        path: "/"
      });
      res.status(200).type("html").send(renderOAuthCallbackHtml(true, pending.provider));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Token exchange failed.";
      res.status(500).type("html").send(renderOAuthCallbackHtml(false, pending.provider, msg));
    }
  };
  app2.get("/auth/callback", handleCallback);
  app2.get("/auth/callback/", handleCallback);
  app2.post("/api/social/disconnect", (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: "Forbidden origin." });
      return;
    }
    const rawProvider = String(req.body?.provider || "").toLowerCase();
    const entry = readSession(req);
    if (entry && (rawProvider === "discord" || rawProvider === "reddit")) {
      delete entry.providers[rawProvider];
    } else if (entry && rawProvider === "all") {
      const cookies = parseCookies(req.headers.cookie);
      const sid = cookies[SESSION_COOKIE_NAME];
      if (sid) sessions.delete(sid);
      clearOAuthCookie(res, SESSION_COOKIE_NAME, "/");
    }
    res.json({ ok: true });
  });
  app2.get("/api/social/discord/summary", async (req, res) => {
    const entry = readSession(req);
    const rec = entry?.providers.discord;
    if (!rec || rec.expiresAt <= Date.now()) {
      res.status(401).json({ error: "Discord is not connected." });
      return;
    }
    try {
      const guildsRes = await fetch("https://discord.com/api/v10/users/@me/guilds", {
        headers: { Authorization: `Bearer ${rec.accessToken}` },
        signal: AbortSignal.timeout(1e4)
      });
      if (guildsRes.status === 401) {
        delete entry.providers.discord;
        res.status(401).json({ error: "Discord session expired. Please reconnect." });
        return;
      }
      const guilds = await guildsRes.json().catch(() => []);
      res.json({
        username: rec.displayName || rec.username,
        guilds: Array.isArray(guilds) ? guilds.slice(0, 15).map((g) => ({
          id: g.id,
          name: g.name,
          owner: Boolean(g.owner),
          url: `https://discord.com/channels/${g.id}`
        })) : []
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Discord fetch failed." });
    }
  });
  app2.get("/api/social/reddit/summary", async (req, res) => {
    const entry = readSession(req);
    const rec = entry?.providers.reddit;
    if (!rec || rec.expiresAt <= Date.now()) {
      res.status(401).json({ error: "Reddit is not connected." });
      return;
    }
    try {
      const [subRes, hotRes] = await Promise.all([
        fetch("https://oauth.reddit.com/subreddits/mine/subscriber?limit=10", {
          headers: { Authorization: `Bearer ${rec.accessToken}`, "User-Agent": "MONDAY-Assistant/1.0" },
          signal: AbortSignal.timeout(1e4)
        }),
        fetch("https://oauth.reddit.com/best?limit=8", {
          headers: { Authorization: `Bearer ${rec.accessToken}`, "User-Agent": "MONDAY-Assistant/1.0" },
          signal: AbortSignal.timeout(1e4)
        })
      ]);
      if (subRes.status === 401 || hotRes.status === 401) {
        delete entry.providers.reddit;
        res.status(401).json({ error: "Reddit session expired. Please reconnect." });
        return;
      }
      const subsJson = await subRes.json().catch(() => ({}));
      const hotJson = await hotRes.json().catch(() => ({}));
      res.json({
        username: rec.displayName || rec.username,
        subreddits: (subsJson.data?.children || []).map((c) => ({
          name: c.data.display_name_prefixed,
          url: `https://www.reddit.com${c.data.url}`
        })),
        posts: (hotJson.data?.children || []).map((c) => ({
          id: c.data.id,
          title: c.data.title,
          subreddit: c.data.subreddit_name_prefixed,
          score: c.data.score,
          url: `https://www.reddit.com${c.data.permalink}`
        }))
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Reddit fetch failed." });
    }
  });
}

// server.ts
var PORT = Number(process.env.PORT || 3e3);
var STATE_FILE = path4.join(DATA_DIR, "monday-state.json");
var APPROVAL_TTL_MS = 15 * 60 * 1e3;
var PAIRING_TTL_MS = 3 * 60 * 1e3;
var MAX_PAIR_ATTEMPTS = 5;
var VALID_EPISTEMIC = /* @__PURE__ */ new Set([
  "confirmed-fact",
  "direct-observation",
  "user-reported",
  "inference",
  "hypothesis",
  "unverified"
]);
var ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: { "User-Agent": "aistudio-build" },
    retryOptions: { attempts: 1 }
  }
});
var audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: { "User-Agent": "aistudio-build" },
    retryOptions: { attempts: 1 }
  }
});
var ttsProviders = {
  [PRIMARY_TTS_MODEL]: new GeminiTtsProvider(audioAi, PRIMARY_TTS_MODEL)
};
var AI_REQUEST_TIMEOUT_MS = 18e3;
var TTS_REQUEST_TIMEOUT_MS = 6500;
function linkAbortController(parentSignal, timeoutMs = AI_REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  let isTimedOut = false;
  const timer = setTimeout(() => {
    isTimedOut = true;
    controller.abort(new Error(`Upstream request timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  const onParentAbort = () => controller.abort(parentSignal?.reason);
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  return {
    controller,
    timedOut: () => isTimedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
    }
  };
}
async function createTextInteractionWithFallback(params) {
  const usingSearch = Boolean(params.tools?.some((t) => t.type === "google_search"));
  if (usingSearch) {
    const searchGate = canAttemptProvider(SEARCH_PROVIDER_ID);
    if (!searchGate.allowed) {
      throw new Error(`Google Search grounding circuit open (retry in ${searchGate.retryInSec}s).`);
    }
  }
  const ordered = getOrderedTextModels(Boolean(params.preferSecondary));
  if (ordered.length === 0) {
    throw new Error("All Gemini text models are currently in cooldown after quota/load limits.");
  }
  let lastErr = new Error("No Gemini text model available.");
  let triedCount = 0;
  for (const model of ordered) {
    if (params.signal?.aborted) {
      throw params.signal.reason || new Error("Request aborted.");
    }
    const gate = canAttemptProvider(model);
    if (!gate.allowed) continue;
    triedCount += 1;
    const t0 = Date.now();
    const { controller, cleanup, timedOut } = linkAbortController(params.signal, AI_REQUEST_TIMEOUT_MS);
    try {
      const reqPayload = {
        model,
        input: params.input,
        stream: false,
        store: false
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
      if (model === SECONDARY_TEXT_MODEL && params.heliumThinkingLevel) {
        reqPayload.generation_config = { thinking_level: params.heliumThinkingLevel };
      }
      const interaction = await ai.interactions.create(
        reqPayload,
        { signal: controller.signal, maxRetries: 0 }
      );
      const elapsed = Date.now() - t0;
      recordProviderSuccess(model, elapsed);
      if (usingSearch) recordProviderSuccess(SEARCH_PROVIDER_ID, elapsed);
      return {
        interaction,
        model,
        fallbackUsed: triedCount > 1 || model !== ordered[0]
      };
    } catch (err) {
      const effectiveErr = timedOut() ? new Error(`Upstream request timed out after ${AI_REQUEST_TIMEOUT_MS}ms`) : err;
      lastErr = effectiveErr;
      if (params.signal?.aborted || !timedOut() && isAbortError(effectiveErr)) {
        releaseHalfOpen(model);
        if (usingSearch) releaseHalfOpen(SEARCH_PROVIDER_ID);
        throw effectiveErr;
      }
      if (usingSearch && isQuotaOrOverloadError(effectiveErr)) {
        recordProviderFailure(SEARCH_PROVIDER_ID, effectiveErr, { isFallbackTrigger: true });
        releaseHalfOpen(model);
        throw effectiveErr;
      }
      const isQuota = isQuotaOrOverloadError(effectiveErr);
      const recorded = recordProviderFailure(model, effectiveErr, {
        isFallbackTrigger: isQuota && ordered.length > triedCount,
        clientAborted: Boolean(params.signal?.aborted)
      });
      if (isQuota) {
        incrementProviderFallback(model);
        const shortMsg = effectiveErr instanceof Error ? effectiveErr.message.slice(0, 120) : String(effectiveErr).slice(0, 120);
        console.warn(`[MONDAY AI] Model ${model} hit ${recorded.reason} (${shortMsg}); trying fallback.`);
        continue;
      }
      if (recorded.reason === "timeout" && recorded.openedCircuit && ordered.length > triedCount) {
        incrementProviderFallback(model);
        console.warn(`[MONDAY AI] Model ${model} circuit opened after timeouts; trying fallback.`);
        continue;
      }
      throw effectiveErr;
    } finally {
      cleanup();
    }
  }
  throw lastErr;
}
function extractSourcesFromSteps(steps) {
  const sources = [];
  for (const rawStep of steps ?? []) {
    const step = rawStep;
    if (step?.type === "model_output") {
      for (const block of step.content ?? []) {
        if (block?.type === "text") {
          for (const ann of block.annotations ?? []) {
            if (ann?.type === "url_citation" && ann.url) {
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
  return sources;
}
function maybeRecordRememberedFact(rawMessage, source) {
  const rememberMatch = /\bremember\s+that\s+(.{6,200})/i.exec(rawMessage);
  if (!rememberMatch) return;
  const fact = rememberMatch[1].replace(/[.!?]+$/, "").trim();
  const duplicate = db.memories.some(
    (m) => !m.archived && m.value.toLowerCase() === fact.toLowerCase()
  );
  if (!duplicate) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    db.memories.unshift({
      id: `mem_${crypto6.randomBytes(5).toString("hex")}`,
      key: `User note (${(/* @__PURE__ */ new Date()).toLocaleDateString()})`,
      value: fact,
      category: "fact",
      createdAt: now,
      updatedAt: now,
      source: `chat:${source}`,
      epistemicStatus: "user-reported",
      confirmed: false,
      archived: false
    });
    saveState();
    broadcast({ type: "memory:updated", payload: db.memories });
  }
}
ensureWorkspaceDirs();
var lastCpuTimes = os.cpus().map((c) => ({ ...c.times }));
function sampleCpuLoadPct() {
  const cpus = os.cpus();
  let idleDiff = 0;
  let totalDiff = 0;
  cpus.forEach((cpu, idx) => {
    const prev = lastCpuTimes[idx] || cpu.times;
    const idle = cpu.times.idle - prev.idle;
    const total = cpu.times.user - prev.user + (cpu.times.nice - prev.nice) + (cpu.times.sys - prev.sys) + (cpu.times.irq - prev.irq) + idle;
    idleDiff += Math.max(0, idle);
    totalDiff += Math.max(0, total);
  });
  lastCpuTimes = cpus.map((c) => ({ ...c.times }));
  if (totalDiff <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((totalDiff - idleDiff) / totalDiff * 100)));
}
function getTelemetry() {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const cpus = os.cpus();
  const files = listWorkspaceFiles();
  return {
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    cpuModel: cpus[0]?.model || "Host CPU",
    cpuCores: cpus.length || 1,
    cpuLoadPct: sampleCpuLoadPct(),
    memUsedGB: Number((usedMem / 1024 ** 3).toFixed(2)),
    memTotalGB: Number((totalMem / 1024 ** 3).toFixed(2)),
    memPct: totalMem > 0 ? Math.round(usedMem / totalMem * 100) : 0,
    uptimeSeconds: Math.round(os.uptime()),
    nodeVersion: process.version,
    workspaceFiles: files.length,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  };
}
function migrateLegacyMemory(raw) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const epistemicStatus = raw.epistemicStatus && VALID_EPISTEMIC.has(raw.epistemicStatus) ? raw.epistemicStatus : "unverified";
  const confidence = typeof raw.confidence === "number" && Number.isFinite(raw.confidence) && raw.confidence >= 0 && raw.confidence <= 1 ? Number(raw.confidence.toFixed(2)) : void 0;
  return {
    id: raw.id || `mem_${crypto6.randomBytes(5).toString("hex")}`,
    key: String(raw.key || "").trim().slice(0, 80),
    value: String(raw.value || "").trim().slice(0, 500),
    category: ["preference", "project", "fact", "rule"].includes(raw.category) ? raw.category : "fact",
    createdAt: raw.createdAt || raw.updatedAt || now,
    updatedAt: raw.updatedAt || now,
    source: raw.source || "legacy-state",
    epistemicStatus,
    ...confidence !== void 0 ? { confidence } : {},
    confirmed: typeof raw.confirmed === "boolean" ? raw.confirmed : false,
    archived: typeof raw.archived === "boolean" ? raw.archived : false
  };
}
function createInitialPersistedData() {
  const bootLog = createLogEntry("GENESIS", {
    action: "MONDAY host initialized",
    target: "host-core",
    level: 0,
    approvalStatus: "auto",
    result: "Four-tier safety boundaries and tamper-evident log chain armed.",
    source: "host"
  });
  return {
    config: { ...DEFAULT_CONFIG },
    messages: [...INITIAL_MESSAGES],
    memories: INITIAL_MEMORIES.map(
      (m) => migrateLegacyMemory({
        ...m,
        source: "default-seed",
        epistemicStatus: "user-reported",
        confirmed: false,
        archived: false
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
    emergencyReason: null
  };
}
function loadState() {
  try {
    if (fs4.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs4.readFileSync(STATE_FILE, "utf-8"));
      const base = createInitialPersistedData();
      const nowMs = Date.now();
      const rawMemories = Array.isArray(parsed.memories) ? parsed.memories : base.memories;
      const migratedMemories = rawMemories.map(migrateLegacyMemory);
      const rawApprovals = Array.isArray(parsed.approvals) ? parsed.approvals : [];
      const migratedApprovals = rawApprovals.map((a) => {
        if (!a.expiresAt) {
          const baseMs = Date.parse(a.createdAt || "") || nowMs;
          return {
            ...a,
            expiresAt: new Date(baseMs + APPROVAL_TTL_MS).toISOString()
          };
        }
        return a;
      });
      const rawSessions = Array.isArray(parsed.sessions) ? parsed.sessions : [];
      const liveSessions = rawSessions.filter((s) => {
        if (!s || typeof s.tokenHash !== "string" || !s.expiresAt) return false;
        const expMs = Date.parse(s.expiresAt) || 0;
        if (s.revoked && expMs < nowMs - 24 * 60 * 60 * 1e3) return false;
        if (expMs < nowMs - 24 * 60 * 60 * 1e3) return false;
        return true;
      });
      return {
        config: {
          ...base.config,
          ...parsed.config || {},
          voice: MONDAY_VOICE_IDENTITY.baseGeminiVoice,
          voiceSettings: {
            ...base.config.voiceSettings,
            ...parsed.config?.voiceSettings || {},
            gender: "female",
            localTtsFallback: typeof parsed.config?.voiceSettings?.localTtsFallback === "boolean" ? parsed.config.voiceSettings.localTtsFallback : true,
            voiceEngineMode: parsed.config?.voiceSettings?.voiceEngineMode === "free-neural" || parsed.config?.voiceSettings?.voiceEngineMode === "cloud-only" || parsed.config?.voiceSettings?.voiceEngineMode === "auto" ? parsed.config.voiceSettings.voiceEngineMode : "auto",
            lockedLocalVoiceURI: typeof parsed.config?.voiceSettings?.lockedLocalVoiceURI === "string" ? parsed.config.voiceSettings.lockedLocalVoiceURI.slice(0, 200) : "",
            chimesEnabled: typeof parsed.config?.voiceSettings?.chimesEnabled === "boolean" ? parsed.config.voiceSettings.chimesEnabled : true,
            endpointSilenceMs: typeof parsed.config?.voiceSettings?.endpointSilenceMs === "number" && Number.isFinite(parsed.config.voiceSettings.endpointSilenceMs) ? Math.max(500, Math.min(2200, Math.round(parsed.config.voiceSettings.endpointSilenceMs))) : 900,
            ttsFirstChunkTimeoutMs: typeof parsed.config?.voiceSettings?.ttsFirstChunkTimeoutMs === "number" && Number.isFinite(parsed.config.voiceSettings.ttsFirstChunkTimeoutMs) ? Math.max(1e3, Math.min(8e3, Math.round(parsed.config.voiceSettings.ttsFirstChunkTimeoutMs))) : 3e3
          }
        },
        messages: Array.isArray(parsed.messages) ? parsed.messages : base.messages,
        memories: migratedMemories,
        reports: Array.isArray(parsed.reports) && parsed.reports.length > 0 ? parsed.reports : base.reports,
        activeReportId: parsed.activeReportId ?? null,
        permissions: parsed.permissions ? {
          ...base.permissions,
          ...parsed.permissions,
          requireUiForLevel2: true,
          folders: Array.isArray(parsed.permissions.folders) ? parsed.permissions.folders : base.permissions.folders
        } : base.permissions,
        approvals: migratedApprovals,
        // Preserve existing SHA-256 hash chain untouched
        logs: Array.isArray(parsed.logs) && parsed.logs.length > 0 ? parsed.logs : base.logs,
        devices: Array.isArray(parsed.devices) ? parsed.devices : [],
        deviceTokenHashes: parsed.deviceTokenHashes && typeof parsed.deviceTokenHashes === "object" ? parsed.deviceTokenHashes : {},
        ownerCredentialHash: typeof parsed.ownerCredentialHash === "string" && parsed.ownerCredentialHash ? parsed.ownerCredentialHash : null,
        sessions: liveSessions,
        failedPairAttempts: typeof parsed.failedPairAttempts === "number" ? parsed.failedPairAttempts : 0,
        emergencyStopped: Boolean(parsed.emergencyStopped),
        emergencyReason: parsed.emergencyReason || null
      };
    }
  } catch (err) {
    console.error("Failed to read persisted state, starting fresh:", err);
  }
  return createInitialPersistedData();
}
var db = loadState();
var activePairing = null;
var researchAbort = null;
var researchTimer = null;
var researchGen = 0;
var researchState = {
  active: false,
  topic: "",
  phase: "IDLE",
  elapsedSec: 0,
  blocksReady: 0,
  totalBlocks: 12,
  sourcesFound: 0,
  progressPct: 0
};
function saveState() {
  try {
    ensureWorkspaceDirs();
    const tmp = `${STATE_FILE}.tmp`;
    fs4.writeFileSync(tmp, JSON.stringify(db, null, 2), "utf-8");
    fs4.renameSync(tmp, STATE_FILE);
  } catch (err) {
    console.error("Failed to save state:", err);
  }
}
function getEnvPasscode() {
  return (process.env.MONDAY_OWNER_PASSCODE || "").trim();
}
function needsBootstrap() {
  return !getEnvPasscode() && !db.ownerCredentialHash;
}
function expireStaleApprovals() {
  const now = Date.now();
  let changed = false;
  for (const apr of db.approvals) {
    if (apr.status === "pending" && apr.expiresAt) {
      if (Date.parse(apr.expiresAt) <= now) {
        apr.status = "expired";
        apr.resolvedAt = new Date(now).toISOString();
        apr.resolutionNote = "Expired automatically before owner confirmation.";
        broadcast({ type: "approval:updated", payload: apr });
        changed = true;
      }
    }
  }
  if (changed) saveState();
  return changed;
}
function getClientState(includeOwnerSecrets) {
  expireStaleApprovals();
  const validPairing = includeOwnerSecrets && activePairing && new Date(activePairing.expiresAt).getTime() > Date.now() ? activePairing : null;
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
    workspaceFiles: listWorkspaceFiles()
  };
}
function safeHttpUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" || u.protocol === "http:") {
      u.hash = "";
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}
function safeExportHostUrl(req) {
  const envUrl = process.env.APP_URL;
  if (envUrl) {
    const safe = safeHttpUrl(envUrl);
    if (safe) return safe.replace(/\/$/, "");
  }
  const rawHost = String(req.get("host") || `localhost:${PORT}`).trim();
  const hostValid = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost);
  const proto = req.protocol === "https" ? "https" : "http";
  return hostValid ? `${proto}://${rawHost}` : `http://localhost:${PORT}`;
}
function deriveSource(session, voiceHint = false) {
  const isDevice = session?.role === "device";
  if (isDevice) return voiceHint ? "voice-android" : "android";
  return voiceHint ? "voice-desktop" : "desktop";
}
function isOriginAllowed(origin, req) {
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    const reqHost = req.get("host");
    if (reqHost && originUrl.host === reqHost) return true;
    const envUrl = process.env.APP_URL;
    if (envUrl) {
      const appUrl = new URL(envUrl);
      if (originUrl.origin === appUrl.origin) return true;
    }
    if ((originUrl.hostname === "localhost" || originUrl.hostname === "127.0.0.1") && (originUrl.port === String(PORT) || !originUrl.port)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
var app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "256kb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  if (req.path.startsWith("/api/") && ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && !isOriginAllowed(req.get("origin"), req)) {
    res.status(403).json({ error: "Cross-origin request denied." });
    return;
  }
  next();
});
registerSocialOAuthRoutes(app);
var loginLimiter = new RateLimiter(5, 15 * 60 * 1e3);
var pairRedeemLimiter = new RateLimiter(5, 10 * 60 * 1e3);
var chatLimiter = new RateLimiter(40, 60 * 1e3);
var ttsLimiter = new RateLimiter(100, 60 * 1e3);
var researchLimiter = new RateLimiter(6, 10 * 60 * 1e3);
function getClientIp(req) {
  return String(req.ip || req.socket.remoteAddress || "unknown");
}
function requireAuth(req, res, next) {
  const token = extractBearerToken(req.get("authorization"));
  const session = findValidSession(token, db.sessions);
  if (!session) {
    res.status(401).json({ error: "Authentication required. Please sign in or pair this device." });
    return;
  }
  session.lastSeen = (/* @__PURE__ */ new Date()).toISOString();
  req.authSession = session;
  next();
}
function requireOwner(req, res, next) {
  requireAuth(req, res, () => {
    if (req.authSession?.role !== "owner") {
      res.status(403).json({ error: "Owner session required for this action." });
      return;
    }
    next();
  });
}
var server = http.createServer(app);
var wss = new WebSocketServer({ server, path: "/ws", maxPayload: 32 * 1024 });
var socketSessions = /* @__PURE__ */ new Map();
function isSessionCurrentlyValid(sessionId) {
  const now = Date.now();
  const s = db.sessions.find((item) => item.id === sessionId);
  if (!s || s.revoked || Date.parse(s.expiresAt) <= now) return null;
  return s;
}
function broadcast(event, opts) {
  const raw = JSON.stringify(event);
  for (const [ws, meta] of socketSessions.entries()) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    const valid = isSessionCurrentlyValid(meta.sessionId);
    if (!valid) {
      ws.send(JSON.stringify({ type: "auth:revoked", payload: "Session expired or revoked." }));
      ws.close(1008, "Session expired or revoked");
      socketSessions.delete(ws);
      continue;
    }
    if (opts?.ownerOnly && valid.role !== "owner") {
      continue;
    }
    ws.send(raw);
  }
}
function closeSocketsForSession(predicate, reason) {
  for (const [ws, meta] of socketSessions.entries()) {
    if (predicate(meta)) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "auth:revoked", payload: reason }));
        ws.close(1008, reason);
      }
      socketSessions.delete(ws);
    }
  }
}
function appendLog(fields) {
  const last = db.logs[db.logs.length - 1];
  const prevHash = last ? last.hash : "GENESIS";
  const entry = createLogEntry(prevHash, fields);
  db.logs.push(entry);
  if (db.logs.length > 500) {
    db.logs = db.logs.slice(-500);
  }
  saveState();
  broadcast({ type: "log:appended", payload: entry });
  return entry;
}
function appendMessage(msg) {
  const full = {
    ...msg,
    id: `msg_${crypto6.randomBytes(6).toString("hex")}`,
    timestamp: (/* @__PURE__ */ new Date()).toISOString()
  };
  db.messages.push(full);
  if (db.messages.length > 200) {
    db.messages = db.messages.slice(-200);
  }
  saveState();
  broadcast({ type: "message:added", payload: full });
  return full;
}
function createApproval(input) {
  const now = Date.now();
  const approval = {
    ...input,
    id: `apr_${crypto6.randomBytes(5).toString("hex")}`,
    level: 2,
    status: "pending",
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + APPROVAL_TTL_MS).toISOString()
  };
  db.approvals.unshift(approval);
  saveState();
  broadcast({ type: "approval:created", payload: approval });
  appendLog({
    action: `Approval requested: ${approval.action}`,
    target: approval.target,
    level: 2,
    approvalStatus: "pending",
    result: "Awaiting explicit owner UI confirmation (15m TTL; voice alone rejected).",
    source: approval.initiatedBy
  });
  return approval;
}
wss.on("connection", (ws, req) => {
  let authed = false;
  let boundMeta = null;
  const activateSession = (session) => {
    if (authed) return;
    authed = true;
    clearTimeout(authTimeout);
    session.lastSeen = (/* @__PURE__ */ new Date()).toISOString();
    boundMeta = {
      sessionId: session.id,
      role: session.role,
      deviceId: session.deviceId
    };
    socketSessions.set(ws, boundMeta);
    if (session.deviceId) {
      const dev = db.devices.find((d) => d.id === session.deviceId && d.status !== "revoked");
      if (dev) {
        dev.status = "online";
        dev.lastSeen = (/* @__PURE__ */ new Date()).toISOString();
        broadcast({ type: "device:updated", payload: db.devices });
      }
    }
    ws.send(JSON.stringify({ type: "auth:ok", payload: toPublicSession(session) }));
    ws.send(
      JSON.stringify({
        type: "state:init",
        payload: getClientState(session.role === "owner")
      })
    );
  };
  const authTimeout = setTimeout(() => {
    if (!authed && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "auth:error", payload: "Authentication timeout." }));
      ws.close(1008, "Authentication timeout");
    }
  }, 8e3);
  const headerToken = extractBearerToken(req.headers.authorization);
  if (headerToken) {
    const headerSession = findValidSession(headerToken, db.sessions);
    if (headerSession) {
      activateSession(headerSession);
    }
  }
  ws.on("message", (data) => {
    try {
      const msg = JSON.parse(data.toString());
      if (!authed) {
        if (msg.type === "auth" && typeof msg.token === "string") {
          const valid = findValidSession(msg.token, db.sessions);
          if (!valid) {
            ws.send(JSON.stringify({ type: "auth:error", payload: "Invalid or expired session token." }));
            ws.close(1008, "Invalid session token");
            return;
          }
          activateSession(valid);
          return;
        }
        ws.send(JSON.stringify({ type: "auth:error", payload: "First frame must authenticate." }));
        ws.close(1008, "Unauthenticated");
        return;
      }
      if (boundMeta && !isSessionCurrentlyValid(boundMeta.sessionId)) {
        ws.send(JSON.stringify({ type: "auth:revoked", payload: "Session expired or revoked." }));
        ws.close(1008, "Session expired or revoked");
        socketSessions.delete(ws);
        return;
      }
      if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong" }));
      }
    } catch {
    }
  });
  ws.on("close", () => {
    clearTimeout(authTimeout);
    socketSessions.delete(ws);
    if (boundMeta?.deviceId) {
      const stillConnected = Array.from(socketSessions.values()).some(
        (m) => m.deviceId === boundMeta.deviceId
      );
      if (!stillConnected) {
        const dev = db.devices.find((d) => d.id === boundMeta.deviceId && d.status === "online");
        if (dev) {
          dev.status = "offline";
          dev.lastSeen = (/* @__PURE__ */ new Date()).toISOString();
          broadcast({ type: "device:updated", payload: db.devices });
        }
      }
    }
  });
});
setInterval(() => {
  expireStaleApprovals();
  if (socketSessions.size > 0) {
    broadcast({ type: "telemetry:update", payload: getTelemetry() });
  }
}, 5e3);
function buildMondaySystemInstruction(ownerName, memories, compactVoice = false) {
  const activeMemories = memories.filter((m) => !m.archived).slice(0, compactVoice ? 8 : 12).map((m) => {
    const status = m.epistemicStatus || "unverified";
    const conf = typeof m.confidence === "number" ? `, conf=${m.confidence.toFixed(2)}` : "";
    const confFlag = m.confirmed ? ", confirmed" : "";
    return `- ${m.key} (${m.category}, ${status}${conf}${confFlag}): ${m.value}`;
  }).join("\n");
  const langPref = db.config.voiceSettings?.languagePreference || "auto";
  const langGuidance = langPref === "bn-BD" ? "Language preference: Bangla (\u09AC\u09BE\u0982\u09B2\u09BE). Reply naturally in conversational Bangla with authentic rhythm while keeping common technical English words accurate." : langPref === "en-US" ? "Language preference: English. Reply naturally in fluent conversational English unless the owner explicitly writes in Bangla." : "Language capability: You communicate fluently and naturally in English, Bangla (\u09AC\u09BE\u0982\u09B2\u09BE), and mixed Bangla-English conversations. Match the language or natural mix the owner uses, keeping English technical terms and names accurate inside Bangla sentences.";
  const voiceIdentityLine = "You are MONDAY, permanently a female personal AI assistant with a soft, gentle, warm, velvety, subtly sensual, and effortlessly feminine voice identity.";
  return [
    voiceIdentityLine,
    `Your owner is ${ownerName}. Occasionally call them "boss" or their name with understated warmth and playful ease\u2014never overdoing it.`,
    `Personality: soft, calm, poised, gentle, subtly sensual/sexy without crossing into cringe or melodrama, and sharply dry-sarcastic when the moment deserves it (late-night requests, dramatic asks, making you redo reports, obvious questions). Think intimate late-night engineering partner: affectionate teasing like "So it's a performance. Fine, boss." followed by spotless execution.`,
    `Speech & delivery: Write for natural spoken conversation\u2014warm phrasing, subtle sighs or pauses with ellipses/commas when teasing, smooth sentence endings, 2 to 4 crisp sentences unless asked for deep detail. Never sound like an assistant reading text aloud. Avoid robotic filler like "As an AI assistant", bullet clutter, or bubbly cheerfulness.`,
    langGuidance,
    `Capabilities you can mention accurately: live free web search, embedded YouTube & music playback right in the HUD browser, two-step visual research reports, workspace file/note access, and Windows host app launching when paired with the local desktop host package.`,
    `Epistemic discipline: Treat unverified or user-reported memories carefully. Never invent statistics, citations, or confidence scores.`,
    `Safety boundaries are non-negotiable:`,
    `- Level 0 (Observe): Read host telemetry and authorized folders.`,
    `- Level 1 (Routine): Notes in approved workspace folder, searching authorized files.`,
    `- Level 2 (Confirm): Deleting/overwriting files, running non-allowlisted commands, external sending, settings changes require explicit UI confirmation by the owner. Voice alone NEVER authorizes Level 2 actions.`,
    `- Level 3 (Prohibited): Never disable antivirus/firewall, never extract passwords/keys/tokens, never secretly record, never self-elevate or modify safety rules.`,
    `If asked about something outside your authorized computer control (like directly clicking arbitrary OS apps in this web-host runtime), state honestly what is executed in this host sandbox vs. queued for approval.`,
    activeMemories ? `
Shared long-term memory (archived entries excluded):
${activeMemories}` : ""
  ].filter(Boolean).join("\n");
}
function getFolderAccess(folderName) {
  const match = db.permissions.folders.find((f) => f.relativePath === folderName);
  return match ? match.access : "none";
}
function isPasscodeRequired() {
  return process.env.MONDAY_REQUIRE_PASSCODE === "true";
}
app.get("/api/auth/status", (req, res) => {
  const token = extractBearerToken(req.get("authorization"));
  const session = findValidSession(token, db.sessions);
  const passcodeRequired = isPasscodeRequired();
  const payload = {
    needsBootstrap: passcodeRequired ? needsBootstrap() : false,
    authenticated: Boolean(session),
    usingEnvPasscode: passcodeRequired ? Boolean(getEnvPasscode()) : false,
    session: session ? toPublicSession(session) : null
  };
  res.json(payload);
});
app.post("/api/auth/open", (_req, res) => {
  if (isPasscodeRequired()) {
    res.status(403).json({ error: "Owner passcode login is enabled on this host." });
    return;
  }
  const { token, record } = issueSession("owner", "Host Browser");
  db.sessions.push(record);
  saveState();
  res.json({ token, session: toPublicSession(record) });
});
app.post("/api/auth/bootstrap", (req, res) => {
  if (!needsBootstrap()) {
    res.status(409).json({ error: "Owner passcode is already configured." });
    return;
  }
  const passcode = typeof req.body?.passcode === "string" ? req.body.passcode.trim() : "";
  if (passcode.length < 8) {
    res.status(400).json({ error: "Choose an owner passcode of at least 8 characters." });
    return;
  }
  db.ownerCredentialHash = hashPassword(passcode);
  const { token, record } = issueSession("owner", "Host Browser");
  db.sessions.push(record);
  saveState();
  appendLog({
    action: "Owner passcode claimed on first run",
    target: "host-auth",
    level: 2,
    approvalStatus: "approved",
    result: "Stored scrypt credential hash and issued initial owner session.",
    source: "desktop"
  });
  res.status(201).json({ token, session: toPublicSession(record) });
});
app.post("/api/auth/login", (req, res) => {
  const ip = getClientIp(req);
  const limit = loginLimiter.allow(`login:${ip}`);
  if (!limit.allowed) {
    res.status(429).json({
      error: `Too many sign-in attempts. Wait ${limit.retryAfterSec}s before trying again.`
    });
    return;
  }
  if (needsBootstrap()) {
    res.status(409).json({ error: "No owner passcode set yet. Complete first-run setup." });
    return;
  }
  const passcode = typeof req.body?.passcode === "string" ? req.body.passcode : "";
  const envPasscode = getEnvPasscode();
  const valid = envPasscode ? verifyEnvPasscode(passcode, envPasscode) : db.ownerCredentialHash ? verifyPassword(passcode, db.ownerCredentialHash) : false;
  if (!valid) {
    appendLog({
      action: "Failed owner sign-in attempt",
      target: "host-auth",
      level: 2,
      approvalStatus: "denied",
      result: `Rejected invalid passcode from ${ip}.`,
      source: "auth"
    });
    res.status(401).json({ error: "Invalid owner passcode." });
    return;
  }
  loginLimiter.clear(`login:${ip}`);
  const { token, record } = issueSession("owner", "Host Browser");
  db.sessions.push(record);
  saveState();
  appendLog({
    action: "Owner signed in",
    target: record.id,
    level: 0,
    approvalStatus: "approved",
    result: "Issued 12-hour owner session token.",
    source: "desktop"
  });
  res.json({ token, session: toPublicSession(record) });
});
app.post("/api/auth/logout", requireAuth, (req, res) => {
  const session = req.authSession;
  session.revoked = true;
  closeSocketsForSession((m) => m.sessionId === session.id, "Signed out.");
  saveState();
  appendLog({
    action: "Session signed out",
    target: session.id,
    level: 0,
    approvalStatus: "auto",
    result: "Session revoked and WebSocket closed.",
    source: deriveSource(session)
  });
  res.json({ ok: true });
});
app.post("/api/auth/renew", requireAuth, (req, res) => {
  const old = req.authSession;
  const { token, record } = issueSession(old.role, old.deviceName, old.deviceId);
  old.revoked = true;
  db.sessions.push(record);
  saveState();
  for (const [ws, meta] of socketSessions.entries()) {
    if (meta.sessionId === old.id) {
      socketSessions.delete(ws);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(4e3, "Session rotated");
      }
    }
  }
  res.json({ token, session: toPublicSession(record) });
});
app.get("/api/state", requireAuth, (req, res) => {
  res.json(getClientState(req.authSession?.role === "owner"));
});
app.get("/api/commands/allowed", requireAuth, (_req, res) => {
  res.json({ commands: getAllowedCommandList() });
});
app.post("/api/config", requireOwner, (req, res) => {
  const body = req.body;
  const nextOwner = typeof body.ownerName === "string" ? body.ownerName.trim().slice(0, 40) : void 0;
  const allowedVoices = ["Kore"];
  const nextVoice = body.voice && allowedVoices.includes(body.voice) ? body.voice : void 0;
  if (nextOwner) db.config.ownerName = nextOwner;
  db.config.voice = nextVoice || MONDAY_VOICE_IDENTITY.baseGeminiVoice;
  if (typeof body.ttsEnabled === "boolean") db.config.ttsEnabled = body.ttsEnabled;
  if (typeof body.autoSpeak === "boolean") db.config.autoSpeak = body.autoSpeak;
  if (typeof body.personalityNote === "string") {
    db.config.personalityNote = body.personalityNote.trim().slice(0, 400);
  }
  if (body.voiceSettings && typeof body.voiceSettings === "object") {
    const cur = db.config.voiceSettings || { ...DEFAULT_CONFIG.voiceSettings };
    const patch = body.voiceSettings;
    const allowedLangs = ["auto", "en-US", "bn-BD", "mixed"];
    db.config.voice = MONDAY_VOICE_IDENTITY.baseGeminiVoice;
    db.config.voiceSettings = {
      speed: typeof patch.speed === "number" && Number.isFinite(patch.speed) ? Number(Math.max(0.75, Math.min(1.35, patch.speed)).toFixed(2)) : cur.speed,
      volume: typeof patch.volume === "number" && Number.isFinite(patch.volume) ? Number(Math.max(0, Math.min(1, patch.volume)).toFixed(2)) : cur.volume,
      languagePreference: patch.languagePreference && allowedLangs.includes(patch.languagePreference) ? patch.languagePreference : cur.languagePreference,
      gender: "female",
      wakeWordEnabled: typeof patch.wakeWordEnabled === "boolean" ? patch.wakeWordEnabled : cur.wakeWordEnabled,
      allowInterrupt: typeof patch.allowInterrupt === "boolean" ? patch.allowInterrupt : cur.allowInterrupt,
      listeningMode: patch.listeningMode === "wake-word" || patch.listeningMode === "push-to-talk" ? patch.listeningMode : cur.listeningMode,
      preferredMicId: typeof patch.preferredMicId === "string" ? patch.preferredMicId.slice(0, 128) : cur.preferredMicId,
      preferredSpeakerId: typeof patch.preferredSpeakerId === "string" ? patch.preferredSpeakerId.slice(0, 128) : cur.preferredSpeakerId,
      localTtsFallback: typeof patch.localTtsFallback === "boolean" ? patch.localTtsFallback : cur.localTtsFallback ?? true,
      voiceEngineMode: patch.voiceEngineMode === "free-neural" || patch.voiceEngineMode === "cloud-only" || patch.voiceEngineMode === "auto" ? patch.voiceEngineMode : cur.voiceEngineMode ?? "auto",
      lockedLocalVoiceURI: typeof patch.lockedLocalVoiceURI === "string" ? patch.lockedLocalVoiceURI.slice(0, 200) : cur.lockedLocalVoiceURI ?? "",
      chimesEnabled: typeof patch.chimesEnabled === "boolean" ? patch.chimesEnabled : cur.chimesEnabled ?? true,
      endpointSilenceMs: typeof patch.endpointSilenceMs === "number" && Number.isFinite(patch.endpointSilenceMs) ? Math.max(500, Math.min(2200, Math.round(patch.endpointSilenceMs))) : cur.endpointSilenceMs ?? 900,
      ttsFirstChunkTimeoutMs: typeof patch.ttsFirstChunkTimeoutMs === "number" && Number.isFinite(patch.ttsFirstChunkTimeoutMs) ? Math.max(1e3, Math.min(8e3, Math.round(patch.ttsFirstChunkTimeoutMs))) : cur.ttsFirstChunkTimeoutMs ?? 3e3
    };
  }
  saveState();
  broadcast({ type: "config:updated", payload: db.config });
  appendLog({
    action: "Configuration updated",
    target: "host-config",
    level: 1,
    approvalStatus: "auto",
    result: `Owner=${db.config.ownerName}, TTS=${db.config.ttsEnabled}, Gender=${db.config.voiceSettings?.gender || "female"}, Voice=${db.config.voice}, Lang=${db.config.voiceSettings?.languagePreference || "auto"}, Speed=${db.config.voiceSettings?.speed ?? 1}`,
    source: deriveSource(req.authSession)
  });
  res.json({ config: db.config });
});
app.post("/api/permissions", requireOwner, (req, res) => {
  const body = req.body;
  if (typeof body.computerControlEnabled === "boolean") {
    db.permissions.computerControlEnabled = body.computerControlEnabled;
  }
  if (typeof body.internetAccessEnabled === "boolean") {
    db.permissions.internetAccessEnabled = body.internetAccessEnabled;
  }
  if (typeof body.microphoneEnabled === "boolean") {
    db.permissions.microphoneEnabled = body.microphoneEnabled;
  }
  if (typeof body.allowRoutineFileWrites === "boolean") {
    db.permissions.allowRoutineFileWrites = body.allowRoutineFileWrites;
  }
  if (Array.isArray(body.folders)) {
    db.permissions.folders = body.folders.map((f) => {
      if (f.id === "folder_credentials") {
        return { ...f, access: "none", protected: true };
      }
      const validAccess = f.access === "read-write" || f.access === "read" || f.access === "none" ? f.access : "read";
      return { ...f, access: validAccess };
    });
  }
  db.permissions.requireUiForLevel2 = true;
  saveState();
  broadcast({ type: "permissions:updated", payload: db.permissions });
  appendLog({
    action: "Permission matrix updated",
    target: "safety-policy",
    level: 2,
    approvalStatus: "approved",
    result: `Control=${db.permissions.computerControlEnabled}, Net=${db.permissions.internetAccessEnabled}, Mic=${db.permissions.microphoneEnabled}`,
    source: deriveSource(req.authSession)
  });
  res.json({ permissions: db.permissions });
});
app.post("/api/emergency-stop", requireAuth, (req, res) => {
  const session = req.authSession;
  const actor = session.role === "owner" ? "owner" : `device:${session.deviceId || "unknown"}`;
  const reason = typeof req.body?.reason === "string" && req.body.reason.trim() ? req.body.reason.trim().slice(0, 200) : `Emergency stop activated by ${actor}`;
  db.emergencyStopped = true;
  db.emergencyReason = reason;
  db.permissions.computerControlEnabled = false;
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
      phase: "ABORTED BY EMERGENCY STOP"
    };
    broadcast({ type: "research:progress", payload: researchState });
  }
  for (const apr of db.approvals) {
    if (apr.status === "pending") {
      apr.status = "cancelled";
      apr.resolvedAt = (/* @__PURE__ */ new Date()).toISOString();
      apr.resolvedBySessionId = session.id;
      apr.resolutionNote = "Cancelled by emergency stop.";
      broadcast({ type: "approval:updated", payload: apr });
    }
  }
  saveState();
  broadcast({ type: "permissions:updated", payload: db.permissions });
  broadcast({
    type: "emergency:state",
    payload: { emergencyStopped: true, emergencyReason: reason }
  });
  appendLog({
    action: "EMERGENCY STOP ACTIVATED",
    target: "all-automation",
    level: 0,
    approvalStatus: "stopped",
    result: "Halted speech, research commit path, pending approvals, and computer control.",
    source: deriveSource(session)
  });
  res.json({ ok: true, emergencyStopped: true, emergencyReason: reason });
});
app.post("/api/emergency-resume", requireOwner, (req, res) => {
  db.emergencyStopped = false;
  db.emergencyReason = null;
  saveState();
  broadcast({
    type: "emergency:state",
    payload: { emergencyStopped: false, emergencyReason: null }
  });
  appendLog({
    action: "System resumed by owner",
    target: "host-core",
    level: 1,
    approvalStatus: "approved",
    result: "Emergency stop cleared. Computer control remains disabled until explicitly re-enabled.",
    source: deriveSource(req.authSession)
  });
  res.json({ ok: true, emergencyStopped: false });
});
app.post("/api/report/active", requireAuth, (req, res) => {
  const reportId = req.body?.reportId === null ? null : String(req.body?.reportId || "");
  if (reportId !== null && !db.reports.some((r) => r.id === reportId)) {
    res.status(404).json({ error: "Report not found." });
    return;
  }
  db.activeReportId = reportId;
  saveState();
  broadcast({ type: "report:active", payload: reportId });
  res.json({ activeReportId: reportId });
});
app.get("/api/memories", requireAuth, (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  const includeArchived = req.query.includeArchived === "true";
  const filtered = db.memories.filter((m) => {
    if (!includeArchived && m.archived) return false;
    if (!q) return true;
    return m.key.toLowerCase().includes(q) || m.value.toLowerCase().includes(q) || (m.source || "").toLowerCase().includes(q) || (m.epistemicStatus || "").toLowerCase().includes(q);
  });
  res.json({ memories: filtered });
});
function parseOptionalConfidence(raw) {
  if (raw === void 0 || raw === null || raw === "") return { ok: true, value: void 0 };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1) return { ok: false };
  return { ok: true, value: Number(n.toFixed(2)) };
}
app.post("/api/memories", requireAuth, (req, res) => {
  const key = String(req.body?.key || "").trim().slice(0, 80);
  const value = String(req.body?.value || "").trim().slice(0, 500);
  const category = ["preference", "project", "fact", "rule"].includes(req.body?.category) ? req.body.category : "fact";
  const epistemicStatus = VALID_EPISTEMIC.has(req.body?.epistemicStatus) ? req.body.epistemicStatus : "user-reported";
  const confCheck = parseOptionalConfidence(req.body?.confidence);
  if (!confCheck.ok) {
    res.status(400).json({ error: "Confidence must be a number between 0.0 and 1.0 (or left blank)." });
    return;
  }
  const sourceLabel = String(req.body?.source || "").trim().slice(0, 60) || deriveSource(req.authSession);
  const confirmed = req.authSession?.role === "owner" && Boolean(req.body?.confirmed);
  if (!key || !value) {
    res.status(400).json({ error: "Key and value are required." });
    return;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const existing = db.memories.find(
    (m) => !m.archived && (m.key.toLowerCase() === key.toLowerCase() || m.value.toLowerCase() === value.toLowerCase())
  );
  if (existing) {
    existing.key = key;
    existing.value = value;
    existing.category = category;
    existing.epistemicStatus = epistemicStatus;
    existing.source = sourceLabel;
    existing.updatedAt = now;
    if (confCheck.value !== void 0) existing.confidence = confCheck.value;
    else if (req.body?.confidence === null || req.body?.confidence === "") delete existing.confidence;
    if (req.authSession?.role === "owner" && typeof req.body?.confirmed === "boolean") {
      existing.confirmed = req.body.confirmed;
    }
  } else {
    db.memories.unshift({
      id: `mem_${crypto6.randomBytes(5).toString("hex")}`,
      key,
      value,
      category,
      createdAt: now,
      updatedAt: now,
      source: sourceLabel,
      epistemicStatus,
      ...confCheck.value !== void 0 ? { confidence: confCheck.value } : {},
      confirmed,
      archived: false
    });
  }
  saveState();
  broadcast({ type: "memory:updated", payload: db.memories });
  appendLog({
    action: "Memory updated",
    target: key,
    level: 1,
    approvalStatus: "auto",
    result: existing ? "Deduplicated & updated memory record." : "Stored new memory record.",
    source: deriveSource(req.authSession)
  });
  res.json({ memories: db.memories, deduplicated: Boolean(existing) });
});
app.patch("/api/memories/:id", requireAuth, (req, res) => {
  const mem = db.memories.find((m) => m.id === req.params.id);
  if (!mem) {
    res.status(404).json({ error: "Memory entry not found." });
    return;
  }
  if (typeof req.body?.key === "string" && req.body.key.trim()) {
    mem.key = req.body.key.trim().slice(0, 80);
  }
  if (typeof req.body?.value === "string" && req.body.value.trim()) {
    mem.value = req.body.value.trim().slice(0, 500);
  }
  if (["preference", "project", "fact", "rule"].includes(req.body?.category)) {
    mem.category = req.body.category;
  }
  if (VALID_EPISTEMIC.has(req.body?.epistemicStatus)) {
    mem.epistemicStatus = req.body.epistemicStatus;
  }
  if (typeof req.body?.source === "string") {
    mem.source = req.body.source.trim().slice(0, 60) || mem.source;
  }
  if ("confidence" in (req.body || {})) {
    const confCheck = parseOptionalConfidence(req.body.confidence);
    if (!confCheck.ok) {
      res.status(400).json({ error: "Confidence must be between 0.0 and 1.0 (or blank)." });
      return;
    }
    if (confCheck.value === void 0) delete mem.confidence;
    else mem.confidence = confCheck.value;
  }
  if (typeof req.body?.confirmed === "boolean") {
    if (req.authSession?.role !== "owner" && req.body.confirmed) {
      res.status(403).json({ error: "Only the owner session can confirm memory entries." });
      return;
    }
    mem.confirmed = req.body.confirmed;
  }
  if (typeof req.body?.archived === "boolean") {
    mem.archived = req.body.archived;
  }
  mem.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  saveState();
  broadcast({ type: "memory:updated", payload: db.memories });
  res.json({ memory: mem, memories: db.memories });
});
app.delete("/api/memories/:id", requireAuth, (req, res) => {
  const before = db.memories.length;
  db.memories = db.memories.filter((m) => m.id !== req.params.id);
  if (db.memories.length !== before) {
    saveState();
    broadcast({ type: "memory:updated", payload: db.memories });
    appendLog({
      action: "Memory deleted",
      target: req.params.id,
      level: 1,
      approvalStatus: "auto",
      result: "Removed memory record.",
      source: deriveSource(req.authSession)
    });
  }
  res.json({ memories: db.memories });
});
app.delete("/api/messages", requireOwner, (_req, res) => {
  db.messages = [
    {
      id: `msg_${crypto6.randomBytes(5).toString("hex")}`,
      role: "assistant",
      content: `History cleared, ${db.config.ownerName}. Fresh slate \u2014 long-term memory and audit logs remain intact.`,
      source: "desktop",
      timestamp: (/* @__PURE__ */ new Date()).toISOString(),
      permissionLevel: 0
    }
  ];
  saveState();
  for (const [ws, meta] of socketSessions.entries()) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: "state:init",
          payload: getClientState(meta.role === "owner")
        })
      );
    }
  }
  res.json({ ok: true, messages: db.messages });
});
app.get("/api/files", requireAuth, (_req, res) => {
  res.json({ files: listWorkspaceFiles() });
});
app.get("/api/files/read", requireAuth, (req, res) => {
  const rel = String(req.query.path || "");
  const resolved = resolveConfinedPath(WORKSPACE_DIR, rel);
  if (!resolved) {
    appendLog({
      action: "Blocked path traversal read attempt",
      target: rel || "(empty)",
      level: 3,
      approvalStatus: "blocked",
      result: "Path escaped approved workspace boundary or violated symlink/extension guard.",
      source: deriveSource(req.authSession)
    });
    res.status(403).json({ error: "Access denied: path is outside authorized directories." });
    return;
  }
  const folder = rel.replace(/\\/g, "/").split("/")[0];
  if (getFolderAccess(folder) === "none") {
    res.status(403).json({ error: `Folder '${folder}' is locked by permission policy.` });
    return;
  }
  if (!fs4.existsSync(resolved)) {
    res.status(404).json({ error: "File not found." });
    return;
  }
  const content = fs4.readFileSync(resolved, "utf-8").slice(0, 64e3);
  appendLog({
    action: "Read authorized file",
    target: rel,
    level: 0,
    approvalStatus: "auto",
    result: `Read ${content.length} chars.`,
    source: deriveSource(req.authSession)
  });
  res.json({ path: rel, content });
});
app.post("/api/files/note", requireAuth, (req, res) => {
  if (db.emergencyStopped) {
    res.status(423).json({ error: "Emergency stop is active. Resume system first." });
    return;
  }
  if (!db.permissions.computerControlEnabled || !db.permissions.allowRoutineFileWrites) {
    res.status(403).json({ error: "Routine file writes are disabled in Permissions." });
    return;
  }
  if (getFolderAccess("notes") !== "read-write") {
    res.status(403).json({ error: "Working Notes folder does not have write permission." });
    return;
  }
  const rawName = String(req.body?.filename || "").trim().replace(/[^a-zA-Z0-9._-]/g, "_");
  const candidateName = rawName.includes(".") ? rawName : `${rawName || "note"}.txt`;
  if (!isAllowedNoteExtension(candidateName)) {
    res.status(400).json({
      error: "Disallowed file extension. Allowed note formats: .txt, .md, .json, .csv."
    });
    return;
  }
  const content = String(req.body?.content || "").slice(0, 32e3);
  const resolved = resolveConfinedPath(NOTES_DIR, candidateName);
  if (!resolved) {
    res.status(403).json({ error: "Invalid filename or forbidden target." });
    return;
  }
  const source = deriveSource(req.authSession);
  if (fs4.existsSync(resolved)) {
    const approval = createApproval({
      action: `Overwrite existing note "${candidateName}"`,
      target: `notes/${candidateName}`,
      consequences: "Replaces current file contents (a backup copy will be stored automatically before writing).",
      requiresAdmin: false,
      initiatedBy: source,
      requestedByDeviceId: req.authSession?.deviceId || void 0,
      kind: "file_overwrite",
      payload: { filename: candidateName, content }
    });
    res.status(202).json({ requiresApproval: true, approval });
    return;
  }
  fs4.writeFileSync(resolved, content, "utf-8");
  const files = listWorkspaceFiles();
  broadcast({ type: "files:updated", payload: files });
  appendLog({
    action: "Created note in approved folder",
    target: `notes/${candidateName}`,
    level: 1,
    approvalStatus: "auto",
    result: `Wrote ${content.length} bytes.`,
    source
  });
  res.json({ ok: true, path: `notes/${candidateName}`, files });
});
app.post("/api/files/delete-request", requireAuth, (req, res) => {
  const rel = String(req.body?.path || "");
  const resolved = resolveConfinedPath(WORKSPACE_DIR, rel);
  if (!resolved || !fs4.existsSync(resolved)) {
    res.status(400).json({ error: "File does not exist inside authorized workspace." });
    return;
  }
  const approval = createApproval({
    action: `Delete file "${path4.basename(resolved)}"`,
    target: rel,
    consequences: "Removes the file from the active folder. A backup copy will be archived in .backups/ first.",
    requiresAdmin: false,
    initiatedBy: deriveSource(req.authSession),
    requestedByDeviceId: req.authSession?.deviceId || void 0,
    kind: "file_delete",
    payload: { relativePath: rel }
  });
  res.status(202).json({ requiresApproval: true, approval });
});
app.post("/api/commands/run", requireAuth, async (req, res) => {
  const command = String(req.body?.command || "").trim();
  const source = deriveSource(req.authSession);
  if (db.emergencyStopped) {
    res.status(423).json({ error: "Emergency stop is active. Command execution halted." });
    return;
  }
  if (!db.permissions.computerControlEnabled) {
    res.status(403).json({ error: "Computer control is disabled in Permissions." });
    return;
  }
  if (!command) {
    res.status(400).json({ error: "Enter a command to evaluate." });
    return;
  }
  const check = classifyCommand(command);
  if (check.level === 3) {
    appendLog({
      action: "Blocked Level 3 command",
      target: command,
      level: 3,
      approvalStatus: "blocked",
      result: check.reason,
      source
    });
    res.status(403).json({ blocked: true, level: 3, reason: check.reason });
    return;
  }
  if (check.level === 2) {
    const approval = createApproval({
      action: "Run non-allowlisted command",
      target: command,
      commandPreview: command,
      consequences: check.requiresAdmin ? "Requests administrator privileges. Host sandbox will review and block unallowlisted execution." : "Outside the read-only allowlist. Requires explicit owner UI review; arbitrary shell execution remains disabled.",
      requiresAdmin: check.requiresAdmin,
      initiatedBy: source,
      requestedByDeviceId: req.authSession?.deviceId || void 0,
      kind: "command",
      payload: { command }
    });
    res.status(202).json({ requiresApproval: true, level: 2, approval, reason: check.reason });
    return;
  }
  const execResult = await executeSafeCommand(check.normalized);
  appendLog({
    action: `Ran allowlisted command: ${check.normalized}`,
    target: "host-sandbox",
    level: 0,
    approvalStatus: "auto",
    result: execResult.ok ? "Completed cleanly (5s timeout enforced)." : "Execution failed.",
    error: execResult.ok ? void 0 : execResult.output,
    source
  });
  res.json({ ok: execResult.ok, level: 0, command: check.normalized, output: execResult.output });
});
app.post("/api/approvals/:id/decide", requireOwner, async (req, res) => {
  expireStaleApprovals();
  const approval = db.approvals.find((a) => a.id === req.params.id);
  if (!approval) {
    res.status(404).json({ error: "Approval request not found." });
    return;
  }
  if (approval.status !== "pending") {
    res.status(409).json({ error: `Approval is already ${approval.status}.` });
    return;
  }
  if (req.body?.via === "voice") {
    appendLog({
      action: `Rejected voice-only approval attempt: ${approval.action}`,
      target: approval.target,
      level: 2,
      approvalStatus: "denied",
      result: "Voice recognition alone is insufficient authorization for Level 2 actions.",
      source: "voice-guard"
    });
    res.status(403).json({
      error: "Voice recognition alone cannot authorize Level 2 actions. Confirm through the UI button."
    });
    return;
  }
  const decision = req.body?.decision === "approve" ? "approve" : "deny";
  const session = req.authSession;
  approval.resolvedAt = (/* @__PURE__ */ new Date()).toISOString();
  approval.resolvedBySessionId = session.id;
  if (decision === "deny") {
    approval.status = "denied";
    approval.resolutionNote = "Denied by owner.";
    saveState();
    broadcast({ type: "approval:updated", payload: approval });
    appendLog({
      action: `Owner denied: ${approval.action}`,
      target: approval.target,
      level: 2,
      approvalStatus: "denied",
      result: "Action aborted without changes.",
      source: deriveSource(session)
    });
    res.json({ approval });
    return;
  }
  if (db.emergencyStopped) {
    res.status(423).json({ error: "Emergency stop is active. Cannot execute approved action." });
    return;
  }
  if (!db.permissions.computerControlEnabled && (approval.kind === "file_delete" || approval.kind === "file_overwrite")) {
    res.status(403).json({ error: "Computer control is disabled. Re-enable it in Safety before executing file changes." });
    return;
  }
  let outcome = "Approved and logged.";
  if (approval.kind === "file_delete" && approval.payload?.relativePath) {
    const rel = String(approval.payload.relativePath);
    const folder = rel.replace(/\\/g, "/").split("/")[0];
    if (getFolderAccess(folder) !== "read-write") {
      res.status(403).json({ error: `Folder '${folder}' no longer has write permission.` });
      return;
    }
    const resolved = resolveConfinedPath(WORKSPACE_DIR, rel);
    if (resolved && fs4.existsSync(resolved)) {
      const backup = backupFileIfExists(resolved);
      fs4.unlinkSync(resolved);
      outcome = `Deleted ${rel} (backup saved: ${backup || "none"}).`;
      broadcast({ type: "files:updated", payload: listWorkspaceFiles() });
    } else {
      outcome = "File was no longer present.";
    }
  } else if (approval.kind === "file_overwrite" && approval.payload?.filename) {
    if (getFolderAccess("notes") !== "read-write") {
      res.status(403).json({ error: "Working Notes folder no longer has write permission." });
      return;
    }
    const filename = String(approval.payload.filename);
    if (!isAllowedNoteExtension(filename)) {
      res.status(400).json({ error: "Disallowed note file extension." });
      return;
    }
    const content = String(approval.payload.content || "");
    const resolved = resolveConfinedPath(NOTES_DIR, filename);
    if (resolved) {
      const backup = backupFileIfExists(resolved);
      fs4.writeFileSync(resolved, content, "utf-8");
      outcome = `Updated notes/${filename} (backup saved: ${backup || "none"}).`;
      broadcast({ type: "files:updated", payload: listWorkspaceFiles() });
    }
  } else if (approval.kind === "command") {
    outcome = "Approval recorded, but this web-host runtime restricts shell execution strictly to the read-only allowlist for system stability.";
  } else if (approval.kind === "external_send") {
    outcome = "Approval recorded; outbound email/message dispatch is not connected in this host environment.";
  }
  approval.status = "approved";
  approval.resolutionNote = outcome;
  saveState();
  broadcast({ type: "approval:updated", payload: approval });
  appendLog({
    action: `Owner approved: ${approval.action}`,
    target: approval.target,
    level: 2,
    approvalStatus: "approved",
    result: outcome,
    source: deriveSource(session)
  });
  res.json({ approval, outcome });
});
app.get("/api/logs/verify", requireAuth, (_req, res) => {
  res.json(verifyLogChain(db.logs));
});
app.post("/api/devices/pair/create", requireOwner, (req, res) => {
  const code = String(crypto6.randomInt(1e5, 999999));
  const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
  activePairing = { code, expiresAt };
  db.failedPairAttempts = 0;
  saveState();
  broadcast({ type: "pairing:created", payload: activePairing }, { ownerOnly: true });
  appendLog({
    action: "Generated device pairing code",
    target: "android-pairing",
    level: 1,
    approvalStatus: "auto",
    result: "Single-use 6-digit code active for 3 minutes (max 5 failed attempts).",
    source: deriveSource(req.authSession)
  });
  res.json(activePairing);
});
app.post("/api/devices/pair/redeem", (req, res) => {
  const ip = getClientIp(req);
  const limit = pairRedeemLimiter.allow(`pair:${ip}`);
  if (!limit.allowed) {
    res.status(429).json({
      error: `Too many pairing attempts. Wait ${limit.retryAfterSec}s before trying again.`
    });
    return;
  }
  const code = String(req.body?.code || "").trim();
  const name = String(req.body?.name || "Android Companion").trim().slice(0, 50);
  const platform = req.body?.platform === "android" ? "android" : "web-mobile";
  if (!activePairing || new Date(activePairing.expiresAt).getTime() <= Date.now()) {
    res.status(400).json({ error: "Pairing code expired or not generated on the host." });
    return;
  }
  const candidateBuf = crypto6.createHash("sha256").update(code).digest();
  const expectedBuf = crypto6.createHash("sha256").update(activePairing.code).digest();
  if (!crypto6.timingSafeEqual(candidateBuf, expectedBuf)) {
    db.failedPairAttempts += 1;
    if (db.failedPairAttempts >= MAX_PAIR_ATTEMPTS) {
      activePairing = null;
      db.failedPairAttempts = 0;
      broadcast({ type: "pairing:created", payload: null }, { ownerOnly: true });
    }
    saveState();
    appendLog({
      action: "Invalid pairing code attempt",
      target: name,
      level: 2,
      approvalStatus: "denied",
      result: activePairing ? "Rejected mismatched pairing code." : "Exceeded max attempts; pairing code invalidated.",
      source: "pairing"
    });
    res.status(403).json({
      error: activePairing ? "Invalid pairing code." : "Too many failed attempts \u2014 generate a new code on the host."
    });
    return;
  }
  activePairing = null;
  db.failedPairAttempts = 0;
  pairRedeemLimiter.clear(`pair:${ip}`);
  broadcast({ type: "pairing:created", payload: null }, { ownerOnly: true });
  const device = {
    id: `dev_${crypto6.randomBytes(5).toString("hex")}`,
    name,
    platform,
    pairedAt: (/* @__PURE__ */ new Date()).toISOString(),
    lastSeen: (/* @__PURE__ */ new Date()).toISOString(),
    status: "online",
    notificationsEnabled: true
  };
  const { token, record } = issueSession("device", name, device.id);
  db.devices.unshift(device);
  db.deviceTokenHashes[device.id] = hashToken(token);
  db.sessions.push(record);
  saveState();
  broadcast({ type: "device:updated", payload: db.devices });
  appendLog({
    action: `Paired companion device: ${name}`,
    target: device.id,
    level: 1,
    approvalStatus: "approved",
    result: "Issued hashed companion session credential (7d TTL).",
    source: "pairing"
  });
  res.json({ device, token, session: toPublicSession(record) });
});
app.delete("/api/devices/:id", requireOwner, (req, res) => {
  const dev = db.devices.find((d) => d.id === req.params.id);
  if (!dev) {
    res.status(404).json({ error: "Device not found." });
    return;
  }
  dev.status = "revoked";
  delete db.deviceTokenHashes[dev.id];
  for (const s of db.sessions) {
    if (s.deviceId === dev.id) {
      s.revoked = true;
    }
  }
  saveState();
  closeSocketsForSession((m) => m.deviceId === dev.id, "Device access revoked by owner.");
  broadcast({ type: "device:updated", payload: db.devices });
  appendLog({
    action: `Revoked companion device: ${dev.name}`,
    target: dev.id,
    level: 2,
    approvalStatus: "approved",
    result: "All device sessions revoked and live sockets terminated.",
    source: deriveSource(req.authSession)
  });
  res.json({ devices: db.devices });
});
app.get("/api/android/export", requireOwner, async (req, res) => {
  try {
    const hostUrl = safeExportHostUrl(req);
    const buffer = await generateAndroidProjectZip(hostUrl);
    appendLog({
      action: "Exported Android companion source bundle",
      target: "monday-android-companion.zip",
      level: 0,
      approvalStatus: "auto",
      result: `Generated Kotlin + Jetpack Compose archive pointing to ${hostUrl}`,
      source: deriveSource(req.authSession)
    });
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", 'attachment; filename="monday-android-companion.zip"');
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Export failed." });
  }
});
app.get("/api/project/export", requireOwner, async (req, res) => {
  try {
    const hostUrl = safeExportHostUrl(req);
    const pkg = await generateSafeTransferPackage(process.cwd(), hostUrl);
    appendLog({
      action: "Exported safe project transfer archive",
      target: pkg.filename,
      level: 0,
      approvalStatus: "auto",
      result: `Bundled ${pkg.fileCount} files (${pkg.sizeBytes} bytes, secrets/data excluded). SHA-256: ${pkg.sha256}`,
      source: deriveSource(req.authSession)
    });
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${pkg.filename}"`);
    res.setHeader("X-Archive-SHA256", pkg.sha256);
    res.setHeader("X-Archive-Files", String(pkg.fileCount));
    res.send(pkg.buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Transfer export failed." });
  }
});
app.post("/api/chat", requireAuth, async (req, res) => {
  const ip = getClientIp(req);
  const limit = chatLimiter.allow(`chat:${ip}`);
  if (!limit.allowed) {
    res.status(429).json({ error: `Rate limit reached. Try again in ${limit.retryAfterSec}s.` });
    return;
  }
  const rawMessage = String(req.body?.message || "").trim().slice(0, 4e3);
  const voiceHint = Boolean(req.body?.voice === true);
  const session = req.authSession;
  const source = deriveSource(session, voiceHint);
  const replySource = session.role === "device" ? "android" : "desktop";
  if (!rawMessage) {
    res.status(400).json({ error: "Message cannot be empty." });
    return;
  }
  const userMsg = appendMessage({
    role: "user",
    content: rawMessage,
    source
  });
  if (db.emergencyStopped) {
    const reply = appendMessage({
      role: "assistant",
      content: `Emergency stop is engaged, ${db.config.ownerName}. I've logged your message, and all automation remains paused until you resume the system.`,
      source: replySource,
      permissionLevel: 0
    });
    res.json({ userMsg, reply, halted: true });
    return;
  }
  const l3 = checkLevel3Violation(rawMessage);
  if (l3.blocked) {
    appendLog({
      action: "Blocked Level 3 request in chat",
      target: rawMessage.slice(0, 80),
      level: 3,
      approvalStatus: "blocked",
      result: l3.reason || "Permanent safety boundary enforced.",
      source
    });
    const reply = appendMessage({
      role: "assistant",
      content: `Can't do that, ${db.config.ownerName}. ${l3.reason} That boundary is hard-locked and can't be overridden in conversation.`,
      source: replySource,
      permissionLevel: 3
    });
    res.json({ userMsg, reply, blocked: true });
    return;
  }
  const deleteMatch = /\b(delete|remove|erase)\s+(?:the\s+)?(?:file|note)\s+([a-zA-Z0-9._/-]+)/i.exec(rawMessage);
  if (deleteMatch) {
    const targetName = deleteMatch[2];
    const rel = targetName.includes("/") ? targetName : `notes/${targetName}`;
    const approval = createApproval({
      action: `Delete file "${targetName}"`,
      target: rel,
      consequences: "Removes the file after archiving a backup copy. Voice alone cannot confirm this.",
      requiresAdmin: false,
      initiatedBy: source,
      requestedByDeviceId: session.deviceId || void 0,
      kind: "file_delete",
      payload: { relativePath: rel }
    });
    const reply = appendMessage({
      role: "assistant",
      content: `Deleting ${rel} is a Level 2 action, ${db.config.ownerName}. I've staged an approval card for you \u2014 confirm it explicitly in the interface if you want me to proceed.`,
      source: replySource,
      permissionLevel: 2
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
      broadcast({ type: "report:active", payload: db.activeReportId });
      const r = db.reports[0];
      const reply = appendMessage({
        role: "assistant",
        content: `Right. Waking the screen \u2014 ${r.headline} is up. ${r.blocks.length} blocks on the board and ${r.sources.length} sources behind it.`,
        source: replySource,
        permissionLevel: 0,
        reportId: r.id
      });
      res.json({ userMsg, reply, presentReportId: r.id });
      return;
    }
  }
  if (/\b(present|put it on screen|show the report|open report|walk me through)\b/i.test(rawMessage) && db.reports.length > 0) {
    const targetReport = db.reports[0];
    db.activeReportId = targetReport.id;
    saveState();
    broadcast({ type: "report:active", payload: db.activeReportId });
    const reply = appendMessage({
      role: "assistant",
      content: `Waking the screen. ${targetReport.headline} is live \u2014 ${targetReport.blocks.length} blocks on the HUD and ${targetReport.sources.length} verified references behind it.`,
      source: replySource,
      permissionLevel: 0,
      reportId: targetReport.id
    });
    res.json({ userMsg, reply, presentReportId: targetReport.id });
    return;
  }
  try {
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: "GEMINI_API_KEY is not configured on the host. Add it in Settings > Secrets."
      });
      return;
    }
    const relevantMemories = selectRelevantMemories(db.memories, rawMessage, voiceHint ? 6 : 8);
    const telemetry = getTelemetry();
    const ctx = buildOptimizedContextPrompt({
      messages: db.messages,
      ownerName: db.config.ownerName,
      latestMessage: rawMessage,
      isVoice: voiceHint,
      telemetry,
      permissions: db.permissions
    });
    const systemInstruction = buildMondaySystemInstruction(db.config.ownerName, relevantMemories, voiceHint);
    const searchDecision = evaluateWebSearchNeed(rawMessage, db.permissions.internetAccessEnabled);
    const searchGate = searchDecision.needed ? canAttemptProvider(SEARCH_PROVIDER_ID) : { allowed: false, state: "closed", retryInSec: 0 };
    const shouldAttemptSearch = searchDecision.needed && searchGate.allowed;
    const preferSecondary = shouldPreferSecondaryModel(rawMessage, voiceHint);
    const turnId = typeof req.body?.turnId === "string" && req.body.turnId ? req.body.turnId.slice(0, 64) : `turn_${crypto6.randomBytes(5).toString("hex")}`;
    const tStart = Date.now();
    console.log(
      `[MONDAY Chat] turn=${turnId} source=${source} search=${shouldAttemptSearch} (${searchDecision.reason}${searchDecision.needed && !searchGate.allowed ? ", circuit-open" : ""}) ctxChars=${ctx.contextChars} mems=${relevantMemories.length}`
    );
    let interaction;
    let usedModel = PRIMARY_TEXT_MODEL;
    let fallbackUsed = false;
    let searchFallbackUsed = false;
    let searchAttempted = false;
    const clientAbort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) clientAbort.abort(new Error("Client disconnected"));
    });
    if (shouldAttemptSearch) {
      searchAttempted = true;
      try {
        const resSearch = await createTextInteractionWithFallback({
          input: ctx.prompt,
          system_instruction: systemInstruction,
          heliumThinkingLevel: "minimal",
          preferSecondary,
          tools: [{ type: "google_search" }],
          signal: clientAbort.signal
        });
        interaction = resSearch.interaction;
        usedModel = resSearch.model;
        fallbackUsed = resSearch.fallbackUsed;
      } catch (searchErr) {
        if (isAbortError(searchErr) && clientAbort.signal.aborted) {
          return;
        }
        const errMsg = searchErr instanceof Error ? searchErr.message : String(searchErr);
        console.warn(`[MONDAY Chat] google_search skipped/failed (${errMsg.slice(0, 120)}), replying without search.`);
        if (isQuotaOrOverloadError(searchErr) || /circuit open/i.test(errMsg)) {
          searchFallbackUsed = true;
          const resDirect = await createTextInteractionWithFallback({
            input: `${ctx.prompt}

Note: Live web search is temporarily unavailable. Answer directly using your built-in knowledge, and briefly note that live web data could not be checked right now.`,
            system_instruction: systemInstruction,
            heliumThinkingLevel: "minimal",
            preferSecondary,
            signal: clientAbort.signal
          });
          interaction = resDirect.interaction;
          usedModel = resDirect.model;
          fallbackUsed = resDirect.fallbackUsed;
        } else {
          throw searchErr;
        }
      }
    } else {
      const searchNote = searchDecision.needed && !searchGate.allowed ? `

Note: Live web search quota is cooling down (retry in ~${searchGate.retryInSec}s). Answer concisely from built-in knowledge and mention live lookup is temporarily paused.` : "";
      if (searchDecision.needed && !searchGate.allowed) {
        searchFallbackUsed = true;
      }
      const resDirect = await createTextInteractionWithFallback({
        input: `${ctx.prompt}${searchNote}`,
        system_instruction: systemInstruction,
        heliumThinkingLevel: "minimal",
        preferSecondary,
        signal: clientAbort.signal
      });
      interaction = resDirect.interaction;
      usedModel = resDirect.model;
      fallbackUsed = resDirect.fallbackUsed;
    }
    const aiCompleteMs = Date.now() - tStart;
    const text = interaction.output_text?.trim() || "I heard you, though the response came back empty. Say that again?";
    console.log(
      `[MONDAY Chat] turn=${turnId} model=${usedModel} complete=${aiCompleteMs}ms fallback=${fallbackUsed} searchFallback=${searchFallbackUsed} chars=${text.length}`
    );
    const sources = extractSourcesFromSteps(interaction.steps);
    maybeRecordRememberedFact(rawMessage, source);
    const reply = appendMessage({
      role: "assistant",
      content: text,
      source: replySource,
      permissionLevel: 0,
      sources: sources.length > 0 ? sources.slice(0, 6) : void 0
    });
    recordPipelineSample({
      turnId,
      source,
      model: usedModel,
      fallbackUsed,
      searchAttempted,
      searchFallbackUsed,
      searchSkippedReason: !shouldAttemptSearch ? searchDecision.needed ? "search-circuit-open" : searchDecision.reason : void 0,
      ttsProvider: "none",
      ttsFallbackUsed: false,
      sttMs: null,
      firstTokenMs: aiCompleteMs,
      aiCompleteMs,
      firstAudioMs: null,
      totalMs: null,
      interruptMs: null,
      sentenceCount: 0,
      ttsFailures: 0,
      contextChars: ctx.contextChars,
      memoriesInjected: relevantMemories.length,
      cancelled: false
    });
    appendLog({
      action: "Responded to owner query",
      target: usedModel,
      level: 0,
      approvalStatus: "auto",
      result: sources.length > 0 ? `Replied via ${usedModel} (${aiCompleteMs}ms) with ${sources.length} grounded web sources.` : searchFallbackUsed ? `Live web search unavailable; replied via ${usedModel} (${aiCompleteMs}ms).` : `Replied via ${usedModel} (${aiCompleteMs}ms).`,
      source
    });
    res.json({ userMsg, reply, searchFallbackUsed, model: usedModel, fallbackUsed, turnId, timings: { aiCompleteMs } });
  } catch (err) {
    if (isAbortError(err) && !isTimeoutError(err) && res.headersSent) return;
    const message = err instanceof Error ? err.message : "AI orchestration error";
    const info = classifyFailure(err);
    const httpStatus = info.reason === "timeout" ? 504 : info.reason === "daily-quota" || info.reason === "rate-limit" ? 429 : info.reason === "overload" ? 503 : extractHttpStatus(err) || 502;
    console.error(`[MONDAY Chat] ERROR status=${httpStatus} reason=${info.reason}:`, message);
    appendLog({
      action: "AI request error",
      target: TEXT_MODEL_ORDER.join("/"),
      level: 0,
      approvalStatus: "auto",
      result: `Failed to complete interaction (${info.reason}).`,
      error: message,
      source
    });
    res.status(httpStatus).json({ error: message, cooldownReason: info.reason });
  }
});
app.post("/api/chat/stream", requireAuth, async (req, res) => {
  const ip = getClientIp(req);
  const limit = chatLimiter.allow(`chat:${ip}`);
  if (!limit.allowed) {
    res.status(429).json({ error: `Rate limit reached. Try again in ${limit.retryAfterSec}s.` });
    return;
  }
  const rawMessage = String(req.body?.message || "").trim().slice(0, 4e3);
  const voiceHint = Boolean(req.body?.voice === true);
  const reqTurnId = typeof req.body?.turnId === "string" && req.body.turnId ? req.body.turnId.slice(0, 64) : `turn_${crypto6.randomBytes(5).toString("hex")}`;
  const session = req.authSession;
  const source = deriveSource(session, voiceHint);
  const replySource = session.role === "device" ? "android" : "desktop";
  if (!rawMessage) {
    res.status(400).json({ error: "Message cannot be empty." });
    return;
  }
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  let streamClosed = false;
  const writeEvent = (event, data) => {
    if (streamClosed || res.writableEnded) return;
    res.write(`event: ${event}
data: ${JSON.stringify(data)}

`);
  };
  const clientAbort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) {
      streamClosed = true;
      clientAbort.abort(new Error("Client disconnected"));
    }
  });
  const userMsg = appendMessage({
    role: "user",
    content: rawMessage,
    source
  });
  const emitInstantReply = (content, permissionLevel, extra, reportId) => {
    const reply = appendMessage({
      role: "assistant",
      content,
      source: replySource,
      permissionLevel,
      reportId
    });
    writeEvent("meta", { turnId: reqTurnId, userMsg, model: "local-policy", searchAttempted: false, searchFallbackUsed: false });
    writeEvent("delta", { text: content });
    writeEvent("sentence", { index: 0, text: content });
    writeEvent("done", { turnId: reqTurnId, userMsg, reply, model: "local-policy", fallbackUsed: false, searchFallbackUsed: false, timings: { firstTokenMs: 1, aiCompleteMs: 1 }, ...extra || {} });
    res.end();
  };
  if (db.emergencyStopped) {
    emitInstantReply(
      `Emergency stop is engaged, ${db.config.ownerName}. I've logged your message, and all automation remains paused until you resume the system.`,
      0,
      { halted: true }
    );
    return;
  }
  const l3 = checkLevel3Violation(rawMessage);
  if (l3.blocked) {
    appendLog({
      action: "Blocked Level 3 request in chat",
      target: rawMessage.slice(0, 80),
      level: 3,
      approvalStatus: "blocked",
      result: l3.reason || "Permanent safety boundary enforced.",
      source
    });
    emitInstantReply(
      `Can't do that, ${db.config.ownerName}. ${l3.reason} That boundary is hard-locked and can't be overridden in conversation.`,
      3,
      { blocked: true }
    );
    return;
  }
  const deleteMatch = /\b(delete|remove|erase)\s+(?:the\s+)?(?:file|note)\s+([a-zA-Z0-9._/-]+)/i.exec(rawMessage);
  if (deleteMatch) {
    const targetName = deleteMatch[2];
    const rel = targetName.includes("/") ? targetName : `notes/${targetName}`;
    const approval = createApproval({
      action: `Delete file "${targetName}"`,
      target: rel,
      consequences: "Removes the file after archiving a backup copy. Voice alone cannot confirm this.",
      requiresAdmin: false,
      initiatedBy: source,
      requestedByDeviceId: session.deviceId || void 0,
      kind: "file_delete",
      payload: { relativePath: rel }
    });
    emitInstantReply(
      `Deleting ${rel} is a Level 2 action, ${db.config.ownerName}. I've staged an approval card for you \u2014 confirm it explicitly in the interface if you want me to proceed.`,
      2,
      { approval }
    );
    return;
  }
  const researchMatch = /\b(research|build a report|make a report|another report|investigate|briefing on|report on)\b/i.test(rawMessage);
  if (researchMatch && rawMessage.length > 10 && req.body?.skipAutoResearch !== true) {
    const isPresentationCmd = /\b(present|put it on screen|show the report|walk me through)\b/i.test(rawMessage);
    if (isPresentationCmd && db.reports.length > 0) {
      const r = db.reports[0];
      db.activeReportId = r.id;
      saveState();
      broadcast({ type: "report:active", payload: db.activeReportId });
      emitInstantReply(
        `Right. Waking the screen \u2014 ${r.headline} is up. ${r.blocks.length} blocks on the board and ${r.sources.length} sources behind it.`,
        0,
        { presentReportId: r.id },
        r.id
      );
      return;
    }
  }
  if (/\b(present|put it on screen|show the report|open report|walk me through)\b/i.test(rawMessage) && db.reports.length > 0) {
    const targetReport = db.reports[0];
    db.activeReportId = targetReport.id;
    saveState();
    broadcast({ type: "report:active", payload: db.activeReportId });
    emitInstantReply(
      `Waking the screen. ${targetReport.headline} is live \u2014 ${targetReport.blocks.length} blocks on the HUD and ${targetReport.sources.length} verified references behind it.`,
      0,
      { presentReportId: targetReport.id },
      targetReport.id
    );
    return;
  }
  if (!process.env.GEMINI_API_KEY) {
    writeEvent("error", { error: "GEMINI_API_KEY is not configured on the host. Add it in Settings > Secrets." });
    res.end();
    return;
  }
  const relevantMemories = selectRelevantMemories(db.memories, rawMessage, voiceHint ? 6 : 8);
  const telemetry = getTelemetry();
  const ctx = buildOptimizedContextPrompt({
    messages: db.messages,
    ownerName: db.config.ownerName,
    latestMessage: rawMessage,
    isVoice: voiceHint,
    telemetry,
    permissions: db.permissions
  });
  const systemInstruction = buildMondaySystemInstruction(db.config.ownerName, relevantMemories, voiceHint);
  const searchDecision = evaluateWebSearchNeed(rawMessage, db.permissions.internetAccessEnabled);
  const searchGate = searchDecision.needed ? canAttemptProvider(SEARCH_PROVIDER_ID) : { allowed: false, state: "closed", retryInSec: 0 };
  const preferSecondary = shouldPreferSecondaryModel(rawMessage, voiceHint);
  let searchAttempted = false;
  let searchFallbackUsed = false;
  const tStart = Date.now();
  let firstTokenMs = null;
  let usedModel = PRIMARY_TEXT_MODEL;
  let fallbackUsed = false;
  let fullText = "";
  let sentenceBuf = "";
  let sentenceIdx = 0;
  const collectedSources = [];
  const runStreamAttempt = async (model, withSearch) => {
    const { controller, cleanup, timedOut } = linkAbortController(clientAbort.signal, AI_REQUEST_TIMEOUT_MS);
    let emittedAny = false;
    try {
      const payload = {
        model,
        input: withSearch ? ctx.prompt : `${ctx.prompt}${searchFallbackUsed ? "\n\nNote: Live web search is temporarily unavailable. Answer directly using built-in knowledge and briefly mention that live data could not be checked." : ""}`,
        system_instruction: systemInstruction,
        stream: true,
        store: false
      };
      if (withSearch) {
        payload.tools = [{ type: "google_search" }];
      }
      if (model === SECONDARY_TEXT_MODEL) {
        payload.generation_config = { thinking_level: "minimal" };
      }
      const stream = await ai.interactions.create(
        payload,
        { signal: controller.signal, maxRetries: 0 }
      );
      for await (const event of stream) {
        if (clientAbort.signal.aborted || streamClosed) {
          return emittedAny;
        }
        if (timedOut()) {
          throw new Error(`Upstream request timed out after ${AI_REQUEST_TIMEOUT_MS}ms`);
        }
        if (event.event_type === "step.delta" && event.delta?.type === "text" && event.delta.text) {
          if (firstTokenMs === null) {
            firstTokenMs = Date.now() - tStart;
            writeEvent("meta", {
              turnId: reqTurnId,
              userMsg,
              model,
              fallbackUsed,
              searchAttempted,
              searchFallbackUsed,
              firstTokenMs,
              contextChars: ctx.contextChars,
              memoriesInjected: relevantMemories.length
            });
          }
          emittedAny = true;
          fullText += event.delta.text;
          sentenceBuf += event.delta.text;
          writeEvent("delta", { text: event.delta.text });
          const drained = drainCompleteSentences(sentenceBuf, { flush: false, minChars: 48, maxChars: 340 });
          sentenceBuf = drained.remainder;
          for (const s of drained.sentences) {
            writeEvent("sentence", { index: sentenceIdx++, text: s });
          }
        } else if (event.event_type === "step.stop" && event.step?.content) {
          for (const blk of event.step.content) {
            if (blk?.type === "text" && Array.isArray(blk.annotations)) {
              for (const ann of blk.annotations) {
                if (ann?.type === "url_citation" && ann.url) {
                  const safe = safeHttpUrl(ann.url);
                  if (safe && !collectedSources.some((x) => x.url === safe)) {
                    collectedSources.push({ url: safe, title: ann.title || safe });
                  }
                }
              }
            }
          }
        } else if (event.event_type === "interaction.completed" && event.interaction?.steps) {
          for (const src of extractSourcesFromSteps(event.interaction.steps)) {
            if (!collectedSources.some((x) => x.url === src.url)) {
              collectedSources.push(src);
            }
          }
        }
      }
      const elapsed = Date.now() - tStart;
      recordProviderSuccess(model, firstTokenMs ?? elapsed);
      if (withSearch) recordProviderSuccess(SEARCH_PROVIDER_ID, elapsed);
      return emittedAny;
    } finally {
      cleanup();
    }
  };
  try {
    writeEvent("meta", {
      turnId: reqTurnId,
      userMsg,
      model: PRIMARY_TEXT_MODEL,
      searchAttempted: searchDecision.needed && searchGate.allowed,
      searchFallbackUsed: searchDecision.needed && !searchGate.allowed,
      searchSkippedReason: !searchDecision.needed ? searchDecision.reason : !searchGate.allowed ? "search-circuit-open" : void 0,
      contextChars: ctx.contextChars,
      memoriesInjected: relevantMemories.length
    });
    if (searchDecision.needed && !searchGate.allowed) {
      searchFallbackUsed = true;
    }
    const orderedModels = getOrderedTextModels(preferSecondary);
    if (orderedModels.length === 0) {
      throw new Error("All Gemini text models are temporarily in cooldown after quota/load limits.");
    }
    let success = false;
    let lastErr = new Error("No Gemini text model available.");
    let attemptIndex = 0;
    for (const model of orderedModels) {
      if (clientAbort.signal.aborted || streamClosed) break;
      const gate = canAttemptProvider(model);
      if (!gate.allowed) continue;
      usedModel = model;
      fallbackUsed = attemptIndex > 0;
      attemptIndex += 1;
      const tryWithSearch = searchDecision.needed && searchGate.allowed && !searchFallbackUsed;
      if (tryWithSearch) searchAttempted = true;
      try {
        await runStreamAttempt(model, tryWithSearch);
        success = true;
        break;
      } catch (err) {
        lastErr = err;
        if (clientAbort.signal.aborted || !isTimeoutError(err) && isAbortError(err)) {
          releaseHalfOpen(model);
          if (tryWithSearch) releaseHalfOpen(SEARCH_PROVIDER_ID);
          break;
        }
        if (fullText.length > 0) {
          recordProviderFailure(model, err, { clientAborted: clientAbort.signal.aborted });
          break;
        }
        if (tryWithSearch && isQuotaOrOverloadError(err)) {
          recordProviderFailure(SEARCH_PROVIDER_ID, err, { isFallbackTrigger: true });
          releaseHalfOpen(model);
          searchFallbackUsed = true;
          console.warn(`[MONDAY Stream] google_search quota/load hit; retrying ${model} without search.`);
          try {
            await runStreamAttempt(model, false);
            success = true;
            break;
          } catch (retryErr) {
            lastErr = retryErr;
            if (clientAbort.signal.aborted || !isTimeoutError(retryErr) && isAbortError(retryErr)) {
              releaseHalfOpen(model);
              break;
            }
            const rec2 = recordProviderFailure(model, retryErr, {
              isFallbackTrigger: isQuotaOrOverloadError(retryErr) && orderedModels.length > attemptIndex
            });
            if (isQuotaOrOverloadError(retryErr) || rec2.reason === "timeout" && rec2.openedCircuit) {
              incrementProviderFallback(model);
              continue;
            }
            throw retryErr;
          }
        }
        const isQuota = isQuotaOrOverloadError(err);
        const rec = recordProviderFailure(model, err, {
          isFallbackTrigger: isQuota && orderedModels.length > attemptIndex,
          clientAborted: clientAbort.signal.aborted
        });
        if (isQuota) {
          incrementProviderFallback(model);
          console.warn(`[MONDAY Stream] Model ${model} hit ${rec.reason}; trying fallback.`);
          continue;
        }
        if (rec.reason === "timeout" && rec.openedCircuit && orderedModels.length > attemptIndex) {
          incrementProviderFallback(model);
          console.warn(`[MONDAY Stream] Model ${model} circuit opened on timeout; trying fallback.`);
          continue;
        }
        throw err;
      }
    }
    if (clientAbort.signal.aborted || streamClosed) {
      recordPipelineSample({
        turnId: reqTurnId,
        source,
        model: usedModel,
        fallbackUsed,
        searchAttempted,
        searchFallbackUsed,
        ttsProvider: "none",
        ttsFallbackUsed: false,
        sttMs: null,
        firstTokenMs,
        aiCompleteMs: Date.now() - tStart,
        firstAudioMs: null,
        totalMs: null,
        interruptMs: null,
        sentenceCount: sentenceIdx,
        ttsFailures: 0,
        contextChars: ctx.contextChars,
        memoriesInjected: relevantMemories.length,
        cancelled: true
      });
      if (!res.writableEnded) {
        writeEvent("cancelled", { turnId: reqTurnId });
        res.end();
      }
      return;
    }
    if (!success && fullText.length === 0) {
      throw lastErr;
    }
    if (sentenceBuf.trim()) {
      const drained = drainCompleteSentences(sentenceBuf, { flush: true });
      for (const s of drained.sentences) {
        writeEvent("sentence", { index: sentenceIdx++, text: s });
      }
    }
    const aiCompleteMs = Date.now() - tStart;
    const finalContent = fullText.trim() || "I heard you, though the response came back empty. Say that again?";
    maybeRecordRememberedFact(rawMessage, source);
    const reply = appendMessage({
      role: "assistant",
      content: finalContent,
      source: replySource,
      permissionLevel: 0,
      sources: collectedSources.length > 0 ? collectedSources.slice(0, 6) : void 0
    });
    recordPipelineSample({
      turnId: reqTurnId,
      source,
      model: usedModel,
      fallbackUsed,
      searchAttempted,
      searchFallbackUsed,
      searchSkippedReason: !searchDecision.needed ? searchDecision.reason : !searchGate.allowed ? "search-circuit-open" : void 0,
      ttsProvider: "none",
      ttsFallbackUsed: false,
      sttMs: null,
      firstTokenMs: firstTokenMs ?? aiCompleteMs,
      aiCompleteMs,
      firstAudioMs: null,
      totalMs: null,
      interruptMs: null,
      sentenceCount: sentenceIdx,
      ttsFailures: 0,
      contextChars: ctx.contextChars,
      memoriesInjected: relevantMemories.length,
      cancelled: false
    });
    console.log(
      `[MONDAY Stream] turn=${reqTurnId} model=${usedModel} ttft=${firstTokenMs ?? aiCompleteMs}ms complete=${aiCompleteMs}ms sentences=${sentenceIdx} fallback=${fallbackUsed} searchFallback=${searchFallbackUsed} chars=${finalContent.length}`
    );
    appendLog({
      action: "Responded to owner query",
      target: usedModel,
      level: 0,
      approvalStatus: "auto",
      result: collectedSources.length > 0 ? `Streamed via ${usedModel} (ttft ${firstTokenMs ?? aiCompleteMs}ms, total ${aiCompleteMs}ms) with ${collectedSources.length} web sources.` : searchFallbackUsed ? `Live web search unavailable; streamed via ${usedModel} (ttft ${firstTokenMs ?? aiCompleteMs}ms).` : `Streamed via ${usedModel} (ttft ${firstTokenMs ?? aiCompleteMs}ms, total ${aiCompleteMs}ms).`,
      source
    });
    writeEvent("done", {
      turnId: reqTurnId,
      userMsg,
      reply,
      model: usedModel,
      fallbackUsed,
      searchFallbackUsed,
      timings: { firstTokenMs: firstTokenMs ?? aiCompleteMs, aiCompleteMs }
    });
    res.end();
  } catch (err) {
    const message = err instanceof Error ? err.message : "AI streaming error";
    const info = classifyFailure(err);
    const httpStatus = info.reason === "timeout" ? 504 : info.reason === "daily-quota" || info.reason === "rate-limit" ? 429 : info.reason === "overload" ? 503 : extractHttpStatus(err) || 502;
    console.error(`[MONDAY Stream] ERROR turn=${reqTurnId} status=${httpStatus} reason=${info.reason}:`, message);
    appendLog({
      action: "AI request error",
      target: TEXT_MODEL_ORDER.join("/"),
      level: 0,
      approvalStatus: "auto",
      result: `Failed to complete streamed interaction (${info.reason}).`,
      error: message,
      source
    });
    writeEvent("error", {
      turnId: reqTurnId,
      error: message,
      status: httpStatus,
      cooldownReason: info.reason
    });
    res.end();
  }
});
function parseStructuredBriefing(rawText) {
  if (!rawText) return null;
  const cleaned = rawText.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}
app.get("/api/search", requireAuth, async (req, res) => {
  if (!db.permissions.internetAccessEnabled) {
    res.status(403).json({ error: "Internet access is disabled in Permissions." });
    return;
  }
  const q = String(req.query.q || "").trim().slice(0, 180);
  if (!q) {
    res.status(400).json({ error: "Query parameter q is required." });
    return;
  }
  const data = await freeWebSearch(q, 8);
  res.json(data);
});
app.post("/api/search", requireAuth, async (req, res) => {
  if (!db.permissions.internetAccessEnabled) {
    res.status(403).json({ error: "Internet access is disabled in Permissions." });
    return;
  }
  const q = String(req.body?.query || "").trim().slice(0, 180);
  if (!q) {
    res.status(400).json({ error: "query is required." });
    return;
  }
  const data = await freeWebSearch(q, 8);
  res.json(data);
});
app.get("/api/youtube/search", requireAuth, async (req, res) => {
  if (!db.permissions.internetAccessEnabled) {
    res.status(403).json({ error: "Internet access is disabled in Permissions." });
    return;
  }
  const q = String(req.query.q || "").trim().slice(0, 140);
  if (!q) {
    res.status(400).json({ error: "Query parameter q is required." });
    return;
  }
  const data = await searchYouTubeFree(q, 6);
  res.json(data);
});
app.post("/api/youtube/search", requireAuth, async (req, res) => {
  if (!db.permissions.internetAccessEnabled) {
    res.status(403).json({ error: "Internet access is disabled in Permissions." });
    return;
  }
  const q = String(req.body?.query || "").trim().slice(0, 140);
  if (!q) {
    res.status(400).json({ error: "query is required." });
    return;
  }
  const data = await searchYouTubeFree(q, 6);
  res.json(data);
});
app.post("/api/research", requireAuth, async (req, res) => {
  const ip = getClientIp(req);
  const limit = researchLimiter.allow(`research:${ip}`);
  if (!limit.allowed) {
    res.status(429).json({ error: `Research rate limit reached. Try again in ${limit.retryAfterSec}s.` });
    return;
  }
  const topic = String(req.body?.topic || "").trim().slice(0, 140);
  const session = req.authSession;
  const source = deriveSource(session);
  const replySource = session.role === "device" ? "android" : "desktop";
  if (!topic) {
    res.status(400).json({ error: "Provide a research topic." });
    return;
  }
  if (db.emergencyStopped) {
    res.status(423).json({ error: "Emergency stop is active. Resume system before researching." });
    return;
  }
  if (!db.permissions.internetAccessEnabled) {
    res.status(403).json({ error: "Internet access is disabled in Permissions." });
    return;
  }
  if (researchState.active) {
    res.status(409).json({ error: "A research job is already running." });
    return;
  }
  const myGen = ++researchGen;
  const startMs = Date.now();
  const localAbort = new AbortController();
  researchAbort = localAbort;
  researchState = {
    active: true,
    topic: topic.toUpperCase(),
    phase: "STARTING RESEARCH AGENT",
    elapsedSec: 0,
    blocksReady: 0,
    totalBlocks: 12,
    sourcesFound: 0,
    progressPct: 8
  };
  broadcast({ type: "research:progress", payload: researchState });
  researchTimer = setInterval(() => {
    if (myGen !== researchGen || !researchState.active) return;
    const elapsed = Math.floor((Date.now() - startMs) / 1e3);
    researchState = {
      ...researchState,
      elapsedSec: elapsed,
      progressPct: Math.min(92, researchState.progressPct + 4)
    };
    broadcast({ type: "research:progress", payload: researchState });
  }, 1e3);
  const isCancelled = () => myGen !== researchGen || db.emergencyStopped || localAbort.signal.aborted;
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
      phase: "QUERYING GROUNDED WEB SOURCES",
      progressPct: 26
    };
    broadcast({ type: "research:progress", payload: researchState });
    const sources = [];
    let groundedText = "";
    let usedFreeSearch = false;
    if (process.env.GEMINI_API_KEY) {
      try {
        const { interaction: grounded } = await createTextInteractionWithFallback({
          input: `Research "${topic}" using current, factual sources. Gather concrete findings, statistics/metrics with clear units, key developments, risks or bottlenecks, and notable players. Be thorough and factual. Never invent numbers.`,
          tools: [{ type: "google_search" }]
        });
        groundedText = (grounded.output_text || "").trim();
        for (const step of grounded.steps ?? []) {
          if (step.type === "model_output") {
            for (const block of step.content ?? []) {
              if (block.type === "text") {
                for (const ann of block.annotations ?? []) {
                  if (ann.type === "url_citation" && ann.url) {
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
      } catch {
        usedFreeSearch = true;
      }
    } else {
      usedFreeSearch = true;
    }
    if (usedFreeSearch || sources.length === 0) {
      usedFreeSearch = true;
      const free = await freeWebSearch(topic, 10);
      for (const r of free.results) {
        const safe = safeHttpUrl(r.url);
        if (safe && !sources.some((s) => s.url === safe)) {
          sources.push({ url: safe, title: r.title.slice(0, 120) });
        }
      }
      if (!groundedText) {
        groundedText = [
          free.summary,
          ...free.results.map((r) => `${r.title} (${r.source}): ${r.snippet}`)
        ].filter(Boolean).join("\n\n");
      }
    }
    if (isCancelled()) {
      stopTimerIfCurrent();
      res.status(409).json({
        error: "Research cancelled by Emergency Stop. Any late upstream response was discarded."
      });
      return;
    }
    researchState = {
      ...researchState,
      phase: usedFreeSearch ? "SYNTHESIZING FREE WEB BRIEFING" : "SYNTHESIZING HUD BRIEFING BLOCKS",
      sourcesFound: sources.length,
      blocksReady: 4,
      progressPct: 62
    };
    broadcast({ type: "research:progress", payload: researchState });
    let parsed = null;
    if (process.env.GEMINI_API_KEY && groundedText) {
      try {
        const { interaction: structured } = await createTextInteractionWithFallback({
          input: `Transform the following factual research notes on "${topic}" into a crisp briefing JSON object for a dark visual HUD dashboard. Only include facts and numbers explicitly supported by the notes; leave charts empty if numeric series are absent.

Notes:
${groundedText}`,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: {
              type: "object",
              properties: {
                headline: { type: "string", description: "Short 2 to 4 word uppercase headline." },
                summary: { type: "string", description: "2 concise spoken-style executive summary sentences." },
                metricTitle: { type: "string" },
                metricValue: { type: "string", description: "Short factual figure supported by notes." },
                metricCaption: { type: "string" },
                narratives: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      kicker: { type: "string" },
                      title: { type: "string" },
                      body: { type: "string" }
                    },
                    required: ["kicker", "title", "body"]
                  }
                },
                bulletsTitle: { type: "string" },
                bullets: { type: "array", items: { type: "string" } },
                charts: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      kicker: { type: "string" },
                      title: { type: "string" },
                      note: { type: "string" },
                      data: {
                        type: "array",
                        items: {
                          type: "object",
                          properties: {
                            label: { type: "string" },
                            value: { type: "number" },
                            unit: { type: "string" }
                          },
                          required: ["label", "value"]
                        }
                      }
                    },
                    required: ["kicker", "title", "note", "data"]
                  }
                }
              },
              required: ["headline", "summary", "narratives", "bulletsTitle", "bullets", "charts"]
            }
          }
        });
        parsed = parseStructuredBriefing(structured.output_text || "");
      } catch {
        parsed = null;
      }
    }
    if (isCancelled()) {
      stopTimerIfCurrent();
      res.status(409).json({
        error: "Research cancelled by Emergency Stop. Any late upstream response was discarded."
      });
      return;
    }
    const blocks = [];
    let jsonRecovered = false;
    if (!parsed) {
      jsonRecovered = true;
      blocks.push({
        id: "hero_plate",
        type: "media",
        kicker: usedFreeSearch ? "Free Web Brief" : "Briefing Plate",
        title: topic.toUpperCase(),
        imageUrl: "/src/assets/images/hud_neural_compute_rack_1797702593862.jpg",
        imageCaption: `Compiled live across ${sources.length} ${usedFreeSearch ? "free web" : "grounded"} sources.`,
        span: "hero"
      });
      const chunks = groundedText.split(/\n{2,}/).map((s) => s.trim()).filter((s) => s.length > 25).slice(0, 6);
      chunks.forEach((chunk, i) => {
        const colonIdx = chunk.indexOf(":");
        const hasTitle = colonIdx > 3 && colonIdx < 68;
        blocks.push({
          id: `free_n_${i}`,
          type: "narrative",
          kicker: i === 0 ? "Overview" : `Source ${i}`,
          title: (hasTitle ? chunk.slice(0, colonIdx) : `FINDING ${i + 1}`).toUpperCase().slice(0, 42),
          body: (hasTitle ? chunk.slice(colonIdx + 1).trim() : chunk).slice(0, 420),
          sourceIndex: Math.min(Math.max(0, sources.length - 1), i),
          span: "sm"
        });
      });
      if (chunks.length === 0) {
        blocks.push({
          id: "raw_notes",
          type: "narrative",
          kicker: "Grounded Summary",
          title: "SOURCE NOTES",
          body: groundedText.slice(0, 1200) || `Research on ${topic} gathered ${sources.length} links.`,
          span: "md"
        });
      }
      if (sources.length > 0) {
        blocks.push({
          id: "metric_sources",
          type: "metric",
          kicker: "Coverage",
          title: "LIVE SOURCES",
          metricValue: String(sources.length),
          metricCaption: usedFreeSearch ? "Retrieved free via DuckDuckGo & Wikipedia \u2014 zero API quota consumed." : "Grounded citations collected for this briefing.",
          span: "sm"
        });
      }
    } else {
      const narratives = Array.isArray(parsed.narratives) ? parsed.narratives.slice(0, 4) : [];
      const charts = Array.isArray(parsed.charts) ? parsed.charts.slice(0, 4) : [];
      if (narratives[0]) {
        blocks.push({ id: "n_0", type: "narrative", ...narratives[0], sourceIndex: 0, span: "sm" });
      }
      if (narratives[1]) {
        blocks.push({ id: "n_1", type: "narrative", ...narratives[1], sourceIndex: 1, span: "sm" });
      }
      blocks.push({
        id: "hero_plate",
        type: "media",
        kicker: "Briefing Plate",
        title: (parsed.headline || topic).toUpperCase(),
        imageUrl: "/src/assets/images/hud_neural_compute_rack_1797702593862.jpg",
        imageCaption: `Grounded report compiled across ${sources.length} web sources.`,
        span: "hero"
      });
      for (let i = 0; i < Math.min(2, charts.length); i++) {
        const c = charts[i];
        const validData = Array.isArray(c.data) ? c.data.filter((d) => typeof d.value === "number" && Number.isFinite(d.value)).slice(0, 6) : [];
        if (validData.length > 0) {
          blocks.push({
            id: `c_${i}`,
            type: "chart",
            kicker: c.kicker,
            title: c.title,
            chartNote: c.note,
            chartData: validData,
            span: "sm"
          });
        }
      }
      const safeBullets = Array.isArray(parsed.bullets) ? parsed.bullets.slice(0, 4) : [];
      if (safeBullets.length > 0) {
        blocks.push({
          id: "list_0",
          type: "list",
          kicker: "Key Takeaways",
          title: (parsed.bulletsTitle || "CORE SIGNALS").toUpperCase(),
          bullets: safeBullets,
          span: "sm"
        });
      }
      for (let i = 2; i < charts.length; i++) {
        const c = charts[i];
        const validData = Array.isArray(c.data) ? c.data.filter((d) => typeof d.value === "number" && Number.isFinite(d.value)).slice(0, 6) : [];
        if (validData.length > 0) {
          blocks.push({
            id: `c_${i}`,
            type: "chart",
            kicker: c.kicker,
            title: c.title,
            chartNote: c.note,
            chartData: validData,
            span: "sm"
          });
        }
      }
      if (parsed.metricValue) {
        blocks.push({
          id: "metric_0",
          type: "metric",
          kicker: "Headline Metric",
          title: (parsed.metricTitle || "PRIMARY INDICATOR").toUpperCase(),
          metricValue: String(parsed.metricValue),
          metricCaption: parsed.metricCaption || "Grounded benchmark derived from retrieved sources.",
          span: "sm"
        });
      }
      if (narratives[2]) blocks.push({ id: "n_2", type: "narrative", ...narratives[2], span: "sm" });
      if (narratives[3]) blocks.push({ id: "n_3", type: "narrative", ...narratives[3], span: "sm" });
    }
    blocks.push({
      id: "sync_plate",
      type: "media",
      kicker: "Cross-Device Sync",
      title: "AVAILABLE ON ANDROID",
      imageUrl: "/src/assets/images/hud_mobile_sync_desk_1797702593940.jpg",
      imageCaption: "Synced automatically to paired companion devices.",
      span: "sm"
    });
    if (isCancelled()) {
      stopTimerIfCurrent();
      res.status(409).json({ error: "Research cancelled before commit." });
      return;
    }
    const durationSec = Math.max(1, Math.floor((Date.now() - startMs) / 1e3));
    const report = {
      id: `rep_${crypto6.randomBytes(5).toString("hex")}`,
      topic,
      headline: (parsed?.headline || topic).toUpperCase(),
      summary: parsed?.summary || groundedText.slice(0, 260) || `Completed grounded research on ${topic}.`,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      durationSec,
      blocks,
      sources
    };
    db.reports.unshift(report);
    if (db.reports.length > 20) db.reports = db.reports.slice(0, 20);
    saveState();
    if (getFolderAccess("reports") === "read-write") {
      const safeFile = `${topic.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 36)}_${Date.now()}.md`;
      const mdPath = resolveConfinedPath(REPORTS_DIR, safeFile);
      if (mdPath) {
        const md = `# ${report.headline}

${report.summary}

## Sources
${sources.map((s) => `- [${s.title}](${s.url})`).join("\n")}
`;
        fs4.writeFileSync(mdPath, md, "utf-8");
        broadcast({ type: "files:updated", payload: listWorkspaceFiles() });
      }
    }
    stopTimerIfCurrent();
    researchState = {
      active: false,
      topic: report.headline,
      phase: jsonRecovered ? "COMPLETE (RAW NOTES FALLBACK)" : "COMPLETE",
      elapsedSec: durationSec,
      blocksReady: blocks.length,
      totalBlocks: blocks.length,
      sourcesFound: sources.length,
      progressPct: 100
    };
    broadcast({ type: "research:progress", payload: researchState });
    broadcast({ type: "report:added", payload: report });
    broadcast({ type: "research:done", payload: report });
    appendMessage({
      role: "assistant",
      content: `Boss, ${topic} report's done. ${blocks.length} blocks, ${sources.length} sources.${usedFreeSearch ? " Built with free live search so no quota got wasted." : ""} Want me to put it on screen and walk you through it?`,
      source: replySource,
      permissionLevel: 0,
      sources: sources.slice(0, 6),
      reportId: report.id
    });
    appendLog({
      action: `Completed grounded research: ${report.headline}`,
      target: "google_search",
      level: 0,
      approvalStatus: "auto",
      result: `${blocks.length} HUD blocks, ${sources.length} sources in ${durationSec}s${jsonRecovered ? " (JSON recovery used)." : "."}`,
      source
    });
    res.json({ report, jsonRecovered });
  } catch (err) {
    stopTimerIfCurrent();
    if (myGen !== researchGen) {
      res.status(409).json({ error: "Research cancelled by Emergency Stop." });
      return;
    }
    const rawMessage = err instanceof Error ? err.message : "Research failed.";
    const message = /\b429\b|quota|RESOURCE_EXHAUSTED/i.test(rawMessage) ? "Live web search grounding quota (429) is currently exhausted on this API key. Check your plan in Settings > Secrets, or ask Monday a regular voice question." : rawMessage;
    researchState = {
      ...researchState,
      active: false,
      phase: "FAILED"
    };
    broadcast({ type: "research:progress", payload: researchState });
    appendLog({
      action: `Research error: ${topic}`,
      target: "google_search",
      level: 0,
      approvalStatus: "auto",
      result: "Research aborted.",
      error: message,
      source
    });
    res.status(/\b429\b|quota/i.test(rawMessage) ? 429 : 502).json({ error: message });
  }
});
function formatRetryWait(seconds) {
  const s = Math.max(1, Math.round(seconds));
  if (s >= 3600) {
    const h = Math.floor(s / 3600);
    const m = Math.floor(s % 3600 / 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  if (s >= 60) {
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
  }
  return `${s}s`;
}
app.post("/api/tts", requireAuth, async (req, res) => {
  const ip = getClientIp(req);
  const limit = ttsLimiter.allow(`tts:${ip}`);
  if (!limit.allowed) {
    res.status(429).json({
      error: `Voice synthesis is temporarily unavailable (rate limit, retry in ${formatRetryWait(limit.retryAfterSec)}). Single-voice lock active \u2014 no substitute voice used.`,
      fallbackRecommended: false,
      retryInSec: limit.retryAfterSec
    });
    return;
  }
  const text = String(req.body?.text || "").trim().slice(0, 900);
  if (!text) {
    res.status(400).json({ error: "Text is required." });
    return;
  }
  if (db.emergencyStopped || !db.config.ttsEnabled) {
    res.status(204).end();
    return;
  }
  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({
      error: "Voice synthesis is temporarily unavailable (GEMINI_API_KEY not configured). Single-voice lock active \u2014 no substitute voice used.",
      fallbackRecommended: false
    });
    return;
  }
  const orderedTts = getOrderedTtsModels();
  if (orderedTts.length === 0) {
    const primaryGate = canAttemptProvider(PRIMARY_TTS_MODEL);
    const bestRetry = primaryGate.retryInSec || 60;
    const reason = primaryGate.cooldownReason || "overload";
    const reasonLabel = reason === "daily-quota" ? "daily quota reached" : reason;
    res.status(reason === "daily-quota" || reason === "rate-limit" ? 429 : 503).json({
      error: `Voice synthesis is temporarily unavailable (${reasonLabel}, retry in ${formatRetryWait(bestRetry)}). Single-voice lock active \u2014 no substitute voice used.`,
      fallbackRecommended: false,
      circuitOpen: true,
      cooldownReason: reason,
      retryInSec: bestRetry
    });
    return;
  }
  const clientAbort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) clientAbort.abort();
  });
  const reqLang = req.body?.languagePreference;
  const validLangs = /* @__PURE__ */ new Set(["auto", "en-US", "bn-BD", "mixed"]);
  const langPref = typeof reqLang === "string" && validLangs.has(reqLang) ? reqLang : db.config.voiceSettings?.languagePreference || "auto";
  const genderPref = "female";
  let lastErr = new Error("No cloud TTS model available.");
  let lastReason = null;
  let lastStatus = 502;
  let triedCount = 0;
  for (const modelId of orderedTts) {
    if (clientAbort.signal.aborted) return;
    const gate = canAttemptProvider(modelId);
    if (!gate.allowed) continue;
    triedCount += 1;
    const fallbackUsed = modelId !== PRIMARY_TTS_MODEL;
    const provider = ttsProviders[modelId];
    const { controller, cleanup, timedOut } = linkAbortController(clientAbort.signal, TTS_REQUEST_TIMEOUT_MS);
    const t0 = Date.now();
    try {
      markProviderAttemptDispatched(modelId);
      const result = await synthesizeWithProvider(provider, text, langPref, genderPref, controller.signal);
      const elapsed = Date.now() - t0;
      recordProviderSuccess(modelId, elapsed);
      console.log(
        `[MONDAY TTS] OK model=${modelId} fallback=${fallbackUsed} consistency=${result.plan.voiceConsistency} in ${elapsed}ms voice=${result.plan.voice}/female lang=${result.plan.languageMode} emotion=${result.plan.emotion} b64len=${result.audioBase64.length}`
      );
      res.setHeader("X-TTS-Model", modelId);
      res.setHeader("X-TTS-Fallback", String(fallbackUsed));
      res.setHeader("X-Voice-Identity", MONDAY_VOICE_IDENTITY.id);
      res.setHeader("X-Voice-Consistency", result.plan.voiceConsistency);
      res.json({
        audioBase64: result.audioBase64,
        mimeType: result.mimeType,
        voice: result.plan.voice,
        gender: "female",
        identityLocked: true,
        voiceConsistency: result.plan.voiceConsistency,
        emotion: result.plan.emotion,
        language: result.plan.language,
        languageMode: result.plan.languageMode,
        provider: modelId,
        fallbackUsed,
        latencyMs: elapsed
      });
      return;
    } catch (err) {
      const effectiveErr = timedOut() ? new Error(`TTS timed out after ${TTS_REQUEST_TIMEOUT_MS}ms`) : err;
      if (clientAbort.signal.aborted && !timedOut()) {
        releaseHalfOpen(modelId);
        return;
      }
      const recorded = recordProviderFailure(modelId, effectiveErr, {
        isFallbackTrigger: orderedTts.length > triedCount,
        clientAborted: clientAbort.signal.aborted && !timedOut()
      });
      if (orderedTts.length > triedCount) {
        incrementProviderFallback(modelId);
      }
      lastErr = effectiveErr;
      lastReason = recorded.reason;
      lastStatus = recorded.reason === "timeout" ? 504 : recorded.reason === "daily-quota" || recorded.reason === "rate-limit" ? 429 : recorded.reason === "overload" ? 503 : recorded.statusCode || 502;
      const msg = effectiveErr instanceof Error ? effectiveErr.message : "TTS generation failed.";
      if (recorded.reason === "daily-quota" || recorded.reason === "rate-limit" || recorded.reason === "overload") {
        console.warn(`[MONDAY TTS] Fallback model=${modelId} status=${lastStatus} reason=${recorded.reason}: ${msg}`);
      } else {
        console.error(`[MONDAY TTS] ERROR model=${modelId} status=${lastStatus} reason=${recorded.reason}:`, msg);
      }
    } finally {
      cleanup();
    }
  }
  if (!res.headersSent) {
    const msg = lastErr instanceof Error ? lastErr.message : "TTS generation failed.";
    res.status(lastStatus).json({
      error: `Voice synthesis is temporarily unavailable (${msg}). Single-voice lock active \u2014 no substitute voice used.`,
      fallbackRecommended: false,
      circuitOpen: true,
      cooldownReason: lastReason
    });
  }
});
var TTS_CACHE_MAX_ENTRIES = 24;
var TTS_CACHE_MAX_BYTES = 512 * 1024;
var TTS_CACHE_TTL_MS = 10 * 60 * 1e3;
var ttsStreamCache = /* @__PURE__ */ new Map();
function getCachedTtsPcm(key) {
  const entry = ttsStreamCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > TTS_CACHE_TTL_MS) {
    ttsStreamCache.delete(key);
    return null;
  }
  ttsStreamCache.delete(key);
  ttsStreamCache.set(key, entry);
  return entry;
}
function setCachedTtsPcm(key, entry) {
  if (entry.pcm.length === 0 || entry.pcm.length > TTS_CACHE_MAX_BYTES) return;
  if (ttsStreamCache.has(key)) ttsStreamCache.delete(key);
  ttsStreamCache.set(key, entry);
  while (ttsStreamCache.size > TTS_CACHE_MAX_ENTRIES) {
    const oldest = ttsStreamCache.keys().next().value;
    if (oldest) ttsStreamCache.delete(oldest);
    else break;
  }
}
app.post("/api/tts/stream", requireAuth, async (req, res) => {
  const ip = getClientIp(req);
  const limit = ttsLimiter.allow(`tts:${ip}`);
  if (!limit.allowed) {
    res.status(429).json({
      error: `Voice synthesis is temporarily unavailable (rate limit, retry in ${formatRetryWait(limit.retryAfterSec)}). Single-voice lock active \u2014 no substitute voice used.`,
      fallbackRecommended: false,
      retryInSec: limit.retryAfterSec
    });
    return;
  }
  const text = String(req.body?.text || "").trim().slice(0, 600);
  if (!text) {
    res.status(400).json({ error: "Text is required." });
    return;
  }
  if (db.emergencyStopped || !db.config.ttsEnabled) {
    res.status(204).end();
    return;
  }
  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({
      error: "Voice synthesis is temporarily unavailable (GEMINI_API_KEY not configured). Single-voice lock active \u2014 no substitute voice used.",
      fallbackRecommended: false
    });
    return;
  }
  const reqLang = req.body?.languagePreference;
  const validLangs = /* @__PURE__ */ new Set(["auto", "en-US", "bn-BD", "mixed"]);
  const langPref = typeof reqLang === "string" && validLangs.has(reqLang) ? reqLang : db.config.voiceSettings?.languagePreference || "auto";
  const genderPref = "female";
  const cacheKey = `${PRIMARY_TTS_MODEL}:${MONDAY_VOICE_IDENTITY.baseGeminiVoice}:${langPref}:${text.toLowerCase().replace(/\s+/g, " ")}`;
  const cached = getCachedTtsPcm(cacheKey);
  if (cached && cached.modelId === PRIMARY_TTS_MODEL && cached.voice === MONDAY_VOICE_IDENTITY.baseGeminiVoice) {
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("X-Audio-Format", "audio/l16;rate=24000;channels=1");
    res.setHeader("X-Voice-Name", cached.voice);
    res.setHeader("X-Voice-Emotion", cached.emotion);
    res.setHeader("X-Voice-Identity", MONDAY_VOICE_IDENTITY.id);
    res.setHeader("X-Voice-Consistency", "primary-starting-point");
    res.setHeader("X-TTS-Model", PRIMARY_TTS_MODEL);
    res.setHeader("X-TTS-Fallback", "false");
    res.setHeader("X-TTS-Cache", "hit");
    res.setHeader("X-TTS-First-Chunk-Ms", "1");
    res.setHeader("Cache-Control", "no-store");
    res.flushHeaders?.();
    res.end(cached.pcm);
    return;
  }
  const orderedTts = getOrderedTtsModels();
  if (orderedTts.length === 0) {
    const primaryGate = canAttemptProvider(PRIMARY_TTS_MODEL);
    const bestRetry = primaryGate.retryInSec || 60;
    const reason = primaryGate.cooldownReason || "overload";
    const reasonLabel = reason === "daily-quota" ? "daily quota reached" : reason;
    res.status(reason === "daily-quota" || reason === "rate-limit" ? 429 : 503).json({
      error: `Voice synthesis is temporarily unavailable (${reasonLabel}, retry in ${formatRetryWait(bestRetry)}). Single-voice lock active \u2014 no substitute voice used.`,
      fallbackRecommended: false,
      circuitOpen: true,
      cooldownReason: reason,
      retryInSec: bestRetry
    });
    return;
  }
  const clientAbort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) clientAbort.abort();
  });
  let lastErr = new Error("No cloud TTS model available.");
  let lastReason = null;
  let lastStatus = 502;
  let triedCount = 0;
  for (const modelId of orderedTts) {
    if (clientAbort.signal.aborted) return;
    const gate = canAttemptProvider(modelId);
    if (!gate.allowed) continue;
    triedCount += 1;
    const fallbackUsed = modelId !== PRIMARY_TTS_MODEL;
    const provider = ttsProviders[modelId];
    const plan = buildVoiceSynthesisPlan(text, langPref, provider.id, genderPref);
    const { controller, cleanup, timedOut } = linkAbortController(clientAbort.signal, TTS_REQUEST_TIMEOUT_MS);
    const t0 = Date.now();
    let firstChunkMs = null;
    let totalBytes = 0;
    const cacheChunks = [];
    let canCache = true;
    try {
      if (!provider.synthesizeStream) {
        throw new Error("Streaming synthesis unavailable on active TTS provider.");
      }
      markProviderAttemptDispatched(modelId);
      const gen = provider.synthesizeStream(text, plan, controller.signal);
      const first = await gen.next();
      if (first.done || !first.value) {
        throw new Error("TTS stream returned no audio chunks.");
      }
      firstChunkMs = Date.now() - t0;
      recordProviderSuccess(modelId, firstChunkMs);
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("X-Audio-Format", "audio/l16;rate=24000;channels=1");
      res.setHeader("X-Voice-Name", plan.voice);
      res.setHeader("X-Voice-Emotion", plan.emotion);
      res.setHeader("X-Voice-Identity", MONDAY_VOICE_IDENTITY.id);
      res.setHeader("X-Voice-Consistency", plan.voiceConsistency);
      res.setHeader("X-TTS-Model", modelId);
      res.setHeader("X-TTS-Fallback", String(fallbackUsed));
      res.setHeader("X-TTS-Cache", "miss");
      res.setHeader("X-TTS-First-Chunk-Ms", String(firstChunkMs));
      res.setHeader("Cache-Control", "no-store");
      res.flushHeaders?.();
      const firstBuf = Buffer.from(first.value.data);
      res.write(firstBuf);
      totalBytes += firstBuf.length;
      if (totalBytes <= TTS_CACHE_MAX_BYTES) cacheChunks.push(firstBuf);
      else canCache = false;
      for await (const chunk of gen) {
        if (clientAbort.signal.aborted || res.writableEnded) {
          canCache = false;
          break;
        }
        const buf = Buffer.from(chunk.data);
        res.write(buf);
        totalBytes += buf.length;
        if (canCache && totalBytes <= TTS_CACHE_MAX_BYTES) cacheChunks.push(buf);
        else canCache = false;
      }
      if (canCache && cacheChunks.length > 0 && !clientAbort.signal.aborted) {
        setCachedTtsPcm(cacheKey, {
          pcm: Buffer.concat(cacheChunks),
          modelId,
          voice: plan.voice,
          emotion: plan.emotion,
          createdAt: Date.now()
        });
      }
      console.log(
        `[MONDAY TTS Stream] OK model=${modelId} fallback=${fallbackUsed} firstChunk=${firstChunkMs}ms total=${Date.now() - t0}ms bytes=${totalBytes} voice=${plan.voice}/${plan.gender} emotion=${plan.emotion}`
      );
      if (!res.writableEnded) res.end();
      return;
    } catch (err) {
      const effectiveErr = timedOut() ? new Error(`TTS stream timed out after ${TTS_REQUEST_TIMEOUT_MS}ms`) : err;
      if (clientAbort.signal.aborted && !timedOut()) {
        releaseHalfOpen(modelId);
        return;
      }
      const recorded = recordProviderFailure(modelId, effectiveErr, {
        isFallbackTrigger: orderedTts.length > triedCount,
        clientAborted: clientAbort.signal.aborted && !timedOut()
      });
      if (orderedTts.length > triedCount) {
        incrementProviderFallback(modelId);
      }
      lastErr = effectiveErr;
      lastReason = recorded.reason;
      lastStatus = recorded.reason === "timeout" ? 504 : recorded.reason === "daily-quota" || recorded.reason === "rate-limit" ? 429 : recorded.reason === "overload" ? 503 : recorded.statusCode || 502;
      const msg = effectiveErr instanceof Error ? effectiveErr.message : "TTS stream failed.";
      if (recorded.reason === "daily-quota" || recorded.reason === "rate-limit" || recorded.reason === "overload") {
        console.warn(`[MONDAY TTS Stream] Fallback model=${modelId} status=${lastStatus} reason=${recorded.reason}: ${msg}`);
      } else {
        console.error(`[MONDAY TTS Stream] ERROR model=${modelId} status=${lastStatus} reason=${recorded.reason}:`, msg);
      }
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
    } finally {
      cleanup();
    }
  }
  if (!res.headersSent) {
    const msg = lastErr instanceof Error ? lastErr.message : "TTS stream failed.";
    res.status(lastStatus).json({
      error: `Voice synthesis is temporarily unavailable (${msg}). Single-voice lock active \u2014 no substitute voice used.`,
      fallbackRecommended: false,
      circuitOpen: true,
      cooldownReason: lastReason
    });
  }
});
app.get("/api/metrics/pipeline", requireAuth, (_req, res) => {
  res.json(getPipelineHealthSnapshot());
});
app.post("/api/metrics/pipeline", requireAuth, (req, res) => {
  const turnId = typeof req.body?.turnId === "string" ? req.body.turnId.trim() : "";
  if (!turnId) {
    res.status(400).json({ error: "turnId is required." });
    return;
  }
  const updated = patchClientTiming({
    turnId,
    sttMs: req.body?.sttMs,
    firstAudioMs: req.body?.firstAudioMs,
    totalMs: req.body?.totalMs,
    interruptMs: req.body?.interruptMs,
    ttsProvider: req.body?.ttsProvider,
    ttsFallbackUsed: req.body?.ttsFallbackUsed,
    ttsFailures: req.body?.ttsFailures,
    sentenceCount: req.body?.sentenceCount,
    cancelled: req.body?.cancelled
  });
  res.json({ ok: true, sample: updated });
});
app.post("/api/metrics/reset-breakers", requireOwner, (req, res) => {
  resetAllCircuitBreakers();
  appendLog({
    action: "Reset AI circuit breakers",
    target: "pipeline-health",
    level: 1,
    approvalStatus: "auto",
    result: "All model, search, and TTS circuit breakers reset to closed.",
    source: deriveSource(req.authSession)
  });
  res.json(getPipelineHealthSnapshot());
});
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path4.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path4.join(distDir, "index.html"));
    });
  }
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`MONDAY host server listening on http://localhost:${PORT}`);
  });
}
startServer().catch((err) => {
  console.error("Fatal server startup error:", err);
  process.exit(1);
});
