import type { GoogleGenAI } from '@google/genai';
import type {
  EmotionContext,
  LanguagePreference,
  VoiceConsistencyStatus,
  VoiceGender,
} from '../shared/types.js';

export interface SpeechSegment {
  text: string;
  language: 'en-US' | 'bn-BD';
}

export interface VoiceSynthesisPlan {
  voice: 'Kore';
  gender: 'female';
  identityLocked: true;
  voiceConsistency: VoiceConsistencyStatus;
  language: 'en-US' | 'bn-BD';
  languageMode: 'en-US' | 'bn-BD' | 'mixed';
  emotion: EmotionContext;
  style: string;
  segments: SpeechSegment[];
  providerName: string;
  omitLanguageLock: boolean;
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
 * MONDAY's single permanent feminine voice identity — restored to the original
 * pre-change vocal profile (`gemini-3.8-flash-lite-tts` + `Kore`).
 * Never rotates voices, never fails over to a second model, and never substitutes
 * a browser voice. Never clones, imitates, or reproduces any individual person.
 */
export const MONDAY_VOICE_IDENTITY = {
  id: 'monday-original-female',
  permanentGender: 'female' as const,
  baseGeminiVoice: 'Kore' as const,
  lockedModelId: 'gemini-3.8-flash-lite-tts' as const,
  label: 'MONDAY Feminine Voice (Kore + Free Neural Female)',
  baselineStyle:
    'Soft, gentle, warm, velvety, intimate feminine voice—subtly sensual and alluring yet effortlessly composed, calm, and poised. Close-mic natural pacing with realistic soft breaths, unhurried rhythm, silky tapered sentence endings, and a hint of dry playful sarcasm when teasing—never robotic, never loud, never theatrical.',
};

export const MONDAY_VOICE_PROFILES: Record<'female', { voice: 'Kore'; label: string; baselineStyle: string }> = {
  female: {
    voice: MONDAY_VOICE_IDENTITY.baseGeminiVoice,
    label: MONDAY_VOICE_IDENTITY.label,
    baselineStyle: MONDAY_VOICE_IDENTITY.baselineStyle,
  },
};

const EMOTION_DIRECTIONS: Record<EmotionContext, string> = {
  normal: 'Warm, velvety, unhurried intimate conversational presence.',
  technical: 'Clear, poised, silky explanatory tone with steady calm pacing.',
  question: 'Soft, knowing curiosity with a smooth gentle upward curve at the end.',
  instruction: 'Calm, confident, reassuring, effortlessly structured delivery.',
  amused: 'Light, understated amusement with a faint knowing smile in the voice.',
  sarcastic: 'Dry, playful, deadpan-soft sarcasm with a subtle amused sigh—gentle, teasing, and sexy without ever sounding harsh.',
  concerned: 'Soft, attentive, quietly empathetic warmth without melodrama.',
  serious: 'Low, calm, grounded, quietly commanding delivery with measured pauses.',
  encouraging: 'Sincere, soothing, intimate reassurance with quiet confidence.',
  urgent: 'Focused, firm, silky composure—steady and easy to follow.',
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
  } else if (preference === 'mixed' || (bnCount > 0 && enCount > 0 && bnRatio > 0.08 && bnRatio < 0.92)) {
    languageMode = 'mixed';
  } else if (bnRatio >= 0.92) {
    languageMode = 'bn-BD';
  } else {
    languageMode = 'en-US';
  }

  const primaryLanguage: 'en-US' | 'bn-BD' =
    languageMode === 'bn-BD' || (languageMode === 'mixed' && bnRatio >= 0.35) ? 'bn-BD' : 'en-US';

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
  if (
    /\b(emergency|critical|warning|halted|blocked|level 3|security alert|cannot be overridden|immediately|stop now)\b/.test(
      lower
    )
  ) {
    return 'urgent';
  }
  if (
    /\b(permission denied|without approval|boundary|authorization|irreversible|confirm explicitly|privacy|permanent)\b/.test(
      lower
    )
  ) {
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
  if (
    /\b(api|cpu|ram|memory|websocket|token|scrypt|sha-256|architecture|latency|database|encryption|compile|protocol|bandwidth|kernel)\b/.test(
      lower
    )
  ) {
    return 'technical';
  }
  if (
    /\b(you've got this|good call|well done|solid progress|great progress|ready whenever|cleanly|passed|nice work|smoothly)\b/.test(
      lower
    )
  ) {
    return 'encouraging';
  }
  if (/\b(performance|fine,?\s*boss|built to be looked at|at this hour|11 at night|really\?|obviously|sure,?\s*boss|again\?|don't let me stop you|how original|you've just had me)\b/i.test(lower)) {
    return 'sarcastic';
  }
  if (/\b(ha|haha|suppose|slightly dramatic|ironically|fair point|clever|bold move|not bad)\b/.test(lower)) {
    return 'amused';
  }
  return 'normal';
}

/**
 * Return cleaned speech text unchanged for the restored single locked voice
 * (`gemini-3.8-flash-lite-tts` + `Kore`) — no `<breath>` tag injection.
 */
export function prepareTextForExpressiveModel(text: string, _modelId: string): string {
  return text.trim();
}

export function buildVoiceSynthesisPlan(
  text: string,
  preference: LanguagePreference = 'auto',
  _providerName: string = MONDAY_VOICE_IDENTITY.lockedModelId,
  _ignoredGender?: VoiceGender
): VoiceSynthesisPlan {
  const { primaryLanguage, languageMode, segments } = detectLanguageProfile(text, preference);
  const emotion = inferEmotionContext(text);
  const profile = MONDAY_VOICE_PROFILES.female;

  const languageNote =
    languageMode === 'bn-BD'
      ? 'Natural conversational Bangla with fluid rhythm and soft intonation.'
      : languageMode === 'mixed'
      ? 'Fluid Bangla-English code-switching with accurate pronunciation in both languages.'
      : 'Natural conversational English with authentic cadence.';

  const voiceConsistency: VoiceConsistencyStatus = 'primary-starting-point';
  const style = `${profile.baselineStyle} ${EMOTION_DIRECTIONS[emotion]} ${languageNote}`;

  return {
    voice: profile.voice,
    gender: 'female',
    identityLocked: true,
    voiceConsistency,
    language: primaryLanguage,
    languageMode,
    emotion,
    style,
    segments,
    providerName: MONDAY_VOICE_IDENTITY.lockedModelId,
    // Omit rigid single-language lock for mixed Bangla-English so phoneme switching stays fluid
    omitLanguageLock: languageMode === 'mixed',
  };
}

export class GeminiTtsProvider implements TtsProvider {
  readonly id: string;
  readonly offlineCapable = false;

  constructor(
    private readonly audioAi: GoogleGenAI,
    readonly modelId: 'gemini-3.8-flash-lite-tts' = MONDAY_VOICE_IDENTITY.lockedModelId
  ) {
    this.id = modelId;
  }

  private buildSpeechConfig(plan: VoiceSynthesisPlan): Array<{ voice: string; language?: string }> {
    return plan.omitLanguageLock
      ? [{ voice: plan.voice }]
      : [{ language: plan.language, voice: plan.voice }];
  }

  async synthesize(
    text: string,
    plan: VoiceSynthesisPlan,
    signal?: AbortSignal
  ): Promise<{ audioBase64: string; mimeType: string }> {
    const conditionedText = text.trim();
    const req = this.audioAi.interactions.create(
      {
        model: this.modelId,
        input: [
          {
            type: 'text',
            text: conditionedText,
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
          speech_config: this.buildSpeechConfig(plan),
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
    const conditionedText = text.trim();
    const stream = await this.audioAi.interactions.create(
      {
        model: this.modelId,
        input: [
          {
            type: 'text',
            text: conditionedText,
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
          speech_config: this.buildSpeechConfig(plan),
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
  _ignoredGender?: VoiceGender,
  signal?: AbortSignal
): Promise<TtsSynthesisResult> {
  const plan = buildVoiceSynthesisPlan(text, preference, provider.id, 'female');
  const audio = await provider.synthesize(text, plan, signal);
  return {
    audioBase64: audio.audioBase64,
    mimeType: audio.mimeType,
    plan,
  };
}
