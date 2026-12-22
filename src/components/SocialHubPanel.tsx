import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  Link2,
  LogOut,
  MessageSquare,
  RefreshCw,
  Share2,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  SocialPlatformId,
  SocialProviderId,
  SocialStatusResponse,
  SocialVoiceCommand,
} from '../../shared/types';

interface SocialPlatformMeta {
  id: SocialPlatformId;
  label: string;
  url: string;
  composeUrl?: (text: string) => string;
  supportsOAuth?: boolean;
  note: string;
}

const PLATFORMS: SocialPlatformMeta[] = [
  {
    id: 'discord',
    label: 'Discord',
    url: 'https://discord.com/app',
    supportsOAuth: true,
    note: 'Live servers via OAuth',
  },
  {
    id: 'reddit',
    label: 'Reddit',
    url: 'https://www.reddit.com',
    composeUrl: (text) => `https://www.reddit.com/submit?title=${encodeURIComponent(text)}`,
    supportsOAuth: true,
    note: 'Live feed & subs via OAuth',
  },
  {
    id: 'x',
    label: 'X / Twitter',
    url: 'https://x.com/home',
    composeUrl: (text) => `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`,
    note: 'Voice draft & post composer',
  },
  {
    id: 'instagram',
    label: 'Instagram',
    url: 'https://www.instagram.com',
    note: 'Copy caption & open app',
  },
  {
    id: 'facebook',
    label: 'Facebook',
    url: 'https://www.facebook.com',
    note: 'Copy post & open feed',
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    url: 'https://www.linkedin.com/feed/',
    composeUrl: (text) =>
      `https://www.linkedin.com/feed/?shareActive=true&text=${encodeURIComponent(text)}`,
    note: 'Voice draft & share box',
  },
  {
    id: 'whatsapp',
    label: 'WhatsApp',
    url: 'https://web.whatsapp.com',
    composeUrl: (text) => `https://wa.me/?text=${encodeURIComponent(text)}`,
    note: 'Voice message draft',
  },
  {
    id: 'telegram',
    label: 'Telegram',
    url: 'https://web.telegram.org',
    composeUrl: (text) =>
      `https://t.me/share/url?url=${encodeURIComponent('https://')}&text=${encodeURIComponent(text)}`,
    note: 'Voice message draft',
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    url: 'https://www.tiktok.com',
    note: 'Copy caption & open TikTok',
  },
  {
    id: 'youtube',
    label: 'YouTube',
    url: 'https://www.youtube.com',
    note: 'Embedded HUD player built in',
  },
];

interface DiscordSummary {
  username?: string;
  guilds: Array<{ id: string; name: string; owner: boolean; url: string }>;
}

interface RedditSummary {
  username?: string;
  subreddits: Array<{ name: string; url: string }>;
  posts: Array<{ id: string; title: string; subreddit: string; score: number; url: string }>;
}

interface SocialHubPanelProps {
  open: boolean;
  voiceCommand: SocialVoiceCommand | null;
  onVoiceCommandHandled: (id: number) => void;
  onClose: () => void;
  onSpeak: (text: string) => void;
  onAskMonday: (prompt: string) => void;
}

export function SocialHubPanel({
  open,
  voiceCommand,
  onVoiceCommandHandled,
  onClose,
  onSpeak,
  onAskMonday,
}: SocialHubPanelProps) {
  const [status, setStatus] = useState<SocialStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [connectingProvider, setConnectingProvider] = useState<SocialProviderId | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);

  const [focusedPlatform, setFocusedPlatform] = useState<SocialPlatformId>('discord');
  const [draftText, setDraftText] = useState('');
  const [copied, setCopied] = useState(false);

  const [discordSummary, setDiscordSummary] = useState<DiscordSummary | null>(null);
  const [redditSummary, setRedditSummary] = useState<RedditSummary | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);

  const popupRef = useRef<Window | null>(null);
  const popupTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const clearPopupTimer = () => {
    if (popupTimerRef.current) {
      clearInterval(popupTimerRef.current);
      popupTimerRef.current = null;
    }
  };

  const fetchStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await fetch('/api/social/status', { credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as SocialStatusResponse;
      setStatus(data);
    } catch {
      // ignore transient network error
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const fetchSummaries = useCallback(async (currentStatus: SocialStatusResponse | null) => {
    if (!currentStatus) return;
    const discordConnected = currentStatus.providers.find((p) => p.provider === 'discord')?.connected;
    const redditConnected = currentStatus.providers.find((p) => p.provider === 'reddit')?.connected;
    if (!discordConnected && !redditConnected) {
      setDiscordSummary(null);
      setRedditSummary(null);
      return;
    }
    setLoadingSummary(true);
    try {
      if (discordConnected) {
        const res = await fetch('/api/social/discord/summary', { credentials: 'include' });
        if (res.ok) setDiscordSummary((await res.json()) as DiscordSummary);
      } else {
        setDiscordSummary(null);
      }
      if (redditConnected) {
        const res = await fetch('/api/social/reddit/summary', { credentials: 'include' });
        if (res.ok) setRedditSummary((await res.json()) as RedditSummary);
      } else {
        setRedditSummary(null);
      }
    } finally {
      setLoadingSummary(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void fetchStatus();
    }
  }, [fetchStatus, open]);

  useEffect(() => {
    if (open && status) {
      void fetchSummaries(status);
    }
  }, [fetchSummaries, open, status]);

  // Listen for OAuth popup postMessage (strict exact same-origin check!)
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const data = event.data as { type?: string; provider?: string; error?: string } | null;
      if (!data || (data.type !== 'OAUTH_AUTH_SUCCESS' && data.type !== 'OAUTH_AUTH_ERROR')) return;
      clearPopupTimer();
      popupRef.current = null;
      setConnectingProvider(null);
      if (data.type === 'OAUTH_AUTH_SUCCESS') {
        const label = data.provider === 'reddit' ? 'Reddit' : 'Discord';
        setNotice({ text: `${label} connected live.`, tone: 'ok' });
        onSpeak(`${label} is connected, boss.`);
        void fetchStatus();
      } else {
        setNotice({ text: data.error || 'OAuth sign-in was cancelled.', tone: 'err' });
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      clearPopupTimer();
    };
  }, [fetchStatus, onSpeak]);

  // Apply voice commands routed from App.tsx
  useEffect(() => {
    if (!open || !voiceCommand) return;
    if (voiceCommand.platform) {
      setFocusedPlatform(voiceCommand.platform);
    }
    if (voiceCommand.kind === 'draft' && voiceCommand.text) {
      setDraftText(voiceCommand.text);
      const label = PLATFORMS.find((p) => p.id === (voiceCommand.platform || 'x'))?.label || 'social';
      setNotice({ text: `Draft staged for ${label}. Review before posting.`, tone: 'ok' });
    }
    onVoiceCommandHandled(voiceCommand.id);
  }, [onVoiceCommandHandled, open, voiceCommand]);

  if (!open) return null;

  const startOAuth = async (provider: SocialProviderId) => {
    setNotice(null);
    setConnectingProvider(provider);
    try {
      const res = await fetch(`/api/auth/url?provider=${encodeURIComponent(provider)}`, {
        credentials: 'include',
      });
      const json = (await res.json().catch(() => ({}))) as {
        url?: string;
        error?: string;
        missingEnv?: string[];
      };
      if (!res.ok || !json.url) {
        setConnectingProvider(null);
        const hint = json.missingEnv?.length ? ` Add ${json.missingEnv.join(' and ')} in Settings → Secrets.` : '';
        setNotice({ text: `${json.error || 'OAuth unavailable.'}${hint}`, tone: 'err' });
        return;
      }
      const popup = window.open(json.url, 'oauth_popup', 'width=600,height=720');
      if (!popup) {
        setConnectingProvider(null);
        setNotice({ text: 'Popup was blocked. Please allow popups for this site and try again.', tone: 'err' });
        return;
      }
      popupRef.current = popup;
      clearPopupTimer();
      popupTimerRef.current = setInterval(() => {
        if (!popupRef.current || popupRef.current.closed) {
          clearPopupTimer();
          popupRef.current = null;
          setConnectingProvider(null);
          void fetchStatus();
        }
      }, 600);
    } catch {
      setConnectingProvider(null);
      setNotice({ text: 'Failed to start connection.', tone: 'err' });
    }
  };

  const disconnect = async (provider: SocialProviderId) => {
    try {
      const res = await fetch('/api/social/disconnect', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider }),
      });
      if (!res.ok) {
        setNotice({ text: 'Could not disconnect provider.', tone: 'err' });
        return;
      }
      if (provider === 'discord') setDiscordSummary(null);
      if (provider === 'reddit') setRedditSummary(null);
      setNotice({ text: `Disconnected ${provider === 'discord' ? 'Discord' : 'Reddit'}.`, tone: 'ok' });
      void fetchStatus();
    } catch {
      setNotice({ text: 'Network error while disconnecting.', tone: 'err' });
    }
  };

  const openExternal = (url: string) => {
    const desktopBridge = (
      window as unknown as {
        mondayDesktop?: { openExternalUrl?: (target: string) => Promise<{ ok: boolean }> };
      }
    ).mondayDesktop;
    if (desktopBridge?.openExternalUrl) {
      void desktopBridge.openExternalUrl(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const copyDraft = async () => {
    if (!draftText.trim()) return;
    try {
      await navigator.clipboard.writeText(draftText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const activeMeta = PLATFORMS.find((p) => p.id === focusedPlatform) || PLATFORMS[0];
  const callbackDisplay =
    status?.callbackUrl || `${typeof window !== 'undefined' ? window.location.origin : ''}/auth/callback`;

  const discordConn = status?.providers.find((p) => p.provider === 'discord');
  const redditConn = status?.providers.find((p) => p.provider === 'reddit');

  return (
    <aside
      className="fixed top-12 right-0 bottom-14 z-40 w-full max-w-[490px] bg-[#04070e]/97 border-l border-slate-700/50 flex flex-col shadow-2xl"
      aria-label="Social Hub"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-700/45 shrink-0">
        <div className="min-w-0">
          <h2 className="font-display text-[22px] tracking-wide font-bold text-white uppercase leading-none flex items-center gap-2">
            <Share2 className="w-4 h-4 text-[#ff4f7d]" />
            <span>SOCIAL HUB</span>
          </h2>
          <p className="mt-1 font-mono text-[10px] text-slate-400">
            Voice drafts, quick launch &amp; live Discord / Reddit links
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void fetchStatus()}
            className="hud-btn p-1.5"
            title="Refresh Connections"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
          </button>
          <button type="button" onClick={onClose} className="hud-btn p-1.5" aria-label="Close Social Hub">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`mx-4 mt-3 px-3 py-2 border font-mono text-[10px] flex items-center justify-between gap-2 shrink-0 ${
            notice.tone === 'err'
              ? 'border-[#ff1f5a]/60 bg-[#ff1f5a]/10 text-[#ff9bb5]'
              : 'border-emerald-500/50 bg-emerald-950/20 text-emerald-200'
          }`}
        >
          <span className="break-words">{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-slate-300 hover:text-white shrink-0">
            Dismiss
          </button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto monday-scroll px-4 py-3 space-y-4">
        {/* Live OAuth Connections */}
        <section className="space-y-2">
          <h3 className="font-mono text-[10px] uppercase tracking-[0.14em] text-slate-400 flex items-center gap-1.5">
            <Link2 className="w-3 h-3 text-[#ff4f7d]" />
            <span>Live OAuth Connections</span>
          </h3>

          <div className="grid grid-cols-1 gap-2">
            {/* Discord */}
            <div className="border border-slate-800 bg-[#070b14] p-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-white">Discord</p>
                <p className="font-mono text-[10px] text-slate-400 truncate">
                  {discordConn?.connected
                    ? `Connected as ${discordConn.displayName || discordConn.username}`
                    : discordConn?.configured
                    ? 'Ready to connect'
                    : 'Set DISCORD_CLIENT_ID / SECRET in Secrets'}
                </p>
              </div>
              {discordConn?.connected ? (
                <button
                  type="button"
                  onClick={() => void disconnect('discord')}
                  className="hud-btn p-1.5 shrink-0"
                  title="Disconnect Discord"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={connectingProvider === 'discord'}
                  onClick={() => void startOAuth('discord')}
                  className="hud-btn hud-btn-active shrink-0 disabled:opacity-50"
                >
                  {connectingProvider === 'discord' ? 'Waiting...' : 'Connect'}
                </button>
              )}
            </div>

            {/* Reddit */}
            <div className="border border-slate-800 bg-[#070b14] p-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-white">Reddit</p>
                <p className="font-mono text-[10px] text-slate-400 truncate">
                  {redditConn?.connected
                    ? `Connected as ${redditConn.displayName || redditConn.username}`
                    : redditConn?.configured
                    ? 'Ready to connect'
                    : 'Set REDDIT_CLIENT_ID / SECRET in Secrets'}
                </p>
              </div>
              {redditConn?.connected ? (
                <button
                  type="button"
                  onClick={() => void disconnect('reddit')}
                  className="hud-btn p-1.5 shrink-0"
                  title="Disconnect Reddit"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={connectingProvider === 'reddit'}
                  onClick={() => void startOAuth('reddit')}
                  className="hud-btn hud-btn-active shrink-0 disabled:opacity-50"
                >
                  {connectingProvider === 'reddit' ? 'Waiting...' : 'Connect'}
                </button>
              )}
            </div>
          </div>

          <p className="font-mono text-[9.5px] text-slate-500 break-all">
            Callback URL: <span className="text-slate-300">{callbackDisplay}</span>
          </p>
        </section>

        {/* Live Data Feeds (only shown when actually connected) */}
        {(loadingSummary || discordSummary || redditSummary) && (
          <section className="space-y-2">
            <h3 className="font-mono text-[10px] uppercase tracking-[0.14em] text-slate-400">
              Live Connected Feeds
            </h3>
            {loadingSummary && (
              <div className="border border-slate-800 p-3 font-mono text-[10px] text-slate-400 animate-pulse">
                Loading live account data...
              </div>
            )}
            {discordSummary && (
              <div className="border border-slate-800 bg-[#070b14] p-3 space-y-2">
                <p className="font-mono text-[10px] text-[#ff8aa8] uppercase">
                  Discord Servers ({discordSummary.guilds.length})
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {discordSummary.guilds.length === 0 ? (
                    <span className="text-[11px] text-slate-500">No servers found.</span>
                  ) : (
                    discordSummary.guilds.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => openExternal(g.url)}
                        className="hud-btn text-[10px] py-1 px-2"
                      >
                        {g.name}
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
            {redditSummary && (
              <div className="border border-slate-800 bg-[#070b14] p-3 space-y-2">
                <p className="font-mono text-[10px] text-[#ff8aa8] uppercase">
                  Reddit Feed ({redditSummary.posts.length})
                </p>
                <div className="divide-y divide-slate-800/70">
                  {redditSummary.posts.slice(0, 6).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => openExternal(p.url)}
                      className="w-full py-2 text-left hover:bg-white/[0.03] transition-colors"
                    >
                      <p className="text-[12px] text-slate-100 line-clamp-1">{p.title}</p>
                      <p className="font-mono text-[10px] text-slate-500">
                        {p.subreddit} · {p.score} pts
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Platform Switcher */}
        <section className="space-y-2">
          <h3 className="font-mono text-[10px] uppercase tracking-[0.14em] text-slate-400 flex items-center gap-1.5">
            <Globe className="w-3 h-3 text-[#ff4f7d]" />
            <span>All Platforms (Voice Quick Launch)</span>
          </h3>
          <div className="grid grid-cols-2 gap-1.5">
            {PLATFORMS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setFocusedPlatform(p.id)}
                className={`px-2.5 py-2 border text-left transition-colors ${
                  focusedPlatform === p.id
                    ? 'border-[#ff1f5a] bg-[#ff1f5a]/10 text-white'
                    : 'border-slate-800 bg-[#070b14] text-slate-300 hover:border-slate-600'
                }`}
              >
                <p className="text-[12px] font-medium leading-tight">{p.label}</p>
                <p className="font-mono text-[9.5px] text-slate-500 truncate mt-0.5">{p.note}</p>
              </button>
            ))}
          </div>
        </section>

        {/* Voice Composer / Draft Stager */}
        <section className="space-y-2 border-t border-slate-800 pt-3">
          <div className="flex items-center justify-between">
            <h3 className="font-mono text-[10px] uppercase tracking-[0.14em] text-slate-300 flex items-center gap-1.5">
              <MessageSquare className="w-3 h-3 text-[#ff4f7d]" />
              <span>Draft for {activeMeta.label}</span>
            </h3>
            <span className="font-mono text-[9.5px] text-[#ff8aa8]">Confirm Before Posting</span>
          </div>
          <textarea
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            rows={4}
            placeholder={`Say "Monday post to ${activeMeta.label} ..." or write your message here.`}
            className="w-full bg-[#080d18] border border-slate-700/60 px-3 py-2 text-[12px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a] resize-y"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!draftText.trim()}
              onClick={() => void copyDraft()}
              className="hud-btn flex items-center gap-1 disabled:opacity-40"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? 'Copied' : 'Copy Text'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onAskMonday(
                  `Write a sharp, natural ${activeMeta.label} post or reply about: ${draftText.trim() || 'my latest project update'}`
                );
                onClose();
              }}
              className="hud-btn flex items-center gap-1"
            >
              <Sparkles className="w-3 h-3 text-[#ff6b93]" />
              <span>Polish with MONDAY</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const targetUrl =
                  draftText.trim() && activeMeta.composeUrl
                    ? activeMeta.composeUrl(draftText.trim())
                    : activeMeta.url;
                openExternal(targetUrl);
              }}
              className="hud-btn hud-btn-active flex items-center gap-1 ml-auto"
            >
              <ExternalLink className="w-3 h-3" />
              <span>{draftText.trim() && activeMeta.composeUrl ? 'Open Composer' : `Open ${activeMeta.label}`}</span>
            </button>
          </div>
          <p className="text-[10.5px] text-slate-500 leading-relaxed">
            Platforms like Instagram, Facebook, WhatsApp, TikTok, and X restrict personal inbox/posting APIs, so MONDAY drafts your copy by voice and opens the official composer directly.
          </p>
        </section>
      </div>
    </aside>
  );
}
