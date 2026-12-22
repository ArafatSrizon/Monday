import { useEffect, useState } from 'react';
import {
  Archive,
  Check,
  Download,
  ExternalLink,
  FileText,
  KeyRound,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AuthSessionInfo,
  EpistemicStatus,
  FolderPermission,
  LanguagePreference,
  ListeningMode,
  MemoryItem,
  MondayAppState,
  MondayConfig,
  PermissionSettings,
  PipelineHealthSnapshot,
  VoiceEngineMode,
  VoiceGender,
  VoiceSettings,
} from '../../shared/types';
import { isLocalWakeWordSupported, listAudioDevices, type AudioDeviceLists } from '../lib/localWakeWord';
import { listCompatibleFemaleLocalVoices } from '../lib/voiceQueue';

export type DrawerTab = 'history' | 'safety' | 'config' | 'android' | null;

interface DesktopPanelsProps {
  activeTab: DrawerTab;
  state: MondayAppState;
  authSession: AuthSessionInfo | null;
  isSending: boolean;
  wakeWordStatus?: 'off' | 'active' | 'paused' | 'unavailable' | 'denied';
  onClose: () => void;
  onSendMessage: (text: string) => Promise<void>;
  onStartResearch: (topic: string) => Promise<void>;
  onClearHistory: () => Promise<void>;
  onPresentReport: (reportId: string) => void;
  onUpdateConfig: (patch: Partial<MondayConfig>) => Promise<void>;
  onUpdatePermissions: (patch: Partial<PermissionSettings>) => Promise<void>;
  onDecideApproval: (id: string, decision: 'approve' | 'deny') => Promise<void>;
  onRunCommand: (command: string) => Promise<{ ok?: boolean; blocked?: boolean; requiresApproval?: boolean; output?: string; reason?: string; level?: number }>;
  onVerifyLogs: () => Promise<{ valid: boolean; checkedCount: number; brokenAtId?: string }>;
  onSaveMemory: (payload: {
    key: string;
    value: string;
    category: 'preference' | 'project' | 'fact' | 'rule';
    epistemicStatus: EpistemicStatus;
    confidence?: number;
    source?: string;
  }) => Promise<{ error?: string }>;
  onPatchMemory: (id: string, patch: Partial<MemoryItem>) => Promise<{ error?: string }>;
  onDeleteMemory: (id: string) => Promise<void>;
  onCreateNote: (filename: string, content: string) => Promise<{ error?: string; requiresApproval?: boolean }>;
  onReadFile: (relPath: string) => Promise<{ content?: string; error?: string }>;
  onRequestDeleteFile: (relPath: string) => Promise<void>;
  onCreatePairingCode: () => Promise<void>;
  onRevokeDevice: (id: string) => Promise<void>;
  onExportAndroid: () => Promise<{ error?: string }>;
  onExportTransfer?: () => Promise<{ error?: string; sha256?: string; fileCount?: number }>;
  onRenewSession: () => Promise<void>;
  onLogout: () => Promise<void>;
  onOpenMobileMode: () => void;
  onFetchPipelineHealth?: () => Promise<PipelineHealthSnapshot | null>;
  onResetBreakers?: () => Promise<PipelineHealthSnapshot | null>;
}

const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  speed: 1.0,
  volume: 0.92,
  languagePreference: 'auto',
  gender: 'female',
  wakeWordEnabled: false,
  allowInterrupt: true,
  listeningMode: 'push-to-talk',
  preferredMicId: '',
  preferredSpeakerId: '',
  localTtsFallback: true,
  voiceEngineMode: 'auto',
  lockedLocalVoiceURI: '',
  chimesEnabled: true,
  endpointSilenceMs: 900,
  ttsFirstChunkTimeoutMs: 3000,
};

const LANGUAGE_OPTIONS: Array<{ id: LanguagePreference; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'en-US', label: 'English' },
  { id: 'bn-BD', label: 'Bangla (বাংলা)' },
  { id: 'mixed', label: 'Mixed' },
];

const ALLOWLIST_SNIPPETS = ['whoami', 'uptime', 'date', 'node -v', 'ls notes', 'ls reports'];

function formatUptime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function DesktopPanels(props: DesktopPanelsProps) {
  const { activeTab, state, isSending, onClose } = props;

  // Local form states
  const [chatInput, setChatInput] = useState('');
  const [researchTopic, setResearchTopic] = useState('');
  const [cmdInput, setCmdInput] = useState('');
  const [cmdOutput, setCmdOutput] = useState<{ text: string; tone: 'neutral' | 'warn' | 'danger' } | null>(null);
  const [logCheck, setLogCheck] = useState<{ valid: boolean; checkedCount: number; brokenAtId?: string } | null>(null);
  const [memKey, setMemKey] = useState('');
  const [memVal, setMemVal] = useState('');
  const [memCat, setMemCat] = useState<'preference' | 'project' | 'fact' | 'rule'>('fact');
  const [memStatus, setMemStatus] = useState<EpistemicStatus>('user-reported');
  const [memSource, setMemSource] = useState('');
  const [memConfidence, setMemConfidence] = useState('');
  const [memSearch, setMemSearch] = useState('');
  const [showArchivedMem, setShowArchivedMem] = useState(false);
  const [memError, setMemError] = useState<string | null>(null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [transferMsg, setTransferMsg] = useState<string | null>(null);
  const [noteName, setNoteName] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [fileMsg, setFileMsg] = useState<string | null>(null);
  const [viewingFile, setViewingFile] = useState<{ path: string; content: string } | null>(null);
  const [ownerDraft, setOwnerDraft] = useState(state.config.ownerName);
  const [copiedLink, setCopiedLink] = useState(false);
  const [audioDevices, setAudioDevices] = useState<AudioDeviceLists>({
    microphones: [],
    speakers: [],
    sinkSelectionSupported: false,
  });
  const [pipelineHealth, setPipelineHealth] = useState<PipelineHealthSnapshot | null>(null);
  const [resettingBreakers, setResettingBreakers] = useState(false);

  useEffect(() => {
    if (activeTab !== 'config') return;
    let mounted = true;
    void listAudioDevices().then((lists) => {
      if (mounted) setAudioDevices(lists);
    });
    if (props.onFetchPipelineHealth) {
      void props.onFetchPipelineHealth().then((snap) => {
        if (mounted && snap) setPipelineHealth(snap);
      });
    }
    return () => {
      mounted = false;
    };
  }, [activeTab, props.onFetchPipelineHealth]);

  if (!activeTab) return null;

  const voiceSettings: VoiceSettings = {
    ...DEFAULT_VOICE_SETTINGS,
    ...(state.config.voiceSettings || {}),
  };

  const patchVoiceSettings = (patch: Partial<VoiceSettings>) => {
    void props.onUpdateConfig({
      voiceSettings: {
        ...voiceSettings,
        ...patch,
      },
    });
  };

  const wakeSupported = isLocalWakeWordSupported();

  const pendingApprovals = state.approvals.filter((a) => a.status === 'pending');
  const mobileUrl = `${window.location.origin}/?mode=mobile`;

  const handleChatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = chatInput.trim();
    if (!val || isSending) return;
    setChatInput('');
    await props.onSendMessage(val);
  };

  const handleResearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = researchTopic.trim();
    if (!val) return;
    setResearchTopic('');
    await props.onStartResearch(val);
    onClose();
  };

  const handleCmdSubmit = async (commandText: string) => {
    const val = commandText.trim();
    if (!val) return;
    const res = await props.onRunCommand(val);
    if (res.blocked) {
      setCmdOutput({ text: `BLOCKED (Level 3): ${res.reason || 'Prohibited pattern.'}`, tone: 'danger' });
    } else if (res.requiresApproval) {
      setCmdOutput({
        text: `QUEUED (Level 2): Explicit UI confirmation required. Check Pending Approvals above.`,
        tone: 'warn',
      });
    } else {
      setCmdOutput({ text: res.output || '(no output)', tone: 'neutral' });
    }
  };

  const handleFolderAccess = (folderId: string, access: FolderPermission['access']) => {
    const nextFolders = state.permissions.folders.map((f) =>
      f.id === folderId ? { ...f, access } : f
    );
    void props.onUpdatePermissions({ folders: nextFolders });
  };

  const copyMobileUrl = () => {
    navigator.clipboard?.writeText(mobileUrl).catch(() => {});
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const panelTitles: Record<Exclude<DrawerTab, null>, string> = {
    history: 'CONVERSATION & RESEARCH',
    safety: 'SAFETY & PERMISSIONS',
    config: 'CONFIG & MEMORY',
    android: 'ANDROID COMPANION',
  };

  return (
    <aside
      className="fixed top-12 right-0 bottom-14 z-40 w-full max-w-[460px] bg-[#04070e]/97 border-l border-slate-700/50 flex flex-col shadow-2xl"
      aria-label={panelTitles[activeTab]}
    >
      {/* Panel Header */}
      <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-slate-700/45 shrink-0">
        <div>
          <h2 className="font-display text-[22px] tracking-wide font-bold text-white uppercase leading-none">
            {panelTitles[activeTab]}
          </h2>
          {activeTab === 'safety' && (
            <p className="mt-1 font-mono text-[10px] text-slate-400">
              {pendingApprovals.length} pending approval{pendingApprovals.length === 1 ? '' : 's'} · Owner: {state.config.ownerName}
            </p>
          )}
        </div>
        <button type="button" onClick={onClose} className="hud-btn p-1.5" aria-label="Close panel">
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto monday-scroll px-5 py-4 space-y-6">
        {/* ==================== HISTORY & RESEARCH ==================== */}
        {activeTab === 'history' && (
          <>
            {/* Live Grounded Research Launcher */}
            <form onSubmit={handleResearchSubmit} className="space-y-2 border-b border-slate-800 pb-5">
              <label className="block font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                Launch Live Research Briefing
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={researchTopic}
                  onChange={(e) => setResearchTopic(e.target.value)}
                  placeholder="e.g. Solid-state battery breakthroughs 2026"
                  className="flex-1 bg-[#080d18] border border-slate-700/60 px-3 py-2 text-[13px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
                />
                <button
                  type="submit"
                  disabled={!researchTopic.trim() || state.research.active || state.emergencyStopped}
                  className="hud-btn flex items-center gap-1.5 disabled:opacity-40"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>Run</span>
                </button>
              </div>
              {state.reports.length > 0 && (
                <div className="pt-1 flex flex-wrap gap-2">
                  {state.reports.slice(0, 4).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        props.onPresentReport(r.id);
                        onClose();
                      }}
                      className="text-[11px] font-mono text-slate-300 hover:text-white underline underline-offset-4 decoration-slate-600 hover:decoration-[#ff1f5a]"
                    >
                      Open {r.headline}
                    </button>
                  ))}
                </div>
              )}
            </form>

            {/* Synced Messages */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                  Shared Thread ({state.messages.length})
                </span>
                <button
                  type="button"
                  onClick={() => void props.onClearHistory()}
                  className="font-mono text-[10px] uppercase tracking-[0.1em] text-slate-400 hover:text-[#ff6b93]"
                >
                  Clear Thread
                </button>
              </div>

              <div className="space-y-3">
                {state.messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`border px-3.5 py-2.5 ${
                      msg.role === 'user'
                        ? 'border-slate-700/70 bg-slate-900/50 ml-6'
                        : 'border-slate-800/90 bg-[#070b14] mr-4'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-slate-400 mb-1">
                      <span className={msg.role === 'user' ? 'text-white' : 'text-[#ff6b93]'}>
                        {msg.role === 'user' ? state.config.ownerName.toUpperCase() : 'MONDAY'}
                        {' · '}
                        {msg.source}
                      </span>
                      <span className="tabular-nums">
                        {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    <p className="text-[13px] leading-relaxed text-slate-200 whitespace-pre-wrap">
                      {msg.content}
                    </p>
                    {msg.reportId && (
                      <button
                        type="button"
                        onClick={() => {
                          props.onPresentReport(msg.reportId!);
                          onClose();
                        }}
                        className="mt-2 font-mono text-[10px] uppercase tracking-[0.1em] text-sky-300 hover:text-white underline underline-offset-4"
                      >
                        Present Report on Screen
                      </button>
                    )}
                    {msg.sources && msg.sources.length > 0 && (
                      <div className="mt-2 pt-2 border-t border-slate-800/70 flex flex-wrap gap-x-3 gap-y-1">
                        {msg.sources.map((s, idx) => (
                          <a
                            key={`${s.url}-${idx}`}
                            href={s.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white"
                          >
                            <ExternalLink className="w-2.5 h-2.5" />
                            <span className="max-w-[180px] truncate">{s.title}</span>
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        {/* ==================== SAFETY & PERMISSIONS ==================== */}
        {activeTab === 'safety' && (
          <>
            {/* Pending Level 2 Approval Queue */}
            {pendingApprovals.length > 0 && (
              <div className="space-y-3 border-b border-slate-800 pb-5">
                <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-amber-300">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  <span>Level 2 Confirmation Required ({pendingApprovals.length})</span>
                </div>
                {pendingApprovals.map((apr) => (
                  <div key={apr.id} className="border border-amber-500/45 bg-amber-950/15 p-3.5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-[13px] font-semibold text-white">{apr.action}</h3>
                      {apr.requiresAdmin && (
                        <span className="font-mono text-[10px] text-red-300 uppercase shrink-0">Admin</span>
                      )}
                    </div>
                    <p className="font-mono text-[11px] text-slate-300 break-all">Target: {apr.target}</p>
                    <p className="text-[12px] text-slate-300/90 leading-snug">{apr.consequences}</p>
                    <p className="font-mono text-[10px] text-slate-400">
                      Voice alone cannot confirm Level 2 operations. Choose below:
                    </p>
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void props.onDecideApproval(apr.id, 'approve')}
                        className="hud-btn flex-1 flex items-center justify-center gap-1.5 border-emerald-500/60 text-emerald-200 hover:bg-emerald-500/20"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Approve Once</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void props.onDecideApproval(apr.id, 'deny')}
                        className="hud-btn hud-btn-danger flex-1"
                      >
                        Deny
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Master Permission Toggles */}
            <div className="space-y-2.5 border-b border-slate-800 pb-5">
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                Active Controls
              </div>
              {(
                [
                  { key: 'computerControlEnabled', label: 'Computer Control', desc: 'Master gate for Level 1 & sandbox commands' },
                  { key: 'internetAccessEnabled', label: 'Internet & Web Research', desc: 'Allows Google Search grounded queries' },
                  { key: 'microphoneEnabled', label: 'Microphone Access', desc: 'Allows voice input through the browser mic' },
                  { key: 'allowRoutineFileWrites', label: 'Routine Note Creation', desc: 'Allows Level 1 writes inside Working Notes' },
                ] as const
              ).map((item) => {
                const enabled = state.permissions[item.key];
                return (
                  <div key={item.key} className="flex items-center justify-between gap-4 py-1.5">
                    <div className="min-w-0">
                      <p className="text-[13px] text-slate-100 font-medium">{item.label}</p>
                      <p className="text-[11px] text-slate-400">{item.desc}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void props.onUpdatePermissions({ [item.key]: !enabled })}
                      className={`hud-btn ${enabled ? 'hud-btn-active' : 'opacity-65'}`}
                    >
                      {enabled ? 'Enabled' : 'Disabled'}
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Folder Permissions */}
            <div className="space-y-2.5 border-b border-slate-800 pb-5">
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                Folder Boundaries
              </div>
              <div className="space-y-2">
                {state.permissions.folders.map((folder) => {
                  const isLockedCred = folder.id === 'folder_credentials';
                  return (
                    <div
                      key={folder.id}
                      className="flex items-center justify-between gap-3 py-1.5 border-b border-slate-800/50 last:border-b-0"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-[13px] text-slate-200">
                          {isLockedCred && <Lock className="w-3 h-3 text-[#ff6b93]" />}
                          <span className="truncate">{folder.label}</span>
                        </div>
                        <p className="font-mono text-[10px] text-slate-500">/{folder.relativePath}</p>
                      </div>
                      {isLockedCred ? (
                        <span className="font-mono text-[10px] uppercase text-[#ff6b93]">Locked (L3)</span>
                      ) : (
                        <select
                          value={folder.access}
                          onChange={(e) =>
                            handleFolderAccess(folder.id, e.target.value as FolderPermission['access'])
                          }
                          aria-label={`${folder.label} access`}
                          className="hud-btn bg-[#050911] cursor-pointer"
                        >
                          <option value="none">Blocked</option>
                          <option value="read">Read Only</option>
                          <option value="read-write">Read / Write</option>
                        </select>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Workspace Notes (Level 1 Create / Level 0 Read / Level 2 Delete) */}
            <div className="space-y-2.5 border-b border-slate-800 pb-5">
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400 flex items-center gap-2">
                <FileText className="w-3.5 h-3.5" />
                <span>Authorized Working Files ({state.workspaceFiles.length})</span>
              </div>
              <div className="grid grid-cols-1 gap-2">
                <input
                  type="text"
                  value={noteName}
                  onChange={(e) => setNoteName(e.target.value)}
                  placeholder="Filename (e.g. meeting-notes.md)"
                  className="bg-[#080d18] border border-slate-700/60 px-3 py-1.5 text-[12px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
                />
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={noteBody}
                    onChange={(e) => setNoteBody(e.target.value)}
                    placeholder="Short note content..."
                    className="flex-1 bg-[#080d18] border border-slate-700/60 px-3 py-1.5 text-[12px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      if (!noteName.trim()) return;
                      const out = await props.onCreateNote(noteName.trim(), noteBody);
                      if (out.error) {
                        setFileMsg(out.error);
                      } else if (out.requiresApproval) {
                        setFileMsg('File already exists — Level 2 overwrite approval queued above.');
                      } else {
                        setFileMsg('Saved cleanly in /notes.');
                        setNoteName('');
                        setNoteBody('');
                      }
                    }}
                    className="hud-btn"
                  >
                    Save
                  </button>
                </div>
                {fileMsg && <p className="font-mono text-[10px] text-slate-300">{fileMsg}</p>}
              </div>

              <div className="max-h-36 overflow-y-auto monday-scroll divide-y divide-slate-800/60 border border-slate-800/70">
                {state.workspaceFiles.map((f) => (
                  <div key={f.relativePath} className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]">
                    <button
                      type="button"
                      onClick={async () => {
                        const r = await props.onReadFile(f.relativePath);
                        if (r.content !== undefined) {
                          setViewingFile({ path: f.relativePath, content: r.content });
                        } else {
                          setFileMsg(r.error || 'Could not read file.');
                        }
                      }}
                      className="text-left text-slate-200 hover:text-white truncate flex-1"
                    >
                      {f.relativePath}
                    </button>
                    <span className="font-mono text-[10px] text-slate-500 tabular-nums shrink-0">
                      {f.sizeBytes}B
                    </span>
                    <button
                      type="button"
                      onClick={() => void props.onRequestDeleteFile(f.relativePath)}
                      className="text-slate-500 hover:text-[#ff6b93] shrink-0"
                      title="Request deletion (Level 2 approval)"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
              {viewingFile && (
                <div className="border border-slate-700/60 bg-[#070b14] p-3">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-mono text-[10px] text-slate-400 truncate">{viewingFile.path}</span>
                    <button
                      type="button"
                      onClick={() => setViewingFile(null)}
                      className="font-mono text-[10px] text-slate-400 hover:text-white"
                    >
                      Close
                    </button>
                  </div>
                  <pre className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap max-h-28 overflow-y-auto monday-scroll">
                    {viewingFile.content}
                  </pre>
                </div>
              )}
            </div>

            {/* Safe Command Sandbox */}
            <div className="space-y-2.5 border-b border-slate-800 pb-5">
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400 flex items-center gap-2">
                <Terminal className="w-3.5 h-3.5" />
                <span>Permission-Controlled Command Layer</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ALLOWLIST_SNIPPETS.map((cmd) => (
                  <button
                    key={cmd}
                    type="button"
                    onClick={() => {
                      setCmdInput(cmd);
                      void handleCmdSubmit(cmd);
                    }}
                    className="font-mono text-[10px] border border-slate-700/70 px-2 py-1 text-slate-300 hover:border-white hover:text-white"
                  >
                    {cmd}
                  </button>
                ))}
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={cmdInput}
                  onChange={(e) => setCmdInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCmdSubmit(cmdInput);
                  }}
                  placeholder="Try allowlisted or restricted command"
                  className="flex-1 bg-[#080d18] border border-slate-700/60 px-3 py-1.5 font-mono text-[12px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
                />
                <button type="button" onClick={() => void handleCmdSubmit(cmdInput)} className="hud-btn">
                  Eval
                </button>
              </div>
              {cmdOutput && (
                <pre
                  className={`p-2.5 border font-mono text-[11px] whitespace-pre-wrap break-words max-h-28 overflow-y-auto monday-scroll ${
                    cmdOutput.tone === 'danger'
                      ? 'border-[#ff1f5a]/60 bg-[#ff1f5a]/10 text-[#ff9bb5]'
                      : cmdOutput.tone === 'warn'
                      ? 'border-amber-500/50 bg-amber-950/20 text-amber-200'
                      : 'border-slate-700/60 bg-[#060911] text-slate-200'
                  }`}
                >
                  {cmdOutput.text}
                </pre>
              )}
            </div>

            {/* Tamper-Evident SHA-256 Activity Log */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                  Activity Log ({state.logs.length})
                </span>
                <button
                  type="button"
                  onClick={async () => setLogCheck(await props.onVerifyLogs())}
                  className="hud-btn flex items-center gap-1"
                >
                  <ShieldCheck className="w-3 h-3" />
                  <span>Verify Chain</span>
                </button>
              </div>
              {logCheck && (
                <p className={`font-mono text-[10px] ${logCheck.valid ? 'text-emerald-300' : 'text-[#ff6b93]'}`}>
                  {logCheck.valid
                    ? `Integrity valid across ${logCheck.checkedCount} SHA-256 linked entries.`
                    : `Chain mismatch detected at ${logCheck.brokenAtId}.`}
                </p>
              )}
              <div className="space-y-1.5 max-h-56 overflow-y-auto monday-scroll">
                {state.logs.slice(0, 40).map((entry) => (
                  <div key={entry.id} className="border-b border-slate-800/70 pb-2 text-[11px]">
                    <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                      <span
                        className={
                          entry.level === 3 || entry.approvalStatus === 'blocked'
                            ? 'text-[#ff6b93]'
                            : entry.approvalStatus === 'pending'
                            ? 'text-amber-300'
                            : 'text-slate-300'
                        }
                      >
                        L{entry.level} · {entry.approvalStatus.toUpperCase()}
                      </span>
                      <span className="text-slate-500 tabular-nums">
                        {new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </span>
                    </div>
                    <p className="text-slate-200 mt-0.5">{entry.action}</p>
                    <p className="text-slate-400 text-[10px] truncate">{entry.result}</p>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        {/* ==================== CONFIG & MEMORY ==================== */}
        {activeTab === 'config' && (
          <>
            {/* Owner Identity */}
            <div className="space-y-2.5 border-b border-slate-800 pb-5">
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                Owner Identity
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={ownerDraft}
                  onChange={(e) => setOwnerDraft(e.target.value)}
                  className="flex-1 bg-[#080d18] border border-slate-700/60 px-3 py-1.5 text-[13px] text-slate-100 focus:outline-none focus:border-[#ff1f5a]"
                />
                <button
                  type="button"
                  onClick={() => void props.onUpdateConfig({ ownerName: ownerDraft.trim() || 'Srizon' })}
                  className="hud-btn"
                >
                  Save
                </button>
              </div>
              <div className="flex gap-2">
                {['Srizon', 'Arafat'].map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => {
                      setOwnerDraft(name);
                      void props.onUpdateConfig({ ownerName: name });
                    }}
                    className={`font-mono text-[10px] border px-2 py-1 ${
                      state.config.ownerName === name
                        ? 'border-white text-white'
                        : 'border-slate-700 text-slate-400 hover:text-white'
                    }`}
                  >
                    Use {name}
                  </button>
                ))}
              </div>
            </div>

            {/* Voice Core (Single Established Identity) */}
            <div className="space-y-3.5 border-b border-slate-800 pb-5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                  MONDAY Voice Core
                </span>
                <span className="font-mono text-[10px] text-[#ff8aa8]">
                  Female · Free + Kore
                </span>
              </div>

              <div className="border border-slate-800/90 bg-[#070b14] p-3 space-y-1">
                <p className="text-[12px] text-slate-100 font-medium">
                  Soft, sensual, gentle feminine voice
                </p>
                <p className="text-[11px] text-slate-400 leading-snug">
                  Zero quota waiting: automatically uses your best locked Neural Female browser voice (e.g. Microsoft Sonia Online) whenever Gemini TTS daily quota is exhausted. Male voices are permanently blocked.
                </p>
              </div>

              {/* Voice Engine Mode */}
              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-[0.1em] text-slate-400">
                  Voice Engine Mode
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'auto', label: 'Auto (Free)' },
                      { id: 'free-neural', label: 'Free Only' },
                      { id: 'cloud-only', label: 'Cloud Kore' },
                    ] as Array<{ id: VoiceEngineMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => patchVoiceSettings({ voiceEngineMode: opt.id })}
                      className={`px-2 py-1.5 border font-mono text-[10px] text-center transition-colors ${
                        (voiceSettings.voiceEngineMode || 'auto') === opt.id
                          ? 'border-white bg-white/10 text-white'
                          : 'border-slate-800 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Locked Free Female Voice Picker */}
              <div className="flex items-center justify-between gap-2">
                <label className="text-[12px] text-slate-300 shrink-0" htmlFor="monday-free-voice-select">
                  Free Female Voice
                </label>
                <select
                  id="monday-free-voice-select"
                  value={voiceSettings.lockedLocalVoiceURI || ''}
                  onChange={(e) => {
                    const uri = e.target.value;
                    try {
                      if (uri) localStorage.setItem('monday_locked_female_voice_uri', uri);
                      else localStorage.removeItem('monday_locked_female_voice_uri');
                    } catch {
                      // ignore
                    }
                    patchVoiceSettings({ lockedLocalVoiceURI: uri });
                  }}
                  className="hud-btn bg-[#050911] max-w-[205px] truncate cursor-pointer"
                >
                  <option value="">Auto (Best Neural Female)</option>
                  {listCompatibleFemaleLocalVoices().map((v) => (
                    <option key={v.voiceURI} value={v.voiceURI}>
                      {v.name} ({v.lang})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[13px] text-slate-200">Spoken Replies (TTS)</span>
                <button
                  type="button"
                  onClick={() => void props.onUpdateConfig({ ttsEnabled: !state.config.ttsEnabled })}
                  className={`hud-btn ${state.config.ttsEnabled ? 'hud-btn-active' : ''}`}
                >
                  {state.config.ttsEnabled ? 'On' : 'Off'}
                </button>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[13px] text-slate-200">HUD Chimes (SFX)</span>
                <button
                  type="button"
                  onClick={() =>
                    patchVoiceSettings({ chimesEnabled: voiceSettings.chimesEnabled === false })
                  }
                  className={`hud-btn ${voiceSettings.chimesEnabled !== false ? 'hud-btn-active' : ''}`}
                >
                  {voiceSettings.chimesEnabled !== false ? 'On' : 'Off'}
                </button>
              </div>

              {/* Permanent Female Identity */}
              <div className="flex items-center justify-between">
                <span className="text-[13px] text-slate-200">Voice Identity</span>
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#ff8aa8]">
                  Female · Permanently Locked
                </span>
              </div>

              {/* Language Preference */}
              <div className="space-y-1.5">
                <label className="block font-mono text-[10px] uppercase tracking-[0.1em] text-slate-400">
                  Language Preference
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => patchVoiceSettings({ languagePreference: opt.id })}
                      className={`px-2.5 py-1.5 border font-mono text-[10px] text-left transition-colors ${
                        voiceSettings.languagePreference === opt.id
                          ? 'border-white bg-white/10 text-white'
                          : 'border-slate-800 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Speed & Volume */}
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <div className="flex items-center justify-between font-mono text-[10px] text-slate-400">
                    <span>SPEED</span>
                    <span className="text-slate-200 tabular-nums">{voiceSettings.speed.toFixed(2)}x</span>
                  </div>
                  <input
                    type="range"
                    min={0.75}
                    max={1.35}
                    step={0.05}
                    value={voiceSettings.speed}
                    onChange={(e) => patchVoiceSettings({ speed: Number(e.target.value) })}
                    className="w-full accent-[#ff1f5a]"
                  />
                </label>
                <label className="space-y-1">
                  <div className="flex items-center justify-between font-mono text-[10px] text-slate-400">
                    <span>VOLUME</span>
                    <span className="text-slate-200 tabular-nums">{Math.round(voiceSettings.volume * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={voiceSettings.volume}
                    onChange={(e) => patchVoiceSettings({ volume: Number(e.target.value) })}
                    className="w-full accent-[#ff1f5a]"
                  />
                </label>
              </div>

              {/* Listening Mode & Wake Word */}
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] text-slate-200">Listening Mode</span>
                  <div className="flex gap-1">
                    {(['push-to-talk', 'wake-word'] as ListeningMode[]).map((modeOpt) => (
                      <button
                        key={modeOpt}
                        type="button"
                        onClick={() =>
                          patchVoiceSettings({
                            listeningMode: modeOpt,
                            wakeWordEnabled: modeOpt === 'wake-word' ? true : voiceSettings.wakeWordEnabled,
                          })
                        }
                        className={`hud-btn text-[10px] ${
                          voiceSettings.listeningMode === modeOpt ? 'hud-btn-active' : 'opacity-70'
                        }`}
                      >
                        {modeOpt === 'push-to-talk' ? 'Push-to-Talk' : 'Wake-Word'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <div className="min-w-0 pr-2">
                    <p className="text-[12px] text-slate-200">Wake-Word (“MONDAY”)</p>
                    <p className="text-[10px] text-slate-500">
                      {!wakeSupported
                        ? 'Unavailable in this browser'
                        : props.wakeWordStatus && props.wakeWordStatus !== 'off'
                        ? `Local listener: ${props.wakeWordStatus}`
                        : 'Local only — never streams audio to Gemini'}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={!wakeSupported}
                    onClick={() =>
                      patchVoiceSettings({
                        wakeWordEnabled: !voiceSettings.wakeWordEnabled,
                        listeningMode: !voiceSettings.wakeWordEnabled ? 'wake-word' : 'push-to-talk',
                      })
                    }
                    className={`hud-btn disabled:opacity-40 ${voiceSettings.wakeWordEnabled ? 'hud-btn-active' : ''}`}
                  >
                    {voiceSettings.wakeWordEnabled ? 'On' : 'Off'}
                  </button>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-[12px] text-slate-200">Allow Speaking Interruption</span>
                  <button
                    type="button"
                    onClick={() => patchVoiceSettings({ allowInterrupt: !voiceSettings.allowInterrupt })}
                    className={`hud-btn ${voiceSettings.allowInterrupt ? 'hud-btn-active' : ''}`}
                  >
                    {voiceSettings.allowInterrupt ? 'On' : 'Off'}
                  </button>
                </div>

                <div className="flex items-center justify-between">
                  <div className="min-w-0 pr-2">
                    <p className="text-[12px] text-slate-200">Male Voice Guard</p>
                    <p className="text-[10px] text-slate-500">
                      {(voiceSettings.voiceEngineMode ?? 'auto') === 'cloud-only'
                        ? 'Cloud-only female lock (Kore) — no browser substitute'
                        : 'Female-only lock — male voices blocked across all fallbacks'}
                    </p>
                  </div>
                  <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#ff8aa8]">
                    Blocked
                  </span>
                </div>

                <label className="block space-y-1 pt-0.5">
                  <div className="flex items-center justify-between font-mono text-[10px] text-slate-400">
                    <span>VAD ENDPOINT SILENCE</span>
                    <span className="text-slate-200 tabular-nums">
                      {voiceSettings.endpointSilenceMs ?? 900}ms
                    </span>
                  </div>
                  <input
                    type="range"
                    min={500}
                    max={2200}
                    step={100}
                    value={voiceSettings.endpointSilenceMs ?? 900}
                    onChange={(e) => patchVoiceSettings({ endpointSilenceMs: Number(e.target.value) })}
                    className="w-full accent-[#ff1f5a]"
                  />
                </label>

                <label className="block space-y-1 pt-0.5">
                  <div className="flex items-center justify-between font-mono text-[10px] text-slate-400">
                    <span>CLOUD TTS TIMEOUT</span>
                    <span className="text-slate-200 tabular-nums">
                      {voiceSettings.ttsFirstChunkTimeoutMs ?? 3000}ms
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1000}
                    max={8000}
                    step={250}
                    value={voiceSettings.ttsFirstChunkTimeoutMs ?? 3000}
                    onChange={(e) => patchVoiceSettings({ ttsFirstChunkTimeoutMs: Number(e.target.value) })}
                    className="w-full accent-[#ff1f5a]"
                  />
                </label>
              </div>

              {/* Microphone & Speaker Device Selection */}
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[12px] text-slate-300 shrink-0" htmlFor="monday-mic-select">
                    Microphone
                  </label>
                  <select
                    id="monday-mic-select"
                    value={voiceSettings.preferredMicId}
                    onChange={(e) => patchVoiceSettings({ preferredMicId: e.target.value })}
                    className="hud-btn bg-[#050911] max-w-[210px] truncate cursor-pointer"
                  >
                    <option value="">System Default</option>
                    {audioDevices.microphones.map((m) => (
                      <option key={m.deviceId} value={m.deviceId}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <label className="text-[12px] text-slate-300 shrink-0" htmlFor="monday-spk-select">
                    Speaker Output
                  </label>
                  <select
                    id="monday-spk-select"
                    value={voiceSettings.preferredSpeakerId}
                    disabled={!audioDevices.sinkSelectionSupported}
                    onChange={(e) => patchVoiceSettings({ preferredSpeakerId: e.target.value })}
                    className="hud-btn bg-[#050911] max-w-[210px] truncate cursor-pointer disabled:opacity-45"
                  >
                    <option value="">
                      {audioDevices.sinkSelectionSupported ? 'System Default' : 'Browser Default'}
                    </option>
                    {audioDevices.speakers.map((s) => (
                      <option key={s.deviceId} value={s.deviceId}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
                <p className="font-mono text-[9.5px] text-slate-500 leading-relaxed">
                  Cloud TTS uses the configured Gemini voice provider via a swappable server TtsProvider interface. Fully offline Windows TTS (Piper/Kokoro) requires local installation on your PC.
                </p>
              </div>
            </div>

            {/* Live Host Telemetry (Level 0 Observe) */}
            <div className="space-y-2.5 border-b border-slate-800 pb-5">
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                Host Telemetry (Level 0 Observe)
              </div>
              <div className="grid grid-cols-2 gap-3 font-mono text-[11px] tabular-nums">
                <div className="border border-slate-800/80 p-2.5">
                  <span className="text-slate-500 text-[10px]">CPU LOAD</span>
                  <p className="text-white text-[18px] font-display mt-0.5">{state.telemetry.cpuLoadPct}%</p>
                  <span className="text-slate-400 text-[10px]">{state.telemetry.cpuCores} cores</span>
                </div>
                <div className="border border-slate-800/80 p-2.5">
                  <span className="text-slate-500 text-[10px]">MEMORY</span>
                  <p className="text-white text-[18px] font-display mt-0.5">{state.telemetry.memPct}%</p>
                  <span className="text-slate-400 text-[10px]">
                    {state.telemetry.memUsedGB} / {state.telemetry.memTotalGB} GB
                  </span>
                </div>
              </div>
              <p className="font-mono text-[10px] text-slate-400">
                {state.telemetry.hostname} · {state.telemetry.platform} · Uptime {formatUptime(state.telemetry.uptimeSeconds)}
              </p>
            </div>

            {/* Voice & AI Pipeline Diagnostics */}
            {pipelineHealth && (
              <div className="space-y-2.5 border-b border-slate-800 pb-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                    Voice Pipeline Diagnostics
                  </span>
                  <div className="flex gap-1.5">
                    {props.onFetchPipelineHealth && (
                      <button
                        type="button"
                        onClick={() => {
                          void props.onFetchPipelineHealth?.().then((snap) => {
                            if (snap) setPipelineHealth(snap);
                          });
                        }}
                        className="hud-btn text-[10px]"
                      >
                        Refresh
                      </button>
                    )}
                    {props.onResetBreakers && (
                      <button
                        type="button"
                        disabled={resettingBreakers}
                        onClick={async () => {
                          setResettingBreakers(true);
                          try {
                            const snap = await props.onResetBreakers?.();
                            if (snap) setPipelineHealth(snap);
                          } finally {
                            setResettingBreakers(false);
                          }
                        }}
                        className="hud-btn text-[10px]"
                      >
                        Reset Breakers
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 font-mono text-[10px] tabular-nums">
                  <div className="border border-slate-800/80 p-2">
                    <span className="text-slate-500">AVG FIRST TOKEN</span>
                    <p className="text-white text-[14px] font-display mt-0.5">
                      {pipelineHealth.summary.avgFirstTokenMs !== null ? `${pipelineHealth.summary.avgFirstTokenMs}ms` : '—'}
                    </p>
                  </div>
                  <div className="border border-slate-800/80 p-2">
                    <span className="text-slate-500">AVG FIRST AUDIO</span>
                    <p className="text-white text-[14px] font-display mt-0.5">
                      {pipelineHealth.summary.avgFirstAudioMs !== null ? `${pipelineHealth.summary.avgFirstAudioMs}ms` : '—'}
                    </p>
                  </div>
                  <div className="border border-slate-800/80 p-2">
                    <span className="text-slate-500">AVG AI COMPLETE</span>
                    <p className="text-white text-[14px] font-display mt-0.5">
                      {pipelineHealth.summary.avgAiCompleteMs !== null ? `${pipelineHealth.summary.avgAiCompleteMs}ms` : '—'}
                    </p>
                  </div>
                  <div className="border border-slate-800/80 p-2">
                    <span className="text-slate-500">AVG INTERRUPT</span>
                    <p className="text-white text-[14px] font-display mt-0.5">
                      {pipelineHealth.summary.avgInterruptMs !== null ? `${pipelineHealth.summary.avgInterruptMs}ms` : '—'}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] text-slate-400 tabular-nums">
                  <span>Turns: {pipelineHealth.summary.totalTurns}</span>
                  <span>Model fallback: {pipelineHealth.summary.modelFallbackRatePct}%</span>
                  <span>TTS fails: {pipelineHealth.summary.ttsFailureCount}</span>
                  <span>Search fallback: {pipelineHealth.summary.searchFallbackCount}</span>
                </div>

                <div className="space-y-1.5">
                  {pipelineHealth.providers.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 border border-slate-800/70 px-2.5 py-1.5 font-mono text-[10px]"
                    >
                      <div className="min-w-0">
                        <span className="text-slate-200 truncate block">{p.label}</span>
                        <span className="text-slate-500 uppercase">
                          {p.role}
                          {p.avgLatencyMs !== null ? ` · ${p.avgLatencyMs}ms` : ''}
                          {p.state === 'open' && p.cooldownReason ? ` · ${p.cooldownReason}` : ''}
                          {p.state === 'open' && p.lastStatusCode ? ` (${p.lastStatusCode})` : ''}
                        </span>
                      </div>
                      <span
                        className={`uppercase shrink-0 ${
                          p.state === 'closed'
                            ? 'text-emerald-300'
                            : p.state === 'half-open'
                            ? 'text-amber-300'
                            : 'text-[#ff6b93]'
                        }`}
                      >
                        {p.state === 'open'
                          ? `open (${Math.max(1, Math.ceil((p.cooldownUntil - Date.now()) / 1000))}s)`
                          : p.state}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Authenticated Session Control */}
            {props.authSession && (
              <div className="space-y-2.5 border-b border-slate-800 pb-5">
                <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                  Active Session
                </div>
                <div className="border border-slate-800/80 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                    <span className="text-white uppercase">
                      {props.authSession.role} · {props.authSession.deviceName}
                    </span>
                    <span className="text-slate-400 tabular-nums">
                      exp {new Date(props.authSession.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void props.onRenewSession()}
                      className="hud-btn flex-1 flex items-center justify-center gap-1.5"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Rotate Token</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void props.onLogout()}
                      className="hud-btn hud-btn-danger flex-1 flex items-center justify-center gap-1.5"
                    >
                      <LogOut className="w-3 h-3" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Shared Long-Term Memory (Epistemic Controls) */}
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                  Shared Long-Term Memory ({state.memories.filter((m) => showArchivedMem || !m.archived).length})
                </span>
                <button
                  type="button"
                  onClick={() => setShowArchivedMem((prev) => !prev)}
                  className="font-mono text-[10px] uppercase text-slate-400 hover:text-white"
                >
                  {showArchivedMem ? 'Hide Archived' : 'Show Archived'}
                </button>
              </div>

              <p className="font-mono text-[10px] text-slate-500 leading-relaxed">
                Confidence values are optional and owner-entered (0.0–1.0). Automatic confidence scoring is not implemented.
              </p>

              <input
                type="text"
                value={memSearch}
                onChange={(e) => setMemSearch(e.target.value)}
                placeholder="Search memories by label, value, source, or status..."
                className="w-full bg-[#080d18] border border-slate-700/60 px-3 py-1.5 text-[12px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
              />

              <div className="space-y-2 border border-slate-800/70 p-2.5">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={memKey}
                    onChange={(e) => setMemKey(e.target.value)}
                    placeholder="Memory label"
                    className="flex-1 bg-[#080d18] border border-slate-700/60 px-3 py-1.5 text-[12px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
                  />
                  <select
                    value={memCat}
                    onChange={(e) => setMemCat(e.target.value as typeof memCat)}
                    className="hud-btn bg-[#050911]"
                    aria-label="Memory category"
                  >
                    <option value="fact">Fact</option>
                    <option value="preference">Pref</option>
                    <option value="project">Project</option>
                    <option value="rule">Rule</option>
                  </select>
                </div>
                <input
                  type="text"
                  value={memVal}
                  onChange={(e) => setMemVal(e.target.value)}
                  placeholder="Value synced across Desktop & Android"
                  className="w-full bg-[#080d18] border border-slate-700/60 px-3 py-1.5 text-[12px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
                />
                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={memStatus}
                    onChange={(e) => setMemStatus(e.target.value as EpistemicStatus)}
                    className="hud-btn bg-[#050911] col-span-2"
                    aria-label="Epistemic status"
                  >
                    <option value="user-reported">User Reported</option>
                    <option value="confirmed-fact">Confirmed Fact</option>
                    <option value="direct-observation">Direct Observation</option>
                    <option value="inference">Inference</option>
                    <option value="hypothesis">Hypothesis</option>
                    <option value="unverified">Unverified</option>
                  </select>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={memConfidence}
                    onChange={(e) => setMemConfidence(e.target.value)}
                    placeholder="Conf 0–1"
                    aria-label="Optional confidence score between 0 and 1"
                    className="bg-[#080d18] border border-slate-700/60 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
                  />
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={memSource}
                    onChange={(e) => setMemSource(e.target.value)}
                    placeholder="Source note (optional)"
                    className="flex-1 bg-[#080d18] border border-slate-700/60 px-3 py-1.5 text-[11px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      setMemError(null);
                      if (!memKey.trim() || !memVal.trim()) return;
                      let parsedConf: number | undefined;
                      if (memConfidence.trim() !== '') {
                        const n = Number(memConfidence.trim());
                        if (!Number.isFinite(n) || n < 0 || n > 1) {
                          setMemError('Confidence must be between 0.0 and 1.0 (or blank).');
                          return;
                        }
                        parsedConf = n;
                      }
                      const res = await props.onSaveMemory({
                        key: memKey.trim(),
                        value: memVal.trim(),
                        category: memCat,
                        epistemicStatus: memStatus,
                        confidence: parsedConf,
                        source: memSource.trim() || undefined,
                      });
                      if (res.error) {
                        setMemError(res.error);
                        return;
                      }
                      setMemKey('');
                      setMemVal('');
                      setMemSource('');
                      setMemConfidence('');
                    }}
                    className="hud-btn flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </div>
                {memError && <p className="font-mono text-[10px] text-[#ff9bb5]">{memError}</p>}
              </div>

              <div className="divide-y divide-slate-800/70">
                {state.memories
                  .filter((m) => (showArchivedMem ? true : !m.archived))
                  .filter((m) => {
                    const q = memSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      m.key.toLowerCase().includes(q) ||
                      m.value.toLowerCase().includes(q) ||
                      (m.source || '').toLowerCase().includes(q) ||
                      (m.epistemicStatus || '').toLowerCase().includes(q)
                    );
                  })
                  .map((m) => (
                    <div key={m.id} className={`py-2.5 space-y-1.5 ${m.archived ? 'opacity-60' : ''}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-mono text-[10px] uppercase tracking-[0.08em] text-slate-400">
                            {m.key} · {m.category} · {m.epistemicStatus || 'unverified'}
                            {typeof m.confidence === 'number' ? ` · ${m.confidence.toFixed(2)}` : ''}
                            {m.confirmed ? ' · CONFIRMED' : ''}
                            {m.archived ? ' · ARCHIVED' : ''}
                          </p>
                          <p className="text-[12px] text-slate-200 mt-0.5 leading-snug">{m.value}</p>
                          {m.source && (
                            <p className="font-mono text-[9px] text-slate-500 mt-0.5">
                              src: {m.source}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 font-mono text-[10px]">
                        {props.authSession?.role === 'owner' && !m.confirmed && (
                          <button
                            type="button"
                            onClick={() =>
                              void props.onPatchMemory(m.id, {
                                confirmed: true,
                                epistemicStatus: 'confirmed-fact',
                              })
                            }
                            className="inline-flex items-center gap-1 text-emerald-300 hover:text-white"
                          >
                            <Check className="w-3 h-3" />
                            <span>Confirm</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void props.onPatchMemory(m.id, { archived: !m.archived })}
                          className="inline-flex items-center gap-1 text-slate-400 hover:text-white"
                        >
                          {m.archived ? <RotateCcw className="w-3 h-3" /> : <Archive className="w-3 h-3" />}
                          <span>{m.archived ? 'Restore' : 'Archive'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void props.onDeleteMemory(m.id)}
                          className="inline-flex items-center gap-1 text-slate-500 hover:text-[#ff6b93]"
                          aria-label={`Delete memory ${m.key}`}
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          </>
        )}

        {/* ==================== ANDROID COMPANION ==================== */}
        {activeTab === 'android' && (
          <>
            <div className="space-y-3 border-b border-slate-800 pb-5">
              <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                <Smartphone className="w-3.5 h-3.5" />
                <span>Pair Companion Device</span>
              </div>
              <p className="text-[13px] text-slate-300 leading-relaxed">
                Generate a single-use 6-digit code to connect the Android companion client to this shared host, memory, and safety boundary engine.
              </p>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void props.onCreatePairingCode()}
                  className="hud-btn flex-1 flex items-center justify-center gap-1.5"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Generate Code</span>
                </button>
                <button
                  type="button"
                  onClick={props.onOpenMobileMode}
                  className="hud-btn flex-1"
                >
                  Open Mobile View
                </button>
              </div>

              {state.pairingCode && (
                <div className="border border-[#ff1f5a]/55 bg-[#ff1f5a]/8 p-4 text-center">
                  <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#ff9bb5]">
                    One-Time Pairing Code
                  </p>
                  <p className="mt-1 font-mono text-[34px] font-semibold tracking-[0.26em] text-white tabular-nums">
                    {state.pairingCode.code}
                  </p>
                  <p className="mt-1 font-mono text-[10px] text-slate-400">
                    Expires {new Date(state.pairingCode.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 border border-slate-800 bg-[#070b14] px-3 py-2">
                <span className="font-mono text-[10px] text-slate-300 truncate">{mobileUrl}</span>
                <button
                  type="button"
                  onClick={copyMobileUrl}
                  className="font-mono text-[10px] uppercase text-slate-300 hover:text-white shrink-0"
                >
                  {copiedLink ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>

            {/* Paired Devices List */}
            <div className="space-y-2.5 border-b border-slate-800 pb-5">
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                Paired Devices ({state.devices.length})
              </div>
              {state.devices.length === 0 ? (
                <p className="text-[12px] text-slate-500">
                  No companion devices paired yet. Generate a code above and redeem it in Mobile View or the Android app.
                </p>
              ) : (
                <div className="space-y-2">
                  {state.devices.map((dev) => (
                    <div
                      key={dev.id}
                      className="flex items-center justify-between gap-3 border border-slate-800 p-3"
                    >
                      <div className="min-w-0">
                        <p className="text-[13px] text-white font-medium truncate">{dev.name}</p>
                        <p className="font-mono text-[10px] text-slate-400">
                          {dev.platform} · {dev.status.toUpperCase()}
                        </p>
                      </div>
                      {dev.status !== 'revoked' && (
                        <button
                          type="button"
                          onClick={() => void props.onRevokeDevice(dev.id)}
                          className="hud-btn hud-btn-danger"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Downloadable Kotlin + Jetpack Compose Android Project */}
            <div className="space-y-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                Native Android Source Project
              </div>
              <p className="text-[12px] text-slate-300 leading-relaxed">
                Download the complete Kotlin + Jetpack Compose project archive pre-pointed to this host URL. Open it in Android Studio and build with <span className="font-mono text-white">./gradlew assembleDebug</span> to produce an installable APK.
              </p>
              <button
                type="button"
                onClick={async () => {
                  setExportMsg(null);
                  const res = await props.onExportAndroid();
                  if (res.error) setExportMsg(res.error);
                  else setExportMsg('Downloaded authenticated Android companion source archive.');
                }}
                className="hud-btn w-full flex items-center justify-center gap-2 py-2.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Android Project (.zip)</span>
              </button>
              {exportMsg && <p className="font-mono text-[10px] text-slate-300">{exportMsg}</p>}
              <p className="font-mono text-[10px] text-slate-500 leading-relaxed">
                Note: APK compilation requires Android SDK/Gradle on your machine; this web host cannot compile signed APKs directly inside the browser sandbox.
              </p>
            </div>

            {/* Safe Project Transfer Archive (F:\MONDAY) */}
            {props.onExportTransfer && (
              <div className="space-y-3 pt-5 border-t border-slate-800">
                <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                  Safe Transfer Archive (F:\MONDAY)
                </div>
                <p className="text-[12px] text-slate-300 leading-relaxed">
                  Downloads all updated source files, <span className="font-mono text-white">desktop/</span> Windows wrapper, <span className="font-mono text-white">package.json</span>, <span className="font-mono text-white">bun.lock</span>, Android source zip, deployment guide, manifest, and SHA-256 checksums. Excludes <span className="font-mono text-white">.env</span>, <span className="font-mono text-white">firebase-applet-config.json</span>, <span className="font-mono text-white">data/</span>, secrets, and user files.
                </p>
                <button
                  type="button"
                  onClick={async () => {
                    setTransferMsg('Building verified archive...');
                    const res = await props.onExportTransfer!();
                    if (res.error) {
                      setTransferMsg(res.error);
                    } else {
                      setTransferMsg(
                        `Downloaded monday-safe-transfer.zip (${res.fileCount ?? 0} files). SHA-256: ${res.sha256 || 'verified'}`
                      );
                    }
                  }}
                  className="hud-btn w-full flex items-center justify-center gap-2 py-2.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Safe Transfer (.zip)</span>
                </button>
                {transferMsg && (
                  <p className="font-mono text-[10px] text-slate-300 break-all leading-relaxed">
                    {transferMsg}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Persistent Chat Composer inside History tab */}
      {activeTab === 'history' && (
        <form
          onSubmit={handleChatSubmit}
          className="px-4 py-3 border-t border-slate-700/45 bg-[#03050a] flex gap-2 shrink-0"
        >
          <input
            type="text"
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            placeholder={`Message MONDAY as ${state.config.ownerName}...`}
            disabled={isSending}
            className="flex-1 bg-[#080d18] border border-slate-700/60 px-3 py-2 text-[13px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
          />
          <button
            type="submit"
            disabled={!chatInput.trim() || isSending}
            className="hud-btn px-3 flex items-center gap-1.5 disabled:opacity-40"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{isSending ? '...' : 'Send'}</span>
          </button>
        </form>
      )}
    </aside>
  );
}
