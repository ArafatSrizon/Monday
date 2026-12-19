import { useState } from 'react';
import {
  Bell,
  Check,
  Mic,
  MicOff,
  Monitor,
  OctagonX,
  Send,
  ShieldAlert,
  Square,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { MondayAppState } from '../../shared/types';
import { MondayCore, type CoreStatus } from './MondayCore';

interface MobileCompanionProps {
  state: MondayAppState;
  authenticated: boolean;
  sessionRole: 'owner' | 'device' | null;
  connected: boolean;
  coreStatus: CoreStatus;
  audioLevel: number;
  isListening: boolean;
  isSpeaking: boolean;
  isSending: boolean;
  pairedDeviceName: string | null;
  onPairWithCode: (code: string, deviceName: string) => Promise<{ ok: boolean; error?: string }>;
  onLogout: () => Promise<void>;
  onSendMessage: (text: string) => Promise<void>;
  onToggleMic: () => void;
  onStopSpeech: () => void;
  onEmergencyStop: () => void;
  onDecideApproval: (id: string, decision: 'approve' | 'deny') => Promise<void>;
  onOpenReport: (reportId: string) => void;
  onExitMobile: () => void;
}

type MobileTab = 'core' | 'chat' | 'approvals' | 'host';

export function MobileCompanion(props: MobileCompanionProps) {
  const { state, authenticated, sessionRole, connected, coreStatus, audioLevel, isListening, isSpeaking, isSending } = props;
  const [tab, setTab] = useState<MobileTab>(authenticated ? 'core' : 'host');
  const [input, setInput] = useState('');
  const [pairCode, setPairCode] = useState('');
  const [deviceName, setDeviceName] = useState('Android Phone');
  const [pairMsg, setPairMsg] = useState<string | null>(null);
  const [notifState, setNotifState] = useState<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  const pendingApprovals = state.approvals.filter((a) => a.status === 'pending');
  const latestReply = [...state.messages].reverse().find((m) => m.role === 'assistant');

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = input.trim();
    if (!val || isSending) return;
    setInput('');
    await props.onSendMessage(val);
    setTab('chat');
  };

  const requestNotifications = async () => {
    if (typeof Notification === 'undefined') {
      setNotifState('unsupported');
      return;
    }
    const perm = await Notification.requestPermission();
    setNotifState(perm);
  };

  return (
    <div className="min-h-screen w-full bg-[#030306] text-slate-100 flex flex-col max-w-md mx-auto border-x border-slate-800/60 relative">
      {/* Compact Top Bar */}
      <header className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-800/80 shrink-0 bg-[#030306]/95">
        <span className="font-display text-[20px] font-bold tracking-wider text-white uppercase">
          MONDAY
        </span>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 font-mono text-[10px] ${
              connected ? 'text-emerald-300' : 'text-amber-300'
            }`}
          >
            {connected ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
            {connected ? 'LINKED' : 'SYNCING'}
          </span>

          <button
            type="button"
            onClick={props.onEmergencyStop}
            className="hud-btn hud-btn-danger px-2 py-1 flex items-center gap-1"
            aria-label="Emergency Stop"
          >
            <OctagonX className="w-3.5 h-3.5" />
            <span>Stop</span>
          </button>
        </div>
      </header>

      {/* Main Mobile Content */}
      <main className="flex-1 overflow-y-auto monday-scroll px-4 py-4 pb-20">
        {!authenticated ? (
          <div className="space-y-4 pt-6">
            <h2 className="font-display text-[24px] font-bold tracking-wide uppercase text-white">
              Pair Companion
            </h2>
            <p className="text-[13px] text-slate-300 leading-relaxed">
              Generate a single-use 6-digit pairing code from the host Desktop UI (<span className="font-mono text-white">Android</span> tab) to establish an authenticated session. Tokens stay in memory only.
            </p>
            <div className="border border-slate-800 p-4 space-y-3">
              <input
                type="text"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="Device name"
                className="w-full bg-[#080d18] border border-slate-700/60 px-3 py-2.5 text-[13px] text-slate-100"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  value={pairCode}
                  onChange={(e) => setPairCode(e.target.value)}
                  placeholder="6-digit host code"
                  className="flex-1 bg-[#080d18] border border-slate-700/60 px-3 py-2.5 font-mono text-[14px] tracking-widest text-slate-100"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const res = await props.onPairWithCode(pairCode, deviceName);
                    setPairMsg(res.ok ? 'Paired securely with host.' : res.error || 'Pairing failed.');
                    if (res.ok) {
                      setPairCode('');
                      setTab('core');
                    }
                  }}
                  className="hud-btn hud-btn-active px-4"
                >
                  Pair
                </button>
              </div>
              {pairMsg && <p className="font-mono text-[11px] text-[#ff9bb5]">{pairMsg}</p>}
            </div>
            <button
              type="button"
              onClick={props.onExitMobile}
              className="hud-btn w-full py-2.5 flex items-center justify-center gap-2"
            >
              <Monitor className="w-4 h-4" />
              <span>Owner Sign In (Desktop)</span>
            </button>
          </div>
        ) : (
          <>
        {tab === 'core' && (
          <div className="flex flex-col items-center justify-center min-h-[calc(100vh-210px)] gap-5">
            <div className="w-64 h-64">
              <MondayCore
                mode={isListening || isSpeaking ? 'frontal' : 'tilted'}
                status={coreStatus}
                audioLevel={audioLevel}
                onClick={isSpeaking ? props.onStopSpeech : props.onToggleMic}
              />
            </div>

            <div className="text-center space-y-1.5 max-w-xs">
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#ff6b93]">
                {state.emergencyStopped
                  ? 'HALTED BY OWNER'
                  : isListening
                  ? 'LISTENING'
                  : isSpeaking
                  ? 'SPEAKING'
                  : isSending
                  ? 'THINKING'
                  : 'READY · ' + state.config.ownerName.toUpperCase()}
              </p>
              {latestReply && (
                <p className="text-[13px] text-slate-300 leading-relaxed line-clamp-4">
                  {latestReply.content}
                </p>
              )}
            </div>

            <div className="flex items-center gap-2.5 w-full">
              <button
                type="button"
                onClick={props.onToggleMic}
                disabled={state.emergencyStopped || !state.permissions.microphoneEnabled}
                className={`hud-btn flex-1 py-3 flex items-center justify-center gap-2 disabled:opacity-40 ${
                  isListening ? 'hud-btn-danger' : ''
                }`}
              >
                {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                <span>{isListening ? 'Listening' : 'Speak'}</span>
              </button>

              {isSpeaking && (
                <button
                  type="button"
                  onClick={props.onStopSpeech}
                  className="hud-btn hud-btn-danger py-3 px-4 flex items-center gap-1.5"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>Halt</span>
                </button>
              )}
            </div>

            <form onSubmit={handleSend} className="flex gap-2 w-full">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask MONDAY from mobile..."
                className="flex-1 bg-[#080d18] border border-slate-700/60 px-3 py-2.5 text-[14px] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
              />
              <button
                type="submit"
                disabled={!input.trim() || isSending}
                className="hud-btn px-3.5 disabled:opacity-40"
                aria-label="Send message"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>

            {pendingApprovals.length > 0 && (
              <button
                type="button"
                onClick={() => setTab('approvals')}
                className="w-full border border-amber-500/50 bg-amber-950/20 px-3 py-2.5 text-left flex items-center justify-between gap-2"
              >
                <span className="text-[12px] text-amber-200 flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4" />
                  {pendingApprovals.length} pending Level 2 approval
                </span>
                <span className="font-mono text-[10px] text-amber-300 uppercase">Review</span>
              </button>
            )}
          </div>
        )}

        {tab === 'chat' && (
          <div className="space-y-3">
            <h2 className="font-display text-[22px] font-bold tracking-wide uppercase text-white">
              Shared History
            </h2>
            <div className="space-y-2.5">
              {state.messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`border px-3 py-2.5 ${
                    msg.role === 'user'
                      ? 'border-slate-700 bg-slate-900/60 ml-6'
                      : 'border-slate-800 bg-[#070b14] mr-4'
                  }`}
                >
                  <div className="flex justify-between font-mono text-[10px] text-slate-400 mb-1">
                    <span className={msg.role === 'user' ? 'text-white' : 'text-[#ff6b93]'}>
                      {msg.role === 'user' ? state.config.ownerName.toUpperCase() : 'MONDAY'} · {msg.source}
                    </span>
                  </div>
                  <p className="text-[13px] leading-relaxed text-slate-200 whitespace-pre-wrap">
                    {msg.content}
                  </p>
                  {msg.reportId && (
                    <button
                      type="button"
                      onClick={() => props.onOpenReport(msg.reportId!)}
                      className="mt-2 font-mono text-[10px] uppercase text-sky-300 underline underline-offset-4"
                    >
                      Open Briefing
                    </button>
                  )}
                </div>
              ))}
            </div>
            <form onSubmit={handleSend} className="flex gap-2 pt-2">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Reply..."
                className="flex-1 bg-[#080d18] border border-slate-700/60 px-3 py-2.5 text-[14px] text-slate-100 focus:outline-none focus:border-[#ff1f5a]"
              />
              <button type="submit" disabled={!input.trim() || isSending} className="hud-btn px-4">
                Send
              </button>
            </form>
          </div>
        )}

        {tab === 'approvals' && (
          <div className="space-y-4">
            <div>
              <h2 className="font-display text-[22px] font-bold tracking-wide uppercase text-white">
                Remote Approvals
              </h2>
              <p className="text-[12px] text-slate-400 mt-1">
                Voice recognition alone cannot authorize Level 2 actions. Confirm through touch controls only.
              </p>
            </div>
            {pendingApprovals.length === 0 ? (
              <div className="border border-slate-800 p-4 text-[13px] text-slate-400">
                No sensitive actions are awaiting confirmation right now.
              </div>
            ) : (
              pendingApprovals.map((apr) => (
                <div key={apr.id} className="border border-amber-500/45 bg-amber-950/15 p-3.5 space-y-2">
                  <p className="text-[14px] font-semibold text-white">{apr.action}</p>
                  <p className="font-mono text-[11px] text-slate-300 break-all">Target: {apr.target}</p>
                  <p className="text-[12px] text-slate-300">{apr.consequences}</p>
                  {sessionRole === 'owner' ? (
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void props.onDecideApproval(apr.id, 'approve')}
                        className="hud-btn flex-1 py-2.5 flex items-center justify-center gap-1 border-emerald-500/60 text-emerald-200"
                      >
                        <Check className="w-4 h-4" />
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => void props.onDecideApproval(apr.id, 'deny')}
                        className="hud-btn hud-btn-danger flex-1 py-2.5"
                      >
                        Deny
                      </button>
                    </div>
                  ) : (
                    <p className="font-mono text-[10px] text-amber-200/90 pt-1">
                      Owner session required on the desktop host to approve or deny Level 2 actions.
                    </p>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'host' && (
          <div className="space-y-4">
            <h2 className="font-display text-[22px] font-bold tracking-wide uppercase text-white">
              Host & Pairing
            </h2>

            {/* Device Pairing */}
            <div className="border border-slate-800 p-3.5 space-y-2.5">
              <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                Device Session
              </p>
              <p className="text-[13px] text-emerald-300">
                Authenticated as {props.pairedDeviceName || (sessionRole === 'owner' ? 'Owner Host Session' : 'Companion Device')}.
              </p>
              <button
                type="button"
                onClick={() => void props.onLogout()}
                className="hud-btn hud-btn-danger w-full py-2"
              >
                {sessionRole === 'device' ? 'Unpair & Sign Out' : 'Sign Out'}
              </button>
            </div>

            {/* Host Status */}
            <div className="border border-slate-800 p-3.5 grid grid-cols-2 gap-3 font-mono text-[11px] tabular-nums">
              <div>
                <span className="text-slate-500 text-[10px]">CPU</span>
                <p className="text-white text-[20px] font-display">{state.telemetry.cpuLoadPct}%</p>
              </div>
              <div>
                <span className="text-slate-500 text-[10px]">RAM</span>
                <p className="text-white text-[20px] font-display">{state.telemetry.memPct}%</p>
              </div>
              <div>
                <span className="text-slate-500 text-[10px]">MEMORIES</span>
                <p className="text-white text-[20px] font-display">{state.memories.length}</p>
              </div>
              <div>
                <span className="text-slate-500 text-[10px]">CONTROL</span>
                <p className="text-white text-[13px] mt-1">
                  {state.permissions.computerControlEnabled ? 'ENABLED' : 'LOCKED'}
                </p>
              </div>
            </div>

            {/* Notifications */}
            <div className="border border-slate-800 p-3.5 flex items-center justify-between gap-3">
              <div>
                <p className="text-[13px] text-white font-medium flex items-center gap-1.5">
                  <Bell className="w-3.5 h-3.5 text-slate-400" />
                  Notifications
                </p>
                <p className="text-[11px] text-slate-400">Status: {notifState}</p>
              </div>
              <button type="button" onClick={requestNotifications} className="hud-btn">
                Enable
              </button>
            </div>

            <button
              type="button"
              onClick={props.onExitMobile}
              className="hud-btn w-full py-2.5 flex items-center justify-center gap-2"
            >
              <Monitor className="w-4 h-4" />
              <span>Return to Desktop Host View</span>
            </button>
          </div>
        )}
          </>
        )}
      </main>

      {/* Bottom Mobile Navigation */}
      {authenticated && (
      <nav className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-md border-t border-slate-800/90 bg-[#030306]/98 grid grid-cols-4 z-30">
        {(
          [
            { id: 'core', label: 'Core' },
            { id: 'chat', label: 'History' },
            { id: 'approvals', label: pendingApprovals.length > 0 ? `Approve (${pendingApprovals.length})` : 'Approvals' },
            { id: 'host', label: 'Host' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`py-3.5 font-mono text-[10px] uppercase tracking-[0.08em] border-t-2 transition-colors ${
              tab === item.id
                ? 'border-[#ff1f5a] text-white'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            {item.label}
          </button>
        ))}
      </nav>
      )}
    </div>
  );
}
