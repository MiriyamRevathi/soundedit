import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePitchBendSemitones,
  normalizeMidiControlEvent,
  normalizeMidiSequence,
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
