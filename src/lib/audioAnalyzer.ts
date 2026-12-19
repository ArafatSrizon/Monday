import type { AudioMetrics } from '../../shared/types';

export const EMPTY_AUDIO_METRICS: AudioMetrics = {
  rms: 0,
  peak: 0,
  bass: 0,
  mid: 0,
  treble: 0,
  centroid: 0,
  active: false,
};

export interface AudioAnalyzerBuffers {
  timeData: Uint8Array<ArrayBuffer>;
  freqData: Uint8Array<ArrayBuffer>;
  spectrumBins: Float32Array;
}

export function createAnalyzerBuffers(analyser: AnalyserNode, binOutCount = 72): AudioAnalyzerBuffers {
  return {
    timeData: new Uint8Array(analyser.fftSize),
    freqData: new Uint8Array(analyser.frequencyBinCount),
    spectrumBins: new Float32Array(binOutCount),
  };
}

/**
 * Computes real RMS, peak, bass/mid/treble band energy, spectral centroid, and
 * voice activity from a live Web Audio API AnalyserNode (mic input or TTS output).
 * Also writes downsampled per-bin magnitudes (0..1) into `buffers.spectrumBins`.
 */
export function sampleAnalyserMetrics(
  analyser: AnalyserNode,
  buffers: AudioAnalyzerBuffers,
  outMetrics: AudioMetrics,
  gain = 1.0
): AudioMetrics {
  const { timeData, freqData, spectrumBins } = buffers;

  analyser.getByteTimeDomainData(timeData);
  analyser.getByteFrequencyData(freqData);

  // 1. Real time-domain RMS and peak amplitude
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < timeData.length; i++) {
    const v = (timeData[i] - 128) / 128;
    const abs = Math.abs(v);
    if (abs > peak) peak = abs;
    sumSq += v * v;
  }
  const rawRms = Math.sqrt(sumSq / timeData.length);
  const rms = Math.min(1, rawRms * gain);
  const scaledPeak = Math.min(1, peak * gain);

  // 2. Real frequency-domain bands & spectral centroid (brightness)
  const nBins = freqData.length;
  const bassEnd = Math.max(1, Math.floor(nBins * 0.14));
  const midEnd = Math.max(bassEnd + 1, Math.floor(nBins * 0.48));

  let bassSum = 0;
  let midSum = 0;
  let trebleSum = 0;
  let weightedSum = 0;
  let totalMag = 0;

  for (let i = 0; i < nBins; i++) {
    const mag = freqData[i] / 255;
    weightedSum += i * mag;
    totalMag += mag;
    if (i < bassEnd) {
      bassSum += mag;
    } else if (i < midEnd) {
      midSum += mag;
    } else {
      trebleSum += mag;
    }
  }

  const bass = Math.min(1, (bassSum / bassEnd) * gain * 0.9);
  const mid = Math.min(1, (midSum / Math.max(1, midEnd - bassEnd)) * gain * 1.1);
  const treble = Math.min(1, (trebleSum / Math.max(1, nBins - midEnd)) * gain * 1.35);
  const centroid = totalMag > 0.001 ? Math.min(1, weightedSum / (totalMag * Math.max(1, nBins - 1))) : 0;

  // 3. Downsampled spectrum bins for radial visual tick ring (speech band weighted)
  const usefulBins = Math.max(1, Math.floor(nBins * 0.72));
  const outCount = spectrumBins.length;
  for (let i = 0; i < outCount; i++) {
    const start = Math.floor((i / outCount) * usefulBins);
    const end = Math.max(start + 1, Math.floor(((i + 1) / outCount) * usefulBins));
    let acc = 0;
    for (let j = start; j < end && j < nBins; j++) {
      acc += freqData[j] / 255;
    }
    const avg = acc / Math.max(1, end - start);
    // Gentle temporal smoothing for stable visual response without synthetic oscillation
    spectrumBins[i] = spectrumBins[i] * 0.42 + Math.min(1, avg * gain * 0.95) * 0.58;
  }

  outMetrics.rms = rms;
  outMetrics.peak = scaledPeak;
  outMetrics.bass = bass;
  outMetrics.mid = mid;
  outMetrics.treble = treble;
  outMetrics.centroid = centroid;
  outMetrics.active = rms > 0.045 || bass > 0.08 || mid > 0.08;

  return outMetrics;
}

export function resetAudioMetrics(metrics: AudioMetrics, spectrumBins?: Float32Array | null): void {
  metrics.rms = 0;
  metrics.peak = 0;
  metrics.bass = 0;
  metrics.mid = 0;
  metrics.treble = 0;
  metrics.centroid = 0;
  metrics.active = false;
  if (spectrumBins) {
    spectrumBins.fill(0);
  }
}
