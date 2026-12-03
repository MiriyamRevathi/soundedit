import type {
  AudioInputDeviceInfo,
  CompRegionSegment,
  CountInBeatEvent,
  CountInConfig,
  InputCalibrationReport,
  InputCalibrationStatus,
  InputMonitorConfig,
  MicPermissionState,
  MonitorLatencyHint,
  PunchRangeConfig,
  PunchRecordingState,
  RecordingDeviceStatus,
  RecordingFormatCandidate,
  RecordingFormatNegotiation,
  RecordingSessionRecoverySnapshot,
  TakeLaneEntry,
} from '../types/daw';
import { encodeFloatChannelsToWavBuffer } from './wavEncoder';

export interface ClassifiedMediaDeviceError {
  permission: MicPermissionState;
  code: string;
  message: string;
  recoveryHint: string;
  recoverable: boolean;
}

/**
 * Maps browser MediaDevices / getUserMedia errors into structured permission
 * and device-state diagnostics with actionable recovery guidance.
 */
export function classifyMediaDeviceError(err: unknown): ClassifiedMediaDeviceError {
  const errName =
    err && typeof err === 'object' && 'name' in err && typeof (err as { name?: unknown }).name === 'string'
      ? (err as { name: string }).name
      : 'Error';
  const rawMessage =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message
        : String(err ?? 'Unknown microphone error');

  switch (errName) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return {
        permission: 'denied',
        code: 'MIC_PERMISSION_DENIED',
        message: 'Microphone permission was denied by the browser or operating system.',
        recoveryHint: 'Allow microphone access in site permissions and click Enable Microphone again.',
        recoverable: true,
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return {
        permission: 'device-lost',
        code: 'MIC_DEVICE_NOT_FOUND',
        message: 'No active microphone input device was found.',
        recoveryHint: 'Connect or enable an audio input device, then refresh input devices.',
        recoverable: true,
      };
    case 'NotReadableError':
    case 'TrackStartError':
      return {
        permission: 'device-lost',
        code: 'MIC_DEVICE_BUSY',
        message: 'The microphone is currently unavailable or in use by another application.',
        recoveryHint: 'Close other apps using the microphone or switch to another input device.',
        recoverable: true,
      };
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return {
        permission: 'device-lost',
        code: 'MIC_CONSTRAINT_UNSATISFIED',
        message: 'Requested audio input constraints are not supported by the selected device.',
        recoveryHint: 'Select another input device or fall back to default browser input settings.',
        recoverable: true,
      };
    case 'AbortError':
      return {
        permission: 'device-lost',
        code: 'MIC_DEVICE_ABORTED',
        message: 'Audio input initialization was interrupted before the stream opened.',
        recoveryHint: 'Retry enabling the microphone.',
        recoverable: true,
      };
    default:
      return {
        permission: 'unavailable',
        code: 'MIC_UNAVAILABLE',
        message: rawMessage || 'Unable to access microphone input.',
        recoveryHint: 'Verify browser media permissions and reload the studio if needed.',
        recoverable: false,
      };
  }
}

export interface NavigatorPermissionsLike {
  mediaDevices?: {
    getUserMedia?: unknown;
  };
  permissions?: {
    query(descriptor: { name: string }): Promise<{ state: string }>;
  };
}

/**
 * Queries current microphone permission state without prompting when supported,
 * gracefully degrading to 'prompt' or 'unavailable'.
 */
export async function queryMicPermissionState(
  nav?: NavigatorPermissionsLike | null
): Promise<MicPermissionState> {
  const targetNav = nav === undefined && typeof navigator !== 'undefined' ? (navigator as NavigatorPermissionsLike) : nav;
  if (!targetNav?.mediaDevices?.getUserMedia) {
    return 'unavailable';
  }
  if (!targetNav.permissions?.query) {
    return 'prompt';
  }
  try {
    const status = await targetNav.permissions.query({ name: 'microphone' });
    if (status.state === 'granted' || status.state === 'denied' || status.state === 'prompt') {
      return status.state;
    }
    return 'prompt';
  } catch {
    return 'prompt';
  }
}

/**
 * Creates a safe initial or updated RecordingDeviceStatus snapshot.
 */
export function createRecordingDeviceStatus(
  overrides: Partial<RecordingDeviceStatus> = {}
): RecordingDeviceStatus {
  return {
    permission: 'prompt',
    deviceId: null,
    deviceLabel: 'Default Microphone',
    errorMessage: null,
    recoveryHint: null,
    ...overrides,
  };
}

export interface MediaDevicesLike {
  enumerateDevices?: () => Promise<Array<{ deviceId: string; kind: string; label?: string; groupId?: string }>>;
}

export interface AudioCaptureConstraintOptions {
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
  sampleRate?: number;
  channelCount?: number;
}

/**
 * Enumerates available audioinput devices with friendly fallback labels when permissions
 * are not yet granted.
 */
export async function enumerateAudioInputDevices(
  mediaDevices?: MediaDevicesLike | null
): Promise<AudioInputDeviceInfo[]> {
  const target =
    mediaDevices === undefined && typeof navigator !== 'undefined'
      ? (navigator.mediaDevices as MediaDevicesLike | undefined)
      : mediaDevices;
  if (!target?.enumerateDevices) return [];

  try {
    const all = await target.enumerateDevices();
    const audioInputs = all.filter((d) => d.kind === 'audioinput');
    return audioInputs.map((d, index) => ({
      deviceId: d.deviceId || `audioinput-${index + 1}`,
      label: d.label?.trim() || `Microphone Input ${index + 1}`,
      groupId: d.groupId ?? '',
      isDefault: d.deviceId === 'default' || index === 0,
    }));
  } catch {
    return [];
  }
}

/**
 * Resolves the active input deviceId from enumerated devices, falling back to
 * default or first available device when preferredId is missing or unplugged.
 */
export function resolveSelectedInputDeviceId(
  devices: AudioInputDeviceInfo[],
  preferredId: string | null | undefined
): string {
  if (devices.length === 0) return '';
  if (preferredId && devices.some((d) => d.deviceId === preferredId)) {
    return preferredId;
  }
  const def = devices.find((d) => d.isDefault);
  return def?.deviceId ?? devices[0].deviceId;
}

/**
 * Builds Web Audio / MediaDevices getUserMedia constraints for studio recording.
 */
export function buildAudioCaptureConstraints(
  deviceId?: string | null,
  options: AudioCaptureConstraintOptions = {}
): MediaStreamConstraints {
  const audio: MediaTrackConstraints = {
    echoCancellation: options.echoCancellation ?? false,
    noiseSuppression: options.noiseSuppression ?? false,
    autoGainControl: options.autoGainControl ?? false,
  };
  if (deviceId && deviceId !== 'default') {
    audio.deviceId = { exact: deviceId };
  }
  if (typeof options.sampleRate === 'number' && Number.isFinite(options.sampleRate)) {
    audio.sampleRate = options.sampleRate;
  }
  if (typeof options.channelCount === 'number' && Number.isFinite(options.channelCount)) {
    audio.channelCount = options.channelCount;
  }
  return { audio };
}

export const CANDIDATE_RECORDING_FORMATS: RecordingFormatCandidate[] = [
  { label: 'WebM · Opus (Low Latency)', mime: 'audio/webm;codecs=opus', ext: 'webm', codecPriority: 1 },
  { label: 'WebM · Standard Audio', mime: 'audio/webm', ext: 'webm', codecPriority: 2 },
  { label: 'OGG · Opus', mime: 'audio/ogg;codecs=opus', ext: 'ogg', codecPriority: 3 },
  { label: 'MP4 · AAC', mime: 'audio/mp4', ext: 'm4a', codecPriority: 4 },
];

/**
 * Negotiates supported MediaRecorder MIME formats and resolves a deterministic
 * fallback strategy when the preferred codec or MediaRecorder API is unavailable.
 */
export function negotiateRecordingFormat(
  preferredMime?: string | null,
  isTypeSupportedFn?: ((mime: string) => boolean) | null,
  hasMediaRecorder: boolean = typeof MediaRecorder !== 'undefined'
): RecordingFormatNegotiation {
  if (!hasMediaRecorder) {
    return {
      supportedFormats: [],
      selectedFormat: null,
      selectedMime: '',
      fallbackMode: 'pcm-wav',
      reason: 'MediaRecorder API unavailable; falling back to uncompressed PCM WAV capture.',
    };
  }

  const checkSupported =
    isTypeSupportedFn ??
    ((mime: string) =>
      typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
        ? MediaRecorder.isTypeSupported(mime)
        : false);

  const supportedFormats = CANDIDATE_RECORDING_FORMATS.filter((candidate) => {
    try {
      return checkSupported(candidate.mime);
    } catch {
      return false;
    }
  }).sort((a, b) => a.codecPriority - b.codecPriority);

  if (preferredMime) {
    const preferredMatch = supportedFormats.find((f) => f.mime === preferredMime);
    if (preferredMatch) {
      return {
        supportedFormats,
        selectedFormat: preferredMatch,
        selectedMime: preferredMatch.mime,
        fallbackMode: 'preferred',
        reason: `Using preferred format ${preferredMatch.label}.`,
      };
    }
  }

  if (supportedFormats.length > 0) {
    const first = supportedFormats[0];
    return {
      supportedFormats,
      selectedFormat: first,
      selectedMime: first.mime,
      fallbackMode: preferredMime ? 'supported-alternate' : 'preferred',
      reason: preferredMime
        ? `Preferred format ${preferredMime} is unsupported; switched to ${first.label}.`
        : `Selected highest-priority supported format ${first.label}.`,
    };
  }

  return {
    supportedFormats: [],
    selectedFormat: null,
    selectedMime: '',
    fallbackMode: 'browser-default',
    reason: 'No explicit MIME codec matched; using browser default MediaRecorder container.',
  };
}

/**
 * Clamps monitor gain cleanly into [0, 1.5] when enabled and 0 when muted.
 */
export function computeMonitorGainLinear(enabled: boolean, gain: number): number {
  if (!enabled || !Number.isFinite(gain)) return 0;
  return Math.max(0, Math.min(1.5, gain));
}

/**
 * Estimates round-trip monitoring latency in milliseconds from AudioContext metrics
 * and selected Web Audio latencyHint profile.
 */
export function estimateRoundTripLatencyMs(
  latencyHint: MonitorLatencyHint,
  metrics: { baseLatencySec?: number; outputLatencySec?: number; sampleRate?: number } = {}
): number {
  const hintDefaultMs = latencyHint === 'interactive' ? 10 : latencyHint === 'balanced' ? 25 : 60;
  const baseMs =
    typeof metrics.baseLatencySec === 'number' && Number.isFinite(metrics.baseLatencySec) && metrics.baseLatencySec > 0
      ? metrics.baseLatencySec * 1000
      : hintDefaultMs * 0.6;
  const outputMs =
    typeof metrics.outputLatencySec === 'number' && Number.isFinite(metrics.outputLatencySec) && metrics.outputLatencySec > 0
      ? metrics.outputLatencySec * 1000
      : hintDefaultMs * 0.4;
  return Math.round((baseMs + outputMs) * 10) / 10;
}

export interface MonitorAudioNodeLike {
  connect(dest: unknown): void;
  disconnect(): void;
}

export interface MonitorGainNodeLike extends MonitorAudioNodeLike {
  gain: { value: number };
}

export interface MonitorContextLike {
  createGain(): MonitorGainNodeLike;
  destination: unknown;
  baseLatency?: number;
  outputLatency?: number;
  sampleRate?: number;
}

/**
 * Manages live input monitoring routing from a microphone source to destination
 * through an isolated GainNode with clean attach/mute/dispose lifecycle.
 */
export class InputMonitorController {
  private sourceNode: MonitorAudioNodeLike | null = null;
  private gainNode: MonitorGainNodeLike | null = null;
  private config: InputMonitorConfig;

  constructor(initialConfig: Partial<InputMonitorConfig> = {}) {
    const latencyHint = initialConfig.latencyHint ?? 'interactive';
    this.config = {
      enabled: initialConfig.enabled ?? false,
      gain: initialConfig.gain ?? 0.85,
      latencyHint,
      estimatedLatencyMs: estimateRoundTripLatencyMs(latencyHint),
    };
  }

  getConfig(): InputMonitorConfig {
    return { ...this.config };
  }

  attach(ctx: MonitorContextLike, source: MonitorAudioNodeLike): InputMonitorConfig {
    this.detach();
    const gainNode = ctx.createGain();
    gainNode.gain.value = computeMonitorGainLinear(this.config.enabled, this.config.gain);
    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    this.sourceNode = source;
    this.gainNode = gainNode;
    this.config = {
      ...this.config,
      estimatedLatencyMs: estimateRoundTripLatencyMs(this.config.latencyHint, {
        baseLatencySec: ctx.baseLatency,
        outputLatencySec: ctx.outputLatency,
        sampleRate: ctx.sampleRate,
      }),
    };
    return this.getConfig();
  }

  update(patch: Partial<Pick<InputMonitorConfig, 'enabled' | 'gain' | 'latencyHint'>>): InputMonitorConfig {
    const latencyHint = patch.latencyHint ?? this.config.latencyHint;
    const enabled = patch.enabled ?? this.config.enabled;
    const gain = patch.gain ?? this.config.gain;
    this.config = {
      enabled,
      gain: Math.max(0, Math.min(1.5, Number.isFinite(gain) ? gain : this.config.gain)),
      latencyHint,
      estimatedLatencyMs:
        patch.latencyHint !== undefined
          ? estimateRoundTripLatencyMs(latencyHint)
          : this.config.estimatedLatencyMs,
    };
    if (this.gainNode) {
      this.gainNode.gain.value = computeMonitorGainLinear(this.config.enabled, this.config.gain);
    }
    return this.getConfig();
  }

  detach(): void {
    try {
      this.gainNode?.disconnect();
    } catch {
      // Safe disconnect on teardown
    }
    this.gainNode = null;
    this.sourceNode = null;
  }

  isAttached(): boolean {
    return this.sourceNode !== null && this.gainNode !== null;
  }
}

export interface PunchRangeValidation {
  valid: boolean;
  normalized: PunchRangeConfig;
  error: string | null;
}

/**
 * Validates and normalizes punch-in / punch-out boundaries and pre-roll duration.
 */
export function validatePunchRange(config: PunchRangeConfig): PunchRangeValidation {
  const preRollSec = Number.isFinite(config.preRollSec) ? Math.max(0, config.preRollSec) : 0;
  const punchInSec = Number.isFinite(config.punchInSec) ? Math.max(0, config.punchInSec) : 0;
  const punchOutSec = Number.isFinite(config.punchOutSec) ? Math.max(0, config.punchOutSec) : 0;

  if (config.enabled && punchOutSec <= punchInSec) {
    return {
      valid: false,
      normalized: { enabled: config.enabled, punchInSec, punchOutSec, preRollSec },
      error: 'Punch-out time must be strictly greater than punch-in time.',
    };
  }

  return {
    valid: true,
    normalized: { enabled: config.enabled, punchInSec, punchOutSec, preRollSec },
    error: null,
  };
}

export interface PunchGateDecision {
  state: PunchRecordingState;
  shouldCapture: boolean;
  shouldStop: boolean;
}

/**
 * Evaluates whether the transport playhead is in pre-roll, inside the punch window,
 * or past punch-out for automated punch recording.
 */
export function evaluatePunchGate(playheadSec: number, config: PunchRangeConfig): PunchGateDecision {
  if (!config.enabled) {
    return { state: 'punched-in', shouldCapture: true, shouldStop: false };
  }
  const pos = Number.isFinite(playheadSec) ? playheadSec : 0;
  if (pos < config.punchInSec) {
    return { state: 'pre-roll', shouldCapture: false, shouldStop: false };
  }
  if (pos < config.punchOutSec) {
    return { state: 'punched-in', shouldCapture: true, shouldStop: false };
  }
  return { state: 'punched-out', shouldCapture: false, shouldStop: true };
}

/**
 * Trims multi-channel Float32 PCM buffers captured during a punch pass to the exact
 * [punchInSec, punchOutSec] interval relative to captureStartSec.
 */
export function trimChannelDataToPunchWindow(
  channels: Float32Array[],
  sampleRate: number,
  captureStartSec: number,
  punchConfig: PunchRangeConfig
): Float32Array[] {
  if (!punchConfig.enabled || channels.length === 0 || sampleRate <= 0) {
    return channels.map((ch) => new Float32Array(ch));
  }
  const totalFrames = channels[0]?.length ?? 0;
  const relStartSec = Math.max(0, punchConfig.punchInSec - captureStartSec);
  const relEndSec = Math.max(relStartSec, punchConfig.punchOutSec - captureStartSec);
  const startFrame = Math.min(totalFrames, Math.max(0, Math.round(relStartSec * sampleRate)));
  const endFrame = Math.min(totalFrames, Math.max(startFrame, Math.round(relEndSec * sampleRate)));
  return channels.map((ch) => ch.slice(startFrame, endFrame));
}

function parseTimeSignature(timeSignature: string | [number, number]): { beatsPerBar: number; denominator: number } {
  if (Array.isArray(timeSignature)) {
    const numRaw = timeSignature[0];
    const denRaw = timeSignature[1];
    return {
      beatsPerBar: Number.isFinite(numRaw) && numRaw > 0 ? Math.min(16, Math.floor(numRaw)) : 4,
      denominator: Number.isFinite(denRaw) && denRaw > 0 ? denRaw : 4,
    };
  }
  const [numRaw, denRaw] = (timeSignature || '4/4').split('/').map((n) => Number(n));
  return {
    beatsPerBar: Number.isFinite(numRaw) && numRaw > 0 ? Math.min(16, Math.floor(numRaw)) : 4,
    denominator: Number.isFinite(denRaw) && denRaw > 0 ? denRaw : 4,
  };
}

/**
 * Calculates total count-in pre-roll duration in seconds for BPM and time signature.
 */
export function calculateRecordingPreRollOffset(
  bpm: number,
  timeSignature: string | [number, number],
  bars: number
): number {
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? Math.max(20, Math.min(300, bpm)) : 120;
  const safeBars = Number.isFinite(bars) && bars > 0 ? Math.min(8, Math.floor(bars)) : 0;
  if (safeBars === 0) return 0;

  const { beatsPerBar, denominator } = parseTimeSignature(timeSignature);
  const beatDurationSec = (60 / safeBpm) * (4 / denominator);
  return Math.round(safeBars * beatsPerBar * beatDurationSec * 1_000_000) / 1_000_000;
}

/**
 * Generates deterministic metronome click events across the count-in lead-in bars.
 */
export function computeCountInSchedule(
  bpm: number,
  timeSignature: string | [number, number],
  config: CountInConfig
): { totalDurationSec: number; events: CountInBeatEvent[] } {
  if (!config.enabled || config.bars <= 0) {
    return { totalDurationSec: 0, events: [] };
  }
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? Math.max(20, Math.min(300, bpm)) : 120;
  const { beatsPerBar, denominator } = parseTimeSignature(timeSignature);
  const beatDurationSec = (60 / safeBpm) * (4 / denominator);
  const baseGain = Math.max(0, Math.min(1, Number.isFinite(config.clickGain) ? config.clickGain : 0.7));

  const events: CountInBeatEvent[] = [];
  for (let bar = 1; bar <= config.bars; bar++) {
    for (let beat = 1; beat <= beatsPerBar; beat++) {
      const idx = (bar - 1) * beatsPerBar + (beat - 1);
      const isDownbeat = beat === 1;
      events.push({
        bar,
        beat,
        timeSec: Math.round(idx * beatDurationSec * 1_000_000) / 1_000_000,
        isDownbeat,
        frequencyHz: isDownbeat && config.accentDownbeat ? 1200 : 880,
        gain: isDownbeat && config.accentDownbeat ? baseGain : Math.round(baseGain * 0.65 * 1000) / 1000,
      });
    }
  }
  const totalDurationSec = calculateRecordingPreRollOffset(safeBpm, timeSignature, config.bars);
  return { totalDurationSec, events };
}

/**
 * Wraps recorded multi-channel PCM takes into an indexed TakeLaneEntry.
 */
export function createTakeLane(
  id: string,
  takeNumber: number,
  channels: Float32Array[],
  sampleRate: number,
  name?: string
): TakeLaneEntry {
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
  const maxFrames = channels.reduce((max, ch) => Math.max(max, ch.length), 0);
  return {
    id,
    takeNumber: Math.max(1, Math.floor(takeNumber)),
    name: name?.trim() || `Take ${takeNumber}`,
    sampleRate: safeRate,
    durationSec: maxFrames / safeRate,
    channels,
    rating: 0,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Inserts or replaces an active comp segment over [startSec, endSec), splitting
 * overlapping existing comp regions deterministically.
 */
export function selectCompRegion(
  segments: CompRegionSegment[],
  takeId: string,
  startSec: number,
  endSec: number
): CompRegionSegment[] {
  const start = Math.max(0, startSec);
  const end = Math.max(start, endSec);
  if (end - start <= 1e-6) return [...segments];

  const next: CompRegionSegment[] = [];
  for (const seg of segments) {
    if (seg.endSec <= start || seg.startSec >= end) {
      next.push(seg);
      continue;
    }
    if (seg.startSec < start) {
      next.push({
        ...seg,
        id: `${seg.id}-pre`,
        endSec: start,
      });
    }
    if (seg.endSec > end) {
      next.push({
        ...seg,
        id: `${seg.id}-post`,
        startSec: end,
      });
    }
  }
  next.push({
    id: `comp-${takeId}-${Math.round(start * 1000)}-${Math.round(end * 1000)}`,
    takeId,
    startSec: start,
    endSec: end,
  });
  return next.sort((a, b) => a.startSec - b.startSec);
}

/**
 * Validates comp segment boundaries against the available takes.
 */
export function validateCompSegments(
  takes: TakeLaneEntry[],
  segments: CompRegionSegment[]
): { valid: boolean; errors: string[] } {
  const takeMap = new Map(takes.map((t) => [t.id, t]));
  const errors: string[] = [];
  const sorted = [...segments].sort((a, b) => a.startSec - b.startSec);

  for (let i = 0; i < sorted.length; i++) {
    const seg = sorted[i];
    if (!takeMap.has(seg.takeId)) {
      errors.push(`Comp segment ${seg.id} references unknown take ${seg.takeId}.`);
    }
    if (seg.endSec <= seg.startSec) {
      errors.push(`Comp segment ${seg.id} has empty or inverted bounds.`);
    }
    if (i > 0 && seg.startSec < sorted[i - 1].endSec - 1e-6) {
      errors.push(`Comp segment ${seg.id} overlaps previous segment ${sorted[i - 1].id}.`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Renders comped multi-channel Float32 buffers across takes with optional short edge smoothing.
 */
export function assembleCompChannels(
  takes: TakeLaneEntry[],
  segments: CompRegionSegment[],
  sampleRate: number,
  edgeFadeSec: number = 0.002
): Float32Array[] {
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
  const takeMap = new Map(takes.map((t) => [t.id, t]));
  const channelCount = Math.max(1, takes[0]?.channels.length ?? 1);
  const totalSec = segments.reduce((max, s) => Math.max(max, s.endSec), 0);
  const totalFrames = Math.max(0, Math.ceil(totalSec * safeRate));
  const out = Array.from({ length: channelCount }, () => new Float32Array(totalFrames));
  const fadeFrames = Math.max(0, Math.round(edgeFadeSec * safeRate));

  for (const seg of segments) {
    const take = takeMap.get(seg.takeId);
    if (!take || seg.endSec <= seg.startSec) continue;
    const startFrame = Math.max(0, Math.round(seg.startSec * safeRate));
    const endFrame = Math.min(totalFrames, Math.round(seg.endSec * safeRate));
    const segLen = endFrame - startFrame;
    if (segLen <= 0) continue;

    for (let chIdx = 0; chIdx < channelCount; chIdx++) {
      const src = take.channels[Math.min(chIdx, take.channels.length - 1)];
      if (!src) continue;
      const dst = out[chIdx];
      for (let i = 0; i < segLen; i++) {
        const frame = startFrame + i;
        if (frame >= src.length) break;
        let gain = 1;
        if (fadeFrames > 0) {
          if (i < fadeFrames) gain = Math.min(gain, (i + 1) / fadeFrames);
          if (segLen - 1 - i < fadeFrames) gain = Math.min(gain, (segLen - i) / fadeFrames);
        }
        dst[frame] = src[frame] * gain;
      }
    }
  }
  return out;
}

/**
 * Buffers encoded MediaRecorder chunks alongside optional PCM channel slices so
 * device disconnection, tab errors, or aborted streams can recover partial takes cleanly.
 */
export class RecordingChunkAccumulator {
  private readonly sessionId: string;
  private readonly mimeType: string;
  private readonly sampleRate: number;
  private chunks: Uint8Array[] = [];
  private pcmChunks: Float32Array[] = [];
  private elapsedSec = 0;
  private interruptedReason: string | null = null;

  constructor(sessionId: string, mimeType: string = 'audio/webm', sampleRate: number = 44100) {
    this.sessionId = sessionId;
    this.mimeType = mimeType;
    this.sampleRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 44100;
  }

  pushChunk(bytes: Uint8Array, elapsedSec?: number): void {
    if (bytes.byteLength === 0) return;
    this.chunks.push(bytes);
    if (typeof elapsedSec === 'number' && Number.isFinite(elapsedSec)) {
      this.elapsedSec = Math.max(this.elapsedSec, elapsedSec);
    }
  }

  pushPcmFrameBlock(samples: Float32Array, elapsedSec?: number): void {
    if (samples.length === 0) return;
    this.pcmChunks.push(new Float32Array(samples));
    if (typeof elapsedSec === 'number' && Number.isFinite(elapsedSec)) {
      this.elapsedSec = Math.max(this.elapsedSec, elapsedSec);
    }
  }

  markInterrupted(reason: string): RecordingSessionRecoverySnapshot {
    this.interruptedReason = reason;
    return this.getSnapshot();
  }

  getSnapshot(): RecordingSessionRecoverySnapshot {
    const totalBytes = this.chunks.reduce((sum, c) => sum + c.byteLength, 0);
    const pcmFallbackFrames = this.pcmChunks.reduce((sum, c) => sum + c.length, 0);
    return {
      sessionId: this.sessionId,
      mimeType: this.mimeType,
      sampleRate: this.sampleRate,
      chunkCount: this.chunks.length,
      totalBytes,
      pcmFallbackFrames,
      elapsedSec: Math.round(this.elapsedSec * 1000) / 1000,
      interruptedReason: this.interruptedReason,
      savedAt: new Date().toISOString(),
    };
  }

  recover(): {
    recovered: boolean;
    mode: 'encoded-chunks' | 'pcm-wav' | 'empty';
    payload: Uint8Array;
    snapshot: RecordingSessionRecoverySnapshot;
  } {
    const snapshot = this.getSnapshot();
    const consolidated = recoverInterruptedRecordingChunks(this.chunks);
    if (consolidated.byteLength > 0) {
      return {
        recovered: true,
        mode: 'encoded-chunks',
        payload: consolidated,
        snapshot,
      };
    }
    if (snapshot.pcmFallbackFrames > 0) {
      const merged = new Float32Array(snapshot.pcmFallbackFrames);
      let offset = 0;
      for (const block of this.pcmChunks) {
        merged.set(block, offset);
        offset += block.length;
      }
      const wavBuf = encodeFloatChannelsToWavBuffer([merged], this.sampleRate, 16);
      return {
        recovered: true,
        mode: 'pcm-wav',
        payload: new Uint8Array(wavBuf),
        snapshot,
      };
    }
    return {
      recovered: false,
      mode: 'empty',
      payload: new Uint8Array(0),
      snapshot,
    };
  }
}

/**
 * Consolidates surviving non-empty byte chunks captured prior to an interruption.
 */
export function recoverInterruptedRecordingChunks(chunks: Uint8Array[]): Uint8Array {
  const valid = chunks.filter((c) => c && c.byteLength > 0);
  const totalBytes = valid.reduce((sum, c) => sum + c.byteLength, 0);
  if (totalBytes === 0) return new Uint8Array(0);
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of valid) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Recommends input gain trim (dB) to center peak recording levels around -12 dBFS.
 */
export function recommendInputTrimDb(report: Pick<InputCalibrationReport, 'peakDb'>): number {
  if (!Number.isFinite(report.peakDb) || report.peakDb <= -59.9) return 18;
  const targetPeakDb = -12;
  const rawTrim = targetPeakDb - report.peakDb;
  return Math.round(Math.max(-24, Math.min(24, rawTrim)) * 10) / 10;
}

/**
 * Analyzes an input PCM window for calibration headroom, RMS level, and digital clipping.
 */
export function analyzeInputCalibration(
  samples: Float32Array,
  clipThreshold: number = 0.98
): InputCalibrationReport {
  if (samples.length === 0) {
    return {
      peakDb: -60,
      rmsDb: -60,
      headroomDb: 60,
      clippedSamples: 0,
      status: 'too-quiet',
      recommendedTrimDb: 18,
      alertMessage: 'No input signal detected.',
    };
  }

  let peak = 0;
  let sumSq = 0;
  let clippedSamples = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!Number.isFinite(s)) continue;
    const abs = Math.abs(s);
    if (abs > peak) peak = abs;
    sumSq += s * s;
    if (abs >= clipThreshold) clippedSamples++;
  }

  const rms = Math.sqrt(sumSq / samples.length);
  const peakDb = peak > 1e-6 ? Math.max(-60, Math.round(20 * Math.log10(peak) * 10) / 10) : -60;
  const rmsDb = rms > 1e-6 ? Math.max(-60, Math.round(20 * Math.log10(rms) * 10) / 10) : -60;
  const headroomDb = Math.round((0 - peakDb) * 10) / 10;

  let status: InputCalibrationStatus = 'optimal';
  let alertMessage: string | null = null;
  if (clippedSamples > 0 || peakDb >= -0.5) {
    status = 'clipping';
    alertMessage = `Input clipping detected (${clippedSamples} peak samples). Reduce preamp gain.`;
  } else if (peakDb >= -3) {
    status = 'hot';
    alertMessage = 'Input signal is running hot (< 3 dB headroom). Consider lowering input trim.';
  } else if (peakDb < -36) {
    status = 'too-quiet';
    alertMessage = 'Input signal is very low; increase preamp or microphone proximity.';
  }

  const recommendedTrimDb = recommendInputTrimDb({ peakDb });
  return {
    peakDb,
    rmsDb,
    headroomDb,
    clippedSamples,
    status,
    recommendedTrimDb,
    alertMessage,
  };
}
