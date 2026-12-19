import { useState } from 'react';
import { Download, ExternalLink, Play, Volume2, X, Image as ImageIcon } from 'lucide-react';
import type { BriefingBlock, BriefingReport } from '../../shared/types';

interface BriefingReportHUDProps {
  report: BriefingReport;
  allReports: BriefingReport[];
  onSelectReport: (id: string) => void;
  onClose: () => void;
  onWalkthrough: (report: BriefingReport) => void;
  isSpeaking: boolean;
}

function safeHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function ChartBlock({ block }: { block: BriefingBlock }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const data = block.chartData || [];
  const maxVal = Math.max(1, ...data.map((d) => d.value));

  return (
    <div className="hud-frame p-4 flex flex-col justify-between h-full min-h-[176px]">
      <div>
        <div className="flex items-start justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
            {block.kicker || 'Metrics'}
          </span>
          {hoveredIdx !== null && data[hoveredIdx] && (
            <span className="font-mono text-[10px] text-white tabular-nums">
              {data[hoveredIdx].value}
              {data[hoveredIdx].unit || ''}
            </span>
          )}
        </div>
        <h3 className="mt-1 font-display text-[17px] leading-tight font-bold tracking-wide text-white uppercase">
          {block.title}
        </h3>
      </div>

      {/* Crisp white vertical bars matching reference HUD charts */}
      <div className="mt-3 flex items-end gap-2 h-20 pt-2 border-b border-slate-700/60">
        {data.map((d, idx) => {
          const pct = Math.max(8, Math.round((d.value / maxVal) * 100));
          const isActive = hoveredIdx === idx;
          return (
            <button
              key={`${d.label}-${idx}`}
              type="button"
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              onFocus={() => setHoveredIdx(idx)}
              onBlur={() => setHoveredIdx(null)}
              className="flex-1 h-full flex flex-col justify-end items-center bg-transparent border-0 p-0 cursor-pointer group focus-visible:outline-none"
              aria-label={`${d.label}: ${d.value}${d.unit || ''}`}
            >
              <span
                className={`w-full transition-colors duration-150 ${
                  isActive ? 'bg-[#ff1f5a]' : 'bg-slate-100 group-hover:bg-white'
                }`}
                style={{ height: `${pct}%` }}
              />
            </button>
          );
        })}
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-1">
        {data.map((d, idx) => (
          <span
            key={`${d.label}-lbl-${idx}`}
            className="flex-1 text-center font-mono text-[9px] text-slate-400 truncate tabular-nums"
          >
            {d.label}
          </span>
        ))}
      </div>

      {block.chartNote && (
        <p className="mt-2 text-[11px] leading-snug text-slate-400 line-clamp-2">{block.chartNote}</p>
      )}
    </div>
  );
}

function MediaBlock({ block, isHero }: { block: BriefingBlock; isHero?: boolean }) {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div
      className={`hud-frame overflow-hidden flex flex-col h-full ${
        isHero ? 'min-h-[280px] lg:min-h-[360px]' : 'min-h-[176px]'
      }`}
    >
      <div className="relative flex-1 bg-[#02040a] overflow-hidden min-h-[130px]">
        {block.imageUrl && !imgFailed ? (
          <img
            src={block.imageUrl}
            alt={block.title}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover opacity-90 hover:opacity-100 transition-opacity duration-200"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-slate-900 to-[#030306] text-slate-500 gap-2 p-4">
            <ImageIcon className="w-7 h-7" />
            <span className="font-mono text-[10px] uppercase tracking-[0.12em]">{block.title}</span>
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#03060c] via-black/25 to-transparent pointer-events-none" />
        <div className="absolute bottom-3 left-3 right-3">
          <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-300/90">
            {block.kicker || 'Visual Plate'}
          </p>
          <h3
            className={`font-display font-bold tracking-wide text-white uppercase leading-tight ${
              isHero ? 'text-[28px] sm:text-[34px]' : 'text-[17px]'
            }`}
          >
            {block.title}
          </h3>
        </div>
      </div>
      {block.imageCaption && (
        <div className="px-3.5 py-2.5 border-t border-slate-700/40 bg-[#04070e]">
          <p className="text-[11px] leading-snug text-slate-300/90">{block.imageCaption}</p>
        </div>
      )}
    </div>
  );
}

export function BriefingReportHUD({
  report,
  allReports,
  onSelectReport,
  onClose,
  onWalkthrough,
  isSpeaking,
}: BriefingReportHUDProps) {
  const handleExport = () => {
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${report.headline.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-briefing.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const heroBlock = report.blocks.find((b) => b.span === 'hero') || null;
  const standardBlocks = report.blocks.filter((b) => b !== heroBlock);

  // Organize standard blocks so hero media anchors top-right cleanly like the reference video
  const topLeftBlocks = standardBlocks.slice(0, 2);
  const restBlocks = standardBlocks.slice(2);

  return (
    <section
      className="fixed inset-0 z-20 bg-[#03060c]/96 overflow-y-auto monday-scroll pt-14 pb-28 sm:pb-24 px-4 sm:px-6"
      aria-label={`Briefing report: ${report.headline}`}
    >
      <div className="max-w-[1440px] mx-auto">
        {/* Briefing header toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 mb-5 border-b border-slate-700/45">
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
              <span>{report.blocks.length} BLOCKS</span>
              <span aria-hidden="true">·</span>
              <span>{report.sources.length} SOURCES</span>
              <span aria-hidden="true">·</span>
              <span>{report.isReferenceSample ? 'REFERENCE SAMPLE' : 'LIVE GROUNDED'}</span>
            </div>
            <h1 className="mt-1 font-display text-[30px] sm:text-[38px] font-bold tracking-wide text-white uppercase leading-none">
              {report.headline}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {allReports.length > 1 && (
              <select
                value={report.id}
                onChange={(e) => onSelectReport(e.target.value)}
                aria-label="Switch briefing report"
                className="hud-btn bg-[#050911] pr-6 cursor-pointer"
              >
                {allReports.map((r) => (
                  <option key={r.id} value={r.id} className="bg-[#050911] text-slate-100">
                    {r.headline}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => onWalkthrough(report)}
              className="hud-btn flex items-center gap-1.5"
            >
              {isSpeaking ? <Volume2 className="w-3.5 h-3.5 text-[#ff6b93]" /> : <Play className="w-3.5 h-3.5" />}
              <span>Walk Through</span>
            </button>

            <button
              type="button"
              onClick={handleExport}
              className="hud-btn flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="hud-btn flex items-center gap-1.5"
            >
              <X className="w-3.5 h-3.5" />
              <span>Clear View</span>
            </button>
          </div>
        </div>

        {/* Executive summary line */}
        <p className="mb-5 text-[14px] text-slate-300 max-w-4xl leading-relaxed">{report.summary}</p>

        {/* Top Asymmetric Split: 2 narrative cards left, large Hero Media panel right (matches reference video) */}
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-3.5 items-stretch">
          <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {topLeftBlocks.map((block) => (
              <div key={block.id} className="hud-frame p-4 flex flex-col justify-between min-h-[190px]">
                <div>
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                    {block.kicker || 'Briefing'}
                  </span>
                  <h3 className="mt-1.5 font-display text-[20px] leading-tight font-bold tracking-wide text-white uppercase">
                    {block.title}
                  </h3>
                  <p className="mt-2.5 text-[13px] leading-relaxed text-slate-300">{block.body}</p>
                </div>
                {typeof block.sourceIndex === 'number' && report.sources[block.sourceIndex] && (
                  <div className="mt-3 pt-2 border-t border-slate-800/80 font-mono text-[10px] text-slate-400 truncate">
                    Source: {report.sources[block.sourceIndex].title}
                  </div>
                )}
              </div>
            ))}
          </div>

          {heroBlock && (
            <div className="lg:col-span-2">
              <MediaBlock block={heroBlock} isHero />
            </div>
          )}
        </div>

        {/* Lower 4-column HUD Grid: Charts, Metric Callout, Bullets, Secondary Plates */}
        <div className="mt-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 items-stretch">
          {restBlocks.map((block) => {
            if (block.type === 'chart') {
              return <ChartBlock key={block.id} block={block} />;
            }
            if (block.type === 'media') {
              return <MediaBlock key={block.id} block={block} />;
            }
            if (block.type === 'metric') {
              return (
                <div
                  key={block.id}
                  className="hud-frame p-4 flex flex-col justify-between min-h-[176px]"
                >
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                    {block.kicker || 'Metric'}
                  </span>
                  <div className="my-2">
                    <div className="font-display text-[52px] leading-none font-bold text-white tabular-nums">
                      {block.metricValue}
                    </div>
                    <h3 className="mt-1 font-display text-[15px] tracking-wide uppercase text-slate-200">
                      {block.title}
                    </h3>
                  </div>
                  <p className="text-[11px] leading-snug text-slate-400">{block.metricCaption}</p>
                </div>
              );
            }
            if (block.type === 'list') {
              return (
                <div
                  key={block.id}
                  className="hud-frame p-4 flex flex-col justify-between min-h-[176px]"
                >
                  <div>
                    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                      {block.kicker || 'Signals'}
                    </span>
                    <h3 className="mt-1 font-display text-[18px] leading-tight font-bold tracking-wide text-white uppercase">
                      {block.title}
                    </h3>
                    <ul className="mt-2.5 space-y-1.5 text-[12px] leading-snug text-slate-300">
                      {(block.bullets || []).map((item, idx) => (
                        <li key={idx} className="flex items-start gap-2">
                          <span className="text-slate-500 font-mono text-[10px] mt-0.5 tabular-nums">
                            0{idx + 1}
                          </span>
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              );
            }
            return (
              <div
                key={block.id}
                className="hud-frame p-4 flex flex-col justify-between min-h-[176px]"
              >
                <div>
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-slate-400">
                    {block.kicker || 'Note'}
                  </span>
                  <h3 className="mt-1 font-display text-[18px] leading-tight font-bold tracking-wide text-white uppercase">
                    {block.title}
                  </h3>
                  <p className="mt-2 text-[12px] leading-relaxed text-slate-300">{block.body}</p>
                </div>
              </div>
            );
          })}
        </div>

        {/* Grounded Sources Directory */}
        {report.sources.length > 0 && (
          <div className="mt-5 hud-frame p-4 lg:mr-36">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-slate-400 mb-2.5">
              Grounded Sources ({report.sources.length})
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-2">
              {report.sources.map((src, idx) => {
                const href = safeHref(src.url);
                if (!href) return null;
                return (
                  <a
                    key={`${href}-${idx}`}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 text-[12px] text-slate-300 hover:text-white transition-colors truncate"
                  >
                    <ExternalLink className="w-3 h-3 shrink-0 text-slate-500" />
                    <span className="truncate">{src.title}</span>
                  </a>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
