import type { MidiNote, SynthSettings } from '../types/daw';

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
