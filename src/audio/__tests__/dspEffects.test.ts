import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DSP_OPERATION_REGISTRY,
  applyFadePcm,
  commitPreviewToPcm,
  evaluateFadeCurve,
  getDspOperationSpec,
  listDspOperations,
  previewDspOperation,
  resolvePcmSelectionFrames,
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

describe('Phase 5 dspEffects — PR 042 non-destructive processing preview', () => {
  it('generates selection-scoped preview without mutating original PCM buffers', () => {
    const source = {
      sampleRate: 10,
      channels: [new Float32Array([0.5, 0.5, 0.25, 0.25, 0.5, 0.5])],
    };
    const bounds = resolvePcmSelectionFrames(6, 10, { startSec: 0.2, endSec: 0.4 });
    assert.deepEqual(bounds, { startFrame: 2, endFrame: 4 });

    const preview = previewDspOperation(source, 'silence', {}, { startSec: 0.2, endSec: 0.4 });
    assert.equal(preview.nonDestructive, true);
    assert.equal(source.channels[0][2], 0.25);
    assert.equal(preview.previewPcm.channels[0][2], 0);
    assert.equal(preview.previewPcm.channels[0][0], 0.5);

    const committed = commitPreviewToPcm(preview);
    committed.channels[0][0] = 0;
    assert.equal(preview.previewPcm.channels[0][0], 0.5);
  });
});

describe('Phase 5 dspEffects — PR 043 selection-aware fade curves', () => {
  it('evaluates fade curve endpoints and equal-power energy symmetry', () => {
    for (const curve of ['linear', 'equal-power', 'exponential', 'logarithmic', 's-curve'] as const) {
      assert.ok(Math.abs(evaluateFadeCurve(0, curve, 'in')) < 1e-6);
      assert.ok(Math.abs(evaluateFadeCurve(1, curve, 'in') - 1) < 1e-6);
      assert.ok(Math.abs(evaluateFadeCurve(0, curve, 'out') - 1) < 1e-6);
      assert.ok(Math.abs(evaluateFadeCurve(1, curve, 'out')) < 1e-6);
    }
    const fIn = evaluateFadeCurve(0.5, 'equal-power', 'in');
    const fOut = evaluateFadeCurve(0.5, 'equal-power', 'out');
    assert.ok(Math.abs(fIn * fIn + fOut * fOut - 1) < 1e-6);
  });

  it('applies fades strictly inside the selected PCM range', () => {
    const src = { sampleRate: 10, channels: [new Float32Array(10).fill(1.0)] };
    const faded = applyFadePcm(src, 'in', 'linear', { startSec: 0.2, endSec: 0.6 });
    assert.equal(faded.channels[0][0], 1.0);
    assert.equal(faded.channels[0][2], 0);
    assert.equal(faded.channels[0][5], 1.0);
    assert.equal(faded.channels[0][8], 1.0);
  });
});
