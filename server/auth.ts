import crypto from 'crypto';
import type { AuthSessionInfo } from '../shared/types.js';

export interface StoredSessionRecord {
  id: string;
  tokenHash: string;
  role: 'owner' | 'device';
  deviceId: string | null;
  deviceName: string;
  createdAt: string;
  expiresAt: string;
  lastSeen: string;
  revoked: boolean;
}

const SCRYPT_KEYLEN = 64;
const OWNER_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const DEVICE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !password) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexDigest] = parts;
  if (!salt || !hexDigest) return false;
  try {
    const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
    const expected = Buffer.from(hexDigest, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function verifyEnvPasscode(candidate: string, envPasscode: string): boolean {
  if (!candidate || !envPasscode) return false;
  const a = crypto.createHash('sha256').update(candidate).digest();
  const b = crypto.createHash('sha256').update(envPasscode).digest();
  return crypto.timingSafeEqual(a, b);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function issueSession(
  role: 'owner' | 'device',
  deviceName: string,
  deviceId: string | null = null
): { token: string; record: StoredSessionRecord } {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const ttl = role === 'owner' ? OWNER_TTL_MS : DEVICE_TTL_MS;
  const record: StoredSessionRecord = {
    id: `ses_${crypto.randomBytes(6).toString('hex')}`,
    tokenHash: hashToken(token),
    role,
    deviceId,
    deviceName: deviceName.slice(0, 60),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttl).toISOString(),
    lastSeen: new Date(now).toISOString(),
    revoked: false,
  };
  return { token, record };
}

export function toPublicSession(rec: StoredSessionRecord): AuthSessionInfo {
  return {
    id: rec.id,
    role: rec.role,
    deviceId: rec.deviceId,
    deviceName: rec.deviceName,
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt,
    lastSeen: rec.lastSeen,
  };
}

export function findValidSession(
  token: string | undefined,
  sessions: StoredSessionRecord[]
): StoredSessionRecord | null {
  if (!token || token.length < 16) return null;
  const targetHash = hashToken(token);
  const now = Date.now();
  const targetBuf = Buffer.from(targetHash, 'hex');

  for (const s of sessions) {
    if (s.revoked) continue;
    if (new Date(s.expiresAt).getTime() <= now) continue;
    try {
      const candidateBuf = Buffer.from(s.tokenHash, 'hex');
      if (candidateBuf.length === targetBuf.length && crypto.timingSafeEqual(candidateBuf, targetBuf)) {
        return s;
      }
    } catch {
      continue;
    }
  }
  return null;
}

export function extractBearerToken(authHeader: string | undefined): string | undefined {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return undefined;
  const token = authHeader.slice(7).trim();
  return token || undefined;
}

// Simple in-memory sliding-window rate limiter (zero-cost, no external Redis needed)
export class RateLimiter {
  private buckets = new Map<string, number[]>();

  constructor(private readonly maxAttempts: number, private readonly windowMs: number) {}

  allow(key: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const hits = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (hits.length >= this.maxAttempts) {
      const oldest = hits[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.buckets.set(key, hits);
      return { allowed: false, retryAfterSec };
    }
    hits.push(now);
    this.buckets.set(key, hits);
    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(key: string): void {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const hits = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
    hits.push(now);
    this.buckets.set(key, hits);
  }

  clear(key: string): void {
    this.buckets.delete(key);
  }
}
