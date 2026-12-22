import { ChevronLeft, ChevronRight, ExternalLink, Minimize2, Maximize2, Search, Play, X } from 'lucide-react';
import { useState } from 'react';
import type { FreeSearchResponse, YouTubeVideoItem } from '../../shared/types';

interface MediaHudDockProps {
  youtubeState: {
    query: string;
    videos: YouTubeVideoItem[];
    activeIndex: number;
    searchUrl: string;
  } | null;
  searchState: FreeSearchResponse | null;
  onSelectVideo: (idx: number) => void;
  onCloseYoutube: () => void;
  onCloseSearch: () => void;
}

export function MediaHudDock({
  youtubeState,
  searchState,
  onSelectVideo,
  onCloseYoutube,
  onCloseSearch,
}: MediaHudDockProps) {
  const [minimized, setMinimized] = useState(false);

  if (!youtubeState && !searchState) return null;

  const activeVideo =
    youtubeState && youtubeState.videos.length > 0
      ? youtubeState.videos[youtubeState.activeIndex] || youtubeState.videos[0]
      : null;

  return (
    <div className="fixed inset-x-4 top-16 bottom-20 z-30 pointer-events-none flex flex-col lg:flex-row items-start justify-start gap-4 overflow-hidden">
      {/* Embedded YouTube / Music HUD Player */}
      {youtubeState && (
        <section
          className={`pointer-events-auto hud-frame shadow-2xl flex flex-col overflow-hidden transition-all ${
            minimized ? 'w-full max-w-[340px]' : 'w-full max-w-[680px] max-h-full'
          }`}
          aria-label="YouTube Media Dock"
        >
          <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-slate-800/80 bg-[#05070d]/90">
            <div className="min-w-0 flex items-center gap-2">
              <Play className="w-3.5 h-3.5 text-[#ff1f5a] shrink-0" />
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-slate-300 truncate">
                MEDIA · {youtubeState.query}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {youtubeState.videos.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      onSelectVideo(
                        (youtubeState.activeIndex - 1 + youtubeState.videos.length) % youtubeState.videos.length
                      )
                    }
                    className="hud-btn px-1.5 py-1"
                    title="Previous video"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectVideo((youtubeState.activeIndex + 1) % youtubeState.videos.length)}
                    className="hud-btn px-1.5 py-1"
                    title="Next video"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <a
                href={activeVideo ? activeVideo.url : youtubeState.searchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hud-btn px-2 py-1 flex items-center gap-1"
                title="Open in YouTube"
              >
                <ExternalLink className="w-3 h-3" />
                <span className="hidden sm:inline">Browser</span>
              </a>
              <button
                type="button"
                onClick={() => setMinimized((v) => !v)}
                className="hud-btn px-1.5 py-1"
                title={minimized ? 'Expand player' : 'Minimize player'}
              >
                {minimized ? <Maximize2 className="w-3.5 h-3.5" /> : <Minimize2 className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={onCloseYoutube}
                className="hud-btn px-1.5 py-1 hover:border-[#ff1f5a]/70"
                title="Close player"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {!minimized && (
            <>
              {activeVideo ? (
                <div className="relative w-full aspect-video bg-black">
                  <iframe
                    key={activeVideo.videoId}
                    src={activeVideo.embedUrl}
                    title={activeVideo.title}
                    className="w-full h-full border-0"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                    allowFullScreen
                  />
                </div>
              ) : (
                <div className="p-6 text-center space-y-3 bg-[#04060c]/95">
                  <p className="text-[13px] text-slate-200">
                    Direct YouTube stream lookup was blocked, so I staged a browser link instead.
                  </p>
                  <a
                    href={youtubeState.searchUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hud-btn hud-btn-active inline-flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open “{youtubeState.query}” on YouTube</span>
                  </a>
                </div>
              )}

              {activeVideo && (
                <div className="px-3.5 py-2.5 bg-[#050810]/95 border-t border-slate-800/80 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-white truncate">{activeVideo.title}</p>
                      <p className="font-mono text-[10px] text-slate-400">
                        {activeVideo.channel}
                        {activeVideo.duration ? ` · ${activeVideo.duration}` : ''}
                      </p>
                    </div>
                    <span className="font-mono text-[10px] text-[#ff8aa8] shrink-0">
                      {youtubeState.activeIndex + 1}/{youtubeState.videos.length}
                    </span>
                  </div>

                  {youtubeState.videos.length > 1 && (
                    <div className="flex gap-2 overflow-x-auto pb-1">
                      {youtubeState.videos.map((v, idx) => (
                        <button
                          key={v.videoId}
                          type="button"
                          onClick={() => onSelectVideo(idx)}
                          className={`shrink-0 w-36 text-left border p-1 transition-colors ${
                            idx === youtubeState.activeIndex
                              ? 'border-[#ff1f5a]/80 bg-[#ff1f5a]/10'
                              : 'border-slate-800 bg-[#070b14] hover:border-slate-600'
                          }`}
                        >
                          <img
                            src={v.thumbnail}
                            alt={v.title}
                            className="w-full aspect-video object-cover bg-slate-950"
                            loading="lazy"
                          />
                          <p className="mt-1 text-[10px] text-slate-200 line-clamp-2 leading-tight">{v.title}</p>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {minimized && activeVideo && (
            <div className="px-3.5 py-2 bg-[#050810]/95 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[12px] text-white truncate">{activeVideo.title}</p>
                <p className="font-mono text-[9px] text-slate-400 truncate">{activeVideo.channel}</p>
              </div>
              <span className="font-mono text-[9px] uppercase text-[#ff8aa8] shrink-0">Playing</span>
            </div>
          )}
        </section>
      )}

      {/* Free Web Search Results HUD Panel */}
      {searchState && (
        <section
          className="pointer-events-auto hud-frame shadow-2xl w-full max-w-[440px] max-h-full flex flex-col overflow-hidden"
          aria-label="Free Web Search Results"
        >
          <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-slate-800/80 bg-[#05070d]/90">
            <div className="min-w-0 flex items-center gap-2">
              <Search className="w-3.5 h-3.5 text-sky-300 shrink-0" />
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-slate-300 truncate">
                SEARCH · {searchState.query}
              </span>
            </div>
            <button
              type="button"
              onClick={onCloseSearch}
              className="hud-btn px-1.5 py-1 hover:border-[#ff1f5a]/70"
              title="Close search results"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-3.5 overflow-y-auto space-y-3 bg-[#04060c]/95">
            {searchState.summary && (
              <p className="text-[12px] text-slate-200 leading-relaxed border-l-2 border-[#ff1f5a]/70 pl-2.5">
                {searchState.summary}
              </p>
            )}
            <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-slate-500">
              {searchState.provider} · {searchState.results.length} results
            </p>
            <div className="space-y-2">
              {searchState.results.map((r) => (
                <a
                  key={r.url}
                  href={r.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block border border-slate-800/90 bg-[#070b14] p-2.5 hover:border-slate-500 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-[12px] font-medium text-white leading-snug">{r.title}</p>
                    <ExternalLink className="w-3 h-3 text-slate-500 shrink-0 mt-0.5" />
                  </div>
                  <p className="mt-0.5 font-mono text-[9px] text-sky-300/80 truncate">{r.source}</p>
                  {r.snippet && (
                    <p className="mt-1 text-[11px] text-slate-400 leading-snug line-clamp-3">{r.snippet}</p>
                  )}
                </a>
              ))}
              {searchState.results.length === 0 && (
                <p className="text-[12px] text-slate-400">
                  No direct results returned. Try opening a browser search directly.
                </p>
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
