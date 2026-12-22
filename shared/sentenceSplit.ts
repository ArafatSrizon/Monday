/**
 * Shared sentence boundary extractor for streaming text -> sentence-level TTS.
 * Handles English punctuation (. ! ?), Bangla danda (।), abbreviations, decimals,
 * and avoids chopping too early or duplicating segments.
 */

const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'eg', 'ie', 'e.g', 'i.e',
  'no', 'vol', 'fig', 'approx', 'dept', 'inc', 'ltd', 'co', 'jan', 'feb', 'mar', 'apr',
  'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
]);

function isAbbreviationBeforeDot(text: string, dotIndex: number): boolean {
  let start = dotIndex - 1;
  while (start >= 0 && /[A-Za-z.]/.test(text[start])) {
    start -= 1;
  }
  const token = text.slice(start + 1, dotIndex).toLowerCase().replace(/^\.+|\.+$/g, '');
  if (!token) return false;
  if (ABBREVIATIONS.has(token)) return true;
  // Single capital letter initial (e.g., "J. Smith")
  if (token.length === 1 && /[A-Z]/.test(text[dotIndex - 1] || '')) return true;
  // Multi-dot acronym like U.S. or e.g.
  if (token.includes('.') && token.length <= 5) return true;
  return false;
}

export function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ') // Skip fenced code blocks in spoken audio
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*#+\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface SentenceDrainResult {
  sentences: string[];
  remainder: string;
}

/**
 * Drain all complete sentences from `buffer`, keeping any incomplete trailing fragment.
 * Set `flush = true` when the AI text stream completes to emit the remaining fragment.
 */
export function drainCompleteSentences(
  buffer: string,
  options?: { flush?: boolean; minChars?: number; maxChars?: number }
): SentenceDrainResult {
  const flush = Boolean(options?.flush);
  const minChars = options?.minChars ?? 16;
  const maxChars = options?.maxChars ?? 220;

  const sentences: string[] = [];
  let cursor = 0;

  const emit = (rawSegment: string) => {
    const cleaned = cleanTextForSpeech(rawSegment);
    if (cleaned.length > 0 && /[\p{L}\p{N}]/u.test(cleaned)) {
      sentences.push(cleaned);
    }
  };

  for (let i = 0; i < buffer.length; i += 1) {
    const ch = buffer[i];
    const isSentenceEnd = ch === '.' || ch === '!' || ch === '?' || ch === '।';
    const isNewlineBreak = ch === '\n' && i - cursor >= minChars;

    if (isNewlineBreak) {
      emit(buffer.slice(cursor, i));
      cursor = i + 1;
      continue;
    }

    if (isSentenceEnd) {
      // For period, ignore decimals (e.g., 3.14), ellipsis mid-word, and common abbreviations
      if (ch === '.') {
        const prev = buffer[i - 1] || '';
        const next = buffer[i + 1] || '';
        if (/\d/.test(prev) && /\d/.test(next)) continue;
        if (next === '.' || prev === '.') continue;
        if (isAbbreviationBeforeDot(buffer, i)) continue;
      }

      // Include closing quote/paren right after punctuation
      let end = i + 1;
      while (end < buffer.length && /["')\]”’]/.test(buffer[end])) {
        end += 1;
      }

      const nextAfter = buffer[end];
      // Wait for trailing whitespace (or end when flushing) so we don't split URLs/versions mid-token
      const atBoundary = nextAfter === undefined
        ? flush
        : /\s/.test(nextAfter) || ch === '।';

      if (!atBoundary) continue;

      const candidate = buffer.slice(cursor, end);
      // Avoid emitting ultra-short fragments (e.g. "Yes." alone) unless flushing or clearly standalone sentence end
      if (candidate.trim().length < minChars && !flush && !/[!?]/.test(ch)) {
        continue;
      }

      emit(candidate);
      cursor = end;
      i = end - 1;
      continue;
    }

    // Soft-break very long clauses at comma/semicolon so first-audio latency stays crisp
    if (i - cursor >= maxChars && (ch === ',' || ch === ';' || ch === ':' || ch === '—')) {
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
    return { sentences, remainder: '' };
  }
  return { sentences, remainder };
}
