import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultDrumPatterns } from '../../types/daw.ts';
import {
  BEAT_PATTERN_SCHEMA_VERSION,
  deserializeBeatPattern,
  duplicateBeatPattern,
  evaluateStepProbability,
  expandStepRatchetTriggers,
  migrateBeatPatternEnvelope,
  serializeBeatPattern,
  validateBeatPatternSchema,
  wrapBeatPatternEnvelope,
} from '../drumEngine.ts';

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
