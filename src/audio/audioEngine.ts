import type {
  AudioBufferMemoryStats,
  AudioCapabilityMode,
  AudioCapabilityReport,
  AudioChannelLayout,
  AudioClip,
  AudioCompatibilityMatrixEntry,
  AudioEngineErrorRecord,
  AudioEngineLifecycleSnapshot,
  AudioEngineLifecycleState,
  AudioErrorCode,
  AudioFormatSpec,
  AudioNodeGraphStats,
  AudioResourceOwner,
  AudioTrack,
  BufferOwnershipMode,
  ClipScheduleWindow,
  DisposeEngineOptions,
  DspSignalStageDescriptor,
  EqBand,
  MasterSettings,
  MeterSnapshot,
  ProjectData,
  TrackEffects,
  TrackGroup,
} from '../types/daw';
import { createDistortionCurve, createReverbImpulse } from './dspEffects';

const MAX_ERROR_LOG_ENTRIES = 50;
export const DEFAULT_BUFFER_MEMORY_BUDGET_BYTES = 256 * 1024 * 1024;
export const MIN_SAMPLE_RATE = 8000;

export interface ConnectableAudioNode {
  connect(destinationNode: AudioNode, output?: number, input?: number): AudioNode | void;
  disconnect(): void;
}

export function safeDisconnectNode(node: { disconnect?: () => void } | null | undefined): boolean {
  if (!node || typeof node.disconnect !== 'function') return false;
  try {
    node.disconnect();
    return true;
  } catch {
    return false;
  }
}

export class AudioNodeConnectionManager {
  private nodeIds = new WeakMap<object, number>();
  private nextId = 1;
  private edgesByKey = new Map<string, { owner: string; from: ConnectableAudioNode; to: AudioNode }>();
  private disconnectedCount = 0;

  private getNodeId(node: object): number {
    let id = this.nodeIds.get(node);
    if (id === undefined) {
      id = this.nextId++;
      this.nodeIds.set(node, id);
    }
    return id;
  }

  connectOnce(
    owner: string,
    from: ConnectableAudioNode,
    to: AudioNode,
    outputIndex?: number,
    inputIndex?: number
  ): boolean {
    const key = `${owner}:${this.getNodeId(from)}->${this.getNodeId(to)}:${outputIndex ?? 0}:${inputIndex ?? 0}`;
    if (this.edgesByKey.has(key)) {
      return false;
    }
    if (outputIndex !== undefined && inputIndex !== undefined) {
      from.connect(to, outputIndex, inputIndex);
    } else if (outputIndex !== undefined) {
      from.connect(to, outputIndex);
    } else {
      from.connect(to);
    }
    this.edgesByKey.set(key, { owner, from, to });
    return true;
  }

  disconnectOwner(owner: string): number {
    const seenNodes = new Set<ConnectableAudioNode>();
    let removedEdges = 0;
    for (const [key, edge] of Array.from(this.edgesByKey.entries())) {
      if (edge.owner === owner) {
        seenNodes.add(edge.from);
        this.edgesByKey.delete(key);
        removedEdges++;
      }
    }
    for (const node of seenNodes) {
      if (safeDisconnectNode(node)) {
        this.disconnectedCount++;
      }
    }
    return removedEdges;
  }

  clear(): void {
    const seenNodes = new Set<ConnectableAudioNode>();
    for (const edge of this.edgesByKey.values()) {
      seenNodes.add(edge.from);
    }
    this.edgesByKey.clear();
    for (const node of seenNodes) {
      if (safeDisconnectNode(node)) {
        this.disconnectedCount++;
      }
    }
  }

  getEdgeCount(): number {
    return this.edgesByKey.size;
  }

  getDisconnectedCount(): number {
    return this.disconnectedCount;
  }
}

export function estimateAudioBufferBytes(buffer: Pick<AudioBuffer, 'length' | 'numberOfChannels'>): number {
  const frames = Number.isFinite(buffer.length) ? Math.max(0, buffer.length) : 0;
  const channels = Number.isFinite(buffer.numberOfChannels) ? Math.max(0, buffer.numberOfChannels) : 0;
  return frames * channels * 4;
}
export const MAX_SAMPLE_RATE = 192000;
export const SUPPORTED_SAMPLE_RATES = [22050, 44100, 48000, 88200, 96000] as const;

export function normalizeSampleRate(rate: number | undefined, fallback = 44100): number {
  const safeFallback =
    Number.isFinite(fallback) && fallback >= MIN_SAMPLE_RATE && fallback <= MAX_SAMPLE_RATE
      ? Math.round(fallback)
      : 44100;
  if (rate === undefined || !Number.isFinite(rate) || rate <= 0) {
    return safeFallback;
  }
  return Math.round(Math.max(MIN_SAMPLE_RATE, Math.min(MAX_SAMPLE_RATE, rate)));
}

export function normalizeChannelCount(channels: number | undefined): 1 | 2 {
  return channels === 1 ? 1 : 2;
}

export function getChannelLayout(channels: 1 | 2): AudioChannelLayout {
  return channels === 1 ? 'mono' : 'stereo';
}

export function createAudioFormatSpec(sampleRate?: number, channels?: number): AudioFormatSpec {
  const normalizedRate = normalizeSampleRate(sampleRate);
  const normalizedChannels = normalizeChannelCount(channels);
  return {
    sampleRate: normalizedRate,
    channels: normalizedChannels,
    layout: getChannelLayout(normalizedChannels),
  };
}

export function framesForDuration(durationSec: number, sampleRate: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0;
  const safeRate = normalizeSampleRate(sampleRate);
  return Math.max(1, Math.ceil(durationSec * safeRate));
}

export function durationForFrames(frames: number, sampleRate: number): number {
  if (!Number.isFinite(frames) || frames <= 0) return 0;
  const safeRate = normalizeSampleRate(sampleRate);
  return frames / safeRate;
}

export class AudioEngineError extends Error {
  readonly code: AudioErrorCode;
  readonly recoverable: boolean;
  readonly context?: Record<string, string | number | boolean>;

  constructor(
    code: AudioErrorCode,
    message: string,
    options: { recoverable?: boolean; context?: Record<string, string | number | boolean>; cause?: unknown } = {}
  ) {
    super(message);
    this.name = 'AudioEngineError';
    this.code = code;
    this.recoverable = options.recoverable ?? true;
    this.context = options.context;
    if (options.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

export interface AudioEnvironmentLike {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
  OfflineAudioContext?: typeof OfflineAudioContext;
  navigator?: { mediaDevices?: { getUserMedia?: unknown } };
}

export function detectAudioCapabilities(
  env: AudioEnvironmentLike | undefined = typeof window !== 'undefined' ? (window as unknown as AudioEnvironmentLike) : undefined
): AudioCapabilityReport {
  const hasStandardAudioContext = typeof env?.AudioContext === 'function';
  const hasWebkitWebAudio = typeof env?.webkitAudioContext === 'function';
  const hasWebAudio = hasStandardAudioContext || hasWebkitWebAudio;
  const hasOfflineAudioContext = typeof env?.OfflineAudioContext === 'function';
  const hasMediaDevices = typeof env?.navigator?.mediaDevices?.getUserMedia === 'function';

  if (hasWebAudio) {
    return {
      supported: true,
      mode: 'realtime',
      hasWebAudio: true,
      hasWebkitWebAudio,
      hasOfflineAudioContext,
      hasMediaDevices,
      preferredSampleRate: 44100,
      fallbackReason: hasMediaDevices ? null : 'Microphone capture unavailable (navigator.mediaDevices missing).',
    };
  }

  if (hasOfflineAudioContext) {
    return {
      supported: true,
      mode: 'offline-only',
      hasWebAudio: false,
      hasWebkitWebAudio: false,
      hasOfflineAudioContext: true,
      hasMediaDevices,
      preferredSampleRate: 44100,
      fallbackReason: 'Real-time AudioContext unavailable; falling back to offline rendering only.',
    };
  }

  return {
    supported: false,
    mode: 'unsupported',
    hasWebAudio: false,
    hasWebkitWebAudio: false,
    hasOfflineAudioContext: false,
    hasMediaDevices,
    preferredSampleRate: null,
    fallbackReason: 'Web Audio API is not supported in this environment.',
  };
}

export interface BrowserAudioCompatibilityProfile {
  id: string;
  label: string;
  env: AudioEnvironmentLike | undefined;
  expectedMode: AudioCapabilityMode;
  expectedCanRecord: boolean;
}

export const DEFAULT_BROWSER_AUDIO_PROFILES: readonly BrowserAudioCompatibilityProfile[] = [
  {
    id: 'modern-chromium-firefox',
    label: 'Modern Desktop (AudioContext + Offline + Mic)',
    env: {
      AudioContext: (class {}) as unknown as typeof AudioContext,
      OfflineAudioContext: (class {}) as unknown as typeof OfflineAudioContext,
      navigator: { mediaDevices: { getUserMedia: async () => null } },
    },
    expectedMode: 'realtime',
    expectedCanRecord: true,
  },
  {
    id: 'legacy-webkit-safari',
    label: 'Legacy WebKit (webkitAudioContext, no mic)',
    env: {
      webkitAudioContext: (class {}) as unknown as typeof AudioContext,
      OfflineAudioContext: (class {}) as unknown as typeof OfflineAudioContext,
    },
    expectedMode: 'realtime',
    expectedCanRecord: false,
  },
  {
    id: 'offline-worker-fallback',
    label: 'Offline Render Fallback (OfflineAudioContext only)',
    env: {
      OfflineAudioContext: (class {}) as unknown as typeof OfflineAudioContext,
    },
    expectedMode: 'offline-only',
    expectedCanRecord: false,
  },
  {
    id: 'unsupported-headless',
    label: 'Unsupported / SSR Environment',
    env: undefined,
    expectedMode: 'unsupported',
    expectedCanRecord: false,
  },
];

export function evaluateAudioCompatibilityMatrix(
  profiles: readonly BrowserAudioCompatibilityProfile[] = DEFAULT_BROWSER_AUDIO_PROFILES
): AudioCompatibilityMatrixEntry[] {
  return profiles.map((profile) => {
    const report = detectAudioCapabilities(profile.env);
    const passed =
      report.mode === profile.expectedMode && report.hasMediaDevices === profile.expectedCanRecord;
    return {
      id: profile.id,
      label: profile.label,
      expectedMode: profile.expectedMode,
      expectedCanRecord: profile.expectedCanRecord,
      report,
      passed,
    };
  });
}

export interface BufferOwnershipRecord {
  key: string;
  owner: AudioResourceOwner;
  mode: BufferOwnershipMode;
  byteLength: number;
}

interface TrackGraphNodes {
  input: GainNode;
  fxGain: GainNode;
  highPass: BiquadFilterNode;
  lowPass: BiquadFilterNode;
  eqFilters: BiquadFilterNode[];
  compressor: DynamicsCompressorNode;
  distDry: GainNode;
  distWet: GainNode;
  shaper: WaveShaperNode;
  delayNode: DelayNode;
  delayFeedback: GainNode;
  delayWet: GainNode;
  echoNode: DelayNode;
  echoDamping: BiquadFilterNode;
  echoFeedback: GainNode;
  echoWet: GainNode;
  reverbConvolver: ConvolverNode;
  reverbWet: GainNode;
  reverbKey: string;
  panner: StereoPannerNode;
  fader: GainNode;
  analyser: AnalyserNode;
  timeDomainBuf: Float32Array<ArrayBuffer>;
}

interface MasterGraphNodes {
  input: GainNode;
  eqFilters: BiquadFilterNode[];
  compressor: DynamicsCompressorNode;
  limiter: DynamicsCompressorNode;
  bypassDirect: GainNode;
  processedGain: GainNode;
  masterFader: GainNode;
  splitter: ChannelSplitterNode;
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
  spectrumAnalyser: AnalyserNode;
  bufL: Float32Array<ArrayBuffer>;
  bufR: Float32Array<ArrayBuffer>;
  spectrumBuf: Float32Array<ArrayBuffer>;
}

function buildTrackChain(
  ctx: BaseAudioContext,
  track: AudioTrack,
  destination: AudioNode,
  connectionManager?: AudioNodeConnectionManager
): TrackGraphNodes {
  const input = ctx.createGain();
  const fxGain = ctx.createGain();
  fxGain.gain.value = Math.pow(10, track.effects.gainDb / 20);

  const highPass = ctx.createBiquadFilter();
  highPass.type = 'highpass';
  highPass.frequency.value = track.effects.highPassEnabled ? track.effects.highPassHz : 10;

  const lowPass = ctx.createBiquadFilter();
  lowPass.type = 'lowpass';
  lowPass.frequency.value = track.effects.lowPassEnabled ? track.effects.lowPassHz : 22000;

  const eqFilters = track.eq.map((band) => {
    const f = ctx.createBiquadFilter();
    f.type = band.type;
    f.frequency.value = band.frequency;
    f.Q.value = band.q;
    f.gain.value = band.enabled ? band.gain : 0;
    return f;
  });

  const compressor = ctx.createDynamicsCompressor();
  applyCompressorParams(compressor, track.effects.compressor);

  // Distortion parallel blend
  const distDry = ctx.createGain();
  const distWet = ctx.createGain();
  const shaper = ctx.createWaveShaper();
  shaper.oversample = '2x';
  shaper.curve = createDistortionCurve(track.effects.distortion.enabled ? track.effects.distortion.drive : 0);
  distDry.gain.value = track.effects.distortion.enabled ? 1 - track.effects.distortion.mix : 1;
  distWet.gain.value = track.effects.distortion.enabled ? track.effects.distortion.mix : 0;
  const distSum = ctx.createGain();

  // Delay send
  const delayNode = ctx.createDelay(2.0);
  delayNode.delayTime.value = Math.max(0.01, Math.min(1.8, track.effects.delay.time));
  const delayFeedback = ctx.createGain();
  delayFeedback.gain.value = track.effects.delay.enabled ? Math.min(0.88, track.effects.delay.feedback) : 0;
  const delayWet = ctx.createGain();
  delayWet.gain.value = track.effects.delay.enabled ? track.effects.delay.mix : 0;

  // Echo send (damped tape-style delay)
  const echoNode = ctx.createDelay(2.0);
  echoNode.delayTime.value = Math.max(0.02, Math.min(1.8, track.effects.echo.time));
  const echoDamping = ctx.createBiquadFilter();
  echoDamping.type = 'lowpass';
  echoDamping.frequency.value = track.effects.echo.dampingHz;
  const echoFeedback = ctx.createGain();
  echoFeedback.gain.value = track.effects.echo.enabled ? Math.min(0.88, track.effects.echo.feedback) : 0;
  const echoWet = ctx.createGain();
  echoWet.gain.value = track.effects.echo.enabled ? track.effects.echo.mix : 0;

  // Reverb send
  const reverbConvolver = ctx.createConvolver();
  const reverbKey = `${track.effects.reverb.roomSize}-${track.effects.reverb.decay.toFixed(1)}`;
  reverbConvolver.buffer = createReverbImpulse(ctx, track.effects.reverb.decay, track.effects.reverb.roomSize);
  const reverbWet = ctx.createGain();
  reverbWet.gain.value = track.effects.reverb.enabled ? track.effects.reverb.mix : 0;

  const postFxSum = ctx.createGain();
  const panner = ctx.createStereoPanner();
  panner.pan.value = Math.max(-1, Math.min(1, track.pan));

  const fader = ctx.createGain();
  fader.gain.value = track.volume;

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.75;

  // Wire serial chain: input -> fxGain -> HP -> LP -> EQ bands -> compressor
  let node: AudioNode = input;
  node.connect(fxGain);
  node = fxGain;
  node.connect(highPass);
  node = highPass;
  node.connect(lowPass);
  node = lowPass;
  for (const eq of eqFilters) {
    node.connect(eq);
    node = eq;
  }
  node.connect(compressor);

  // Distortion parallel blend
  compressor.connect(distDry).connect(distSum);
  compressor.connect(shaper).connect(distWet).connect(distSum);

  // Direct + parallel Delay / Echo / Reverb sends into postFxSum
  distSum.connect(postFxSum);

  distSum.connect(delayNode);
  delayNode.connect(delayFeedback).connect(delayNode);
  delayNode.connect(delayWet).connect(postFxSum);

  distSum.connect(echoNode);
  echoNode.connect(echoDamping).connect(echoFeedback).connect(echoNode);
  echoDamping.connect(echoWet).connect(postFxSum);

  distSum.connect(reverbConvolver).connect(reverbWet).connect(postFxSum);

  // Output strip
  postFxSum.connect(panner).connect(fader).connect(analyser);
  if (connectionManager) {
    connectionManager.connectOnce(`track:${track.id}`, analyser, destination);
  } else {
    analyser.connect(destination);
  }

  return {
    input,
    fxGain,
    highPass,
    lowPass,
    eqFilters,
    compressor,
    distDry,
    distWet,
    shaper,
    delayNode,
    delayFeedback,
    delayWet,
    echoNode,
    echoDamping,
    echoFeedback,
    echoWet,
    reverbConvolver,
    reverbWet,
    reverbKey,
    panner,
    fader,
    analyser,
    timeDomainBuf: new Float32Array(new ArrayBuffer(512 * 4)),
  };
}

function applyCompressorParams(
  node: DynamicsCompressorNode,
  cfg: { enabled: boolean; threshold: number; ratio: number; attack: number; release: number; knee?: number }
) {
  if (!cfg.enabled) {
    node.threshold.value = 0;
    node.ratio.value = 1;
    node.knee.value = 0;
    return;
  }
  node.threshold.value = cfg.threshold;
  node.ratio.value = Math.max(1, Math.min(20, cfg.ratio));
  node.attack.value = Math.max(0.001, Math.min(0.5, cfg.attack));
  node.release.value = Math.max(0.02, Math.min(1.0, cfg.release));
  node.knee.value = cfg.knee ?? 10;
}

function buildMasterChain(
  ctx: BaseAudioContext,
  master: MasterSettings,
  connectionManager?: AudioNodeConnectionManager
): MasterGraphNodes {
  const input = ctx.createGain();
  const bypassDirect = ctx.createGain();
  const processedGain = ctx.createGain();

  const eqFilters = master.eq.map((band) => {
    const f = ctx.createBiquadFilter();
    f.type = band.type;
    f.frequency.value = band.frequency;
    f.Q.value = band.q;
    f.gain.value = band.enabled ? band.gain : 0;
    return f;
  });

  const compressor = ctx.createDynamicsCompressor();
  applyCompressorParams(compressor, master.compressor);

  const limiter = ctx.createDynamicsCompressor();
  if (master.limiter.enabled) {
    limiter.threshold.value = master.limiter.ceilingDb;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = master.limiter.release;
  } else {
    limiter.threshold.value = 0;
    limiter.ratio.value = 1;
  }

  const masterFader = ctx.createGain();
  masterFader.gain.value = master.volume;

  const splitter = ctx.createChannelSplitter(2);
  const analyserL = ctx.createAnalyser();
  const analyserR = ctx.createAnalyser();
  const spectrumAnalyser = ctx.createAnalyser();
  analyserL.fftSize = 512;
  analyserR.fftSize = 512;
  spectrumAnalyser.fftSize = 1024;
  spectrumAnalyser.smoothingTimeConstant = 0.78;

  // Processed chain
  let node: AudioNode = input;
  for (const eq of eqFilters) {
    node.connect(eq);
    node = eq;
  }
  node.connect(compressor).connect(limiter).connect(processedGain).connect(masterFader);

  // Bypass direct path
  input.connect(bypassDirect).connect(masterFader);
  bypassDirect.gain.value = master.bypass ? 1 : 0;
  processedGain.gain.value = master.bypass ? 0 : 1;

  // Metering & destination
  if (connectionManager) {
    connectionManager.connectOnce('master', masterFader, ctx.destination);
  } else {
    masterFader.connect(ctx.destination);
  }
  masterFader.connect(spectrumAnalyser);
  masterFader.connect(splitter);
  splitter.connect(analyserL, 0);
  splitter.connect(analyserR, 1);

  return {
    input,
    eqFilters,
    compressor,
    limiter,
    bypassDirect,
    processedGain,
    masterFader,
    splitter,
    analyserL,
    analyserR,
    spectrumAnalyser,
    bufL: new Float32Array(new ArrayBuffer(512 * 4)),
    bufR: new Float32Array(new ArrayBuffer(512 * 4)),
    spectrumBuf: new Float32Array(new ArrayBuffer(512 * 4)),
  };
}

export function computeTimeDomainMetrics(
  samples: ArrayLike<number>
): { peak: number; rms: number; clippedSamples: number } {
  const len = samples.length;
  if (len === 0) {
    return { peak: 0, rms: 0, clippedSamples: 0 };
  }
  let peak = 0;
  let sumSq = 0;
  let clippedSamples = 0;
  for (let i = 0; i < len; i++) {
    const raw = samples[i];
    const v = Number.isFinite(raw) ? raw : 0;
    const a = Math.abs(v);
    if (a > peak) peak = a;
    if (a > 1) clippedSamples++;
    sumSq += v * v;
  }
  return { peak, rms: Math.sqrt(sumSq / len), clippedSamples };
}

export function computeEffectiveTrackGain(
  track: Pick<AudioTrack, 'volume' | 'muted' | 'solo' | 'groupId'>,
  groups: readonly TrackGroup[],
  anySolo: boolean
): number {
  const group = track.groupId ? groups.find((g) => g.id === track.groupId) : null;
  const isAudible = (!anySolo || track.solo) && !track.muted && !(group?.muted);
  if (!isAudible) return 0;
  const trackVol = Number.isFinite(track.volume) ? Math.max(0, track.volume) : 0;
  const groupVol = group && Number.isFinite(group.volume) ? Math.max(0, group.volume) : 1;
  return trackVol * groupVol;
}

export function resolveClipScheduleWindow(
  clip: AudioClip,
  fromTimeSec: number,
  anchorCtxTime: number,
  bufferDurationSec: number
): ClipScheduleWindow | null {
  if (!Number.isFinite(clip.startTime) || !Number.isFinite(clip.duration) || !Number.isFinite(bufferDurationSec)) {
    return null;
  }
  const safeFrom = Math.max(0, Number.isFinite(fromTimeSec) ? fromTimeSec : 0);
  const clipEnd = clip.startTime + clip.duration;
  if (clipEnd <= safeFrom || clip.duration <= 0) return null;

  let scheduleWhen = anchorCtxTime + (clip.startTime - safeFrom);
  let bufferOffset = Math.max(0, Number.isFinite(clip.offset) ? clip.offset : 0);
  let playDuration = clip.duration;

  if (clip.startTime < safeFrom) {
    const elapsed = safeFrom - clip.startTime;
    scheduleWhen = anchorCtxTime;
    bufferOffset += elapsed;
    playDuration -= elapsed;
  }

  if (bufferOffset >= bufferDurationSec || playDuration <= 0.005) return null;
  playDuration = Math.min(playDuration, bufferDurationSec - bufferOffset);
  if (playDuration <= 0.005) return null;

  const baseGain = Number.isFinite(clip.gain) ? Math.max(0, clip.gain) : 1;
  const fadeIn = Math.min(Math.max(0, clip.fadeIn || 0), playDuration * 0.45);
  const fadeOut = Math.min(Math.max(0, clip.fadeOut || 0), playDuration * 0.45);

  return {
    scheduleWhen,
    bufferOffset,
    playDuration,
    fadeIn: clip.startTime >= safeFrom ? fadeIn : 0,
    fadeOut,
    baseGain,
  };
}

function computePeakRms(analyser: AnalyserNode, buf: Float32Array<ArrayBuffer>): { peak: number; rms: number } {
  analyser.getFloatTimeDomainData(buf);
  const { peak, rms } = computeTimeDomainMetrics(buf);
  return { peak, rms };
}

export class SoundForgeAudioEngine {
  private ctx: AudioContext | null = null;
  private bufferCache = new Map<string, AudioBuffer>();
  private bufferOwnership = new Map<string, BufferOwnershipRecord>();
  private bufferMemoryBudgetBytes = DEFAULT_BUFFER_MEMORY_BUDGET_BYTES;
  private bufferEvictionCount = 0;
  private connectionManager = new AudioNodeConnectionManager();
  private trackGraphs = new Map<string, TrackGraphNodes>();
  private masterGraph: MasterGraphNodes | null = null;
  private activeSources: AudioBufferSourceNode[] = [];
  private activeOneShot: AudioBufferSourceNode | null = null;

  private lifecycleState: AudioEngineLifecycleState = 'uninitialized';
  private lifecycleListeners = new Set<(snapshot: AudioEngineLifecycleSnapshot) => void>();
  private errorLog: AudioEngineErrorRecord[] = [];
  private errorListeners = new Set<(record: AudioEngineErrorRecord) => void>();

  private isPlaying = false;
  private startContextTime = 0;
  private startProjectOffset = 0;
  private currentProject: ProjectData | null = null;
  private metronomeEnabled = false;
  private metronomeTimer: number | null = null;
  private loopTimer: number | null = null;
  private lastScheduledBeat = -1;

  getLifecycleState(): AudioEngineLifecycleState {
    return this.lifecycleState;
  }

  getLifecycleSnapshot(): AudioEngineLifecycleSnapshot {
    return {
      state: this.lifecycleState,
      hasContext: this.ctx !== null,
      sampleRate: this.ctx ? this.ctx.sampleRate : null,
      activeTrackCount: this.trackGraphs.size,
      cachedBufferCount: this.bufferCache.size,
      activeSourceCount: this.activeSources.length + (this.activeOneShot ? 1 : 0),
      isPlaying: this.isPlaying,
    };
  }

  onLifecycleChange(listener: (snapshot: AudioEngineLifecycleSnapshot) => void): () => void {
    this.lifecycleListeners.add(listener);
    return () => {
      this.lifecycleListeners.delete(listener);
    };
  }

  private setLifecycleState(next: AudioEngineLifecycleState): void {
    if (this.lifecycleState === next) return;
    this.lifecycleState = next;
    const snap = this.getLifecycleSnapshot();
    for (const listener of this.lifecycleListeners) {
      listener(snap);
    }
  }

  getBufferOwnership(key: string): BufferOwnershipRecord | undefined {
    return this.bufferOwnership.get(key);
  }

  onError(listener: (record: AudioEngineErrorRecord) => void): () => void {
    this.errorListeners.add(listener);
    return () => {
      this.errorListeners.delete(listener);
    };
  }

  getErrorLog(): AudioEngineErrorRecord[] {
    return this.errorLog.map((entry) => ({
      ...entry,
      context: entry.context ? { ...entry.context } : undefined,
    }));
  }

  clearErrorLog(): void {
    this.errorLog = [];
  }

  reportError(
    code: AudioErrorCode,
    message: string,
    options: { recoverable?: boolean; context?: Record<string, string | number | boolean> } = {}
  ): AudioEngineErrorRecord {
    const record: AudioEngineErrorRecord = {
      code,
      message,
      recoverable: options.recoverable ?? true,
      timestamp: new Date().toISOString(),
      context: options.context ? { ...options.context } : undefined,
    };
    this.errorLog.push(record);
    if (this.errorLog.length > MAX_ERROR_LOG_ENTRIES) {
      this.errorLog.splice(0, this.errorLog.length - MAX_ERROR_LOG_ENTRIES);
    }
    for (const listener of this.errorListeners) {
      listener(record);
    }
    return record;
  }

  getCapabilities(env?: AudioEnvironmentLike): AudioCapabilityReport {
    return detectAudioCapabilities(env);
  }

  ensureContext(): AudioContext {
    if (!this.ctx) {
      const env = typeof window !== 'undefined' ? (window as unknown as AudioEnvironmentLike) : undefined;
      const AudioCtx = env?.AudioContext ?? env?.webkitAudioContext;
      if (typeof AudioCtx !== 'function') {
        this.setLifecycleState('error');
        const msg = 'Web Audio API AudioContext is unavailable in this environment';
        this.reportError('CONTEXT_UNAVAILABLE', msg, { recoverable: false });
        throw new AudioEngineError('CONTEXT_UNAVAILABLE', msg, { recoverable: false });
      }
      this.ctx = new AudioCtx();
      this.setLifecycleState(this.ctx.state === 'running' ? 'running' : 'ready');
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx
        .resume()
        .then(() => {
          if (this.ctx && this.ctx.state === 'running') {
            this.setLifecycleState('running');
          }
        })
        .catch((err: unknown) => {
          this.reportError('CONTEXT_RESUME_FAILED', err instanceof Error ? err.message : 'Failed to resume AudioContext');
        });
    }
    return this.ctx;
  }

  getMasterInput(): AudioNode {
    const ctx = this.ensureContext();
    if (!this.masterGraph) {
      const fallbackMaster: MasterSettings = this.currentProject?.master ?? {
        volume: 0.9,
        bypass: false,
        eq: [],
        compressor: { enabled: false, threshold: -14, ratio: 2, attack: 0.015, release: 0.2 },
        limiter: { enabled: true, ceilingDb: -0.5, release: 0.08 },
      };
      this.masterGraph = buildMasterChain(ctx, fallbackMaster, this.connectionManager);
    }
    return this.masterGraph.input;
  }

  getBufferKey(projectId: string, sourceType: 'project' | 'library', fileName: string): string {
    return sourceType === 'library' ? `library:${fileName}` : `project:${projectId}:${fileName}`;
  }

  getCachedBuffer(projectId: string, sourceType: 'project' | 'library', fileName: string): AudioBuffer | undefined {
    const key = this.getBufferKey(projectId, sourceType, fileName);
    const buf = this.bufferCache.get(key);
    if (buf) {
      // Refresh LRU insertion order on cache hit.
      this.bufferCache.delete(key);
      this.bufferCache.set(key, buf);
    }
    return buf;
  }

  setBufferMemoryBudget(budgetBytes: number): void {
    if (!Number.isFinite(budgetBytes) || budgetBytes <= 0) {
      throw new AudioEngineError('BUDGET_EXCEEDED', 'Buffer memory budget must be a positive number of bytes');
    }
    this.bufferMemoryBudgetBytes = Math.floor(budgetBytes);
    this.enforceBufferMemoryBudget();
  }

  getBufferMemoryStats(): AudioBufferMemoryStats {
    let totalBytes = 0;
    for (const [key, buf] of this.bufferCache.entries()) {
      const rec = this.bufferOwnership.get(key);
      totalBytes += rec ? rec.byteLength : estimateAudioBufferBytes(buf);
    }
    return {
      totalBytes,
      budgetBytes: this.bufferMemoryBudgetBytes,
      bufferCount: this.bufferCache.size,
      utilizationRatio: this.bufferMemoryBudgetBytes > 0 ? totalBytes / this.bufferMemoryBudgetBytes : 0,
      evictionCount: this.bufferEvictionCount,
    };
  }

  evictBuffer(key: string): boolean {
    const removed = this.bufferCache.delete(key);
    this.bufferOwnership.delete(key);
    if (removed) {
      this.bufferEvictionCount++;
    }
    return removed;
  }

  clearUnusedBuffers(activeKeys: ReadonlySet<string> = new Set()): number {
    let removedCount = 0;
    for (const key of Array.from(this.bufferCache.keys())) {
      if (!activeKeys.has(key) && this.evictBuffer(key)) {
        removedCount++;
      }
    }
    return removedCount;
  }

  private enforceBufferMemoryBudget(protectedKey?: string): void {
    let stats = this.getBufferMemoryStats();
    if (stats.totalBytes <= this.bufferMemoryBudgetBytes) return;

    for (const key of Array.from(this.bufferCache.keys())) {
      if (stats.totalBytes <= this.bufferMemoryBudgetBytes) break;
      if (key === protectedKey) continue;
      this.evictBuffer(key);
      stats = this.getBufferMemoryStats();
    }

    if (stats.totalBytes > this.bufferMemoryBudgetBytes) {
      this.reportError('BUDGET_EXCEEDED', 'Audio buffer cache exceeds configured memory budget', {
        context: {
          totalBytes: stats.totalBytes,
          budgetBytes: this.bufferMemoryBudgetBytes,
        },
      });
    }
  }

  setCachedBuffer(
    projectId: string,
    sourceType: 'project' | 'library',
    fileName: string,
    buffer: AudioBuffer,
    ownership: { owner?: AudioResourceOwner; mode?: BufferOwnershipMode } = {}
  ): void {
    const key = this.getBufferKey(projectId, sourceType, fileName);
    const byteLength = estimateAudioBufferBytes(buffer);
    if (this.bufferCache.has(key)) {
      this.bufferCache.delete(key);
    }
    this.bufferCache.set(key, buffer);
    this.bufferOwnership.set(key, {
      key,
      owner: ownership.owner ?? 'engine',
      mode: ownership.mode ?? 'owned',
      byteLength,
    });
    this.enforceBufferMemoryBudget(key);
  }

  async loadBuffer(projectId: string, sourceType: 'project' | 'library', fileName: string): Promise<AudioBuffer> {
    const key = this.getBufferKey(projectId, sourceType, fileName);
    const existing = this.bufferCache.get(key);
    if (existing) return existing;

    const url =
      sourceType === 'library'
        ? `/api/library/file/${encodeURIComponent(fileName)}`
        : `/api/projects/${encodeURIComponent(projectId)}/audio/${encodeURIComponent(fileName)}`;

    const res = await fetch(url);
    if (!res.ok) {
      const msg = `Failed to fetch audio asset ${fileName} (HTTP ${res.status})`;
      this.reportError('ASSET_FETCH_FAILED', msg, {
        context: { projectId, sourceType, fileName, status: res.status },
      });
      throw new AudioEngineError('ASSET_FETCH_FAILED', msg, {
        context: { projectId, sourceType, fileName, status: res.status },
      });
    }
    const arrayBuffer = await res.arrayBuffer();
    const ctx = this.ensureContext();
    let decoded: AudioBuffer;
    try {
      decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    } catch (err) {
      const msg = `Failed to decode audio asset ${fileName}`;
      this.reportError('DECODE_FAILED', msg, {
        context: { projectId, sourceType, fileName },
      });
      throw new AudioEngineError('DECODE_FAILED', msg, {
        cause: err,
        context: { projectId, sourceType, fileName },
      });
    }
    this.setCachedBuffer(projectId, sourceType, fileName, decoded, {
      owner: 'engine',
      mode: 'owned',
    });
    return decoded;
  }

  async preloadProjectBuffers(project: ProjectData): Promise<void> {
    const tasks: Promise<unknown>[] = [];
    for (const track of project.tracks) {
      for (const clip of track.clips) {
        tasks.push(
          this.loadBuffer(project.id, clip.sourceType, clip.fileName).catch(() => null)
        );
      }
    }
    await Promise.all(tasks);
  }

  setMetronome(enabled: boolean): void {
    this.metronomeEnabled = enabled;
  }

  getNodeGraphStats(): AudioNodeGraphStats {
    return {
      trackCount: this.trackGraphs.size,
      edgeCount: this.connectionManager.getEdgeCount(),
      hasMaster: this.masterGraph !== null,
      disconnectedCount: this.connectionManager.getDisconnectedCount(),
    };
  }

  private disconnectTrackNodes(trackId: string, graph: TrackGraphNodes): void {
    this.connectionManager.disconnectOwner(`track:${trackId}`);
    const nodes: Array<{ disconnect?: () => void }> = [
      graph.input,
      graph.fxGain,
      graph.highPass,
      graph.lowPass,
      ...graph.eqFilters,
      graph.compressor,
      graph.distDry,
      graph.distWet,
      graph.shaper,
      graph.delayNode,
      graph.delayFeedback,
      graph.delayWet,
      graph.echoNode,
      graph.echoDamping,
      graph.echoFeedback,
      graph.echoWet,
      graph.reverbConvolver,
      graph.reverbWet,
      graph.panner,
      graph.fader,
      graph.analyser,
    ];
    for (const node of nodes) {
      safeDisconnectNode(node);
    }
  }

  private disconnectMasterNodes(mg: MasterGraphNodes): void {
    this.connectionManager.disconnectOwner('master');
    const nodes: Array<{ disconnect?: () => void }> = [
      mg.input,
      ...mg.eqFilters,
      mg.compressor,
      mg.limiter,
      mg.bypassDirect,
      mg.processedGain,
      mg.masterFader,
      mg.splitter,
      mg.analyserL,
      mg.analyserR,
      mg.spectrumAnalyser,
    ];
    for (const node of nodes) {
      safeDisconnectNode(node);
    }
  }

  async dispose(options: DisposeEngineOptions = {}): Promise<void> {
    this.stop();
    this.stopPreview();

    for (const [id, graph] of this.trackGraphs.entries()) {
      this.disconnectTrackNodes(id, graph);
    }
    this.trackGraphs.clear();

    if (this.masterGraph) {
      this.disconnectMasterNodes(this.masterGraph);
      this.masterGraph = null;
    }

    this.connectionManager.clear();

    if (options.clearBuffers !== false) {
      this.bufferCache.clear();
      this.bufferOwnership.clear();
    }

    if (options.clearErrorLog) {
      this.clearErrorLog();
    }

    const activeCtx = this.ctx;
    this.ctx = null;
    this.currentProject = null;
    this.lastScheduledBeat = -1;

    if (activeCtx && activeCtx.state !== 'closed' && typeof activeCtx.close === 'function') {
      try {
        await activeCtx.close();
      } catch (err) {
        this.reportError(
          'GRAPH_ERROR',
          err instanceof Error ? err.message : 'Failed to close AudioContext during dispose'
        );
      }
    }

    this.setLifecycleState('disposed');
  }

  syncProjectGraph(project: ProjectData): void {
    this.currentProject = project;
    if (!this.ctx) return;
    const ctx = this.ctx;

    if (!this.masterGraph) {
      this.masterGraph = buildMasterChain(ctx, project.master, this.connectionManager);
    } else {
      this.updateMasterNodes(project.master);
    }

    const anySolo = project.tracks.some((t) => t.solo);
    const validIds = new Set(project.tracks.map((t) => t.id));
    for (const [id, graph] of this.trackGraphs.entries()) {
      if (!validIds.has(id)) {
        this.disconnectTrackNodes(id, graph);
        this.trackGraphs.delete(id);
      }
    }

    for (const track of project.tracks) {
      let graph = this.trackGraphs.get(track.id);
      if (!graph) {
        graph = buildTrackChain(ctx, track, this.masterGraph.input, this.connectionManager);
        this.trackGraphs.set(track.id, graph);
      }

      const effectiveGain = computeEffectiveTrackGain(track, project.groups, anySolo);
      this.updateTrackNodes(ctx, graph, track, effectiveGain);
    }
  }

  private updateMasterNodes(master: MasterSettings): void {
    if (!this.masterGraph || !this.ctx) return;
    const now = this.ctx.currentTime;
    const mg = this.masterGraph;

    mg.masterFader.gain.setTargetAtTime(master.volume, now, 0.015);
    mg.bypassDirect.gain.setTargetAtTime(master.bypass ? 1 : 0, now, 0.015);
    mg.processedGain.gain.setTargetAtTime(master.bypass ? 0 : 1, now, 0.015);

    master.eq.forEach((band, i) => {
      const f = mg.eqFilters[i];
      if (!f) return;
      f.frequency.setTargetAtTime(band.frequency, now, 0.02);
      f.Q.setTargetAtTime(band.q, now, 0.02);
      f.gain.setTargetAtTime(band.enabled ? band.gain : 0, now, 0.02);
    });

    applyCompressorParams(mg.compressor, master.compressor);
    if (master.limiter.enabled) {
      mg.limiter.threshold.setTargetAtTime(master.limiter.ceilingDb, now, 0.015);
      mg.limiter.ratio.setTargetAtTime(20, now, 0.015);
      mg.limiter.release.setTargetAtTime(master.limiter.release, now, 0.015);
    } else {
      mg.limiter.threshold.setTargetAtTime(0, now, 0.015);
      mg.limiter.ratio.setTargetAtTime(1, now, 0.015);
    }
  }

  private updateTrackNodes(
    ctx: AudioContext,
    g: TrackGraphNodes,
    track: AudioTrack,
    effectiveVolume: number
  ): void {
    const now = ctx.currentTime;
    const fx: TrackEffects = track.effects;

    g.fader.gain.setTargetAtTime(effectiveVolume, now, 0.015);
    g.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, track.pan)), now, 0.015);
    g.fxGain.gain.setTargetAtTime(Math.pow(10, fx.gainDb / 20), now, 0.015);

    g.highPass.frequency.setTargetAtTime(fx.highPassEnabled ? fx.highPassHz : 10, now, 0.02);
    g.lowPass.frequency.setTargetAtTime(fx.lowPassEnabled ? fx.lowPassHz : 22000, now, 0.02);

    track.eq.forEach((band: EqBand, idx: number) => {
      const f = g.eqFilters[idx];
      if (!f) return;
      f.frequency.setTargetAtTime(band.frequency, now, 0.02);
      f.Q.setTargetAtTime(band.q, now, 0.02);
      f.gain.setTargetAtTime(band.enabled ? band.gain : 0, now, 0.02);
    });

    applyCompressorParams(g.compressor, fx.compressor);

    g.shaper.curve = createDistortionCurve(fx.distortion.enabled ? fx.distortion.drive : 0);
    g.distDry.gain.setTargetAtTime(fx.distortion.enabled ? 1 - fx.distortion.mix : 1, now, 0.02);
    g.distWet.gain.setTargetAtTime(fx.distortion.enabled ? fx.distortion.mix : 0, now, 0.02);

    g.delayNode.delayTime.setTargetAtTime(Math.max(0.01, Math.min(1.8, fx.delay.time)), now, 0.03);
    g.delayFeedback.gain.setTargetAtTime(fx.delay.enabled ? Math.min(0.88, fx.delay.feedback) : 0, now, 0.02);
    g.delayWet.gain.setTargetAtTime(fx.delay.enabled ? fx.delay.mix : 0, now, 0.02);

    g.echoNode.delayTime.setTargetAtTime(Math.max(0.02, Math.min(1.8, fx.echo.time)), now, 0.03);
    g.echoDamping.frequency.setTargetAtTime(fx.echo.dampingHz, now, 0.03);
    g.echoFeedback.gain.setTargetAtTime(fx.echo.enabled ? Math.min(0.88, fx.echo.feedback) : 0, now, 0.02);
    g.echoWet.gain.setTargetAtTime(fx.echo.enabled ? fx.echo.mix : 0, now, 0.02);

    const nextRevKey = `${fx.reverb.roomSize}-${fx.reverb.decay.toFixed(1)}`;
    if (nextRevKey !== g.reverbKey) {
      g.reverbConvolver.buffer = createReverbImpulse(ctx, fx.reverb.decay, fx.reverb.roomSize);
      g.reverbKey = nextRevKey;
    }
    g.reverbWet.gain.setTargetAtTime(fx.reverb.enabled ? fx.reverb.mix : 0, now, 0.02);
  }

  async play(project: ProjectData, fromTimeSec: number): Promise<void> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    this.stopSourcesOnly();
    await this.preloadProjectBuffers(project);
    this.syncProjectGraph(project);

    const safeFrom = Math.max(0, fromTimeSec);
    this.startContextTime = ctx.currentTime + 0.03;
    this.startProjectOffset = safeFrom;
    this.isPlaying = true;
    this.lastScheduledBeat = Math.floor((safeFrom / 60) * project.bpm) - 1;

    this.scheduleAllClips(ctx, project, safeFrom, this.startContextTime);

    // Loop & metronome monitor timer
    if (this.loopTimer !== null) window.clearInterval(this.loopTimer);
    this.loopTimer = window.setInterval(() => {
      if (!this.isPlaying || !this.currentProject || !this.ctx) return;
      const pos = this.getPlayheadTime();
      const proj = this.currentProject;

      // Metronome click lookahead
      if (this.metronomeEnabled) {
        const secPerBeat = 60 / Math.max(40, proj.bpm);
        const currentBeat = Math.floor(pos / secPerBeat);
        if (currentBeat > this.lastScheduledBeat) {
          this.lastScheduledBeat = currentBeat;
          const isDownbeat = currentBeat % proj.timeSignature[0] === 0;
          this.triggerClick(this.ctx, isDownbeat);
        }
      }

      if (proj.loopEnabled && proj.loopEnd > proj.loopStart + 0.25 && pos >= proj.loopEnd) {
        void this.play(proj, proj.loopStart);
      }
    }, 25);
  }

  private triggerClick(ctx: AudioContext, accent: boolean): void {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1320 : 880, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(accent ? 0.22 : 0.13, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  private scheduleAllClips(
    ctx: BaseAudioContext,
    project: ProjectData,
    fromTimeSec: number,
    anchorCtxTime: number,
    customTrackMap?: Map<string, TrackGraphNodes>
  ): void {
    const map = customTrackMap ?? this.trackGraphs;

    for (const track of project.tracks) {
      const graph = map.get(track.id);
      if (!graph) continue;

      for (const clip of track.clips) {
        if (clip.edits?.regionMuted) continue;
        const buffer = this.getCachedBuffer(project.id, clip.sourceType, clip.fileName);
        if (!buffer) continue;

        const win = resolveClipScheduleWindow(clip, fromTimeSec, anchorCtxTime, buffer.duration);
        if (!win) continue;

        const src = ctx.createBufferSource();
        src.buffer = buffer;
        if (clip.edits?.playbackRate && Number.isFinite(clip.edits.playbackRate)) {
          src.playbackRate.value = Math.max(0.25, Math.min(4, clip.edits.playbackRate));
        }

        const clipGain = ctx.createGain();
        if (win.fadeIn > 0.005) {
          clipGain.gain.setValueAtTime(0.0001, win.scheduleWhen);
          clipGain.gain.linearRampToValueAtTime(win.baseGain, win.scheduleWhen + win.fadeIn);
        } else {
          clipGain.gain.setValueAtTime(win.baseGain, win.scheduleWhen);
        }

        if (win.fadeOut > 0.005) {
          const fadeOutStart = win.scheduleWhen + win.playDuration - win.fadeOut;
          clipGain.gain.setValueAtTime(win.baseGain, Math.max(win.scheduleWhen, fadeOutStart));
          clipGain.gain.linearRampToValueAtTime(0.0001, win.scheduleWhen + win.playDuration);
        }

        src.connect(clipGain).connect(graph.input);
        src.start(win.scheduleWhen, win.bufferOffset, win.playDuration);
        if (!customTrackMap) {
          this.activeSources.push(src);
        }
      }
    }
  }

  stopSourcesOnly(): void {
    for (const s of this.activeSources) {
      try {
        s.stop();
        s.disconnect();
      } catch {
        // ignore
      }
    }
    this.activeSources = [];
  }

  pause(): number {
    const pos = this.getPlayheadTime();
    this.isPlaying = false;
    this.stopSourcesOnly();
    if (this.loopTimer !== null) {
      window.clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
    if (this.metronomeTimer !== null) {
      window.clearInterval(this.metronomeTimer);
      this.metronomeTimer = null;
    }
    this.startProjectOffset = pos;
    return pos;
  }

  stop(): void {
    this.pause();
    this.startProjectOffset = 0;
  }

  getIsPlaying(): boolean {
    return this.isPlaying;
  }

  getPlayheadTime(): number {
    if (!this.isPlaying || !this.ctx) {
      return this.startProjectOffset;
    }
    return Math.max(0, this.startProjectOffset + (this.ctx.currentTime - this.startContextTime));
  }

  playBufferPreview(buffer: AudioBuffer, offsetSec = 0, durationSec?: number): void {
    const ctx = this.ensureContext();
    this.stopPreview();
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.getMasterInput());
    const start = Math.max(0, Math.min(offsetSec, buffer.duration - 0.01));
    if (durationSec && durationSec > 0.01) {
      src.start(0, start, Math.min(durationSec, buffer.duration - start));
    } else {
      src.start(0, start);
    }
    this.activeOneShot = src;
    src.onended = () => {
      if (this.activeOneShot === src) this.activeOneShot = null;
    };
  }

  stopPreview(): void {
    if (this.activeOneShot) {
      try {
        this.activeOneShot.stop();
        this.activeOneShot.disconnect();
      } catch {
        // ignore
      }
      this.activeOneShot = null;
    }
  }

  getMeterSnapshot(): MeterSnapshot {
    const tracks: Record<string, { peak: number; rms: number }> = {};
    for (const [id, graph] of this.trackGraphs.entries()) {
      tracks[id] = computePeakRms(graph.analyser, graph.timeDomainBuf);
    }
    if (!this.masterGraph) {
      return {
        tracks,
        masterLeft: { peak: 0, rms: 0 },
        masterRight: { peak: 0, rms: 0 },
        spectrum: new Float32Array(512).fill(-100),
      };
    }
    const masterLeft = computePeakRms(this.masterGraph.analyserL, this.masterGraph.bufL);
    const masterRight = computePeakRms(this.masterGraph.analyserR, this.masterGraph.bufR);
    this.masterGraph.spectrumAnalyser.getFloatFrequencyData(this.masterGraph.spectrumBuf);
    return {
      tracks,
      masterLeft,
      masterRight,
      spectrum: this.masterGraph.spectrumBuf,
    };
  }

  /**
   * Computes total timeline duration of the active project based on clip boundaries.
   */
  getProjectDuration(project: ProjectData): number {
    let maxEnd = 0;
    for (const track of project.tracks) {
      for (const clip of track.clips) {
        const end = clip.startTime + clip.duration;
        if (end > maxEnd) maxEnd = end;
      }
    }
    return Math.max(4, maxEnd + 0.5);
  }

  /**
   * Renders the full multitrack arrangement (with track FX, EQ, pan, volume, mute/solo, groups,
   * and Mastering chain) into an offline AudioBuffer for export or analysis.
   */
  async renderProjectOffline(
    project: ProjectData,
    options: { sampleRate?: number; channels?: 1 | 2; durationSec?: number } = {}
  ): Promise<AudioBuffer> {
    await this.preloadProjectBuffers(project);
    const spec = createAudioFormatSpec(options.sampleRate ?? project.sampleRate, options.channels);
    const durationSec = options.durationSec ?? this.getProjectDuration(project);
    const totalFrames = Math.max(1, framesForDuration(durationSec, spec.sampleRate));

    const offline = new OfflineAudioContext(spec.channels, totalFrames, spec.sampleRate);
    const masterGraph = buildMasterChain(offline, project.master);
    const offlineTracks = new Map<string, TrackGraphNodes>();
    const anySolo = project.tracks.some((t) => t.solo);

    for (const track of project.tracks) {
      const trackCopy: AudioTrack = {
        ...track,
        volume: computeEffectiveTrackGain(track, project.groups, anySolo),
      };
      const graph = buildTrackChain(offline, trackCopy, masterGraph.input);
      offlineTracks.set(track.id, graph);
    }

    this.scheduleAllClips(offline, project, 0, 0, offlineTracks);
    return offline.startRendering();
  }
}

export const audioEngine = new SoundForgeAudioEngine();

export const DSP_SIGNAL_FLOW_STAGES: readonly DspSignalStageDescriptor[] = [
  { order: 1, id: 'track-input', nodeType: 'GainNode', topology: 'serial', owner: 'track', description: 'Track clip summing input gain' },
  { order: 2, id: 'fx-pre-gain', nodeType: 'GainNode', topology: 'serial', owner: 'track', description: 'Pre-FX trim gain in dB' },
  { order: 3, id: 'high-pass', nodeType: 'BiquadFilterNode', topology: 'serial', owner: 'track', description: 'Track high-pass filter' },
  { order: 4, id: 'low-pass', nodeType: 'BiquadFilterNode', topology: 'serial', owner: 'track', description: 'Track low-pass filter' },
  { order: 5, id: 'track-eq', nodeType: 'BiquadFilterNode[]', topology: 'serial', owner: 'track', description: '5-band parametric track EQ' },
  { order: 6, id: 'track-compressor', nodeType: 'DynamicsCompressorNode', topology: 'serial', owner: 'track', description: 'Track dynamics compressor' },
  { order: 7, id: 'distortion-blend', nodeType: 'WaveShaperNode + GainNode', topology: 'parallel-blend', owner: 'track', description: '2x oversampled distortion wet/dry mix' },
  { order: 8, id: 'time-fx-sends', nodeType: 'DelayNode / ConvolverNode', topology: 'parallel-send', owner: 'track', description: 'Parallel Delay, damped Echo, and Convolution Reverb sends' },
  { order: 9, id: 'track-panner', nodeType: 'StereoPannerNode', topology: 'serial', owner: 'track', description: 'Stereo panner (-1 to +1)' },
  { order: 10, id: 'track-fader', nodeType: 'GainNode', topology: 'serial', owner: 'track', description: 'Mute/solo/group-scaled channel fader' },
  { order: 11, id: 'track-analyser', nodeType: 'AnalyserNode', topology: 'serial', owner: 'track', description: 'Post-fader VU/peak metering tap' },
  { order: 12, id: 'master-eq', nodeType: 'BiquadFilterNode[]', topology: 'bus', owner: 'master', description: 'Master 5-band parametric EQ (bypassable)' },
  { order: 13, id: 'master-compressor', nodeType: 'DynamicsCompressorNode', topology: 'bus', owner: 'master', description: 'Master glue compressor' },
  { order: 14, id: 'master-limiter', nodeType: 'DynamicsCompressorNode', topology: 'bus', owner: 'master', description: 'Master brickwall ceiling limiter' },
  { order: 15, id: 'master-fader', nodeType: 'GainNode', topology: 'bus', owner: 'master', description: 'Master output fader feeding destination & stereo/FFT analysers' },
];

export function getDspSignalFlowStages(): readonly DspSignalStageDescriptor[] {
  return DSP_SIGNAL_FLOW_STAGES;
}

export function getClipDurationSafe(clip: AudioClip): number {
  return Math.max(0.05, clip.duration);
}
