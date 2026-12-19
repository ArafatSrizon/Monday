import type { ResearchProgress } from '../../shared/types';

interface ResearchAgentCardProps {
  research: ResearchProgress;
  onStop: () => void;
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function ResearchAgentCard({ research, onStop }: ResearchAgentCardProps) {
  const totalSegments = 26;
  const filledSegments = Math.max(
    1,
    Math.min(totalSegments, Math.round((research.progressPct / 100) * totalSegments))
  );

  return (
    <div
      className="hud-frame w-full max-w-[360px] p-5 shadow-2xl"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center justify-between gap-4 font-mono text-[10px] tracking-[0.14em] text-slate-400">
        <span className="text-sky-300/90">RESEARCH · ACTIVE</span>
        <span className="tabular-nums text-slate-300">{formatClock(research.elapsedSec)}</span>
      </div>

      <h2 className="mt-2 font-display text-[32px] leading-none font-bold tracking-wide text-white uppercase">
        {research.topic || 'LIVE BRIEFING'}
      </h2>

      <p className="mt-1.5 font-mono text-[11px] tracking-[0.06em] text-slate-400">
        {research.phase || 'STARTING RESEARCH AGENT'}
      </p>

      {/* Segmented horizontal progress bar */}
      <div className="mt-4 flex items-center gap-[3px] h-2.5" aria-hidden="true">
        {Array.from({ length: totalSegments }).map((_, idx) => (
          <span
            key={idx}
            className={`flex-1 h-full transition-colors duration-200 ${
              idx < filledSegments ? 'bg-slate-100' : 'bg-slate-800/90'
            }`}
          />
        ))}
      </div>

      <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-slate-700/40 pt-3">
        <div className="font-mono text-[10px] tracking-[0.1em] text-slate-300 tabular-nums flex items-center gap-2.5">
          <span>{research.blocksReady} BLOCKS</span>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <span>{research.sourcesFound} SOURCES</span>
        </div>
        <button
          type="button"
          onClick={onStop}
          className="font-mono text-[10px] uppercase tracking-[0.1em] text-[#ff6b93] hover:text-white transition-colors"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
