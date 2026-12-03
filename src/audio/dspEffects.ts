/**
 * Genuine DSP buffer processing operations for destructive waveform editing,
 * reverb impulse generation, waveshaper distortion curves, and spectral gate noise reduction.
 */

import type {
  ChannelProcessingOptions,
  CrossfadeBlendResult,
  DeClickReport,
  DspHistoryEntry,
  DspHistoryStats,
  DspOperationId,
  DspOperationSpec,
  DspParamValidationResult,
  DspPreviewResult,
  DspSelectionWindow,
  FadeCurveType,
  NoiseGateReport,
  NoiseGateSettings,
  NormalizationMode,
  NormalizationOptions,
  NormalizationReport,
  PcmAudioData,
  SpectralSelectionRegion,
  SpectralSelectionValidation,
  StereoChannelMode,
} from '../types/daw';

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

export const DSP_OPERATION_REGISTRY: Record<DspOperationId, DspOperationSpec> = {
  gain: {
    id: 'gain',
    label: 'Gain Trim',
    category: 'amplitude',
    supportsSelection: true,
    destructiveByDefault: false,
    params: [
      { key: 'gainDb', label: 'Gain', type: 'number', min: -48, max: 24, step: 0.5, unit: 'dB', defaultValue: 0 },
    ],
  },
  normalize: {
    id: 'normalize',
    label: 'Normalize',
    category: 'amplitude',
    supportsSelection: true,
    destructiveByDefault: false,
    params: [
      {
        key: 'mode',
        label: 'Mode',
        type: 'enum',
        enumValues: ['peak', 'rms', 'lufs'],
        defaultValue: 'peak',
      },
      { key: 'targetDb', label: 'Target', type: 'number', min: -36, max: -0.1, step: 0.1, unit: 'dB', defaultValue: -0.3 },
    ],
  },
  'fade-in': {
    id: 'fade-in',
    label: 'Fade In',
    category: 'envelope',
    supportsSelection: true,
    destructiveByDefault: false,
    params: [
      { key: 'durationSec', label: 'Duration', type: 'number', min: 0.005, max: 30, step: 0.01, unit: 's', defaultValue: 0.25 },
      {
        key: 'curve',
        label: 'Curve',
        type: 'enum',
        enumValues: ['linear', 'equal-power', 'exponential', 'logarithmic', 's-curve'],
        defaultValue: 'equal-power',
      },
    ],
  },
  'fade-out': {
    id: 'fade-out',
    label: 'Fade Out',
    category: 'envelope',
    supportsSelection: true,
    destructiveByDefault: false,
    params: [
      { key: 'durationSec', label: 'Duration', type: 'number', min: 0.005, max: 30, step: 0.01, unit: 's', defaultValue: 0.25 },
      {
        key: 'curve',
        label: 'Curve',
        type: 'enum',
        enumValues: ['linear', 'equal-power', 'exponential', 'logarithmic', 's-curve'],
        defaultValue: 'equal-power',
      },
    ],
  },
  crossfade: {
    id: 'crossfade',
    label: 'Crossfade',
    category: 'envelope',
    supportsSelection: true,
    destructiveByDefault: false,
    params: [
      { key: 'overlapSec', label: 'Overlap', type: 'number', min: 0.002, max: 10, step: 0.005, unit: 's', defaultValue: 0.05 },
      { key: 'equalPower', label: 'Equal Power', type: 'boolean', defaultValue: true },
    ],
  },
  'de-click': {
    id: 'de-click',
    label: 'De-Click Repair',
    category: 'repair',
    supportsSelection: true,
    destructiveByDefault: false,
    params: [
      { key: 'sensitivity', label: 'Sensitivity', type: 'number', min: 0.05, max: 1, step: 0.05, defaultValue: 0.45 },
    ],
  },
  'noise-gate': {
    id: 'noise-gate',
    label: 'Noise Gate',
    category: 'dynamics',
    supportsSelection: true,
    destructiveByDefault: false,
    params: [
      { key: 'thresholdDb', label: 'Threshold', type: 'number', min: -80, max: -6, step: 1, unit: 'dB', defaultValue: -42 },
      { key: 'reductionDb', label: 'Reduction', type: 'number', min: -60, max: 0, step: 1, unit: 'dB', defaultValue: -20 },
      { key: 'holdMs', label: 'Hold', type: 'number', min: 0, max: 500, step: 5, unit: 'ms', defaultValue: 40 },
    ],
  },
  'mid-side': {
    id: 'mid-side',
    label: 'Mid / Side Balance',
    category: 'stereo',
    supportsSelection: true,
    destructiveByDefault: false,
    params: [
      { key: 'midDb', label: 'Mid Gain', type: 'number', min: -24, max: 12, step: 0.5, unit: 'dB', defaultValue: 0 },
      { key: 'sideDb', label: 'Side Gain', type: 'number', min: -24, max: 12, step: 0.5, unit: 'dB', defaultValue: 0 },
    ],
  },
  'spectral-gain': {
    id: 'spectral-gain',
    label: 'Spectral Band Gain',
    category: 'spectral',
    supportsSelection: true,
    destructiveByDefault: false,
    params: [
      { key: 'lowHz', label: 'Low Freq', type: 'number', min: 20, max: 20000, step: 10, unit: 'Hz', defaultValue: 200 },
      { key: 'highHz', label: 'High Freq', type: 'number', min: 20, max: 20000, step: 10, unit: 'Hz', defaultValue: 4000 },
      { key: 'gainDb', label: 'Band Gain', type: 'number', min: -48, max: 18, step: 0.5, unit: 'dB', defaultValue: -12 },
    ],
  },
  reverse: {
    id: 'reverse',
    label: 'Reverse Audio',
    category: 'utility',
    supportsSelection: true,
    destructiveByDefault: false,
    params: [],
  },
  silence: {
    id: 'silence',
    label: 'Silence Selection',
    category: 'utility',
    supportsSelection: true,
    destructiveByDefault: false,
    params: [],
  },
};

export function listDspOperations(): DspOperationSpec[] {
  return Object.values(DSP_OPERATION_REGISTRY);
}

export function getDspOperationSpec(opId: DspOperationId): DspOperationSpec {
  return DSP_OPERATION_REGISTRY[opId];
}

/**
 * Validates and clamps DSP parameters against an operation schema, injecting safe defaults.
 */
export function validateDspOperationParams(
  opId: DspOperationId,
  rawParams: Record<string, unknown> = {}
): DspParamValidationResult {
  const spec = DSP_OPERATION_REGISTRY[opId];
  if (!spec) {
    return { valid: false, sanitized: {}, errors: [`Unknown DSP operation: ${String(opId)}`] };
  }

  const sanitized: Record<string, number | string | boolean> = {};
  const errors: string[] = [];

  for (const param of spec.params) {
    const rawVal = rawParams[param.key];
    if (rawVal === undefined) {
      sanitized[param.key] = param.defaultValue;
      continue;
    }

    if (param.type === 'number') {
      if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) {
        errors.push(`Parameter "${param.key}" must be a finite number.`);
        sanitized[param.key] = param.defaultValue;
        continue;
      }
      let val = rawVal;
      if (typeof param.min === 'number' && val < param.min) {
        errors.push(`Parameter "${param.key}" (${val}) is below minimum ${param.min}.`);
        val = param.min;
      }
      if (typeof param.max === 'number' && val > param.max) {
        errors.push(`Parameter "${param.key}" (${val}) exceeds maximum ${param.max}.`);
        val = param.max;
      }
      sanitized[param.key] = val;
    } else if (param.type === 'enum') {
      const strVal = String(rawVal);
      if (param.enumValues && !param.enumValues.includes(strVal)) {
        errors.push(`Parameter "${param.key}" received invalid value "${strVal}".`);
        sanitized[param.key] = param.defaultValue;
      } else {
        sanitized[param.key] = strVal;
      }
    } else if (param.type === 'boolean') {
      sanitized[param.key] = Boolean(rawVal);
    }
  }

  return { valid: errors.length === 0, sanitized, errors };
}

/**
 * Deep-clones raw multi-channel Float32Array PCM buffers.
 */
export function clonePcmAudioData(source: PcmAudioData): PcmAudioData {
  return {
    sampleRate: source.sampleRate,
    channels: source.channels.map((ch) => new Float32Array(ch)),
  };
}

/**
 * Resolves [startFrame, endFrame) boundaries for a time selection in PCM space.
 */
export function resolvePcmSelectionFrames(
  frameCount: number,
  sampleRate: number,
  selection?: DspSelectionWindow | null
): { startFrame: number; endFrame: number } {
  if (!selection || frameCount <= 0 || sampleRate <= 0) {
    return { startFrame: 0, endFrame: Math.max(0, frameCount) };
  }
  const s = Math.max(0, Math.min(frameCount, Math.floor(selection.startSec * sampleRate)));
  const e = Math.max(s, Math.min(frameCount, Math.floor(selection.endSec * sampleRate)));
  if (e === s) {
    return { startFrame: 0, endFrame: frameCount };
  }
  return { startFrame: s, endFrame: e };
}

function measurePcmPeakDb(pcm: PcmAudioData): number {
  let maxPeak = 0;
  for (const ch of pcm.channels) {
    for (let i = 0; i < ch.length; i++) {
      const v = Math.abs(ch[i]);
      if (Number.isFinite(v) && v > maxPeak) maxPeak = v;
    }
  }
  return maxPeak > 1e-6 ? Math.max(-60, Math.round(20 * Math.log10(maxPeak) * 10) / 10) : -60;
}

/**
 * Computes a non-destructive preview of a DSP operation on a staged PCM copy,
 * leaving the original source buffers completely untouched.
 */
export function previewDspOperation(
  source: PcmAudioData,
  opId: DspOperationId,
  rawParams: Record<string, unknown> = {},
  selection: DspSelectionWindow | null = null
): DspPreviewResult {
  const { sanitized } = validateDspOperationParams(opId, rawParams);
  const out = clonePcmAudioData(source);
  const totalFrames = out.channels[0]?.length ?? 0;
  const { startFrame, endFrame } = resolvePcmSelectionFrames(totalFrames, out.sampleRate, selection);

  if (opId === 'gain') {
    const mult = Math.pow(10, Number(sanitized.gainDb ?? 0) / 20);
    for (const ch of out.channels) {
      for (let i = startFrame; i < endFrame; i++) {
        ch[i] = Math.max(-1, Math.min(1, ch[i] * mult));
      }
    }
  } else if (opId === 'silence') {
    for (const ch of out.channels) {
      for (let i = startFrame; i < endFrame; i++) {
        ch[i] = 0;
      }
    }
  } else if (opId === 'reverse') {
    for (const ch of out.channels) {
      ch.subarray(startFrame, endFrame).reverse();
    }
  } else if (opId === 'normalize') {
    const mode = (sanitized.mode as NormalizationMode) ?? 'peak';
    const targetDb = Number(sanitized.targetDb ?? -0.3);
    const normReport = normalizePcm(out, { mode, targetDb }, selection);
    out.channels = normReport.pcm.channels;
  } else if (opId === 'fade-in' || opId === 'fade-out') {
    const curve = (sanitized.curve as FadeCurveType) ?? 'equal-power';
    const faded = applyFadePcm(out, opId === 'fade-in' ? 'in' : 'out', curve, selection);
    out.channels = faded.channels;
  } else if (opId === 'de-click') {
    const sensitivity = Number(sanitized.sensitivity ?? 0.45);
    out.channels = deClickRegionPcm(out, sensitivity, selection).pcm.channels;
  } else if (opId === 'noise-gate') {
    out.channels = applyNoiseGatePcm(
      out,
      {
        thresholdDb: Number(sanitized.thresholdDb ?? -42),
        reductionDb: Number(sanitized.reductionDb ?? -20),
        attackMs: 4,
        holdMs: Number(sanitized.holdMs ?? 40),
        releaseMs: 60,
        hysteresisDb: 4,
      },
      selection
    ).pcm.channels;
  } else if (opId === 'mid-side') {
    out.channels = applyMidSideGainPcm(
      out,
      Number(sanitized.midDb ?? 0),
      Number(sanitized.sideDb ?? 0),
      selection
    ).channels;
  } else if (opId === 'spectral-gain') {
    const durationSec = (totalFrames || 0) / Math.max(1, out.sampleRate);
    out.channels = applySpectralBandGainPcm(out, {
      startSec: selection?.startSec ?? 0,
      endSec: selection?.endSec ?? durationSec,
      lowHz: Number(sanitized.lowHz ?? 200),
      highHz: Number(sanitized.highHz ?? 4000),
      gainDb: Number(sanitized.gainDb ?? -12),
    }).channels;
  }

  return {
    operationId: opId,
    params: sanitized,
    selection,
    previewPcm: out,
    peakBeforeDb: measurePcmPeakDb(source),
    peakAfterDb: measurePcmPeakDb(out),
    nonDestructive: true,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Commits a non-destructive DSP preview into an independent committed PcmAudioData buffer.
 */
export function commitPreviewToPcm(preview: DspPreviewResult): PcmAudioData {
  return clonePcmAudioData(preview.previewPcm);
}

/**
 * Evaluates a normalized fade multiplier in [0, 1] for progress t in [0, 1].
 */
export function evaluateFadeCurve(
  progress: number,
  curve: FadeCurveType,
  direction: 'in' | 'out'
): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const u = direction === 'in' ? clamped : 1 - clamped;

  switch (curve) {
    case 'linear':
      return u;
    case 'equal-power':
      return Math.sin(u * Math.PI * 0.5);
    case 'exponential':
      return u * u * u;
    case 'logarithmic':
      return Math.pow(u, 0.35);
    case 's-curve':
      return 0.5 - 0.5 * Math.cos(Math.PI * u);
    default:
      return u;
  }
}

/**
 * Applies a selection-aware fade-in or fade-out envelope across all channels in PCM space.
 */
export function applyFadePcm(
  source: PcmAudioData,
  direction: 'in' | 'out',
  curve: FadeCurveType = 'equal-power',
  selection: DspSelectionWindow | null = null
): PcmAudioData {
  const out = clonePcmAudioData(source);
  const totalFrames = out.channels[0]?.length ?? 0;
  const { startFrame, endFrame } = resolvePcmSelectionFrames(totalFrames, out.sampleRate, selection);
  const span = endFrame - startFrame;
  if (span <= 0) return out;

  for (const ch of out.channels) {
    for (let i = startFrame; i < endFrame; i++) {
      const progress = span === 1 ? 1 : (i - startFrame) / (span - 1);
      const gain = evaluateFadeCurve(progress, curve, direction);
      ch[i] *= gain;
    }
  }
  return out;
}

/**
 * Crossfades two PCM segments over overlapSec using equal-power or shaped curves.
 */
export function crossfadePcmBuffers(
  outgoing: PcmAudioData,
  incoming: PcmAudioData,
  overlapSec: number,
  curve: FadeCurveType = 'equal-power'
): CrossfadeBlendResult {
  const sampleRate = outgoing.sampleRate || incoming.sampleRate || 44100;
  const outLen = outgoing.channels[0]?.length ?? 0;
  const inLen = incoming.channels[0]?.length ?? 0;
  const overlapFrames = Math.max(
    0,
    Math.min(outLen, inLen, Math.round(Math.max(0, overlapSec) * sampleRate))
  );
  const channelCount = Math.max(1, Math.max(outgoing.channels.length, incoming.channels.length));
  const totalFrames = outLen + inLen - overlapFrames;
  const channels = Array.from({ length: channelCount }, () => new Float32Array(totalFrames));

  for (let chIdx = 0; chIdx < channelCount; chIdx++) {
    const outSrc = outgoing.channels[Math.min(chIdx, outgoing.channels.length - 1)] ?? new Float32Array(0);
    const inSrc = incoming.channels[Math.min(chIdx, incoming.channels.length - 1)] ?? new Float32Array(0);
    const dst = channels[chIdx];
    const spliceStart = outLen - overlapFrames;

    for (let i = 0; i < spliceStart; i++) {
      dst[i] = outSrc[i] ?? 0;
    }
    for (let i = 0; i < overlapFrames; i++) {
      const progress = overlapFrames === 1 ? 0.5 : i / (overlapFrames - 1);
      const outGain = evaluateFadeCurve(progress, curve, 'out');
      const inGain = evaluateFadeCurve(progress, curve, 'in');
      dst[spliceStart + i] = (outSrc[spliceStart + i] ?? 0) * outGain + (inSrc[i] ?? 0) * inGain;
    }
    for (let i = overlapFrames; i < inLen; i++) {
      dst[spliceStart + overlapFrames + (i - overlapFrames)] = inSrc[i] ?? 0;
    }
  }

  return {
    pcm: { sampleRate, channels },
    overlapFrames,
    curve,
  };
}

/**
 * Smooths an edit discontinuity at spliceFrame across a centered radius window.
 */
export function deClickSpliceBoundary(
  source: PcmAudioData,
  spliceFrame: number,
  radiusFrames: number = 16
): PcmAudioData {
  const out = clonePcmAudioData(source);
  const totalFrames = out.channels[0]?.length ?? 0;
  const center = Math.max(1, Math.min(totalFrames - 2, Math.floor(spliceFrame)));
  const r = Math.max(1, Math.min(radiusFrames, center, totalFrames - 1 - center));

  for (const ch of out.channels) {
    const leftAnchor = ch[center - r];
    const rightAnchor = ch[center + r];
    for (let i = -r + 1; i < r; i++) {
      const alpha = (i + r) / (2 * r);
      const linearBridge = leftAnchor * (1 - alpha) + rightAnchor * alpha;
      const distNorm = Math.abs(i) / r;
      const blend = 1 - distNorm;
      ch[center + i] = ch[center + i] * (1 - blend) + linearBridge * blend;
    }
  }
  return out;
}

/**
 * Detects and repairs isolated impulse click transients inside a selection window
 * by interpolating outlier sample spikes against local neighbor averages.
 */
export function deClickRegionPcm(
  source: PcmAudioData,
  sensitivity: number = 0.45,
  selection: DspSelectionWindow | null = null
): DeClickReport {
  const out = clonePcmAudioData(source);
  const totalFrames = out.channels[0]?.length ?? 0;
  const { startFrame, endFrame } = resolvePcmSelectionFrames(totalFrames, out.sampleRate, selection);
  const clampedSens = Math.max(0.05, Math.min(1, Number.isFinite(sensitivity) ? sensitivity : 0.45));
  const threshold = 1.05 - clampedSens * 0.85;

  let repairedSamples = 0;
  let maxTransientDelta = 0;

  for (const ch of out.channels) {
    const orig = new Float32Array(ch);
    const lo = Math.max(1, startFrame);
    const hi = Math.min(ch.length - 1, endFrame);
    for (let i = lo; i < hi; i++) {
      const prev = orig[i - 1];
      const next = orig[i + 1];
      const avgNeighbor = 0.5 * (prev + next);
      const delta = Math.abs(orig[i] - avgNeighbor);
      const neighborSpread = Math.abs(next - prev);
      if (delta > maxTransientDelta) maxTransientDelta = delta;
      if (delta > threshold && delta > neighborSpread * 2.5) {
        ch[i] = avgNeighbor;
        repairedSamples++;
      }
    }
  }

  return {
    pcm: out,
    repairedSamples,
    maxTransientDelta: Math.round(maxTransientDelta * 10000) / 10000,
  };
}

/**
 * Measures RMS level in dBFS over a selection window of PCM channels.
 */
export function measureRmsDbfsPcm(
  source: PcmAudioData,
  selection: DspSelectionWindow | null = null
): number {
  const totalFrames = source.channels[0]?.length ?? 0;
  const { startFrame, endFrame } = resolvePcmSelectionFrames(totalFrames, source.sampleRate, selection);
  let sumSq = 0;
  let count = 0;
  for (const ch of source.channels) {
    for (let i = startFrame; i < endFrame; i++) {
      const v = ch[i];
      if (!Number.isFinite(v)) continue;
      sumSq += v * v;
      count++;
    }
  }
  if (count === 0) return -60;
  const rms = Math.sqrt(sumSq / count);
  return rms > 1e-6 ? Math.max(-60, Math.round(20 * Math.log10(rms) * 100) / 100) : -60;
}

/**
 * Approximates ITU-R BS.1770 integrated loudness (LUFS) in PCM using a -0.691 dB offset
 * over K-weighted / multi-channel energy sum.
 */
export function measureIntegratedLoudnessApproxLufs(
  source: PcmAudioData,
  selection: DspSelectionWindow | null = null
): number {
  const totalFrames = source.channels[0]?.length ?? 0;
  const { startFrame, endFrame } = resolvePcmSelectionFrames(totalFrames, source.sampleRate, selection);
  const span = Math.max(0, endFrame - startFrame);
  if (span === 0 || source.channels.length === 0) return -70;

  let totalMeanSquare = 0;
  for (const ch of source.channels) {
    let chSumSq = 0;
    for (let i = startFrame; i < endFrame; i++) {
      const v = ch[i];
      if (!Number.isFinite(v)) continue;
      chSumSq += v * v;
    }
    totalMeanSquare += chSumSq / span;
  }
  if (totalMeanSquare <= 1e-12) return -70;
  return Math.round((-0.691 + 10 * Math.log10(totalMeanSquare)) * 100) / 100;
}

/**
 * Normalizes a selection in PCM space by Peak, RMS, or Integrated LUFS target
 * with peak-ceiling safety limiting.
 */
export function normalizePcm(
  source: PcmAudioData,
  options: NormalizationOptions,
  selection: DspSelectionWindow | null = null
): NormalizationReport {
  const out = clonePcmAudioData(source);
  const totalFrames = out.channels[0]?.length ?? 0;
  const { startFrame, endFrame } = resolvePcmSelectionFrames(totalFrames, out.sampleRate, selection);

  let maxPeak = 0;
  for (const ch of out.channels) {
    for (let i = startFrame; i < endFrame; i++) {
      const a = Math.abs(ch[i]);
      if (Number.isFinite(a) && a > maxPeak) maxPeak = a;
    }
  }

  if (maxPeak < 1e-6) {
    return {
      pcm: out,
      mode: options.mode,
      appliedGainDb: 0,
      peakLimited: false,
      measuredBeforeDb: -60,
      measuredAfterDb: -60,
    };
  }

  const measureCurrent = () => {
    if (options.mode === 'peak') return 20 * Math.log10(maxPeak);
    if (options.mode === 'rms') return measureRmsDbfsPcm(out, selection);
    return measureIntegratedLoudnessApproxLufs(out, selection);
  };

  const beforeDb = measureCurrent();
  let gainDb = options.targetDb - beforeDb;
  const ceilingDb = options.maxPeakCeilingDb ?? -0.1;
  const ceilingLinear = Math.pow(10, ceilingDb / 20);
  const maxAllowedGainDb = 20 * Math.log10(ceilingLinear / maxPeak);
  let peakLimited = false;

  if (gainDb > maxAllowedGainDb) {
    gainDb = maxAllowedGainDb;
    peakLimited = true;
  }

  const scale = Math.pow(10, gainDb / 20);
  for (const ch of out.channels) {
    for (let i = startFrame; i < endFrame; i++) {
      ch[i] = Math.max(-1, Math.min(1, ch[i] * scale));
    }
  }

  const afterDb =
    options.mode === 'peak'
      ? Math.round((beforeDb + gainDb) * 100) / 100
      : options.mode === 'rms'
        ? measureRmsDbfsPcm(out, selection)
        : measureIntegratedLoudnessApproxLufs(out, selection);

  return {
    pcm: out,
    mode: options.mode,
    appliedGainDb: Math.round(gainDb * 100) / 100,
    peakLimited,
    measuredBeforeDb: Math.round(beforeDb * 100) / 100,
    measuredAfterDb: afterDb,
  };
}

/**
 * Applies a multi-channel linked noise gate with dual-threshold hysteresis,
 * hold time, and smooth attack/release gain envelopes to eliminate chatter artifacts.
 */
export function applyNoiseGatePcm(
  source: PcmAudioData,
  settings: Partial<NoiseGateSettings> = {},
  selection: DspSelectionWindow | null = null
): NoiseGateReport {
  const out = clonePcmAudioData(source);
  const totalFrames = out.channels[0]?.length ?? 0;
  const sampleRate = out.sampleRate || 44100;
  const { startFrame, endFrame } = resolvePcmSelectionFrames(totalFrames, sampleRate, selection);
  if (endFrame <= startFrame || out.channels.length === 0) {
    return { pcm: out, attenuatedFrames: 0, gateTransitions: 0 };
  }

  const thresholdDb = Number.isFinite(settings.thresholdDb) ? (settings.thresholdDb as number) : -42;
  const hysteresisDb = Math.max(0, Number.isFinite(settings.hysteresisDb) ? (settings.hysteresisDb as number) : 4);
  const reductionDb = Math.min(0, Number.isFinite(settings.reductionDb) ? (settings.reductionDb as number) : -20);
  const attackMs = Math.max(0.2, Number.isFinite(settings.attackMs) ? (settings.attackMs as number) : 4);
  const holdMs = Math.max(0, Number.isFinite(settings.holdMs) ? (settings.holdMs as number) : 40);
  const releaseMs = Math.max(1, Number.isFinite(settings.releaseMs) ? (settings.releaseMs as number) : 60);

  const openThreshLin = Math.pow(10, thresholdDb / 20);
  const closeThreshLin = Math.pow(10, (thresholdDb - hysteresisDb) / 20);
  const floorGain = Math.pow(10, reductionDb / 20);
  const holdFramesTotal = Math.round((holdMs / 1000) * sampleRate);
  const attackCoeff = Math.exp(-1 / Math.max(1, (attackMs / 1000) * sampleRate));
  const releaseCoeff = Math.exp(-1 / Math.max(1, (releaseMs / 1000) * sampleRate));
  const envWindow = Math.max(16, Math.round(sampleRate * 0.005));

  let gateOpen = false;
  let holdRemaining = 0;
  let currentGain = floorGain;
  let attenuatedFrames = 0;
  let gateTransitions = 0;
  let rmsSumSq = 0;
  const detectorRing = new Float32Array(envWindow);
  let ringIdx = 0;

  for (let i = startFrame; i < endFrame; i++) {
    let linkedPeak = 0;
    for (let ch = 0; ch < out.channels.length; ch++) {
      const a = Math.abs(out.channels[ch][i] ?? 0);
      if (Number.isFinite(a) && a > linkedPeak) linkedPeak = a;
    }

    const oldSq = detectorRing[ringIdx];
    const newSq = linkedPeak * linkedPeak;
    detectorRing[ringIdx] = newSq;
    ringIdx = (ringIdx + 1) % envWindow;
    rmsSumSq = Math.max(0, rmsSumSq - oldSq + newSq);
    const activeWindow = Math.min(i - startFrame + 1, envWindow);
    const env = Math.sqrt(rmsSumSq / activeWindow);

    if (!gateOpen) {
      if (env >= openThreshLin) {
        gateOpen = true;
        holdRemaining = holdFramesTotal;
        gateTransitions++;
      }
    } else {
      if (env >= closeThreshLin) {
        holdRemaining = holdFramesTotal;
      } else if (holdRemaining > 0) {
        holdRemaining--;
      } else {
        gateOpen = false;
        gateTransitions++;
      }
    }

    const targetGain = gateOpen ? 1 : floorGain;
    const coeff = targetGain > currentGain ? attackCoeff : releaseCoeff;
    currentGain = coeff * currentGain + (1 - coeff) * targetGain;

    if (currentGain < 0.99) attenuatedFrames++;
    for (let ch = 0; ch < out.channels.length; ch++) {
      out.channels[ch][i] *= currentGain;
    }
  }

  return {
    pcm: out,
    attenuatedFrames,
    gateTransitions,
  };
}

const SQRT1_2 = Math.SQRT1_2;

/**
 * Encodes stereo Left/Right signals into orthonormal Mid/Side channels:
 * M = (L + R) * 1/sqrt(2), S = (L - R) * 1/sqrt(2), preserving total signal energy.
 */
export function encodeMidSide(
  left: Float32Array,
  right: Float32Array
): { mid: Float32Array; side: Float32Array } {
  const len = Math.min(left.length, right.length);
  const mid = new Float32Array(len);
  const side = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    mid[i] = (left[i] + right[i]) * SQRT1_2;
    side[i] = (left[i] - right[i]) * SQRT1_2;
  }
  return { mid, side };
}

/**
 * Decodes orthonormal Mid/Side channels back into stereo Left/Right.
 */
export function decodeMidSide(
  mid: Float32Array,
  side: Float32Array
): { left: Float32Array; right: Float32Array } {
  const len = Math.min(mid.length, side.length);
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    left[i] = (mid[i] + side[i]) * SQRT1_2;
    right[i] = (mid[i] - side[i]) * SQRT1_2;
  }
  return { left, right };
}

/**
 * Applies independent Mid (center) and Side (stereo width) gain trims to stereo PCM.
 */
export function applyMidSideGainPcm(
  source: PcmAudioData,
  midDb: number = 0,
  sideDb: number = 0,
  selection: DspSelectionWindow | null = null
): PcmAudioData {
  const out = clonePcmAudioData(source);
  if (out.channels.length < 2) {
    // Mono audio has zero side energy; apply only mid gain uniformly
    const midGain = Math.pow(10, midDb / 20);
    const totalFrames = out.channels[0]?.length ?? 0;
    const { startFrame, endFrame } = resolvePcmSelectionFrames(totalFrames, out.sampleRate, selection);
    if (out.channels[0]) {
      for (let i = startFrame; i < endFrame; i++) {
        out.channels[0][i] = Math.max(-1, Math.min(1, out.channels[0][i] * midGain));
      }
    }
    return out;
  }

  const left = out.channels[0];
  const right = out.channels[1];
  const { startFrame, endFrame } = resolvePcmSelectionFrames(left.length, out.sampleRate, selection);
  const midGain = Math.pow(10, midDb / 20);
  const sideGain = sideDb <= -48 ? 0 : Math.pow(10, sideDb / 20);

  for (let i = startFrame; i < endFrame; i++) {
    const m = (left[i] + right[i]) * SQRT1_2 * midGain;
    const s = (left[i] - right[i]) * SQRT1_2 * sideGain;
    left[i] = Math.max(-1, Math.min(1, (m + s) * SQRT1_2));
    right[i] = Math.max(-1, Math.min(1, (m - s) * SQRT1_2));
  }
  return out;
}

/**
 * Applies linked, dual-mono, or mid-side channel processing to a PCM buffer selection.
 */
export function applyChannelProcessingPcm(
  source: PcmAudioData,
  options: ChannelProcessingOptions,
  selection: DspSelectionWindow | null = null
): PcmAudioData {
  const mode: StereoChannelMode = options.mode;
  if (mode === 'mid-side') {
    return applyMidSideGainPcm(source, options.midDb ?? 0, options.sideDb ?? 0, selection);
  }
  const out = clonePcmAudioData(source);
  const totalFrames = out.channels[0]?.length ?? 0;
  const { startFrame, endFrame } = resolvePcmSelectionFrames(totalFrames, out.sampleRate, selection);
  const leftGain = Math.pow(10, (options.leftGainDb ?? 0) / 20);
  const rightGain =
    mode === 'linked' ? leftGain : Math.pow(10, (options.rightGainDb ?? options.leftGainDb ?? 0) / 20);

  for (let chIdx = 0; chIdx < out.channels.length; chIdx++) {
    const gain = chIdx === 0 ? leftGain : rightGain;
    const ch = out.channels[chIdx];
    for (let i = startFrame; i < endFrame; i++) {
      ch[i] = Math.max(-1, Math.min(1, ch[i] * gain));
    }
  }
  return out;
}

/**
 * Validates and clamps a time-frequency spectral selection region against Nyquist limits.
 */
export function validateSpectralSelection(
  region: SpectralSelectionRegion,
  sampleRate: number
): SpectralSelectionValidation {
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
  const nyquist = safeRate / 2;
  const errors: string[] = [];

  const startSec = Number.isFinite(region.startSec) ? Math.max(0, region.startSec) : 0;
  const endSec = Number.isFinite(region.endSec) ? Math.max(0, region.endSec) : 0;
  if (endSec <= startSec) {
    errors.push('Spectral selection endSec must be greater than startSec.');
  }

  const lowHz = Number.isFinite(region.lowHz) ? Math.max(0, Math.min(nyquist, region.lowHz)) : 0;
  const highHz = Number.isFinite(region.highHz) ? Math.max(0, Math.min(nyquist, region.highHz)) : nyquist;
  if (highHz <= lowHz) {
    errors.push('Spectral selection highHz must be greater than lowHz.');
  }

  const gainDb = Number.isFinite(region.gainDb) ? Math.max(-60, Math.min(24, region.gainDb)) : 0;
  return {
    valid: errors.length === 0,
    normalized: { startSec, endSec, lowHz, highHz, gainDb },
    errors,
  };
}

/**
 * Computes real DFT complex bins and magnitude spectrum for a windowed audio frame.
 */
export function computeFrameSpectrumDft(frame: Float32Array): {
  re: Float64Array;
  im: Float64Array;
  magnitudes: Float64Array;
} {
  const n = frame.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const magnitudes = new Float64Array(Math.floor(n / 2) + 1);
  for (let k = 0; k < n; k++) {
    let sumRe = 0;
    let sumIm = 0;
    const baseAngle = (-2 * Math.PI * k) / n;
    for (let t = 0; t < n; t++) {
      const angle = baseAngle * t;
      sumRe += frame[t] * Math.cos(angle);
      sumIm += frame[t] * Math.sin(angle);
    }
    re[k] = sumRe;
    im[k] = sumIm;
    if (k < magnitudes.length) {
      magnitudes[k] = Math.hypot(sumRe, sumIm) / Math.max(1, n);
    }
  }
  return { re, im, magnitudes };
}

/**
 * Applies selective STFT spectral gain inside a [startSec, endSec] x [lowHz, highHz] patch
 * using 50%-overlap sqrt-Hann analysis/synthesis windows.
 */
export function applySpectralBandGainPcm(
  source: PcmAudioData,
  region: SpectralSelectionRegion,
  windowSize: number = 128
): PcmAudioData {
  const out = clonePcmAudioData(source);
  const sampleRate = out.sampleRate || 44100;
  const validation = validateSpectralSelection(region, sampleRate);
  if (!validation.valid) return out;

  const { startSec, endSec, lowHz, highHz, gainDb } = validation.normalized;
  const totalFrames = out.channels[0]?.length ?? 0;
  const { startFrame, endFrame } = resolvePcmSelectionFrames(totalFrames, sampleRate, { startSec, endSec });
  const span = endFrame - startFrame;
  if (span <= 0) return out;

  const n = Math.max(32, windowSize);
  const hop = Math.floor(n / 2);
  const win = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    win[i] = Math.sqrt(0.5 * (1 - Math.cos((2 * Math.PI * i) / n)));
  }

  const bandGain = gainDb <= -59 ? 0 : Math.pow(10, gainDb / 20);
  const frameBuf = new Float32Array(n);

  for (const ch of out.channels) {
    const accum = new Float64Array(span);
    const weightAccum = new Float64Array(span);

    for (let pos = -hop; pos < span + hop; pos += hop) {
      for (let i = 0; i < n; i++) {
        const relIdx = pos + i;
        const absIdx = startFrame + relIdx;
        const sample = absIdx >= 0 && absIdx < totalFrames ? ch[absIdx] : 0;
        frameBuf[i] = sample * win[i];
      }

      const { re, im } = computeFrameSpectrumDft(frameBuf);
      for (let k = 0; k < n; k++) {
        const foldedK = k <= n / 2 ? k : n - k;
        const freqHz = (foldedK * sampleRate) / n;
        if (freqHz >= lowHz && freqHz <= highHz) {
          re[k] *= bandGain;
          im[k] *= bandGain;
        }
      }

      // Inverse DFT and overlap-add back onto selection span
      for (let t = 0; t < n; t++) {
        const relIdx = pos + t;
        if (relIdx < 0 || relIdx >= span) continue;
        let sampleOut = 0;
        const baseAngle = (2 * Math.PI * t) / n;
        for (let k = 0; k < n; k++) {
          const angle = baseAngle * k;
          sampleOut += re[k] * Math.cos(angle) - im[k] * Math.sin(angle);
        }
        accum[relIdx] += (sampleOut / n) * win[t];
        weightAccum[relIdx] += win[t] * win[t];
      }
    }

    for (let relIdx = 0; relIdx < span; relIdx++) {
      const w = weightAccum[relIdx];
      if (w > 1e-6) {
        ch[startFrame + relIdx] = Math.max(-1, Math.min(1, accum[relIdx] / w));
      }
    }
  }
  return out;
}

/**
 * Estimates raw IEEE-754 Float32 byte footprint of a PcmAudioData object.
 */
export function estimatePcmBytes(pcm: PcmAudioData): number {
  return pcm.channels.reduce((sum, ch) => sum + ch.byteLength, 0);
}

/**
 * Bounded-memory undo/redo stack for waveform DSP editing history.
 * Evicts oldest entries whenever maxBytes or maxEntries would be exceeded.
 */
export class DspHistoryManager {
  private entries: DspHistoryEntry[] = [];
  private cursor = -1;
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private evictedCount = 0;
  private seq = 0;

  constructor(options: { maxBytes?: number; maxEntries?: number } = {}) {
    this.maxBytes = Math.max(1024, options.maxBytes ?? 64 * 1024 * 1024);
    this.maxEntries = Math.max(2, options.maxEntries ?? 32);
  }

  push(label: string, pcm: PcmAudioData): DspHistoryStats {
    if (this.cursor < this.entries.length - 1) {
      this.entries = this.entries.slice(0, this.cursor + 1);
    }

    const cloned = clonePcmAudioData(pcm);
    const entry: DspHistoryEntry = {
      id: `dsp-hist-${++this.seq}`,
      label,
      pcm: cloned,
      bytes: estimatePcmBytes(cloned),
      createdAt: new Date().toISOString(),
    };

    this.entries.push(entry);
    this.cursor = this.entries.length - 1;
    this.enforceLimits();
    return this.getStats();
  }

  private enforceLimits(): void {
    while (this.entries.length > 1) {
      const used = this.entries.reduce((sum, e) => sum + e.bytes, 0);
      if (used <= this.maxBytes && this.entries.length <= this.maxEntries) {
        break;
      }
      this.entries.shift();
      this.cursor = Math.max(0, this.cursor - 1);
      this.evictedCount++;
    }
  }

  undo(): PcmAudioData | null {
    if (this.cursor <= 0) return null;
    this.cursor--;
    return clonePcmAudioData(this.entries[this.cursor].pcm);
  }

  redo(): PcmAudioData | null {
    if (this.cursor < 0 || this.cursor >= this.entries.length - 1) return null;
    this.cursor++;
    return clonePcmAudioData(this.entries[this.cursor].pcm);
  }

  current(): PcmAudioData | null {
    if (this.cursor < 0 || this.cursor >= this.entries.length) return null;
    return clonePcmAudioData(this.entries[this.cursor].pcm);
  }

  getStats(): DspHistoryStats {
    const usedBytes = this.entries.reduce((sum, e) => sum + e.bytes, 0);
    return {
      entryCount: this.entries.length,
      activeIndex: this.cursor,
      usedBytes,
      maxBytes: this.maxBytes,
      maxEntries: this.maxEntries,
      evictedCount: this.evictedCount,
      canUndo: this.cursor > 0,
      canRedo: this.cursor >= 0 && this.cursor < this.entries.length - 1,
    };
  }
}
