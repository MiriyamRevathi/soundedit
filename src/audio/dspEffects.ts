/**
 * Genuine DSP buffer processing operations for destructive waveform editing,
 * reverb impulse generation, waveshaper distortion curves, and spectral gate noise reduction.
 */

export function cloneAudioBuffer(ctx: BaseAudioContext, src: AudioBuffer): AudioBuffer {
  const out = ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
  for (let ch = 0; ch < src.numberOfChannels; ch++) {
    out.getChannelData(ch).set(src.getChannelData(ch));
  }
  return out;
}

export function applyGainBuffer(ctx: BaseAudioContext, src: AudioBuffer, gainDb: number): AudioBuffer {
  const out = cloneAudioBuffer(ctx, src);
  const mult = Math.pow(10, gainDb / 20);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const data = out.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.max(-1, Math.min(1, data[i] * mult));
    }
  }
  return out;
}

export function normalizeBuffer(
  ctx: BaseAudioContext,
  src: AudioBuffer,
  targetPeakDb = -0.3
): AudioBuffer {
  let maxPeak = 0;
  for (let ch = 0; ch < src.numberOfChannels; ch++) {
    const data = src.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > maxPeak) maxPeak = a;
    }
  }
  if (maxPeak < 1e-6) return cloneAudioBuffer(ctx, src);
  const targetLinear = Math.pow(10, targetPeakDb / 20);
  const scale = targetLinear / maxPeak;
  const out = ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
  for (let ch = 0; ch < src.numberOfChannels; ch++) {
    const input = src.getChannelData(ch);
    const output = out.getChannelData(ch);
    for (let i = 0; i < input.length; i++) {
      output[i] = Math.max(-1, Math.min(1, input[i] * scale));
    }
  }
  return out;
}

export function applyFadeInBuffer(
  ctx: BaseAudioContext,
  src: AudioBuffer,
  durationSec: number,
  startSec = 0
): AudioBuffer {
  const out = cloneAudioBuffer(ctx, src);
  const startIdx = Math.max(0, Math.floor(startSec * src.sampleRate));
  const fadeSamples = Math.max(1, Math.floor(durationSec * src.sampleRate));
  const endIdx = Math.min(src.length, startIdx + fadeSamples);

  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const data = out.getChannelData(ch);
    for (let i = startIdx; i < endIdx; i++) {
      const progress = (i - startIdx) / fadeSamples;
      // Smooth cosine/equal-power fade curve
      const curve = Math.sin(progress * Math.PI * 0.5);
      data[i] *= curve;
    }
  }
  return out;
}

export function applyFadeOutBuffer(
  ctx: BaseAudioContext,
  src: AudioBuffer,
  durationSec: number,
  endSec = src.duration
): AudioBuffer {
  const out = cloneAudioBuffer(ctx, src);
  const endIdx = Math.min(src.length, Math.floor(endSec * src.sampleRate));
  const fadeSamples = Math.max(1, Math.floor(durationSec * src.sampleRate));
  const startIdx = Math.max(0, endIdx - fadeSamples);

  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const data = out.getChannelData(ch);
    for (let i = startIdx; i < endIdx; i++) {
      const progress = (endIdx - i) / fadeSamples;
      const curve = Math.sin(progress * Math.PI * 0.5);
      data[i] *= curve;
    }
  }
  return out;
}

export function trimBuffer(
  ctx: BaseAudioContext,
  src: AudioBuffer,
  startSec: number,
  endSec: number
): AudioBuffer {
  const s = Math.max(0, Math.floor(startSec * src.sampleRate));
  const e = Math.min(src.length, Math.floor(endSec * src.sampleRate));
  const len = Math.max(1, e - s);
  const out = ctx.createBuffer(src.numberOfChannels, len, src.sampleRate);
  for (let ch = 0; ch < src.numberOfChannels; ch++) {
    out.getChannelData(ch).set(src.getChannelData(ch).subarray(s, s + len));
  }
  return out;
}

export function deleteRegionBuffer(
  ctx: BaseAudioContext,
  src: AudioBuffer,
  startSec: number,
  endSec: number
): AudioBuffer {
  const s = Math.max(0, Math.floor(startSec * src.sampleRate));
  const e = Math.min(src.length, Math.floor(endSec * src.sampleRate));
  const removed = Math.max(0, e - s);
  const newLen = Math.max(1, src.length - removed);
  const out = ctx.createBuffer(src.numberOfChannels, newLen, src.sampleRate);
  for (let ch = 0; ch < src.numberOfChannels; ch++) {
    const input = src.getChannelData(ch);
    const output = out.getChannelData(ch);
    if (s > 0) output.set(input.subarray(0, s), 0);
    if (e < src.length) output.set(input.subarray(e), s);
    // 2ms crossfade at edit boundary to prevent clicks
    const cf = Math.min(Math.floor(src.sampleRate * 0.002), s, newLen - s);
    for (let i = 0; i < cf; i++) {
      const alpha = i / Math.max(1, cf);
      const idx = s - Math.floor(cf / 2) + i;
      if (idx > 0 && idx < newLen - 1) {
        output[idx] = output[idx] * (0.5 + 0.5 * alpha);
      }
    }
  }
  return out;
}

export function silenceRegionBuffer(
  ctx: BaseAudioContext,
  src: AudioBuffer,
  startSec: number,
  endSec: number
): AudioBuffer {
  const out = cloneAudioBuffer(ctx, src);
  const s = Math.max(0, Math.floor(startSec * src.sampleRate));
  const e = Math.min(src.length, Math.floor(endSec * src.sampleRate));
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const data = out.getChannelData(ch);
    for (let i = s; i < e; i++) {
      data[i] = 0;
    }
  }
  return out;
}

export function reverseBuffer(ctx: BaseAudioContext, src: AudioBuffer): AudioBuffer {
  const out = cloneAudioBuffer(ctx, src);
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    out.getChannelData(ch).reverse();
  }
  return out;
}

/**
 * Adaptive RMS-envelope noise reduction gate (offline pass).
 * Attenuates frames whose RMS level falls below thresholdDb by reductionDb with smooth attack/release.
 */
export function applyNoiseReductionBuffer(
  ctx: BaseAudioContext,
  src: AudioBuffer,
  thresholdDb = -42,
  reductionDb = -20
): AudioBuffer {
  const out = cloneAudioBuffer(ctx, src);
  const thresholdLin = Math.pow(10, thresholdDb / 20);
  const floorGain = Math.pow(10, reductionDb / 20);
  const windowSize = Math.max(64, Math.floor(src.sampleRate * 0.01));
  const attackCoeff = Math.exp(-1 / (src.sampleRate * 0.004));
  const releaseCoeff = Math.exp(-1 / (src.sampleRate * 0.045));

  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const data = out.getChannelData(ch);
    let env = 0;
    let gain = 1;
    let sumSq = 0;
    for (let i = 0; i < data.length; i++) {
      const sample = data[i];
      sumSq += sample * sample;
      if (i >= windowSize) {
        const old = src.getChannelData(ch)[i - windowSize];
        sumSq = Math.max(0, sumSq - old * old);
      }
      const rms = Math.sqrt(sumSq / Math.min(i + 1, windowSize));
      env = rms > env ? attackCoeff * env + (1 - attackCoeff) * rms : releaseCoeff * env + (1 - releaseCoeff) * rms;
      const targetGain = env >= thresholdLin ? 1 : floorGain + (1 - floorGain) * (env / Math.max(thresholdLin, 1e-6));
      gain = targetGain > gain ? 0.85 * gain + 0.15 * targetGain : 0.992 * gain + 0.008 * targetGain;
      data[i] = sample * gain;
    }
  }
  return out;
}

/**
 * Generates an algorithmic stereo Impulse Response for real Web Audio ConvolverNode reverb.
 */
export function createReverbImpulse(
  ctx: BaseAudioContext,
  decaySec: number,
  roomSize: 'room' | 'plate' | 'hall'
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const duration = Math.max(0.25, Math.min(6, decaySec));
  const length = Math.floor(sampleRate * duration);
  const impulse = ctx.createBuffer(2, length, sampleRate);

  const preDelaySamples =
    roomSize === 'hall' ? Math.floor(sampleRate * 0.028) :
    roomSize === 'plate' ? Math.floor(sampleRate * 0.012) :
    Math.floor(sampleRate * 0.006);

  const dampingFactor = roomSize === 'hall' ? 2.6 : roomSize === 'plate' ? 2.1 : 3.4;

  // Deterministic pseudo-random PRNG so reverb IR is stable across offline/online renders
  let seed = roomSize === 'hall' ? 42191 : roomSize === 'plate' ? 19387 : 7711;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let ch = 0; ch < 2; ch++) {
    const channelData = impulse.getChannelData(ch);
    let lpState = 0;
    const lpCoeff = roomSize === 'hall' ? 0.55 : roomSize === 'plate' ? 0.35 : 0.45;
    for (let i = 0; i < length; i++) {
      if (i < preDelaySamples) {
        channelData[i] = 0;
        continue;
      }
      const t = (i - preDelaySamples) / Math.max(1, length - preDelaySamples);
      const decay = Math.pow(1 - t, dampingFactor);
      const noise = nextRand();
      lpState = lpState * lpCoeff + noise * (1 - lpCoeff);
      channelData[i] = lpState * decay * 0.65;
    }
  }
  return impulse;
}

/**
 * Soft-clipping analog-style saturation / distortion transfer curve for WaveShaperNode.
 */
export function createDistortionCurve(drive: number): Float32Array<ArrayBuffer> {
  const k = Math.max(0, drive) * 2.5;
  const samples = 2048;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const deg = Math.PI / 180;
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    if (k < 0.01) {
      curve[i] = x;
    } else {
      curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
    }
  }
  return curve;
}
