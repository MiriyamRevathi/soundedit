import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILT_IN_SYNTH_PRESETS,
  InstrumentTelemetryMonitor,
  MidiControllerTracker,
  SynthVoiceAllocator,
  applyVelocityRamp,
  computeModulatedSynthTargets,
  computePitchBendSemitones,
  deserializeSynthPreset,
  evaluateLfoWaveSample,
  evaluateMidiExpressionAtBeat,
  exportMidiNotesToSmfBytes,
  humanizeNoteVelocities,
  midiNoteToFreq,
  midiNoteToName,
  normalizeMidiControlEvent,
  normalizeMidiSequence,
  parseSmfBytesToMidiNotes,
  quantizeBeatPosition,
  quantizeMidiNotes,
  scaleNoteVelocities,
  serializeSynthPreset,
  snapDivisionToBeats,
  validateMidiNote,
} from '../synthEngine.ts';

describe('Phase 7 synthEngine — PR 061 MIDI event domain model and validation', () => {
  it('validates notes, deduplicates sequence events, and clamps CC/pitch-bend values', () => {
    const fixed = validateMidiNote({
      id: 'n1',
      pitch: 140,
      startBeat: -1,
      durationBeats: 0,
      velocity: 1.5,
    });
    assert.equal(fixed.valid, false);
    assert.equal(fixed.sanitized.pitch, 127);
    assert.equal(fixed.sanitized.startBeat, 0);
    assert.equal(fixed.sanitized.velocity, 1);

    const seq = normalizeMidiSequence([
      { id: 'b', pitch: 60, startBeat: 1, durationBeats: 0.5, velocity: 0.8 },
      { id: 'dup', pitch: 60, startBeat: 1, durationBeats: 0.5, velocity: 0.7 },
      { id: 'a', pitch: 64, startBeat: 0, durationBeats: 0.5, velocity: 0.9 },
    ]);
    assert.equal(seq.length, 2);
    assert.equal(seq[0].id, 'a');

    const cc = normalizeMidiControlEvent({ id: 'c1', ccNumber: 200, value: -5, beat: -1, channel: 20 });
    assert.equal(cc.ccNumber, 127);
    assert.equal(cc.value, 0);
    assert.equal(cc.channel, 15);
    assert.equal(computePitchBendSemitones({ id: 'pb', value: 8191, beat: 0, channel: 0 }, 2), 2);
  });
});

describe('Phase 7 synthEngine — PR 062 MIDI file import and export (SMF)', () => {
  it('round-trips polyphonic notes and tempo accurately through binary SMF Format 0', () => {
    const notes = [
      { id: 'n1', pitch: 60, startBeat: 0, durationBeats: 1, velocity: 0.8 },
      { id: 'n2', pitch: 64, startBeat: 0, durationBeats: 1, velocity: 0.75 },
      { id: 'n3', pitch: 67, startBeat: 1.5, durationBeats: 0.5, velocity: 0.9 },
    ];
    const bytes = exportMidiNotesToSmfBytes(notes, 128, 480);
    assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'MThd');
    assert.equal(String.fromCharCode(...bytes.slice(14, 18)), 'MTrk');

    const parsed = parseSmfBytesToMidiNotes(bytes);
    assert.equal(parsed.format, 0);
    assert.equal(parsed.ppqn, 480);
    assert.ok(Math.abs(parsed.bpm - 128) < 0.05);
    assert.equal(parsed.notes.length, 3);
    assert.equal(parsed.notes[0].pitch, 60);
    assert.equal(parsed.notes[1].pitch, 64);
    assert.equal(parsed.notes[2].startBeat, 1.5);
    assert.equal(parsed.notes[2].durationBeats, 0.5);
  });
});

describe('Phase 7 synthEngine — PR 063 piano-roll quantization and snap settings', () => {
  it('quantizes beats to 1/16, supports partial strength and odd-subdivision swing', () => {
    assert.equal(snapDivisionToBeats('1/16'), 0.25);
    assert.ok(Math.abs(snapDivisionToBeats('1/8T') - 1 / 3) < 1e-6);

    const hard = quantizeBeatPosition(0.29, {
      division: '1/16',
      strength: 1,
      swing: 0,
      quantizeDuration: false,
    });
    assert.equal(hard, 0.25);

    const swung = quantizeMidiNotes(
      [{ id: 'q1', pitch: 60, startBeat: 0.24, durationBeats: 0.22, velocity: 0.9 }],
      { division: '1/16', strength: 1, swing: 0.2, quantizeDuration: true }
    );
    assert.equal(swung[0].startBeat, 0.3); // 0.25 + 0.2 * 0.25
    assert.equal(swung[0].durationBeats, 0.25);
  });
});

describe('Phase 7 synthEngine — PR 064 note velocity and expression lanes', () => {
  it('scales, ramps, humanizes velocities deterministically and interpolates expression curves', () => {
    const seq = [
      { id: 'v1', pitch: 60, startBeat: 0, durationBeats: 0.5, velocity: 0.5 },
      { id: 'v2', pitch: 62, startBeat: 1, durationBeats: 0.5, velocity: 0.5 },
      { id: 'v3', pitch: 64, startBeat: 2, durationBeats: 0.5, velocity: 0.5 },
    ];
    const scaled = scaleNoteVelocities(seq, 0.5, 0.1);
    assert.equal(scaled[0].velocity, 0.35);

    const ramped = applyVelocityRamp(seq, 0, 2, 0.2, 1.0);
    assert.equal(ramped[0].velocity, 0.2);
    assert.equal(ramped[1].velocity, 0.6);
    assert.equal(ramped[2].velocity, 1.0);

    const h1 = humanizeNoteVelocities(seq, 0.1, 42);
    const h2 = humanizeNoteVelocities(seq, 0.1, 42);
    assert.deepEqual(h1, h2);

    const expr = evaluateMidiExpressionAtBeat(
      {
        id: 'ex-1',
        target: 'expression',
        enabled: true,
        points: [
          { beat: 0, value: 0.2 },
          { beat: 4, value: 1.0 },
        ],
      },
      2
    );
    assert.equal(expr, 0.6);
  });
});

describe('Phase 7 synthEngine — PR 065 sustain and modulation controller support', () => {
  it('holds released keys during CC64 sustain down and releases upon pedal up', () => {
    const cc = new MidiControllerTracker();
    cc.noteOn(60);
    cc.noteOn(64);
    cc.applyControlChange(64, 127); // pedal down

    assert.deepEqual(cc.noteOff(60), []);
    assert.deepEqual(cc.getSnapshot().sustainedPitches, [60]);

    // Release key 64 still held until pedal lifts
    const released = cc.applyControlChange(64, 0);
    assert.deepEqual(released, [60]);
    assert.equal(cc.getSnapshot().sustainDown, false);
    assert.deepEqual(cc.getSnapshot().sustainedPitches, []);

    cc.applyControlChange(1, 127); // full mod wheel
    assert.ok(cc.computeModulatedCutoffHz(1000, 1) > 1990);
  });
});

describe('Phase 7 synthEngine — PR 066 synth preset serialization', () => {
  it('serializes, deserializes, and sanitizes synth presets with schema validation', () => {
    const bass = BUILT_IN_SYNTH_PRESETS[1];
    const json = serializeSynthPreset(bass.name, { ...bass.settings, cutoff: 99999 }, 'bass', bass.id);
    const parsed = deserializeSynthPreset(json);

    assert.equal(parsed.valid, true);
    assert.equal(parsed.preset?.id, 'preset-sub-bass');
    assert.equal(parsed.preset?.settings.cutoff, 18000);
    assert.equal(parsed.preset?.category, 'bass');

    const bad = deserializeSynthPreset('not json');
    assert.equal(bad.valid, false);
  });
});

describe('Phase 7 synthEngine — PR 067 oscillator and filter parameter modulation', () => {
  it('evaluates bipolar LFO shapes and computes bounded modulation matrix targets', () => {
    assert.ok(Math.abs(evaluateLfoWaveSample('sine', 0.25) - 1) < 1e-6);
    assert.equal(evaluateLfoWaveSample('square', 0.75), -1);

    const base = BUILT_IN_SYNTH_PRESETS[0].settings;
    const mod = computeModulatedSynthTargets(
      { ...base, cutoff: 1000, detune: 10 },
      { lfo1: 0.5, velocity: 1.0, modWheel: 0.5 },
      [
        { id: 'm1', source: 'velocity', target: 'cutoff', amount: 1 / 3, enabled: true }, // +1 octave -> 2000Hz
        { id: 'm2', source: 'lfo1', target: 'detune', amount: 0.5, enabled: true }, // +12.5 cents -> 22.5
        { id: 'm3', source: 'modWheel', target: 'subMix', amount: 1, enabled: false },
      ]
    );
    assert.ok(Math.abs(mod.cutoffHz - 2000) < 1);
    assert.equal(mod.detuneCents, 22.5);
    assert.equal(mod.subMix, base.subMix);
  });
});

describe('Phase 7 synthEngine — PR 068 polyphony and voice-stealing policies', () => {
  it('enforces maxPolyphony with oldest, quietest, and releasing-first voice stealing', () => {
    const oldest = new SynthVoiceAllocator(2, 'oldest');
    oldest.allocate(60, 0.9, 100);
    oldest.allocate(64, 0.4, 200);
    const { stolen } = oldest.allocate(67, 0.8, 300);
    assert.equal(stolen?.pitch, 60);
    assert.equal(oldest.getActiveVoices().length, 2);

    const quietest = new SynthVoiceAllocator(2, 'quietest');
    quietest.allocate(60, 0.9, 100);
    quietest.allocate(64, 0.25, 200);
    const stolenQuiet = quietest.allocate(72, 0.8, 300).stolen;
    assert.equal(stolenQuiet?.pitch, 64);

    quietest.markReleasing(60);
    const stolenReleasing = quietest.allocate(76, 0.5, 400).stolen;
    assert.equal(stolenReleasing?.pitch, 60);
  });
});

describe('Phase 7 synthEngine — PR 069 instrument latency and CPU monitoring', () => {
  it('tracks quantum CPU budget utilization, voice peaks, xruns, and MIDI delay', () => {
    // 128 frames @ 48kHz = 2.667ms budget
    const monitor = new InstrumentTelemetryMonitor(48000, 128);
    monitor.recordRenderQuantum(1.333, 4);
    let metrics = monitor.getMetrics();
    assert.ok(metrics.averageCpuPercent > 45 && metrics.averageCpuPercent < 55);
    assert.equal(metrics.xrunCount, 0);

    monitor.recordRenderQuantum(3.2, 12); // Over budget -> xrun
    monitor.recordMidiSchedulingDelay(100, 104.5);
    metrics = monitor.getMetrics();
    assert.equal(metrics.xrunCount, 1);
    assert.equal(metrics.peakVoices, 12);
    assert.equal(metrics.midiScheduleLatencyMs, 4.5);
  });
});

describe('Phase 7 synthEngine — PR 070 MIDI and synth regression tests', () => {
  it('enforces exact 12-TET pitch-to-frequency tuning and full MIDI pipeline round-trip invariance', () => {
    assert.equal(midiNoteToFreq(69), 440);
    assert.equal(midiNoteToFreq(81), 880);
    assert.equal(midiNoteToName(60), 'C4');
    assert.equal(midiNoteToName(69), 'A4');

    const rawNotes = [
      { id: 'r1', pitch: 60, startBeat: 0.04, durationBeats: 0.48, velocity: 0.7 },
      { id: 'r2', pitch: 64, startBeat: 0.52, durationBeats: 0.46, velocity: 0.85 },
      { id: 'r3', pitch: 67, startBeat: 1.02, durationBeats: 0.99, velocity: 0.9 },
    ];
    const quantized = quantizeMidiNotes(rawNotes, {
      division: '1/8',
      strength: 1,
      swing: 0,
      quantizeDuration: true,
    });
    const smfBytes = exportMidiNotesToSmfBytes(quantized, 120, 480);
    const decoded = parseSmfBytesToMidiNotes(smfBytes);
    assert.equal(decoded.notes.length, 3);
    assert.equal(decoded.notes[0].startBeat, 0);
    assert.equal(decoded.notes[1].startBeat, 0.5);
    assert.equal(decoded.notes[2].startBeat, 1);

    // Sustain retrigger + voice allocator stress cycle
    const cc = new MidiControllerTracker();
    const allocator = new SynthVoiceAllocator(3, 'oldest');
    cc.applyControlChange(64, 127);
    for (const p of [60, 64, 67, 72]) {
      cc.noteOn(p);
      allocator.allocate(p, 0.8, p * 10);
    }
    assert.equal(allocator.getActiveVoices().length, 3);
    assert.deepEqual(cc.noteOff(60), []);
    // Retriggering pitch 60 while pedal down removes it from pending release queue
    cc.noteOn(60);
    const flush = cc.applyControlChange(64, 0);
    assert.deepEqual(flush, []);

    // Preset round-trip
    const presetJson = serializeSynthPreset('Test Lead', BUILT_IN_SYNTH_PRESETS[0].settings, 'lead', 'lead-1');
    const restored = deserializeSynthPreset(presetJson);
    assert.equal(restored.valid, true);
    assert.equal(restored.preset?.settings.cutoff, BUILT_IN_SYNTH_PRESETS[0].settings.cutoff);
  });
});
