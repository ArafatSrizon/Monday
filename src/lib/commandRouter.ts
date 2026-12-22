import type { SocialPlatformId } from '../../shared/types';

export type LocalCommandIntent =
  | { kind: 'present-report' }
  | { kind: 'close-report' }
  | { kind: 'research'; topic: string }
  | { kind: 'youtube-play'; query: string }
  | { kind: 'media-close' }
  | { kind: 'media-next' }
  | { kind: 'media-prev' }
  | { kind: 'web-search'; query: string }
  | { kind: 'search-close' }
  | { kind: 'gmail-open' }
  | { kind: 'gmail-close' }
  | { kind: 'gmail-folder'; folder: 'inbox' | 'unread' | 'starred' | 'sent' | 'drafts' }
  | { kind: 'gmail-search'; query: string }
  | { kind: 'gmail-read'; index: number }
  | { kind: 'gmail-compose'; to?: string; subject?: string; body?: string }
  | { kind: 'gmail-reply'; body?: string }
  | { kind: 'gmail-star'; index: number }
  | { kind: 'gmail-trash'; index: number }
  | { kind: 'social-open'; platform?: SocialPlatformId }
  | { kind: 'social-close' }
  | { kind: 'social-draft'; platform: SocialPlatformId; text: string }
  | { kind: 'open-app'; app: string; url?: string }
  | { kind: 'open-url'; url: string; label: string }
  | { kind: 'list-files' }
  | { kind: 'system-status' }
  | { kind: 'chat' };

const WELL_KNOWN_SITES: Record<string, { url: string; label: string }> = {
  youtube: { url: 'https://www.youtube.com', label: 'YouTube' },
  google: { url: 'https://www.google.com', label: 'Google' },
  gmail: { url: 'https://mail.google.com', label: 'Gmail' },
  github: { url: 'https://github.com', label: 'GitHub' },
  reddit: { url: 'https://www.reddit.com', label: 'Reddit' },
  discord: { url: 'https://discord.com/app', label: 'Discord' },
  spotify: { url: 'https://open.spotify.com', label: 'Spotify' },
  netflix: { url: 'https://www.netflix.com', label: 'Netflix' },
  instagram: { url: 'https://www.instagram.com', label: 'Instagram' },
  facebook: { url: 'https://www.facebook.com', label: 'Facebook' },
  linkedin: { url: 'https://www.linkedin.com', label: 'LinkedIn' },
  whatsapp: { url: 'https://web.whatsapp.com', label: 'WhatsApp' },
  telegram: { url: 'https://web.telegram.org', label: 'Telegram' },
  tiktok: { url: 'https://www.tiktok.com', label: 'TikTok' },
  twitter: { url: 'https://x.com', label: 'X' },
  x: { url: 'https://x.com', label: 'X' },
  wikipedia: { url: 'https://en.wikipedia.org', label: 'Wikipedia' },
  chatgpt: { url: 'https://chatgpt.com', label: 'ChatGPT' },
};

const SOCIAL_ALIASES: Array<[RegExp, SocialPlatformId]> = [
  [/\b(?:twitter|x\.com|\bx\b)\b/i, 'x'],
  [/\b(?:instagram|insta|ig)\b/i, 'instagram'],
  [/\b(?:facebook|fb|messenger)\b/i, 'facebook'],
  [/\blinkedin\b/i, 'linkedin'],
  [/\breddit\b/i, 'reddit'],
  [/\bdiscord\b/i, 'discord'],
  [/\bwhatsapp\b/i, 'whatsapp'],
  [/\btelegram\b/i, 'telegram'],
  [/\btiktok\b/i, 'tiktok'],
];

function detectSocialPlatform(text: string): SocialPlatformId | undefined {
  for (const [re, id] of SOCIAL_ALIASES) {
    if (re.test(text)) return id;
  }
  return undefined;
}

function parseSpokenIndex(raw: string | undefined): number {
  const s = (raw || '').trim().toLowerCase();
  if (!s || s === 'first' || s === 'latest' || s === 'newest' || s === 'last' || s === 'top' || s === '1' || s === 'one') {
    return 0;
  }
  if (s === 'second' || s === '2' || s === 'two') return 1;
  if (s === 'third' || s === '3' || s === 'three') return 2;
  if (s === 'fourth' || s === '4' || s === 'four') return 3;
  if (s === 'fifth' || s === '5' || s === 'five') return 4;
  const num = Number.parseInt(s, 10);
  if (Number.isFinite(num) && num >= 1 && num <= 20) return num - 1;
  return 0;
}

/**
 * Instant, zero-quota intent router so common voice & text commands
 * (research, present report, YouTube/music playback, web search, Gmail,
 * Social Media Hub, PC/file actions) execute immediately without consuming AI quota.
 */
export function routeLocalCommand(
  rawText: string,
  hasPendingReport: boolean
): LocalCommandIntent {
  const text = rawText
    .trim()
    .replace(/^(?:hey\s+monday|ok\s+monday|okay\s+monday|monday|rose|hey\s+rose)[,\s:.!?-]+/i, '')
    .trim();
  const lower = text.toLowerCase();

  // Direct confirmations to present a just-finished report (matching video 0:29-0:33)
  if (
    hasPendingReport &&
    /^(?:yes|yeah|yep|sure|please|yes please|go ahead|do it|show it|put it on screen|present it|open it|walk me through it|yes[,\s]+(?:please\s+)?present(?: the report)?|present the report)[.!?\s]*$/i.test(
      lower
    )
  ) {
    return { kind: 'present-report' };
  }

  if (
    /\b(?:present|show|open|display|put up|put on screen|pull up)\b.*\b(?:report|briefing)\b/i.test(lower) ||
    /^walk me through (?:the report|it)\b/i.test(lower)
  ) {
    return { kind: 'present-report' };
  }

  if (/\b(?:close|hide|clear|dismiss)\b.*\b(?:report|briefing|hud)\b/i.test(lower)) {
    return { kind: 'close-report' };
  }

  // Close panels
  if (/\b(?:close|hide|dismiss)\b.*\b(?:gmail|email|emails|mail|inbox)\b/i.test(lower)) {
    return { kind: 'gmail-close' };
  }
  if (/\b(?:close|hide|dismiss)\b.*\b(?:social|social hub|social media)\b/i.test(lower)) {
    return { kind: 'social-close' };
  }

  // Media controls
  if (/\b(?:stop|close|hide|exit|turn off|kill)\b.*\b(?:youtube|music|video|player|song|track)\b/i.test(lower)) {
    return { kind: 'media-close' };
  }
  if (/^(?:next|skip|next song|next video|next track|play next)[.!?\s]*$/i.test(lower)) {
    return { kind: 'media-next' };
  }
  if (/^(?:previous|prev|last song|last video|previous song|previous video)[.!?\s]*$/i.test(lower)) {
    return { kind: 'media-prev' };
  }
  if (/\b(?:close|hide|clear|dismiss)\b.*\bsearch\b/i.test(lower)) {
    return { kind: 'search-close' };
  }

  // ---- GMAIL VOICE COMMANDS ----
  const draftEmailWithBody =
    /^(?:(?:can you|could you|please)\s+)?(?:draft|write|compose|send)\s+(?:an?\s+)?(?:email|mail)\s+to\s+([^\s,]+@[^\s,]+)(?:\s+(?:about|subject)\s+(.+?))?(?:\s+(?:saying|body|that says|with message)\s+(.+))?[.!?\s]*$/i.exec(
      text
    );
  if (draftEmailWithBody) {
    return {
      kind: 'gmail-compose',
      to: draftEmailWithBody[1].trim(),
      subject: draftEmailWithBody[2]?.trim(),
      body: draftEmailWithBody[3]?.trim(),
    };
  }
  if (/^(?:(?:can you|could you|please)\s+)?(?:draft|write|compose|new|send)\s+(?:an?\s+)?(?:email|mail)[.!?\s]*$/i.test(lower)) {
    return { kind: 'gmail-compose' };
  }

  const replyEmailMatch =
    /^(?:(?:can you|could you|please)\s+)?reply(?:\s+to\s+(?:this|the|that|my)\s+(?:email|mail|message))?(?:\s+(?:saying|with)\s+(.+))?[.!?\s]*$/i.exec(
      text
    );
  if (replyEmailMatch && /\breply\b/i.test(lower)) {
    return { kind: 'gmail-reply', body: replyEmailMatch[1]?.trim() };
  }

  const searchEmailMatch =
    /^(?:(?:can you|could you|please)\s+)?(?:search|find|check)\s+(?:my\s+)?(?:emails?|gmail|mail|inbox)\s+(?:from|about|for)\s+(.+?)(?:\s+for me)?[.!?\s]*$/i.exec(
      text
    );
  if (searchEmailMatch) {
    const q = searchEmailMatch[1].trim();
    const prefix = /\bfrom\b/i.test(text) ? `from:${q}` : q;
    return { kind: 'gmail-search', query: prefix };
  }

  const readEmailMatch =
    /^(?:(?:can you|could you|please)\s+)?(?:read|open)\s+(?:the\s+|my\s+)?(first|second|third|fourth|fifth|latest|newest|last|top|\d+(?:st|nd|rd|th)?)\s+(?:email|mail|message)[.!?\s]*$/i.exec(
      text
    ) ||
    /^(?:(?:can you|could you|please)\s+)?(?:read|open)\s+(?:email|mail|message)\s+(?:number\s+)?(\d+|one|two|three|four|five)[.!?\s]*$/i.exec(
      text
    );
  if (readEmailMatch) {
    return { kind: 'gmail-read', index: parseSpokenIndex(readEmailMatch[1]) };
  }

  const starEmailMatch =
    /^(?:(?:can you|could you|please)\s+)?star\s+(?:this|the|my)?\s*(?:(first|second|third|latest|\d+)\s+)?(?:email|mail|message)?(?:\s+(?:number\s+)?(\d+))?[.!?\s]*$/i.exec(
      text
    );
  if (starEmailMatch && /\b(?:email|mail|message|this)\b/i.test(lower)) {
    return { kind: 'gmail-star', index: parseSpokenIndex(starEmailMatch[1] || starEmailMatch[2]) };
  }

  const trashEmailMatch =
    /^(?:(?:can you|could you|please)\s+)?(?:trash|delete|remove)\s+(?:this|the|my)\s*(?:(first|second|third|latest|\d+)\s+)?(?:email|mail|message)[.!?\s]*$/i.exec(
      text
    ) ||
    /^(?:(?:can you|could you|please)\s+)?(?:trash|delete)\s+(?:email|mail)\s+(?:number\s+)?(\d+)[.!?\s]*$/i.exec(
      text
    );
  if (trashEmailMatch) {
    return { kind: 'gmail-trash', index: parseSpokenIndex(trashEmailMatch[1]) };
  }

  if (/\b(?:unread|new)\s+(?:emails?|mail|messages?)\b/i.test(lower) || /\bany\s+(?:new\s+)?(?:emails?|mail)\b/i.test(lower)) {
    return { kind: 'gmail-folder', folder: 'unread' };
  }
  if (/\bstarred\s+(?:emails?|mail)\b/i.test(lower)) {
    return { kind: 'gmail-folder', folder: 'starred' };
  }
  if (/\bsent\s+(?:emails?|mail)\b/i.test(lower)) {
    return { kind: 'gmail-folder', folder: 'sent' };
  }
  if (/\b(?:email\s+drafts?|my\s+drafts?)\b/i.test(lower)) {
    return { kind: 'gmail-folder', folder: 'drafts' };
  }
  if (/\b(?:check|read|open|show)\s+(?:my\s+)?(?:emails?|gmail|mail|inbox)\b/i.test(lower)) {
    return { kind: 'gmail-folder', folder: 'inbox' };
  }

  // ---- SOCIAL MEDIA VOICE COMMANDS ----
  const tweetMatch = /^(?:(?:can you|could you|please)\s+)?(?:tweet|post\s+(?:to|on)\s+(?:x|twitter))\s+(.+?)[.!?\s]*$/i.exec(text);
  if (tweetMatch) {
    return { kind: 'social-draft', platform: 'x', text: tweetMatch[1].trim() };
  }

  const socialDraftMatch =
    /^(?:(?:can you|could you|please)\s+)?(?:draft|write|post|message|send)\s+(?:a\s+)?(?:post|tweet|caption|message|dm)?\s*(?:on|to|for)\s+(x|twitter|instagram|insta|facebook|linkedin|reddit|discord|whatsapp|telegram|tiktok)(?:\s+(?:saying|with|that says|:))?\s+(.+?)[.!?\s]*$/i.exec(
      text
    );
  if (socialDraftMatch) {
    const plat = detectSocialPlatform(socialDraftMatch[1]) || 'x';
    return { kind: 'social-draft', platform: plat, text: socialDraftMatch[2].trim() };
  }

  if (/\b(?:open|check|show|browse)\s+(?:my\s+)?(?:social|social hub|social media|socials|notifications|dms|messages)\b/i.test(lower)) {
    return { kind: 'social-open', platform: detectSocialPlatform(lower) };
  }

  const checkSocialSingle =
    /^(?:(?:can you|could you|please)\s+)?(?:check|open|show|pull up)\s+(?:my\s+)?(discord|reddit|instagram|insta|facebook|linkedin|whatsapp|telegram|tiktok|twitter|x)(?:\s+(?:app|feed|messages|dms|servers|notifications))?[.!?\s]*$/i.exec(
      text
    );
  if (checkSocialSingle) {
    const plat = detectSocialPlatform(checkSocialSingle[1]);
    if (plat) {
      return { kind: 'social-open', platform: plat };
    }
  }

  // YouTube / music / video playback
  const ytPlayMatch =
    /^(?:(?:can you|could you|please)\s+)?(?:play|watch|put on|stream|queue)\s+(.+?)(?:\s+(?:on|in)\s+(?:youtube|the browser|browser))?(?:\s+for me)?[.!?\s]*$/i.exec(
      text
    );
  if (ytPlayMatch && !/^(?:with|around|safe|nice|it safe|the report|briefing)\b/i.test(ytPlayMatch[1])) {
    const query = ytPlayMatch[1]
      .replace(/\s+(?:on|in)\s+youtube\b/i, '')
      .replace(/^(?:some|a|the)\s+(?:music|song|video)\s+(?:called|named|by|of)?\s*/i, '')
      .trim();
    if (query.length >= 2) {
      return { kind: 'youtube-play', query };
    }
  }
  const ytExplicitMatch = /\b(?:youtube|play video|play song|play music)\s+(?:for|of|search)?\s*(.+)/i.exec(text);
  if (ytExplicitMatch && ytExplicitMatch[1].trim().length >= 2) {
    return { kind: 'youtube-play', query: ytExplicitMatch[1].trim() };
  }

  // Research report requests (matching video 0:01 & 0:09)
  const researchMatch =
    /^(?:(?:can you|could you|please)\s+)?(?:do|run|make|build|start|create|prepare)\s+(?:another|a|an|me a|me another)?\s*(.+?)\s+(?:report|briefing|research)(?:\s+for me)?[.!?\s]*$/i.exec(
      text
    ) ||
    /^(?:(?:can you|could you|please)\s+)?(?:research|build a report on|make a report on|report on|deep dive on|brief me on)\s+(.+?)(?:\s+for me)?[.!?\s]*$/i.exec(
      text
    );
  if (researchMatch) {
    const rawTopic = researchMatch[1].replace(/\s+for me$/i, '').trim();
    if (rawTopic.length >= 2 && !/^something$/i.test(rawTopic)) {
      return { kind: 'research', topic: rawTopic };
    }
  }

  // Free web search requests
  const searchMatch =
    /^(?:(?:can you|could you|please)\s+)?(?:search(?: the web| online| google| for)?|google|look up|find info(?:rmation)? (?:on|about)|find out about)\s+(.+?)(?:\s+for me)?[.!?\s]*$/i.exec(
      text
    );
  if (searchMatch && searchMatch[1].trim().length >= 2) {
    return { kind: 'web-search', query: searchMatch[1].replace(/^for\s+/i, '').trim() };
  }

  // Open website or local Windows Host app
  const openMatch = /^(?:(?:can you|could you|please)\s+)?(?:open|launch|start)\s+([a-z0-9._\-\s:/]+?)(?:\s+in(?: the)? browser|\s+on(?: my)? pc)?[.!?\s]*$/i.exec(
    text
  );
  if (openMatch) {
    const target = openMatch[1].trim().toLowerCase();
    if (WELL_KNOWN_SITES[target]) {
      return {
        kind: 'open-url',
        url: WELL_KNOWN_SITES[target].url,
        label: WELL_KNOWN_SITES[target].label,
      };
    }
    if (/^https?:\/\/\S+$/i.test(target) || /^[a-z0-9-]+\.[a-z]{2,}(?:\/\S*)?$/i.test(target)) {
      const normalized = /^https?:\/\//i.test(target) ? target : `https://${target}`;
      return { kind: 'open-url', url: normalized, label: target };
    }
    if (
      /^(?:notepad|calculator|calc|explorer|files|file explorer|terminal|cmd|powershell|vscode|vs code|code|task manager|taskmgr|settings|chrome|edge|spotify)$/.test(
        target
      )
    ) {
      return { kind: 'open-app', app: target };
    }
    if (target === 'notes' || target === 'my files' || target === 'reports') {
      return { kind: 'list-files' };
    }
  }

  // Quick PC / workspace info
  if (/\b(?:list|show)\b.*\b(?:files|notes|reports|workspace)\b/i.test(lower)) {
    return { kind: 'list-files' };
  }
  if (/^(?:system status|pc status|pc specs|check system|host status|diagnostics?)[.!?\s]*$/i.test(lower)) {
    return { kind: 'system-status' };
  }

  return { kind: 'chat' };
}
