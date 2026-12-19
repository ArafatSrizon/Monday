import { Mic, MicOff, Play, Square, Volume2, VolumeX, MessageSquare } from 'lucide-react';

interface AudioMeterBarProps {
  audioLevel: number; // 0 to 1
  peakLevel: number; // 0 to 1
  isListening: boolean;
  isSpeaking: boolean;
  muted: boolean;
  micAllowed: boolean;
  emergencyStopped: boolean;
  caption: string;
  captionSpeaker: 'owner' | 'monday' | 'system';
  canReplay?: boolean;
  onReplay?: () => void;
  onToggleMic: () => void;
  onToggleMute: () => void;
  onStopSpeech: () => void;
  onOpenText: () => void;
}

function toDb(level: number): string {
  if (level <= 0.002) return '-48.0';
  const db = 20 * Math.log10(Math.min(1, level));
  return Math.max(-48, Math.min(0, db)).toFixed(1);
}

export function AudioMeterBar({
  audioLevel,
  peakLevel,
  isListening,
  isSpeaking,
  muted,
  micAllowed,
  emergencyStopped,
  caption,
  captionSpeaker,
  canReplay = false,
  onReplay,
  onToggleMic,
  onToggleMute,
  onStopSpeech,
  onOpenText,
}: AudioMeterBarProps) {
  const barCount = 32;
  const activeColor = emergencyStopped
    ? 'bg-red-500/80'
    : isListening
    ? 'bg-[#ff1f5a]'
    : isSpeaking
    ? 'bg-white'
    : 'bg-slate-400/50';

  return (
    <footer className="relative z-30 w-full px-4 sm:px-6 pb-3 pt-2 bg-gradient-to-t from-[#030306] via-[#030306]/90 to-transparent">
      <div className="max-w-[1440px] mx-auto flex flex-col gap-1.5">
        {/* Live transcript / response caption strip */}
        {caption && (
          <div className="flex items-center gap-3 text-[12px] sm:text-[13px] min-w-0">
            <span className="font-mono uppercase tracking-[0.12em] text-[10px] shrink-0 text-[#ff6b93]">
              {captionSpeaker === 'owner' ? 'YOU' : captionSpeaker === 'system' ? 'SYS' : 'MONDAY'}
            </span>
            <p className="truncate text-slate-200/90 leading-snug">{caption}</p>
          </div>
        )}

        {/* Audio meter & controls row matching reference bottom strip */}
        <div className="flex items-center justify-between gap-4 border-t border-slate-700/35 pt-2">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="hidden sm:flex items-end gap-[2px] h-4 w-44 shrink-0" aria-hidden="true">
              {Array.from({ length: barCount }).map((_, idx) => {
                const centerWeight = 1 - Math.abs(idx - barCount / 2) / (barCount / 2);
                const wave = Math.sin(idx * 0.65 + audioLevel * 14) * 0.35 + 0.65;
                const h = Math.max(
                  12,
                  Math.min(100, (audioLevel * 115 + (isSpeaking ? 28 : 4)) * centerWeight * wave)
                );
                return (
                  <span
                    key={idx}
                    className={`flex-1 transition-transform duration-75 ${activeColor}`}
                    style={{
                      height: '100%',
                      transform: `scaleY(${h / 100})`,
                      transformOrigin: 'bottom',
                    }}
                  />
                );
              })}
            </div>

            <div className="font-mono text-[10px] sm:text-[11px] text-slate-400 tabular-nums whitespace-nowrap shrink-0 flex items-center gap-3">
              <span>LVL {toDb(audioLevel)} dB</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span>PK {toDb(peakLevel)} dB</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {canReplay && !isSpeaking && onReplay && (
              <button
                type="button"
                onClick={onReplay}
                className="hud-btn flex items-center gap-1.5 border-[#ff1f5a]/70 text-white"
                title="Play Monday's reply audio"
              >
                <Play className="w-3 h-3 fill-current" />
                <span>Play Reply</span>
              </button>
            )}

            {isSpeaking && (
              <button
                type="button"
                onClick={onStopSpeech}
                className="hud-btn hud-btn-danger flex items-center gap-1.5"
                title="Interrupt speech"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>Stop Speech</span>
              </button>
            )}

            <button
              type="button"
              onClick={onToggleMic}
              disabled={!micAllowed || emergencyStopped}
              className={`hud-btn flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed ${
                isListening ? 'hud-btn-danger' : ''
              }`}
            >
              {isListening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
              <span>{isListening ? 'Listening' : 'Speak'}</span>
            </button>

            <button
              type="button"
              onClick={onOpenText}
              className="hud-btn flex items-center gap-1.5"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Message</span>
            </button>

            <button
              type="button"
              onClick={onToggleMute}
              className={`hud-btn flex items-center gap-1.5 ${muted ? 'hud-btn-active' : ''}`}
            >
              {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              <span>{muted ? 'Muted' : 'Mute'}</span>
            </button>
          </div>
        </div>
      </div>
    </footer>
  );
}
