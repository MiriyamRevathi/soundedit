import {
  createDefaultSynth,
  type InstrumentPerformanceMetrics,
  type MidiControlEvent,
  type MidiControllerSnapshot,
  type MidiExpressionLane,
  type MidiNote,
  type MidiNoteValidationResult,
  type MidiPitchBendEvent,
  type PianoRollQuantizeConfig,
  type PianoRollSnapDivision,
  type SmfParseResult,
  type SynthModMatrixSlot,
  type SynthModulatedTargets,
  type SynthPresetPayload,
  type SynthPresetValidationResult,
  type SynthSettings,
  type VoiceAllocationEntry,
  type VoiceStealingPolicy,
} from '../types/daw';

export function midiNoteToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiNoteToName(midi: number): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const octave = Math.floor(midi / 12) - 1;
  return `${names[midi % 12]}${octave}`;
}

interface ActiveVoice {
  osc1: OscillatorNode;
  osc2: OscillatorNode;
  subOsc: OscillatorNode;
  ampGain: GainNode;
  filter: BiquadFilterNode;
}

export class SynthEngine {
  private activeVoices = new Map<number, ActiveVoice>();

  triggerVoice(
    ctx: BaseAudioContext,
    destination: AudioNode,
    midiPitch: number,
    settings: SynthSettings,
    startTime: number,
    durationSec: number | null,
    velocity = 0.85
  ): ActiveVoice {
    const freq = midiNoteToFreq(midiPitch + settings.octave * 12);
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const subOsc = ctx.createOscillator();

    osc1.type = settings.waveform;
    osc2.type = settings.waveform;
    subOsc.type = settings.subWaveform;

    osc1.frequency.setValueAtTime(freq, startTime);
    osc2.frequency.setValueAtTime(freq, startTime);
    osc2.detune.setValueAtTime(settings.detune, startTime);
    osc1.detune.setValueAtTime(-settings.detune * 0.5, startTime);
    subOsc.frequency.setValueAtTime(freq * 0.5, startTime);

    const osc1Gain = ctx.createGain();
    const osc2Gain = ctx.createGain();
    const subGain = ctx.createGain();
    osc1Gain.gain.value = 0.52;
    osc2Gain.gain.value = 0.38;
    subGain.gain.value = settings.subMix * 0.5;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const baseCutoff = Math.max(80, Math.min(18000, settings.cutoff));
    filter.frequency.setValueAtTime(Math.min(18000, baseCutoff * (1.2 + velocity * 0.7)), startTime);
    filter.frequency.exponentialRampToValueAtTime(baseCutoff, startTime + Math.max(0.02, settings.decay));
    filter.Q.setValueAtTime(settings.resonance, startTime);

    const ampGain = ctx.createGain();
    const peakGain = Math.max(0.02, settings.gain * velocity * 0.45);
    const attack = Math.max(0.003, settings.attack);
    const decay = Math.max(0.01, settings.decay);
    const sustainLevel = Math.max(0.001, peakGain * settings.sustain);

    ampGain.gain.setValueAtTime(0.0001, startTime);
    ampGain.gain.linearRampToValueAtTime(peakGain, startTime + attack);
    ampGain.gain.exponentialRampToValueAtTime(sustainLevel, startTime + attack + decay);

    osc1.connect(osc1Gain).connect(filter);
    osc2.connect(osc2Gain).connect(filter);
    subOsc.connect(subGain).connect(filter);
    filter.connect(ampGain).connect(destination);

    osc1.start(startTime);
    osc2.start(startTime);
    subOsc.start(startTime);

    if (durationSec !== null) {
      const releaseStart = startTime + Math.max(0.02, durationSec);
      const releaseEnd = releaseStart + Math.max(0.02, settings.release);
      ampGain.gain.setValueAtTime(sustainLevel, releaseStart);
      ampGain.gain.exponentialRampToValueAtTime(0.0001, releaseEnd);
      osc1.stop(releaseEnd + 0.02);
      osc2.stop(releaseEnd + 0.02);
      subOsc.stop(releaseEnd + 0.02);
    }

    return { osc1, osc2, subOsc, ampGain, filter };
  }

  noteOn(ctx: AudioContext, destination: AudioNode, midiPitch: number, settings: SynthSettings, velocity = 0.85): void {
    this.noteOff(ctx, midiPitch, settings.release * 0.3);
    const voice = this.triggerVoice(ctx, destination, midiPitch, settings, ctx.currentTime, null, velocity);
    this.activeVoices.set(midiPitch, voice);
  }

  noteOff(ctx: AudioContext, midiPitch: number, releaseSec: number): void {
    const voice = this.activeVoices.get(midiPitch);
    if (!voice) return;
    this.activeVoices.delete(midiPitch);
    const now = ctx.currentTime;
    const rel = Math.max(0.02, releaseSec);
    try {
      voice.ampGain.gain.cancelScheduledValues(now);
      voice.ampGain.gain.setValueAtTime(Math.max(0.0001, voice.ampGain.gain.value), now);
      voice.ampGain.gain.exponentialRampToValueAtTime(0.0001, now + rel);
      voice.osc1.stop(now + rel + 0.02);
      voice.osc2.stop(now + rel + 0.02);
      voice.subOsc.stop(now + rel + 0.02);
    } catch {
      // Already stopped
    }
  }

  stopAll(ctx: AudioContext): void {
    for (const pitch of Array.from(this.activeVoices.keys())) {
      this.noteOff(ctx, pitch, 0.04);
    }
  }

  /**
   * Renders a MIDI pattern through the synthesizer into a stereo AudioBuffer
   * so it can be bounced directly onto the multitrack timeline or exported.
   */
  async renderMidiToBuffer(
    notes: MidiNote[],
    settings: SynthSettings,
    bpm: number,
    sampleRate = 44100
  ): Promise<AudioBuffer> {
    const secPerBeat = 60 / Math.max(40, bpm);
    const maxBeat = notes.reduce((acc, n) => Math.max(acc, n.startBeat + n.durationBeats), 8);
    const totalSec = Math.max(2, maxBeat * secPerBeat + settings.release + 0.25);
    const offline = new OfflineAudioContext(2, Math.ceil(totalSec * sampleRate), sampleRate);

    for (const note of notes) {
      const start = note.startBeat * secPerBeat;
      const dur = Math.max(0.05, note.durationBeats * secPerBeat);
      this.triggerVoice(offline, offline.destination, note.pitch, settings, start, dur, note.velocity);
    }

    return offline.startRendering();
  }
}

export const synthEngine = new SynthEngine();

export function clampMidiPitch(pitch: number): number {
  if (!Number.isFinite(pitch)) return 60;
  return Math.max(0, Math.min(127, Math.round(pitch)));
}

export function clampMidiVelocity(velocity: number): number {
  if (!Number.isFinite(velocity)) return 0.8;
  return Math.max(0.01, Math.min(1, velocity));
}

/**
 * Validates and normalizes a MIDI note's pitch (0..127), velocity (0..1],
 * startBeat (>= 0), and positive durationBeats.
 */
export function validateMidiNote(note: MidiNote): MidiNoteValidationResult {
  const warnings: string[] = [];
  const pitch = clampMidiPitch(note.pitch);
  if (pitch !== note.pitch) warnings.push(`Pitch ${note.pitch} normalized to ${pitch}.`);

  const velocity = clampMidiVelocity(note.velocity);
  if (Math.abs(velocity - note.velocity) > 1e-6) {
    warnings.push(`Velocity ${note.velocity} clamped to ${velocity}.`);
  }

  const startBeat = Number.isFinite(note.startBeat) && note.startBeat >= 0 ? note.startBeat : 0;
  if (startBeat !== note.startBeat) warnings.push('Negative startBeat clamped to 0.');

  const durationBeats =
    Number.isFinite(note.durationBeats) && note.durationBeats >= 0.015625
      ? note.durationBeats
      : 0.25;
  if (durationBeats !== note.durationBeats) {
    warnings.push('Too-short or invalid durationBeats normalized to 0.25.');
  }

  return {
    valid: warnings.length === 0,
    sanitized: {
      ...note,
      pitch,
      velocity,
      startBeat,
      durationBeats,
    },
    warnings,
  };
}

/**
 * Validates and clamps a MIDI Control Change (CC) event cleanly.
 */
export function normalizeMidiControlEvent(ev: MidiControlEvent): MidiControlEvent {
  return {
    ...ev,
    ccNumber: Math.max(0, Math.min(127, Math.round(Number.isFinite(ev.ccNumber) ? ev.ccNumber : 1))),
    value: Math.max(0, Math.min(127, Math.round(Number.isFinite(ev.value) ? ev.value : 0))),
    beat: Number.isFinite(ev.beat) && ev.beat >= 0 ? ev.beat : 0,
    channel: Math.max(0, Math.min(15, Math.round(Number.isFinite(ev.channel) ? ev.channel : 0))),
  };
}

/**
 * Normalizes a pitch bend event and converts 14-bit signed bend into semitone offset.
 */
export function computePitchBendSemitones(
  ev: MidiPitchBendEvent,
  bendRangeSemitones: number = 2
): number {
  const clampedVal = Math.max(-8192, Math.min(8191, Number.isFinite(ev.value) ? ev.value : 0));
  const scale = clampedVal >= 0 ? clampedVal / 8191 : clampedVal / 8192;
  return Math.round(scale * bendRangeSemitones * 10000) / 10000;
}

/**
 * Sorts MIDI notes chronologically and removes exact same-pitch/same-beat duplicates.
 */
export function normalizeMidiSequence(notes: MidiNote[]): MidiNote[] {
  const seen = new Set<string>();
  const out: MidiNote[] = [];
  const sorted = notes
    .map((n) => validateMidiNote(n).sanitized)
    .sort((a, b) => a.startBeat - b.startBeat || a.pitch - b.pitch);

  for (const n of sorted) {
    const key = `${n.pitch}:${Math.round(n.startBeat * 1000)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

function writeVlq(val: number): number[] {
  let v = Math.max(0, Math.floor(val));
  const bytes = [v & 0x7f];
  while ((v >>= 7) > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
  }
  return bytes;
}

function readVlq(bytes: Uint8Array, offset: number): { value: number; nextOffset: number } {
  let value = 0;
  let pos = offset;
  while (pos < bytes.length) {
    const b = bytes[pos++];
    value = (value << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) break;
  }
  return { value, nextOffset: pos };
}

/**
 * Encodes MidiNote[] and tempo into a binary Standard MIDI File (SMF Format 0).
 */
export function exportMidiNotesToSmfBytes(
  notes: MidiNote[],
  bpm: number = 120,
  ppqn: number = 480
): Uint8Array {
  const safePpqn = Math.max(24, Math.min(960, Math.round(ppqn)));
  const safeBpm = Math.max(20, Math.min(300, Number.isFinite(bpm) ? bpm : 120));
  const usPerBeat = Math.round(60_000_000 / safeBpm);

  interface RawEvent {
    tick: number;
    order: number;
    data: number[];
  }
  const events: RawEvent[] = [
    {
      tick: 0,
      order: 0,
      data: [0xff, 0x51, 0x03, (usPerBeat >> 16) & 0xff, (usPerBeat >> 8) & 0xff, usPerBeat & 0xff],
    },
  ];

  for (const rawNote of normalizeMidiSequence(notes)) {
    const startTick = Math.round(rawNote.startBeat * safePpqn);
    const durTicks = Math.max(1, Math.round(rawNote.durationBeats * safePpqn));
    const velByte = Math.max(1, Math.min(127, Math.round(rawNote.velocity * 127)));
    events.push({ tick: startTick, order: 2, data: [0x90, rawNote.pitch, velByte] });
    events.push({ tick: startTick + durTicks, order: 1, data: [0x80, rawNote.pitch, 0x40] });
  }

  events.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const trackBytes: number[] = [];
  let prevTick = 0;
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - prevTick);
    prevTick = ev.tick;
    trackBytes.push(...writeVlq(delta), ...ev.data);
  }
  // End-of-Track Meta Event
  trackBytes.push(0x00, 0xff, 0x2f, 0x00);

  const out = new Uint8Array(14 + 8 + trackBytes.length);
  const view = new DataView(out.buffer);
  // MThd header (14 bytes)
  out.set([0x4d, 0x54, 0x68, 0x64], 0);
  view.setUint32(4, 6);
  view.setUint16(8, 0); // Format 0
  view.setUint16(10, 1); // 1 track
  view.setUint16(12, safePpqn);
  // MTrk header (8 bytes)
  out.set([0x4d, 0x54, 0x72, 0x6b], 14);
  view.setUint32(18, trackBytes.length);
  out.set(trackBytes, 22);
  return out;
}

/**
 * Decodes a binary Standard MIDI File (SMF Format 0 or 1) into MidiNote[] events and BPM.
 */
export function parseSmfBytesToMidiNotes(bytes: Uint8Array): SmfParseResult {
  if (bytes.length < 22) {
    throw new Error('Invalid SMF payload: too short.');
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'MThd') {
    throw new Error(`Invalid SMF header magic: expected MThd, got ${magic}.`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint32(4);
  const format = view.getUint16(8);
  const numTracks = view.getUint16(10);
  const ppqn = view.getUint16(12) || 480;

  let offset = 8 + headerLen;
  let bpm = 120;
  const notes: MidiNote[] = [];
  let noteSeq = 0;

  for (let trk = 0; trk < numTracks && offset + 8 <= bytes.length; trk++) {
    const trkMagic = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3]
    );
    const trkLen = view.getUint32(offset + 4);
    offset += 8;
    const trkEnd = Math.min(bytes.length, offset + trkLen);
    if (trkMagic !== 'MTrk') {
      offset = trkEnd;
      continue;
    }

    let absTick = 0;
    let runningStatus = 0;
    const active = new Map<number, { startTick: number; velocity: number }[]>();

    while (offset < trkEnd) {
      const vlq = readVlq(bytes, offset);
      absTick += vlq.value;
      offset = vlq.nextOffset;
      if (offset >= trkEnd) break;

      let status = bytes[offset];
      if (status < 0x80) {
        status = runningStatus;
      } else {
        offset++;
        if (status < 0xf0) runningStatus = status;
      }

      if (status === 0xff) {
        const metaType = bytes[offset++];
        const lenInfo = readVlq(bytes, offset);
        offset = lenInfo.nextOffset;
        if (metaType === 0x51 && lenInfo.value === 3 && offset + 3 <= trkEnd) {
          const usPerBeat = (bytes[offset] << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2];
          if (usPerBeat > 0) bpm = Math.round((60_000_000 / usPerBeat) * 100) / 100;
        }
        offset += lenInfo.value;
        if (metaType === 0x2f) break;
      } else if (status === 0xf0 || status === 0xf7) {
        const lenInfo = readVlq(bytes, offset);
        offset = lenInfo.nextOffset + lenInfo.value;
      } else {
        const cmd = status & 0xf0;
        const d1 = bytes[offset++];
        const d2 = cmd === 0xc0 || cmd === 0xd0 ? 0 : bytes[offset++];
        if (cmd === 0x90 && d2 > 0) {
          const list = active.get(d1) ?? [];
          list.push({ startTick: absTick, velocity: Math.round((d2 / 127) * 1000) / 1000 });
          active.set(d1, list);
        } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
          const list = active.get(d1);
          const started = list?.shift();
          if (started) {
            const durTicks = Math.max(1, absTick - started.startTick);
            notes.push({
              id: `smf-n-${++noteSeq}`,
              pitch: d1,
              startBeat: started.startTick / ppqn,
              durationBeats: durTicks / ppqn,
              velocity: started.velocity,
            });
          }
        }
      }
    }
    offset = trkEnd;
  }

  return {
    format,
    ppqn,
    bpm,
    notes: normalizeMidiSequence(notes),
  };
}

/**
 * Converts a musical snap grid label into beat units (quarter note = 1 beat).
 */
export function snapDivisionToBeats(division: PianoRollSnapDivision): number {
  switch (division) {
    case '1/4':
      return 1;
    case '1/8':
      return 0.5;
    case '1/8T':
      return 1 / 3;
    case '1/16':
      return 0.25;
    case '1/16T':
      return 1 / 6;
    case '1/32':
      return 0.125;
    default:
      return 0.25;
  }
}

/**
 * Quantizes a single beat offset toward the selected grid division with configurable
 * strength and swing offset on odd grid indices.
 */
export function quantizeBeatPosition(beat: number, config: PianoRollQuantizeConfig): number {
  const safeBeat = Math.max(0, Number.isFinite(beat) ? beat : 0);
  const grid = snapDivisionToBeats(config.division);
  const strength = Math.max(0, Math.min(1, Number.isFinite(config.strength) ? config.strength : 1));
  const swing = Math.max(0, Math.min(0.75, Number.isFinite(config.swing) ? config.swing : 0));

  const gridIdx = Math.round(safeBeat / grid);
  const isOdd = gridIdx % 2 === 1;
  const target = Math.max(0, gridIdx * grid + (isOdd ? swing * grid : 0));
  const quantized = safeBeat + (target - safeBeat) * strength;
  return Math.round(quantized * 1_000_000) / 1_000_000;
}

/**
 * Quantizes MIDI note start times and optionally snaps note durations to grid multiples.
 */
export function quantizeMidiNotes(
  notes: MidiNote[],
  config: PianoRollQuantizeConfig
): MidiNote[] {
  const grid = snapDivisionToBeats(config.division);
  const strength = Math.max(0, Math.min(1, Number.isFinite(config.strength) ? config.strength : 1));

  return notes.map((raw) => {
    const note = validateMidiNote(raw).sanitized;
    const startBeat = quantizeBeatPosition(note.startBeat, config);
    let durationBeats = note.durationBeats;
    if (config.quantizeDuration) {
      const snappedDur = Math.max(grid, Math.round(note.durationBeats / grid) * grid);
      durationBeats = note.durationBeats + (snappedDur - note.durationBeats) * strength;
      durationBeats = Math.round(durationBeats * 1_000_000) / 1_000_000;
    }
    return { ...note, startBeat, durationBeats };
  });
}

/**
 * Scales and offsets MIDI note velocities cleanly inside [0.01, 1.0].
 */
export function scaleNoteVelocities(
  notes: MidiNote[],
  scale: number = 1,
  offset: number = 0
): MidiNote[] {
  return notes.map((n) => ({
    ...n,
    velocity: Math.round(clampMidiVelocity(n.velocity * scale + offset) * 10000) / 10000,
  }));
}

/**
 * Applies a linear crescendo/decrescendo velocity ramp across a beat window.
 */
export function applyVelocityRamp(
  notes: MidiNote[],
  startBeat: number,
  endBeat: number,
  fromVel: number,
  toVel: number
): MidiNote[] {
  const span = Math.max(1e-6, endBeat - startBeat);
  return notes.map((n) => {
    if (n.startBeat < startBeat || n.startBeat > endBeat) return n;
    const t = Math.max(0, Math.min(1, (n.startBeat - startBeat) / span));
    const v = clampMidiVelocity(fromVel + (toVel - fromVel) * t);
    return { ...n, velocity: Math.round(v * 10000) / 10000 };
  });
}

/**
 * Deterministically humanizes MIDI note velocities using a seeded PRNG.
 */
export function humanizeNoteVelocities(
  notes: MidiNote[],
  amount: number = 0.08,
  seed: number = 1337
): MidiNote[] {
  let state = seed >>> 0;
  const clampedAmount = Math.max(0, Math.min(0.5, amount));
  return notes.map((n) => {
    state = (state * 1664525 + 1013904223) >>> 0;
    const unit = (state / 0xffffffff) * 2 - 1;
    const vel = clampMidiVelocity(n.velocity + unit * clampedAmount);
    return { ...n, velocity: Math.round(vel * 10000) / 10000 };
  });
}

/**
 * Evaluates piecewise linear MIDI expression curve values in [0, 1] at a given beat.
 */
export function evaluateMidiExpressionAtBeat(
  lane: MidiExpressionLane,
  beat: number,
  fallbackValue: number = 0.5
): number {
  const clamp01 = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : fallbackValue));
  if (!lane.enabled || lane.points.length === 0) return clamp01(fallbackValue);

  const sorted = [...lane.points].sort((a, b) => a.beat - b.beat);
  const safeBeat = Math.max(0, Number.isFinite(beat) ? beat : 0);
  if (safeBeat <= sorted[0].beat) return clamp01(sorted[0].value);
  const last = sorted[sorted.length - 1];
  if (safeBeat >= last.beat) return clamp01(last.value);

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (safeBeat >= a.beat && safeBeat <= b.beat) {
      const span = b.beat - a.beat;
      if (span <= 0) return clamp01(b.value);
      const t = (safeBeat - a.beat) / span;
      return Math.round(clamp01(a.value + (b.value - a.value) * t) * 10000) / 10000;
    }
  }
  return clamp01(fallbackValue);
}

/**
 * Tracks live MIDI continuous controller state including CC64 Sustain Pedal,
 * CC1 Modulation Wheel, and CC7 Volume, computing held notes and vibrato offsets.
 */
export class MidiControllerTracker {
  private sustainDown = false;
  private modWheelNormalized = 0;
  private channelVolumeNormalized = 1;
  private heldKeys = new Set<number>();
  private sustainedNotes = new Set<number>();

  noteOn(pitch: number): void {
    const p = clampMidiPitch(pitch);
    this.heldKeys.add(p);
    this.sustainedNotes.delete(p);
  }

  /**
   * Returns pitches that should trigger immediate release (empty when sustain pedal holds note).
   */
  noteOff(pitch: number): number[] {
    const p = clampMidiPitch(pitch);
    this.heldKeys.delete(p);
    if (this.sustainDown) {
      this.sustainedNotes.add(p);
      return [];
    }
    return [p];
  }

  applyControlChange(ccNumber: number, rawValue: number): number[] {
    const val = Math.max(0, Math.min(127, Math.round(Number.isFinite(rawValue) ? rawValue : 0)));
    if (ccNumber === 1) {
      this.modWheelNormalized = Math.round((val / 127) * 10000) / 10000;
      return [];
    }
    if (ccNumber === 7) {
      this.channelVolumeNormalized = Math.round((val / 127) * 10000) / 10000;
      return [];
    }
    if (ccNumber === 64) {
      const nextDown = val >= 64;
      if (this.sustainDown && !nextDown) {
        this.sustainDown = false;
        const toRelease = Array.from(this.sustainedNotes).filter((p) => !this.heldKeys.has(p));
        this.sustainedNotes.clear();
        return toRelease;
      }
      this.sustainDown = nextDown;
    }
    return [];
  }

  computeModulatedCutoffHz(baseCutoffHz: number, maxOctavesBoost: number = 1.5): number {
    const mult = Math.pow(2, this.modWheelNormalized * maxOctavesBoost);
    return Math.round(Math.max(40, Math.min(20000, baseCutoffHz * mult)) * 100) / 100;
  }

  getSnapshot(): MidiControllerSnapshot {
    return {
      sustainDown: this.sustainDown,
      modWheelNormalized: this.modWheelNormalized,
      channelVolumeNormalized: this.channelVolumeNormalized,
      sustainedPitches: Array.from(this.sustainedNotes).sort((a, b) => a - b),
    };
  }
}

export const SYNTH_PRESET_SCHEMA_VERSION = 1;

const ALLOWED_OSCILLATORS: OscillatorType[] = ['sine', 'square', 'sawtooth', 'triangle'];

/**
 * Sanitizes and clamps a partial SynthSettings patch against safe oscillator/filter/envelope ranges.
 */
export function sanitizeSynthSettings(partial: Partial<SynthSettings>): SynthSettings {
  const defaults = createDefaultSynth();
  const clampNum = (v: unknown, min: number, max: number, fb: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fb;
  const pickWave = (v: unknown, fb: OscillatorType): OscillatorType =>
    typeof v === 'string' && (ALLOWED_OSCILLATORS as string[]).includes(v)
      ? (v as OscillatorType)
      : fb;

  return {
    waveform: pickWave(partial.waveform, defaults.waveform),
    subWaveform: pickWave(partial.subWaveform, defaults.subWaveform),
    subMix: clampNum(partial.subMix, 0, 1, defaults.subMix),
    detune: clampNum(partial.detune, 0, 100, defaults.detune),
    octave: Math.round(clampNum(partial.octave, -3, 3, defaults.octave)),
    cutoff: clampNum(partial.cutoff, 60, 18000, defaults.cutoff),
    resonance: clampNum(partial.resonance, 0.1, 20, defaults.resonance),
    attack: clampNum(partial.attack, 0.002, 5, defaults.attack),
    decay: clampNum(partial.decay, 0.01, 5, defaults.decay),
    sustain: clampNum(partial.sustain, 0, 1, defaults.sustain),
    release: clampNum(partial.release, 0.01, 8, defaults.release),
    gain: clampNum(partial.gain, 0, 1, defaults.gain),
  };
}

export const BUILT_IN_SYNTH_PRESETS: SynthPresetPayload[] = [
  {
    schemaVersion: SYNTH_PRESET_SCHEMA_VERSION,
    id: 'preset-velvet-pad',
    name: 'Velvet Analog Pad',
    category: 'pad',
    author: 'SoundForge',
    settings: createDefaultSynth(),
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    schemaVersion: SYNTH_PRESET_SCHEMA_VERSION,
    id: 'preset-sub-bass',
    name: 'Deep Reese Sub',
    category: 'bass',
    author: 'SoundForge',
    settings: sanitizeSynthSettings({
      waveform: 'sawtooth',
      subWaveform: 'sine',
      subMix: 0.75,
      detune: 18,
      octave: -1,
      cutoff: 780,
      resonance: 3.2,
      attack: 0.012,
      decay: 0.35,
      sustain: 0.8,
      release: 0.28,
    }),
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

/**
 * Serializes a SynthPresetPayload into formatted JSON text with sanitized parameters.
 */
export function serializeSynthPreset(
  name: string,
  settings: SynthSettings,
  category: SynthPresetPayload['category'] = 'lead',
  id?: string
): string {
  const payload: SynthPresetPayload = {
    schemaVersion: SYNTH_PRESET_SCHEMA_VERSION,
    id: id?.trim() || `preset-${Date.now()}`,
    name: name.trim() || 'Untitled Patch',
    category,
    author: 'SoundForge User',
    settings: sanitizeSynthSettings(settings),
    createdAt: new Date().toISOString(),
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Parses and validates a serialized JSON synth preset payload safely.
 */
export function deserializeSynthPreset(rawJson: string): SynthPresetValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return { valid: false, preset: null, errors: [`Invalid JSON: ${(err as Error).message}`] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, preset: null, errors: ['Preset payload must be a JSON object.'] };
  }
  const obj = parsed as Record<string, unknown>;
  if (!obj.settings || typeof obj.settings !== 'object') {
    return { valid: false, preset: null, errors: ['Preset payload is missing a settings object.'] };
  }

  const validCats: SynthPresetPayload['category'][] = ['bass', 'lead', 'pad', 'pluck', 'keys'];
  const cat = validCats.includes(obj.category as SynthPresetPayload['category'])
    ? (obj.category as SynthPresetPayload['category'])
    : 'lead';

  return {
    valid: true,
    preset: {
      schemaVersion:
        typeof obj.schemaVersion === 'number' ? obj.schemaVersion : SYNTH_PRESET_SCHEMA_VERSION,
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id : 'imported-preset',
      name: typeof obj.name === 'string' && obj.name.trim() ? obj.name : 'Imported Patch',
      category: cat,
      author: typeof obj.author === 'string' ? obj.author : 'Unknown',
      settings: sanitizeSynthSettings(obj.settings as Partial<SynthSettings>),
      createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
    },
    errors: [],
  };
}

/**
 * Evaluates a normalized bipolar LFO sample in [-1, 1] at cycle phase01.
 */
export function evaluateLfoWaveSample(
  waveform: 'sine' | 'triangle' | 'square' | 'sawtooth',
  phase01: number
): number {
  const p = ((phase01 % 1) + 1) % 1;
  switch (waveform) {
    case 'sine':
      return Math.sin(2 * Math.PI * p);
    case 'triangle':
      return 1 - 4 * Math.abs(Math.round(p - 0.25) - (p - 0.25));
    case 'square':
      return p < 0.5 ? 1 : -1;
    case 'sawtooth':
      return 2 * p - 1;
    default:
      return 0;
  }
}

/**
 * Applies weighted modulation matrix slots (LFO, envelope, velocity, modWheel)
 * onto oscillator detune/subMix and filter cutoff/resonance within bounded safety limits.
 */
export function computeModulatedSynthTargets(
  settings: SynthSettings,
  inputs: { lfo1?: number; env2?: number; velocity?: number; modWheel?: number },
  slots: SynthModMatrixSlot[]
): SynthModulatedTargets {
  const safe = sanitizeSynthSettings(settings);
  let cutoffOctaves = 0;
  let resonanceDelta = 0;
  let detuneDelta = 0;
  let subMixDelta = 0;

  for (const slot of slots) {
    if (!slot.enabled) continue;
    const amt = Math.max(-1, Math.min(1, Number.isFinite(slot.amount) ? slot.amount : 0));
    const srcRaw = inputs[slot.source] ?? 0;
    const srcVal = Math.max(-1, Math.min(1, Number.isFinite(srcRaw) ? srcRaw : 0));
    const mod = srcVal * amt;

    if (slot.target === 'cutoff') {
      cutoffOctaves += mod * 3; // +/- 3 octaves max per unity slot
    } else if (slot.target === 'resonance') {
      resonanceDelta += mod * 10;
    } else if (slot.target === 'detune') {
      detuneDelta += mod * 50;
    } else if (slot.target === 'subMix') {
      subMixDelta += mod * 0.5;
    }
  }

  return {
    cutoffHz: Math.round(Math.max(60, Math.min(18000, safe.cutoff * Math.pow(2, cutoffOctaves))) * 100) / 100,
    resonance: Math.round(Math.max(0.1, Math.min(20, safe.resonance + resonanceDelta)) * 100) / 100,
    detuneCents: Math.round(Math.max(0, Math.min(100, safe.detune + detuneDelta)) * 100) / 100,
    subMix: Math.round(Math.max(0, Math.min(1, safe.subMix + subMixDelta)) * 1000) / 1000,
  };
}

/**
 * Deterministic polyphonic synth voice allocator enforcing maxPolyphony
 * with configurable stealing policies (preferring already-releasing voices first).
 */
export class SynthVoiceAllocator {
  private readonly maxPolyphony: number;
  private policy: VoiceStealingPolicy;
  private voices: VoiceAllocationEntry[] = [];
  private seq = 0;

  constructor(maxPolyphony: number = 16, policy: VoiceStealingPolicy = 'oldest') {
    this.maxPolyphony = Math.max(1, Math.min(64, Math.floor(maxPolyphony)));
    this.policy = policy;
  }

  setPolicy(policy: VoiceStealingPolicy): void {
    this.policy = policy;
  }

  allocate(
    pitch: number,
    velocity: number,
    timestampMs: number = Date.now()
  ): { allocated: VoiceAllocationEntry; stolen: VoiceAllocationEntry | null } {
    const safePitch = clampMidiPitch(pitch);
    const safeVel = clampMidiVelocity(velocity);
    let stolen: VoiceAllocationEntry | null = null;

    if (this.voices.length >= this.maxPolyphony) {
      stolen = this.pickVictim();
      if (stolen) {
        this.voices = this.voices.filter((v) => v.voiceId !== stolen!.voiceId);
      }
    }

    const allocated: VoiceAllocationEntry = {
      voiceId: `v-${++this.seq}`,
      pitch: safePitch,
      velocity: safeVel,
      startedAtMs: timestampMs,
      releasing: false,
    };
    this.voices.push(allocated);
    return { allocated, stolen };
  }

  markReleasing(pitch: number): void {
    const p = clampMidiPitch(pitch);
    for (const v of this.voices) {
      if (v.pitch === p) v.releasing = true;
    }
  }

  releaseVoice(voiceId: string): void {
    this.voices = this.voices.filter((v) => v.voiceId !== voiceId);
  }

  getActiveVoices(): VoiceAllocationEntry[] {
    return this.voices.map((v) => ({ ...v }));
  }

  private pickVictim(): VoiceAllocationEntry | null {
    if (this.voices.length === 0) return null;
    const releasingPool = this.voices.filter((v) => v.releasing);
    const pool = releasingPool.length > 0 ? releasingPool : this.voices;

    let candidate = pool[0];
    for (let i = 1; i < pool.length; i++) {
      const v = pool[i];
      if (this.policy === 'oldest' && v.startedAtMs < candidate.startedAtMs) {
        candidate = v;
      } else if (this.policy === 'quietest' && v.velocity < candidate.velocity) {
        candidate = v;
      } else if (this.policy === 'lowest' && v.pitch < candidate.pitch) {
        candidate = v;
      } else if (this.policy === 'highest' && v.pitch > candidate.pitch) {
        candidate = v;
      }
    }
    return candidate;
  }
}

/**
 * Monitors instrument DSP render block CPU headroom, MIDI scheduling latency,
 * peak voice load, and buffer underrun (xrun) occurrences.
 */
export class InstrumentTelemetryMonitor {
  private readonly sampleRate: number;
  private readonly quantumFrames: number;
  private readonly quantumBudgetMs: number;
  private lastRenderMs = 0;
  private emaCpuPercent = 0;
  private peakCpuPercent = 0;
  private xrunCount = 0;
  private midiScheduleLatencyMs = 0;
  private activeVoices = 0;
  private peakVoices = 0;

  constructor(sampleRate: number = 48000, quantumFrames: number = 128) {
    this.sampleRate = Math.max(8000, Number.isFinite(sampleRate) ? sampleRate : 48000);
    this.quantumFrames = Math.max(32, Number.isFinite(quantumFrames) ? quantumFrames : 128);
    this.quantumBudgetMs = (this.quantumFrames / this.sampleRate) * 1000;
  }

  recordRenderQuantum(renderDurationMs: number, activeVoices: number): InstrumentPerformanceMetrics {
    const safeRender = Math.max(0, Number.isFinite(renderDurationMs) ? renderDurationMs : 0);
    const safeVoices = Math.max(0, Math.floor(Number.isFinite(activeVoices) ? activeVoices : 0));
    const cpuPct = (safeRender / Math.max(1e-6, this.quantumBudgetMs)) * 100;

    this.lastRenderMs = Math.round(safeRender * 1000) / 1000;
    this.emaCpuPercent = this.emaCpuPercent === 0 ? cpuPct : this.emaCpuPercent * 0.8 + cpuPct * 0.2;
    if (cpuPct > this.peakCpuPercent) this.peakCpuPercent = cpuPct;
    if (safeRender > this.quantumBudgetMs) this.xrunCount++;
    this.activeVoices = safeVoices;
    if (safeVoices > this.peakVoices) this.peakVoices = safeVoices;
    return this.getMetrics();
  }

  recordMidiSchedulingDelay(scheduledAtMs: number, renderedAtMs: number): number {
    const delay = Math.max(0, renderedAtMs - scheduledAtMs);
    this.midiScheduleLatencyMs = Math.round(delay * 100) / 100;
    return this.midiScheduleLatencyMs;
  }

  getMetrics(): InstrumentPerformanceMetrics {
    return {
      sampleRate: this.sampleRate,
      quantumFrames: this.quantumFrames,
      quantumBudgetMs: Math.round(this.quantumBudgetMs * 1000) / 1000,
      lastRenderMs: this.lastRenderMs,
      averageCpuPercent: Math.round(this.emaCpuPercent * 100) / 100,
      peakCpuPercent: Math.round(this.peakCpuPercent * 100) / 100,
      xrunCount: this.xrunCount,
      midiScheduleLatencyMs: this.midiScheduleLatencyMs,
      activeVoices: this.activeVoices,
      peakVoices: this.peakVoices,
    };
  }
}
