import type { FreeSearchResponse, FreeSearchResult, YouTubeSearchResponse, YouTubeVideoItem } from '../shared/types.js';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function unwrapDuckDuckGoUrl(rawHref: string): string {
  try {
    const decoded = decodeHtmlEntities(rawHref);
    if (decoded.startsWith('//')) {
      const u = new URL(`https:${decoded}`);
      const uddg = u.searchParams.get('uddg');
      if (uddg && /^https?:\/\//i.test(uddg)) return uddg;
      return u.toString();
    }
    if (decoded.startsWith('/l/?')) {
      const u = new URL(`https://duckduckgo.com${decoded}`);
      const uddg = u.searchParams.get('uddg');
      if (uddg && /^https?:\/\//i.test(uddg)) return uddg;
    }
    if (/^https?:\/\//i.test(decoded)) return decoded;
  } catch {
    // ignore malformed URL
  }
  return '';
}

async function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs = 6500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        'Accept-Language': 'en-US,en;q=0.9',
        ...(init?.headers || {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWikipediaSummary(query: string): Promise<{ summary: string; result?: FreeSearchResult }> {
  try {
    const searchRes = await fetchWithTimeout(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=1&format=json`,
      undefined,
      4500
    );
    if (!searchRes.ok) return { summary: '' };
    const searchJson = (await searchRes.json()) as {
      query?: { search?: Array<{ title?: string; snippet?: string }> };
    };
    const topTitle = searchJson.query?.search?.[0]?.title;
    if (!topTitle) return { summary: '' };

    const sumRes = await fetchWithTimeout(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topTitle.replace(/ /g, '_'))}`,
      undefined,
      4500
    );
    if (!sumRes.ok) {
      const snippet = stripTags(searchJson.query?.search?.[0]?.snippet || '');
      return {
        summary: snippet,
        result: snippet
          ? {
              title: topTitle,
              url: `https://en.wikipedia.org/wiki/${encodeURIComponent(topTitle.replace(/ /g, '_'))}`,
              snippet,
              source: 'Wikipedia',
            }
          : undefined,
      };
    }
    const sumJson = (await sumRes.json()) as {
      title?: string;
      extract?: string;
      content_urls?: { desktop?: { page?: string } };
    };
    const extract = (sumJson.extract || '').trim();
    const url = sumJson.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(topTitle.replace(/ /g, '_'))}`;
    return {
      summary: extract.slice(0, 420),
      result: extract
        ? {
            title: sumJson.title || topTitle,
            url,
            snippet: extract.slice(0, 260),
            source: 'Wikipedia',
          }
        : undefined,
    };
  } catch {
    return { summary: '' };
  }
}

async function fetchDuckDuckGoResults(query: string, limit = 8): Promise<FreeSearchResult[]> {
  try {
    const res = await fetchWithTimeout(
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
      { headers: { Accept: 'text/html' } },
      6500
    );
    if (!res.ok) return [];
    const html = await res.text();
    const results: FreeSearchResult[] = [];
    const blockRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>)?/g;
    let m: RegExpExecArray | null;
    while ((m = blockRe.exec(html)) !== null && results.length < limit) {
      const url = unwrapDuckDuckGoUrl(m[1] || '');
      const title = stripTags(m[2] || '');
      const snippet = stripTags(m[3] || m[4] || '');
      if (!url || !title) continue;
      let host = 'Web';
      try {
        host = new URL(url).hostname.replace(/^www\./, '');
      } catch {
        // ignore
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

/**
 * Completely free web search combining DuckDuckGo HTML + Wikipedia REST summary.
 * Requires zero API keys and never consumes Gemini grounding quota.
 */
export async function freeWebSearch(rawQuery: string, limit = 8): Promise<FreeSearchResponse> {
  const query = rawQuery.trim().slice(0, 180);
  if (!query) {
    return { query: '', summary: '', results: [], provider: 'none' };
  }

  const [ddgResults, wiki] = await Promise.all([
    fetchDuckDuckGoResults(query, limit),
    fetchWikipediaSummary(query),
  ]);

  const results: FreeSearchResult[] = [];
  if (wiki.result) results.push(wiki.result);
  for (const r of ddgResults) {
    if (!results.some((x) => x.url === r.url) && results.length < limit) {
      results.push(r);
    }
  }

  const summary =
    wiki.summary ||
    (results[0]?.snippet ? `${results[0].title}: ${results[0].snippet}` : `Found ${results.length} results for ${query}.`);

  const provider =
    wiki.result && ddgResults.length > 0
      ? 'DuckDuckGo + Wikipedia (Free)'
      : ddgResults.length > 0
      ? 'DuckDuckGo (Free)'
      : wiki.result
      ? 'Wikipedia (Free)'
      : 'Free Search Unavailable';

  return { query, summary, results, provider };
}

function extractBalancedJsonObject(source: string, startIdx: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

function collectVideoRenderers(node: unknown, out: YouTubeVideoItem[], maxItems: number): void {
  if (!node || typeof node !== 'object' || out.length >= maxItems) return;
  if (Array.isArray(node)) {
    for (const item of node) {
      collectVideoRenderers(item, out, maxItems);
      if (out.length >= maxItems) return;
    }
    return;
  }
  const obj = node as Record<string, unknown>;
  if (obj.videoRenderer && typeof obj.videoRenderer === 'object') {
    const vr = obj.videoRenderer as Record<string, unknown>;
    const videoId = typeof vr.videoId === 'string' ? vr.videoId : '';
    if (videoId && /^[A-Za-z0-9_-]{8,15}$/.test(videoId) && !out.some((v) => v.videoId === videoId)) {
      const titleObj = vr.title as { runs?: Array<{ text?: string }>; simpleText?: string } | undefined;
      const title =
        titleObj?.runs?.map((r) => r.text || '').join('') ||
        titleObj?.simpleText ||
        'YouTube Video';
      const ownerObj = vr.ownerText as { runs?: Array<{ text?: string }> } | undefined;
      const channel = ownerObj?.runs?.[0]?.text || 'YouTube';
      const lenObj = vr.lengthText as { simpleText?: string } | undefined;
      const duration = lenObj?.simpleText || '';
      const thumbObj = vr.thumbnail as { thumbnails?: Array<{ url?: string }> } | undefined;
      const thumbnail =
        thumbObj?.thumbnails?.[thumbObj.thumbnails.length - 1]?.url ||
        `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
      out.push({
        videoId,
        title: title.trim(),
        channel: channel.trim(),
        duration: duration.trim(),
        thumbnail,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`,
      });
      if (out.length >= maxItems) return;
    }
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      collectVideoRenderers(val, out, maxItems);
      if (out.length >= maxItems) return;
    }
  }
}

/**
 * Completely free YouTube video/music search (zero YouTube Data API quota).
 * Parses ytInitialData video renderers directly from YouTube search HTML.
 */
export async function searchYouTubeFree(rawQuery: string, limit = 6): Promise<YouTubeSearchResponse> {
  const query = rawQuery.trim().slice(0, 140);
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  if (!query) {
    return { query: '', videos: [], searchUrl: 'https://www.youtube.com', scraped: false };
  }

  try {
    const res = await fetchWithTimeout(
      searchUrl,
      { headers: { Accept: 'text/html', Cookie: 'CONSENT=YES+1' } },
      7000
    );
    if (!res.ok) {
      return { query, videos: [], searchUrl, scraped: false };
    }
    const html = await res.text();
    const markers = ['var ytInitialData = ', 'window["ytInitialData"] = ', 'ytInitialData = '];
    for (const marker of markers) {
      const idx = html.indexOf(marker);
      if (idx === -1) continue;
      const braceIdx = html.indexOf('{', idx + marker.length);
      if (braceIdx === -1) continue;
      const rawJson = extractBalancedJsonObject(html, braceIdx);
      if (!rawJson) continue;
      try {
        const parsed = JSON.parse(rawJson);
        const videos: YouTubeVideoItem[] = [];
        collectVideoRenderers(parsed, videos, limit);
        if (videos.length > 0) {
          return { query, videos, searchUrl, scraped: true };
        }
      } catch {
        continue;
      }
    }
  } catch {
    // Fallback cleanly below
  }

  return { query, videos: [], searchUrl, scraped: false };
}
