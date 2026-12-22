import type { ChatMessage, MemoryItem, PermissionSettings, SystemTelemetry } from '../shared/types.js';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was',
  'one', 'our', 'out', 'day', 'get', 'has', 'him', 'his', 'how', 'man', 'new', 'now',
  'old', 'see', 'two', 'way', 'who', 'did', 'its', 'let', 'put', 'say', 'she', 'too',
  'use', 'what', 'when', 'where', 'which', 'while', 'with', 'about', 'after', 'again',
  'also', 'been', 'could', 'from', 'have', 'here', 'just', 'like', 'make', 'more',
  'much', 'need', 'only', 'over', 'some', 'such', 'tell', 'than', 'that', 'them',
  'then', 'they', 'this', 'very', 'want', 'well', 'were', 'will', 'your', 'monday',
  'please', 'hey', 'hello', 'okay', 'sure', 'thanks', 'thank',
]);

function extractKeywords(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9\u0980-\u09FF]+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
  return new Set(tokens);
}

/**
 * Retrieve only relevant active memories (plus core rule/confirmed identity entries)
 * instead of resending the entire memory store on every voice turn.
 */
export function selectRelevantMemories(
  memories: MemoryItem[],
  query: string,
  maxItems = 8
): MemoryItem[] {
  const active = memories.filter((m) => !m.archived);
  if (active.length <= maxItems) return active;

  const queryKeys = extractKeywords(query);
  const scored = active.map((m, idx) => {
    let score = 0;
    // Always preserve policy rules and core owner identity
    if (m.category === 'rule' || m.id === 'mem_owner') score += 100;
    if (m.confirmed) score += 10;
    if (m.category === 'preference') score += 5;

    const memKeys = extractKeywords(`${m.key} ${m.value} ${m.category}`);
    for (const kw of queryKeys) {
      if (memKeys.has(kw)) score += 18;
    }
    // Slight recency preference for ties
    score += Math.max(0, 4 - idx * 0.15);
    return { m, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxItems).map((x) => x.m);
}

/**
 * Detect whether the user explicitly asks about the local host machine, telemetry,
 * files, or permissions so normal conversational turns don't bloat prompts with telemetry.
 */
export function shouldIncludeTelemetry(query: string): boolean {
  return /\b(cpu|ram|memory usage|system|host|uptime|load|specs?|pc|windows|disk|storage|files?|workspace|notes?|reports?|permissions?|internet access|computer control|status|diagnostics?|running|server|battery)\b/i.test(
    query
  );
}

/**
 * Build a compact rolling summary of older turns without making an extra LLM call.
 */
function buildCompactHistorySummary(older: ChatMessage[], ownerName: string): string {
  if (older.length === 0) return '';
  const tail = older.slice(-8);
  const bullets = tail
    .map((m) => {
      const who = m.role === 'user' ? ownerName : 'M';
      const cleaned = m.content.replace(/\s+/g, ' ').trim();
      const snippet = cleaned.length > 78 ? `${cleaned.slice(0, 75)}...` : cleaned;
      return `${who}: ${snippet}`;
    })
    .join(' | ');
  const capped = bullets.length > 480 ? `${bullets.slice(0, 477)}...` : bullets;
  return `Earlier context (${older.length} prior msgs): ${capped}`;
}

export interface OptimizedContextResult {
  prompt: string;
  historyCount: number;
  summaryIncluded: boolean;
  telemetryIncluded: boolean;
  contextChars: number;
}

export function buildOptimizedContextPrompt(params: {
  messages: ChatMessage[];
  ownerName: string;
  latestMessage: string;
  isVoice: boolean;
  telemetry: SystemTelemetry;
  permissions: PermissionSettings;
}): OptimizedContextResult {
  const { messages, ownerName, latestMessage, isVoice, telemetry, permissions } = params;
  // Voice turns stay tight (last 6 messages); text turns allow last 8 messages.
  const keepRecent = isVoice ? 6 : 8;
  // Exclude the very last user message if it's already appended, then append it cleanly once to avoid duplication.
  const priorMessages =
    messages.length > 0 && messages[messages.length - 1].role === 'user'
      ? messages.slice(0, -1)
      : messages;

  const recentSlice = priorMessages.slice(-keepRecent);
  const olderSlice = priorMessages.slice(0, Math.max(0, priorMessages.length - keepRecent));
  const summary = buildCompactHistorySummary(olderSlice, ownerName);

  const recentText = recentSlice
    .map((m) => {
      const cleaned = m.content.replace(/\s+/g, ' ').trim();
      const capped = isVoice && cleaned.length > 360 ? `${cleaned.slice(0, 357)}...` : cleaned;
      return `${m.role === 'user' ? ownerName : 'MONDAY'}: ${capped}`;
    })
    .join('\n');

  const telemetryIncluded = shouldIncludeTelemetry(latestMessage);
  const telemetryLine = telemetryIncluded
    ? `\nHost snapshot: CPU ${telemetry.cpuLoadPct}% (${telemetry.cpuCores}c), RAM ${telemetry.memUsedGB}/${telemetry.memTotalGB}GB (${telemetry.memPct}%), Up ${Math.round(telemetry.uptimeSeconds / 60)}m, Files ${telemetry.workspaceFiles}, Net ${permissions.internetAccessEnabled ? 'on' : 'off'}, Ctrl ${permissions.computerControlEnabled ? 'on' : 'off'}.`
    : '';

  const parts: string[] = [];
  if (summary) parts.push(summary);
  if (recentText) parts.push(`Recent:\n${recentText}`);
  if (telemetryLine) parts.push(telemetryLine.trim());
  parts.push(`${ownerName}: ${latestMessage}`);
  parts.push(
    isVoice
      ? 'Respond naturally as MONDAY in concise spoken style (1-3 crisp sentences unless asked for detail).'
      : 'Respond directly as MONDAY.'
  );

  const prompt = parts.join('\n\n');
  return {
    prompt,
    historyCount: recentSlice.length,
    summaryIncluded: Boolean(summary),
    telemetryIncluded,
    contextChars: prompt.length,
  };
}

/**
 * Intelligent web-search trigger that avoids false keyword activations
 * (e.g. "current project", "today's plan", "latest file", "news about my app").
 */
export function evaluateWebSearchNeed(
  rawMessage: string,
  internetAccessEnabled: boolean
): { needed: boolean; reason: string } {
  if (!internetAccessEnabled) {
    return { needed: false, reason: 'internet-disabled' };
  }

  const msg = rawMessage.trim().toLowerCase();

  // Exclude obvious local/personal/internal phrasing that often contains temporal keywords
  const isInternalContext =
    /\b(my |our |this )?(project|code|file|note|report|app|memory|history|setting|config|permission|plan|schedule|meeting|task|reminder|email|gmail|inbox|server|host|cpu|ram|bug|error|voice|core|orb)\b/.test(
      msg
    ) && !/\b(search the web|google|look up online|web search)\b/.test(msg);

  // Explicit web lookup commands always qualify
  if (/\b(search (the web|online|google|for)|look up|check online|browse)\b/.test(msg)) {
    return { needed: true, reason: 'explicit-search' };
  }

  if (isInternalContext) {
    return { needed: false, reason: 'internal-context' };
  }

  // Genuine live external fact patterns (require external-world topic + recency/live signal)
  const liveExternalPatterns: Array<{ re: RegExp; reason: string }> = [
    { re: /\b(weather|forecast|temperature|rain)\b.*\b(in|at|for|today|tomorrow|tonight|now)\b|\b(today'?s|current)\s+weather\b/, reason: 'weather' },
    { re: /\b(stock|share price|crypto|bitcoin|btc|eth|usd|eur|bdt|exchange rate)\b/, reason: 'market-price' },
    { re: /\b(score|who won|match result|standings|fixture)\b/, reason: 'sports' },
    { re: /\b(breaking news|world news|headlines|latest news|news today|news about)\b/, reason: 'news' },
    { re: /\b(release date|just released|announced today|latest version of|current price of|how much does .* cost)\b/, reason: 'live-release-or-price' },
    { re: /\b(who is the current|president of|prime minister of|ceo of)\b/, reason: 'live-officeholder' },
  ];

  for (const p of liveExternalPatterns) {
    if (p.re.test(msg)) {
      return { needed: true, reason: p.reason };
    }
  }

  return { needed: false, reason: 'no-live-search-needed' };
}

/**
 * Decide when to prefer the optional secondary model (Gemini Helium) for deeper reasoning tasks.
 */
export function shouldPreferSecondaryModel(rawMessage: string, isVoice: boolean): boolean {
  if (isVoice && rawMessage.length < 180) {
    return false; // Always prioritize lowest latency on normal voice interactions
  }
  const msg = rawMessage.toLowerCase();
  const explicitDeep = /\b(deep analysis|deeply analyze|architectural design|root[- ]cause|step[- ]by[- ]step proof|compare in detail|thorough review)\b/.test(
    msg
  );
  return explicitDeep || msg.length > 900;
}
