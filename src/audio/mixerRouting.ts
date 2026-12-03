import type {
  AutomationLane,
  CompressorBallisticsCoefficients,
  CompressorSettingsValidated,
  EffectBypassKeyframe,
  EffectChainSlot,
  EffectSlotId,
  EqBand,
  EqBandValidationResult,
  MeterBallisticsConfig,
  MeterBallisticsState,
  MixerBusKind,
  MixerBusNode,
  PdcCompensationPlan,
  RoutingGraphValidationResult,
  SendRouteConfig,
  SidechainRouteConfig,
  SidechainValidationResult,
  TrackBusAssignment,
  TrackLatencyCompensation,
  TrackLatencyNode,
  TrackVolumePanEvaluation,
} from '../types/daw';
import { evaluateAutomationLaneAtTime } from './timelineDomain';

export const MASTER_BUS_ID = 'bus-master';

/**
 * Creates the canonical Master output bus node.
 */
export function buildDefaultMasterBus(): MixerBusNode {
  return {
    id: MASTER_BUS_ID,
    name: 'Master Out',
    kind: 'master',
    outputBusId: null,
    volume: 1.0,
    pan: 0,
    mute: false,
    solo: false,
    color: '#F472B6',
  };
}

/**
 * Creates a submix or aux return bus defaulting output routing to Master Out.
 */
export function createMixerBus(
  id: string,
  name: string,
  kind: Exclude<MixerBusKind, 'master'> = 'submix',
  outputBusId: string = MASTER_BUS_ID
): MixerBusNode {
  return {
    id,
    name: name.trim() || 'Bus',
    kind,
    outputBusId,
    volume: 0.85,
    pan: 0,
    mute: false,
    solo: false,
    color: kind === 'aux' ? '#2DD4BF' : '#8B5CF6',
  };
}

/**
 * Assigns a track output bus safely, preventing missing bus IDs by falling back to Master Out.
 */
export function assignTrackOutputBus(
  assignments: TrackBusAssignment[],
  buses: MixerBusNode[],
  trackId: string,
  targetBusId: string
): TrackBusAssignment[] {
  const validBusId = buses.some((b) => b.id === targetBusId) ? targetBusId : MASTER_BUS_ID;
  const filtered = assignments.filter((a) => a.trackId !== trackId);
  return [...filtered, { trackId, outputBusId: validBusId }];
}

/**
 * Resolves the complete chain of bus IDs from a track to its terminal master sink,
 * guarding against cyclic references.
 */
export function resolveTrackEffectiveRoute(
  trackId: string,
  assignments: TrackBusAssignment[],
  buses: MixerBusNode[]
): { path: string[]; effectiveGain: number; mutedByBus: boolean } {
  const busMap = new Map(buses.map((b) => [b.id, b]));
  const assigned = assignments.find((a) => a.trackId === trackId)?.outputBusId ?? MASTER_BUS_ID;
  const path: string[] = [];
  const visited = new Set<string>();
  let cursor: string | null = busMap.has(assigned) ? assigned : MASTER_BUS_ID;
  let effectiveGain = 1;
  let mutedByBus = false;

  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    path.push(cursor);
    const node = busMap.get(cursor);
    if (!node) break;
    if (node.mute) mutedByBus = true;
    effectiveGain *= Math.max(0, Math.min(1.5, node.volume));
    cursor = node.outputBusId;
  }

  return {
    path,
    effectiveGain: mutedByBus ? 0 : Math.round(effectiveGain * 10000) / 10000,
    mutedByBus,
  };
}

/**
 * Adds or updates an aux send route between a track/bus source and an aux return bus.
 */
export function upsertTrackSend(
  sends: SendRouteConfig[],
  send: SendRouteConfig
): SendRouteConfig[] {
  const clampedLevel = Math.max(0, Math.min(1.5, Number.isFinite(send.level) ? send.level : 0));
  const normalized: SendRouteConfig = { ...send, level: clampedLevel };
  const idx = sends.findIndex((s) => s.id === send.id);
  if (idx === -1) return [...sends, normalized];
  return sends.map((s, i) => (i === idx ? normalized : s));
}

/**
 * Removes an aux send route by id.
 */
export function removeTrackSend(sends: SendRouteConfig[], sendId: string): SendRouteConfig[] {
  return sends.filter((s) => s.id !== sendId);
}

/**
 * Computes effective linear send feed into an aux return bus, accounting for
 * pre-fader vs post-fader tapping, source mute, send mute, and return bus gain.
 */
export function computeSendContribution(
  send: SendRouteConfig,
  sourceState: { volume: number; mute: boolean },
  returnBus?: MixerBusNode | null
): number {
  if (send.muted) return 0;
  if (returnBus?.mute) return 0;
  // Post-fader sends obey source track mute and track fader volume; pre-fader sends tap before fader
  if (!send.preFader && sourceState.mute) return 0;

  const tapGain = send.preFader ? 1.0 : Math.max(0, Math.min(1.5, sourceState.volume));
  const sendGain = Math.max(0, Math.min(1.5, send.level));
  const returnGain = returnBus ? Math.max(0, Math.min(1.5, returnBus.volume)) : 1.0;
  return Math.round(tapGain * sendGain * returnGain * 10000) / 10000;
}

export const DEFAULT_EFFECT_CHAIN_ORDER: EffectSlotId[] = [
  'eq',
  'compressor',
  'distortion',
  'chorus',
  'delay',
  'reverb',
];

export function createDefaultEffectChain(): EffectChainSlot[] {
  return DEFAULT_EFFECT_CHAIN_ORDER.map((slotId) => ({
    slotId,
    bypassed: false,
    wetMix: 1.0,
  }));
}

/**
 * Reorders an insert effect chain cleanly without mutating the source array.
 */
export function reorderEffectChain(
  chain: EffectChainSlot[],
  fromIndex: number,
  toIndex: number
): EffectChainSlot[] {
  if (
    fromIndex < 0 ||
    fromIndex >= chain.length ||
    toIndex < 0 ||
    toIndex >= chain.length ||
    fromIndex === toIndex
  ) {
    return [...chain];
  }
  const next = [...chain];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Evaluates step-wise bypass state for an insert slot at playhead timeSec.
 */
export function evaluateEffectBypassAtTime(
  keyframes: EffectBypassKeyframe[],
  slotId: EffectSlotId,
  timeSec: number,
  fallbackBypass: boolean = false
): boolean {
  const relevant = keyframes
    .filter((k) => k.slotId === slotId && k.timeSec <= timeSec)
    .sort((a, b) => a.timeSec - b.timeSec);
  if (relevant.length === 0) return fallbackBypass;
  return relevant[relevant.length - 1].bypassed;
}

/**
 * Validates and clamps parametric EQ band frequency (20Hz-20kHz), gain (-18..+18 dB),
 * and Q factor (0.1..18) against sample rate Nyquist bounds.
 */
export function validateEqBandParams(
  band: EqBand,
  sampleRate: number = 44100
): EqBandValidationResult {
  const warnings: string[] = [];
  const nyquistLimit = Math.min(20000, Math.max(1000, sampleRate * 0.45));

  let frequency = Number.isFinite(band.frequency) ? band.frequency : 1000;
  if (frequency < 20) {
    warnings.push(`Frequency ${frequency}Hz clamped to 20Hz minimum.`);
    frequency = 20;
  } else if (frequency > nyquistLimit) {
    warnings.push(`Frequency ${frequency}Hz clamped to ${Math.round(nyquistLimit)}Hz Nyquist limit.`);
    frequency = nyquistLimit;
  }

  let gain = Number.isFinite(band.gain) ? band.gain : 0;
  if (gain < -18 || gain > 18) {
    warnings.push(`Gain ${gain}dB clamped to [-18, +18] dB.`);
    gain = Math.max(-18, Math.min(18, gain));
  }

  let q = Number.isFinite(band.q) ? band.q : 1.0;
  if (q < 0.1 || q > 18) {
    warnings.push(`Q factor ${q} clamped to [0.1, 18].`);
    q = Math.max(0.1, Math.min(18, q));
  }

  return {
    valid: warnings.length === 0,
    sanitized: { ...band, frequency, gain, q },
    warnings,
  };
}

/**
 * Computes digital biquad coefficients and exact magnitude response in dB at probeHz
 * using the Audio EQ Cookbook formulas for peaking, lowshelf, and highshelf bands.
 */
export function computeBiquadMagnitudeDb(
  band: EqBand,
  probeHz: number,
  sampleRate: number = 44100
): number {
  if (!band.enabled) return 0;
  const { sanitized } = validateEqBandParams(band, sampleRate);
  const f0 = sanitized.frequency;
  const q = sanitized.q;
  const gainDb = sanitized.gain;

  const w0 = (2 * Math.PI * f0) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (sanitized.type === 'peaking') {
    b0 = 1 + alpha * A;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / A;
  } else if (sanitized.type === 'lowshelf') {
    const beta = Math.sqrt(A) / Math.max(0.1, q);
    const twoSqrtAAlpha = beta * sinW0;
    b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
  } else if (sanitized.type === 'highshelf') {
    const beta = Math.sqrt(A) / Math.max(0.1, q);
    const twoSqrtAAlpha = beta * sinW0;
    b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
    b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = 2 * (A - 1 - (A + 1) * cosW0);
    a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
  }

  const w = (2 * Math.PI * Math.max(1, Math.min(sampleRate / 2, probeHz))) / sampleRate;
  const cosW = Math.cos(w);
  const sinW = Math.sin(w);
  const cos2W = Math.cos(2 * w);
  const sin2W = Math.sin(2 * w);

  const numRe = b0 + b1 * cosW + b2 * cos2W;
  const numIm = -b1 * sinW - b2 * sin2W;
  const denRe = a0 + a1 * cosW + a2 * cos2W;
  const denIm = -a1 * sinW - a2 * sin2W;

  const mag = Math.hypot(numRe, numIm) / Math.max(1e-12, Math.hypot(denRe, denIm));
  return Math.round(20 * Math.log10(Math.max(1e-6, mag)) * 100) / 100;
}

/**
 * Validates and clamps compressor threshold, ratio, attack, release, and soft-knee width.
 */
export function validateCompressorSettings(
  input: Partial<CompressorSettingsValidated>
): CompressorSettingsValidated {
  const clamp = (val: unknown, min: number, max: number, fallback: number) =>
    typeof val === 'number' && Number.isFinite(val) ? Math.max(min, Math.min(max, val)) : fallback;

  return {
    enabled: Boolean(input.enabled ?? true),
    threshold: clamp(input.threshold, -60, 0, -18),
    ratio: clamp(input.ratio, 1, 20, 4),
    attack: clamp(input.attack, 0.0005, 0.5, 0.01),
    release: clamp(input.release, 0.01, 2.5, 0.15),
    knee: clamp(input.knee, 0, 24, 6),
    makeupGainDb: clamp(input.makeupGainDb, -12, 24, 0),
  };
}

/**
 * Computes compressor gain reduction in dB (<= 0) using soft-knee quadratic smoothing.
 */
export function computeCompressorGainReductionDb(
  inputDb: number,
  settings: CompressorSettingsValidated
): number {
  if (!settings.enabled || !Number.isFinite(inputDb)) return 0;
  const { threshold, ratio, knee } = validateCompressorSettings(settings);
  const slope = 1 - 1 / ratio;
  const halfKnee = knee / 2;
  const overshoot = inputDb - threshold;

  let outputDb = inputDb;
  if (knee <= 0.001) {
    if (overshoot > 0) {
      outputDb = threshold + overshoot / ratio;
    }
  } else if (2 * overshoot < -knee) {
    outputDb = inputDb;
  } else if (2 * Math.abs(overshoot) <= knee) {
    const delta = overshoot + halfKnee;
    outputDb = inputDb - (slope * delta * delta) / (2 * knee);
  } else {
    outputDb = threshold + overshoot / ratio;
  }

  return Math.round(Math.min(0, outputDb - inputDb) * 1000) / 1000;
}

/**
 * Computes exponential attack/release filter coefficients at a given sampleRate.
 */
export function computeCompressorTimeCoefficients(
  attackSec: number,
  releaseSec: number,
  sampleRate: number
): CompressorBallisticsCoefficients {
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
  const safeAttack = Math.max(0.0005, attackSec);
  const safeRelease = Math.max(0.01, releaseSec);
  return {
    attackCoeff: Math.exp(-1 / (safeAttack * safeRate)),
    releaseCoeff: Math.exp(-1 / (safeRelease * safeRate)),
  };
}

/**
 * Validates a sidechain key route and prevents direct self-feedback loops.
 */
export function validateSidechainRoute(
  route: SidechainRouteConfig,
  knownTrackIds?: Set<string>
): SidechainValidationResult {
  const errors: string[] = [];
  if (!route.sourceTrackId || !route.targetTrackId) {
    errors.push('Sidechain sourceTrackId and targetTrackId must both be non-empty.');
  }
  if (route.sourceTrackId && route.sourceTrackId === route.targetTrackId) {
    errors.push('Sidechain source and target tracks cannot be identical (self-feedback loop).');
  }
  if (knownTrackIds) {
    if (!knownTrackIds.has(route.sourceTrackId)) {
      errors.push(`Unknown sidechain source track "${route.sourceTrackId}".`);
    }
    if (!knownTrackIds.has(route.targetTrackId)) {
      errors.push(`Unknown sidechain target track "${route.targetTrackId}".`);
    }
  }
  if (!Number.isFinite(route.ratio) || route.ratio < 1) {
    errors.push('Sidechain ratio must be >= 1.');
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Computes linear ducking multiplier in [depthFloor, 1] driven by sidechain key signal level.
 */
export function computeSidechainDuckGainLinear(
  keyLevelLinear: number,
  route: SidechainRouteConfig
): number {
  if (!route.enabled || !Number.isFinite(keyLevelLinear) || keyLevelLinear <= 1e-6) {
    return 1;
  }
  const keyDb = 20 * Math.log10(keyLevelLinear);
  const overshoot = keyDb - route.thresholdDb;
  if (overshoot <= 0) return 1;

  const ratio = Math.max(1, route.ratio);
  const rawReductionDb = -(overshoot * (1 - 1 / ratio));
  const maxDuckDb = -Math.abs(route.depthDb);
  const clampedReductionDb = Math.max(maxDuckDb, Math.min(0, rawReductionDb));
  return Math.round(Math.pow(10, clampedReductionDb / 20) * 10000) / 10000;
}

/**
 * Computes constant-power (-3 dB center) stereo L/R gains for pan in [-1, 1].
 */
export function computeEqualPowerStereoPanGains(pan: number): {
  panLeftGain: number;
  panRightGain: number;
} {
  const clamped = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
  const theta = ((clamped + 1) * Math.PI) / 4; // 0 (L) -> pi/4 (C) -> pi/2 (R)
  return {
    panLeftGain: Math.round(Math.cos(theta) * 100000) / 100000,
    panRightGain: Math.round(Math.sin(theta) * 100000) / 100000,
  };
}

/**
 * Evaluates a track's automated volume, pan, and constant-power stereo gain pair at timeSec,
 * delegating keyframe interpolation to timelineDomain.evaluateAutomationLaneAtTime.
 */
export function evaluateTrackVolumeAndPanAtTime(
  baseVolume: number,
  basePan: number,
  lanes: AutomationLane[] | undefined,
  timeSec: number
): TrackVolumePanEvaluation {
  const volumeLane = lanes?.find((l) => l.target === 'volume' && l.enabled);
  const panLane = lanes?.find((l) => l.target === 'pan' && l.enabled);

  const volume = volumeLane
    ? evaluateAutomationLaneAtTime(volumeLane, timeSec, baseVolume)
    : Math.max(0, Math.min(1.5, Number.isFinite(baseVolume) ? baseVolume : 1));
  const pan = panLane
    ? evaluateAutomationLaneAtTime(panLane, timeSec, basePan)
    : Math.max(-1, Math.min(1, Number.isFinite(basePan) ? basePan : 0));

  const { panLeftGain, panRightGain } = computeEqualPowerStereoPanGains(pan);
  return {
    volume: Math.round(volume * 10000) / 10000,
    pan: Math.round(pan * 10000) / 10000,
    panLeftGain,
    panRightGain,
  };
}

export const DEFAULT_METER_BALLISTICS: MeterBallisticsConfig = {
  falloffDbPerSec: 24,
  peakHoldSec: 1.5,
  peakHoldDecayDbPerSec: 18,
  rmsIntegrationMs: 300,
};

export function createInitialMeterBallistics(): MeterBallisticsState {
  return {
    levelLinear: 0,
    rmsLinear: 0,
    peakHoldLinear: 0,
    peakHoldRemainingSec: 0,
    clipped: false,
  };
}

/**
 * Advances mixer channel meter ballistics by dtSec with fast instantaneous peak rise,
 * constant dB/s release decay, and timed peak-hold indicator decay.
 */
export function stepMeterBallistics(
  prev: MeterBallisticsState,
  samplePeakLinear: number,
  sampleRmsLinear: number,
  dtSec: number,
  config: MeterBallisticsConfig = DEFAULT_METER_BALLISTICS
): MeterBallisticsState {
  const safeDt = Math.max(0, Number.isFinite(dtSec) ? dtSec : 0);
  const peakIn = Math.max(0, Number.isFinite(samplePeakLinear) ? samplePeakLinear : 0);
  const rmsIn = Math.max(0, Number.isFinite(sampleRmsLinear) ? sampleRmsLinear : 0);

  const falloffLin = Math.pow(10, -(Math.max(1, config.falloffDbPerSec) * safeDt) / 20);
  const nextLevel = peakIn >= prev.levelLinear ? peakIn : Math.max(peakIn, prev.levelLinear * falloffLin);

  const tauSec = Math.max(0.01, config.rmsIntegrationMs / 1000);
  const rmsAlpha = 1 - Math.exp(-safeDt / tauSec);
  const nextRms = prev.rmsLinear + (rmsIn - prev.rmsLinear) * rmsAlpha;

  let nextPeakHold = prev.peakHoldLinear;
  let nextHoldRem = Math.max(0, prev.peakHoldRemainingSec - safeDt);
  if (peakIn >= prev.peakHoldLinear) {
    nextPeakHold = peakIn;
    nextHoldRem = config.peakHoldSec;
  } else if (nextHoldRem <= 0) {
    const holdDecayLin = Math.pow(10, -(Math.max(1, config.peakHoldDecayDbPerSec) * safeDt) / 20);
    nextPeakHold = Math.max(nextLevel, prev.peakHoldLinear * holdDecayLin);
  }

  return {
    levelLinear: Math.round(nextLevel * 100000) / 100000,
    rmsLinear: Math.round(nextRms * 100000) / 100000,
    peakHoldLinear: Math.round(nextPeakHold * 100000) / 100000,
    peakHoldRemainingSec: Math.round(nextHoldRem * 10000) / 10000,
    clipped: prev.clipped || peakIn >= 1.0,
  };
}

export const DEFAULT_SLOT_LATENCY_SAMPLES: Record<EffectSlotId, number> = {
  eq: 0,
  compressor: 64,
  distortion: 16,
  chorus: 32,
  delay: 0,
  reverb: 128,
};

/**
 * Sums non-bypassed insert effect latencies in samples for a single mixer channel.
 */
export function computeChainLatencySamples(
  insertChain: EffectChainSlot[],
  customLatencySamples?: Record<string, number>
): number {
  let total = 0;
  for (const slot of insertChain) {
    if (slot.bypassed) continue;
    const override = customLatencySamples?.[slot.slotId];
    const samples =
      typeof override === 'number' && Number.isFinite(override) && override >= 0
        ? Math.floor(override)
        : DEFAULT_SLOT_LATENCY_SAMPLES[slot.slotId] ?? 0;
    total += samples;
  }
  return total;
}

/**
 * Calculates Plugin Delay Compensation (PDC) delays per track so all parallel paths
 * through submix buses arrive phase-aligned at Master Out.
 */
export function computePluginDelayCompensation(
  nodes: TrackLatencyNode[],
  assignments: TrackBusAssignment[],
  buses: MixerBusNode[],
  busChains: Record<string, EffectChainSlot[]> = {},
  sampleRate: number = 48000
): PdcCompensationPlan {
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const pathTotals = nodes.map((node) => {
    const intrinsicLatencySamples = computeChainLatencySamples(
      node.insertChain,
      node.customLatencySamples
    );
    const route = resolveTrackEffectiveRoute(node.id, assignments, buses);
    let busLatency = 0;
    for (const busId of route.path) {
      const chain = busChains[busId];
      if (chain) busLatency += computeChainLatencySamples(chain);
    }
    return {
      trackId: node.id,
      intrinsicLatencySamples,
      pathLatencySamples: intrinsicLatencySamples + busLatency,
    };
  });

  const maxPathLatencySamples = pathTotals.reduce(
    (max, item) => Math.max(max, item.pathLatencySamples),
    0
  );

  const tracks: TrackLatencyCompensation[] = pathTotals.map((item) => {
    const compensationDelaySamples = Math.max(0, maxPathLatencySamples - item.pathLatencySamples);
    return {
      ...item,
      compensationDelaySamples,
      compensationDelayMs: Math.round((compensationDelaySamples / safeRate) * 100000) / 100,
    };
  });

  return {
    sampleRate: safeRate,
    maxPathLatencySamples,
    maxPathLatencyMs: Math.round((maxPathLatencySamples / safeRate) * 100000) / 100,
    tracks,
  };
}

/**
 * Detects directed cycles across a node adjacency map using DFS 3-color traversal.
 */
export function detectRoutingCycles(
  adjacency: Map<string, string[]>
): { hasCycles: boolean; cycleNodes: string[] } {
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=visited
  const cycleSet = new Set<string>();

  const dfs = (node: string) => {
    color.set(node, 1);
    for (const next of adjacency.get(node) ?? []) {
      const state = color.get(next) ?? 0;
      if (state === 1) {
        cycleSet.add(node);
        cycleSet.add(next);
      } else if (state === 0) {
        dfs(next);
      }
    }
    color.set(node, 2);
  };

  for (const node of adjacency.keys()) {
    if ((color.get(node) ?? 0) === 0) {
      dfs(node);
    }
  }
  return { hasCycles: cycleSet.size > 0, cycleNodes: Array.from(cycleSet) };
}

/**
 * Validates the complete mixer signal graph for acyclicity, valid track/bus/send/sidechain
 * targets, and guaranteed reachability from every active node to Master Out.
 */
export function validateMixerRoutingGraph(
  trackIds: string[],
  assignments: TrackBusAssignment[],
  buses: MixerBusNode[],
  sends: SendRouteConfig[] = [],
  sidechains: SidechainRouteConfig[] = []
): RoutingGraphValidationResult {
  const busIds = new Set(buses.map((b) => b.id));
  const trackSet = new Set(trackIds);
  const danglingReferences: string[] = [];
  const errors: string[] = [];
  const adjacency = new Map<string, string[]>();

  const addEdge = (from: string, to: string) => {
    const existing = adjacency.get(from) ?? [];
    if (!existing.includes(to)) existing.push(to);
    adjacency.set(from, existing);
  };

  for (const id of trackIds) adjacency.set(id, []);
  for (const bus of buses) {
    adjacency.set(bus.id, []);
    if (bus.outputBusId) {
      if (!busIds.has(bus.outputBusId)) {
        danglingReferences.push(`bus:${bus.id}->${bus.outputBusId}`);
        errors.push(`Bus "${bus.id}" routes to missing output bus "${bus.outputBusId}".`);
      } else {
        addEdge(bus.id, bus.outputBusId);
      }
    }
  }

  for (const a of assignments) {
    if (!trackSet.has(a.trackId)) {
      danglingReferences.push(`track:${a.trackId}`);
      errors.push(`Assignment references unknown track "${a.trackId}".`);
    }
    if (!busIds.has(a.outputBusId)) {
      danglingReferences.push(`bus:${a.outputBusId}`);
      errors.push(`Track "${a.trackId}" routes to missing bus "${a.outputBusId}".`);
    } else if (trackSet.has(a.trackId)) {
      addEdge(a.trackId, a.outputBusId);
    }
  }

  // Tracks without explicit assignment default to MASTER_BUS_ID
  for (const id of trackIds) {
    if (!assignments.some((a) => a.trackId === id) && busIds.has(MASTER_BUS_ID)) {
      addEdge(id, MASTER_BUS_ID);
    }
  }

  for (const s of sends) {
    if (!trackSet.has(s.sourceId) && !busIds.has(s.sourceId)) {
      danglingReferences.push(`send:${s.id}:src:${s.sourceId}`);
      errors.push(`Send "${s.id}" references missing source "${s.sourceId}".`);
    }
    if (!busIds.has(s.returnBusId)) {
      danglingReferences.push(`send:${s.id}:ret:${s.returnBusId}`);
      errors.push(`Send "${s.id}" references missing return bus "${s.returnBusId}".`);
    } else if (trackSet.has(s.sourceId) || busIds.has(s.sourceId)) {
      addEdge(s.sourceId, s.returnBusId);
    }
  }

  for (const sc of sidechains) {
    const scRes = validateSidechainRoute(sc, trackSet);
    if (!scRes.valid) {
      errors.push(...scRes.errors);
    } else {
      addEdge(sc.sourceTrackId, sc.targetTrackId);
    }
  }

  const { hasCycles, cycleNodes } = detectRoutingCycles(adjacency);
  if (hasCycles) {
    errors.push(`Routing cycle detected involving nodes: ${cycleNodes.join(', ')}`);
  }

  const unreachableToMaster: string[] = [];
  if (busIds.has(MASTER_BUS_ID)) {
    const canReachMaster = (start: string): boolean => {
      const seen = new Set<string>();
      const stack = [start];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (cur === MASTER_BUS_ID) return true;
        if (seen.has(cur)) continue;
        seen.add(cur);
        for (const nxt of adjacency.get(cur) ?? []) {
          stack.push(nxt);
        }
      }
      return false;
    };

    for (const id of trackIds) {
      if (!canReachMaster(id)) unreachableToMaster.push(id);
    }
    for (const bus of buses) {
      if (bus.id !== MASTER_BUS_ID && !canReachMaster(bus.id)) {
        unreachableToMaster.push(bus.id);
      }
    }
  } else {
    errors.push(`Missing canonical Master bus "${MASTER_BUS_ID}".`);
  }

  if (unreachableToMaster.length > 0) {
    errors.push(`Unreachable nodes from Master Out: ${unreachableToMaster.join(', ')}`);
  }

  return {
    valid: errors.length === 0,
    hasCycles,
    cycleNodes,
    unreachableToMaster,
    danglingReferences,
    errors,
  };
}
