import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DSP_OPERATION_REGISTRY,
  getDspOperationSpec,
  listDspOperations,
  validateDspOperationParams,
} from '../dspEffects.ts';

describe('Phase 5 dspEffects — PR 041 DSP operation registry and parameter schemas', () => {
  it('registers all core waveform DSP operations with complete schemas', () => {
    const ops = listDspOperations();
    assert.ok(ops.length >= 11);
    assert.equal(getDspOperationSpec('normalize').category, 'amplitude');
    assert.equal(DSP_OPERATION_REGISTRY['noise-gate'].supportsSelection, true);
  });

  it('validates, fills defaults, and rejects out-of-range/invalid enum parameters', () => {
    const defaults = validateDspOperationParams('gain');
    assert.equal(defaults.valid, true);
    assert.equal(defaults.sanitized.gainDb, 0);

    const invalid = validateDspOperationParams('normalize', { mode: 'invalid-mode', targetDb: 5 });
    assert.equal(invalid.valid, false);
    assert.equal(invalid.errors.length, 2);
    assert.equal(invalid.sanitized.mode, 'peak');
    assert.equal(invalid.sanitized.targetDb, -0.1);
  });
});
