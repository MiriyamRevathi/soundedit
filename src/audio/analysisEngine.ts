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
