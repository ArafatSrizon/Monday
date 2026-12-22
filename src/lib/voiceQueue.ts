import type { LanguagePreference, VoiceGender, VoiceSettings } from '../../shared/types';

export interface VoiceQueueCallbacks {
  getAudioContext: () => AudioContext | null;
  getAnalyser: () => AnalyserNode | null;
  getVoiceSettings: () => VoiceSettings;
  isMutedOrStopped: () => boolean;
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onSpeakingChange: (speaking: boolean) => void;
  onFirstAudio: (latencyMs: number, provider: string, fallbackUsed: boolean) => void;
  onQueueComplete: (stats: VoiceQueueStats) => void;
  onTtsFailure: (message: string, fatal: boolean) => void;
}

export interface VoiceQueueStats {
  turnId: string;
  sentenceCount: number;
  ttsFailures: number;
  ttsFallbackUsed: boolean;
  ttsProvider: string;
  firstAudioMs: number | null;
  cancelled: boolean;
}

type PreparedItem =
  | {
      kind: 'stream';
      reader: ReadableStreamDefaultReader<Uint8Array>;
      firstChunk: Uint8Array;
      firstChunkMs: number;
      provider: string;
      fallbackUsed: boolean;
    }
  | { kind: 'wav'; buffer: AudioBuffer; provider: string; fallbackUsed: boolean }
  | { kind: 'local'; text: string; provider: string; fallbackUsed: boolean }
  | { kind: 'skip' };

interface QueuedSentence {
  index: number;
  text: string;
  dedupKey: string;
  controller: AbortController;
  startedFetch: boolean;
  ready: boolean;
  prepared: PreparedItem | null;
  waiters: Array<() => void>;
}

const PCM_SAMPLE_RATE = 24000;
const BASE_PREFETCH_CONCURRENCY = 1;
const HEALTHY_PREFETCH_CONCURRENCY = 2;
const HEALTHY_STREAK_FOR_PREFETCH_2 = 2;
const DEFAULT_FIRST_CHUNK_TIMEOUT_MS = 3000;
const MIN_FIRST_CHUNK_TIMEOUT_MS = 1000;
const MAX_FIRST_CHUNK_TIMEOUT_MS = 8000;
const NATURAL_INTER_SENTENCE_PAUSE_MS = 110;

function resolveFirstChunkTimeoutMs(vs: VoiceSettings): number {
  const raw = vs.ttsFirstChunkTimeoutMs;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(MIN_FIRST_CHUNK_TIMEOUT_MS, Math.min(MAX_FIRST_CHUNK_TIMEOUT_MS, Math.round(raw)));
  }
  return DEFAULT_FIRST_CHUNK_TIMEOUT_MS;
}

function pickLocalVoice(langPref: LanguagePreference, gender: VoiceGender): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;

  const targetLang = langPref === 'bn-BD' ? 'bn' : 'en';
  const langMatches = voices.filter((v) => v.lang.toLowerCase().startsWith(targetLang));
  const pool = langMatches.length > 0 ? langMatches : voices;

  const femaleHints =
    /female|zira|aria|jenny|samantha|karen|moira|sonia|natasha|libby|google uk english female|tanisha|nabanita/i;
  const maleHints = /male|david|mark|guy|ryan|daniel|george|james|pradeep|bashkar/i;
  const wanted = gender === 'male' ? maleHints : femaleHints;

  return (
    pool.find((v) => wanted.test(v.name) && v.localService) ||
    pool.find((v) => wanted.test(v.name)) ||
    pool.find((v) => v.localService) ||
    pool[0] ||
    null
  );
}

/**
 * Convert raw 16-bit little-endian signed PCM bytes into Float32 samples
 * while carrying over any trailing odd byte across chunk boundaries.
 */
function pcm16ChunkToFloat32(
  chunk: Uint8Array,
  carryByte: Uint8Array | null
): { samples: Float32Array<ArrayBuffer>; carry: Uint8Array | null } {
  let merged = chunk;
  if (carryByte && carryByte.length > 0) {
    merged = new Uint8Array(carryByte.length + chunk.length);
    merged.set(carryByte, 0);
    merged.set(chunk, carryByte.length);
  }
  const evenLen = merged.length - (merged.length % 2);
  const carry = evenLen < merged.length ? merged.slice(evenLen) : null;
  const sampleCount = evenLen / 2;
  const outBuf = new ArrayBuffer(sampleCount * 4);
  const samples = new Float32Array(outBuf);
  const view = new DataView(merged.buffer, merged.byteOffset, evenLen);
  for (let i = 0; i < sampleCount; i += 1) {
    samples[i] = view.getInt16(i * 2, true) / 32768;
  }
  return { samples, carry };
}

class FirstChunkTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Cloud TTS first audio chunk timed out after ${timeoutMs}ms`);
    this.name = 'FirstChunkTimeoutError';
  }
}

export class StreamingSpeechQueue {
  private turnSeq = 0;
  private activeTurnId = '';
  private turnStartMs = 0;
  private items: QueuedSentence[] = [];
  private seenKeys = new Set<string>();
  private playedIndices = new Set<number>();
  private nextPlayIdx = 0;
  private inFlightCount = 0;
  private streamSealed = false;
  private pumpRunning = false;
  private speakingNotified = false;
  private firstAudioRecorded = false;
  private firstAudioMs: number | null = null;
  private ttsFailures = 0;
  private ttsFallbackUsed = false;
  private ttsProvider = 'none';
  private cloudCircuitBypassTurn = false;
  private healthyCloudStreak = 0;
  private prefetchConcurrency = BASE_PREFETCH_CONCURRENCY;

  private activeSources = new Set<AudioBufferSourceNode>();
  private activeGain: GainNode | null = null;
  private localUtteranceActive = false;

  constructor(private readonly cb: VoiceQueueCallbacks) {}

  beginTurn(turnId: string, startTimeMs = Date.now()): number {
    this.cancel();
    this.turnSeq += 1;
    this.activeTurnId = turnId;
    this.turnStartMs = startTimeMs;
    this.items = [];
    this.seenKeys.clear();
    this.playedIndices.clear();
    this.nextPlayIdx = 0;
    this.inFlightCount = 0;
    this.streamSealed = false;
    this.pumpRunning = false;
    this.speakingNotified = false;
    this.firstAudioRecorded = false;
    this.firstAudioMs = null;
    this.ttsFailures = 0;
    this.ttsFallbackUsed = false;
    this.ttsProvider = 'none';
    this.cloudCircuitBypassTurn = false;
    this.prefetchConcurrency =
      this.healthyCloudStreak >= HEALTHY_STREAK_FOR_PREFETCH_2
        ? HEALTHY_PREFETCH_CONCURRENCY
        : BASE_PREFETCH_CONCURRENCY;
    return this.turnSeq;
  }

  getActiveTurnId(): string {
    return this.activeTurnId;
  }

  getPrefetchConcurrency(): number {
    return this.prefetchConcurrency;
  }

  isActive(): boolean {
    return this.speakingNotified || this.pumpRunning || this.items.some((i) => !i.ready || i.index >= this.nextPlayIdx);
  }

  enqueue(seq: number, rawText: string): void {
    if (seq !== this.turnSeq || this.cb.isMutedOrStopped()) return;
    const text = rawText.trim();
    if (!text) return;
    const dedupKey = text.toLowerCase().replace(/\s+/g, ' ');
    if (this.seenKeys.has(dedupKey)) return;
    this.seenKeys.add(dedupKey);

    const item: QueuedSentence = {
      index: this.items.length,
      text,
      dedupKey,
      controller: new AbortController(),
      startedFetch: false,
      ready: false,
      prepared: null,
      waiters: [],
    };
    this.items.push(item);

    this.schedulePrefetch(seq);
    if (!this.pumpRunning) {
      void this.runPlaybackPump(seq);
    }
  }

  sealTurn(seq: number): void {
    if (seq !== this.turnSeq) return;
    this.streamSealed = true;
    if (!this.pumpRunning) {
      void this.runPlaybackPump(seq);
    }
  }

  cancel(): number {
    const t0 = performance.now();
    this.turnSeq += 1;
    for (const item of this.items) {
      try {
        item.controller.abort();
      } catch {
        // ignore
      }
      if (item.prepared && item.prepared.kind === 'stream') {
        item.prepared.reader.cancel().catch(() => {});
      }
      if (!item.ready) {
        item.ready = true;
        item.prepared = { kind: 'skip' };
        for (const resolve of item.waiters) resolve();
        item.waiters = [];
      }
    }
    this.items = [];
    this.inFlightCount = 0;
    this.streamSealed = true;

    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
      }
    }
    this.activeSources.clear();
    if (this.activeGain) {
      try {
        this.activeGain.disconnect();
      } catch {
        // ignore
      }
      this.activeGain = null;
    }

    if (this.localUtteranceActive || (typeof window !== 'undefined' && 'speechSynthesis' in window)) {
      this.localUtteranceActive = false;
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }

    if (this.speakingNotified) {
      this.speakingNotified = false;
      this.cb.onSpeakingChange(false);
    }
    this.pumpRunning = false;
    return Math.max(0, Math.round(performance.now() - t0));
  }

  private onCloudSuccess(): void {
    this.healthyCloudStreak += 1;
    if (this.healthyCloudStreak >= HEALTHY_STREAK_FOR_PREFETCH_2) {
      this.prefetchConcurrency = HEALTHY_PREFETCH_CONCURRENCY;
    }
  }

  private onCloudFailure(tripTurnBypass: boolean): void {
    this.healthyCloudStreak = 0;
    this.prefetchConcurrency = BASE_PREFETCH_CONCURRENCY;
    if (tripTurnBypass) {
      this.cloudCircuitBypassTurn = true;
    }
  }

  private schedulePrefetch(seq: number): void {
    if (seq !== this.turnSeq || this.cb.isMutedOrStopped()) return;
    // Never prefetch speculatively when cloud TTS is bypassed for this turn
    const targetConcurrency = this.cloudCircuitBypassTurn ? 1 : this.prefetchConcurrency;
    while (this.inFlightCount < targetConcurrency) {
      const next = this.items.find((i) => !i.startedFetch && i.index >= this.nextPlayIdx);
      if (!next) break;
      next.startedFetch = true;
      this.inFlightCount += 1;
      void this.prepareSentence(seq, next).finally(() => {
        if (seq === this.turnSeq) {
          this.inFlightCount = Math.max(0, this.inFlightCount - 1);
          this.schedulePrefetch(seq);
        }
      });
    }
  }

  private markPrepared(item: QueuedSentence, prepared: PreparedItem): void {
    // Prevent a late cloud response from replacing an already-committed fallback/skip item
    if (item.ready) {
      if (prepared.kind === 'stream') {
        prepared.reader.cancel().catch(() => {});
      }
      return;
    }
    item.prepared = prepared;
    item.ready = true;
    for (const resolve of item.waiters) resolve();
    item.waiters = [];
  }

  private waitForItem(item: QueuedSentence): Promise<PreparedItem> {
    if (item.ready) return Promise.resolve(item.prepared || { kind: 'skip' });
    return new Promise((resolve) => {
      item.waiters.push(() => resolve(item.prepared || { kind: 'skip' }));
    });
  }

  private async prepareSentence(seq: number, item: QueuedSentence): Promise<void> {
    if (seq !== this.turnSeq || this.cb.isMutedOrStopped()) {
      this.markPrepared(item, { kind: 'skip' });
      return;
    }

    const vs = this.cb.getVoiceSettings();
    const allowLocalFallback = vs.localTtsFallback !== false;
    const firstChunkTimeoutMs = resolveFirstChunkTimeoutMs(vs);

    // Fast path: if cloud TTS already failed/timed out/circuit-opened on this turn, jump straight to local voice
    if (this.cloudCircuitBypassTurn && allowLocalFallback) {
      this.ttsFallbackUsed = true;
      this.markPrepared(item, {
        kind: 'local',
        text: item.text,
        provider: 'browser-speechSynthesis',
        fallbackUsed: true,
      });
      return;
    }

    // Strict first-chunk timeout covering both HTTP headers AND first PCM byte
    let timedOut = false;
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const tReqStart = performance.now();
    const timeoutId = setTimeout(() => {
      timedOut = true;
      try {
        item.controller.abort(new FirstChunkTimeoutError(firstChunkTimeoutMs));
      } catch {
        // ignore
      }
      if (activeReader) {
        activeReader.cancel().catch(() => {});
      }
    }, firstChunkTimeoutMs);

    try {
      const res = await this.cb.apiFetch('/api/tts/stream', {
        method: 'POST',
        body: JSON.stringify({
          text: item.text,
          languagePreference: vs.languagePreference,
          gender: vs.gender || 'female',
        }),
        signal: item.controller.signal,
      });

      if (timedOut || seq !== this.turnSeq || this.cb.isMutedOrStopped()) {
        if (res.body) res.body.cancel().catch(() => {});
        if (timedOut) throw new FirstChunkTimeoutError(firstChunkTimeoutMs);
        this.markPrepared(item, { kind: 'skip' });
        return;
      }
      if (res.status === 204) {
        clearTimeout(timeoutId);
        this.markPrepared(item, { kind: 'skip' });
        return;
      }

      if (res.ok && res.body) {
        const reader = res.body.getReader();
        activeReader = reader;

        // Wait for the first real PCM chunk within the remaining timeout budget
        const firstRead = await reader.read();
        clearTimeout(timeoutId);

        if (timedOut || seq !== this.turnSeq || this.cb.isMutedOrStopped()) {
          reader.cancel().catch(() => {});
          if (timedOut) throw new FirstChunkTimeoutError(firstChunkTimeoutMs);
          this.markPrepared(item, { kind: 'skip' });
          return;
        }
        if (firstRead.done || !firstRead.value || firstRead.value.length === 0) {
          reader.cancel().catch(() => {});
          throw new Error('TTS stream returned empty audio body.');
        }

        const firstChunkHeader = Number(res.headers.get('X-TTS-First-Chunk-Ms') || 0);
        const modelHeader = res.headers.get('X-TTS-Model') || 'gemini-3.8-flash-lite-tts';
        const fallbackHeader = res.headers.get('X-TTS-Fallback') === 'true';
        const measuredMs =
          Number.isFinite(firstChunkHeader) && firstChunkHeader > 0
            ? firstChunkHeader
            : Math.round(performance.now() - tReqStart);

        this.onCloudSuccess();
        if (fallbackHeader) {
          this.ttsFallbackUsed = true;
        }
        this.markPrepared(item, {
          kind: 'stream',
          reader,
          firstChunk: firstRead.value,
          firstChunkMs: measuredMs,
          provider: `${modelHeader}-stream`,
          fallbackUsed: fallbackHeader,
        });
        return;
      }

      clearTimeout(timeoutId);
      const errBody = (await res.json().catch(() => ({}))) as {
        error?: string;
        fallbackRecommended?: boolean;
        circuitOpen?: boolean;
      };
      this.ttsFailures += 1;
      const shouldBypassTurn =
        Boolean(errBody.circuitOpen) ||
        res.status === 429 ||
        res.status === 503 ||
        res.status === 504;
      this.onCloudFailure(shouldBypassTurn);

      if (allowLocalFallback) {
        this.ttsFallbackUsed = true;
        this.markPrepared(item, {
          kind: 'local',
          text: item.text,
          provider: 'browser-speechSynthesis',
          fallbackUsed: true,
        });
        return;
      }
      throw new Error(errBody.error || `Cloud TTS HTTP ${res.status}`);
    } catch (err) {
      clearTimeout(timeoutId);
      if (seq !== this.turnSeq || (item.controller.signal.aborted && !timedOut)) {
        this.markPrepared(item, { kind: 'skip' });
        return;
      }
      const msg = timedOut
        ? `Cloud TTS first chunk timed out after ${firstChunkTimeoutMs}ms`
        : err instanceof Error
        ? err.message
        : 'TTS stream error';
      this.ttsFailures += 1;
      this.onCloudFailure(true);
      if (allowLocalFallback) {
        this.ttsFallbackUsed = true;
        this.markPrepared(item, {
          kind: 'local',
          text: item.text,
          provider: 'browser-speechSynthesis',
          fallbackUsed: true,
        });
        return;
      }
      this.cb.onTtsFailure(msg, true);
      this.markPrepared(item, { kind: 'skip' });
    }
  }

  private notifySpeakingStart(provider: string, fallbackUsed: boolean): void {
    if (!this.speakingNotified) {
      this.speakingNotified = true;
      this.cb.onSpeakingChange(true);
    }
    this.ttsProvider = provider;
    if (!this.firstAudioRecorded) {
      this.firstAudioRecorded = true;
      this.firstAudioMs = Math.max(1, Date.now() - this.turnStartMs);
      this.cb.onFirstAudio(this.firstAudioMs, provider, fallbackUsed);
    }
  }

  private async runPlaybackPump(seq: number): Promise<void> {
    if (this.pumpRunning) return;
    this.pumpRunning = true;

    try {
      while (seq === this.turnSeq) {
        if (this.cb.isMutedOrStopped()) break;
        const item = this.items[this.nextPlayIdx];
        if (!item) {
          if (this.streamSealed) break;
          await new Promise((r) => setTimeout(r, 25));
          continue;
        }

        const prepared = await this.waitForItem(item);
        if (seq !== this.turnSeq || this.cb.isMutedOrStopped()) break;

        // Hard duplicate guard: each sentence index may play at most once
        if (!this.playedIndices.has(item.index)) {
          this.playedIndices.add(item.index);
          if (prepared.kind === 'stream') {
            await this.playPcmStream(seq, prepared.reader, prepared.firstChunk, prepared.provider, prepared.fallbackUsed);
          } else if (prepared.kind === 'wav') {
            await this.playDecodedBuffer(seq, prepared.buffer, prepared.provider, prepared.fallbackUsed);
          } else if (prepared.kind === 'local') {
            await this.playLocalSpeech(seq, prepared.text);
          }
        } else if (prepared.kind === 'stream') {
          prepared.reader.cancel().catch(() => {});
        }

        this.nextPlayIdx += 1;
        this.schedulePrefetch(seq);

        if (seq === this.turnSeq && !this.cb.isMutedOrStopped() && (this.items[this.nextPlayIdx] || !this.streamSealed)) {
          await new Promise((r) => setTimeout(r, NATURAL_INTER_SENTENCE_PAUSE_MS));
        }
      }
    } finally {
      if (seq === this.turnSeq) {
        this.pumpRunning = false;
        if (this.speakingNotified) {
          this.speakingNotified = false;
          this.cb.onSpeakingChange(false);
        }
        this.cb.onQueueComplete({
          turnId: this.activeTurnId,
          sentenceCount: this.items.length,
          ttsFailures: this.ttsFailures,
          ttsFallbackUsed: this.ttsFallbackUsed,
          ttsProvider: this.ttsProvider,
          firstAudioMs: this.firstAudioMs,
          cancelled: false,
        });
      }
    }
  }

  private getOrCreateGain(ctx: AudioContext): GainNode {
    if (!this.activeGain) {
      const gain = ctx.createGain();
      gain.gain.value = Math.max(0, Math.min(1, this.cb.getVoiceSettings().volume));
      const analyser = this.cb.getAnalyser();
      if (analyser) {
        gain.connect(analyser);
      } else {
        gain.connect(ctx.destination);
      }
      this.activeGain = gain;
    } else {
      this.activeGain.gain.value = Math.max(0, Math.min(1, this.cb.getVoiceSettings().volume));
    }
    return this.activeGain;
  }

  private async playPcmStream(
    seq: number,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    firstChunk: Uint8Array,
    provider: string,
    fallbackUsed: boolean
  ): Promise<void> {
    const ctx = this.cb.getAudioContext();
    if (!ctx) {
      reader.cancel().catch(() => {});
      return;
    }
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    const gain = this.getOrCreateGain(ctx);
    const speed = Math.max(0.75, Math.min(1.35, this.cb.getVoiceSettings().speed));

    let carry: Uint8Array | null = null;
    let scheduledEnd = ctx.currentTime + 0.03;
    const endPromises: Array<Promise<void>> = [];

    const scheduleChunk = (value: Uint8Array): void => {
      const { samples, carry: nextCarry } = pcm16ChunkToFloat32(value, carry);
      carry = nextCarry;
      if (samples.length === 0) return;

      const buf = ctx.createBuffer(1, samples.length, PCM_SAMPLE_RATE);
      buf.copyToChannel(samples, 0);

      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = speed;
      src.connect(gain);

      const startAt = Math.max(ctx.currentTime + 0.015, scheduledEnd);
      this.activeSources.add(src);
      this.notifySpeakingStart(provider, fallbackUsed);

      const p = new Promise<void>((resolve) => {
        src.onended = () => {
          this.activeSources.delete(src);
          try {
            src.disconnect();
          } catch {
            // ignore
          }
          resolve();
        };
      });
      endPromises.push(p);
      src.start(startAt);
      scheduledEnd = startAt + buf.duration / speed;
    };

    try {
      if (seq === this.turnSeq && !this.cb.isMutedOrStopped()) {
        scheduleChunk(firstChunk);
      }
      while (seq === this.turnSeq && !this.cb.isMutedOrStopped()) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.length === 0) continue;
        scheduleChunk(value);
      }
      await Promise.all(endPromises);
    } finally {
      try {
        await reader.cancel();
      } catch {
        // already done
      }
    }
  }

  private async playDecodedBuffer(
    seq: number,
    buffer: AudioBuffer,
    provider: string,
    fallbackUsed: boolean
  ): Promise<void> {
    const ctx = this.cb.getAudioContext();
    if (!ctx || seq !== this.turnSeq || this.cb.isMutedOrStopped()) return;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    const gain = this.getOrCreateGain(ctx);
    const speed = Math.max(0.75, Math.min(1.35, this.cb.getVoiceSettings().speed));

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = speed;
    src.connect(gain);
    this.activeSources.add(src);
    this.notifySpeakingStart(provider, fallbackUsed);

    await new Promise<void>((resolve) => {
      src.onended = () => {
        this.activeSources.delete(src);
        try {
          src.disconnect();
        } catch {
          // ignore
        }
        resolve();
      };
      src.start();
    });
  }

  private async playLocalSpeech(seq: number, text: string): Promise<void> {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      this.cb.onTtsFailure('Local speech synthesis is unavailable in this browser.', false);
      return;
    }
    if (seq !== this.turnSeq || this.cb.isMutedOrStopped()) return;

    const vs = this.cb.getVoiceSettings();
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = Math.max(0.75, Math.min(1.35, vs.speed));
    utter.volume = Math.max(0, Math.min(1, vs.volume));
    utter.lang = vs.languagePreference === 'bn-BD' ? 'bn-BD' : 'en-US';
    const picked = pickLocalVoice(vs.languagePreference, vs.gender || 'female');
    if (picked) utter.voice = picked;

    this.localUtteranceActive = true;
    this.notifySpeakingStart('browser-speechSynthesis', true);

    await new Promise<void>((resolve) => {
      utter.onend = () => {
        this.localUtteranceActive = false;
        resolve();
      };
      utter.onerror = (e) => {
        this.localUtteranceActive = false;
        if (e.error !== 'interrupted' && e.error !== 'canceled') {
          this.cb.onTtsFailure(`Local voice fallback failed: ${e.error}`, false);
        }
        resolve();
      };
      window.speechSynthesis.speak(utter);
    });
  }
}
