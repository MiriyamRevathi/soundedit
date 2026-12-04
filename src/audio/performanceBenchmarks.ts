import {
  computeCalibratedFftSpectrum,
  measureIntegratedLoudness,
  measureTruePeakOversampled,
} from './analysisEngine';
import { encodeFloatChannelsToWavBuffer } from './wavEncoder';

export interface BenchmarkStageMetric {
  label: string;
  elapsedMs: number;
  audioDurationSec: number;
  realtimeSpeedup: number;
  budgetMs: number;
  withinBudget: boolean;
}

export interface AudioBenchmarkSuiteReport {
  sampleRate: number;
  channels: number;
  durationSec: number;
  totalElapsedMs: number;
  allWithinBudget: boolean;
  stages: BenchmarkStageMetric[];
}

/**
 * Synthesizes deterministic multi-harmonic stereo test PCM for repeatable performance benchmarks.
 */
export function generateBenchmarkStereoPcm(
  durationSec: number = 2,
  sampleRate: number = 48000,
  channels: 1 | 2 = 2
): Float32Array[] {
  const frames = Math.max(1024, Math.round(durationSec * sampleRate));
  const out: Float32Array[] = [];
  for (let ch = 0; ch < channels; ch++) {
    const buf = new Float32Array(frames);
    const freq = ch === 0 ? 440 : 660;
    for (let i = 0; i < frames; i++) {
      const t = i / sampleRate;
      buf[i] = 0.35 * Math.sin(2 * Math.PI * freq * t) + 0.15 * Math.sin(2 * Math.PI * 1993 * t);
    }
    out.push(buf);
  }
  return out;
}

function measureStage(
  label: string,
  audioDurationSec: number,
  budgetMs: number,
  fn: () => void
): BenchmarkStageMetric {
  const t0 = performance.now();
  fn();
  const elapsedMs = Math.max(0.01, performance.now() - t0);
  const realtimeSpeedup = Number(((audioDurationSec * 1000) / elapsedMs).toFixed(2));
  return {
    label,
    elapsedMs: Number(elapsedMs.toFixed(3)),
    audioDurationSec,
    realtimeSpeedup,
    budgetMs,
    withinBudget: elapsedMs <= budgetMs,
  };
}

/**
 * Executes SoundForge's DSP & encoding performance benchmark fixture suite against CI-safe budgets.
 */
export function runAudioPerformanceBenchmarkSuite(options?: {
  durationSec?: number;
  sampleRate?: number;
}): AudioBenchmarkSuiteReport {
  const durationSec = Math.max(0.5, options?.durationSec ?? 2);
  const sampleRate = options?.sampleRate ?? 48000;
  const pcm = generateBenchmarkStereoPcm(durationSec, sampleRate, 2);

  const stages: BenchmarkStageMetric[] = [
    measureStage('fft_4096_blackman_harris', durationSec, 500, () => {
      computeCalibratedFftSpectrum(pcm[0], sampleRate, {
        fftSize: 4096,
        windowType: 'blackman-harris',
      });
    }),
    measureStage('true_peak_4x_oversampling', durationSec, 1500, () => {
      measureTruePeakOversampled(pcm, 4);
    }),
    measureStage('bs1770_lufs_metering', durationSec, 1500, () => {
      measureIntegratedLoudness(pcm, sampleRate);
    }),
    measureStage('wav_24bit_tpdf_encode', durationSec, 1000, () => {
      encodeFloatChannelsToWavBuffer(pcm, sampleRate, 24, { dither: 'tpdf', ditherSeed: 42 });
    }),
  ];

  const totalElapsedMs = Number(
    stages.reduce((acc, s) => acc + s.elapsedMs, 0).toFixed(3)
  );
  return {
    sampleRate,
    channels: pcm.length,
    durationSec,
    totalElapsedMs,
    allWithinBudget: stages.every((s) => s.withinBudget),
    stages,
  };
}
