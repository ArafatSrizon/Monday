import { useEffect, useRef, type MutableRefObject } from 'react';
import type { AudioMetrics } from '../../shared/types';

export type CoreMode = 'tilted' | 'frontal' | 'docked';
export type CoreStatus = 'idle' | 'listening' | 'thinking' | 'speaking' | 'interrupted' | 'error' | 'stopped';

interface MondayCoreProps {
  mode: CoreMode;
  status: CoreStatus;
  audioLevel: number; // 0 to 1
  audioMetricsRef?: MutableRefObject<AudioMetrics>;
  spectrumBinsRef?: MutableRefObject<Float32Array | null>;
  compact?: boolean;
  onClick?: () => void;
  ariaLabel?: string;
}

interface Particle {
  angle: number;
  radiusFactor: number;
  zOffset: number;
  speed: number;
  size: number;
  tint: 'white' | 'crimson' | 'pink';
  phase: number;
}

const PARTICLE_COUNT = 120;

function createParticles(): Particle[] {
  const arr: Particle[] = [];
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const r = Math.random();
    arr.push({
      angle: Math.random() * Math.PI * 2,
      radiusFactor: 0.72 + Math.random() * 0.96,
      zOffset: (Math.random() - 0.5) * 1.15,
      speed: (0.08 + Math.random() * 0.24) * (i % 2 === 0 ? 1 : -1),
      size: 0.7 + Math.random() * 1.85,
      tint: r > 0.62 ? 'white' : r > 0.25 ? 'crimson' : 'pink',
      phase: Math.random() * Math.PI * 2,
    });
  }
  return arr;
}

export function MondayCore({
  mode,
  status,
  audioLevel,
  audioMetricsRef,
  spectrumBinsRef,
  compact = false,
  onClick,
  ariaLabel = 'Toggle voice interaction with MONDAY',
}: MondayCoreProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<Particle[]>(createParticles());
  const stateRef = useRef({
    mode,
    status,
    audioLevel,
    compact,
  });
  const metricsHolderRef = useRef(audioMetricsRef);
  const spectrumHolderRef = useRef(spectrumBinsRef);

  useEffect(() => {
    stateRef.current = { mode, status, audioLevel, compact };
  }, [mode, status, audioLevel, compact]);

  useEffect(() => {
    metricsHolderRef.current = audioMetricsRef;
    spectrumHolderRef.current = spectrumBinsRef;
  }, [audioMetricsRef, spectrumBinsRef]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let t = 0;
    let curTilt = mode === 'tilted' ? 1 : 0; // 1 = 3D tilted standby, 0 = frontal face
    let curEnergy = 0;
    let lastTs = performance.now();

    const drawEllipseArc = (
      cx: number,
      cy: number,
      rx: number,
      ry: number,
      rotation: number,
      start: number,
      end: number,
      color: string,
      width: number,
      dash: number[] = []
    ) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rotation);
      ctx.beginPath();
      ctx.setLineDash(dash);
      ctx.ellipse(0, 0, Math.max(1, rx), Math.max(1, ry), 0, start, end);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
      ctx.restore();
    };

    const render = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      if (!prefersReduced) {
        t += dt;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(1, Math.round(rect.width * dpr));
      const targetH = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const w = rect.width;
      const h = rect.height;
      ctx.clearRect(0, 0, w, h);

      const { mode: m, status: st, audioLevel: level } = stateRef.current;
      const targetTilt = m === 'tilted' ? 1 : 0;
      curTilt += (targetTilt - curTilt) * Math.min(1, dt * 4.5);

      const liveMetrics = metricsHolderRef.current?.current;
      const realRms = liveMetrics ? liveMetrics.rms : level;
      const realBass = liveMetrics ? liveMetrics.bass : realRms * 0.7;
      const realMid = liveMetrics ? liveMetrics.mid : realRms * 0.6;
      const realTreble = liveMetrics ? liveMetrics.treble : realRms * 0.4;
      const realPeak = liveMetrics ? liveMetrics.peak : realRms;
      const realCentroid = liveMetrics ? liveMetrics.centroid : 0;
      const spectrumBins = spectrumHolderRef.current?.current || null;
      const hasLiveAudio = Boolean(liveMetrics?.active) || realRms > 0.025;

      const baseTargetEnergy =
        st === 'stopped'
          ? 0
          : st === 'error'
          ? 0.24
          : st === 'interrupted'
          ? 0.14
          : st === 'speaking'
          ? Math.max(0.08, realRms * 1.15 + realBass * 0.35)
          : st === 'listening'
          ? Math.max(0.06, realRms * 1.2 + realMid * 0.25)
          : st === 'thinking'
          ? 0.16 + Math.sin(t * 4.2) * 0.08
          : realRms * 0.5;
      curEnergy += (baseTargetEnergy - curEnergy) * Math.min(1, dt * 14);

      const cx = w / 2;
      const cy = h / 2;
      const minDim = Math.min(w, h);
      const baseR = m === 'docked' ? minDim * 0.34 : minDim * 0.23;
      const bassExpand = hasLiveAudio ? realBass * 0.085 + realPeak * 0.03 : 0;
      const pulseR =
        baseR *
        (1 +
          curEnergy * 0.065 +
          bassExpand +
          (st === 'thinking' ? Math.sin(t * 4.2) * 0.025 : 0));

      const accentMain =
        st === 'stopped'
          ? '239, 68, 68'
          : st === 'error'
          ? '244, 63, 94'
          : st === 'interrupted'
          ? '251, 113, 133'
          : '255, 31, 90';
      const accentSoft =
        st === 'stopped'
          ? '248, 113, 113'
          : st === 'error'
          ? '251, 146, 60'
          : '255, 84, 134';
      const accentCore =
        st === 'listening'
          ? '255, 224, 234'
          : st === 'interrupted'
          ? '255, 210, 220'
          : '255, 240, 245';

      // Ambient crimson halo behind core (brightness modulated by real spectral centroid & RMS)
      const halo = ctx.createRadialGradient(cx, cy, pulseR * 0.2, cx, cy, pulseR * 2.1);
      halo.addColorStop(
        0,
        `rgba(${accentMain}, ${Math.min(0.55, 0.2 + curEnergy * 0.22 + realCentroid * 0.08)})`
      );
      halo.addColorStop(0.42, `rgba(${accentMain}, ${Math.min(0.28, 0.08 + curEnergy * 0.1 + realBass * 0.06)})`);
      halo.addColorStop(1, 'rgba(3, 3, 6, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, pulseR * 2.1, 0, Math.PI * 2);
      ctx.fill();

      // Diagonal razor beam axis in 3D tilted standby mode (mirrors reference video 00:00 & 00:20)
      if (curTilt > 0.004) {
        const beamAlpha = curTilt * (st === 'stopped' ? 0.32 : 0.88);
        const beamHalfLen = pulseR * 2.55;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(-0.46);
        ctx.globalCompositeOperation = 'lighter';

        // Helper for an optically seamless elliptical glow layer (no hard caps or rectangular edges)
        const drawBeamGlow = (rx: number, ry: number, stops: Array<[number, string]>) => {
          ctx.save();
          ctx.scale(1, ry / rx);
          const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
          for (const [offset, color] of stops) {
            g.addColorStop(offset, color);
          }
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(0, 0, rx, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        };

        // 1. Wide soft atmospheric bloom
        drawBeamGlow(beamHalfLen, Math.max(8, pulseR * 0.2), [
          [0, `rgba(${accentMain}, ${beamAlpha * 0.22})`],
          [0.24, `rgba(${accentMain}, ${beamAlpha * 0.13})`],
          [0.52, `rgba(${accentMain}, ${beamAlpha * 0.05})`],
          [0.78, `rgba(${accentMain}, ${beamAlpha * 0.015})`],
          [1, `rgba(${accentMain}, 0)`],
        ]);

        // 2. Smooth mid-sheath beam
        drawBeamGlow(beamHalfLen * 0.94, Math.max(3, pulseR * 0.068), [
          [0, `rgba(${accentSoft}, ${beamAlpha * 0.38})`],
          [0.22, `rgba(${accentMain}, ${beamAlpha * 0.24})`],
          [0.52, `rgba(${accentMain}, ${beamAlpha * 0.08})`],
          [0.8, `rgba(${accentMain}, ${beamAlpha * 0.02})`],
          [1, `rgba(${accentMain}, 0)`],
        ]);

        // 3. Tight inner filament halo
        drawBeamGlow(beamHalfLen * 0.86, Math.max(1.4, pulseR * 0.022), [
          [0, `rgba(255, 232, 240, ${beamAlpha * 0.58})`],
          [0.25, `rgba(${accentSoft}, ${beamAlpha * 0.34})`],
          [0.58, `rgba(${accentMain}, ${beamAlpha * 0.11})`],
          [1, `rgba(${accentMain}, 0)`],
        ]);

        // 4. Tapered lenticular razor core (smoothly pinches to zero at both tips)
        const coreLen = beamHalfLen * 0.92;
        const coreThick = Math.max(0.9, pulseR * 0.011);
        const coreGrad = ctx.createLinearGradient(-coreLen, 0, coreLen, 0);
        coreGrad.addColorStop(0, `rgba(${accentMain}, 0)`);
        coreGrad.addColorStop(0.14, `rgba(${accentMain}, ${beamAlpha * 0.22})`);
        coreGrad.addColorStop(0.32, `rgba(${accentSoft}, ${beamAlpha * 0.62})`);
        coreGrad.addColorStop(0.45, `rgba(255, 224, 234, ${beamAlpha * 0.9})`);
        coreGrad.addColorStop(0.5, `rgba(255, 244, 248, ${beamAlpha})`);
        coreGrad.addColorStop(0.55, `rgba(255, 224, 234, ${beamAlpha * 0.9})`);
        coreGrad.addColorStop(0.68, `rgba(${accentSoft}, ${beamAlpha * 0.62})`);
        coreGrad.addColorStop(0.86, `rgba(${accentMain}, ${beamAlpha * 0.22})`);
        coreGrad.addColorStop(1, `rgba(${accentMain}, 0)`);
        ctx.fillStyle = coreGrad;
        ctx.beginPath();
        ctx.moveTo(-coreLen, 0);
        ctx.quadraticCurveTo(0, -coreThick * 1.15, coreLen, 0);
        ctx.quadraticCurveTo(0, coreThick * 1.15, -coreLen, 0);
        ctx.closePath();
        ctx.fill();

        // 5. Subtle central optical hotspot
        drawBeamGlow(pulseR * 0.34, Math.max(2, pulseR * 0.04), [
          [0, `rgba(255, 245, 248, ${beamAlpha * 0.52})`],
          [0.35, `rgba(${accentSoft}, ${beamAlpha * 0.2})`],
          [1, `rgba(${accentMain}, 0)`],
        ]);

        ctx.restore();
      }

      // Compute gyroscopic rings stretching along the diagonal axis in tilted mode
      const axisAngle = -0.46 * curTilt;
      const ringLayers = [
        { offsetZ: -0.92, scale: 0.72, width: 1.0, alpha: 0.32, color: '241, 245, 249', speed: -0.35, dash: [4, 7] },
        { offsetZ: -0.52, scale: 1.24, width: 1.2, alpha: 0.45, color: '255, 255, 255', speed: 0.22, dash: [18, 12] },
        { offsetZ: -0.18, scale: 0.95, width: 2.2, alpha: 0.92, color: accentMain, speed: -0.48, dash: [] },
        { offsetZ: 0.0, scale: 0.86, width: 2.8, alpha: 0.96, color: accentCore, speed: 0.14, dash: [] },
        { offsetZ: 0.04, scale: 1.05, width: 1.8, alpha: 0.72, color: accentSoft, speed: 0.62, dash: [28, 14] },
        { offsetZ: 0.36, scale: 1.15, width: 1.3, alpha: 0.56, color: '248, 250, 252', speed: -0.3, dash: [8, 14] },
        { offsetZ: 0.88, scale: 1.46, width: 1.1, alpha: 0.38, color: accentMain, speed: 0.18, dash: [2, 8] },
      ];

      for (let i = 0; i < ringLayers.length; i++) {
        const layer = ringLayers[i];
        const depthShift = layer.offsetZ * pulseR * 1.18 * curTilt;
        const ringCx = cx + Math.cos(axisAngle) * depthShift;
        const ringCy = cy + Math.sin(axisAngle) * depthShift;
        const rx = pulseR * layer.scale * (1 - curTilt * 0.64);
        const ry = pulseR * layer.scale * (1 + curTilt * 0.04);
        const spin = t * layer.speed + i * 0.6;

        // Glow stroke for main crimson rings
        if (i === 2 || i === 3) {
          ctx.save();
          ctx.shadowColor = `rgba(${accentMain}, 0.92)`;
          ctx.shadowBlur = m === 'docked' ? 12 : 22 + curEnergy * 16;
          drawEllipseArc(
            ringCx,
            ringCy,
            rx,
            ry,
            axisAngle,
            0,
            Math.PI * 2,
            `rgba(${layer.color}, ${layer.alpha})`,
            m === 'docked' ? Math.max(1.2, layer.width * 0.75) : layer.width
          );
          ctx.restore();
        } else {
          // Segmented rotating orbital arcs
          const segStart = spin;
          const segLen = i % 2 === 0 ? Math.PI * 1.35 : Math.PI * 0.92;
          drawEllipseArc(
            ringCx,
            ringCy,
            rx,
            ry,
            axisAngle,
            segStart,
            segStart + segLen,
            `rgba(${layer.color}, ${layer.alpha})`,
            m === 'docked' ? Math.max(0.8, layer.width * 0.7) : layer.width,
            layer.dash
          );
          drawEllipseArc(
            ringCx,
            ringCy,
            rx,
            ry,
            axisAngle,
            segStart + Math.PI * 1.1,
            segStart + Math.PI * 1.62,
            `rgba(${accentSoft}, ${layer.alpha * 0.55})`,
            m === 'docked' ? 0.75 : 1.0,
            [3, 5]
          );
        }
      }

      // Precision radial tick ring driven by real FFT frequency bins when audio is active
      const tickAlpha = 1 - curTilt * 0.68;
      if (tickAlpha > 0.1) {
        const tickCount = m === 'docked' ? 36 : 72;
        const innerTickR = pulseR * 1.12;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(t * (0.06 + realTreble * 0.08));
        for (let i = 0; i < tickCount; i++) {
          const a = (i / tickCount) * Math.PI * 2;
          const major = i % 6 === 0;
          const binIdx = spectrumBins && spectrumBins.length > 0
            ? Math.min(spectrumBins.length - 1, Math.floor((i / tickCount) * spectrumBins.length))
            : -1;
          const mirroredIdx =
            spectrumBins && spectrumBins.length > 0
              ? Math.abs(((i % tickCount) < tickCount / 2 ? i : tickCount - 1 - i))
              : 0;
          const binVal =
            spectrumBins && spectrumBins.length > 0 && (st === 'speaking' || st === 'listening' || hasLiveAudio)
              ? spectrumBins[Math.min(spectrumBins.length - 1, mirroredIdx % spectrumBins.length)] || (binIdx >= 0 ? spectrumBins[binIdx] : 0)
              : 0;
          const idleShimmer =
            st === 'thinking'
              ? (Math.sin(a * 4 + t * 4.5) * 0.5 + 0.5) * 0.35
              : 0;
          const energyMag = st === 'speaking' || st === 'listening' || hasLiveAudio ? binVal : idleShimmer;
          const len =
            (major ? (m === 'docked' ? 6 : 11) : m === 'docked' ? 3 : 5) +
            energyMag * (m === 'docked' ? 12 : 34);
          ctx.strokeStyle = major
            ? `rgba(255, 255, 255, ${tickAlpha * Math.min(0.95, 0.55 + energyMag * 0.4)})`
            : `rgba(${accentSoft}, ${tickAlpha * Math.min(0.95, 0.25 + energyMag * 0.68)})`;
          ctx.lineWidth = major ? 1.4 : 0.9;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * innerTickR, Math.sin(a) * innerTickR);
          ctx.lineTo(Math.cos(a) * (innerTickR + len), Math.sin(a) * (innerTickR + len));
          ctx.stroke();
        }
        ctx.restore();
      }

      // Floating orbital particles around the tilted/frontal field
      const particles = particlesRef.current;
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        const ang = p.angle + t * p.speed;
        const zDepth = p.zOffset * pulseR * 1.35 * curTilt;
        const localX = Math.cos(ang) * pulseR * p.radiusFactor * (1 - curTilt * 0.56);
        const localY = Math.sin(ang) * pulseR * p.radiusFactor;
        const rotX = localX * Math.cos(axisAngle) - localY * Math.sin(axisAngle);
        const rotY = localX * Math.sin(axisAngle) + localY * Math.cos(axisAngle);
        const px = cx + rotX + Math.cos(axisAngle) * zDepth;
        const py = cy + rotY + Math.sin(axisAngle) * zDepth;
        const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(t * 2.1 + p.phase));

        ctx.fillStyle =
          p.tint === 'white'
            ? `rgba(255, 255, 255, ${twinkle * 0.85})`
            : p.tint === 'crimson'
            ? `rgba(${accentMain}, ${twinkle * 0.9})`
            : `rgba(${accentSoft}, ${twinkle * 0.72})`;
        ctx.beginPath();
        ctx.arc(
          px,
          py,
          (m === 'docked' ? p.size * 0.6 : p.size) * (1 + curEnergy * 0.16 + realTreble * 0.25),
          0,
          Math.PI * 2
        );
        ctx.fill();
      }

      // Inner dark aperture disc + glowing MONDAY kinetic wordmark (frontal & docked modes)
      const faceAlpha = 1 - curTilt * 0.94;
      if (faceAlpha > 0.04) {
        const discR = pulseR * 0.82;
        const discGrad = ctx.createRadialGradient(cx, cy, discR * 0.1, cx, cy, discR);
        discGrad.addColorStop(0, `rgba(18, 4, 10, ${0.88 * faceAlpha})`);
        discGrad.addColorStop(0.75, `rgba(5, 3, 7, ${0.95 * faceAlpha})`);
        discGrad.addColorStop(1, `rgba(${accentMain}, ${0.32 * faceAlpha})`);
        ctx.fillStyle = discGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, discR, 0, Math.PI * 2);
        ctx.fill();

        // Crisp inner corner brackets inside the aperture (subtle HUD detail)
        if (m !== 'docked') {
          const bDist = pulseR * 1.48;
          const bSize = 9;
          ctx.strokeStyle = `rgba(226, 232, 240, ${faceAlpha * 0.55})`;
          ctx.lineWidth = 1.25;
          for (const sx of [-1, 1]) {
            for (const sy of [-1, 1]) {
              const bx = cx + sx * bDist;
              const by = cy + sy * bDist;
              ctx.beginPath();
              ctx.moveTo(bx - sx * bSize, by);
              ctx.lineTo(bx, by);
              ctx.lineTo(bx, by - sy * bSize);
              ctx.stroke();
            }
          }
        }

        // Stylized kinetic MONDAY wordmark
        ctx.save();
        ctx.translate(cx, cy);
        ctx.transform(1, 0, -0.14, 1, 0, 0); // subtle kinetic italic slant like reference emblem
        const fontSize = Math.max(12, Math.round(pulseR * (m === 'docked' ? 0.42 : 0.46)));
        ctx.font = `700 ${fontSize}px "Antonio", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        ctx.shadowColor = `rgba(${accentMain}, ${0.9 * faceAlpha})`;
        ctx.shadowBlur = m === 'docked' ? 10 : 18 + curEnergy * 10;
        ctx.fillStyle = `rgba(255, 255, 255, ${faceAlpha})`;
        ctx.fillText('MONDAY', 0, fontSize * 0.04);

        // Razor crimson horizontal slash highlight across wordmark
        ctx.shadowBlur = 0;
        ctx.strokeStyle = `rgba(${accentMain}, ${0.42 * faceAlpha})`;
        ctx.lineWidth = m === 'docked' ? 1 : 1.5;
        ctx.beginPath();
        ctx.moveTo(-fontSize * 1.65, fontSize * 0.04);
        ctx.lineTo(fontSize * 1.65, fontSize * 0.04);
        ctx.stroke();
        ctx.restore();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      className="group relative flex items-center justify-center bg-transparent border-0 p-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ff1f5a]/80 rounded-full w-full h-full"
    >
      <canvas ref={canvasRef} className="w-full h-full block" />
    </button>
  );
}
