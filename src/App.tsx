import { useCallback, useEffect, useRef, useState } from 'react';
import { OctagonX, Send } from 'lucide-react';
import type {
  ActivityLogEntry,
  AuthSessionInfo,
  AuthStatusResponse,
  BriefingReport,
  ChatMessage,
  EpistemicStatus,
  MemoryItem,
  MondayAppState,
  MondayConfig,
  PairedDevice,
  PairingCode,
  PendingApproval,
  PermissionSettings,
  ResearchProgress,
  SystemTelemetry,
  WorkspaceFileInfo,
  WsEvent,
} from '../shared/types';
import { MondayCore, type CoreMode, type CoreStatus } from './components/MondayCore';
import { AudioMeterBar } from './components/AudioMeterBar';
import { ResearchAgentCard } from './components/ResearchAgentCard';
import { BriefingReportHUD } from './components/BriefingReportHUD';
import { DesktopPanels, type DrawerTab } from './components/DesktopPanels';
import { MobileCompanion } from './components/MobileCompanion';
import { EmergencyStopBanner } from './components/EmergencyStopBanner';
import { AuthGate } from './components/AuthGate';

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

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micRafRef = useRef<number>(0);
  const speakAnimRef = useRef<number>(0);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mutedRef = useRef(muted);
  const stopFlagRef = useRef(false);
  const ttsEnabledRef = useRef(true);
  const speechSeqRef = useRef(0);
  const latestTranscriptRef = useRef('');
  const submittedTurnRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const authTokenRef = useRef<string | null>(null);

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
    setErrorToast(msg);
    setTimeout(() => {
      setErrorToast((prev) => (prev === msg ? null : prev));
    }, 6500);
  }, []);

  const stopSpeech = useCallback(() => {
    speechSeqRef.current += 1;
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.currentTime = 0;
      audioElRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (speakAnimRef.current) {
      cancelAnimationFrame(speakAnimRef.current);
      speakAnimRef.current = 0;
    }
    setIsSpeaking(false);
    setAudioLevel(0);
  }, []);

  const cleanupMicStream = useCallback(() => {
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (micRafRef.current) {
      cancelAnimationFrame(micRafRef.current);
      micRafRef.current = 0;
    }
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
    (toastMsg?: string) => {
      stopSpeech();
      stopMic();
      wsRef.current?.close();
      wsRef.current = null;
      authTokenRef.current = null;
      setSessionToken(null);
      setAuthSession(null);
      setPairedDeviceName(null);
      setWsConnected(false);
      setLoaded(false);
      setActiveTab(null);
      if (toastMsg) showError(toastMsg);
    },
    [showError, stopMic, stopSpeech]
  );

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

  // Natural spoken response via Gemini TTS (audio/wav), with visible error handling & autoplay recovery
  const speakText = useCallback(
    async (text: string) => {
      if (!text || mutedRef.current || stopFlagRef.current || !ttsEnabledRef.current) {
        console.log('[MONDAY Voice] 7. tts skipped', {
          hasText: Boolean(text),
          muted: mutedRef.current,
          stopped: stopFlagRef.current,
          ttsEnabled: ttsEnabledRef.current,
        });
        return;
      }

      stopSpeech();
      const seq = speechSeqRef.current;
      setPendingReplayText(null);
      setIsSpeaking(true);
      setCoreEngaged(true);
      setCaption(text);
      setCaptionSpeaker('monday');

      console.log(`[MONDAY Voice] 7. tts request seq=${seq} chars=${text.length}`);

      try {
        const res = await apiFetch('/api/tts', {
          method: 'POST',
          body: JSON.stringify({ text }),
        });

        if (seq !== speechSeqRef.current || stopFlagRef.current || mutedRef.current) {
          console.log(`[MONDAY Voice] 7. tts cancelled stale seq=${seq}`);
          if (seq === speechSeqRef.current) setIsSpeaking(false);
          return;
        }
        if (res.status === 204) {
          setIsSpeaking(false);
          return;
        }
        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errBody.error || `TTS HTTP ${res.status}`);
        }

        const data = (await res.json()) as { audioBase64?: string; mimeType?: string };
        if (seq !== speechSeqRef.current || stopFlagRef.current || mutedRef.current) {
          if (seq === speechSeqRef.current) setIsSpeaking(false);
          return;
        }
        if (!data.audioBase64) {
          throw new Error('TTS returned empty audio.');
        }

        console.log(`[MONDAY Voice] 8. playback starting seq=${seq} mime=${data.mimeType || 'audio/wav'}`);
        const audio = new Audio(`data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`);
        audio.preload = 'auto';
        audioElRef.current = audio;

        const animateEnvelope = () => {
          if (seq !== speechSeqRef.current || !audioElRef.current || audioElRef.current.paused || stopFlagRef.current) {
            return;
          }
          const now = performance.now() / 1000;
          const lvl = Math.max(
            0.12,
            Math.min(0.95, 0.34 + Math.abs(Math.sin(now * 9.5)) * 0.42 + Math.abs(Math.sin(now * 17)) * 0.16)
          );
          setAudioLevel(lvl);
          setPeakLevel((prev) => Math.max(prev * 0.992, lvl));
          speakAnimRef.current = requestAnimationFrame(animateEnvelope);
        };

        audio.onended = () => {
          if (seq !== speechSeqRef.current) return;
          console.log(`[MONDAY Voice] 8. playback complete seq=${seq}`);
          setIsSpeaking(false);
          setAudioLevel(0);
          audioElRef.current = null;
        };
        audio.onerror = () => {
          if (seq !== speechSeqRef.current) return;
          showError('Audio output playback failed.');
          setPendingReplayText(text);
          setIsSpeaking(false);
          setAudioLevel(0);
          audioElRef.current = null;
        };

        try {
          await audio.play();
          speakAnimRef.current = requestAnimationFrame(animateEnvelope);
        } catch (playErr) {
          const playMsg = playErr instanceof Error ? playErr.message : String(playErr);
          console.warn('[MONDAY Voice] 8. audio.play blocked:', playMsg);
          setPendingReplayText(text);
          setIsSpeaking(false);
          setAudioLevel(0);
          audioElRef.current = null;
          showError('Browser blocked automatic audio playback — click Play Reply.');
        }
      } catch (ttsErr) {
        const ttsMsg = ttsErr instanceof Error ? ttsErr.message : 'TTS failed';
        console.warn('[MONDAY Voice] 7. Gemini TTS failed, attempting browser speech:', ttsMsg);
        if (seq !== speechSeqRef.current || stopFlagRef.current || mutedRef.current) {
          return;
        }
        // Fallback to browser SpeechSynthesis if Gemini TTS endpoint errors
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          const utter = new SpeechSynthesisUtterance(text);
          utter.rate = 0.98;
          utter.pitch = 0.98;
          const startOsc = () => {
            const tick = () => {
              if (seq !== speechSeqRef.current || !window.speechSynthesis.speaking || stopFlagRef.current) {
                setIsSpeaking(false);
                setAudioLevel(0);
                return;
              }
              const lvl = 0.25 + Math.abs(Math.sin(performance.now() / 120)) * 0.35;
              setAudioLevel(lvl);
              setPeakLevel((prev) => Math.max(prev * 0.99, lvl));
              speakAnimRef.current = requestAnimationFrame(tick);
            };
            speakAnimRef.current = requestAnimationFrame(tick);
          };
          utter.onstart = startOsc;
          utter.onend = () => {
            if (seq !== speechSeqRef.current) return;
            setIsSpeaking(false);
            setAudioLevel(0);
          };
          utter.onerror = (e) => {
            if (seq !== speechSeqRef.current) return;
            showError(`Voice output failed (${ttsMsg}; speechSynthesis: ${e.error}).`);
            setPendingReplayText(text);
            setIsSpeaking(false);
            setAudioLevel(0);
          };
          window.speechSynthesis.speak(utter);
        } else {
          showError(`Voice synthesis error: ${ttsMsg}`);
          setPendingReplayText(text);
          setIsSpeaking(false);
        }
      }
    },
    [apiFetch, showError, stopSpeech]
  );

  // Check host auth status on boot (no stored tokens read from localStorage)
  const refreshAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status');
      const data = (await res.json()) as AuthStatusResponse;
      setNeedsBootstrap(Boolean(data.needsBootstrap));
      setUsingEnvPasscode(Boolean(data.usingEnvPasscode));
    } catch {
      // Keep sign-in gate visible if unreachable
    } finally {
      setAuthChecking(false);
    }
  }, []);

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
        backoff = 1000;
        // First-frame authenticated handshake (no URL query tokens)
        if (authTokenRef.current) {
          ws.send(JSON.stringify({ type: 'auth', token: authTokenRef.current }));
        }
      };

      ws.onmessage = (event) => {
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
        setWsConnected(false);
        if (active && ev.code !== 1008 && authTokenRef.current) {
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
      setIsSending(true);
      setCoreEngaged(true);
      setCaption(cleaned);
      setCaptionSpeaker('owner');

      const isVoice = sourceOverride === 'voice-desktop' || sourceOverride === 'voice-android';
      console.log(`[MONDAY Voice] 5. sending transcript to /api/chat voice=${isVoice} text="${cleaned}"`);

      try {
        const res = await apiFetch('/api/chat', {
          method: 'POST',
          body: JSON.stringify({ message: cleaned, voice: isVoice }),
        });
        const data = (await res.json()) as {
          error?: string;
          reply?: ChatMessage;
          presentReportId?: string;
          searchFallbackUsed?: boolean;
        };
        if (!res.ok) {
          const msg = data.error || `AI backend returned HTTP ${res.status}.`;
          setCaption(`Error: ${msg}`);
          setCaptionSpeaker('system');
          showError(msg);
          return;
        }
        console.log(`[MONDAY Voice] 6. AI reply received (${data.reply?.content?.length || 0} chars)`);
        if (data.presentReportId) {
          setState((prev) => ({ ...prev, activeReportId: data.presentReportId! }));
        }
        if (data.reply?.content) {
          setCaption(data.reply.content);
          setCaptionSpeaker('monday');
          if (!mutedRef.current) {
            await speakText(data.reply.content);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error reaching MONDAY host.';
        setCaption(`Error: ${msg}`);
        setCaptionSpeaker('system');
        showError(msg);
      } finally {
        setIsSending(false);
      }
    },
    [apiFetch, showError, speakText, unlockAudio]
  );

  const startResearch = useCallback(
    async (topic: string) => {
      setCoreEngaged(false);
      setCaption(`Starting grounded research on ${topic}...`);
      setCaptionSpeaker('monday');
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
        if (data.report && !mutedRef.current) {
          void speakText(
            `${state.config.ownerName}, your ${data.report.topic} report is done. ${data.report.blocks.length} blocks, ${data.report.sources.length} sources. Want me to put it on screen and walk you through it?`
          );
        }
      } catch (err) {
        showError(err instanceof Error ? err.message : 'Research connection error.');
      }
    },
    [apiFetch, showError, speakText, state.config.ownerName]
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

    stopSpeech();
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
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
      if (audioCtxRef.current) {
        if (audioCtxRef.current.state === 'suspended') {
          await audioCtxRef.current.resume().catch(() => {});
        }
        const src = audioCtxRef.current.createMediaStreamSource(stream);
        const analyser = audioCtxRef.current.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        const bins = new Uint8Array(analyser.frequencyBinCount);

        const sampleMic = () => {
          if (!micStreamRef.current) return;
          analyser.getByteTimeDomainData(bins);
          let sum = 0;
          for (let i = 0; i < bins.length; i++) {
            const v = (bins[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / bins.length);
          const norm = Math.min(1, rms * 4.5);
          setAudioLevel(norm);
          setPeakLevel((prev) => Math.max(prev * 0.992, norm));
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
      if (errName === 'NotFoundError') {
        showError('No microphone detected on this device.');
        return;
      }
    }

    const rec = new SpeechRecCtor();
    rec.lang = 'en-US';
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
      recognitionRef.current = null;
      cleanupMicStream();

      const spoken = (finalText || latestTranscriptRef.current).trim();
      console.log(`[MONDAY Voice] 3. STT ended transcript="${spoken}" alreadySent=${submittedTurnRef.current}`);

      if (!spoken || submittedTurnRef.current || stopFlagRef.current) {
        return;
      }
      submittedTurnRef.current = true;
      latestTranscriptRef.current = '';

      const researchMatch = /^(?:research|build a report on|make a report on|report on)\s+(.+)/i.exec(spoken);
      if (researchMatch && researchMatch[1].trim().length > 2) {
        void startResearch(researchMatch[1].trim());
      } else {
        void sendMessage(spoken, mobileMode ? 'voice-android' : 'voice-desktop');
      }
    };

    try {
      rec.start();
    } catch (startErr) {
      showError(startErr instanceof Error ? startErr.message : 'Could not start speech recognition.');
      recognitionRef.current = null;
      cleanupMicStream();
    }
  }, [cleanupMicStream, isListening, mobileMode, sendMessage, showError, startResearch, state.emergencyStopped, state.permissions.microphoneEnabled, stopMic, stopSpeech, unlockAudio]);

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

  const activeReport = state.reports.find((r) => r.id === state.activeReportId) || null;
  const pendingCount = state.approvals.filter((a) => a.status === 'pending').length;

  const coreStatus: CoreStatus = state.emergencyStopped
    ? 'stopped'
    : isListening
    ? 'listening'
    : isSpeaking
    ? 'speaking'
    : isSending || state.research.active
    ? 'thinking'
    : 'idle';

  const coreDocked = Boolean(activeReport) || state.research.active;
  const coreMode: CoreMode = coreDocked
    ? 'docked'
    : isListening || isSpeaking || coreEngaged
    ? 'frontal'
    : 'tilted';

  // ==================== AUTH GATE (Desktop Mode) ====================
  if (!mobileMode && !sessionToken) {
    if (authChecking) {
      return (
        <div className="min-h-screen w-screen bg-[#030306] text-slate-400 flex items-center justify-center font-mono text-[11px] uppercase tracking-[0.16em]">
          Checking host session...
        </div>
      );
    }
    return (
      <AuthGate
        needsBootstrap={needsBootstrap}
        usingEnvPasscode={usingEnvPasscode}
        onAuthenticated={(token, session) => {
          authTokenRef.current = token;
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
          onSendMessage={(txt) => sendMessage(txt, 'android')}
          onToggleMic={() => void toggleMic()}
          onStopSpeech={stopSpeech}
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
            onClick={() => setActiveTab(activeTab === 'history' ? null : 'history')}
            className={`hud-btn ${activeTab === 'history' ? 'hud-btn-active' : ''}`}
          >
            History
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
            onClick={() => setActiveTab(activeTab === 'safety' ? null : 'safety')}
            className={`hud-btn ${activeTab === 'safety' ? 'hud-btn-active' : ''} ${
              pendingCount > 0 ? 'border-amber-400/70 text-amber-200' : ''
            }`}
          >
            {pendingCount > 0 ? `Safety (${pendingCount})` : 'Safety'}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab(activeTab === 'config' ? null : 'config')}
            className={`hud-btn ${activeTab === 'config' ? 'hud-btn-active' : ''}`}
          >
            Config
          </button>

          <button
            type="button"
            onClick={() => setActiveTab(activeTab === 'android' ? null : 'android')}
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
            onClick={() => {
              if (state.emergencyStopped) return;
              if (isSpeaking) {
                stopSpeech();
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

      {/* Quick Inline Message Input above Bottom Meter */}
      {quickPromptOpen && !activeTab && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const val = quickPrompt.trim();
            if (!val || isSending) return;
            setQuickPrompt('');
            setQuickPromptOpen(false);
            const match = /^(?:research|report on)\s+(.+)/i.exec(val);
            if (match && match[1].trim().length > 2) {
              await startResearch(match[1].trim());
            } else {
              await sendMessage(val);
            }
          }}
          className="fixed bottom-16 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-2rem)] max-w-xl hud-frame p-2 flex gap-2 shadow-2xl"
        >
          <input
            autoFocus
            type="text"
            value={quickPrompt}
            onChange={(e) => setQuickPrompt(e.target.value)}
            placeholder={`Ask ${state.config.ownerName}'s MONDAY or type "research <topic>"...`}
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
        onClose={() => setActiveTab(null)}
        onSendMessage={(txt) => sendMessage(txt, 'desktop')}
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
        onRenewSession={renewSession}
        onLogout={logout}
        onOpenMobileMode={() => {
          setActiveTab(null);
          setMobileMode(true);
          const url = new URL(window.location.href);
          url.searchParams.set('mode', 'mobile');
          window.history.replaceState({}, '', url.toString());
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
        onStopSpeech={stopSpeech}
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
