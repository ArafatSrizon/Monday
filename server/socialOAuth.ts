import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import type { SocialProviderId, SocialStatusResponse } from '../shared/types.js';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;

interface PendingStateEntry {
  provider: SocialProviderId;
  nonceHash: string;
  expiresAt: number;
}

interface SocialTokenRecord {
  accessToken: string;
  refreshToken?: string;
  username?: string;
  displayName?: string;
  expiresAt: number;
}

interface SocialSessionEntry {
  providers: Partial<Record<SocialProviderId, SocialTokenRecord>>;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __mondaySocialPendingStates?: Map<string, PendingStateEntry>;
  __mondaySocialSessions?: Map<string, SocialSessionEntry>;
};

const pendingStates = (globalStore.__mondaySocialPendingStates ??= new Map());
const sessions = (globalStore.__mondaySocialSessions ??= new Map());

const STATE_COOKIE_NAME = 'social_oauth_state_nonce';
const SESSION_COOKIE_NAME = 'social_oauth_session';

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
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

function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

function getExpectedOrigin(): string {
  try {
    return new URL(getAppUrl()).origin;
  } catch {
    return 'http://localhost:3000';
  }
}

function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  return originHeader === getExpectedOrigin();
}

function getRedirectUri(): string {
  return `${getAppUrl()}/auth/callback`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function isConfigured(provider: SocialProviderId): boolean {
  if (provider === 'discord') {
    return Boolean(process.env['DISCORD_CLIENT_ID'] && process.env['DISCORD_CLIENT_SECRET']);
  }
  if (provider === 'reddit') {
    return Boolean(process.env['REDDIT_CLIENT_ID'] && process.env['REDDIT_CLIENT_SECRET']);
  }
  return false;
}

function setOAuthCookie(
  res: Response,
  name: string,
  value: string,
  options: { maxAgeSec: number; path: string }
): void {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path}`,
    `Max-Age=${options.maxAgeSec}`,
    'HttpOnly',
    'Secure',
    'SameSite=None',
  ];
  res.append('Set-Cookie', parts.join('; '));
}

function clearOAuthCookie(res: Response, name: string, path: string): void {
  res.append('Set-Cookie', `${name}=; Path=${path}; Max-Age=0; HttpOnly; Secure; SameSite=None`);
}

function createOAuthState(provider: SocialProviderId): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    provider,
    nonceHash: sha256Hex(nonce),
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): PendingStateEntry | null {
  if (!incomingState || !cookieNonce) return null;
  const entry = pendingStates.get(incomingState);
  if (!entry) return null;
  pendingStates.delete(incomingState); // Single-use
  if (entry.expiresAt <= Date.now()) return null;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (expectedBuf.length !== actualBuf.length) return null;
  if (!crypto.timingSafeEqual(expectedBuf, actualBuf)) return null;
  return entry;
}

function getOrCreateSession(existingId: string | undefined): { sessionId: string; entry: SocialSessionEntry } {
  const now = Date.now();
  for (const [k, v] of sessions.entries()) {
    if (v.expiresAt <= now) sessions.delete(k);
  }
  if (existingId && sessions.has(existingId)) {
    const existing = sessions.get(existingId)!;
    existing.expiresAt = now + SESSION_TTL_MS;
    return { sessionId: existingId, entry: existing };
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (!oldest) break;
    sessions.delete(oldest);
  }
  const sessionId = crypto.randomBytes(32).toString('hex');
  const entry: SocialSessionEntry = {
    providers: {},
    expiresAt: now + SESSION_TTL_MS,
  };
  sessions.set(sessionId, entry);
  return { sessionId, entry };
}

function readSession(req: Request): SocialSessionEntry | null {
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

function renderOAuthCallbackHtml(success: boolean, provider?: string, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider: provider || '' }
    : { type: 'OAUTH_AUTH_ERROR', provider: provider || '', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Connection complete. This window will close automatically.'
    : 'Connection failed. You can close this window and try again.';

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

function buildAuthorizeUrl(provider: SocialProviderId, state: string): string {
  const redirectUri = getRedirectUri();
  if (provider === 'discord') {
    const params = new URLSearchParams({
      client_id: process.env['DISCORD_CLIENT_ID'] || '',
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'identify guilds',
      state,
      prompt: 'consent',
    });
    return `https://discord.com/api/oauth2/authorize?${params.toString()}`;
  }
  const params = new URLSearchParams({
    client_id: process.env['REDDIT_CLIENT_ID'] || '',
    response_type: 'code',
    state,
    redirect_uri: redirectUri,
    duration: 'temporary',
    scope: 'identity mysubreddits read',
  });
  return `https://www.reddit.com/api/v1/authorize?${params.toString()}`;
}

async function exchangeProviderCode(
  provider: SocialProviderId,
  code: string
): Promise<SocialTokenRecord> {
  const redirectUri = getRedirectUri();

  if (provider === 'discord') {
    const body = new URLSearchParams({
      client_id: process.env['DISCORD_CLIENT_ID'] || '',
      client_secret: process.env['DISCORD_CLIENT_SECRET'] || '',
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    });
    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(12000),
    });
    const tokenJson = (await tokenRes.json().catch(() => null)) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error_description?: string;
    } | null;
    if (!tokenRes.ok || !tokenJson?.access_token) {
      throw new Error(tokenJson?.error_description || `Discord token exchange failed (${tokenRes.status}).`);
    }
    const meRes = await fetch('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      signal: AbortSignal.timeout(10000),
    });
    const me = (await meRes.json().catch(() => ({}))) as { username?: string; global_name?: string };
    return {
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token,
      username: me.username,
      displayName: me.global_name || me.username,
      expiresAt: Date.now() + Number(tokenJson.expires_in || 604800) * 1000,
    };
  }

  // Reddit requires HTTP Basic Auth with client_id:client_secret
  const clientId = process.env['REDDIT_CLIENT_ID'] || '';
  const clientSecret = process.env['REDDIT_CLIENT_SECRET'] || '';
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });
  const tokenRes = await fetch('https://www.reddit.com/api/v1/access_token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'MONDAY-Assistant/1.0',
    },
    body: body.toString(),
    signal: AbortSignal.timeout(12000),
  });
  const tokenJson = (await tokenRes.json().catch(() => null)) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
  } | null;
  if (!tokenRes.ok || !tokenJson?.access_token) {
    throw new Error(tokenJson?.error || `Reddit token exchange failed (${tokenRes.status}).`);
  }
  const meRes = await fetch('https://oauth.reddit.com/api/v1/me', {
    headers: {
      Authorization: `Bearer ${tokenJson.access_token}`,
      'User-Agent': 'MONDAY-Assistant/1.0',
    },
    signal: AbortSignal.timeout(10000),
  });
  const me = (await meRes.json().catch(() => ({}))) as { name?: string };
  return {
    accessToken: tokenJson.access_token,
    username: me.name,
    displayName: me.name ? `u/${me.name}` : undefined,
    expiresAt: Date.now() + Number(tokenJson.expires_in || 3600) * 1000,
  };
}

export function registerSocialOAuthRoutes(app: Express): void {
  // Status endpoint — never returns tokens, only connection state and public display handle
  app.get('/api/social/status', (req: Request, res: Response) => {
    const entry = readSession(req);
    const now = Date.now();
    const build = (provider: SocialProviderId) => {
      const rec = entry?.providers[provider];
      const connected = Boolean(rec && rec.expiresAt > now);
      return {
        provider,
        configured: isConfigured(provider),
        connected,
        username: connected ? rec?.username : undefined,
        displayName: connected ? rec?.displayName : undefined,
      };
    };
    const payload: SocialStatusResponse = {
      callbackUrl: getRedirectUri(),
      providers: [build('discord'), build('reddit')],
    };
    res.json(payload);
  });

  // Step 1: Return provider authorize URL directly for popup flow
  app.get('/api/auth/url', (req: Request, res: Response) => {
    const rawProvider = String(req.query.provider || 'discord').toLowerCase();
    if (rawProvider !== 'discord' && rawProvider !== 'reddit') {
      res.status(400).json({ error: 'Unsupported social provider.' });
      return;
    }
    const provider = rawProvider as SocialProviderId;
    if (!isConfigured(provider)) {
      res.status(400).json({
        error: `${provider === 'discord' ? 'Discord' : 'Reddit'} credentials are not configured yet in Settings → Secrets.`,
        missingEnv:
          provider === 'discord'
            ? ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET']
            : ['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET'],
        callbackUrl: getRedirectUri(),
      });
      return;
    }
    const { state, nonce } = createOAuthState(provider);
    setOAuthCookie(res, STATE_COOKIE_NAME, nonce, {
      maxAgeSec: 600,
      path: '/auth/callback',
    });
    res.json({ url: buildAuthorizeUrl(provider, state) });
  });

  // Step 2: Register BOTH /auth/callback and /auth/callback/
  const handleCallback = async (req: Request, res: Response) => {
    const cookies = parseCookies(req.headers.cookie);
    const incomingState = typeof req.query.state === 'string' ? req.query.state : undefined;
    const code = typeof req.query.code === 'string' ? req.query.code : undefined;
    const oauthErr = typeof req.query.error === 'string' ? req.query.error : undefined;

    clearOAuthCookie(res, STATE_COOKIE_NAME, '/auth/callback');

    const pending = consumeOAuthState(incomingState, cookies[STATE_COOKIE_NAME]);
    if (!pending) {
      res.status(400).type('html').send(renderOAuthCallbackHtml(false, '', 'Invalid or expired OAuth state.'));
      return;
    }
    if (oauthErr || !code) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, pending.provider, oauthErr || 'Authorization was cancelled.'));
      return;
    }

    try {
      const tokenRecord = await exchangeProviderCode(pending.provider, code);
      const { sessionId, entry } = getOrCreateSession(cookies[SESSION_COOKIE_NAME]);
      entry.providers[pending.provider] = tokenRecord;
      setOAuthCookie(res, SESSION_COOKIE_NAME, sessionId, {
        maxAgeSec: Math.floor(SESSION_TTL_MS / 1000),
        path: '/',
      });
      res.status(200).type('html').send(renderOAuthCallbackHtml(true, pending.provider));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Token exchange failed.';
      res.status(500).type('html').send(renderOAuthCallbackHtml(false, pending.provider, msg));
    }
  };

  app.get('/auth/callback', handleCallback);
  app.get('/auth/callback/', handleCallback);

  // Disconnect provider (cookie-authenticated mutation -> strict Origin check!)
  app.post('/api/social/disconnect', (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Forbidden origin.' });
      return;
    }
    const rawProvider = String((req.body as { provider?: string })?.provider || '').toLowerCase();
    const entry = readSession(req);
    if (entry && (rawProvider === 'discord' || rawProvider === 'reddit')) {
      delete entry.providers[rawProvider as SocialProviderId];
    } else if (entry && rawProvider === 'all') {
      const cookies = parseCookies(req.headers.cookie);
      const sid = cookies[SESSION_COOKIE_NAME];
      if (sid) sessions.delete(sid);
      clearOAuthCookie(res, SESSION_COOKIE_NAME, '/');
    }
    res.json({ ok: true });
  });

  // Fetch live connected Discord servers or Reddit inbox/subscriptions
  app.get('/api/social/discord/summary', async (req: Request, res: Response) => {
    const entry = readSession(req);
    const rec = entry?.providers.discord;
    if (!rec || rec.expiresAt <= Date.now()) {
      res.status(401).json({ error: 'Discord is not connected.' });
      return;
    }
    try {
      const guildsRes = await fetch('https://discord.com/api/v10/users/@me/guilds', {
        headers: { Authorization: `Bearer ${rec.accessToken}` },
        signal: AbortSignal.timeout(10000),
      });
      if (guildsRes.status === 401) {
        delete entry!.providers.discord;
        res.status(401).json({ error: 'Discord session expired. Please reconnect.' });
        return;
      }
      const guilds = (await guildsRes.json().catch(() => [])) as Array<{
        id: string;
        name: string;
        owner?: boolean;
      }>;
      res.json({
        username: rec.displayName || rec.username,
        guilds: Array.isArray(guilds)
          ? guilds.slice(0, 15).map((g) => ({
              id: g.id,
              name: g.name,
              owner: Boolean(g.owner),
              url: `https://discord.com/channels/${g.id}`,
            }))
          : [],
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Discord fetch failed.' });
    }
  });

  app.get('/api/social/reddit/summary', async (req: Request, res: Response) => {
    const entry = readSession(req);
    const rec = entry?.providers.reddit;
    if (!rec || rec.expiresAt <= Date.now()) {
      res.status(401).json({ error: 'Reddit is not connected.' });
      return;
    }
    try {
      const [subRes, hotRes] = await Promise.all([
        fetch('https://oauth.reddit.com/subreddits/mine/subscriber?limit=10', {
          headers: { Authorization: `Bearer ${rec.accessToken}`, 'User-Agent': 'MONDAY-Assistant/1.0' },
          signal: AbortSignal.timeout(10000),
        }),
        fetch('https://oauth.reddit.com/best?limit=8', {
          headers: { Authorization: `Bearer ${rec.accessToken}`, 'User-Agent': 'MONDAY-Assistant/1.0' },
          signal: AbortSignal.timeout(10000),
        }),
      ]);
      if (subRes.status === 401 || hotRes.status === 401) {
        delete entry!.providers.reddit;
        res.status(401).json({ error: 'Reddit session expired. Please reconnect.' });
        return;
      }
      const subsJson = (await subRes.json().catch(() => ({}))) as {
        data?: { children?: Array<{ data: { display_name_prefixed: string; url: string } }> };
      };
      const hotJson = (await hotRes.json().catch(() => ({}))) as {
        data?: {
          children?: Array<{
            data: { id: string; title: string; subreddit_name_prefixed: string; permalink: string; score: number };
          }>;
        };
      };
      res.json({
        username: rec.displayName || rec.username,
        subreddits: (subsJson.data?.children || []).map((c) => ({
          name: c.data.display_name_prefixed,
          url: `https://www.reddit.com${c.data.url}`,
        })),
        posts: (hotJson.data?.children || []).map((c) => ({
          id: c.data.id,
          title: c.data.title,
          subreddit: c.data.subreddit_name_prefixed,
          score: c.data.score,
          url: `https://www.reddit.com${c.data.permalink}`,
        })),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Reddit fetch failed.' });
    }
  });
}
