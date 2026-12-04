import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultDrumPatterns } from '../../types/daw.ts';
import {
  BEAT_PATTERN_SCHEMA_VERSION,
  deserializeBeatPattern,
  duplicateBeatPattern,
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
