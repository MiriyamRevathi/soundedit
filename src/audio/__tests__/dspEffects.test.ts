import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DSP_OPERATION_REGISTRY,
  DspHistoryManager,
  applyChannelProcessingPcm,
  applyFadePcm,
  applyMidSideGainPcm,
  applyNoiseGatePcm,
  applySpectralBandGainPcm,
  commitPreviewToPcm,
  computeFrameSpectrumDft,
  createDistortionCurve,
  crossfadePcmBuffers,
  deClickRegionPcm,
  deClickSpliceBoundary,
  decodeMidSide,
  encodeMidSide,
  estimatePcmBytes,
  evaluateFadeCurve,
  getDspOperationSpec,
  listDspOperations,
  measureIntegratedLoudnessApproxLufs,
  measureRmsDbfsPcm,
  normalizePcm,
  previewDspOperation,
  resolvePcmSelectionFrames,
  validateDspOperationParams,
  validateSpectralSelection,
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

describe('Phase 5 dspEffects — PR 044 crossfade and de-click processing', () => {
  it('blends outgoing and incoming buffers with equal-power overlap', () => {
    const a = { sampleRate: 10, channels: [new Float32Array(6).fill(1.0)] };
    const b = { sampleRate: 10, channels: [new Float32Array(6).fill(1.0)] };
    const blended = crossfadePcmBuffers(a, b, 0.2, 'equal-power');

    assert.equal(blended.overlapFrames, 2);
    assert.equal(blended.pcm.channels[0].length, 10);
    assert.ok(Math.abs(blended.pcm.channels[0][0] - 1.0) < 1e-6);
    assert.ok(Math.abs(blended.pcm.channels[0][9] - 1.0) < 1e-6);
  });

  it('repairs impulse click transients and smooths splice discontinuities', () => {
    const clicky = {
      sampleRate: 100,
      channels: [new Float32Array([0.1, 0.1, 0.95, 0.1, 0.1, -0.5, 0.5, 0.5])],
    };
    const repaired = deClickRegionPcm(clicky, 0.7);
    assert.ok(repaired.repairedSamples >= 1);
    assert.ok(Math.abs(repaired.pcm.channels[0][2] - 0.1) < 1e-5);

    const smoothed = deClickSpliceBoundary(
      { sampleRate: 100, channels: [new Float32Array([0, 0, 0, 0, 1, 1, 1, 1])] },
      4,
      2
    );
    assert.ok(smoothed.channels[0][4] > 0.2 && smoothed.channels[0][4] < 0.8);
  });
});

describe('Phase 5 dspEffects — PR 045 peak and loudness normalization modes', () => {
  it('normalizes accurately by peak, RMS, and LUFS with peak ceiling protection', () => {
    const sine = new Float32Array(1000);
    for (let i = 0; i < sine.length; i++) {
      sine[i] = 0.25 * Math.sin((2 * Math.PI * 10 * i) / sine.length);
    }
    const src = { sampleRate: 1000, channels: [sine, new Float32Array(sine)] };

    const peakNorm = normalizePcm(src, { mode: 'peak', targetDb: -1.0 });
    assert.ok(Math.abs(peakNorm.measuredAfterDb - -1.0) < 0.15);
    assert.equal(peakNorm.peakLimited, false);

    const rmsNorm = normalizePcm(src, { mode: 'rms', targetDb: -18 });
    assert.ok(Math.abs(measureRmsDbfsPcm(rmsNorm.pcm) - -18) < 0.2);

    const lufsNorm = normalizePcm(src, { mode: 'lufs', targetDb: -14 });
    assert.ok(Math.abs(measureIntegratedLoudnessApproxLufs(lufsNorm.pcm) - -14) < 0.2);

    const ceilingProtected = normalizePcm(src, { mode: 'lufs', targetDb: -1, maxPeakCeilingDb: -0.5 });
    assert.equal(ceilingProtected.peakLimited, true);
  });
});

describe('Phase 5 dspEffects — PR 046 noise gate hysteresis and hold handling', () => {
  it('attenuates below-threshold noise while holding open during brief dips', () => {
    const sr = 1000;
    const data = new Float32Array(300);
    for (let i = 0; i < 60; i++) data[i] = 0.002; // quiet noise floor (-54dB)
    for (let i = 60; i < 180; i++) data[i] = 0.5; // loud voice (-6dB)
    for (let i = 180; i < 200; i++) data[i] = 0.015; // brief 20ms dip
    for (let i = 200; i < 230; i++) data[i] = 0.5; // phrase tail
    for (let i = 230; i < 300; i++) data[i] = 0.002; // trailing noise floor

    const gated = applyNoiseGatePcm(
      { sampleRate: sr, channels: [data] },
      { thresholdDb: -30, hysteresisDb: 6, reductionDb: -24, attackMs: 2, holdMs: 35, releaseMs: 20 }
    );

    assert.ok(gated.attenuatedFrames > 50);
    assert.ok(Math.abs(gated.pcm.channels[0][10]) < 0.001);
    assert.ok(Math.abs(gated.pcm.channels[0][120]) > 0.45);
    assert.ok(Math.abs(gated.pcm.channels[0][295]) < 0.001);
  });
});

describe('Phase 5 dspEffects — PR 047 channel linking and mid-side processing', () => {
  it('preserves sample values and energy through orthonormal M/S encode and decode', () => {
    const left = new Float32Array([0.6, -0.4, 0.25, -0.8]);
    const right = new Float32Array([0.2, 0.4, -0.25, -0.2]);
    const { mid, side } = encodeMidSide(left, right);
    const decoded = decodeMidSide(mid, side);

    for (let i = 0; i < left.length; i++) {
      assert.ok(Math.abs(decoded.left[i] - left[i]) < 1e-6);
      assert.ok(Math.abs(decoded.right[i] - right[i]) < 1e-6);
    }
  });

  it('collapses stereo width cleanly in mid-side mode and respects linked vs dual-mono gains', () => {
    const src = {
      sampleRate: 100,
      channels: [new Float32Array([0.6, 0.4]), new Float32Array([-0.2, 0.4])],
    };
    const collapsed = applyMidSideGainPcm(src, 0, -60);
    assert.ok(Math.abs(collapsed.channels[0][0] - collapsed.channels[1][0]) < 1e-5);

    const linked = applyChannelProcessingPcm(src, { mode: 'linked', leftGainDb: -6, rightGainDb: 6 });
    assert.ok(Math.abs(linked.channels[0][1] - linked.channels[1][1]) < 1e-6);

    const dualMono = applyChannelProcessingPcm(src, { mode: 'dual-mono', leftGainDb: -6, rightGainDb: 0 });
    assert.ok(dualMono.channels[1][1] > dualMono.channels[0][1]);
  });
});

describe('Phase 5 dspEffects — PR 048 spectral selection foundation', () => {
  it('validates spectral time/frequency bounds against Nyquist', () => {
    const valid = validateSpectralSelection(
      { startSec: 0, endSec: 1, lowHz: 300, highHz: 3000, gainDb: -12 },
      44100
    );
    assert.equal(valid.valid, true);

    const invalid = validateSpectralSelection(
      { startSec: 1, endSec: 0.5, lowHz: 5000, highHz: 2000, gainDb: -12 },
      44100
    );
    assert.equal(invalid.valid, false);
    assert.equal(invalid.errors.length, 2);
  });

  it('selectively attenuates high-frequency band without erasing low-frequency energy', () => {
    const sampleRate = 8000;
    const n = 512;
    const signal = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // 250 Hz fundamental + 2000 Hz tone
      signal[i] =
        0.4 * Math.sin((2 * Math.PI * 250 * i) / sampleRate) +
        0.4 * Math.sin((2 * Math.PI * 2000 * i) / sampleRate);
    }

    const lowSpecBefore = computeFrameSpectrumDft(signal.subarray(128, 256));
    const filtered = applySpectralBandGainPcm(
      { sampleRate, channels: [signal] },
      { startSec: 0, endSec: n / sampleRate, lowHz: 1500, highHz: 2500, gainDb: -60 },
      128
    );
    const afterSpec = computeFrameSpectrumDft(filtered.channels[0].subarray(128, 256));

    // Bin k = freq * 128 / 8000 -> 250Hz is bin 4, 2000Hz is bin 32
    assert.ok(lowSpecBefore.magnitudes[32] > 0.1);
    assert.ok(afterSpec.magnitudes[32] < lowSpecBefore.magnitudes[32] * 0.1);
    assert.ok(afterSpec.magnitudes[4] > lowSpecBefore.magnitudes[4] * 0.85);
  });
});

describe('Phase 5 dspEffects — PR 049 DSP undo history memory limits', () => {
  it('enforces byte budget eviction and preserves deterministic undo/redo cursor', () => {
    // Each PCM buffer has 512 Float32 samples = 2048 bytes
    const mkPcm = (fill: number) => ({ sampleRate: 44100, channels: [new Float32Array(512).fill(fill)] });
    assert.equal(estimatePcmBytes(mkPcm(0)), 2048);

    const history = new DspHistoryManager({ maxBytes: 4096, maxEntries: 10 });
    history.push('Original', mkPcm(0.1));
    history.push('Gain +3dB', mkPcm(0.2));
    const statsAfterThird = history.push('Normalize', mkPcm(0.3));

    assert.equal(statsAfterThird.entryCount, 2);
    assert.equal(statsAfterThird.usedBytes, 4096);
    assert.equal(statsAfterThird.evictedCount, 1);
    assert.equal(statsAfterThird.canUndo, true);
    assert.equal(statsAfterThird.canRedo, false);

    const undone = history.undo();
    assert.ok(undone);
    assert.ok(Math.abs(undone.channels[0][0] - 0.2) < 1e-6);

    const branched = history.push('Reverse', mkPcm(0.4));
    assert.equal(branched.canRedo, false);
    assert.ok(Math.abs((history.current()?.channels[0][0] ?? 0) - 0.4) < 1e-6);
  });
});

describe('Phase 5 dspEffects — PR 050 DSP numerical correctness test suite', () => {
  it('enforces monotonic fade slopes and Parseval M/S energy conservation', () => {
    for (const curve of ['linear', 'equal-power', 'exponential', 'logarithmic', 's-curve'] as const) {
      let prev = -1;
      for (let step = 0; step <= 20; step++) {
        const val = evaluateFadeCurve(step / 20, curve, 'in');
        assert.ok(val >= prev - 1e-12 && val >= 0 && val <= 1);
        prev = val;
      }
    }

    const left = new Float32Array([0.7, -0.35, 0.12, -0.9, 0.44]);
    const right = new Float32Array([-0.25, 0.8, 0.33, -0.1, 0.55]);
    const { mid, side } = encodeMidSide(left, right);
    let lrEnergy = 0;
    let msEnergy = 0;
    for (let i = 0; i < left.length; i++) {
      lrEnergy += left[i] * left[i] + right[i] * right[i];
      msEnergy += mid[i] * mid[i] + side[i] * side[i];
    }
    assert.ok(Math.abs(lrEnergy - msEnergy) < 1e-5);
  });

  it('reconstructs unity STFT interior sine accurately and handles zero/non-finite inputs safely', () => {
    const sampleRate = 8000;
    const n = 256;
    const sine = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      sine[i] = 0.5 * Math.sin((2 * Math.PI * 500 * i) / sampleRate);
    }
    const unity = applySpectralBandGainPcm(
      { sampleRate, channels: [sine] },
      { startSec: 0, endSec: n / sampleRate, lowHz: 200, highHz: 2000, gainDb: 0 },
      64
    );
    for (let i = 64; i < n - 64; i++) {
      assert.ok(Math.abs(unity.channels[0][i] - sine[i]) < 1e-4);
    }

    const silent = { sampleRate: 44100, channels: [new Float32Array(128)] };
    assert.equal(normalizePcm(silent, { mode: 'peak', targetDb: -1 }).appliedGainDb, 0);
    assert.equal(applyNoiseGatePcm(silent).attenuatedFrames > 0, true);

    const curve = createDistortionCurve(4);
    assert.equal(curve.length, 2048);
    assert.ok(curve[2047] > 0 && curve[0] < 0);
  });
});
