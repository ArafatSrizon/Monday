/**
 * Synthesized Web Audio chimes inspired by the reference video's subtle
 * futuristic audio feedback (ack blip, research-done chime, HUD-present swell).
 * Runs completely locally with zero network requests or quota.
 */

function safePlay(ctx: AudioContext | null, fn: (ac: AudioContext) => void): void {
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().then(() => fn(ctx)).catch(() => {});
      return;
    }
    fn(ctx);
  } catch {
    // ignore audio chime errors on muted/locked devices
  }
}

export function playAckChime(ctx: AudioContext | null, volume = 0.25): void {
  safePlay(ctx, (ac) => {
    const now = ac.currentTime;
    const gain = ac.createGain();
    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.065);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.02, Math.min(0.18, volume * 0.14)), now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + 0.14);
  });
}

export function playResearchDoneChime(ctx: AudioContext | null, volume = 0.28): void {
  safePlay(ctx, (ac) => {
    const now = ac.currentTime;
    const notes = [523.25, 659.25, 783.99];
    const peak = Math.max(0.02, Math.min(0.16, volume * 0.14));
    notes.forEach((freq, idx) => {
      const start = now + idx * 0.075;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(peak * (1 - idx * 0.15), start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.34);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(start);
      osc.stop(start + 0.36);
    });
  });
}

export function playPresentChime(ctx: AudioContext | null, volume = 0.25): void {
  safePlay(ctx, (ac) => {
    const now = ac.currentTime;
    const peak = Math.max(0.02, Math.min(0.14, volume * 0.12));
    const freqs = [392.0, 587.33];
    freqs.forEach((freq, idx) => {
      const start = now + idx * 0.04;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.12, start + 0.22);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(peak, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(start);
      osc.stop(start + 0.34);
    });
  });
}
