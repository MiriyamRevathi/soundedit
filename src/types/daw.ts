export type WorkspaceModule =
  | 'dashboard'
  | 'timeline'
  | 'recorder'
  | 'waveform'
  | 'mixer'
  | 'synth'
  | 'beats'
  | 'analysis'
  | 'mastering'
  | 'export';

export interface EqBand {
  id: string;
  label: string;
  type: BiquadFilterType;
  frequency: number;
  gain: number;
  q: number;
  enabled: boolean;
}

export interface TrackEffects {
  gainDb: number;
  highPassEnabled: boolean;
  highPassHz: number;
  lowPassEnabled: boolean;
  lowPassHz: number;
  compressor: {
    enabled: boolean;
    threshold: number;
    ratio: number;
    attack: number;
    release: number;
    knee: number;
  };
  distortion: {
    enabled: boolean;
    drive: number;
    mix: number;
  };
  delay: {
    enabled: boolean;
    time: number;
    feedback: number;
    mix: number;
  };
  echo: {
    enabled: boolean;
    time: number;
    feedback: number;
    dampingHz: number;
    mix: number;
  };
  reverb: {
    enabled: boolean;
    decay: number;
    roomSize: 'room' | 'plate' | 'hall';
    mix: number;
  };
  noiseGate: {
    enabled: boolean;
    thresholdDb: number;
    reductionDb: number;
  };
}

export interface ClipEditMetadata {
  reversed?: boolean;
  pitchSemitones?: number;
  playbackRate?: number;
  regionMuted?: boolean;
  editHistory?: string[];
}

export type CrossfadeCurve = 'linear' | 'equal-power';

export interface ClipCrossfadeSpec {
  leftClipId: string;
  rightClipId: string;
  startSec: number;
  durationSec: number;
  curve: CrossfadeCurve;
}

export type GridDivision = '1/1' | '1/2' | '1/4' | '1/8' | '1/16' | '1/32' | 'triplet-8';

export interface BarBeatPosition {
  bar: number;
  beat: number;
  sixteenth: number;
  totalBeats: number;
}

export interface TimecodeParts {
  minutes: number;
  seconds: number;
  millis: number;
  formatted: string;
}

export interface AudioClip {
  id: string;
  name: string;
  fileName: string;
  sourceType: 'project' | 'library';
  startTime: number;
  offset: number;
  duration: number;
  sourceDuration: number;
  fadeIn: number;
  fadeOut: number;
  gain: number;
  color: string;
  edits?: ClipEditMetadata;
}

export interface TrackGroup {
  id: string;
  name: string;
  color: string;
  volume: number;
  muted: boolean;
  collapsed?: boolean;
}

export interface FolderTrackNode {
  group: TrackGroup;
  tracks: AudioTrack[];
  visibleTracks: AudioTrack[];
}

export interface TimelineRangeSelection {
  startSec: number;
  endSec: number;
  trackIds?: string[];
}

export type AutomationTarget = 'volume' | 'pan';

export interface AutomationPoint {
  timeSec: number;
  value: number;
}

export interface AutomationLane {
  id: string;
  trackId: string;
  target: AutomationTarget;
  enabled: boolean;
  points: AutomationPoint[];
}

export interface TimelineSerializationSnapshot {
  schemaVersion: number;
  bpm: number;
  timeSignature: [number, number];
  loopEnabled: boolean;
  loopStart: number;
  loopEnd: number;
  groups: TrackGroup[];
  tracks: AudioTrack[];
}

export interface AudioTrack {
  id: string;
  name: string;
  color: string;
  volume: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  armed: boolean;
  groupId: string | null;
  eq: EqBand[];
  effects: TrackEffects;
  clips: AudioClip[];
  automationLanes?: AutomationLane[];
}

export interface SynthSettings {
  waveform: OscillatorType;
  subWaveform: OscillatorType;
  subMix: number;
  detune: number;
  octave: number;
  cutoff: number;
  resonance: number;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  gain: number;
}

export interface MidiNote {
  id: string;
  pitch: number;
  startBeat: number;
  durationBeats: number;
  velocity: number;
}

export type DrumLaneKey =
  | 'kick'
  | 'snare'
  | 'closedHat'
  | 'openHat'
  | 'clap'
  | 'rim'
  | 'tom'
  | 'perc';

export interface DrumPattern {
  id: string;
  name: string;
  steps: number;
  swing: number;
  lanes: Record<DrumLaneKey, number[]>;
  volumes: Record<DrumLaneKey, number>;
}

export interface MasterSettings {
  volume: number;
  bypass: boolean;
  eq: EqBand[];
  compressor: {
    enabled: boolean;
    threshold: number;
    ratio: number;
    attack: number;
    release: number;
  };
  limiter: {
    enabled: boolean;
    ceilingDb: number;
    release: number;
  };
}

export interface ProjectData {
  schemaVersion?: number;
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  bpm: number;
  timeSignature: [number, number];
  sampleRate: number;
  loopEnabled: boolean;
  loopStart: number;
  loopEnd: number;
  tracks: AudioTrack[];
  groups: TrackGroup[];
  master: MasterSettings;
  synth: SynthSettings;
  midiNotes: MidiNote[];
  drumPatterns: DrumPattern[];
  activeDrumPatternId: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  bpm: number;
  trackCount: number;
  clipCount: number;
  updatedAt: string;
  createdAt: string;
  hasBackup: boolean;
}

export interface LibraryAsset {
  id: string;
  name: string;
  fileName: string;
  category: string;
  duration: number;
  sampleRate: number;
  channels: number;
  sizeBytes: number;
}

export interface ExportRecord {
  fileName: string;
  format: string;
  sizeBytes: number;
  createdAt: string;
}

export interface ServerCapabilities {
  ffmpeg: boolean;
  python3: boolean;
  supportedFormats: string[];
  storageRoot: string;
}

export interface MeterSnapshot {
  tracks: Record<string, { peak: number; rms: number }>;
  masterLeft: { peak: number; rms: number };
  masterRight: { peak: number; rms: number };
  spectrum: Float32Array;
}

export type AudioEngineLifecycleState =
  | 'uninitialized'
  | 'ready'
  | 'running'
  | 'suspended'
  | 'disposed'
  | 'error';

export type AudioResourceOwner = 'engine' | 'track' | 'master' | 'preview' | 'offline';

export type BufferOwnershipMode = 'shared' | 'cloned' | 'owned';

export interface AudioEngineLifecycleSnapshot {
  state: AudioEngineLifecycleState;
  hasContext: boolean;
  sampleRate: number | null;
  activeTrackCount: number;
  cachedBufferCount: number;
  activeSourceCount: number;
  isPlaying: boolean;
}

export type AudioCapabilityMode = 'realtime' | 'offline-only' | 'unsupported';

export interface AudioCapabilityReport {
  supported: boolean;
  mode: AudioCapabilityMode;
  hasWebAudio: boolean;
  hasWebkitWebAudio: boolean;
  hasOfflineAudioContext: boolean;
  hasMediaDevices: boolean;
  preferredSampleRate: number | null;
  fallbackReason: string | null;
}

export type AudioErrorCode =
  | 'CONTEXT_UNAVAILABLE'
  | 'CONTEXT_RESUME_FAILED'
  | 'ASSET_FETCH_FAILED'
  | 'DECODE_FAILED'
  | 'GRAPH_ERROR'
  | 'OFFLINE_RENDER_FAILED'
  | 'BUDGET_EXCEEDED';

export interface AudioEngineErrorRecord {
  code: AudioErrorCode;
  message: string;
  recoverable: boolean;
  timestamp: string;
  context?: Record<string, string | number | boolean>;
}

export interface ClipScheduleWindow {
  scheduleWhen: number;
  bufferOffset: number;
  playDuration: number;
  fadeIn: number;
  fadeOut: number;
  baseGain: number;
}

export type AudioChannelLayout = 'mono' | 'stereo';

export interface AudioFormatSpec {
  sampleRate: number;
  channels: 1 | 2;
  layout: AudioChannelLayout;
}

export interface AudioBufferMemoryStats {
  totalBytes: number;
  budgetBytes: number;
  bufferCount: number;
  utilizationRatio: number;
  evictionCount: number;
}

export interface AudioNodeGraphStats {
  trackCount: number;
  edgeCount: number;
  hasMaster: boolean;
  disconnectedCount: number;
}

export interface DisposeEngineOptions {
  clearBuffers?: boolean;
  clearErrorLog?: boolean;
}

export interface AudioCompatibilityMatrixEntry {
  id: string;
  label: string;
  expectedMode: AudioCapabilityMode;
  expectedCanRecord: boolean;
  report: AudioCapabilityReport;
  passed: boolean;
}

export type DspSignalStageTopology = 'serial' | 'parallel-blend' | 'parallel-send' | 'bus';

export interface DspSignalStageDescriptor {
  order: number;
  id: string;
  nodeType: string;
  topology: DspSignalStageTopology;
  owner: 'track' | 'master';
  description: string;
}

export interface MediaAssetIndexEntry {
  fileName: string;
  ext: string;
  sizeBytes: number;
  duration: number;
  sampleRate: number;
  channels: number;
  sha256?: string;
  indexedAt: string;
}

export interface DuplicateAssetMatch {
  sha256: string;
  files: string[];
}

export interface MediaAssetIndex {
  projectId: string;
  updatedAt: string;
  entries: MediaAssetIndexEntry[];
}

export interface MissingMediaItem {
  trackId: string;
  trackName: string;
  clipId: string;
  clipName: string;
  fileName: string;
  sourceType: 'project' | 'library';
}

export interface MissingMediaReport {
  projectId: string;
  missingCount: number;
  missing: MissingMediaItem[];
}

export interface RelinkMediaEntry {
  clipId: string;
  newFileName: string;
  newSourceType?: 'project' | 'library';
}

export interface AutosaveDraftRecord {
  projectId: string;
  savedAt: string;
  project: ProjectData;
}

export interface AutosaveRecoveryPrompt {
  hasDraft: boolean;
  isNewerThanSaved: boolean;
  draftSavedAt: string | null;
  projectUpdatedAt: string | null;
  draft: ProjectData | null;
}

export interface ProjectSnapshotSummary {
  snapshotId: string;
  label: string;
  createdAt: string;
  trackCount: number;
  clipCount: number;
}

export interface ProjectPortabilityIssue {
  severity: 'error' | 'warning';
  code: 'MISSING_MEDIA' | 'EXTERNAL_LIBRARY_REF' | 'MISSING_BACKUP' | 'UNSAFE_PATH' | 'INVALID_SCHEMA';
  message: string;
}

export interface ProjectPortabilityReport {
  projectId: string;
  portable: boolean;
  selfContained: boolean;
  hasBackup: boolean;
  schemaVersion: number;
  externalLibraryClips: string[];
  missingMediaCount: number;
  issues: ProjectPortabilityIssue[];
}

export const TRACK_COLORS = [
  '#A78BFA',
  '#F472B6',
  '#C084FC',
  '#E879F9',
  '#FDA4AF',
  '#DDD6FE',
] as const;

export function createDefaultEq(): EqBand[] {
  return [
    { id: 'low-shelf', label: 'Low', type: 'lowshelf', frequency: 80, gain: 0, q: 0.7, enabled: true },
    { id: 'low-mid', label: 'Low-Mid', type: 'peaking', frequency: 250, gain: 0, q: 1.1, enabled: true },
    { id: 'mid', label: 'Mid', type: 'peaking', frequency: 1000, gain: 0, q: 1.0, enabled: true },
    { id: 'high-mid', label: 'High-Mid', type: 'peaking', frequency: 4000, gain: 0, q: 1.2, enabled: true },
    { id: 'high-shelf', label: 'Air', type: 'highshelf', frequency: 11000, gain: 0, q: 0.7, enabled: true },
  ];
}

export function createDefaultEffects(): TrackEffects {
  return {
    gainDb: 0,
    highPassEnabled: false,
    highPassHz: 60,
    lowPassEnabled: false,
    lowPassHz: 18000,
    compressor: {
      enabled: false,
      threshold: -18,
      ratio: 3.5,
      attack: 0.01,
      release: 0.18,
      knee: 12,
    },
    distortion: {
      enabled: false,
      drive: 18,
      mix: 0.35,
    },
    delay: {
      enabled: false,
      time: 0.25,
      feedback: 0.35,
      mix: 0.28,
    },
    echo: {
      enabled: false,
      time: 0.42,
      feedback: 0.48,
      dampingHz: 3200,
      mix: 0.32,
    },
    reverb: {
      enabled: false,
      decay: 2.2,
      roomSize: 'plate',
      mix: 0.25,
    },
    noiseGate: {
      enabled: false,
      thresholdDb: -45,
      reductionDb: -24,
    },
  };
}

export function createDefaultSynth(): SynthSettings {
  return {
    waveform: 'sawtooth',
    subWaveform: 'sine',
    subMix: 0.35,
    detune: 9,
    octave: 0,
    cutoff: 2600,
    resonance: 2.4,
    attack: 0.015,
    decay: 0.24,
    sustain: 0.62,
    release: 0.42,
    gain: 0.65,
  };
}

export function createDefaultMaster(): MasterSettings {
  return {
    volume: 0.92,
    bypass: false,
    eq: createDefaultEq(),
    compressor: {
      enabled: true,
      threshold: -14,
      ratio: 2.2,
      attack: 0.015,
      release: 0.2,
    },
    limiter: {
      enabled: true,
      ceilingDb: -0.5,
      release: 0.08,
    },
  };
}

export function createDefaultDrumPatterns(): DrumPattern[] {
  const empty16 = () => new Array<number>(16).fill(0);
  const volumes: Record<DrumLaneKey, number> = {
    kick: 0.95,
    snare: 0.85,
    closedHat: 0.65,
    openHat: 0.6,
    clap: 0.78,
    rim: 0.6,
    tom: 0.72,
    perc: 0.65,
  };
  return [
    {
      id: 'pat-a',
      name: 'Pattern A · Velvet Groove',
      steps: 16,
      swing: 0.08,
      lanes: {
        kick: [1, 0, 0, 0, 0, 0, 0.8, 0, 1, 0, 0.6, 0, 0, 0, 0.7, 0],
        snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0.45],
        closedHat: [0.7, 0.4, 0.8, 0.4, 0.7, 0.4, 0.85, 0.4, 0.7, 0.4, 0.8, 0.4, 0.7, 0.4, 0.8, 0.5],
        openHat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.75, 0],
        clap: [0, 0, 0, 0, 0.85, 0, 0, 0, 0, 0, 0, 0, 0.9, 0, 0, 0],
        rim: [0, 0, 0.5, 0, 0, 0, 0, 0.4, 0, 0, 0.5, 0, 0, 0, 0, 0],
        tom: empty16(),
        perc: [0, 0, 0, 0.55, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0.6, 0, 0],
      },
      volumes: { ...volumes },
    },
    {
      id: 'pat-b',
      name: 'Pattern B · Driving Four',
      steps: 16,
      swing: 0.04,
      lanes: {
        kick: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
        snare: [0, 0, 0, 0, 0.9, 0, 0, 0, 0, 0, 0, 0, 0.9, 0, 0, 0],
        closedHat: [0.5, 0.5, 0.9, 0.5, 0.5, 0.5, 0.9, 0.5, 0.5, 0.5, 0.9, 0.5, 0.5, 0.5, 0.9, 0.6],
        openHat: [0, 0, 0.7, 0, 0, 0, 0.7, 0, 0, 0, 0.7, 0, 0, 0, 0.7, 0],
        clap: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        rim: empty16(),
        tom: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.7, 0.85, 0.95],
        perc: [0, 0.45, 0, 0, 0, 0.45, 0, 0, 0, 0.45, 0, 0, 0, 0.45, 0, 0],
      },
      volumes: { ...volumes },
    },
    {
      id: 'pat-c',
      name: 'Pattern C · Breakbeat Fill',
      steps: 16,
      swing: 0.14,
      lanes: {
        kick: [1, 0, 0, 0.7, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0.75, 0, 0],
        snare: [0, 0, 0, 0, 1, 0, 0, 0.5, 0, 0.4, 0, 0, 1, 0, 0.6, 0.8],
        closedHat: [0.8, 0, 0.6, 0.4, 0.8, 0, 0.6, 0.5, 0.8, 0, 0.6, 0.4, 0.8, 0.5, 0.7, 0.6],
        openHat: [0, 0, 0, 0, 0, 0, 0.8, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        clap: empty16(),
        rim: [0, 0, 0.65, 0, 0, 0, 0, 0, 0, 0.65, 0, 0, 0, 0, 0, 0],
        tom: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.7, 0, 0, 0.8, 0.9],
        perc: empty16(),
      },
      volumes: { ...volumes },
    },
  ];
}

// Phase 4: Recording Studio Domain Types
export type MicPermissionState = 'prompt' | 'granted' | 'denied' | 'unavailable' | 'device-lost';

export interface RecordingDeviceStatus {
  permission: MicPermissionState;
  deviceId: string | null;
  deviceLabel: string;
  errorMessage: string | null;
  recoveryHint: string | null;
}

export interface AudioInputDeviceInfo {
  deviceId: string;
  label: string;
  groupId: string;
  isDefault: boolean;
}

export interface RecordingFormatCandidate {
  label: string;
  mime: string;
  ext: string;
  codecPriority: number;
}

export interface RecordingFormatNegotiation {
  supportedFormats: RecordingFormatCandidate[];
  selectedFormat: RecordingFormatCandidate | null;
  selectedMime: string;
  fallbackMode: 'preferred' | 'supported-alternate' | 'browser-default' | 'pcm-wav';
  reason: string;
}

export type MonitorLatencyHint = 'interactive' | 'balanced' | 'playback';

export interface InputMonitorConfig {
  enabled: boolean;
  gain: number;
  latencyHint: MonitorLatencyHint;
  estimatedLatencyMs: number;
}

export interface PunchRangeConfig {
  enabled: boolean;
  punchInSec: number;
  punchOutSec: number;
  preRollSec: number;
}

export type PunchRecordingState = 'idle' | 'pre-roll' | 'punched-in' | 'punched-out';

export interface CountInConfig {
  enabled: boolean;
  bars: 0 | 1 | 2 | 4;
  clickGain: number;
  accentDownbeat: boolean;
}

export interface CountInBeatEvent {
  bar: number;
  beat: number;
  timeSec: number;
  isDownbeat: boolean;
  frequencyHz: number;
  gain: number;
}

export interface TakeLaneEntry {
  id: string;
  takeNumber: number;
  name: string;
  sampleRate: number;
  durationSec: number;
  channels: Float32Array[];
  rating: number;
  createdAt: string;
}

export interface CompRegionSegment {
  id: string;
  takeId: string;
  startSec: number;
  endSec: number;
}

export interface RecordingSessionRecoverySnapshot {
  sessionId: string;
  mimeType: string;
  sampleRate: number;
  chunkCount: number;
  totalBytes: number;
  pcmFallbackFrames: number;
  elapsedSec: number;
  interruptedReason: string | null;
  savedAt: string;
}

export type InputCalibrationStatus = 'too-quiet' | 'optimal' | 'hot' | 'clipping';

export interface InputCalibrationReport {
  peakDb: number;
  rmsDb: number;
  headroomDb: number;
  clippedSamples: number;
  status: InputCalibrationStatus;
  recommendedTrimDb: number;
  alertMessage: string | null;
}

// Phase 5: Waveform Editing & DSP Domain Types
export type DspOperationId =
  | 'gain'
  | 'normalize'
  | 'fade-in'
  | 'fade-out'
  | 'crossfade'
  | 'de-click'
  | 'noise-gate'
  | 'mid-side'
  | 'spectral-gain'
  | 'reverse'
  | 'silence';

export interface DspParamSchema {
  key: string;
  label: string;
  type: 'number' | 'enum' | 'boolean';
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  enumValues?: string[];
  defaultValue: number | string | boolean;
}

export interface DspOperationSpec {
  id: DspOperationId;
  label: string;
  category: 'dynamics' | 'amplitude' | 'envelope' | 'repair' | 'stereo' | 'spectral' | 'utility';
  supportsSelection: boolean;
  destructiveByDefault: boolean;
  params: DspParamSchema[];
}

export interface DspParamValidationResult {
  valid: boolean;
  sanitized: Record<string, number | string | boolean>;
  errors: string[];
}

export interface PcmAudioData {
  sampleRate: number;
  channels: Float32Array[];
}

export interface DspSelectionWindow {
  startSec: number;
  endSec: number;
}

export interface DspPreviewResult {
  operationId: DspOperationId;
  params: Record<string, number | string | boolean>;
  selection: DspSelectionWindow | null;
  previewPcm: PcmAudioData;
  peakBeforeDb: number;
  peakAfterDb: number;
  nonDestructive: true;
  createdAt: string;
}

export type FadeCurveType = 'linear' | 'equal-power' | 'exponential' | 'logarithmic' | 's-curve';

export interface CrossfadeBlendResult {
  pcm: PcmAudioData;
  overlapFrames: number;
  curve: FadeCurveType;
}

export interface DeClickReport {
  pcm: PcmAudioData;
  repairedSamples: number;
  maxTransientDelta: number;
}

export type NormalizationMode = 'peak' | 'rms' | 'lufs';

export interface NormalizationOptions {
  mode: NormalizationMode;
  targetDb: number;
  maxPeakCeilingDb?: number;
}

export interface NormalizationReport {
  pcm: PcmAudioData;
  mode: NormalizationMode;
  appliedGainDb: number;
  peakLimited: boolean;
  measuredBeforeDb: number;
  measuredAfterDb: number;
}

export interface NoiseGateSettings {
  thresholdDb: number;
  reductionDb: number;
  attackMs: number;
  holdMs: number;
  releaseMs: number;
  hysteresisDb: number;
}

export interface NoiseGateReport {
  pcm: PcmAudioData;
  attenuatedFrames: number;
  gateTransitions: number;
}

export type StereoChannelMode = 'linked' | 'dual-mono' | 'mid-side';

export interface ChannelProcessingOptions {
  mode: StereoChannelMode;
  midDb?: number;
  sideDb?: number;
  leftGainDb?: number;
  rightGainDb?: number;
}

export interface SpectralSelectionRegion {
  startSec: number;
  endSec: number;
  lowHz: number;
  highHz: number;
  gainDb: number;
}

export interface SpectralSelectionValidation {
  valid: boolean;
  normalized: SpectralSelectionRegion;
  errors: string[];
}

export interface DspHistoryEntry {
  id: string;
  label: string;
  pcm: PcmAudioData;
  bytes: number;
  createdAt: string;
}

export interface DspHistoryStats {
  entryCount: number;
  activeIndex: number;
  usedBytes: number;
  maxBytes: number;
  maxEntries: number;
  evictedCount: number;
  canUndo: boolean;
  canRedo: boolean;
}

// Phase 6: Mixer, Routing & Effects Domain Types
export type MixerBusKind = 'master' | 'submix' | 'aux';

export interface MixerBusNode {
  id: string;
  name: string;
  kind: MixerBusKind;
  outputBusId: string | null;
  volume: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  color: string;
}

export interface TrackBusAssignment {
  trackId: string;
  outputBusId: string;
}

export interface SendRouteConfig {
  id: string;
  sourceId: string;
  returnBusId: string;
  level: number;
  preFader: boolean;
  muted: boolean;
}

export type EffectSlotId = 'eq' | 'compressor' | 'reverb' | 'delay' | 'distortion' | 'chorus';

export interface EffectChainSlot {
  slotId: EffectSlotId;
  bypassed: boolean;
  wetMix: number;
}

export interface EffectBypassKeyframe {
  slotId: EffectSlotId;
  timeSec: number;
  bypassed: boolean;
}

export interface EqBandValidationResult {
  valid: boolean;
  sanitized: EqBand;
  warnings: string[];
}

export interface CompressorSettingsValidated {
  enabled: boolean;
  threshold: number;
  ratio: number;
  attack: number;
  release: number;
  knee: number;
  makeupGainDb: number;
}

export interface CompressorBallisticsCoefficients {
  attackCoeff: number;
  releaseCoeff: number;
}

export interface SidechainRouteConfig {
  id: string;
  sourceTrackId: string;
  targetTrackId: string;
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  depthDb: number;
  enabled: boolean;
}

export interface SidechainValidationResult {
  valid: boolean;
  errors: string[];
}

export interface TrackVolumePanEvaluation {
  volume: number;
  pan: number;
  panLeftGain: number;
  panRightGain: number;
}

export interface MeterBallisticsConfig {
  falloffDbPerSec: number;
  peakHoldSec: number;
  peakHoldDecayDbPerSec: number;
  rmsIntegrationMs: number;
}

export interface MeterBallisticsState {
  levelLinear: number;
  rmsLinear: number;
  peakHoldLinear: number;
  peakHoldRemainingSec: number;
  clipped: boolean;
}

export interface TrackLatencyNode {
  id: string;
  insertChain: EffectChainSlot[];
  customLatencySamples?: Record<string, number>;
}

export interface TrackLatencyCompensation {
  trackId: string;
  intrinsicLatencySamples: number;
  pathLatencySamples: number;
  compensationDelaySamples: number;
  compensationDelayMs: number;
}

export interface PdcCompensationPlan {
  sampleRate: number;
  maxPathLatencySamples: number;
  maxPathLatencyMs: number;
  tracks: TrackLatencyCompensation[];
}

export interface RoutingGraphValidationResult {
  valid: boolean;
  hasCycles: boolean;
  cycleNodes: string[];
  unreachableToMaster: string[];
  danglingReferences: string[];
  errors: string[];
}

// Phase 7: Instruments & MIDI Domain Types
export interface MidiControlEvent {
  id: string;
  ccNumber: number; // 0-127 (1 = Mod Wheel, 64 = Sustain, 7 = Channel Volume)
  value: number; // 0-127
  beat: number;
  channel: number; // 0-15
}

export interface MidiPitchBendEvent {
  id: string;
  value: number; // -8192 to +8191
  beat: number;
  channel: number;
}

export interface MidiNoteValidationResult {
  valid: boolean;
  sanitized: MidiNote;
  warnings: string[];
}

export interface SmfParseResult {
  format: number;
  ppqn: number;
  bpm: number;
  notes: MidiNote[];
}

export type PianoRollSnapDivision = '1/4' | '1/8' | '1/8T' | '1/16' | '1/16T' | '1/32';

export interface PianoRollQuantizeConfig {
  division: PianoRollSnapDivision;
  strength: number; // 0..1
  swing: number; // 0..0.75 applied to odd subdivisions
  quantizeDuration: boolean;
}

export type MidiExpressionTarget = 'velocity' | 'aftertouch' | 'brightness' | 'expression';

export interface MidiExpressionPoint {
  beat: number;
  value: number; // normalized 0..1
}

export interface MidiExpressionLane {
  id: string;
  target: MidiExpressionTarget;
  enabled: boolean;
  points: MidiExpressionPoint[];
}

export interface MidiControllerSnapshot {
  sustainDown: boolean;
  modWheelNormalized: number; // CC1: 0..1
  channelVolumeNormalized: number; // CC7: 0..1
  sustainedPitches: number[];
}

export interface SynthPresetPayload {
  schemaVersion: number;
  id: string;
  name: string;
  category: 'bass' | 'lead' | 'pad' | 'pluck' | 'keys';
  author: string;
  settings: SynthSettings;
  createdAt: string;
}

export interface SynthPresetValidationResult {
  valid: boolean;
  preset: SynthPresetPayload | null;
  errors: string[];
}

export type SynthModSource = 'lfo1' | 'env2' | 'velocity' | 'modWheel';
export type SynthModTarget = 'cutoff' | 'resonance' | 'detune' | 'subMix';

export interface SynthModMatrixSlot {
  id: string;
  source: SynthModSource;
  target: SynthModTarget;
  amount: number; // -1..+1 normalized modulation depth
  enabled: boolean;
}

export interface SynthModulatedTargets {
  cutoffHz: number;
  resonance: number;
  detuneCents: number;
  subMix: number;
}

export type VoiceStealingPolicy = 'oldest' | 'quietest' | 'lowest' | 'highest';

export interface VoiceAllocationEntry {
  voiceId: string;
  pitch: number;
  velocity: number;
  startedAtMs: number;
  releasing: boolean;
}

export interface InstrumentPerformanceMetrics {
  sampleRate: number;
  quantumFrames: number;
  quantumBudgetMs: number;
  lastRenderMs: number;
  averageCpuPercent: number;
  peakCpuPercent: number;
  xrunCount: number;
  midiScheduleLatencyMs: number;
  activeVoices: number;
  peakVoices: number;
}

// Phase 8: Beat Maker & Sound Library Domain Types
export interface DrumStepMetadata {
  probability: number; // 0..1
  ratchets: number; // 1..8 subdivisions
}

export interface BeatPatternEnvelope {
  schemaVersion: number;
  pattern: DrumPattern;
  stepMeta?: Partial<Record<DrumLaneKey, Record<number, DrumStepMetadata>>>;
  updatedAt: string;
}

export interface RatchetTriggerEvent {
  timeSec: number;
  velocity: number;
  subIndex: number;
}

export interface DrumHumanizeConfig {
  swingOverride?: number;
  timingJitterMs: number;
  velocityVariance: number;
}

export interface ScheduledDrumTriggerEvent {
  lane: DrumLaneKey;
  bar: number;
  step: number;
  timeSec: number;
  velocity: number;
}

export interface DrumKitPadMapping {
  lane: DrumLaneKey;
  label: string;
  midiNote: number;
  sourceKind: 'synth' | 'sample';
  sampleUrl: string | null;
  gainDb: number;
  pitchSemitones: number;
  chokeGroup: string | null;
}

export interface DrumKitPreset {
  id: string;
  name: string;
  pads: Record<DrumLaneKey, DrumKitPadMapping>;
}

export type SoundLibraryCategory = 'drums' | 'bass' | 'synth' | 'vocals' | 'fx' | 'loops';

export type SampleLicenseType =
  | 'royalty-free'
  | 'cc0'
  | 'cc-by-4.0'
  | 'cc-by-nc-4.0'
  | 'custom-commercial';

export interface SampleAttributionMetadata {
  license: SampleLicenseType;
  author: string;
  attributionRequired: boolean;
  commercialUseAllowed: boolean;
  sourceUrl?: string;
}

export interface SoundLibraryItemMetadata {
  id: string;
  title: string;
  fileName: string;
  url: string;
  category: SoundLibraryCategory;
  genre: string;
  instrument: string;
  bpm: number | null;
  musicalKey: string | null;
  durationSec: number;
  tags: string[];
  isLoop: boolean;
  licenseInfo?: SampleAttributionMetadata;
}

export interface WaveformPeakBucket {
  min: number;
  max: number;
  rms: number;
}

export interface AuditionQueueEntry {
  itemId: string;
  url: string;
  title: string;
  state: 'queued' | 'playing' | 'stopped' | 'completed';
  startedAtMs: number | null;
}

export interface CommercialLicenseValidationResult {
  allowed: boolean;
  blockedItems: Array<{ itemId: string; title: string; license: SampleLicenseType }>;
  requiredCredits: string[];
}

export interface SoundLibrarySearchQuery {
  text?: string;
  category?: SoundLibraryCategory;
  minBpm?: number;
  maxBpm?: number;
  musicalKey?: string;
  loopsOnly?: boolean;
  commercialOnly?: boolean;
}

