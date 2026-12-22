export interface AudioDeviceOption {
  deviceId: string;
  label: string;
}

export interface AudioDeviceLists {
  microphones: AudioDeviceOption[];
  speakers: AudioDeviceOption[];
  sinkSelectionSupported: boolean;
}

export async function listAudioDevices(): Promise<AudioDeviceLists> {
  const sinkSelectionSupported =
    typeof HTMLMediaElement !== 'undefined' &&
    typeof (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId === 'function';

  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return { microphones: [], speakers: [], sinkSelectionSupported };
  }

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const microphones: AudioDeviceOption[] = [];
    const speakers: AudioDeviceOption[] = [];

    let micIdx = 1;
    let spkIdx = 1;
    for (const d of devices) {
      if (d.kind === 'audioinput') {
        microphones.push({
          deviceId: d.deviceId,
          label: d.label || `Microphone ${micIdx++}`,
        });
      } else if (d.kind === 'audiooutput') {
        speakers.push({
          deviceId: d.deviceId,
          label: d.label || `Speaker ${spkIdx++}`,
        });
      }
    }

    return { microphones, speakers, sinkSelectionSupported };
  } catch {
    return { microphones: [], speakers: [], sinkSelectionSupported };
  }
}

type WakeRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((e: {
    resultIndex?: number;
    results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
  }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};

export interface LocalWakeWordOptions {
  language?: string;
  cooldownMs?: number;
  shouldPause: () => boolean;
  onWake: (matchedText: string, inlineCommand: string) => void;
  onStatus?: (status: 'active' | 'paused' | 'unavailable' | 'denied') => void;
}

// Conservative phonetic/typo set matched ONLY locally inside the browser SpeechRecognition buffer.
// No audio or transcripts are ever streamed to the MONDAY host or Gemini while waiting for wake-word.
const WAKE_WORD_REGEX = /\b(?:hey\s+monday|ok\s+monday|okay\s+monday|monday|manday|munday|mon\s+day)\b[,\s:.!?-]*/i;

export function extractWakeInlineCommand(transcript: string): string {
  const match = WAKE_WORD_REGEX.exec(transcript);
  if (!match) return '';
  const after = transcript.slice(match.index + match[0].length).trim();
  // Strip tiny filler words only if followed by nothing else
  if (/^(?:yes|yeah|hi|hello|hey|please|boss|uh|um)[.!?]*$/i.test(after)) {
    return '';
  }
  return after.length >= 3 ? after : '';
}

export interface LocalWakeWordController {
  start: () => void;
  stop: () => void;
}

export function isLocalWakeWordSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

/**
 * Privacy-first local wake-word ("MONDAY") listener using the browser's on-device/browser
 * SpeechRecognition engine with fast cooldown debounce, inline command capture, pause gates
 * during speaking/listening, and zero streaming to the MONDAY backend or Gemini API.
 */
export function createLocalWakeWordController(options: LocalWakeWordOptions): LocalWakeWordController {
  const cooldownMs = options.cooldownMs ?? 1100;
  let running = false;
  let lastTriggerAt = 0;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let recognition: WakeRecognitionLike | null = null;
  let pendingInlineTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingWakeText = '';

  const getCtor = (): (new () => WakeRecognitionLike) | null => {
    if (typeof window === 'undefined') return null;
    const w = window as unknown as {
      SpeechRecognition?: new () => WakeRecognitionLike;
      webkitSpeechRecognition?: new () => WakeRecognitionLike;
    };
    return w.SpeechRecognition || w.webkitSpeechRecognition || null;
  };

  const clearTimers = () => {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (pendingInlineTimer) {
      clearTimeout(pendingInlineTimer);
      pendingInlineTimer = null;
    }
  };

  const scheduleRestart = (delayMs: number) => {
    if (restartTimer) clearTimeout(restartTimer);
    if (!running) return;
    restartTimer = setTimeout(() => {
      if (running) launch();
    }, delayMs);
  };

  const stopInstance = () => {
    if (recognition) {
      const rec = recognition;
      recognition = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // ignore abort errors
      }
    }
  };

  const fireWake = (fullText: string) => {
    const now = Date.now();
    if (now - lastTriggerAt < cooldownMs) return;
    lastTriggerAt = now;
    pendingWakeText = '';
    if (pendingInlineTimer) {
      clearTimeout(pendingInlineTimer);
      pendingInlineTimer = null;
    }
    const inlineCommand = extractWakeInlineCommand(fullText);
    stopInstance();
    options.onWake(fullText, inlineCommand);
    scheduleRestart(inlineCommand ? 1400 : 900);
  };

  const launch = () => {
    if (!running) return;
    if (options.shouldPause()) {
      options.onStatus?.('paused');
      scheduleRestart(350);
      return;
    }

    const Ctor = getCtor();
    if (!Ctor) {
      options.onStatus?.('unavailable');
      running = false;
      return;
    }

    stopInstance();
    const rec = new Ctor();
    rec.lang = options.language || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    recognition = rec;

    rec.onresult = (event) => {
      if (!running || options.shouldPause()) return;
      const now = Date.now();
      if (now - lastTriggerAt < cooldownMs) return;

      const startIdx = typeof event.resultIndex === 'number' ? event.resultIndex : 0;
      for (let i = startIdx; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = (res?.[0]?.transcript || '').trim();
        if (!transcript) continue;
        if (WAKE_WORD_REGEX.test(transcript)) {
          const inline = extractWakeInlineCommand(transcript);
          if (res.isFinal) {
            fireWake(transcript);
            return;
          }
          // Wait briefly on interim results so "Monday check my emails" captures the full command
          // while saying just "Monday" still triggers almost instantly (~420ms).
          pendingWakeText = transcript;
          if (pendingInlineTimer) clearTimeout(pendingInlineTimer);
          pendingInlineTimer = setTimeout(() => {
            if (running && pendingWakeText && !options.shouldPause()) {
              fireWake(pendingWakeText);
            }
          }, inline ? 650 : 420);
          return;
        }
      }
    };

    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        options.onStatus?.('denied');
        running = false;
        stopInstance();
        return;
      }
      if (e.error === 'no-speech' || e.error === 'aborted') {
        return;
      }
      scheduleRestart(900);
    };

    rec.onend = () => {
      if (recognition === rec) {
        recognition = null;
      }
      if (running) {
        scheduleRestart(250);
      }
    };

    try {
      rec.start();
      options.onStatus?.('active');
    } catch {
      scheduleRestart(700);
    }
  };

  return {
    start() {
      if (running) return;
      running = true;
      launch();
    },
    stop() {
      running = false;
      pendingWakeText = '';
      clearTimers();
      stopInstance();
    },
  };
}

