import type { GoogleGenAI } from '@google/genai';
import type { EmotionContext, LanguagePreference, VoiceGender } from '../shared/types.js';

export interface SpeechSegment {
  text: string;
  language: 'en-US' | 'bn-BD';
}

export interface VoiceSynthesisPlan {
  voice: 'Kore' | 'Charon';
  gender: VoiceGender;
  language: 'en-US' | 'bn-BD';
  languageMode: 'en-US' | 'bn-BD' | 'mixed';
  emotion: EmotionContext;
  style: string;
  segments: SpeechSegment[];
  providerName: string;
}

export interface TtsSynthesisResult {
  audioBase64: string;
  mimeType: string;
  plan: VoiceSynthesisPlan;
}

export interface TtsProvider {
  readonly id: string;
  readonly offlineCapable: boolean;
  synthesize(
    text: string,
    plan: VoiceSynthesisPlan,
    signal?: AbortSignal
  ): Promise<{ audioBase64: string; mimeType: string }>;
  synthesizeStream?(
    text: string,
    plan: VoiceSynthesisPlan,
    signal?: AbortSignal
  ): AsyncGenerator<{ data: Buffer; mimeType: string }, void, unknown>;
}

/**
 * MONDAY's established original feminine voice identity.
 * Uses high-level vocal qualities (soft, warm, calming, soothing, confident,
 * elegant, naturally expressive, composed) without impersonating any individual.
 */
export const MONDAY_VOICE_IDENTITY = {
  baseGeminiVoice: 'Kore' as const,
  label: 'MONDAY Core Voice (Original Feminine Identity)',
  baselineStyle:
    'Warm, soft, calming, soothing, elegant and confident feminine voice with subtle natural warmth, smooth sentence endings, realistic gentle pacing and breaths, never robotic, never rushed, never overly cheerful or theatrical.',
};

export const MONDAY_VOICE_PROFILES: Record<
  VoiceGender,
  { voice: 'Kore' | 'Charon'; label: string; baselineStyle: string }
> = {
  female: {
    voice: 'Kore',
    label: 'MONDAY Core Voice (Female)',
    baselineStyle: MONDAY_VOICE_IDENTITY.baselineStyle,
  },
  male: {
    voice: 'Charon',
    label: 'MONDAY Core Voice (Male)',
    baselineStyle:
      'Calm, warm, reassuring, grounded and confident masculine voice with smooth sentence endings, realistic natural pacing and breaths, articulate and composed, never robotic, never rushed, never overly theatrical.',
  },
};

const EMOTION_DIRECTIONS: Record<EmotionContext, string> = {
  normal: 'Warm, relaxed, composed conversational presence.',
  technical: 'Clear, confident, articulate, unhurried explanatory tone with steady pacing.',
  question: 'Natural gentle curiosity with smooth upward intonation at the end of the question.',
  instruction: 'Direct, calm, reassuring and clearly structured delivery.',
  amused: 'Light, understated natural amusement with a soft smile in the voice—never exaggerated.',
  concerned: 'Gentle, attentive, quiet empathy without melodrama.',
  serious: 'Calm, grounded, measured and controlled delivery.',
  encouraging: 'Sincere, warm, quietly confident reassurance.',
  urgent: 'Clear, firm, steady seriousness—composed and easy to follow.',
};

const BENGALI_CHAR_RE = /[\u0980-\u09FF]/g;
const LATIN_CHAR_RE = /[A-Za-z]/g;

export function detectLanguageProfile(
  text: string,
  preference: LanguagePreference = 'auto'
): {
  primaryLanguage: 'en-US' | 'bn-BD';
  languageMode: 'en-US' | 'bn-BD' | 'mixed';
  segments: SpeechSegment[];
} {
  const cleaned = text.trim();
  const bnCount = (cleaned.match(BENGALI_CHAR_RE) || []).length;
  const enCount = (cleaned.match(LATIN_CHAR_RE) || []).length;
  const total = bnCount + enCount;

  const bnRatio = total > 0 ? bnCount / total : 0;
  let languageMode: 'en-US' | 'bn-BD' | 'mixed' = 'en-US';
  if (preference === 'en-US') {
    languageMode = bnCount > 0 && enCount > 0 ? 'mixed' : 'en-US';
  } else if (preference === 'bn-BD') {
    languageMode = enCount > 0 && bnCount > 0 ? 'mixed' : 'bn-BD';
  } else if (preference === 'mixed' || (bnCount > 0 && enCount > 0 && bnRatio > 0.1 && bnRatio < 0.9)) {
    languageMode = 'mixed';
  } else if (bnRatio >= 0.9) {
    languageMode = 'bn-BD';
  } else {
    languageMode = 'en-US';
  }

  const primaryLanguage: 'en-US' | 'bn-BD' =
    languageMode === 'bn-BD' || (languageMode === 'mixed' && bnRatio >= 0.35) ? 'bn-BD' : 'en-US';

  // Segment text by script runs so code-switched Bangla-English retains natural pronunciation cues
  const segments: SpeechSegment[] = [];
  const tokenRe = /([\u0980-\u09FF][\u0980-\u09FF\s.,!?।;:'"-]*)|([A-Za-z0-9][A-Za-z0-9\s.,!?/'":;-]*)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    const chunk = match[0].trim();
    if (!chunk) continue;
    const lang: 'en-US' | 'bn-BD' = match[1] ? 'bn-BD' : 'en-US';
    if (segments.length > 0 && segments[segments.length - 1].language === lang) {
      segments[segments.length - 1].text += ` ${chunk}`;
    } else {
      segments.push({ text: chunk, language: lang });
    }
  }
  if (segments.length === 0) {
    segments.push({ text: cleaned, language: primaryLanguage });
  }

  return { primaryLanguage, languageMode, segments };
}

export function inferEmotionContext(text: string): EmotionContext {
  const lower = text.toLowerCase();
  if (/\b(emergency|critical|warning|halted|blocked|level 3|security alert|cannot be overridden|immediately|stop now)\b/.test(lower)) {
    return 'urgent';
  }
  if (/\b(permission denied|without approval|boundary|authorization|irreversible|confirm explicitly|privacy|permanent)\b/.test(lower)) {
    return 'serious';
  }
  if (/\b(sorry|unfortunately|failed|error|couldn't|unable to|exhausted|careful|be careful|risk)\b/.test(lower)) {
    return 'concerned';
  }
  if (text.trim().endsWith('?')) {
    return 'question';
  }
  if (/\b(first,|step \d|click |open |select |run |make sure|to do this|here's how)\b/.test(lower)) {
    return 'instruction';
  }
  if (/\b(api|cpu|ram|memory|websocket|token|scrypt|sha-256|architecture|latency|database|encryption|compile|protocol|bandwidth|kernel)\b/.test(lower)) {
    return 'technical';
  }
  if (/\b(you've got this|good call|well done|solid progress|great progress|ready whenever|cleanly|passed|nice work|smoothly)\b/.test(lower)) {
    return 'encouraging';
  }
  if (/\b(ha|haha|suppose|slightly dramatic|ironically|fair point|clever|bold move|not bad)\b/.test(lower)) {
    return 'amused';
  }
  return 'normal';
}

export function buildVoiceSynthesisPlan(
  text: string,
  preference: LanguagePreference = 'auto',
  providerName = 'gemini-3.8-flash-lite-tts',
  gender: VoiceGender = 'female'
): VoiceSynthesisPlan {
  const { primaryLanguage, languageMode, segments } = detectLanguageProfile(text, preference);
  const emotion = inferEmotionContext(text);
  const profile = MONDAY_VOICE_PROFILES[gender] || MONDAY_VOICE_PROFILES.female;

  const languageNote =
    languageMode === 'bn-BD'
      ? 'Speak fluent, natural conversational Bangla with authentic rhythm and gentle intonation.'
      : languageMode === 'mixed'
      ? 'Speak natural code-switched Bangla and English smoothly, preserving accurate English pronunciation for technical terms and names inside Bangla sentences.'
      : 'Speak fluent, natural conversational English with authentic cadence and smooth phrasing.';

  const style = `${profile.baselineStyle} ${EMOTION_DIRECTIONS[emotion]} ${languageNote}`;

  return {
    voice: profile.voice,
    gender,
    language: primaryLanguage,
    languageMode,
    emotion,
    style,
    segments,
    providerName,
  };
}

export class GeminiTtsProvider implements TtsProvider {
  readonly id: string;
  readonly offlineCapable = false;

  constructor(
    private readonly audioAi: GoogleGenAI,
    readonly modelId: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts' = 'gemini-3.8-flash-lite-tts'
  ) {
    this.id = modelId;
  }

  async synthesize(
    text: string,
    plan: VoiceSynthesisPlan,
    signal?: AbortSignal
  ): Promise<{ audioBase64: string; mimeType: string }> {
    const req = this.audioAi.interactions.create(
      {
        model: this.modelId,
        input: [
          {
            type: 'text',
            text,
            annotations: [
              {
                type: 'speech_metadata',
                style: plan.style,
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [
            {
              language: plan.language,
              voice: plan.voice,
            },
          ],
        },
        store: false,
      },
      { ...(signal ? { signal } : {}), maxRetries: 0 }
    );

    const interaction = await req;
    const audio = interaction.output_audio;
    if (!audio?.data) {
      throw new Error('TTS model returned no audio payload.');
    }
    return {
      audioBase64: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
    };
  }

  async *synthesizeStream(
    text: string,
    plan: VoiceSynthesisPlan,
    signal?: AbortSignal
  ): AsyncGenerator<{ data: Buffer; mimeType: string }, void, unknown> {
    const stream = await this.audioAi.interactions.create(
      {
        model: this.modelId,
        input: [
          {
            type: 'text',
            text,
            annotations: [
              {
                type: 'speech_metadata',
                style: plan.style,
              },
            ],
          },
        ],
        response_format: { type: 'audio', mime_type: 'audio/l16', sample_rate: 24000 },
        generation_config: {
          speech_config: [
            {
              language: plan.language,
              voice: plan.voice,
            },
          ],
        },
        stream: true,
        store: false,
      },
      { ...(signal ? { signal } : {}), maxRetries: 0 }
    );

    for await (const event of stream) {
      if (signal?.aborted) break;
      if (event.event_type === 'step.delta' && event.delta.type === 'audio' && event.delta.data) {
        yield {
          data: Buffer.from(event.delta.data, 'base64'),
          mimeType: 'audio/l16;rate=24000',
        };
      }
    }
  }
}

export async function synthesizeWithProvider(
  provider: TtsProvider,
  text: string,
  preference: LanguagePreference = 'auto',
  gender: VoiceGender = 'female',
  signal?: AbortSignal
): Promise<TtsSynthesisResult> {
  const plan = buildVoiceSynthesisPlan(text, preference, provider.id, gender);
  const audio = await provider.synthesize(text, plan, signal);
  return {
    audioBase64: audio.audioBase64,
    mimeType: audio.mimeType,
    plan,
  };
}
