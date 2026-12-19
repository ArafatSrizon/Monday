import { OctagonX, RotateCcw } from 'lucide-react';

interface EmergencyStopBannerProps {
  reason: string | null;
  onResume: () => void;
}

export function EmergencyStopBanner({ reason, onResume }: EmergencyStopBannerProps) {
  return (
    <div
      className="fixed top-14 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-xl border border-[#ff1f5a] bg-[#16040a]/96 px-4 py-3 shadow-2xl flex flex-wrap items-center justify-between gap-3"
      role="alert"
    >
      <div className="flex items-start gap-3 min-w-0">
        <OctagonX className="w-5 h-5 text-[#ff1f5a] shrink-0 mt-0.5" />
        <div className="min-w-0">
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#ff6b93] font-semibold">
            Emergency Stop Active
          </p>
          <p className="text-[12px] text-slate-200 leading-snug mt-0.5">
            {reason || 'All speech, pending actions, and computer control have been halted.'}
          </p>
        </div>
      </div>

      <button
        type="button"
        onClick={onResume}
        className="hud-btn flex items-center gap-1.5 border-white/60 text-white hover:bg-white/15"
      >
        <RotateCcw className="w-3.5 h-3.5" />
        <span>Resume System</span>
      </button>
    </div>
  );
}
