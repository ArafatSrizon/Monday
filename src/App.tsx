import { useCallback, useEffect, useRef, useState } from 'react';
import { OctagonX, Send } from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  ActivityLogEntry,
  AudioMetrics,
  AuthSessionInfo,
  AuthStatusResponse,
  BriefingReport,
  ChatMessage,
  EpistemicStatus,
  FreeSearchResponse,
  MemoryItem,
  MondayAppState,
  MondayConfig,
  PairedDevice,
  PairingCode,
  PendingApproval,
  PermissionSettings,
  PipelineHealthSnapshot,
  ResearchProgress,
  SystemTelemetry,
  VoiceSettings,
  WorkspaceFileInfo,
  WsEvent,
  YouTubeSearchResponse,
  YouTubeVideoItem,
  GmailVoiceCommand,
  SocialVoiceCommand,
} from '../shared/types';
import { MondayCore, type CoreMode, type CoreStatus } from './components/MondayCore';
import { AudioMeterBar } from './components/AudioMeterBar';
import { ResearchAgentCard } from './components/ResearchAgentCard';
import { BriefingReportHUD } from './components/BriefingReportHUD';
import { MediaHudDock } from './components/MediaHudDock';
import { DesktopPanels, type DrawerTab } from './components/DesktopPanels';
import { MobileCompanion } from './components/MobileCompanion';
import { EmergencyStopBanner } from './components/EmergencyStopBanner';
import { AuthGate } from './components/AuthGate';
import { GmailPanel } from './components/GmailPanel';
import { SocialHubPanel } from './components/SocialHubPanel';
import {
  clearGmailAccessToken,
  gmailGoogleSignIn,
  gmailSignOut,
  initGmailAuth,
} from './lib/gmailAuth';
import {
  createAnalyzerBuffers,
  EMPTY_AUDIO_METRICS,
  resetAudioMetrics,
  sampleAnalyserMetrics,
  type AudioAnalyzerBuffers,
} from './lib/audioAnalyzer';
import { createLocalWakeWordController } from './lib/localWakeWord';
import { StreamingSpeechQueue } from './lib/voiceQueue';
import { drainCompleteSentences } from '../shared/sentenceSplit';
import { playAckChime, playPresentChime, playResearchDoneChime } from './lib/hudChimes';
import { routeLocalCommand } from './lib/commandRouter';

const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  speed: 0.96,
  volume: 0.92,
  languagePreference: 'auto',
  gender: 'female',
  wakeWordEnabled: true,
  allowInterrupt: true,
  listeningMode: 'wake-word',
  preferredMicId: '',
  preferredSpeakerId: '',
  localTtsFallback: true,
  voiceEngineMode: 'auto',
  lockedLocalVoiceURI: '',
  chimesEnabled: true,
  endpointSilenceMs: 900,
  ttsFirstChunkTimeoutMs: 3000,
};

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};

const EMPTY_STATE: MondayAppState = {
  config: {
    ownerName: 'Srizon',
    voice: 'Kore',
    ttsEnabled: true,
    autoSpeak: true,
    personalityNote: '',
  },
  messages: [],
  memories: [],
  reports: [],
  activeReportId: null,
  permissions: {
    computerControlEnabled: true,
    internetAccessEnabled: true,
    microphoneEnabled: true,
    allowRoutineFileWrites: true,
    requireUiForLevel2: true,
    folders: [],
  },
  approvals: [],
  logs: [],
  devices: [],
  pairingCode: null,
  emergencyStopped: false,
  emergencyReason: null,
  telemetry: {
    hostname: 'host',
    platform: 'linux',
    arch: 'x64',
    cpuModel: '',
    cpuCores: 1,
    cpuLoadPct: 0,
    memUsedGB: 0,
    memTotalGB: 0,
    memPct: 0,
    uptimeSeconds: 0,
    nodeVersion: '',
    workspaceFiles: 0,
    timestamp: new Date().toISOString(),
  },
  research: {
    active: false,
    topic: '',
    phase: 'IDLE',
    elapsedSec: 0,
    blocksReady: 0,
    totalBlocks: 12,
    sourcesFound: 0,
    progressPct: 0,
  },
  workspaceFiles: [],
};

export default function App() {
  const [state, setState] = useState<MondayAppState>(EMPTY_STATE);
  const [loaded, setLoaded] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [activeTab, setActiveTab] = useState<DrawerTab>(null);
  const [isSending, setIsSending] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [muted, setMuted] = useState(false);
  const [coreEngaged, setCoreEngaged] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [peakLevel, setPeakLevel] = useState(0);
  const [caption, setCaption] = useState('');
  const [captionSpeaker, setCaptionSpeaker] = useState<'owner' | 'monday' | 'system'>('monday');
  const [quickPromptOpen, setQuickPromptOpen] = useState(false);
  const [quickPrompt, setQuickPrompt] = useState('');
  const [mobileMode, setMobileMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('mode') === 'mobile';
  });
  const [pairedDeviceName, setPairedDeviceName] = useState<string | null>(null);
  // Session token is held strictly in JS memory — never localStorage or sessionStorage.
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [authSession, setAuthSession] = useState<AuthSessionInfo | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [usingEnvPasscode, setUsingEnvPasscode] = useState(false);
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const [pendingReplayText, setPendingReplayText] = useState<string | null>(null);
  const [gmailOpen, setGmailOpen] = useState(false);
  const [gmailUser, setGmailUser] = useState<User | null>(null);
  const [gmailToken, setGmailToken] = useState<string | null>(null);
  const [gmailSigningIn, setGmailSigningIn] = useState(false);
  const [gmailAuthNotice, setGmailAuthNotice] = useState<string | null>(null);
  const [authGateNotice, setAuthGateNotice] = useState<string | null>(null);
  const [coreFlashStatus, setCoreFlashStatus] = useState<'interrupted' | 'error' | null>(null);
  const [wakeWordStatus, setWakeWordStatus] = useState<'off' | 'active' | 'paused' | 'unavailable' | 'denied'>('off');
  const [youtubeState, setYoutubeState] = useState<{
    query: string;
    videos: YouTubeVideoItem[];
    activeIndex: number;
    searchUrl: string;
  } | null>(null);
  const [searchState, setSearchState] = useState<FreeSearchResponse | null>(null);
  const [pendingReportId, setPendingReportId] = useState<string | null>(null);
  const [socialOpen, setSocialOpen] = useState(false);
  const [gmailVoiceCmd, setGmailVoiceCmd] = useState<GmailVoiceCommand | null>(null);
  const [socialVoiceCmd, setSocialVoiceCmd] = useState<SocialVoiceCommand | null>(null);
  const voiceCmdSeqRef = useRef(0);

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const outputSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputBuffersRef = useRef<AudioAnalyzerBuffers | null>(null);
  const audioMetricsRef = useRef<AudioMetrics>({ ...EMPTY_AUDIO_METRICS });
  const spectrumBinsRef = useRef<Float32Array | null>(new Float32Array(72));
  const micStreamRef = useRef<MediaStream | null>(null);
  const micRafRef = useRef<number>(0);
  const speakAnimRef = useRef<number>(0);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mutedRef = useRef(muted);
  const stopFlagRef = useRef(false);
  const ttsEnabledRef = useRef(true);
  const isSpeakingRef = useRef(false);
  const isListeningRef = useRef(false);
  const voiceSettingsRef = useRef<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  const toggleMicRef = useRef<() => void>(() => {});
  const refreshAuthStatusRef = useRef<() => void>(() => {});
  const speechSeqRef = useRef(0);
  const latestTranscriptRef = useRef('');
  const submittedTurnRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const authTokenRef = useRef<string | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);
  const activeTurnIdRef = useRef<string | null>(null);
  const streamMsgIdRef = useRef<string | null>(null);
  const speechQueueRef = useRef<StreamingSpeechQueue | null>(null);
  const sttEndMsRef = useRef<number | null>(null);
  const sttDurationMsRef = useRef<number | null>(null);
  const turnStartMsRef = useRef<number>(0);
  const vadTimerRef = useRef<number>(0);
  const lastVoiceActiveMsRef = useRef<number>(0);
  const heardSpeechRef = useRef<boolean>(false);
  const apiFetchRef = useRef<(input: string, init?: RequestInit) => Promise<Response>>(
    () => Promise.reject(new Error('apiFetch not ready'))
  );
  const showErrorRef = useRef<(msg: string) => void>(() => {});

  useEffect(() => {
    authTokenRef.current = sessionToken;
  }, [sessionToken]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    stopFlagRef.current = state.emergencyStopped;
  }, [state.emergencyStopped]);

  useEffect(() => {
    ttsEnabledRef.current = state.config.ttsEnabled;
  }, [state.config.ttsEnabled]);

  useEffect(() => {
    isSpeakingRef.current = isSpeaking;
  }, [isSpeaking]);

  useEffect(() => {
    isListeningRef.current = isListening;
  }, [isListening]);

  useEffect(() => {
    voiceSettingsRef.current = {
      ...DEFAULT_VOICE_SETTINGS,
      ...(state.config.voiceSettings || {}),
    };
    const el = audioElRef.current;
    if (el) {
      el.volume = Math.max(0, Math.min(1, voiceSettingsRef.current.volume));
      el.playbackRate = Math.max(0.75, Math.min(1.35, voiceSettingsRef.current.speed));
      const setSinkIdFn = (el as { setSinkId?: (id: string) => Promise<void> }).setSinkId;
      if (typeof setSinkIdFn === 'function' && voiceSettingsRef.current.preferredSpeakerId) {
        void setSinkIdFn.call(el, voiceSettingsRef.current.preferredSpeakerId).catch(() => {});
      }
    }
  }, [state.config.voiceSettings]);

  const flashCoreState = useCallback((status: 'interrupted' | 'error', durationMs = 1100) => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    setCoreFlashStatus(status);
    flashTimerRef.current = setTimeout(() => {
      setCoreFlashStatus((prev) => (prev === status ? null : prev));
    }, durationMs);
  }, []);

  const unlockAudio = useCallback(() => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!audioCtxRef.current) {
          audioCtxRef.current = new AudioCtx();
        }
        if (audioCtxRef.current.state === 'suspended') {
          void audioCtxRef.current.resume().catch(() => {});
        }
      }
    } catch {
      // Ignore AudioContext unlock errors on restricted environments
    }
  }, []);

  const showError = useCallback((msg: string) => {
    console.error('[MONDAY Voice Error]', msg);
    flashCoreState('error', 1800);
    setErrorToast(msg);
    setTimeout(() => {
      setErrorToast((prev) => (prev === msg ? null : prev));
    }, 6500);
  }, [flashCoreState]);

  const ensureOutputAnalyser = useCallback((): AnalyserNode | null => {
    const ctx = audioCtxRef.current;
    if (!ctx) return null;
    if (!outputAnalyserRef.current) {
      try {
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.72;
        analyser.connect(ctx.destination);
        outputAnalyserRef.current = analyser;
        outputBuffersRef.current = createAnalyzerBuffers(analyser, 72);
      } catch {
        return null;
      }
    }
    return outputAnalyserRef.current;
  }, []);

  const reportClientTiming = useCallback((payload: {
    turnId: string;
    sttMs?: number | null;
    firstAudioMs?: number | null;
    totalMs?: number | null;
    interruptMs?: number | null;
    ttsProvider?: string;
    ttsFallbackUsed?: boolean;
    ttsFailures?: number;
    sentenceCount?: number;
    cancelled?: boolean;
  }) => {
    void apiFetchRef.current('/api/metrics/pipeline', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).catch(() => {});
  }, []);

  const stopSpeech = useCallback((markInterrupted = false) => {
    const t0 = performance.now();
    const wasSpeaking = isSpeakingRef.current || Boolean(speechQueueRef.current?.isActive());
    const wasStreaming = Boolean(chatAbortRef.current);
    const interruptedTurnId = activeTurnIdRef.current || speechQueueRef.current?.getActiveTurnId() || '';
    speechSeqRef.current += 1;

    if (chatAbortRef.current) {
      try {
        chatAbortRef.current.abort();
      } catch {
        // already aborted
      }
      chatAbortRef.current = null;
      setIsSending(false);
    }

    const qCancelMs = speechQueueRef.current ? speechQueueRef.current.cancel() : 0;

    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.currentTime = 0;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (speakAnimRef.current) {
      cancelAnimationFrame(speakAnimRef.current);
      speakAnimRef.current = 0;
    }
    resetAudioMetrics(audioMetricsRef.current, spectrumBinsRef.current);
    setIsSpeaking(false);
    setAudioLevel(0);

    if (markInterrupted && (wasSpeaking || wasStreaming)) {
      const interruptMs = Math.max(qCancelMs, Math.round(performance.now() - t0));
      flashCoreState('interrupted', 900);
      if (interruptedTurnId) {
        reportClientTiming({
          turnId: interruptedTurnId,
          interruptMs,
          cancelled: true,
        });
      }
    }
  }, [flashCoreState, reportClientTiming]);

  const cleanupMicStream = useCallback(() => {
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (micRafRef.current) {
      cancelAnimationFrame(micRafRef.current);
      micRafRef.current = 0;
    }
    resetAudioMetrics(audioMetricsRef.current, spectrumBinsRef.current);
    setIsListening(false);
    setAudioLevel(0);
  }, []);

  const stopMic = useCallback(() => {
    if (recognitionRef.current) {
      const rec = recognitionRef.current;
      try {
        rec.stop();
      } catch {
        // already stopped
      }
      // Keep onend handler alive so any recognized interim transcript still delivers
    } else {
      cleanupMicStream();
    }
  }, [cleanupMicStream]);

  const clearAuthSession = useCallback(
    (noticeMsg?: string) => {
      stopSpeech();
      stopMic();
      const oldWs = wsRef.current;
      wsRef.current = null;
      oldWs?.close();
      authTokenRef.current = null;
      clearGmailAccessToken();
      setGmailToken(null);
      setGmailUser(null);
      setGmailOpen(false);
      setSessionToken(null);
      setAuthSession(null);
      setPairedDeviceName(null);
      setWsConnected(false);
      setLoaded(false);
      setActiveTab(null);
      setAuthGateNotice(noticeMsg || null);
      refreshAuthStatusRef.current();
    },
    [stopMic, stopSpeech]
  );

  // Listen to Firebase Auth state for Gmail (in-memory token only)
  useEffect(() => {
    const unsubscribe = initGmailAuth(
      (signedInUser, accessToken) => {
        setGmailUser(signedInUser);
        setGmailToken(accessToken);
        setGmailAuthNotice(null);
      },
      () => {
        setGmailUser(null);
        setGmailToken(null);
      }
    );
    return unsubscribe;
  }, []);

  const handleGmailSignIn = useCallback(async () => {
    setGmailSigningIn(true);
    setGmailAuthNotice(null);
    try {
      const result = await gmailGoogleSignIn();
      setGmailUser(result.user);
      setGmailToken(result.accessToken);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      setGmailAuthNotice(
        msg.includes('popup') || msg.includes('closed')
          ? 'Sign-in was cancelled or blocked. Please allow pop-ups and try again.'
          : msg || 'Google sign-in failed. Please try again.'
      );
    } finally {
      setGmailSigningIn(false);
    }
  }, []);

  const handleGmailSignOut = useCallback(async () => {
    try {
      await gmailSignOut();
    } catch {
      clearGmailAccessToken();
    }
    setGmailUser(null);
    setGmailToken(null);
    setGmailAuthNotice(null);
  }, []);

  const handleGmailTokenExpired = useCallback((message: string) => {
    clearGmailAccessToken();
    setGmailToken(null);
    setGmailAuthNotice(message);
  }, []);

  const apiFetch = useCallback(
    async (input: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (authTokenRef.current) {
        headers.set('Authorization', `Bearer ${authTokenRef.current}`);
      }
      if (init.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      const res = await fetch(input, { ...init, headers });
      if (res.status === 401 && authTokenRef.current) {
        clearAuthSession('Session expired or revoked. Please sign in again.');
      }
      return res;
    },
    [clearAuthSession]
  );

  useEffect(() => {
    apiFetchRef.current = apiFetch;
  }, [apiFetch]);

  useEffect(() => {
    showErrorRef.current = showError;
  }, [showError]);

  const startOutputMeter = useCallback(() => {
    if (speakAnimRef.current) cancelAnimationFrame(speakAnimRef.current);
    const loop = () => {
      if (!isSpeakingRef.current || stopFlagRef.current) {
        speakAnimRef.current = 0;
        return;
      }
      const analyser = outputAnalyserRef.current;
      const buffers = outputBuffersRef.current;
      if (analyser && buffers) {
        const metrics = sampleAnalyserMetrics(analyser, buffers, audioMetricsRef.current, 1.85);
        spectrumBinsRef.current = buffers.spectrumBins;
        setAudioLevel(metrics.rms);
        setPeakLevel((prev) => Math.max(prev * 0.992, metrics.peak));
      }
      speakAnimRef.current = requestAnimationFrame(loop);
    };
    speakAnimRef.current = requestAnimationFrame(loop);
  }, []);

  // Initialize persistent concurrent sentence-level streaming TTS queue once
  useEffect(() => {
    const queue = new StreamingSpeechQueue({
      getAudioContext: () => audioCtxRef.current,
      getAnalyser: () => ensureOutputAnalyser(),
      getVoiceSettings: () => voiceSettingsRef.current,
      isMutedOrStopped: () => mutedRef.current || stopFlagRef.current || !ttsEnabledRef.current,
      apiFetch: (input, init) => apiFetchRef.current(input, init),
      onSpeakingChange: (speaking) => {
        isSpeakingRef.current = speaking;
        setIsSpeaking(speaking);
        if (speaking) {
          startOutputMeter();
        } else {
          if (speakAnimRef.current) {
            cancelAnimationFrame(speakAnimRef.current);
            speakAnimRef.current = 0;
          }
          resetAudioMetrics(audioMetricsRef.current, spectrumBinsRef.current);
          setAudioLevel(0);
        }
      },
      onFirstAudio: (latencyMs, provider, fallbackUsed) => {
        const turnId = activeTurnIdRef.current;
        console.log(`[MONDAY Pipeline] firstAudio=${latencyMs}ms provider=${provider} fallback=${fallbackUsed}`);
        if (turnId) {
          reportClientTiming({
            turnId,
            firstAudioMs: latencyMs,
            ttsProvider: provider,
            ttsFallbackUsed: fallbackUsed,
          });
        }
      },
      onQueueComplete: (stats) => {
        const totalMs = turnStartMsRef.current > 0 ? Date.now() - turnStartMsRef.current : null;
        if (stats.turnId) {
          reportClientTiming({
            turnId: stats.turnId,
            sttMs: sttDurationMsRef.current,
            firstAudioMs: stats.firstAudioMs,
            totalMs,
            ttsProvider: stats.ttsProvider,
            ttsFallbackUsed: stats.ttsFallbackUsed,
            ttsFailures: stats.ttsFailures,
            sentenceCount: stats.sentenceCount,
            cancelled: stats.cancelled,
          });
        }
        sttDurationMsRef.current = null;
      },
      onTtsFailure: (message, fatal) => {
        if (fatal) {
          showErrorRef.current(message);
        } else {
          console.warn('[MONDAY Voice Notice]', message);
          setErrorToast(message);
          setTimeout(() => {
            setErrorToast((prev) => (prev === message ? null : prev));
          }, 6500);
        }
      },
    });
    speechQueueRef.current = queue;
    return () => {
      queue.cancel();
      speechQueueRef.current = null;
    };
  }, [ensureOutputAnalyser, reportClientTiming, startOutputMeter]);

  // Natural spoken response using the concurrent sentence-level streaming PCM TTS queue
  const speakText = useCallback(
    async (text: string) => {
      if (!text || mutedRef.current || stopFlagRef.current || !ttsEnabledRef.current) {
        return;
      }
      unlockAudio();
      stopSpeech();
      setPendingReplayText(null);
      setCoreEngaged(true);
      setCaption(text);
      setCaptionSpeaker('monday');

      const queue = speechQueueRef.current;
      if (!queue) return;

      const replayTurnId = `replay_${Date.now().toString(36)}`;
      activeTurnIdRef.current = replayTurnId;
      turnStartMsRef.current = Date.now();
      const qSeq = queue.beginTurn(replayTurnId, turnStartMsRef.current);

      const { sentences } = drainCompleteSentences(text, { flush: true, minChars: 48, maxChars: 340 });
      if (sentences.length === 0) {
        queue.enqueue(qSeq, text);
      } else {
        for (const s of sentences) {
          queue.enqueue(qSeq, s);
        }
      }
      queue.sealTurn(qSeq);
    },
    [stopSpeech, unlockAudio]
  );

  // Check host auth status on boot and automatically open a direct owner session when passcode login is disabled
  const refreshAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status');
      const data = (await res.json()) as AuthStatusResponse;
      setNeedsBootstrap(Boolean(data.needsBootstrap));
      setUsingEnvPasscode(Boolean(data.usingEnvPasscode));

      const isMobileQuery =
        typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).get('mode') === 'mobile';
      if (!isMobileQuery && !data.needsBootstrap && !data.usingEnvPasscode && !authTokenRef.current) {
        const openRes = await fetch('/api/auth/open', { method: 'POST' });
        if (openRes.ok) {
          const openData = (await openRes.json()) as { token?: string; session?: AuthSessionInfo };
          if (openData.token && openData.session) {
            authTokenRef.current = openData.token;
            setAuthGateNotice(null);
            setSessionToken(openData.token);
            setAuthSession(openData.session);
          }
        }
      }
    } catch {
      // Allow retry if host is still booting
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    refreshAuthStatusRef.current = () => {
      void refreshAuthStatus();
    };
  }, [refreshAuthStatus]);

  useEffect(() => {
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  // Authenticated state hydration + first-frame authenticated WebSocket sync
  useEffect(() => {
    if (!sessionToken) {
      setWsConnected(false);
      return;
    }

    let active = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let backoff = 1000;

    const applyEvent = (evt: WsEvent) => {
      switch (evt.type) {
        case 'auth:ok': {
          const ses = evt.payload as AuthSessionInfo;
          setAuthSession(ses);
          setWsConnected(true);
          break;
        }
        case 'auth:error':
        case 'auth:revoked': {
          const reason = typeof evt.payload === 'string' ? evt.payload : 'Session expired or revoked.';
          clearAuthSession(reason);
          break;
        }
        case 'state:init': {
          const init = evt.payload as MondayAppState;
          setState(init);
          setLoaded(true);
          if (init.messages.length > 0) {
            const last = init.messages[init.messages.length - 1];
            setCaption(last.content);
            setCaptionSpeaker(last.role === 'user' ? 'owner' : 'monday');
          }
          break;
        }
        case 'message:added': {
          const msg = evt.payload as ChatMessage;
          setState((prev) => {
            if (prev.messages.some((m) => m.id === msg.id)) return prev;
            const streamingId = msg.role === 'assistant' ? streamMsgIdRef.current : null;
            if (streamingId) {
              streamMsgIdRef.current = null;
              const filtered = prev.messages.filter((m) => m.id !== streamingId);
              return { ...prev, messages: [...filtered, msg].slice(-120) };
            }
            return { ...prev, messages: [...prev.messages, msg].slice(-120) };
          });
          setCaption(msg.content);
          setCaptionSpeaker(msg.role === 'user' ? 'owner' : 'monday');
          if (msg.role === 'assistant' && typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
            new Notification('MONDAY', { body: msg.content.slice(0, 120) });
          }
          break;
        }
        case 'memory:updated':
          setState((prev) => ({ ...prev, memories: evt.payload as MemoryItem[] }));
          break;
        case 'report:added': {
          const rep = evt.payload as BriefingReport;
          setState((prev) => {
            if (prev.reports.some((r) => r.id === rep.id)) return prev;
            return { ...prev, reports: [rep, ...prev.reports] };
          });
          break;
        }
        case 'report:active':
          setState((prev) => ({ ...prev, activeReportId: evt.payload as string | null }));
          break;
        case 'research:progress':
          setState((prev) => ({ ...prev, research: evt.payload as ResearchProgress }));
          break;
        case 'research:done': {
          const done = evt.payload as BriefingReport;
          setCaption(`Research complete: ${done.headline} — ${done.blocks.length} blocks, ${done.sources.length} sources.`);
          setCaptionSpeaker('monday');
          break;
        }
        case 'approval:created': {
          const apr = evt.payload as PendingApproval;
          setState((prev) => {
            if (prev.approvals.some((a) => a.id === apr.id)) return prev;
            return { ...prev, approvals: [apr, ...prev.approvals] };
          });
          break;
        }
        case 'approval:updated': {
          const apr = evt.payload as PendingApproval;
          setState((prev) => ({
            ...prev,
            approvals: prev.approvals.map((a) => (a.id === apr.id ? apr : a)),
          }));
          break;
        }
        case 'log:appended': {
          const entry = evt.payload as ActivityLogEntry;
          setState((prev) => {
            if (prev.logs.some((l) => l.id === entry.id)) return prev;
            return { ...prev, logs: [entry, ...prev.logs].slice(0, 200) };
          });
          break;
        }
        case 'permissions:updated':
          setState((prev) => ({ ...prev, permissions: evt.payload as PermissionSettings }));
          break;
        case 'config:updated':
          setState((prev) => ({ ...prev, config: evt.payload as MondayConfig }));
          break;
        case 'device:updated':
          setState((prev) => ({ ...prev, devices: evt.payload as PairedDevice[] }));
          break;
        case 'pairing:created':
          setState((prev) => ({ ...prev, pairingCode: evt.payload as PairingCode | null }));
          break;
        case 'emergency:state': {
          const em = evt.payload as { emergencyStopped: boolean; emergencyReason: string | null };
          setState((prev) => ({
            ...prev,
            emergencyStopped: em.emergencyStopped,
            emergencyReason: em.emergencyReason,
          }));
          if (em.emergencyStopped) {
            stopSpeech();
            stopMic();
            setCaption('Emergency stop activated. All speech and automation halted.');
            setCaptionSpeaker('system');
          }
          break;
        }
        case 'telemetry:update':
          setState((prev) => ({ ...prev, telemetry: evt.payload as SystemTelemetry }));
          break;
        case 'files:updated':
          setState((prev) => ({ ...prev, workspaceFiles: evt.payload as WorkspaceFileInfo[] }));
          break;
      }
    };

    const connectWs = () => {
      if (!active || !authTokenRef.current) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!active || wsRef.current !== ws) return;
        backoff = 1000;
        // First-frame authenticated handshake (no URL query tokens)
        if (authTokenRef.current) {
          ws.send(JSON.stringify({ type: 'auth', token: authTokenRef.current }));
        }
      };

      ws.onmessage = (event) => {
        if (!active || wsRef.current !== ws) return;
        try {
          const parsed = JSON.parse(event.data) as WsEvent;
          if (parsed && parsed.type) {
            applyEvent(parsed);
          }
        } catch {
          // ignore non-JSON frames
        }
      };

      ws.onclose = (ev) => {
        if (wsRef.current !== ws) return;
        setWsConnected(false);
        if (active && ev.code !== 1008 && ev.code !== 4000 && authTokenRef.current) {
          reconnectTimer = setTimeout(connectWs, backoff);
          backoff = Math.min(10000, backoff * 1.6);
        }
      };
    };

    apiFetch('/api/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: MondayAppState | null) => {
        if (!active || !data) return;
        setState(data);
        setLoaded(true);
        if (data.messages.length > 0) {
          const last = data.messages[data.messages.length - 1];
          setCaption(last.content);
          setCaptionSpeaker(last.role === 'user' ? 'owner' : 'monday');
        }
      })
      .catch(() => {
        if (active) setLoaded(true);
      });

    connectWs();

    return () => {
      active = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [apiFetch, clearAuthSession, sessionToken, stopMic, stopSpeech]);

  const sendMessage = useCallback(
    async (text: string, sourceOverride?: 'desktop' | 'android' | 'voice-desktop' | 'voice-android') => {
      const cleaned = text.trim();
      if (!cleaned) return;
      unlockAudio();

      // Interrupt any active response/speech before launching the new turn
      stopSpeech(isSpeakingRef.current || Boolean(chatAbortRef.current));

      const turnId = `turn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      activeTurnIdRef.current = turnId;
      turnStartMsRef.current = Date.now();
      const abortCtrl = new AbortController();
      chatAbortRef.current = abortCtrl;

      const tempAssistantId = `stream_${turnId}`;
      streamMsgIdRef.current = tempAssistantId;

      const isVoice = sourceOverride === 'voice-desktop' || sourceOverride === 'voice-android';
      const canSpeak = !mutedRef.current && !stopFlagRef.current && ttsEnabledRef.current;
      const queue = speechQueueRef.current;
      const qSeq = canSpeak && queue ? queue.beginTurn(turnId, turnStartMsRef.current) : -1;

      setIsSending(true);
      setCoreEngaged(true);
      setCaption(cleaned);
      setCaptionSpeaker('owner');
      setPendingReplayText(null);

      console.log(`[MONDAY Pipeline] turn=${turnId} streaming /api/chat/stream voice=${isVoice}`);

      let streamedText = '';
      let streamDone = false;

      try {
        const res = await apiFetch('/api/chat/stream', {
          method: 'POST',
          body: JSON.stringify({ message: cleaned, voice: isVoice, turnId }),
          signal: abortCtrl.signal,
        });

        if (!res.ok || !res.body) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          const msg = errData.error || `AI backend returned HTTP ${res.status}.`;
          setCaption(`Error: ${msg}`);
          setCaptionSpeaker('system');
          showError(msg);
          if (qSeq >= 0) queue?.cancel();
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let sseBuf = '';
        let currentEvent = 'message';

        const handleSseEvent = (eventName: string, rawData: string) => {
          if (chatAbortRef.current !== abortCtrl) return;
          let payload: Record<string, unknown> = {};
          try {
            payload = JSON.parse(rawData) as Record<string, unknown>;
          } catch {
            return;
          }

          if (eventName === 'delta') {
            const deltaText = typeof payload.text === 'string' ? payload.text : '';
            if (!deltaText) return;
            streamedText += deltaText;
            setCaption(streamedText);
            setCaptionSpeaker('monday');
            setState((prev) => {
              const idx = prev.messages.findIndex((m) => m.id === tempAssistantId);
              if (idx >= 0) {
                const updated = [...prev.messages];
                updated[idx] = { ...updated[idx], content: streamedText };
                return { ...prev, messages: updated };
              }
              const msgSource: ChatMessage['source'] = isVoice
                ? mobileMode
                  ? 'voice-android'
                  : 'voice-desktop'
                : mobileMode
                ? 'android'
                : 'desktop';
              return {
                ...prev,
                messages: [
                  ...prev.messages,
                  {
                    id: tempAssistantId,
                    role: 'assistant' as const,
                    content: streamedText,
                    source: msgSource,
                    timestamp: new Date().toISOString(),
                    permissionLevel: 0 as const,
                  },
                ].slice(-120),
              };
            });
          } else if (eventName === 'sentence') {
            const sentenceText = typeof payload.text === 'string' ? payload.text : '';
            if (sentenceText && qSeq >= 0 && queue) {
              queue.enqueue(qSeq, sentenceText);
            }
          } else if (eventName === 'done') {
            streamDone = true;
            const reply = payload.reply as ChatMessage | undefined;
            const presentReportId = typeof payload.presentReportId === 'string' ? payload.presentReportId : undefined;
            if (presentReportId) {
              setState((prev) => ({ ...prev, activeReportId: presentReportId }));
            }
            if (reply) {
              setCaption(reply.content);
              setCaptionSpeaker('monday');
              setState((prev) => {
                const withoutTemp = prev.messages.filter((m) => m.id !== tempAssistantId && m.id !== reply.id);
                return { ...prev, messages: [...withoutTemp, reply].slice(-120) };
              });
              streamMsgIdRef.current = null;
            }
            if (qSeq >= 0 && queue) {
              queue.sealTurn(qSeq);
            } else {
              reportClientTiming({
                turnId,
                sttMs: sttDurationMsRef.current,
                totalMs: Date.now() - turnStartMsRef.current,
              });
              sttDurationMsRef.current = null;
            }
          } else if (eventName === 'error') {
            const errMsg = typeof payload.error === 'string' ? payload.error : 'AI streaming error.';
            setCaption(`Error: ${errMsg}`);
            setCaptionSpeaker('system');
            showError(errMsg);
            if (qSeq >= 0 && queue) queue.cancel();
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuf += decoder.decode(value, { stream: true });

          let sepIdx: number;
          while ((sepIdx = sseBuf.indexOf('\n\n')) !== -1) {
            const rawBlock = sseBuf.slice(0, sepIdx);
            sseBuf = sseBuf.slice(sepIdx + 2);
            const lines = rawBlock.split('\n');
            currentEvent = 'message';
            const dataLines: string[] = [];
            for (const line of lines) {
              if (line.startsWith('event:')) {
                currentEvent = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (dataLines.length > 0) {
              handleSseEvent(currentEvent, dataLines.join('\n'));
            }
          }
        }

        if (!streamDone && qSeq >= 0 && queue) {
          queue.sealTurn(qSeq);
        }
      } catch (err) {
        if (abortCtrl.signal.aborted) {
          // Clean user interruption; do not surface error toast
          return;
        }
        const msg = err instanceof Error ? err.message : 'Network error reaching MONDAY host.';
        setCaption(`Error: ${msg}`);
        setCaptionSpeaker('system');
        showError(msg);
        if (qSeq >= 0 && queue) queue.cancel();
      } finally {
        if (chatAbortRef.current === abortCtrl) {
          chatAbortRef.current = null;
          setIsSending(false);
        }
        if (streamMsgIdRef.current === tempAssistantId) {
          setState((prev) => ({
            ...prev,
            messages: prev.messages.filter((m) => m.id !== tempAssistantId),
          }));
          streamMsgIdRef.current = null;
        }
      }
    },
    [apiFetch, mobileMode, reportClientTiming, showError, stopSpeech, unlockAudio]
  );

  const maybeChime = useCallback((kind: 'ack' | 'done' | 'present') => {
    if (voiceSettingsRef.current.chimesEnabled === false || mutedRef.current) return;
    const ctx = audioCtxRef.current;
    const vol = voiceSettingsRef.current.volume;
    if (kind === 'ack') playAckChime(ctx, vol);
    else if (kind === 'done') playResearchDoneChime(ctx, vol);
    else playPresentChime(ctx, vol);
  }, []);

  const startResearch = useCallback(
    async (topic: string) => {
      setCoreEngaged(false);
      maybeChime('ack');
      const hour = new Date().getHours();
      const quip =
        hour >= 21 || hour < 5
          ? `Fine, boss... keeping me up this late for a ${topic} report. Built to be looked at. On it.`
          : `So it's a performance. Fine, boss. One ${topic} report, built to be looked at. On it, boss.`;
      setCaption(quip);
      setCaptionSpeaker('monday');
      if (!mutedRef.current) {
        void speakText(quip);
      }
      try {
        const res = await apiFetch('/api/research', {
          method: 'POST',
          body: JSON.stringify({ topic }),
        });
        const data = (await res.json()) as { error?: string; report?: BriefingReport };
        if (!res.ok) {
          showError(data.error || 'Research request failed.');
          return;
        }
        if (data.report) {
          setPendingReportId(data.report.id);
          maybeChime('done');
          const doneLine = `Boss, ${data.report.topic} report's done. ${data.report.blocks.length} blocks, ${data.report.sources.length} sources. Want me to put it on screen and walk you through it?`;
          setCaption(doneLine);
          setCaptionSpeaker('monday');
          if (!mutedRef.current) {
            void speakText(doneLine);
          }
        }
      } catch (err) {
        showError(err instanceof Error ? err.message : 'Research connection error.');
      }
    },
    [apiFetch, maybeChime, showError, speakText]
  );

  const presentPendingOrLatestReport = useCallback(async () => {
    const targetId = pendingReportId || state.reports[0]?.id;
    if (!targetId) {
      const msg = "There's no report staged yet, boss. Tell me what to research first.";
      setCaption(msg);
      setCaptionSpeaker('monday');
      if (!mutedRef.current) void speakText(msg);
      return;
    }
    const target = state.reports.find((r) => r.id === targetId) || state.reports[0];
    setPendingReportId(null);
    maybeChime('present');
    setState((prev) => ({ ...prev, activeReportId: targetId }));
    void apiFetch('/api/report/active', {
      method: 'POST',
      body: JSON.stringify({ reportId: targetId }),
    });
    const line = target
      ? `Right. Wake the screen, then the report goes up. Screen's awake. Report's up — ${target.blocks.length} blocks on the HUD, and ${target.sources.length} sources behind it.`
      : `Right. Screen's awake. Report's up.`;
    setCaption(line);
    setCaptionSpeaker('monday');
    if (!mutedRef.current) {
      void speakText(line);
    }
  }, [apiFetch, maybeChime, pendingReportId, speakText, state.reports]);

  const runYouTubeSearch = useCallback(
    async (query: string) => {
      maybeChime('ack');
      setCaption(`Pulling up ${query} on YouTube...`);
      setCaptionSpeaker('monday');
      try {
        const res = await apiFetch('/api/youtube/search', {
          method: 'POST',
          body: JSON.stringify({ query }),
        });
        const data = (await res.json()) as YouTubeSearchResponse & { error?: string };
        if (!res.ok) {
          showError(data.error || 'Could not search YouTube.');
          return;
        }
        setYoutubeState({
          query: data.query || query,
          videos: data.videos || [],
          activeIndex: 0,
          searchUrl: data.searchUrl || `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
        });
        maybeChime('present');
        const reply =
          data.videos && data.videos.length > 0
            ? `Putting on ${data.videos[0].title}. Try to focus, boss.`
            : `YouTube blocked direct embedding, so I staged a browser link for ${query}.`;
        setCaption(reply);
        setCaptionSpeaker('monday');
        if (!mutedRef.current) void speakText(reply);
      } catch (err) {
        showError(err instanceof Error ? err.message : 'YouTube search failed.');
      }
    },
    [apiFetch, maybeChime, showError, speakText]
  );

  const runFreeWebSearch = useCallback(
    async (query: string) => {
      maybeChime('ack');
      setCaption(`Searching the web for ${query}...`);
      setCaptionSpeaker('monday');
      try {
        const res = await apiFetch('/api/search', {
          method: 'POST',
          body: JSON.stringify({ query }),
        });
        const data = (await res.json()) as FreeSearchResponse & { error?: string };
        if (!res.ok) {
          showError(data.error || 'Web search failed.');
          return;
        }
        setSearchState(data);
        maybeChime('done');
        const spoken = data.summary
          ? data.summary.slice(0, 220)
          : `Found ${data.results.length} results for ${query}. They're on screen.`;
        setCaption(spoken);
        setCaptionSpeaker('monday');
        if (!mutedRef.current) void speakText(spoken);
      } catch (err) {
        showError(err instanceof Error ? err.message : 'Web search failed.');
      }
    },
    [apiFetch, maybeChime, showError, speakText]
  );

  const dispatchUserInput = useCallback(
    async (rawInput: string, source: 'desktop' | 'android' | 'voice-desktop' | 'voice-android' = 'desktop') => {
      const intent = routeLocalCommand(rawInput, Boolean(pendingReportId));
      const desktopBridge = (
        window as unknown as {
          mondayDesktop?: {
            isDesktopHost?: boolean;
            openExternalUrl?: (url: string) => Promise<{ ok: boolean; error?: string }>;
            openAllowedApp?: (app: string) => Promise<{ ok: boolean; error?: string }>;
          };
        }
      ).mondayDesktop;

      switch (intent.kind) {
        case 'present-report':
          await presentPendingOrLatestReport();
          return;
        case 'close-report':
          setState((prev) => ({ ...prev, activeReportId: null }));
          void apiFetch('/api/report/active', { method: 'POST', body: JSON.stringify({ reportId: null }) });
          maybeChime('ack');
          return;
        case 'research':
          await startResearch(intent.topic);
          return;
        case 'youtube-play':
          await runYouTubeSearch(intent.query);
          return;
        case 'media-close':
          setYoutubeState(null);
          maybeChime('ack');
          if (!mutedRef.current) void speakText('Player closed. Quiet again, boss.');
          return;
        case 'media-next':
          setYoutubeState((prev) =>
            prev && prev.videos.length > 1
              ? { ...prev, activeIndex: (prev.activeIndex + 1) % prev.videos.length }
              : prev
          );
          return;
        case 'media-prev':
          setYoutubeState((prev) =>
            prev && prev.videos.length > 1
              ? { ...prev, activeIndex: (prev.activeIndex - 1 + prev.videos.length) % prev.videos.length }
              : prev
          );
          return;
        case 'web-search':
          await runFreeWebSearch(intent.query);
          return;
        case 'search-close':
          setSearchState(null);
          return;
        case 'gmail-open':
          setActiveTab(null);
          setSocialOpen(false);
          setGmailOpen(true);
          maybeChime('ack');
          return;
        case 'gmail-close':
          setGmailOpen(false);
          maybeChime('ack');
          return;
        case 'gmail-folder':
          setActiveTab(null);
          setSocialOpen(false);
          setGmailOpen(true);
          maybeChime('ack');
          setGmailVoiceCmd({ id: ++voiceCmdSeqRef.current, kind: intent.folder });
          return;
        case 'gmail-search':
          setActiveTab(null);
          setSocialOpen(false);
          setGmailOpen(true);
          maybeChime('ack');
          setGmailVoiceCmd({ id: ++voiceCmdSeqRef.current, kind: 'search', query: intent.query });
          return;
        case 'gmail-read':
          setActiveTab(null);
          setSocialOpen(false);
          setGmailOpen(true);
          maybeChime('ack');
          setGmailVoiceCmd({ id: ++voiceCmdSeqRef.current, kind: 'read-index', index: intent.index });
          return;
        case 'gmail-compose':
          setActiveTab(null);
          setSocialOpen(false);
          setGmailOpen(true);
          maybeChime('ack');
          setGmailVoiceCmd({
            id: ++voiceCmdSeqRef.current,
            kind: 'compose',
            to: intent.to,
            subject: intent.subject,
            body: intent.body,
          });
          return;
        case 'gmail-reply':
          setActiveTab(null);
          setSocialOpen(false);
          setGmailOpen(true);
          maybeChime('ack');
          setGmailVoiceCmd({ id: ++voiceCmdSeqRef.current, kind: 'reply', body: intent.body });
          return;
        case 'gmail-star':
          setActiveTab(null);
          setSocialOpen(false);
          setGmailOpen(true);
          setGmailVoiceCmd({ id: ++voiceCmdSeqRef.current, kind: 'star-index', index: intent.index });
          return;
        case 'gmail-trash':
          setActiveTab(null);
          setSocialOpen(false);
          setGmailOpen(true);
          setGmailVoiceCmd({ id: ++voiceCmdSeqRef.current, kind: 'trash-index', index: intent.index });
          return;
        case 'social-open':
          setActiveTab(null);
          setGmailOpen(false);
          setSocialOpen(true);
          maybeChime('ack');
          setSocialVoiceCmd({
            id: ++voiceCmdSeqRef.current,
            kind: intent.platform ? 'focus-platform' : 'open',
            platform: intent.platform,
          });
          if (!mutedRef.current) {
            void speakText(
              intent.platform
                ? `Opening ${intent.platform} in your Social Hub, boss.`
                : 'Social Hub is up, boss.'
            );
          }
          return;
        case 'social-close':
          setSocialOpen(false);
          maybeChime('ack');
          return;
        case 'social-draft':
          setActiveTab(null);
          setGmailOpen(false);
          setSocialOpen(true);
          maybeChime('ack');
          setSocialVoiceCmd({
            id: ++voiceCmdSeqRef.current,
            kind: 'draft',
            platform: intent.platform,
            text: intent.text,
          });
          if (!mutedRef.current) {
            void speakText(`Draft staged for ${intent.platform}, boss. Give it a look before you post.`);
          }
          return;
        case 'open-url':
          if (desktopBridge?.openExternalUrl) {
            await desktopBridge.openExternalUrl(intent.url);
            const msg = `Opening ${intent.label} on your PC, boss.`;
            setCaption(msg);
            if (!mutedRef.current) void speakText(msg);
          } else {
            setSearchState({
              query: intent.label,
              summary: `Click below to launch ${intent.label} in your browser (cloud web sandbox blocks automatic popups).`,
              results: [{ title: `Open ${intent.label}`, url: intent.url, snippet: intent.url, source: intent.label }],
              provider: 'Browser Launcher',
            });
            const msg = `Staged ${intent.label} on screen for you, boss—one click and you're in.`;
            setCaption(msg);
            if (!mutedRef.current) void speakText(msg);
          }
          return;
        case 'open-app':
          if (desktopBridge?.openAllowedApp) {
            const res = await desktopBridge.openAllowedApp(intent.app);
            const msg = res.ok
              ? `Launching ${intent.app} on your PC now, boss.`
              : `Couldn't launch ${intent.app}: ${res.error || 'blocked'}.`;
            setCaption(msg);
            if (!mutedRef.current) void speakText(msg);
          } else {
            const msg = `I can't launch ${intent.app} directly from a cloud browser tab—run the included Windows Desktop Host app to give me safe local app control.`;
            setCaption(msg);
            setCaptionSpeaker('monday');
            if (!mutedRef.current) void speakText(msg);
          }
          return;
        case 'list-files':
          setActiveTab('history');
          maybeChime('ack');
          if (!mutedRef.current) {
            void speakText(`You've got ${state.workspaceFiles.length} files in your authorized workspace, boss.`);
          }
          return;
        case 'system-status': {
          const t = state.telemetry;
          const msg = `CPU at ${t.cpuLoadPct} percent, RAM ${t.memUsedGB} of ${t.memTotalGB} gigabytes, ${state.workspaceFiles.length} workspace files. Holding together nicely.`;
          setCaption(msg);
          setCaptionSpeaker('monday');
          if (!mutedRef.current) void speakText(msg);
          return;
        }
        default:
          await sendMessage(rawInput, source);
      }
    },
    [
      apiFetch,
      maybeChime,
      pendingReportId,
      presentPendingOrLatestReport,
      runFreeWebSearch,
      runYouTubeSearch,
      sendMessage,
      speakText,
      startResearch,
      state.telemetry,
      state.workspaceFiles.length,
    ]
  );

  const toggleMic = useCallback(async () => {
    unlockAudio();

    if (isListening) {
      console.log('[MONDAY Voice] 3. user manually ended listening');
      stopMic();
      return;
    }
    if (state.emergencyStopped) return;
    if (!state.permissions.microphoneEnabled) {
      showError('Microphone access is disabled in Safety & Permissions.');
      return;
    }

    if (isSpeakingRef.current) {
      if (!voiceSettingsRef.current.allowInterrupt) {
        return;
      }
      stopSpeech(true);
    } else {
      stopSpeech();
    }
    setCoreEngaged(true);
    const SpeechRecCtor =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike }).webkitSpeechRecognition;

    if (!SpeechRecCtor) {
      showError('Speech recognition is unavailable in this browser (use Chrome/Edge or the Message button).');
      return;
    }

    console.log('[MONDAY Voice] 1. requesting microphone stream');
    try {
      const micId = voiceSettingsRef.current.preferredMicId;
      const audioConstraints: boolean | MediaTrackConstraints = micId
        ? { deviceId: { exact: micId } }
        : true;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      micStreamRef.current = stream;
      heardSpeechRef.current = false;
      lastVoiceActiveMsRef.current = 0;
      sttEndMsRef.current = null;
      if (audioCtxRef.current) {
        if (audioCtxRef.current.state === 'suspended') {
          await audioCtxRef.current.resume().catch(() => {});
        }
        const src = audioCtxRef.current.createMediaStreamSource(stream);
        const analyser = audioCtxRef.current.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.68;
        src.connect(analyser);
        const buffers = createAnalyzerBuffers(analyser, 72);

        const sampleMic = () => {
          if (!micStreamRef.current) return;
          const metrics = sampleAnalyserMetrics(analyser, buffers, audioMetricsRef.current, 2.8);
          spectrumBinsRef.current = buffers.spectrumBins;
          setAudioLevel(metrics.rms);
          setPeakLevel((prev) => Math.max(prev * 0.992, metrics.peak));

          // Lightweight Voice Activity Detection (VAD) for crisp low-latency endpointing
          const nowMs = Date.now();
          const silenceThresholdMs = Math.max(
            500,
            Math.min(2200, voiceSettingsRef.current.endpointSilenceMs ?? 900)
          );
          if (metrics.rms > 0.045) {
            heardSpeechRef.current = true;
            lastVoiceActiveMsRef.current = nowMs;
          } else if (
            heardSpeechRef.current &&
            lastVoiceActiveMsRef.current > 0 &&
            latestTranscriptRef.current.trim().length > 0 &&
            nowMs - lastVoiceActiveMsRef.current >= silenceThresholdMs &&
            recognitionRef.current
          ) {
            if (!sttEndMsRef.current) sttEndMsRef.current = lastVoiceActiveMsRef.current;
            try {
              recognitionRef.current.stop();
            } catch {
              // already stopping
            }
            return;
          }

          micRafRef.current = requestAnimationFrame(sampleMic);
        };
        micRafRef.current = requestAnimationFrame(sampleMic);
      }
    } catch (micErr) {
      const errName = micErr instanceof Error ? micErr.name : 'MicrophoneError';
      console.warn('[MONDAY Voice] 1. getUserMedia error:', errName);
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        showError('Microphone permission denied. Allow microphone access in your browser settings.');
        return;
      }
      if (errName === 'NotFoundError' || errName === 'OverconstrainedError') {
        showError('Selected microphone is unavailable. Switch to System Default in Config.');
        return;
      }
    }

    const rec = new SpeechRecCtor();
    const langPref = voiceSettingsRef.current.languagePreference;
    rec.lang = langPref === 'bn-BD' ? 'bn-BD' : 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    recognitionRef.current = rec;
    latestTranscriptRef.current = '';
    submittedTurnRef.current = false;

    setIsListening(true);
    setCaption('Listening...');
    setCaptionSpeaker('owner');
    console.log('[MONDAY Voice] 2. STT listening started');

    let finalText = '';
    rec.onresult = (event) => {
      let combined = '';
      let latestFinal = '';
      for (let i = 0; i < event.results.length; i++) {
        const piece = event.results[i][0].transcript;
        combined += piece;
        if (event.results[i].isFinal) {
          latestFinal += piece;
        }
      }
      const trimmed = combined.trim();
      if (trimmed) {
        latestTranscriptRef.current = trimmed;
        setCaption(trimmed);
        setCaptionSpeaker('owner');
      }
      if (latestFinal.trim()) {
        finalText = latestFinal.trim();
        console.log(`[MONDAY Voice] 4. STT final transcript: "${finalText}"`);
      }
    };

    rec.onerror = (e) => {
      console.warn('[MONDAY Voice] 2. STT error:', e.error);
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        showError('Microphone permission blocked for speech recognition.');
      } else if (e.error === 'audio-capture') {
        showError('No working microphone input available.');
      } else if (e.error === 'network') {
        showError('Speech recognition network error. Check connectivity.');
      } else if (e.error === 'no-speech') {
        setCaption('No speech detected — click Speak to try again.');
        setCaptionSpeaker('system');
      } else if (e.error !== 'aborted') {
        showError(`Speech recognition error: ${e.error}`);
      }
      recognitionRef.current = null;
      cleanupMicStream();
    };

    rec.onend = () => {
      if (vadTimerRef.current) {
        window.clearTimeout(vadTimerRef.current);
        vadTimerRef.current = 0;
      }
      recognitionRef.current = null;
      cleanupMicStream();

      const spoken = (finalText || latestTranscriptRef.current).trim();
      const sttMs = sttEndMsRef.current ? Math.max(0, Date.now() - sttEndMsRef.current) : null;
      sttDurationMsRef.current = sttMs;
      sttEndMsRef.current = null;
      console.log(`[MONDAY Pipeline] STT ended transcript="${spoken}" sttEndpointMs=${sttMs ?? 'n/a'} alreadySent=${submittedTurnRef.current}`);

      if (!spoken || submittedTurnRef.current || stopFlagRef.current) {
        return;
      }
      submittedTurnRef.current = true;
      latestTranscriptRef.current = '';

      void dispatchUserInput(spoken, mobileMode ? 'voice-android' : 'voice-desktop');
    };

    try {
      rec.start();
    } catch (startErr) {
      showError(startErr instanceof Error ? startErr.message : 'Could not start speech recognition.');
      recognitionRef.current = null;
      cleanupMicStream();
    }
  }, [cleanupMicStream, dispatchUserInput, isListening, mobileMode, showError, state.emergencyStopped, state.permissions.microphoneEnabled, stopMic, stopSpeech, unlockAudio]);

  useEffect(() => {
    toggleMicRef.current = () => {
      void toggleMic();
    };
  }, [toggleMic]);

  // Privacy-first local wake-word ("MONDAY") listener — local browser recognition only, never streams to Gemini
  const wakeActiveSetting =
    Boolean(sessionToken) &&
    state.permissions.microphoneEnabled &&
    !state.emergencyStopped &&
    !muted &&
    state.config.voiceSettings?.listeningMode === 'wake-word' &&
    Boolean(state.config.voiceSettings?.wakeWordEnabled);

  useEffect(() => {
    if (!wakeActiveSetting) {
      setWakeWordStatus('off');
      return;
    }

    const langPref = state.config.voiceSettings?.languagePreference;
    const ctrl = createLocalWakeWordController({
      language: langPref === 'bn-BD' ? 'bn-BD' : 'en-US',
      cooldownMs: 2800,
      shouldPause: () =>
        mutedRef.current ||
        stopFlagRef.current ||
        isListeningRef.current ||
        isSpeakingRef.current,
      onWake: (_matchedText, inlineCommand) => {
        unlockAudio();
        maybeChime('ack');
        if (inlineCommand) {
          setCaption(`“${inlineCommand}”`);
          setCaptionSpeaker('owner');
          void dispatchUserInput(inlineCommand, mobileMode ? 'voice-android' : 'voice-desktop');
          return;
        }
        setCaption('Right here, boss — listening...');
        setCaptionSpeaker('monday');
        toggleMicRef.current();
      },
      onStatus: (st) => setWakeWordStatus(st),
    });

    ctrl.start();
    return () => {
      ctrl.stop();
    };
  }, [dispatchUserInput, maybeChime, mobileMode, unlockAudio, wakeActiveSetting, state.config.voiceSettings?.languagePreference]);

  const triggerEmergencyStop = useCallback(async () => {
    stopSpeech();
    stopMic();
    try {
      await apiFetch('/api/emergency-stop', {
        method: 'POST',
        body: JSON.stringify({
          reason: `Owner activated emergency stop from ${mobileMode ? 'companion view' : 'desktop host'}.`,
        }),
      });
    } catch {
      showError('Failed to reach host during emergency stop.');
    }
  }, [apiFetch, mobileMode, showError, stopMic, stopSpeech]);

  const resumeEmergencyStop = useCallback(async () => {
    const res = await apiFetch('/api/emergency-resume', { method: 'POST' });
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      showError(d.error || 'Owner session required to resume.');
    }
  }, [apiFetch, showError]);

  const setActiveReport = useCallback(
    async (reportId: string | null) => {
      setState((prev) => ({ ...prev, activeReportId: reportId }));
      await apiFetch('/api/report/active', {
        method: 'POST',
        body: JSON.stringify({ reportId }),
      });
    },
    [apiFetch]
  );

  const handleWalkthrough = useCallback(
    (report: BriefingReport) => {
      if (isSpeaking) {
        stopSpeech();
        return;
      }
      void speakText(`${report.headline}. ${report.summary}`);
    },
    [isSpeaking, speakText, stopSpeech]
  );

  const updateConfig = useCallback(
    async (patch: Partial<MondayConfig>) => {
      const res = await apiFetch('/api/config', {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const data = (await res.json()) as { config: MondayConfig };
        setState((prev) => ({ ...prev, config: data.config }));
      } else {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        showError(d.error || 'Could not update configuration.');
      }
    },
    [apiFetch, showError]
  );

  const updatePermissions = useCallback(
    async (patch: Partial<PermissionSettings>) => {
      const res = await apiFetch('/api/permissions', {
        method: 'POST',
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const data = (await res.json()) as { permissions: PermissionSettings };
        setState((prev) => ({ ...prev, permissions: data.permissions }));
      } else {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        showError(d.error || 'Could not update permissions.');
      }
    },
    [apiFetch, showError]
  );

  const decideApproval = useCallback(
    async (id: string, decision: 'approve' | 'deny') => {
      const res = await apiFetch(`/api/approvals/${id}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        showError(d.error || 'Could not process approval.');
      }
    },
    [apiFetch, showError]
  );

  const runCommand = useCallback(
    async (command: string) => {
      const res = await apiFetch('/api/commands/run', {
        method: 'POST',
        body: JSON.stringify({ command }),
      });
      return (await res.json()) as {
        ok?: boolean;
        blocked?: boolean;
        requiresApproval?: boolean;
        output?: string;
        reason?: string;
        level?: number;
      };
    },
    [apiFetch]
  );

  const verifyLogs = useCallback(async () => {
    const res = await apiFetch('/api/logs/verify');
    return (await res.json()) as { valid: boolean; checkedCount: number; brokenAtId?: string };
  }, [apiFetch]);

  const saveMemory = useCallback(
    async (payload: {
      key: string;
      value: string;
      category: 'preference' | 'project' | 'fact' | 'rule';
      epistemicStatus: EpistemicStatus;
      confidence?: number;
      source?: string;
    }) => {
      const res = await apiFetch('/api/memories', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        return { error: d.error || 'Could not save memory.' };
      }
      return {};
    },
    [apiFetch]
  );

  const patchMemory = useCallback(
    async (id: string, patch: Partial<MemoryItem>) => {
      const res = await apiFetch(`/api/memories/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        showError(d.error || 'Could not update memory.');
        return { error: d.error || 'Could not update memory.' };
      }
      return {};
    },
    [apiFetch, showError]
  );

  const deleteMemory = useCallback(
    async (id: string) => {
      await apiFetch(`/api/memories/${id}`, { method: 'DELETE' });
    },
    [apiFetch]
  );

  const createNote = useCallback(
    async (filename: string, content: string) => {
      const res = await apiFetch('/api/files/note', {
        method: 'POST',
        body: JSON.stringify({ filename, content }),
      });
      const data = (await res.json()) as { error?: string; requiresApproval?: boolean };
      if (!res.ok && res.status !== 202) {
        return { error: data.error || 'Could not save note.' };
      }
      return { requiresApproval: data.requiresApproval };
    },
    [apiFetch]
  );

  const readFile = useCallback(
    async (relPath: string) => {
      const res = await apiFetch(`/api/files/read?path=${encodeURIComponent(relPath)}`);
      const data = (await res.json()) as { content?: string; error?: string };
      if (!res.ok) return { error: data.error || 'Access denied.' };
      return { content: data.content };
    },
    [apiFetch]
  );

  const requestDeleteFile = useCallback(
    async (relPath: string) => {
      await apiFetch('/api/files/delete-request', {
        method: 'POST',
        body: JSON.stringify({ path: relPath }),
      });
    },
    [apiFetch]
  );

  const createPairingCode = useCallback(async () => {
    const res = await apiFetch('/api/devices/pair/create', { method: 'POST' });
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      showError(d.error || 'Owner session required to generate pairing codes.');
    }
  }, [apiFetch, showError]);

  const pairWithCode = useCallback(async (code: string, name: string) => {
    const res = await fetch('/api/devices/pair/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, name, platform: 'web-mobile' }),
    });
    const data = (await res.json()) as {
      error?: string;
      token?: string;
      device?: PairedDevice;
      session?: AuthSessionInfo;
    };
    if (!res.ok || !data.token || !data.device) {
      return { ok: false, error: data.error || 'Pairing failed.' };
    }
    authTokenRef.current = data.token;
    setSessionToken(data.token);
    setAuthSession(data.session || null);
    setPairedDeviceName(data.device.name);
    return { ok: true };
  }, []);

  const revokeDevice = useCallback(
    async (id: string) => {
      const res = await apiFetch(`/api/devices/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        showError(d.error || 'Owner session required to revoke devices.');
      }
    },
    [apiFetch, showError]
  );

  const exportAndroid = useCallback(async () => {
    const res = await apiFetch('/api/android/export');
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      return { error: d.error || 'Owner session required to export Android project.' };
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'monday-android-companion.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return {};
  }, [apiFetch]);

  const exportTransferArchive = useCallback(async () => {
    const res = await apiFetch('/api/project/export');
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      return { error: d.error || 'Owner session required to export transfer archive.' };
    }
    const sha256 = res.headers.get('X-Archive-SHA256') || undefined;
    const fileCountRaw = Number(res.headers.get('X-Archive-Files') || '0');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'monday-safe-transfer.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return { sha256, fileCount: fileCountRaw || undefined };
  }, [apiFetch]);

  const renewSession = useCallback(async () => {
    const res = await apiFetch('/api/auth/renew', { method: 'POST' });
    if (!res.ok) return;
    const data = (await res.json()) as { token: string; session: AuthSessionInfo };
    authTokenRef.current = data.token;
    setSessionToken(data.token);
    setAuthSession(data.session);
  }, [apiFetch]);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore network errors on logout
    }
    clearAuthSession();
    void refreshAuthStatus();
  }, [apiFetch, clearAuthSession, refreshAuthStatus]);

  const clearHistory = useCallback(async () => {
    const res = await apiFetch('/api/messages', { method: 'DELETE' });
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      showError(d.error || 'Owner session required to clear history.');
    }
  }, [apiFetch, showError]);

  const fetchPipelineHealth = useCallback(async (): Promise<PipelineHealthSnapshot | null> => {
    try {
      const res = await apiFetch('/api/metrics/pipeline');
      if (!res.ok) return null;
      return (await res.json()) as PipelineHealthSnapshot;
    } catch {
      return null;
    }
  }, [apiFetch]);

  const resetBreakers = useCallback(async (): Promise<PipelineHealthSnapshot | null> => {
    try {
      const res = await apiFetch('/api/metrics/reset-breakers', { method: 'POST' });
      if (!res.ok) return null;
      return (await res.json()) as PipelineHealthSnapshot;
    } catch {
      return null;
    }
  }, [apiFetch]);

  const activeReport = state.reports.find((r) => r.id === state.activeReportId) || null;
  const pendingCount = state.approvals.filter((a) => a.status === 'pending').length;

  const coreStatus: CoreStatus = state.emergencyStopped
    ? 'stopped'
    : coreFlashStatus
    ? coreFlashStatus
    : isListening
    ? 'listening'
    : isSpeaking
    ? 'speaking'
    : isSending || state.research.active
    ? 'thinking'
    : 'idle';

  const coreDocked = Boolean(activeReport) || state.research.active || Boolean(youtubeState) || Boolean(searchState);
  const coreMode: CoreMode = coreDocked
    ? 'docked'
    : isListening || isSpeaking || coreEngaged
    ? 'frontal'
    : 'tilted';

  // ==================== SESSION BOOT / OPTIONAL AUTH GATE ====================
  if (!mobileMode && !sessionToken) {
    if (needsBootstrap || usingEnvPasscode) {
      return (
        <AuthGate
          needsBootstrap={needsBootstrap}
          usingEnvPasscode={usingEnvPasscode}
          notice={authGateNotice}
          onAuthenticated={(token, session) => {
            authTokenRef.current = token;
            setAuthGateNotice(null);
            setSessionToken(token);
            setAuthSession(session);
            setNeedsBootstrap(false);
          }}
          onSwitchToMobilePairing={() => {
            setMobileMode(true);
            const url = new URL(window.location.href);
            url.searchParams.set('mode', 'mobile');
            window.history.replaceState({}, '', url.toString());
          }}
        />
      );
    }
    return (
      <div className="min-h-screen w-screen bg-[#030306] text-slate-400 flex flex-col items-center justify-center gap-4 font-mono text-[11px] uppercase tracking-[0.16em]">
        <span>{authChecking ? 'Initializing MONDAY...' : 'Connecting to MONDAY host...'}</span>
        {!authChecking && (
          <button type="button" onClick={() => void refreshAuthStatus()} className="hud-btn">
            Retry
          </button>
        )}
      </div>
    );
  }

  // ==================== MOBILE COMPANION VIEW ====================
  if (mobileMode) {
    return (
      <>
        {sessionToken && state.emergencyStopped && (
          <EmergencyStopBanner reason={state.emergencyReason} onResume={() => void resumeEmergencyStop()} />
        )}
        <MobileCompanion
          state={state}
          authenticated={Boolean(sessionToken)}
          sessionRole={authSession?.role || null}
          connected={wsConnected}
          coreStatus={coreStatus}
          audioLevel={audioLevel}
          isListening={isListening}
          isSpeaking={isSpeaking}
          isSending={isSending}
          pairedDeviceName={pairedDeviceName}
          onPairWithCode={pairWithCode}
          onLogout={logout}
          onSendMessage={(txt) => dispatchUserInput(txt, 'android')}
          onToggleMic={() => void toggleMic()}
          onStopSpeech={() => stopSpeech(true)}
          onEmergencyStop={() => void triggerEmergencyStop()}
          onDecideApproval={decideApproval}
          onOpenReport={(id) => {
            setMobileMode(false);
            void setActiveReport(id);
          }}
          onExitMobile={() => {
            setMobileMode(false);
            const url = new URL(window.location.href);
            url.searchParams.delete('mode');
            window.history.replaceState({}, '', url.toString());
          }}
        />
      </>
    );
  }

  // ==================== DESKTOP HOST VIEW ====================
  return (
    <div className="relative h-screen w-screen bg-[#030306] text-slate-100 overflow-hidden flex flex-col">
      {/* Subtle Top-Right Minimal HUD Navigation Bar (mirrors reference video 00:02 - 00:16) */}
      <header className="fixed top-0 left-0 right-0 z-40 h-12 px-4 sm:px-6 flex items-center justify-between gap-4 bg-gradient-to-b from-[#030306] via-[#030306]/85 to-transparent pointer-events-none">
        <div className="pointer-events-auto flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => {
              void setActiveReport(null);
              setActiveTab(null);
              setCoreEngaged(false);
            }}
            className="font-display text-[18px] tracking-[0.14em] font-bold text-white/95 hover:text-white uppercase bg-transparent border-0 p-0 cursor-pointer whitespace-nowrap shrink-0"
          >
            MONDAY
          </button>
          <span className="hidden md:inline font-mono text-[10px] text-slate-500 whitespace-nowrap shrink-0">
            {state.config.ownerName} · {wsConnected ? 'Host Synced' : 'Connecting'}
          </span>
        </div>

        <nav className="pointer-events-auto flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => {
              setGmailOpen(false);
              setSocialOpen(false);
              setActiveTab(activeTab === 'history' ? null : 'history');
            }}
            className={`hud-btn ${activeTab === 'history' ? 'hud-btn-active' : ''}`}
          >
            History
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab(null);
              setSocialOpen(false);
              setGmailOpen((prev) => !prev);
            }}
            className={`hud-btn ${gmailOpen ? 'hud-btn-active' : ''}`}
          >
            {gmailToken ? 'Gmail •' : 'Gmail'}
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab(null);
              setGmailOpen(false);
              setSocialOpen((prev) => !prev);
            }}
            className={`hud-btn ${socialOpen ? 'hud-btn-active' : ''}`}
          >
            Social
          </button>

          <button
            type="button"
            onClick={() => {
              if (activeReport) {
                void setActiveReport(null);
              } else if (state.reports.length > 0) {
                void setActiveReport(state.reports[0].id);
              }
            }}
            className={`hud-btn ${activeReport ? 'hud-btn-active' : ''}`}
          >
            {activeReport ? 'Clear View' : 'Report'}
          </button>

          <button
            type="button"
            onClick={() => {
              setGmailOpen(false);
              setSocialOpen(false);
              setActiveTab(activeTab === 'safety' ? null : 'safety');
            }}
            className={`hud-btn ${activeTab === 'safety' ? 'hud-btn-active' : ''} ${
              pendingCount > 0 ? 'border-amber-400/70 text-amber-200' : ''
            }`}
          >
            {pendingCount > 0 ? `Safety (${pendingCount})` : 'Safety'}
          </button>

          <button
            type="button"
            onClick={() => {
              setGmailOpen(false);
              setSocialOpen(false);
              setActiveTab(activeTab === 'config' ? null : 'config');
            }}
            className={`hud-btn ${activeTab === 'config' ? 'hud-btn-active' : ''}`}
          >
            Config
          </button>

          <button
            type="button"
            onClick={() => {
              setGmailOpen(false);
              setSocialOpen(false);
              setActiveTab(activeTab === 'android' ? null : 'android');
            }}
            className={`hud-btn ${activeTab === 'android' ? 'hud-btn-active' : ''}`}
          >
            Android
          </button>

          <button
            type="button"
            onClick={() => void triggerEmergencyStop()}
            className="hud-btn hud-btn-danger flex items-center gap-1"
            title="Immediate Emergency Stop"
          >
            <OctagonX className="w-3 h-3" />
            <span>Stop</span>
          </button>
        </nav>
      </header>

      {/* Emergency Stop Takeover Banner */}
      {state.emergencyStopped && (
        <EmergencyStopBanner reason={state.emergencyReason} onResume={() => void resumeEmergencyStop()} />
      )}

      {/* Transient Error Toast */}
      {errorToast && (
        <div
          className="fixed top-14 left-1/2 -translate-x-1/2 z-50 border border-[#ff1f5a]/70 bg-[#1a050c]/95 px-4 py-2 font-mono text-[11px] text-[#ff9bb5] shadow-xl max-w-lg text-center"
          role="alert"
        >
          {errorToast}
        </div>
      )}

      {/* Main Spatial Core Stage */}
      <main className="relative flex-1 w-full flex items-center justify-center overflow-hidden">
        {/* Background radial obsidian atmosphere */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'radial-gradient(circle at 50% 48%, rgba(255,31,90,0.065) 0%, rgba(12,6,14,0.35) 36%, rgba(3,3,6,1) 74%)',
          }}
        />

        {/* Research Progress Card (floats left-center while core docks bottom-right, exact match to reference 00:14-00:19) */}
        {state.research.active && !activeReport && (
          <div className="relative z-20 w-full max-w-[1200px] px-6 sm:px-14 flex items-center justify-start">
            <ResearchAgentCard
              research={state.research}
              onStop={() => void triggerEmergencyStop()}
            />
          </div>
        )}

        {/* Brief Prompt Hint when idle in center standby */}
        {!coreDocked && loaded && (
          <div className="absolute bottom-24 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-2 pointer-events-none">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-slate-500">
              {state.emergencyStopped
                ? 'HALTED'
                : isListening
                ? 'LISTENING'
                : isSpeaking
                ? 'SPEAKING'
                : isSending
                ? 'REASONING'
                : wakeWordStatus === 'active'
                ? 'SAY “MONDAY”'
                : wakeWordStatus === 'denied'
                ? 'CLICK CORE TO ENABLE MIC'
                : 'CLICK CORE TO SPEAK'}
            </p>
          </div>
        )}

        {/* Persistent Floating / Docked 3D Crimson Orbital Core */}
        <div
          className={`transition-all duration-700 ease-out ${
            coreDocked
              ? 'fixed right-4 bottom-16 z-30 w-24 h-24 sm:w-28 sm:h-28'
              : 'relative z-10 w-[min(86vw,560px)] h-[min(70vh,560px)]'
          }`}
        >
          <MondayCore
            mode={coreMode}
            status={coreStatus}
            audioLevel={audioLevel}
            audioMetricsRef={audioMetricsRef}
            spectrumBinsRef={spectrumBinsRef}
            onClick={() => {
              if (state.emergencyStopped) return;
              if (isSpeaking) {
                if (voiceSettingsRef.current.allowInterrupt) {
                  stopSpeech(true);
                }
              } else {
                void toggleMic();
              }
            }}
          />
        </div>
      </main>

      {/* Full-Screen Asymmetric 12-Block Briefing Report HUD */}
      {activeReport && (
        <BriefingReportHUD
          report={activeReport}
          allReports={state.reports}
          onSelectReport={(id) => void setActiveReport(id)}
          onClose={() => void setActiveReport(null)}
          onWalkthrough={handleWalkthrough}
          isSpeaking={isSpeaking}
        />
      )}

      {/* Free YouTube / Music & Web Search HUD Dock */}
      {!activeReport && (youtubeState || searchState) && (
        <MediaHudDock
          youtubeState={youtubeState}
          searchState={searchState}
          onSelectVideo={(idx) =>
            setYoutubeState((prev) => (prev ? { ...prev, activeIndex: idx } : prev))
          }
          onCloseYoutube={() => setYoutubeState(null)}
          onCloseSearch={() => setSearchState(null)}
        />
      )}

      {/* Quick Inline Message Input above Bottom Meter */}
      {quickPromptOpen && !activeTab && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const val = quickPrompt.trim();
            if (!val || isSending) return;
            setQuickPrompt('');
            setQuickPromptOpen(false);
            await dispatchUserInput(val, 'desktop');
          }}
          className="fixed bottom-16 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-2rem)] max-w-xl hud-frame p-2 flex gap-2 shadow-2xl"
        >
          <input
            autoFocus
            type="text"
            value={quickPrompt}
            onChange={(e) => setQuickPrompt(e.target.value)}
            placeholder={`Ask MONDAY, "play <song> on YouTube", "search <topic>", or "research <topic>"...`}
            className="flex-1 bg-transparent px-2.5 py-1.5 text-[13px] text-white placeholder:text-slate-500 focus:outline-none"
          />
          <button type="submit" disabled={!quickPrompt.trim() || isSending} className="hud-btn flex items-center gap-1">
            <Send className="w-3.5 h-3.5" />
            <span>Send</span>
          </button>
          <button type="button" onClick={() => setQuickPromptOpen(false)} className="hud-btn">
            Close
          </button>
        </form>
      )}

      {/* Slide-Over Desktop HUD Drawers */}
      <DesktopPanels
        activeTab={activeTab}
        state={state}
        authSession={authSession}
        isSending={isSending}
        wakeWordStatus={wakeWordStatus}
        onClose={() => setActiveTab(null)}
        onSendMessage={(txt) => dispatchUserInput(txt, 'desktop')}
        onStartResearch={startResearch}
        onClearHistory={clearHistory}
        onPresentReport={(id) => void setActiveReport(id)}
        onUpdateConfig={updateConfig}
        onUpdatePermissions={updatePermissions}
        onDecideApproval={decideApproval}
        onRunCommand={runCommand}
        onVerifyLogs={verifyLogs}
        onSaveMemory={saveMemory}
        onPatchMemory={patchMemory}
        onDeleteMemory={deleteMemory}
        onCreateNote={createNote}
        onReadFile={readFile}
        onRequestDeleteFile={requestDeleteFile}
        onCreatePairingCode={createPairingCode}
        onRevokeDevice={revokeDevice}
        onExportAndroid={exportAndroid}
        onExportTransfer={exportTransferArchive}
        onRenewSession={renewSession}
        onLogout={logout}
        onOpenMobileMode={() => {
          setActiveTab(null);
          setGmailOpen(false);
          setMobileMode(true);
          const url = new URL(window.location.href);
          url.searchParams.set('mode', 'mobile');
          window.history.replaceState({}, '', url.toString());
        }}
        onFetchPipelineHealth={fetchPipelineHealth}
        onResetBreakers={resetBreakers}
      />

      {/* Gmail Workspace Slide-Over Drawer (Live API, Confirm-Before-Send/Delete) */}
      <GmailPanel
        open={gmailOpen}
        gmailUser={gmailUser}
        gmailToken={gmailToken}
        isSigningIn={gmailSigningIn}
        authNotice={gmailAuthNotice}
        voiceCommand={gmailVoiceCmd}
        onVoiceCommandHandled={(id) =>
          setGmailVoiceCmd((prev) => (prev && prev.id === id ? null : prev))
        }
        onSpeak={(text) => {
          setCaption(text);
          setCaptionSpeaker('monday');
          if (!mutedRef.current) void speakText(text);
        }}
        onSignIn={handleGmailSignIn}
        onSignOut={handleGmailSignOut}
        onTokenExpired={handleGmailTokenExpired}
        onClose={() => setGmailOpen(false)}
        onAskMonday={(prompt) => {
          setActiveTab('history');
          void sendMessage(prompt, 'desktop');
        }}
      />

      {/* Social Media Hub Slide-Over Drawer (OAuth Discord/Reddit + Voice Drafts) */}
      <SocialHubPanel
        open={socialOpen}
        voiceCommand={socialVoiceCmd}
        onVoiceCommandHandled={(id) =>
          setSocialVoiceCmd((prev) => (prev && prev.id === id ? null : prev))
        }
        onClose={() => setSocialOpen(false)}
        onSpeak={(text) => {
          setCaption(text);
          setCaptionSpeaker('monday');
          if (!mutedRef.current) void speakText(text);
        }}
        onAskMonday={(prompt) => {
          setActiveTab('history');
          void sendMessage(prompt, 'desktop');
        }}
      />

      {/* Ultra-Thin Bottom Audio Level Meter & Controls */}
      <AudioMeterBar
        audioLevel={audioLevel}
        peakLevel={peakLevel}
        isListening={isListening}
        isSpeaking={isSpeaking}
        muted={muted}
        micAllowed={state.permissions.microphoneEnabled}
        emergencyStopped={state.emergencyStopped}
        caption={caption}
        captionSpeaker={captionSpeaker}
        canReplay={Boolean(pendingReplayText)}
        onReplay={() => {
          if (pendingReplayText) {
            unlockAudio();
            void speakText(pendingReplayText);
          }
        }}
        onToggleMic={() => void toggleMic()}
        onToggleMute={() => {
          setMuted((prev) => {
            const next = !prev;
            if (next) stopSpeech();
            return next;
          });
        }}
        onStopSpeech={() => stopSpeech(true)}
        onOpenText={() => {
          if (activeTab) {
            setActiveTab('history');
          } else {
            setQuickPromptOpen((prev) => !prev);
          }
        }}
      />
    </div>
  );
}
