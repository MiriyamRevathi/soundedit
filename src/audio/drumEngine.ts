import type {
  BeatPatternEnvelope,
  DrumHumanizeConfig,
  DrumKitPadMapping,
  DrumKitPreset,
  DrumLaneKey,
  DrumPattern,
  DrumStepMetadata,
  RatchetTriggerEvent,
  ScheduledDrumTriggerEvent,
} from '../types/daw';

export const DRUM_LANES: { key: DrumLaneKey; label: string; color: string }[] = [
  { key: 'kick', label: 'Kick', color: '#F472B6' },
  { key: 'snare', label: 'Snare', color: '#A78BFA' },
  { key: 'clap', label: 'Clap', color: '#E879F9' },
  { key: 'closedHat', label: 'Closed Hat', color: '#C084FC' },
  { key: 'openHat', label: 'Open Hat', color: '#DDD6FE' },
  { key: 'rim', label: 'Rimshot', color: '#FDA4AF' },
  { key: 'tom', label: 'Low Tom', color: '#8B5CF6' },
  { key: 'perc', label: 'Synth Perc', color: '#F9A8D4' },
];

function createNoiseBuffer(ctx: BaseAudioContext, durationSec: number): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let seed = 918273;
  for (let i = 0; i < len; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    data[i] = (seed / 0xffffffff) * 2 - 1;
  }
  return buf;
}

export function triggerDrumVoice(
  ctx: BaseAudioContext,
  destination: AudioNode,
  lane: DrumLaneKey,
  time: number,
  velocity: number
): void {
  const vel = Math.max(0.05, Math.min(1.2, velocity));

  if (lane === 'kick') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(155, time);
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.085);
    osc.frequency.exponentialRampToValueAtTime(32, time + 0.28);
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(0.95 * vel, time + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.34);
    osc.connect(gain).connect(destination);
    osc.start(time);
    osc.stop(time + 0.36);
    return;
  }

  if (lane === 'snare') {
    // Noise snap
    const noise = ctx.createBufferSource();
    noise.buffer = createNoiseBuffer(ctx, 0.22);
    const bp = ctx.createBiquadFilter();
    bp.type = 'highpass';
    bp.frequency.setValueAtTime(1200, time);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.65 * vel, time);
    nGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.19);
    noise.connect(bp).connect(nGain).connect(destination);
    noise.start(time);
    noise.stop(time + 0.2);

    // Body tone
    const osc = ctx.createOscillator();
    const oGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210, time);
    osc.frequency.exponentialRampToValueAtTime(125, time + 0.09);
    oGain.gain.setValueAtTime(0.48 * vel, time);
    oGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.13);
    osc.connect(oGain).connect(destination);
    osc.start(time);
    osc.stop(time + 0.14);
    return;
  }

  if (lane === 'clap') {
    const noise = ctx.createBufferSource();
    noise.buffer = createNoiseBuffer(ctx, 0.25);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1550, time);
    bp.Q.setValueAtTime(1.4, time);
    const gain = ctx.createGain();
    // Classic multi-burst clap envelope
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(0.7 * vel, time + 0.002);
    gain.gain.linearRampToValueAtTime(0.15 * vel, time + 0.011);
    gain.gain.linearRampToValueAtTime(0.75 * vel, time + 0.014);
    gain.gain.linearRampToValueAtTime(0.15 * vel, time + 0.024);
    gain.gain.linearRampToValueAtTime(0.72 * vel, time + 0.028);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.21);
    noise.connect(bp).connect(gain).connect(destination);
    noise.start(time);
    noise.stop(time + 0.23);
    return;
  }

  if (lane === 'closedHat' || lane === 'openHat') {
    const dur = lane === 'openHat' ? 0.36 : 0.065;
    const noise = ctx.createBufferSource();
    noise.buffer = createNoiseBuffer(ctx, dur + 0.02);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(lane === 'openHat' ? 6800 : 7800, time);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.42 * vel, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    noise.connect(hp).connect(gain).connect(destination);
    noise.start(time);
    noise.stop(time + dur + 0.01);
    return;
  }

  if (lane === 'rim') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(840, time);
    osc.frequency.exponentialRampToValueAtTime(420, time + 0.025);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1800, time);
    gain.gain.setValueAtTime(0.45 * vel, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);
    osc.connect(bp).connect(gain).connect(destination);
    osc.start(time);
    osc.stop(time + 0.05);
    return;
  }

  if (lane === 'tom') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(165, time);
    osc.frequency.exponentialRampToValueAtTime(78, time + 0.2);
    gain.gain.setValueAtTime(0.75 * vel, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.26);
    osc.connect(gain).connect(destination);
    osc.start(time);
    osc.stop(time + 0.28);
    return;
  }

  // perc
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(620, time);
  osc.frequency.exponentialRampToValueAtTime(290, time + 0.08);
  gain.gain.setValueAtTime(0.46 * vel, time);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.11);
  osc.connect(gain).connect(destination);
  osc.start(time);
  osc.stop(time + 0.12);
}

export async function renderDrumPatternToBuffer(
  pattern: DrumPattern,
  bpm: number,
  bars = 2,
  sampleRate = 44100
): Promise<AudioBuffer> {
  const stepSec = 60 / Math.max(40, bpm) / 4; // 16th note
  const totalSteps = pattern.steps * bars;
  const durationSec = totalSteps * stepSec + 0.5;
  const offline = new OfflineAudioContext(2, Math.ceil(durationSec * sampleRate), sampleRate);

  for (let bar = 0; bar < bars; bar++) {
    for (let step = 0; step < pattern.steps; step++) {
      const globalStep = bar * pattern.steps + step;
      const swingOffset = step % 2 === 1 ? pattern.swing * stepSec : 0;
      const time = globalStep * stepSec + swingOffset;

      for (const lane of DRUM_LANES) {
        const stepVel = pattern.lanes[lane.key]?.[step] ?? 0;
        if (stepVel > 0) {
          const laneVol = pattern.volumes[lane.key] ?? 0.8;
          triggerDrumVoice(offline, offline.destination, lane.key, time, stepVel * laneVol);
        }
      }
    }
  }

  return offline.startRendering();
}

export const BEAT_PATTERN_SCHEMA_VERSION = 2;

const ALL_DRUM_LANES: DrumLaneKey[] = [
  'kick',
  'snare',
  'closedHat',
  'openHat',
  'clap',
  'rim',
  'tom',
  'perc',
];

/**
 * Wraps a DrumPattern in a versioned BeatPatternEnvelope for persistence and migration.
 */
export function wrapBeatPatternEnvelope(pattern: DrumPattern): BeatPatternEnvelope {
  return {
    schemaVersion: BEAT_PATTERN_SCHEMA_VERSION,
    pattern,
    stepMeta: {},
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Migrates legacy unversioned DrumPattern payloads or v1 envelopes to current v2 schema.
 */
export function migrateBeatPatternEnvelope(raw: unknown): BeatPatternEnvelope {
  const isWrapped =
    Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw) && 'pattern' in (raw as Record<string, unknown>);
  const rawObj = (raw ?? {}) as Record<string, unknown>;
  const patObj = (isWrapped ? rawObj.pattern : rawObj) as Partial<DrumPattern>;
  const steps = Math.max(8, Math.min(64, Math.floor(Number(patObj.steps) || 16)));
  const swing = Math.max(0, Math.min(0.65, Number.isFinite(patObj.swing) ? Number(patObj.swing) : 0.08));

  const lanes = {} as Record<DrumLaneKey, number[]>;
  const volumes = {} as Record<DrumLaneKey, number>;
  for (const lane of ALL_DRUM_LANES) {
    const srcArr = Array.isArray(patObj.lanes?.[lane]) ? patObj.lanes![lane] : [];
    const normalized = new Array<number>(steps).fill(0);
    for (let i = 0; i < Math.min(steps, srcArr.length); i++) {
      const v = Number(srcArr[i]);
      normalized[i] = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
    }
    lanes[lane] = normalized;
    const vol = Number(patObj.volumes?.[lane]);
    volumes[lane] = Number.isFinite(vol) ? Math.max(0, Math.min(1.5, vol)) : 0.8;
  }

  return {
    schemaVersion: BEAT_PATTERN_SCHEMA_VERSION,
    pattern: {
      id: typeof patObj.id === 'string' && patObj.id.trim() ? patObj.id : 'pat-migrated',
      name: typeof patObj.name === 'string' && patObj.name.trim() ? patObj.name : 'Migrated Pattern',
      steps,
      swing,
      lanes,
      volumes,
    },
    stepMeta:
      isWrapped && rawObj.stepMeta && typeof rawObj.stepMeta === 'object'
        ? (rawObj.stepMeta as BeatPatternEnvelope['stepMeta'])
        : {},
    updatedAt: typeof rawObj.updatedAt === 'string' ? rawObj.updatedAt : new Date().toISOString(),
  };
}

/**
 * Validates a BeatPatternEnvelope structurally against supported step lengths and lanes.
 */
export function validateBeatPatternSchema(envelope: BeatPatternEnvelope): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (envelope.schemaVersion > BEAT_PATTERN_SCHEMA_VERSION || envelope.schemaVersion < 1) {
    errors.push(`Unsupported beat pattern schemaVersion: ${envelope.schemaVersion}`);
  }
  if (!envelope.pattern || typeof envelope.pattern.steps !== 'number' || envelope.pattern.steps < 8) {
    errors.push('Pattern steps must be >= 8.');
  }
  for (const lane of ALL_DRUM_LANES) {
    const arr = envelope.pattern?.lanes?.[lane];
    if (!Array.isArray(arr) || arr.length !== envelope.pattern.steps) {
      errors.push(`Lane "${lane}" length does not match pattern steps (${envelope.pattern?.steps}).`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Serializes a DrumPattern inside a versioned BeatPatternEnvelope JSON string.
 */
export function serializeBeatPattern(pattern: DrumPattern): string {
  return JSON.stringify(wrapBeatPatternEnvelope(pattern), null, 2);
}

/**
 * Loads and migrates a serialized JSON beat pattern string cleanly.
 */
export function deserializeBeatPattern(rawJson: string): {
  valid: boolean;
  envelope: BeatPatternEnvelope | null;
  errors: string[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return { valid: false, envelope: null, errors: [`Invalid pattern JSON: ${(err as Error).message}`] };
  }
  const migrated = migrateBeatPatternEnvelope(parsed);
  const check = validateBeatPatternSchema(migrated);
  return { valid: check.valid, envelope: check.valid ? migrated : null, errors: check.errors };
}

/**
 * Deep-clones a DrumPattern under a new id and unique copy name without aliasing arrays.
 */
export function duplicateBeatPattern(
  source: DrumPattern,
  newId: string,
  newName?: string
): DrumPattern {
  const lanes = {} as Record<DrumLaneKey, number[]>;
  for (const lane of ALL_DRUM_LANES) {
    lanes[lane] = [...(source.lanes[lane] ?? new Array<number>(source.steps).fill(0))];
  }
  return {
    id: newId,
    name: newName?.trim() || `${source.name} (Copy)`,
    steps: source.steps,
    swing: source.swing,
    lanes,
    volumes: { ...source.volumes },
  };
}

/**
 * Evaluates deterministic per-step trigger probability in [0, 1] using a hashed LCG roll.
 */
export function evaluateStepProbability(
  probability: number,
  stepIndex: number,
  barIndex: number = 0,
  seed: number = 4242
): boolean {
  const p = Number.isFinite(probability) ? Math.max(0, Math.min(1, probability)) : 1;
  if (p <= 0) return false;
  if (p >= 1) return true;
  let hash = ((seed ^ (stepIndex * 73856093) ^ (barIndex * 19349663)) >>> 0) || 1;
  hash = (hash * 1664525 + 1013904223) >>> 0;
  const roll = hash / 0xffffffff;
  return roll < p;
}

/**
 * Expands a single step trigger into evenly spaced sub-step ratchet hits
 * with optional velocity taper across subdivisions.
 */
export function expandStepRatchetTriggers(
  stepStartSec: number,
  stepDurationSec: number,
  baseVelocity: number,
  meta?: Partial<DrumStepMetadata>,
  taper: number = 0.85
): RatchetTriggerEvent[] {
  const ratchets = Math.max(1, Math.min(8, Math.floor(meta?.ratchets ?? 1)));
  const safeDur = Math.max(0.01, stepDurationSec);
  const subDur = safeDur / ratchets;
  const out: RatchetTriggerEvent[] = [];

  for (let i = 0; i < ratchets; i++) {
    const vel = Math.max(0.02, Math.min(1.2, baseVelocity * Math.pow(taper, i)));
    out.push({
      timeSec: Math.round((stepStartSec + i * subDur) * 1_000_000) / 1_000_000,
      velocity: Math.round(vel * 10000) / 10000,
      subIndex: i,
    });
  }
  return out;
}

/**
 * Computes step start time in seconds with odd-subdivision swing delay applied.
 */
export function computeSwingStepTimeSec(
  globalStep: number,
  localStep: number,
  stepSec: number,
  swing: number
): number {
  const safeSwing = Math.max(0, Math.min(0.65, Number.isFinite(swing) ? swing : 0));
  const offset = localStep % 2 === 1 ? safeSwing * stepSec : 0;
  return Math.max(0, globalStep * stepSec + offset);
}

/**
 * Schedules chronological drum trigger events across multiple bars with deterministic
 * swing timing, seeded micro-timing humanization, velocity variance, probabilities, and ratchets.
 */
export function scheduleDrumPatternEvents(
  pattern: DrumPattern,
  bpm: number,
  bars: number = 1,
  humanize: DrumHumanizeConfig = { timingJitterMs: 0, velocityVariance: 0 },
  stepMeta: Partial<Record<DrumLaneKey, Record<number, DrumStepMetadata>>> = {},
  seed: number = 2026
): ScheduledDrumTriggerEvent[] {
  const safeBpm = Math.max(40, Math.min(260, Number.isFinite(bpm) ? bpm : 120));
  const stepSec = 60 / safeBpm / 4;
  const swing = humanize.swingOverride ?? pattern.swing;
  const jitterSec = Math.max(0, Math.min(0.035, (humanize.timingJitterMs || 0) / 1000));
  const velVar = Math.max(0, Math.min(0.4, humanize.velocityVariance || 0));

  let state = seed >>> 0 || 1;
  const nextUnit = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };

  const events: ScheduledDrumTriggerEvent[] = [];
  for (let bar = 0; bar < Math.max(1, Math.floor(bars)); bar++) {
    for (let step = 0; step < pattern.steps; step++) {
      const globalStep = bar * pattern.steps + step;
      const baseTime = computeSwingStepTimeSec(globalStep, step, stepSec, swing);

      for (const lane of DRUM_LANES) {
        const rawVel = pattern.lanes[lane.key]?.[step] ?? 0;
        if (rawVel <= 0) continue;

        const meta = stepMeta[lane.key]?.[step];
        if (meta && !evaluateStepProbability(meta.probability, step, bar, seed + step)) {
          continue;
        }

        const laneVol = pattern.volumes[lane.key] ?? 0.8;
        const deltaT = jitterSec > 0 ? nextUnit() * jitterSec : 0;
        const deltaV = velVar > 0 ? nextUnit() * velVar : 0;
        const triggerTime = Math.max(0, baseTime + deltaT);
        const triggerVel = Math.max(0.02, Math.min(1.2, rawVel * laneVol + deltaV));

        const hits = expandStepRatchetTriggers(triggerTime, stepSec, triggerVel, meta);
        for (const hit of hits) {
          events.push({
            lane: lane.key,
            bar,
            step,
            timeSec: hit.timeSec,
            velocity: hit.velocity,
          });
        }
      }
    }
  }

  return events.sort((a, b) => a.timeSec - b.timeSec);
}

const DEFAULT_MIDI_NOTES: Record<DrumLaneKey, number> = {
  kick: 36,
  snare: 38,
  closedHat: 42,
  openHat: 46,
  clap: 39,
  rim: 37,
  tom: 45,
  perc: 60,
};

/**
 * Builds the factory DrumKitPreset mapping standard GM drum notes and hi-hat choke group.
 */
export function createDefaultDrumKit(
  id: string = 'kit-soundforge-analog',
  name: string = 'SoundForge Analog 808'
): DrumKitPreset {
  const pads = {} as Record<DrumLaneKey, DrumKitPadMapping>;
  for (const lane of DRUM_LANES) {
    pads[lane.key] = {
      lane: lane.key,
      label: lane.label,
      midiNote: DEFAULT_MIDI_NOTES[lane.key],
      sourceKind: 'synth',
      sampleUrl: null,
      gainDb: 0,
      pitchSemitones: 0,
      chokeGroup: lane.key === 'closedHat' || lane.key === 'openHat' ? 'hihat-choke' : null,
    };
  }
  return { id, name, pads };
}

/**
 * Remaps a single pad's sample assignment, gain, tuning, MIDI note, or choke group safely.
 */
export function remapDrumKitLaneSample(
  kit: DrumKitPreset,
  lane: DrumLaneKey,
  patch: Partial<Omit<DrumKitPadMapping, 'lane'>>
): DrumKitPreset {
  const cur = kit.pads[lane];
  const gainDb =
    typeof patch.gainDb === 'number' && Number.isFinite(patch.gainDb)
      ? Math.max(-24, Math.min(12, patch.gainDb))
      : cur.gainDb;
  const pitchSemitones =
    typeof patch.pitchSemitones === 'number' && Number.isFinite(patch.pitchSemitones)
      ? Math.max(-24, Math.min(24, patch.pitchSemitones))
      : cur.pitchSemitones;
  const midiNote =
    typeof patch.midiNote === 'number' && Number.isFinite(patch.midiNote)
      ? Math.max(0, Math.min(127, Math.round(patch.midiNote)))
      : cur.midiNote;

  return {
    ...kit,
    pads: {
      ...kit.pads,
      [lane]: {
        ...cur,
        ...patch,
        gainDb,
        pitchSemitones,
        midiNote,
      },
    },
  };
}

/**
 * Returns lanes that must be cut off immediately when triggeredLane shares an active chokeGroup.
 */
export function resolveChokeGroupCutLanes(
  kit: DrumKitPreset,
  triggeredLane: DrumLaneKey
): DrumLaneKey[] {
  const choke = kit.pads[triggeredLane]?.chokeGroup;
  if (!choke) return [];
  return ALL_DRUM_LANES.filter(
    (lane) => lane !== triggeredLane && kit.pads[lane]?.chokeGroup === choke
  );
}

/**
 * Validates drum kit pad assignments (missing sample URLs for sample pads & MIDI note collisions).
 */
export function validateDrumKitMapping(kit: DrumKitPreset): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const seenNotes = new Map<number, DrumLaneKey>();

  for (const lane of ALL_DRUM_LANES) {
    const pad = kit.pads[lane];
    if (!pad) {
      errors.push(`Missing pad mapping for "${lane}".`);
      continue;
    }
    if (pad.sourceKind === 'sample' && (!pad.sampleUrl || !pad.sampleUrl.trim())) {
      errors.push(`Pad "${lane}" uses sample mode without a sampleUrl.`);
    }
    const existing = seenNotes.get(pad.midiNote);
    if (existing) {
      errors.push(`MIDI note ${pad.midiNote} collision between "${existing}" and "${lane}".`);
    } else {
      seenNotes.set(pad.midiNote, lane);
    }
  }
  return { valid: errors.length === 0, errors };
}
