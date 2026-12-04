import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultDrumPatterns } from '../../types/daw.ts';
import {
  BEAT_PATTERN_SCHEMA_VERSION,
  computeSwingStepTimeSec,
  createDefaultDrumKit,
  deserializeBeatPattern,
  duplicateBeatPattern,
  evaluateStepProbability,
  expandStepRatchetTriggers,
  migrateBeatPatternEnvelope,
  remapDrumKitLaneSample,
  resolveChokeGroupCutLanes,
  scheduleDrumPatternEvents,
  serializeBeatPattern,
  validateBeatPatternSchema,
  validateDrumKitMapping,
  wrapBeatPatternEnvelope,
} from '../drumEngine.ts';
import { encodeFloatChannelsToWavBuffer } from '../wavEncoder.ts';

describe('Phase 8 drumEngine — PR 071 beat pattern schema and versioning', () => {
  it('wraps valid patterns and migrates legacy v1 pattern payloads to current schema', () => {
    const base = createDefaultDrumPatterns()[0];
    const wrapped = wrapBeatPatternEnvelope(base);
    assert.equal(wrapped.schemaVersion, BEAT_PATTERN_SCHEMA_VERSION);
    assert.equal(validateBeatPatternSchema(wrapped).valid, true);

    const legacy = {
      id: 'legacy-1',
      name: 'Old Groove',
      steps: 16,
      swing: 2.5, // invalid swing -> clamped
      lanes: { kick: [1, 0, 2, 0] },
    };
    const migrated = migrateBeatPatternEnvelope(legacy);
    assert.equal(migrated.schemaVersion, BEAT_PATTERN_SCHEMA_VERSION);
    assert.equal(migrated.pattern.swing, 0.65);
    assert.equal(migrated.pattern.lanes.kick[2], 1);
    assert.equal(migrated.pattern.lanes.snare.length, 16);
    assert.equal(validateBeatPatternSchema(migrated).valid, true);
  });
});

describe('Phase 8 drumEngine — PR 072 pattern save, load, and duplicate', () => {
  it('saves, loads, and deeply clones patterns without array aliasing', () => {
    const src = createDefaultDrumPatterns()[0];
    const json = serializeBeatPattern(src);
    const loaded = deserializeBeatPattern(json);
    assert.equal(loaded.valid, true);
    assert.equal(loaded.envelope?.pattern.name, src.name);

    const copy = duplicateBeatPattern(src, 'pat-copy', 'Velvet Copy');
    copy.lanes.kick[0] = 0;
    assert.equal(src.lanes.kick[0], 1);
    assert.equal(copy.id, 'pat-copy');
    assert.equal(copy.name, 'Velvet Copy');

    assert.equal(deserializeBeatPattern('{bad json').valid, false);
  });
});

describe('Phase 8 drumEngine — PR 073 per-step probability and ratchets', () => {
  it('evaluates step probabilities deterministically and expands ratchet bursts', () => {
    assert.equal(evaluateStepProbability(0, 0, 0), false);
    assert.equal(evaluateStepProbability(1, 0, 0), true);
    const r1 = evaluateStepProbability(0.5, 4, 1, 999);
    const r2 = evaluateStepProbability(0.5, 4, 1, 999);
    assert.equal(r1, r2);

    const hits = expandStepRatchetTriggers(1.0, 0.2, 0.9, { ratchets: 4 }, 0.8);
    assert.equal(hits.length, 4);
    assert.equal(hits[0].timeSec, 1.0);
    assert.equal(hits[1].timeSec, 1.05);
    assert.equal(hits[3].timeSec, 1.15);
    assert.ok(hits[3].velocity < hits[0].velocity);
  });
});

describe('Phase 8 drumEngine — PR 074 swing and humanization controls', () => {
  it('applies odd-step swing delay and seeded humanization deterministically across bars', () => {
    const stepSec = 0.125; // 120 BPM 16th note
    assert.equal(computeSwingStepTimeSec(0, 0, stepSec, 0.2), 0);
    assert.equal(computeSwingStepTimeSec(1, 1, stepSec, 0.2), 0.15);

    const pat = createDefaultDrumPatterns()[0];
    const run1 = scheduleDrumPatternEvents(pat, 120, 2, { timingJitterMs: 6, velocityVariance: 0.1 }, {}, 77);
    const run2 = scheduleDrumPatternEvents(pat, 120, 2, { timingJitterMs: 6, velocityVariance: 0.1 }, {}, 77);
    assert.deepEqual(run1, run2);
    assert.ok(run1.length > 0);
    for (let i = 1; i < run1.length; i++) {
      assert.ok(run1[i].timeSec >= run1[i - 1].timeSec);
    }
  });
});

describe('Phase 8 drumEngine — PR 075 kit and sample mapping editor', () => {
  it('remaps pads cleanly, validates MIDI note collisions, and resolves hi-hat choke cuts', () => {
    const kit = createDefaultDrumKit();
    assert.equal(validateDrumKitMapping(kit).valid, true);
    assert.deepEqual(resolveChokeGroupCutLanes(kit, 'closedHat'), ['openHat']);

    const custom = remapDrumKitLaneSample(kit, 'kick', {
      sourceKind: 'sample',
      sampleUrl: '/audio-samples/kick-punch.wav',
      pitchSemitones: 36, // clamps to +24
    });
    assert.equal(custom.pads.kick.pitchSemitones, 24);
    assert.equal(validateDrumKitMapping(custom).valid, true);

    const invalidMissingUrl = remapDrumKitLaneSample(kit, 'snare', { sourceKind: 'sample', sampleUrl: '' });
    assert.equal(validateDrumKitMapping(invalidMissingUrl).valid, false);
  });
});

describe('Phase 8 drumEngine — PR 080 beat-maker export consistency tests', () => {
  it('produces identical schedule events and valid RIFF WAV export bytes across round-trips', () => {
    const sampleRate = 48000;
    const bpm = 120;
    const bars = 2;
    const pattern = createDefaultDrumPatterns()[0];
    const deserialized = deserializeBeatPattern(serializeBeatPattern(pattern));
    assert.equal(deserialized.valid, true);
    const rehydrated = deserialized.envelope!.pattern;
    const humanize = { timingJitterMs: 0, velocityVariance: 0 };
    const eventsOriginal = scheduleDrumPatternEvents(pattern, bpm, bars, humanize, {}, 1337);
    const eventsReloaded = scheduleDrumPatternEvents(rehydrated, bpm, bars, humanize, {}, 1337);
    assert.deepEqual(eventsReloaded, eventsOriginal);
    assert.ok(eventsOriginal.length > 0);

    const totalSec = (60 / bpm) * 4 * bars;
    const numFrames = Math.ceil(totalSec * sampleRate);
    const renderEventsToStereo = (events: typeof eventsOriginal) => {
      const left = new Float32Array(numFrames);
      const right = new Float32Array(numFrames);
      for (const ev of events) {
        const startFrame = Math.floor(ev.timeSec * sampleRate);
        const pulseLen = Math.min(2400, numFrames - startFrame);
        for (let i = 0; i < pulseLen; i++) {
          const env = Math.exp(-i / 600) * ev.velocity * 0.35;
          const s = Math.sin((2 * Math.PI * 110 * i) / sampleRate) * env;
          left[startFrame + i] += s;
          right[startFrame + i] += s;
        }
      }
      return encodeFloatChannelsToWavBuffer([left, right], sampleRate, 16);
    };

    const wavA = new Uint8Array(renderEventsToStereo(eventsOriginal));
    const wavB = new Uint8Array(renderEventsToStereo(eventsReloaded));
    assert.deepEqual(wavA, wavB);
    assert.equal(wavA.byteLength, 44 + numFrames * 2 * 2);
    assert.equal(String.fromCharCode(...wavA.slice(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...wavA.slice(8, 12)), 'WAVE');
  });
});
