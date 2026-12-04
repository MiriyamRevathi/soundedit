import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateBenchmarkStereoPcm,
  runAudioPerformanceBenchmarkSuite,
} from '../performanceBenchmarks.ts';

describe('Phase 10 audio benchmarks — PR 098 performance benchmark fixtures', () => {
  it('generates deterministic benchmark PCM and executes core DSP/encode stages well within CI budgets', () => {
    const pcmA = generateBenchmarkStereoPcm(1, 48000, 2);
    const pcmB = generateBenchmarkStereoPcm(1, 48000, 2);
    assert.deepEqual(pcmA, pcmB);
    assert.equal(pcmA[0].length, 48000);

    const report = runAudioPerformanceBenchmarkSuite({ durationSec: 1, sampleRate: 48000 });
    assert.equal(report.stages.length, 4);
    assert.equal(report.allWithinBudget, true);
    for (const s of report.stages) {
      assert.ok(s.elapsedMs > 0);
      assert.ok(s.realtimeSpeedup > 1, `expected >1x realtime for ${s.label}, got ${s.realtimeSpeedup}x`);
    }
  });
});
