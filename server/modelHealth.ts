import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  CircuitState,
  CooldownReason,
  PipelineHealthSnapshot,
  PipelineHealthSummary,
  PipelineMetricSample,
  ProviderHealthState,
} from '../shared/types.js';
import { DATA_DIR, ensureWorkspaceDirs } from './safety.js';

export const PRIMARY_TEXT_MODEL = 'gemini-3.5-flash-lite' as const;
export const SECONDARY_TEXT_MODEL = 'gemini-helium' as const;
export const TEXT_MODEL_ORDER = [PRIMARY_TEXT_MODEL, SECONDARY_TEXT_MODEL] as const;
export type TextModelId = (typeof TEXT_MODEL_ORDER)[number];

export const SEARCH_PROVIDER_ID = 'google_search' as const;

export const PRIMARY_TTS_MODEL = 'gemini-3.8-flash-lite-tts' as const;
// Kept strictly as an inactive historical key so existing health logs are preserved; NEVER selected at runtime.
export const SECONDARY_TTS_MODEL = 'gemini-3.8-flash-tts' as const;
export const TTS_MODEL_ORDER = [PRIMARY_TTS_MODEL] as const;
export type TtsModelId = typeof PRIMARY_TTS_MODEL;
// Backwards-compatible alias
export const TTS_PROVIDER_ID = PRIMARY_TTS_MODEL;

export type TrackedProviderId = TextModelId | typeof SEARCH_PROVIDER_ID | typeof PRIMARY_TTS_MODEL | typeof SECONDARY_TTS_MODEL;

const HEALTH_FILE = path.join(DATA_DIR, 'monday-health.json');
const MAX_SAMPLES = 50;

// Backoff ladders (ms)
const RATE_LIMIT_LADDER_MS = [30_000, 60_000, 120_000, 300_000];
const OVERLOAD_LADDER_MS = [45_000, 90_000, 180_000, 300_000];
const TIMEOUT_LADDER_MS = [60_000, 120_000, 300_000];
const DEFAULT_DAILY_QUOTA_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6h fallback if reset time not stated
const MAX_PROVIDER_RESET_MS = 24 * 60 * 60 * 1000; // cap at 24h

interface PersistedHealthData {
  providers: Record<TrackedProviderId, ProviderHealthState>;
  recentSamples: PipelineMetricSample[];
}

function defaultProvider(
  id: TrackedProviderId,
  label: string,
  role: ProviderHealthState['role']
): ProviderHealthState {
  return {
    id,
    label,
    role,
    state: 'closed',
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
    avgLatencyMs: null,
  };
}

function createDefaultHealthData(): PersistedHealthData {
  return {
    providers: {
      [PRIMARY_TEXT_MODEL]: defaultProvider(PRIMARY_TEXT_MODEL, 'Gemini 3.5 Flash Lite', 'primary'),
      [SECONDARY_TEXT_MODEL]: defaultProvider(SECONDARY_TEXT_MODEL, 'Gemini Helium', 'secondary'),
      [SEARCH_PROVIDER_ID]: defaultProvider(SEARCH_PROVIDER_ID, 'Google Search Grounding', 'search'),
      [PRIMARY_TTS_MODEL]: defaultProvider(PRIMARY_TTS_MODEL, 'Gemini 3.8 Flash Lite TTS (Locked Primary)', 'tts'),
      [SECONDARY_TTS_MODEL]: defaultProvider(SECONDARY_TTS_MODEL, 'Gemini 3.8 Flash TTS (Disabled — Single Voice Lock)', 'tts-secondary'),
    },
    recentSamples: [],
  };
}

export function extractHttpStatus(err: unknown): number | null {
  if (!err) return null;
  if (typeof err === 'object' && 'status' in err) {
    const s = Number((err as { status?: unknown }).status);
    if (Number.isFinite(s) && s >= 100 && s <= 599) return s;
  }
  const msg = err instanceof Error ? err.message : String(err);
  const match = /\b(400|401|403|404|408|429|500|502|503|504)\b/.exec(msg);
  return match ? Number(match[1]) : null;
}

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  // Timeouts are NOT user cancellations/aborts!
  if (isTimeoutError(err)) return false;
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'APIUserAbortError')) return true;
  return /\b(client disconnected|user aborted|operation cancelled|canceled by)\b/i.test(msg);
}

export function isTimeoutError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof Error && err.name === 'TimeoutError') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /timed?\s*out|timeout|DEADLINE_EXCEEDED|\b504\b|\b408\b/i.test(msg);
}

export function isDailyQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /per day|daily|requests?\s+per\s+day|\bRPD\b|retry in \d+h|limit:\s*(?:10|20|50)\b.*day/i.test(msg);
}

export function isQuotaOrOverloadError(err: unknown): boolean {
  const status = extractHttpStatus(err);
  if (status === 429 || status === 503 || status === 504) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|503)\b|quota|rate limit|RESOURCE_EXHAUSTED|high demand|overloaded|temporarily unavailable/i.test(msg);
}

/**
 * Parse provider retry/reset durations like:
 * - "Please retry in 23h3m43s"
 * - "retry in 10h31m"
 * - "retry in 45.2s"
 * - "retry after 2m"
 */
export function parseProviderRetryDelayMs(err: unknown): number | null {
  const msg = err instanceof Error ? err.message : String(err);
  const match = /retry\s+(?:in|after)\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+(?:\.\d+)?)s)?/i.exec(msg);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const mins = match[2] ? Number(match[2]) : 0;
  const secs = match[3] ? Number(match[3]) : 0;
  const totalMs = Math.round((hours * 3600 + mins * 60 + secs) * 1000);
  if (!Number.isFinite(totalMs) || totalMs <= 0) return null;
  return Math.min(MAX_PROVIDER_RESET_MS, totalMs);
}

/**
 * Parse per-minute request limits like:
 * - "(limit: 3 requests per minute on Free Tier)"
 */
export function parseProviderRpmLimit(errOrMessage: unknown): number | null {
  const msg =
    typeof errOrMessage === 'string'
      ? errOrMessage
      : errOrMessage instanceof Error
      ? errOrMessage.message
      : String(errOrMessage || '');
  const match = /limit:\s*(\d+)\s*requests?\s+per\s+minute/i.exec(msg);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n >= 1 && n <= 1000 ? Math.floor(n) : null;
}

const RPM_WINDOW_MS = 62_000; // 60s window + 2s clock skew buffer
const rpmTimestamps: Partial<Record<TrackedProviderId, number[]>> = {};
const learnedRpmLimits: Partial<Record<TrackedProviderId, number>> = {};

function pruneRpmWindow(id: TrackedProviderId, now: number): number[] {
  const list = rpmTimestamps[id];
  if (!list || list.length === 0) return [];
  const cutoff = now - RPM_WINDOW_MS;
  const fresh = list.filter((ts) => ts > cutoff);
  rpmTimestamps[id] = fresh;
  return fresh;
}

function getEffectiveRpmLimit(id: TrackedProviderId): number | null {
  if (learnedRpmLimits[id]) return learnedRpmLimits[id]!;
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

export function markProviderAttemptDispatched(id: TrackedProviderId, now = Date.now()): void {
  const fresh = pruneRpmWindow(id, now);
  fresh.push(now);
  rpmTimestamps[id] = fresh;
}

export function classifyFailure(err: unknown): { reason: CooldownReason; statusCode: number | null; cooldownMs: number } {
  const statusCode = extractHttpStatus(err);
  const msg = err instanceof Error ? err.message : String(err);
  const parsedRetryMs = parseProviderRetryDelayMs(err);

  if (isDailyQuotaError(err)) {
    return {
      reason: 'daily-quota',
      statusCode: statusCode ?? 429,
      cooldownMs: parsedRetryMs ?? DEFAULT_DAILY_QUOTA_COOLDOWN_MS,
    };
  }
  if (statusCode === 429 || /rate limit|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return {
      reason: 'rate-limit',
      statusCode: statusCode ?? 429,
      cooldownMs: parsedRetryMs ?? RATE_LIMIT_LADDER_MS[0],
    };
  }
  if (statusCode === 503 || /high demand|overloaded|temporarily unavailable/i.test(msg)) {
    return {
      reason: 'overload',
      statusCode: statusCode ?? 503,
      cooldownMs: parsedRetryMs ?? OVERLOAD_LADDER_MS[0],
    };
  }
  if (isTimeoutError(err)) {
    return {
      reason: 'timeout',
      statusCode: statusCode ?? 504,
      cooldownMs: TIMEOUT_LADDER_MS[0],
    };
  }
  return {
    reason: 'error',
    statusCode,
    cooldownMs: RATE_LIMIT_LADDER_MS[1],
  };
}

function loadHealthData(): PersistedHealthData {
  const base = createDefaultHealthData();
  try {
    if (!fs.existsSync(HEALTH_FILE)) return base;
    const parsed = JSON.parse(fs.readFileSync(HEALTH_FILE, 'utf-8')) as Partial<PersistedHealthData>;
    const mergedProviders = { ...base.providers };
    if (parsed.providers && typeof parsed.providers === 'object') {
      for (const id of Object.keys(base.providers) as TrackedProviderId[]) {
        const saved = parsed.providers[id];
        if (saved && typeof saved === 'object') {
          mergedProviders[id] = {
            ...base.providers[id],
            ...saved,
            id,
            role: base.providers[id].role,
            label: base.providers[id].label,
          };
        }
      }
    }
    const recentSamples = Array.isArray(parsed.recentSamples)
      ? parsed.recentSamples.slice(0, MAX_SAMPLES)
      : [];
    return { providers: mergedProviders, recentSamples };
  } catch (err) {
    console.warn('[MONDAY Health] Failed to load persisted health state, using defaults:', err);
    return base;
  }
}

let healthData: PersistedHealthData = loadHealthData();
let halfOpenInFlight: Partial<Record<TrackedProviderId, boolean>> = {};

/**
 * Atomic, durable synchronous write (write tmp -> fsync -> rename) so abrupt
 * process exit or restart never loses success metrics or cooldown state.
 */
function persistHealthNow(): void {
  try {
    ensureWorkspaceDirs();
    const tmp = `${HEALTH_FILE}.${process.pid}.tmp`;
    const serialized = JSON.stringify(healthData, null, 2);
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, serialized, 'utf-8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, HEALTH_FILE);
  } catch (err) {
    console.warn('[MONDAY Health] Failed to persist health state:', err);
  }
}

function effectiveCircuitState(p: ProviderHealthState, now = Date.now()): CircuitState {
  if (p.state === 'open') {
    if (p.cooldownUntil <= now) {
      return 'half-open';
    }
    // Daily quota exhaustion stays strictly OPEN until reset time expires — no premature probing.
    return 'open';
  }
  return p.state;
}

export function canAttemptProvider(id: TrackedProviderId, now = Date.now()): {
  allowed: boolean;
  state: CircuitState;
  retryInSec: number;
  cooldownReason: CooldownReason | null;
} {
  const p = healthData.providers[id];
  const state = effectiveCircuitState(p, now);
  if (state === 'open') {
    return {
      allowed: false,
      state,
      retryInSec: Math.max(1, Math.ceil((p.cooldownUntil - now) / 1000)),
      cooldownReason: p.cooldownReason || null,
    };
  }
  // Proactive RPM sliding-window check for models with a known per-minute quota (e.g. 3 req/min Free Tier)
  const rpmLimit = getEffectiveRpmLimit(id);
  if (rpmLimit) {
    const fresh = pruneRpmWindow(id, now);
    if (fresh.length >= rpmLimit) {
      const oldest = fresh[0];
      const waitMs = Math.max(1000, oldest + RPM_WINDOW_MS - now);
      return {
        allowed: false,
        state: 'open',
        retryInSec: Math.max(1, Math.ceil(waitMs / 1000)),
        cooldownReason: 'rate-limit',
      };
    }
  }
  if (state === 'half-open') {
    // Extra safety: never probe a daily-quota provider before cooldownUntil
    if (p.cooldownReason === 'daily-quota' && p.cooldownUntil > now) {
      return {
        allowed: false,
        state: 'open',
        retryInSec: Math.max(1, Math.ceil((p.cooldownUntil - now) / 1000)),
        cooldownReason: 'daily-quota',
      };
    }
    if (halfOpenInFlight[id]) {
      return { allowed: false, state: 'half-open', retryInSec: 5, cooldownReason: p.cooldownReason || null };
    }
    p.state = 'half-open';
    halfOpenInFlight[id] = true;
    return { allowed: true, state: 'half-open', retryInSec: 0, cooldownReason: p.cooldownReason || null };
  }
  return { allowed: true, state: 'closed', retryInSec: 0, cooldownReason: null };
}

export function releaseHalfOpen(id: TrackedProviderId): void {
  if (halfOpenInFlight[id]) {
    delete halfOpenInFlight[id];
  }
  const p = healthData.providers[id];
  if (p.state === 'half-open') {
    p.state = p.cooldownUntil > Date.now() ? 'open' : 'closed';
  }
}

export function recordProviderSuccess(id: TrackedProviderId, latencyMs?: number): void {
  delete halfOpenInFlight[id];
  const p = healthData.providers[id];
  p.totalRequests += 1;
  p.consecutiveFailures = 0;
  p.cooldownUntil = 0;
  p.cooldownReason = null;
  p.state = 'closed';
  p.lastSuccessAt = new Date().toISOString();
  if (typeof latencyMs === 'number' && Number.isFinite(latencyMs) && latencyMs >= 0) {
    p.avgLatencyMs =
      p.avgLatencyMs === null
        ? Math.round(latencyMs)
        : Math.round(p.avgLatencyMs * 0.72 + latencyMs * 0.28);
  }
  persistHealthNow();
}

export function recordProviderFailure(
  id: TrackedProviderId,
  err: unknown,
  options?: { isFallbackTrigger?: boolean; clientAborted?: boolean }
): { openedCircuit: boolean; cooldownMs: number; reason: CooldownReason; statusCode: number | null } {
  delete halfOpenInFlight[id];
  if (options?.clientAborted || isAbortError(err)) {
    // Client interruption or emergency stop is NOT a provider outage.
    releaseHalfOpen(id);
    return { openedCircuit: false, cooldownMs: 0, reason: 'error', statusCode: null };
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

  if (reason === 'daily-quota') {
    cooldownMs = parsedRetryMs ?? DEFAULT_DAILY_QUOTA_COOLDOWN_MS;
    p.state = 'open';
    p.cooldownReason = 'daily-quota';
    p.cooldownUntil = now + cooldownMs;
    openedCircuit = true;
  } else if (reason === 'rate-limit') {
    const idx = Math.min(RATE_LIMIT_LADDER_MS.length - 1, Math.max(0, p.consecutiveFailures - 1));
    cooldownMs = parsedRetryMs ?? RATE_LIMIT_LADDER_MS[idx];
    p.state = 'open';
    p.cooldownReason = 'rate-limit';
    p.cooldownUntil = now + cooldownMs;
    openedCircuit = true;
  } else if (reason === 'overload') {
    const idx = Math.min(OVERLOAD_LADDER_MS.length - 1, Math.max(0, p.consecutiveFailures - 1));
    cooldownMs = parsedRetryMs ?? OVERLOAD_LADDER_MS[idx];
    p.state = 'open';
    p.cooldownReason = 'overload';
    p.cooldownUntil = now + cooldownMs;
    openedCircuit = true;
  } else if (reason === 'timeout') {
    const isTts = p.role === 'tts' || p.role === 'tts-secondary';
    if (isTts || p.consecutiveFailures >= 2) {
      const idx = Math.min(TIMEOUT_LADDER_MS.length - 1, Math.max(0, p.consecutiveFailures - 1));
      cooldownMs = TIMEOUT_LADDER_MS[idx];
      p.state = 'open';
      p.cooldownReason = 'timeout';
      p.cooldownUntil = now + cooldownMs;
      openedCircuit = true;
    }
  } else if (p.consecutiveFailures >= 3) {
    cooldownMs = OVERLOAD_LADDER_MS[0];
    p.state = 'open';
    p.cooldownReason = 'error';
    p.cooldownUntil = now + cooldownMs;
    openedCircuit = true;
  }

  if (openedCircuit) {
    console.warn(
      `[MONDAY Circuit] OPEN provider=${id} reason=${p.cooldownReason} status=${statusCode ?? 'n/a'} cooldown=${Math.round(cooldownMs / 1000)}s failures=${p.consecutiveFailures} err="${msg.slice(0, 140)}"`
    );
  }

  persistHealthNow();
  return { openedCircuit, cooldownMs, reason, statusCode };
}

export function incrementProviderFallback(id: TrackedProviderId): void {
  healthData.providers[id].fallbackCount += 1;
  persistHealthNow();
}

export function getOrderedTextModels(preferSecondary = false): TextModelId[] {
  const now = Date.now();
  const baseOrder: TextModelId[] = preferSecondary
    ? [SECONDARY_TEXT_MODEL, PRIMARY_TEXT_MODEL]
    : [PRIMARY_TEXT_MODEL, SECONDARY_TEXT_MODEL];
  return baseOrder.filter((id) => effectiveCircuitState(healthData.providers[id], now) !== 'open');
}

export function getOrderedTtsModels(): TtsModelId[] {
  const now = Date.now();
  // Single-voice lock: ONLY the original locked model (gemini-3.8-flash-lite-tts) may ever run.
  if (effectiveCircuitState(healthData.providers[PRIMARY_TTS_MODEL], now) === 'open') return [];
  const rpmLimit = getEffectiveRpmLimit(PRIMARY_TTS_MODEL);
  if (rpmLimit && pruneRpmWindow(PRIMARY_TTS_MODEL, now).length >= rpmLimit) return [];
  return [PRIMARY_TTS_MODEL];
}

export function getProviderHealth(id: TrackedProviderId): ProviderHealthState {
  const p = healthData.providers[id];
  return {
    ...p,
    state: effectiveCircuitState(p),
  };
}

export function resetAllCircuitBreakers(): void {
  halfOpenInFlight = {};
  for (const id of Object.keys(healthData.providers) as TrackedProviderId[]) {
    const p = healthData.providers[id];
    p.state = 'closed';
    p.cooldownUntil = 0;
    p.cooldownReason = null;
    p.consecutiveFailures = 0;
  }
  persistHealthNow();
  console.log('[MONDAY Circuit] All circuit breakers reset manually.');
}

export function reloadHealthFromDisk(): void {
  halfOpenInFlight = {};
  healthData = loadHealthData();
}

export function recordPipelineSample(
  partial: Omit<PipelineMetricSample, 'id' | 'timestamp'> & { id?: string; timestamp?: string }
): PipelineMetricSample {
  const existingIdx = healthData.recentSamples.findIndex((s) => s.turnId === partial.turnId);
  const sample: PipelineMetricSample = {
    ...partial,
    id: partial.id || `m_${crypto.randomBytes(4).toString('hex')}`,
    timestamp: partial.timestamp || new Date().toISOString(),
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
      ttsProvider: sample.ttsProvider !== 'none' ? sample.ttsProvider : prev.ttsProvider,
      cancelled: prev.cancelled || sample.cancelled,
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

export function patchClientTiming(patch: {
  turnId: string;
  sttMs?: number | null;
  firstAudioMs?: number | null;
  totalMs?: number | null;
  interruptMs?: number | null;
  ttsProvider?: string;
  ttsFallbackUsed?: boolean;
  ttsFailures?: number;
  sentenceCount?: number;
  cancelled?: boolean;
}): PipelineMetricSample | null {
  const clampMs = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 120_000 ? Math.round(v) : null;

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
    if (typeof patch.ttsProvider === 'string' && patch.ttsProvider) {
      existing.ttsProvider = patch.ttsProvider.slice(0, 64);
    }
    if (patch.ttsFallbackUsed) existing.ttsFallbackUsed = true;
    if (typeof patch.ttsFailures === 'number' && Number.isFinite(patch.ttsFailures)) {
      existing.ttsFailures = Math.max(existing.ttsFailures, Math.min(20, Math.round(patch.ttsFailures)));
    }
    if (typeof patch.sentenceCount === 'number' && Number.isFinite(patch.sentenceCount)) {
      existing.sentenceCount = Math.max(existing.sentenceCount, Math.min(100, Math.round(patch.sentenceCount)));
    }
    if (patch.cancelled) existing.cancelled = true;
    persistHealthNow();
    return existing;
  }

  return recordPipelineSample({
    turnId: patch.turnId.slice(0, 64),
    source: 'client',
    model: PRIMARY_TEXT_MODEL,
    fallbackUsed: false,
    searchAttempted: false,
    searchFallbackUsed: false,
    ttsProvider: typeof patch.ttsProvider === 'string' ? patch.ttsProvider.slice(0, 64) : 'none',
    ttsFallbackUsed: Boolean(patch.ttsFallbackUsed),
    sttMs: clampMs(patch.sttMs),
    firstTokenMs: null,
    aiCompleteMs: null,
    firstAudioMs: clampMs(patch.firstAudioMs),
    totalMs: clampMs(patch.totalMs),
    interruptMs: clampMs(patch.interruptMs),
    sentenceCount:
      typeof patch.sentenceCount === 'number' && Number.isFinite(patch.sentenceCount)
        ? Math.max(0, Math.min(100, Math.round(patch.sentenceCount)))
        : 0,
    ttsFailures:
      typeof patch.ttsFailures === 'number' && Number.isFinite(patch.ttsFailures)
        ? Math.max(0, Math.min(20, Math.round(patch.ttsFailures)))
        : 0,
    contextChars: 0,
    memoriesInjected: 0,
    cancelled: Boolean(patch.cancelled),
  });
}

function avgOf(values: Array<number | null>): number | null {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (valid.length === 0) return null;
  return Math.round(valid.reduce((sum, v) => sum + v, 0) / valid.length);
}

export function getPipelineHealthSnapshot(): PipelineHealthSnapshot {
  const now = Date.now();
  const providers: ProviderHealthState[] = (
    [
      PRIMARY_TEXT_MODEL,
      SECONDARY_TEXT_MODEL,
      SEARCH_PROVIDER_ID,
      PRIMARY_TTS_MODEL,
      SECONDARY_TTS_MODEL,
    ] as TrackedProviderId[]
  ).map((id) => {
    const p = healthData.providers[id];
    return {
      ...p,
      state: effectiveCircuitState(p, now),
    };
  });

  const samples = healthData.recentSamples;
  const totalTurns = samples.length;
  const modelFallbackCount = samples.filter((s) => s.fallbackUsed).length;
  const ttsFailureCount = samples.reduce((sum, s) => sum + s.ttsFailures, 0);
  const ttsFallbackCount = samples.filter((s) => s.ttsFallbackUsed).length;
  const searchFallbackCount = samples.filter((s) => s.searchFallbackUsed).length;

  const summary: PipelineHealthSummary = {
    totalTurns,
    avgSttMs: avgOf(samples.map((s) => s.sttMs)),
    avgFirstTokenMs: avgOf(samples.map((s) => s.firstTokenMs)),
    avgAiCompleteMs: avgOf(samples.map((s) => s.aiCompleteMs)),
    avgFirstAudioMs: avgOf(samples.map((s) => s.firstAudioMs)),
    avgTotalMs: avgOf(samples.map((s) => s.totalMs)),
    avgInterruptMs: avgOf(samples.map((s) => s.interruptMs)),
    modelFallbackCount,
    modelFallbackRatePct: totalTurns > 0 ? Math.round((modelFallbackCount / totalTurns) * 100) : 0,
    ttsFailureCount,
    ttsFallbackCount,
    searchFallbackCount,
  };

  return {
    updatedAt: new Date(now).toISOString(),
    primaryModel: PRIMARY_TEXT_MODEL,
    secondaryModel: SECONDARY_TEXT_MODEL,
    providers,
    summary,
    recentSamples: samples.slice(0, 15),
  };
}
