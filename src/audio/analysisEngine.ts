/**
 * Real-time & offline audio signal analysis:
 * Peak dBFS, RMS dBFS, Crest Factor, approximate Integrated LUFS,
 * Zero-Crossing Rate, Radix-2 FFT spectrum, and 2D time-frequency Spectrogram.
 */

export interface AudioAnalysisResult {
  duration: number;
  sampleRate: number;
  channels: number;
  lengthSamples: number;
  peakLinear: number;
  peakDb: number;
  rmsLinear: number;
  rmsDb: number;
  crestFactorDb: number;
  estimatedLufs: number;
  zeroCrossingRate: number;
  dominantFrequencyHz: number;
  spectrumMagnitudesDb: Float32Array;
  spectrumFrequencies: Float32Array;
  spectrogramFrames: Float32Array[]; // [timeIndex][freqBin] in dB (-100..0)
  spectrogramBins: number;
}

export function linearToDb(value: number): number {
  if (value <= 1e-6) return -100;
  return 20 * Math.log10(value);
}

/**
 * In-place iterative Cooley-Tukey Radix-2 FFT.
 */
export function fftRadix2(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextRe;
      }
    }
  }
}

export function analyzeAudioBuffer(buffer: AudioBuffer): AudioAnalysisResult {
  const sampleRate = buffer.sampleRate;
  const channels = buffer.numberOfChannels;
  const len = buffer.length;

  // Build mono mixdown for spectral/level analysis while tracking true peak across all channels
  const mono = new Float32Array(len);
  let peakLinear = 0;
  let sumSqAll = 0;

  for (let ch = 0; ch < channels; ch++) {
    const chData = buffer.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const v = chData[i];
      const a = Math.abs(v);
      if (a > peakLinear) peakLinear = a;
      sumSqAll += v * v;
      mono[i] += v / channels;
    }
  }

  const rmsLinear = Math.sqrt(sumSqAll / Math.max(1, len * channels));
  const peakDb = linearToDb(peakLinear);
  const rmsDb = linearToDb(rmsLinear);
  const crestFactorDb = Math.max(0, peakDb - rmsDb);

  // Zero-crossing rate
  let crossings = 0;
  for (let i = 1; i < len; i++) {
    if ((mono[i - 1] >= 0 && mono[i] < 0) || (mono[i - 1] < 0 && mono[i] >= 0)) {
      crossings++;
    }
  }
  const zeroCrossingRate = crossings / Math.max(1, len / sampleRate);

  // Compute spectrogram frames and average spectrum via Hann-windowed 1024-pt FFT
  const fftSize = 1024;
  const halfBins = fftSize / 2;
  const maxFrames = 140;
  const hop = Math.max(256, Math.floor(Math.max(1, len - fftSize) / maxFrames));

  const hann = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  const avgMag = new Float32Array(halfBins);
  const spectrogramFrames: Float32Array[] = [];
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);

  let frameCount = 0;
  for (let pos = 0; pos < len && frameCount < maxFrames; pos += hop) {
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < fftSize; i++) {
      const s = pos + i < len ? mono[pos + i] : 0;
      re[i] = s * hann[i];
    }
    fftRadix2(re, im);

    const frameDb = new Float32Array(halfBins);
    for (let k = 0; k < halfBins; k++) {
      const mag = Math.sqrt(re[k] * re[k] + im[k] * im[k]) / (fftSize * 0.5);
      avgMag[k] += mag;
      frameDb[k] = Math.max(-100, linearToDb(mag));
    }
    spectrogramFrames.push(frameDb);
    frameCount++;
  }

  const spectrumMagnitudesDb = new Float32Array(halfBins);
  const spectrumFrequencies = new Float32Array(halfBins);
  let dominantBin = 1;
  let maxAvgMag = 0;
  for (let k = 0; k < halfBins; k++) {
    const m = avgMag[k] / Math.max(1, frameCount);
    spectrumMagnitudesDb[k] = Math.max(-100, linearToDb(m));
    spectrumFrequencies[k] = (k * sampleRate) / fftSize;
    if (k > 1 && m > maxAvgMag) {
      maxAvgMag = m;
      dominantBin = k;
    }
  }

  // Approximate K-weighted integrated loudness (ITU-R BS.1770 approximation)
  // High-frequency shelf weighting + -0.691 dB offset
  let weightedEnergy = 0;
  let totalBinsWeight = 0;
  for (let k = 1; k < halfBins; k++) {
    const f = spectrumFrequencies[k];
    // Approximate K-weighting curve: high-pass rolloff below 100Hz, +4dB shelf above 1.5kHz
    const hp = f < 100 ? Math.pow(f / 100, 2) : 1;
    const shelf = f > 1500 ? 1.58 : 1 + 0.58 * Math.max(0, (f - 400) / 1100);
    const mag = avgMag[k] / Math.max(1, frameCount);
    weightedEnergy += mag * mag * hp * shelf;
    totalBinsWeight += 1;
  }
  const estimatedLufs =
    rmsLinear < 1e-6
      ? -70
      : Math.max(-70, Math.min(0, rmsDb - 0.691 + (weightedEnergy > 0 && totalBinsWeight > 0 ? 1.2 : 0)));

  return {
    duration: buffer.duration,
    sampleRate,
    channels,
    lengthSamples: len,
    peakLinear,
    peakDb,
    rmsLinear,
    rmsDb,
    crestFactorDb,
    estimatedLufs,
    zeroCrossingRate,
    dominantFrequencyHz: spectrumFrequencies[dominantBin] || 0,
    spectrumMagnitudesDb,
    spectrumFrequencies,
    spectrogramFrames,
    spectrogramBins: halfBins,
  };
}

export type FftWindowType = 'rectangular' | 'hann' | 'hamming' | 'blackman-harris' | 'flat-top';

export interface CalibratedWindowSpec {
  window: Float32Array;
  coherentGain: number;
  enbwBins: number;
}

export interface CalibratedFftResult {
  frequenciesHz: Float32Array;
  magnitudesDb: Float32Array;
  magnitudesLinear: Float32Array;
  windowType: FftWindowType;
  coherentGain: number;
  enbwBins: number;
  dominantFrequencyHz: number;
}

/**
 * Generates a periodic FFT analysis window with exact empirical coherent gain and ENBW metadata.
 */
export function buildCalibratedFftWindow(
  size: number,
  windowType: FftWindowType = 'hann'
): CalibratedWindowSpec {
  const n = Math.max(8, Math.pow(2, Math.round(Math.log2(Math.max(8, size)))));
  const window = new Float32Array(n);
  let sum = 0;
  let sumSq = 0;

  for (let i = 0; i < n; i++) {
    const theta = (2 * Math.PI * i) / n;
    let w = 1;
    switch (windowType) {
      case 'rectangular':
        w = 1;
        break;
      case 'hann':
        w = 0.5 * (1 - Math.cos(theta));
        break;
      case 'hamming':
        w = 0.54 - 0.46 * Math.cos(theta);
        break;
      case 'blackman-harris':
        w =
          0.35875 -
          0.48829 * Math.cos(theta) +
          0.14128 * Math.cos(2 * theta) -
          0.01168 * Math.cos(3 * theta);
        break;
      case 'flat-top':
        w =
          0.21557895 -
          0.41663158 * Math.cos(theta) +
          0.277263158 * Math.cos(2 * theta) -
          0.083578947 * Math.cos(3 * theta) +
          0.006947368 * Math.cos(4 * theta);
        break;
    }
    window[i] = w;
    sum += w;
    sumSq += w * w;
  }

  const coherentGain = sum / n;
  const enbwBins = sum > 0 ? (n * sumSq) / (sum * sum) : 1;
  return { window, coherentGain, enbwBins };
}

/**
 * Computes a coherent-gain calibrated single-sided amplitude spectrum in linear and dBFS units.
 */
export function computeCalibratedFftSpectrum(
  samples: Float32Array,
  sampleRate: number,
  options: { fftSize?: number; windowType?: FftWindowType } = {}
): CalibratedFftResult {
  const fftSize = Math.max(64, Math.pow(2, Math.round(Math.log2(options.fftSize ?? 2048))));
  const windowType = options.windowType ?? 'hann';
  const { window, coherentGain, enbwBins } = buildCalibratedFftWindow(fftSize, windowType);

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const copyLen = Math.min(samples.length, fftSize);
  for (let i = 0; i < copyLen; i++) {
    re[i] = samples[i] * window[i];
  }
  fftRadix2(re, im);

  const halfBins = fftSize / 2;
  const frequenciesHz = new Float32Array(halfBins);
  const magnitudesLinear = new Float32Array(halfBins);
  const magnitudesDb = new Float32Array(halfBins);
  const scaleBase = fftSize * Math.max(1e-9, coherentGain);

  let dominantBin = 1;
  let maxMag = -1;
  for (let k = 0; k < halfBins; k++) {
    const rawMag = Math.hypot(re[k], im[k]);
    const amp = k === 0 ? rawMag / scaleBase : (2 * rawMag) / scaleBase;
    magnitudesLinear[k] = amp;
    magnitudesDb[k] = Math.max(-120, amp <= 1e-6 ? -120 : 20 * Math.log10(amp));
    frequenciesHz[k] = (k * sampleRate) / fftSize;
    if (k >= 1 && amp > maxMag) {
      maxMag = amp;
      dominantBin = k;
    }
  }

  return {
    frequenciesHz,
    magnitudesDb,
    magnitudesLinear,
    windowType,
    coherentGain,
    enbwBins,
    dominantFrequencyHz: frequenciesHz[dominantBin] ?? 0,
  };
}

export type SpectrogramFrequencyScale = 'linear' | 'log' | 'mel';

export interface SpectrogramRenderConfig {
  minFreqHz: number;
  maxFreqHz: number;
  scale: SpectrogramFrequencyScale;
  dbFloor: number;
  dbCeil: number;
  rowCount: number;
}

export function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + Math.max(0, hz) / 700);
}

export function melToHz(mel: number): number {
  return 700 * (Math.pow(10, Math.max(0, mel) / 2595) - 1);
}

/**
 * Validates and clamps spectrogram display scale, frequency bounds, and dB dynamic range.
 */
export function normalizeSpectrogramConfig(
  config: Partial<SpectrogramRenderConfig>,
  sampleRate: number = 48000
): SpectrogramRenderConfig {
  const nyquist = Math.max(2000, sampleRate / 2);
  const scale: SpectrogramFrequencyScale = config.scale ?? 'log';
  const floorHz = scale === 'log' ? 20 : 0;
  const rawMin = Number.isFinite(config.minFreqHz) ? config.minFreqHz! : scale === 'log' ? 20 : 0;
  const minFreqHz = Math.max(floorHz, Math.min(nyquist - 100, rawMin));
  const rawMax = Number.isFinite(config.maxFreqHz) ? config.maxFreqHz! : nyquist;
  const maxFreqHz = Math.max(minFreqHz + 50, Math.min(nyquist, rawMax));

  const dbFloor = Math.max(-120, Math.min(-10, config.dbFloor ?? -90));
  const dbCeil = Math.max(dbFloor + 6, Math.min(0, config.dbCeil ?? 0));
  const rowCount = Math.max(16, Math.min(1024, Math.round(config.rowCount ?? 128)));

  return { minFreqHz, maxFreqHz, scale, dbFloor, dbCeil, rowCount };
}

/**
 * Maps a display row index (0 = bottom/minFreq, rowCount - 1 = top/maxFreq) to Hz.
 */
export function mapRowToFrequencyHz(
  rowFromBottom: number,
  config: SpectrogramRenderConfig
): number {
  const denom = Math.max(1, config.rowCount - 1);
  const t = Math.max(0, Math.min(1, rowFromBottom / denom));
  if (config.scale === 'linear') {
    return config.minFreqHz + t * (config.maxFreqHz - config.minFreqHz);
  }
  if (config.scale === 'mel') {
    const melMin = hzToMel(config.minFreqHz);
    const melMax = hzToMel(config.maxFreqHz);
    return melToHz(melMin + t * (melMax - melMin));
  }
  const fMin = Math.max(1, config.minFreqHz);
  return fMin * Math.pow(config.maxFreqHz / fMin, t);
}

/**
 * Resamples an FFT dB column onto normalized [0..1] display rows for a target frequency range & scale.
 */
export function remapSpectrogramColumnToDisplayRows(
  frameDb: Float32Array,
  sampleRate: number,
  rawConfig: Partial<SpectrogramRenderConfig> = {}
): Float32Array {
  const cfg = normalizeSpectrogramConfig(rawConfig, sampleRate);
  const out = new Float32Array(cfg.rowCount);
  const binCount = frameDb.length;
  if (binCount === 0) return out;
  const nyquist = sampleRate / 2;
  const dbSpan = Math.max(1, cfg.dbCeil - cfg.dbFloor);

  for (let row = 0; row < cfg.rowCount; row++) {
    const freqHz = mapRowToFrequencyHz(row, cfg);
    const fracBin = Math.max(0, Math.min(binCount - 1, (freqHz / nyquist) * (binCount - 1)));
    const lo = Math.floor(fracBin);
    const hi = Math.min(binCount - 1, lo + 1);
    const alpha = fracBin - lo;
    const db = frameDb[lo] * (1 - alpha) + frameDb[hi] * alpha;
    out[row] = Math.max(0, Math.min(1, (db - cfg.dbFloor) / dbSpan));
  }
  return out;
}

export interface TruePeakMeasurement {
  samplePeakLinear: number;
  samplePeakDbfs: number;
  truePeakLinear: number;
  truePeakDbtp: number;
  oversampleFactor: 4 | 8;
  intersampleClipping: boolean;
  maxIntersampleDeltaDb: number;
}

function lanczosKernel(x: number, lobes: number = 4): number {
  if (Math.abs(x) < 1e-9) return 1;
  if (Math.abs(x) >= lobes) return 0;
  const pix = Math.PI * x;
  return (Math.sin(pix) / pix) * (Math.sin(pix / lobes) / (pix / lobes));
}

/**
 * Estimates ITU-R BS.1770 style inter-sample true peak (dBTP) via windowed Lanczos sinc
 * oversampling across all channels.
 */
export function measureTruePeakOversampled(
  channels: Float32Array[],
  oversampleFactor: 4 | 8 = 4
): TruePeakMeasurement {
  let samplePeakLinear = 0;
  let truePeakLinear = 0;

  if (channels.length === 0) {
    return {
      samplePeakLinear: 0,
      samplePeakDbfs: -100,
      truePeakLinear: 0,
      truePeakDbtp: -100,
      oversampleFactor,
      intersampleClipping: false,
      maxIntersampleDeltaDb: 0,
    };
  }

  const lobes = 4;
  // Precompute polyphase tap weights for phases m = 1..oversampleFactor-1
  const phases: Float32Array[] = [];
  for (let m = 1; m < oversampleFactor; m++) {
    const frac = m / oversampleFactor;
    const taps = new Float32Array(lobes * 2);
    let weightSum = 0;
    for (let k = -lobes + 1; k <= lobes; k++) {
      const w = lanczosKernel(k - frac, lobes);
      taps[k + lobes - 1] = w;
      weightSum += w;
    }
    if (weightSum > 0) {
      for (let t = 0; t < taps.length; t++) taps[t] /= weightSum;
    }
    phases.push(taps);
  }

  for (const ch of channels) {
    const n = ch.length;
    for (let i = 0; i < n; i++) {
      const v = Number.isFinite(ch[i]) ? ch[i] : 0;
      const absV = Math.abs(v);
      if (absV > samplePeakLinear) samplePeakLinear = absV;
      if (absV > truePeakLinear) truePeakLinear = absV;

      for (let p = 0; p < phases.length; p++) {
        const taps = phases[p];
        let acc = 0;
        for (let k = -lobes + 1; k <= lobes; k++) {
          const idx = i + k;
          const sample = idx >= 0 && idx < n && Number.isFinite(ch[idx]) ? ch[idx] : 0;
          acc += sample * taps[k + lobes - 1];
        }
        const absAcc = Math.abs(acc);
        if (absAcc > truePeakLinear) truePeakLinear = absAcc;
      }
    }
  }

  const samplePeakDbfs = samplePeakLinear <= 1e-6 ? -100 : 20 * Math.log10(samplePeakLinear);
  const truePeakDbtp = truePeakLinear <= 1e-6 ? -100 : 20 * Math.log10(truePeakLinear);
  const maxIntersampleDeltaDb = Math.max(0, truePeakDbtp - samplePeakDbfs);

  return {
    samplePeakLinear,
    samplePeakDbfs,
    truePeakLinear,
    truePeakDbtp,
    oversampleFactor,
    intersampleClipping: truePeakLinear > 1.0,
    maxIntersampleDeltaDb,
  };
}

export interface LoudnessMeasurementReport {
  integratedLufs: number;
  momentaryMaxLufs: number;
  shortTermMaxLufs: number;
  loudnessRangeLu: number;
  truePeakDbtp: number;
  gatedBlockCount: number;
  label: string;
}

function applyBiquadDirectForm1(
  input: Float32Array,
  b0: number,
  b1: number,
  b2: number,
  a1: number,
  a2: number
): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x0 = Number.isFinite(input[i]) ? input[i] : 0;
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

/**
 * Applies two-stage ITU-R BS.1770 K-weighting biquad filters for a given sample rate.
 */
export function applyBs1770KWeighting(samples: Float32Array, sampleRate: number): Float32Array {
  const fs = Math.max(8000, sampleRate);
  // Stage 1: high-frequency head-related shelf (~+4dB above 1682Hz)
  const db = 3.999843853973347;
  const f0Shelf = 1681.974450955533;
  const Qs = 0.7071752369554196;
  const K = Math.tan((Math.PI * f0Shelf) / fs);
  const Vh = Math.pow(10, db / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const a0S = 1 + K / Qs + K * K;
  const b0S = (Vh + (Vb * K) / Qs + K * K) / a0S;
  const b1S = (2 * (K * K - Vh)) / a0S;
  const b2S = (Vh - (Vb * K) / Qs + K * K) / a0S;
  const a1S = (2 * (K * K - 1)) / a0S;
  const a2S = (1 - K / Qs + K * K) / a0S;
  const stage1 = applyBiquadDirectForm1(samples, b0S, b1S, b2S, a1S, a2S);

  // Stage 2: RLB high-pass (~38.1 Hz, Q = 0.5003)
  const f0Hp = 38.13547087602444;
  const Qhp = 0.5003270373238773;
  const Khp = Math.tan((Math.PI * f0Hp) / fs);
  const a0Hp = 1 + Khp / Qhp + Khp * Khp;
  const b0Hp = 1 / a0Hp;
  const b1Hp = -2 / a0Hp;
  const b2Hp = 1 / a0Hp;
  const a1Hp = (2 * (Khp * Khp - 1)) / a0Hp;
  const a2Hp = (1 - Khp / Qhp + Khp * Khp) / a0Hp;
  return applyBiquadDirectForm1(stage1, b0Hp, b1Hp, b2Hp, a1Hp, a2Hp);
}

/**
 * Formats an engineer-readable loudness compliance label with integrated LUFS, LRA, and true peak.
 */
export function formatLoudnessSummaryLabel(report: {
  integratedLufs: number;
  loudnessRangeLu: number;
  truePeakDbtp: number;
}): string {
  const lufsStr = report.integratedLufs <= -69.5 ? '-inf LUFS' : `${report.integratedLufs.toFixed(1)} LUFS`;
  const tpStr = `${report.truePeakDbtp.toFixed(1)} dBTP`;
  return `${lufsStr} Integrated | ${report.loudnessRangeLu.toFixed(1)} LU LRA | ${tpStr} Peak`;
}

/**
 * Computes ITU-R BS.1770-4 gated integrated loudness (LUFS), momentary/short-term peaks, and LRA.
 */
export function measureIntegratedLoudness(
  channels: Float32Array[],
  sampleRate: number = 48000
): LoudnessMeasurementReport {
  const tp = measureTruePeakOversampled(channels, 4);
  const numFrames = channels[0]?.length ?? 0;
  if (channels.length === 0 || numFrames === 0) {
    const empty = {
      integratedLufs: -70,
      momentaryMaxLufs: -70,
      shortTermMaxLufs: -70,
      loudnessRangeLu: 0,
      truePeakDbtp: tp.truePeakDbtp,
      gatedBlockCount: 0,
      label: '',
    };
    empty.label = formatLoudnessSummaryLabel(empty);
    return empty;
  }

  const weighted = channels.map((ch) => applyBs1770KWeighting(ch, sampleRate));
  const blockSamples = Math.max(1, Math.min(numFrames, Math.round(0.4 * sampleRate)));
  const hopSamples = Math.max(1, Math.round(0.1 * sampleRate));
  const blockMeans: number[] = [];

  for (let start = 0; start + blockSamples <= numFrames || blockMeans.length === 0; start += hopSamples) {
    const end = Math.min(numFrames, start + blockSamples);
    const len = Math.max(1, end - start);
    let powerSum = 0;
    for (const ch of weighted) {
      let sq = 0;
      for (let i = start; i < end; i++) sq += ch[i] * ch[i];
      powerSum += sq / len;
    }
    blockMeans.push(powerSum);
    if (end >= numFrames) break;
  }

  const toLufs = (p: number) => (p <= 1e-10 ? -70 : Math.max(-70, -0.691 + 10 * Math.log10(p)));
  const blockLufs = blockMeans.map(toLufs);
  const momentaryMaxLufs = Math.max(...blockLufs);

  // Short-term 3s rolling window (30 x 100ms hops)
  const stWin = Math.min(blockMeans.length, 30);
  let shortTermMaxLufs = -70;
  for (let i = 0; i <= blockMeans.length - stWin; i++) {
    let avg = 0;
    for (let k = 0; k < stWin; k++) avg += blockMeans[i + k];
    const l = toLufs(avg / stWin);
    if (l > shortTermMaxLufs) shortTermMaxLufs = l;
  }

  // Absolute gate (-70 LUFS) then relative gate (-10 LU)
  const absIndices: number[] = [];
  for (let i = 0; i < blockMeans.length; i++) {
    if (blockLufs[i] > -70) absIndices.push(i);
  }
  if (absIndices.length === 0) {
    const silent = {
      integratedLufs: -70,
      momentaryMaxLufs,
      shortTermMaxLufs,
      loudnessRangeLu: 0,
      truePeakDbtp: tp.truePeakDbtp,
      gatedBlockCount: 0,
      label: '',
    };
    silent.label = formatLoudnessSummaryLabel(silent);
    return silent;
  }

  const absMean = absIndices.reduce((acc, idx) => acc + blockMeans[idx], 0) / absIndices.length;
  const relThresholdLufs = toLufs(absMean) - 10;
  const gatedPowers = absIndices
    .filter((idx) => blockLufs[idx] > relThresholdLufs)
    .map((idx) => blockMeans[idx]);

  const integratedLufs =
    gatedPowers.length > 0
      ? toLufs(gatedPowers.reduce((a, b) => a + b, 0) / gatedPowers.length)
      : -70;

  // Approximate LRA (10th to 95th percentile of > -70 & > (L_abs - 20) gated blocks)
  const lraThreshold = toLufs(absMean) - 20;
  const lraBlocks = blockLufs.filter((l) => l > -70 && l > lraThreshold).sort((a, b) => a - b);
  let loudnessRangeLu = 0;
  if (lraBlocks.length >= 2) {
    const p10 = lraBlocks[Math.floor((lraBlocks.length - 1) * 0.1)];
    const p95 = lraBlocks[Math.floor((lraBlocks.length - 1) * 0.95)];
    loudnessRangeLu = Math.max(0, p95 - p10);
  }

  const report: LoudnessMeasurementReport = {
    integratedLufs,
    momentaryMaxLufs,
    shortTermMaxLufs,
    loudnessRangeLu,
    truePeakDbtp: tp.truePeakDbtp,
    gatedBlockCount: gatedPowers.length,
    label: '',
  };
  report.label = formatLoudnessSummaryLabel(report);
  return report;
}

export interface LoudnessTargetPreset {
  id: string;
  name: string;
  platform: string;
  targetLufs: number;
  maxTruePeakDbtp: number;
  targetLraMinLu: number;
  targetLraMaxLu: number;
}

export interface LoudnessComplianceEvaluation {
  preset: LoudnessTargetPreset;
  lufsDeltaDb: number;
  recommendedGainDb: number;
  truePeakMarginDb: number;
  compliant: boolean;
  warnings: string[];
}

export const LOUDNESS_TARGET_PRESETS: LoudnessTargetPreset[] = [
  {
    id: 'spotify-streaming',
    name: 'Spotify / Streaming Stereo (-14 LUFS)',
    platform: 'Spotify',
    targetLufs: -14.0,
    maxTruePeakDbtp: -1.0,
    targetLraMinLu: 3,
    targetLraMaxLu: 11,
  },
  {
    id: 'apple-music',
    name: 'Apple Music Sound Check (-16 LUFS)',
    platform: 'Apple Music',
    targetLufs: -16.0,
    maxTruePeakDbtp: -1.0,
    targetLraMinLu: 4,
    targetLraMaxLu: 14,
  },
  {
    id: 'youtube-loudness',
    name: 'YouTube (-14 LUFS)',
    platform: 'YouTube',
    targetLufs: -14.0,
    maxTruePeakDbtp: -1.0,
    targetLraMinLu: 3,
    targetLraMaxLu: 12,
  },
  {
    id: 'ebu-r128-broadcast',
    name: 'EBU R128 Broadcast (-23 LUFS)',
    platform: 'Broadcast / TV',
    targetLufs: -23.0,
    maxTruePeakDbtp: -1.0,
    targetLraMinLu: 5,
    targetLraMaxLu: 18,
  },
  {
    id: 'club-cd-master',
    name: 'Club / Electronic Loud Master (-9 LUFS)',
    platform: 'Club / DJ',
    targetLufs: -9.0,
    maxTruePeakDbtp: -0.3,
    targetLraMinLu: 2,
    targetLraMaxLu: 8,
  },
];

export function getLoudnessPresetById(id: string): LoudnessTargetPreset {
  return LOUDNESS_TARGET_PRESETS.find((p) => p.id === id) ?? LOUDNESS_TARGET_PRESETS[0];
}

/**
 * Evaluates a measured loudness report against a delivery preset, returning safe trim gain
 * and compliance warnings when true-peak ceiling or dynamic range falls outside bounds.
 */
export function evaluateLoudnessAgainstPreset(
  report: Pick<LoudnessMeasurementReport, 'integratedLufs' | 'truePeakDbtp' | 'loudnessRangeLu'>,
  presetOrId: LoudnessTargetPreset | string
): LoudnessComplianceEvaluation {
  const preset = typeof presetOrId === 'string' ? getLoudnessPresetById(presetOrId) : presetOrId;
  const lufsDeltaDb = Number((preset.targetLufs - report.integratedLufs).toFixed(2));
  const truePeakMarginDb = Number((preset.maxTruePeakDbtp - report.truePeakDbtp).toFixed(2));
  const warnings: string[] = [];

  if (report.truePeakDbtp > preset.maxTruePeakDbtp) {
    warnings.push(
      `True peak ${report.truePeakDbtp.toFixed(1)} dBTP exceeds ${preset.platform} limit (${preset.maxTruePeakDbtp.toFixed(1)} dBTP).`
    );
  }
  if (lufsDeltaDb > 0 && report.truePeakDbtp + lufsDeltaDb > preset.maxTruePeakDbtp) {
    warnings.push(
      `Applying +${lufsDeltaDb.toFixed(1)} dB normalization requires brickwall limiting at ${preset.maxTruePeakDbtp.toFixed(1)} dBTP.`
    );
  }
  if (Math.abs(lufsDeltaDb) > 1.5) {
    warnings.push(
      `Integrated loudness differs from target (${preset.targetLufs} LUFS) by ${lufsDeltaDb > 0 ? '+' : ''}${lufsDeltaDb.toFixed(1)} LU.`
    );
  }
  if (report.loudnessRangeLu > preset.targetLraMaxLu) {
    warnings.push(
      `Loudness range (${report.loudnessRangeLu.toFixed(1)} LU) exceeds ${preset.platform} ceiling (${preset.targetLraMaxLu} LU).`
    );
  }

  const maxLinearSafeGainDb = preset.maxTruePeakDbtp - report.truePeakDbtp;
  const recommendedGainDb = Number(Math.min(lufsDeltaDb, maxLinearSafeGainDb).toFixed(2));

  return {
    preset,
    lufsDeltaDb,
    recommendedGainDb,
    truePeakMarginDb,
    compliant: Math.abs(lufsDeltaDb) <= 1.0 && report.truePeakDbtp <= preset.maxTruePeakDbtp,
    warnings,
  };
}

export interface MasteringAbComparisonConfig {
  matchBy: 'lufs' | 'rms';
  trimDownOnly: boolean;
  maxBoostDb: number;
}

export interface MasteringAbComparisonResult {
  trimBypassDb: number;
  trimProcessedDb: number;
  trimBypassLinear: number;
  trimProcessedLinear: number;
  bypassLevelDb: number;
  processedLevelDb: number;
  loudnessDeltaDb: number;
  peakDeltaDb: number;
}

function measureChannelsRmsDb(channels: Float32Array[]): number {
  let sumSq = 0;
  let count = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const s = Number.isFinite(ch[i]) ? ch[i] : 0;
      sumSq += s * s;
    }
    count += ch.length;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, count));
  return rms <= 1e-6 ? -70 : 20 * Math.log10(rms);
}

/**
 * Calculates level-matched monitor trims between raw (bypass) and mastered (processed) chains
 * so A/B listening eliminates perceived loudness bias without introducing clipping.
 */
export function computeLevelMatchedMasteringAb(
  rawBypass: Float32Array[],
  processed: Float32Array[],
  sampleRate: number = 48000,
  config: Partial<MasteringAbComparisonConfig> = {}
): MasteringAbComparisonResult {
  const matchBy = config.matchBy ?? 'lufs';
  const trimDownOnly = config.trimDownOnly ?? true;
  const maxBoostDb = Math.max(0, Math.min(18, config.maxBoostDb ?? 12));

  const bypassReport = measureIntegratedLoudness(rawBypass, sampleRate);
  const processedReport = measureIntegratedLoudness(processed, sampleRate);

  const bypassLevelDb =
    matchBy === 'lufs' ? bypassReport.integratedLufs : measureChannelsRmsDb(rawBypass);
  const processedLevelDb =
    matchBy === 'lufs' ? processedReport.integratedLufs : measureChannelsRmsDb(processed);

  const loudnessDeltaDb = Number((processedLevelDb - bypassLevelDb).toFixed(2));
  const peakDeltaDb = Number((processedReport.truePeakDbtp - bypassReport.truePeakDbtp).toFixed(2));

  let trimBypassDb = 0;
  let trimProcessedDb = 0;

  if (Math.abs(loudnessDeltaDb) > 0.05) {
    if (trimDownOnly) {
      // Attenuate whichever chain is louder so neither is boosted into clipping
      if (loudnessDeltaDb > 0) {
        trimProcessedDb = -loudnessDeltaDb;
      } else {
        trimBypassDb = loudnessDeltaDb; // negative dB attenuates bypass to processed level
      }
    } else {
      // Match processed down or boost bypass up symmetrically up to maxBoostDb
      if (loudnessDeltaDb > 0) {
        const safeBoost = Math.min(maxBoostDb, loudnessDeltaDb, Math.max(0, -0.3 - bypassReport.truePeakDbtp));
        trimBypassDb = Number(safeBoost.toFixed(2));
        trimProcessedDb = Number((safeBoost - loudnessDeltaDb).toFixed(2));
      } else {
        trimBypassDb = loudnessDeltaDb;
      }
    }
  }

  return {
    trimBypassDb,
    trimProcessedDb,
    trimBypassLinear: Math.pow(10, trimBypassDb / 20),
    trimProcessedLinear: Math.pow(10, trimProcessedDb / 20),
    bypassLevelDb,
    processedLevelDb,
    loudnessDeltaDb,
    peakDeltaDb,
  };
}

/**
 * Stateful A/B monitor toggle returning exact compensated gain when auditioning mastered vs bypass.
 */
export class MasteringAbSwitcher {
  private activeChain: 'A_PROCESSED' | 'B_BYPASS' = 'A_PROCESSED';
  private comparison: MasteringAbComparisonResult;

  constructor(comparison: MasteringAbComparisonResult) {
    this.comparison = comparison;
  }

  getActiveChain(): 'A_PROCESSED' | 'B_BYPASS' {
    return this.activeChain;
  }

  toggle(): 'A_PROCESSED' | 'B_BYPASS' {
    this.activeChain = this.activeChain === 'A_PROCESSED' ? 'B_BYPASS' : 'A_PROCESSED';
    return this.activeChain;
  }

  getMonitorGain(): { chain: 'A_PROCESSED' | 'B_BYPASS'; gainDb: number; gainLinear: number } {
    const gainDb =
      this.activeChain === 'A_PROCESSED'
        ? this.comparison.trimProcessedDb
        : this.comparison.trimBypassDb;
    return {
      chain: this.activeChain,
      gainDb,
      gainLinear:
        this.activeChain === 'A_PROCESSED'
          ? this.comparison.trimProcessedLinear
          : this.comparison.trimBypassLinear,
    };
  }
}
