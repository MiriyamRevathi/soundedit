import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePitchBendSemitones,
  exportMidiNotesToSmfBytes,
  normalizeMidiControlEvent,
  normalizeMidiSequence,
  parseSmfBytesToMidiNotes,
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
