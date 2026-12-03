import type {
  MidiControlEvent,
  MidiNote,
  MidiNoteValidationResult,
  MidiPitchBendEvent,
  SynthSettings,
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
