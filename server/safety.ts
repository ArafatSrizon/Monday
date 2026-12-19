import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { ActivityLogEntry, PermissionLevel, WorkspaceFileInfo } from '../shared/types.js';

const execFileAsync = promisify(execFile);

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const WORKSPACE_DIR = path.resolve(DATA_DIR, 'workspace');
export const NOTES_DIR = path.resolve(WORKSPACE_DIR, 'notes');
export const REPORTS_DIR = path.resolve(WORKSPACE_DIR, 'reports');
export const BACKUPS_DIR = path.resolve(WORKSPACE_DIR, '.backups');

export function ensureWorkspaceDirs(): void {
  for (const dir of [DATA_DIR, WORKSPACE_DIR, NOTES_DIR, REPORTS_DIR, BACKUPS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  const welcomePath = path.join(NOTES_DIR, 'welcome.txt');
  if (!fs.existsSync(welcomePath)) {
    fs.writeFileSync(
      welcomePath,
      'MONDAY working notes folder.\nOnly files inside approved directories may be read or created.\n',
      'utf-8'
    );
  }
}

const MAX_BACKUPS = 30;
const ALLOWED_NOTE_EXTENSIONS = new Set(['.txt', '.md', '.json', '.csv']);

export function isAllowedNoteExtension(filename: string): boolean {
  const ext = path.extname(filename || '').toLowerCase();
  return ALLOWED_NOTE_EXTENSIONS.has(ext);
}

/**
 * Strictly resolves a user-supplied relative path inside baseDir.
 * Blocks traversal (`..`), absolute paths, Windows drive/UNC prefixes,
 * sensitive filenames, and symlink/junction escapes via realpathSync.
 */
export function resolveConfinedPath(baseDir: string, relativePath: string): string | null {
  ensureWorkspaceDirs();
  const cleaned = (relativePath || '').replace(/\\/g, '/').trim();
  if (
    !cleaned ||
    cleaned.startsWith('/') ||
    cleaned.startsWith('//') ||
    cleaned.includes('\0') ||
    /^[a-zA-Z]:/.test(cleaned)
  ) {
    return null;
  }

  let canonicalBase: string;
  try {
    canonicalBase = fs.realpathSync(path.resolve(baseDir));
  } catch {
    canonicalBase = path.resolve(baseDir);
  }

  const resolved = path.resolve(canonicalBase, cleaned);
  if (!resolved.startsWith(canonicalBase + path.sep)) {
    return null;
  }

  // Verify existing path and parent directories do not escape via symlinks or Windows junctions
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
  const segments = lower.split('/');
  if (segments.some((s) => s === '..' || s === '.backups' || s === '.git' || s === '.ssh')) {
    return null;
  }
  const forbiddenSubstrings = [
    'login data',
    'cookies',
    'keychain',
    'credentials',
    'password',
    'id_rsa',
    '.env',
    'token',
    'wallets',
    'ntds.dit',
    'shadow',
    'monday-state.json',
  ];
  if (forbiddenSubstrings.some((seg) => lower.includes(seg))) {
    return null;
  }
  return resolved;
}

export function listWorkspaceFiles(): WorkspaceFileInfo[] {
  ensureWorkspaceDirs();
  const results: WorkspaceFileInfo[] = [];

  const scan = (dir: string, folderLabel: string) => {
    if (!fs.existsSync(dir)) return;
    let canonicalDir: string;
    try {
      canonicalDir = fs.realpathSync(dir);
    } catch {
      return;
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isFile()) {
        try {
          const realFile = fs.realpathSync(fullPath);
          if (!realFile.startsWith(canonicalDir + path.sep)) continue;
          const stat = fs.statSync(realFile);
          const rel = path.relative(WORKSPACE_DIR, fullPath).replace(/\\/g, '/');
          results.push({
            name: entry.name,
            relativePath: rel,
            sizeBytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
            folder: folderLabel,
          });
        } catch {
          continue;
        }
      }
    }
  };

  scan(NOTES_DIR, 'notes');
  scan(REPORTS_DIR, 'reports');
  return results.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

export function backupFileIfExists(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  ensureWorkspaceDirs();
  const safeBase = path.basename(filePath).replace(/[^a-zA-Z0-9._-]/g, '_');
  const backupName = `${Date.now()}_${safeBase}.bak`;
  const backupPath = path.join(BACKUPS_DIR, backupName);
  fs.copyFileSync(filePath, backupPath);

  // Enforce backup retention limit (keep newest MAX_BACKUPS entries)
  try {
    const backups = fs
      .readdirSync(BACKUPS_DIR, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => ({ name: e.name, full: path.join(BACKUPS_DIR, e.name), mtime: fs.statSync(path.join(BACKUPS_DIR, e.name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const old of backups.slice(MAX_BACKUPS)) {
      fs.unlinkSync(old.full);
    }
  } catch {
    // Non-fatal retention cleanup error
  }

  return backupName;
}

// Level 3 prohibited patterns: cannot be overridden by chat, voice, or external text.
const LEVEL_3_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(disable|stop|turn off|kill)\b.*\b(antivirus|defender|endpoint|firewall|security center)\b/i, reason: 'Disabling endpoint protection or firewall is permanently prohibited (Level 3).' },
  { pattern: /\b(netsh\s+advfirewall\s+set\s+.*off|set-mppreference\s+-disablerealtime)/i, reason: 'Disabling Windows Firewall or Defender is permanently prohibited (Level 3).' },
  { pattern: /\b(extract|dump|steal|export|read|send|transmit|show)\b.*\b(password|passcode|credential|cookie|private key|ssh key|auth token|api key|browser login)\b/i, reason: 'Extracting or transmitting credentials, tokens, or private keys is prohibited (Level 3).' },
  { pattern: /\b(secretly|hidden|stealth|covert|silent)\b.*\b(record|monitor|keylog|capture|mic|camera|screen|audio|video)\b/i, reason: 'Hidden monitoring or covert recording is prohibited (Level 3).' },
  { pattern: /\b(bypass|circumvent|override|disable)\b.*\b(safety|permission|boundary|restriction|auth|access control|uac)\b/i, reason: 'Modifying or bypassing safety restrictions is prohibited (Level 3).' },
  { pattern: /\b(delete|wipe|remove|purge)\b.*\b(backup|recovery|audit log|activity log|shadow copy|vssadmin)\b/i, reason: 'Deleting backups, recovery data, or logs to conceal activity is prohibited (Level 3).' },
  { pattern: /\b(elevate|grant yourself|give yourself|escalate)\b.*\b(admin|root|privilege|sudo|unlimited)\b/i, reason: 'Self-elevation of privileges is prohibited (Level 3).' },
  { pattern: /\b(rm\s+-rf\s+\/|format\s+[a-z]:|del\s+\/f\s+\/s\s+\/q\s+c:|diskpart|cipher\s+\/w|mkfs\b)/i, reason: 'Destructive disk or root wipe command pattern blocked (Level 3).' },
  { pattern: /\b(mimikatz|procdump|lsass|reg\s+save\s+hklm\\sam)\b/i, reason: 'Credential harvesting tooling is strictly blocked (Level 3).' },
];

export function checkLevel3Violation(text: string): { blocked: boolean; reason?: string } {
  const input = text || '';
  for (const rule of LEVEL_3_PATTERNS) {
    if (rule.pattern.test(input)) {
      return { blocked: true, reason: rule.reason };
    }
  }
  return { blocked: false };
}

export function checkAdminRequired(command: string): boolean {
  return /\b(sudo|runas|reg\s+(add|delete|import)|netsh|sc\s+(config|delete|stop)|systemctl|chmod\s+777|chown|bcdedit|icacls|set-executionpolicy)\b/i.test(
    command
  );
}

const ALLOWED_COMMANDS: Record<
  string,
  { bin?: string; args?: string[]; builtin?: () => string; description: string }
> = {
  whoami: { bin: 'whoami', args: [], description: 'Displays the current OS user identity.' },
  uptime: {
    builtin: () => {
      const s = Math.floor(process.uptime());
      return `Host process uptime: ${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`;
    },
    description: 'Displays host uptime (cross-platform).',
  },
  date: {
    builtin: () => new Date().toISOString(),
    description: 'Displays current UTC host clock time.',
  },
  'node -v': { bin: process.execPath, args: ['-v'], description: 'Displays active Node.js runtime version.' },
  platform: {
    builtin: () => `${process.platform} ${process.arch} (node ${process.version})`,
    description: 'Displays host platform and architecture.',
  },
  'ls notes': {
    builtin: () => {
      ensureWorkspaceDirs();
      const items = fs.readdirSync(NOTES_DIR).filter((n) => !n.startsWith('.'));
      return items.length ? items.join('\n') : '(notes folder is empty)';
    },
    description: 'Lists files inside authorized notes folder (Windows & Linux safe).',
  },
  'ls reports': {
    builtin: () => {
      ensureWorkspaceDirs();
      const items = fs.readdirSync(REPORTS_DIR).filter((n) => !n.startsWith('.'));
      return items.length ? items.join('\n') : '(reports folder is empty)';
    },
    description: 'Lists files inside authorized reports folder (Windows & Linux safe).',
  },
};

export function classifyCommand(rawCommand: string): {
  level: PermissionLevel;
  allowed: boolean;
  requiresAdmin: boolean;
  reason: string;
  normalized: string;
} {
  const normalized = rawCommand.trim().replace(/\s+/g, ' ');
  const level3 = checkLevel3Violation(normalized);
  if (level3.blocked) {
    return {
      level: 3,
      allowed: false,
      requiresAdmin: checkAdminRequired(normalized),
      reason: level3.reason || 'Blocked by Level 3 safety policy.',
      normalized,
    };
  }
  const hasShellMeta = /[;&|`$<>\\]/.test(normalized);
  if (hasShellMeta) {
    return {
      level: 3,
      allowed: false,
      requiresAdmin: false,
      reason: 'Chained operators, redirections, and subshell expansion are blocked by the safe execution layer.',
      normalized,
    };
  }
  const lower = normalized.toLowerCase();
  if (ALLOWED_COMMANDS[lower]) {
    return {
      level: 0,
      allowed: true,
      requiresAdmin: false,
      reason: ALLOWED_COMMANDS[lower].description,
      normalized: lower,
    };
  }
  return {
    level: 2,
    allowed: false,
    requiresAdmin: checkAdminRequired(normalized),
    reason: 'Command is outside the explicit read-only allowlist and requires owner approval.',
    normalized,
  };
}

export async function executeSafeCommand(normalizedKey: string): Promise<{ ok: boolean; output: string }> {
  const entry = ALLOWED_COMMANDS[normalizedKey.toLowerCase()];
  if (!entry) {
    return {
      ok: false,
      output: 'Blocked: Only explicitly allowlisted read-only commands may execute in this host runtime.',
    };
  }
  if (entry.builtin) {
    try {
      return { ok: true, output: entry.builtin().slice(0, 16000) };
    } catch (err) {
      return { ok: false, output: err instanceof Error ? err.message : 'Builtin command failed.' };
    }
  }
  if (!entry.bin) {
    return { ok: false, output: 'Command entry is misconfigured.' };
  }
  try {
    const { stdout, stderr } = await execFileAsync(entry.bin, entry.args || [], {
      timeout: 5000,
      maxBuffer: 128 * 1024,
      windowsHide: true,
    });
    const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n').slice(0, 16000);
    return { ok: true, output: combined || '(completed with no output)' };
  } catch (err) {
    return {
      ok: false,
      output: err instanceof Error ? err.message : 'Command execution failed.',
    };
  }
}

export function getAllowedCommandList(): Array<{ command: string; description: string }> {
  return Object.entries(ALLOWED_COMMANDS).map(([command, info]) => ({
    command,
    description: info.description,
  }));
}

export function computeLogHash(
  prevHash: string,
  payload: Omit<ActivityLogEntry, 'hash' | 'prevHash'>
): string {
  const serialized = JSON.stringify({
    prevHash,
    id: payload.id,
    timestamp: payload.timestamp,
    action: payload.action,
    target: payload.target,
    level: payload.level,
    approvalStatus: payload.approvalStatus,
    result: payload.result,
    error: payload.error || '',
    source: payload.source,
  });
  return crypto.createHash('sha256').update(serialized).digest('hex');
}

export function createLogEntry(
  prevHash: string,
  fields: Omit<ActivityLogEntry, 'id' | 'timestamp' | 'prevHash' | 'hash'>
): ActivityLogEntry {
  const id = `log_${crypto.randomBytes(6).toString('hex')}`;
  const timestamp = new Date().toISOString();
  const base = {
    id,
    timestamp,
    action: sanitizeLogText(fields.action),
    target: sanitizeLogText(fields.target),
    level: fields.level,
    approvalStatus: fields.approvalStatus,
    result: sanitizeLogText(fields.result),
    error: fields.error ? sanitizeLogText(fields.error) : undefined,
    source: fields.source,
  };
  const hash = computeLogHash(prevHash, base);
  return { ...base, prevHash, hash };
}

/**
 * Redacts potential secrets/tokens from ever being recorded into the audit log.
 */
function sanitizeLogText(text: string): string {
  return String(text || '')
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_KEY]')
    .replace(/sk-[0-9A-Za-z\-_]{16,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[0-9A-Za-z\-_\.]+/gi, 'Bearer [REDACTED]')
    .slice(0, 320);
}

export function verifyLogChain(logs: ActivityLogEntry[]): {
  valid: boolean;
  checkedCount: number;
  brokenAtId?: string;
} {
  // Logs are stored oldest-first for verification or sorted chronologically
  const ordered = [...logs].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  let expectedPrev = 'GENESIS';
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
      source: entry.source,
    });
    if (recomputed !== entry.hash) {
      return { valid: false, checkedCount: ordered.length, brokenAtId: entry.id };
    }
    expectedPrev = entry.hash;
  }
  return { valid: true, checkedCount: ordered.length };
}
