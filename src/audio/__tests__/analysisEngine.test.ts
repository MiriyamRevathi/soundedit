import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCalibratedFftWindow,
  computeCalibratedFftSpectrum,
  type FftWindowType,
} from '../analysisEngine.ts';

describe('Phase 9 analysisEngine — PR 081 calibrated FFT windowing and normalization', () => {
  it('normalizes 0 dBFS coherent sine amplitude consistently across all window functions', () => {
    const sampleRate = 48000;
    const fftSize = 1024;
    const targetBin = 24; // exact integer bin -> 1125 Hz
    const freqHz = (targetBin * sampleRate) / fftSize;
    const sine = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
      sine[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    }

    const windows: FftWindowType[] = ['rectangular', 'hann', 'hamming', 'blackman-harris', 'flat-top'];
    for (const windowType of windows) {
      const spec = buildCalibratedFftWindow(fftSize, windowType);
      assert.ok(spec.coherentGain > 0 && spec.coherentGain <= 1);
      assert.ok(spec.enbwBins >= 1);

      const res = computeCalibratedFftSpectrum(sine, sampleRate, { fftSize, windowType });
      assert.ok(Math.abs(res.dominantFrequencyHz - freqHz) < 1e-3);
      assert.ok(
        Math.abs(res.magnitudesDb[targetBin]) < 0.05,
        `expected 0 dBFS peak for ${windowType}, got ${res.magnitudesDb[targetBin]} dB`
      );
      assert.ok(Math.abs(res.magnitudesLinear[targetBin] - 1.0) < 0.01);
    }
  });
});
