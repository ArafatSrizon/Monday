import { useState } from 'react';
import { Lock, ShieldCheck, Smartphone } from 'lucide-react';
import type { AuthSessionInfo } from '../../shared/types';

interface AuthGateProps {
  needsBootstrap: boolean;
  usingEnvPasscode: boolean;
  notice?: string | null;
  onAuthenticated: (token: string, session: AuthSessionInfo) => void;
  onSwitchToMobilePairing: () => void;
}

export function AuthGate({
  needsBootstrap,
  usingEnvPasscode,
  notice,
  onAuthenticated,
  onSwitchToMobilePairing,
}: AuthGateProps) {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmed = passcode.trim();
    if (!trimmed) {
      setError('Enter your owner passcode.');
      return;
    }

    if (needsBootstrap) {
      if (trimmed.length < 8) {
        setError('Passcode must be at least 8 characters.');
        return;
      }
      if (trimmed !== confirmPasscode.trim()) {
        setError('Passcodes do not match.');
        return;
      }
    }

    setBusy(true);
    try {
      const endpoint = needsBootstrap ? '/api/auth/bootstrap' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        token?: string;
        session?: AuthSessionInfo;
      };
      if (!res.ok || !data.token || !data.session) {
        setError(data.error || 'Authentication failed.');
        return;
      }
      setPasscode('');
      setConfirmPasscode('');
      onAuthenticated(data.token, data.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach MONDAY host.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen w-screen bg-[#030306] text-slate-100 flex items-center justify-center px-4">
      <div
        className="fixed inset-0 pointer-events-none"
        style={{
          background:
            'radial-gradient(circle at 50% 44%, rgba(255,31,90,0.08) 0%, rgba(12,6,14,0.35) 38%, rgba(3,3,6,1) 74%)',
        }}
      />

      <div className="relative z-10 w-full max-w-sm border border-slate-700/60 bg-[#050811]/95 p-6 shadow-2xl space-y-5">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <h1 className="font-display text-[28px] tracking-[0.14em] font-bold text-white uppercase leading-none">
              MONDAY
            </h1>
            {needsBootstrap ? (
              <ShieldCheck className="w-5 h-5 text-emerald-400" />
            ) : (
              <Lock className="w-5 h-5 text-[#ff4f7d]" />
            )}
          </div>
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-slate-400">
            {needsBootstrap ? 'First-Run Owner Setup' : 'Authenticated Host Access'}
          </p>
        </div>

        <p className="text-[12px] text-slate-300 leading-relaxed">
          {needsBootstrap
            ? 'Set an owner passcode (minimum 8 characters) to lock this MONDAY host. Stored locally as a salted scrypt hash; session tokens live only in browser memory.'
            : usingEnvPasscode
            ? 'Enter the MONDAY_OWNER_PASSCODE configured in your host environment.'
            : 'Enter your owner passcode to unlock voice, shared memory, research, and safety controls.'}
        </p>

        {notice && (
          <p className="border border-amber-500/45 bg-amber-950/20 px-3 py-2 font-mono text-[11px] text-amber-200">
            {notice}
          </p>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label htmlFor="monday-passcode" className="sr-only">
              Owner passcode
            </label>
            <input
              id="monday-passcode"
              type="password"
              autoFocus
              autoComplete={needsBootstrap ? 'new-password' : 'current-password'}
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder={needsBootstrap ? 'Create passcode (8+ chars)' : 'Owner passcode'}
              className="w-full bg-[#080d18] border border-slate-700/70 px-3 py-2.5 text-[13px] text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
            />
          </div>

          {needsBootstrap && (
            <div>
              <label htmlFor="monday-passcode-confirm" className="sr-only">
                Confirm passcode
              </label>
              <input
                id="monday-passcode-confirm"
                type="password"
                autoComplete="new-password"
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="Confirm passcode"
                className="w-full bg-[#080d18] border border-slate-700/70 px-3 py-2.5 text-[13px] text-white placeholder:text-slate-500 focus:outline-none focus:border-[#ff1f5a]"
              />
            </div>
          )}

          {error && (
            <p className="border border-[#ff1f5a]/55 bg-[#ff1f5a]/10 px-3 py-2 font-mono text-[11px] text-[#ff9bb5]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="hud-btn hud-btn-active w-full py-2.5 text-[12px] disabled:opacity-50"
          >
            {busy ? 'Verifying...' : needsBootstrap ? 'Claim Owner Access' : 'Unlock Host'}
          </button>
        </form>

        <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] text-slate-500">Memory-only session token</span>
          <button
            type="button"
            onClick={onSwitchToMobilePairing}
            className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.08em] text-slate-300 hover:text-white"
          >
            <Smartphone className="w-3 h-3" />
            <span>Pair Phone</span>
          </button>
        </div>
      </div>
    </div>
  );
}
