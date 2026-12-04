import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOUDNESS_TARGET_PRESETS,
  MasteringAbSwitcher,
  buildCalibratedFftWindow,
  computeCalibratedFftSpectrum,
  computeLevelMatchedMasteringAb,
  evaluateLoudnessAgainstPreset,
  mapRowToFrequencyHz,
  measureIntegratedLoudness,
  measureTruePeakOversampled,
  normalizeSpectrogramConfig,
  remapSpectrogramColumnToDisplayRows,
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

describe('Phase 9 analysisEngine — PR 082 spectrogram scale and frequency-range controls', () => {
  it('maps linear/log/mel scales monotonically and projects peak energy within zoomed bounds', () => {
    const sampleRate = 48000;
    const logCfg = normalizeSpectrogramConfig({ minFreqHz: 5, maxFreqHz: 16000, scale: 'log', rowCount: 64 }, sampleRate);
    assert.equal(logCfg.minFreqHz, 20); // log floor clamped to 20Hz
    assert.equal(logCfg.maxFreqHz, 16000);

    const fLow = mapRowToFrequencyHz(0, logCfg);
    const fMid = mapRowToFrequencyHz(31, logCfg);
    const fHigh = mapRowToFrequencyHz(63, logCfg);
    assert.ok(Math.abs(fLow - 20) < 1e-6);
    assert.ok(fMid > fLow && fMid < 2000);
    assert.ok(Math.abs(fHigh - 16000) < 1e-3);

    const melCfg = normalizeSpectrogramConfig({ minFreqHz: 0, maxFreqHz: 8000, scale: 'mel', rowCount: 32 }, sampleRate);
    assert.ok(mapRowToFrequencyHz(16, melCfg) > mapRowToFrequencyHz(8, melCfg));

    // Synthesize FFT dB column with tone around Nyquist/4 = 6000 Hz
    const frameDb = new Float32Array(257).fill(-100);
    frameDb[64] = -3; // 6000 Hz at exact quarter-Nyquist bin for N/2+1=257
    const cols = remapSpectrogramColumnToDisplayRows(frameDb, sampleRate, {
      scale: 'linear',
      minFreqHz: 4000,
      maxFreqHz: 8000,
      dbFloor: -90,
      dbCeil: 0,
      rowCount: 33,
    });
    // 6000 Hz sits right at midpoint row ~16
    let peakRow = 0;
    for (let r = 1; r < cols.length; r++) {
      if (cols[r] > cols[peakRow]) peakRow = r;
    }
    assert.ok(Math.abs(peakRow - 16) <= 1);
    assert.ok(cols[peakRow] > 0.85);
  });
});

describe('Phase 9 analysisEngine — PR 083 true-peak and oversampling analysis', () => {
  it('detects intersample overshoot above 0 dBTP on +0.9, +0.9, -0.9, -0.9 Fs/4 test signal', () => {
    const signal = new Float32Array(128);
    // Fs/4 wave sampled at 45-degree phase offset: amplitude 0.9 / cos(pi/4) ~ 1.27 peak between samples
    for (let i = 0; i < signal.length; i++) {
      signal[i] = 0.9 * Math.SQRT2 * Math.sin((Math.PI / 2) * i + Math.PI / 4);
    }

    const tp = measureTruePeakOversampled([signal], 4);
    assert.ok(tp.samplePeakLinear <= 0.91);
    assert.ok(tp.truePeakLinear > 1.2, `expected >1.2 intersample peak, got ${tp.truePeakLinear}`);
    assert.equal(tp.intersampleClipping, true);
    assert.ok(tp.truePeakDbtp > 1.5);
    assert.ok(tp.maxIntersampleDeltaDb > 2.5);
  });
});

describe('Phase 9 analysisEngine — PR 084 integrated loudness measurement and labeling', () => {
  it('computes BS.1770 K-weighted integrated LUFS near -20.7 LUFS for -20 dBFS stereo 1 kHz tone and gates silence', () => {
    const sampleRate = 48000;
    const n = sampleRate * 2; // 2s stereo
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    const amp = 0.1; // -20 dBFS peak (mean power 0.005 per channel, 0.01 summed stereo -> -20.691 LUFS)
    for (let i = 0; i < n / 2; i++) {
      const s = amp * Math.sin((2 * Math.PI * 997 * i) / sampleRate);
      left[i] = s;
      right[i] = s;
    }
    // Leave second half completely silent -> relative gate excludes silent blocks cleanly
    const rep = measureIntegratedLoudness([left, right], sampleRate);
    assert.ok(
      Math.abs(rep.integratedLufs - -20.69) < 0.35,
      `expected ~-20.69 LUFS, got ${rep.integratedLufs}`
    );
    assert.ok(rep.gatedBlockCount >= 5);
    assert.ok(rep.label.includes('LUFS Integrated'));
    assert.ok(rep.label.includes('dBTP Peak'));

    const silentRep = measureIntegratedLoudness([new Float32Array(sampleRate)], sampleRate);
    assert.equal(silentRep.integratedLufs, -70);
    assert.ok(silentRep.label.startsWith('-inf LUFS'));
  });
});

describe('Phase 9 analysisEngine — PR 085 loudness target presets', () => {
  it('evaluates streaming and broadcast loudness compliance and caps trim gain at true-peak ceiling', () => {
    assert.ok(LOUDNESS_TARGET_PRESETS.some((p) => p.id === 'spotify-streaming'));
    assert.ok(LOUDNESS_TARGET_PRESETS.some((p) => p.id === 'ebu-r128-broadcast'));

    const compliantMaster = evaluateLoudnessAgainstPreset(
      { integratedLufs: -14.2, truePeakDbtp: -1.4, loudnessRangeLu: 6.5 },
      'spotify-streaming'
    );
    assert.equal(compliantMaster.compliant, true);
    assert.equal(compliantMaster.warnings.length, 0);

    const quietPeakLimited = evaluateLoudnessAgainstPreset(
      { integratedLufs: -20.0, truePeakDbtp: -2.0, loudnessRangeLu: 7.0 },
      'spotify-streaming'
    );
    assert.equal(quietPeakLimited.compliant, false);
    assert.equal(quietPeakLimited.lufsDeltaDb, 6);
    assert.equal(quietPeakLimited.recommendedGainDb, 1); // capped by -1.0 - (-2.0) = +1.0 dBTP headroom
    assert.ok(quietPeakLimited.warnings.some((w) => w.includes('brickwall limiting')));
  });
});

describe('Phase 9 analysisEngine — PR 086 mastering A/B level-matched comparison', () => {
  it('attenuates louder mastered chain accurately to eliminate loudness bias when toggling A/B', () => {
    const sampleRate = 48000;
    const len = sampleRate; // 1s
    const raw = new Float32Array(len);
    const mastered = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const base = Math.sin((2 * Math.PI * 1000 * i) / sampleRate);
      raw[i] = 0.25 * base; // ~6 dB quieter
      mastered[i] = 0.5 * base;
    }

    const ab = computeLevelMatchedMasteringAb([raw], [mastered], sampleRate, {
      matchBy: 'rms',
      trimDownOnly: true,
    });
    assert.ok(Math.abs(ab.loudnessDeltaDb - 6.02) < 0.05);
    assert.equal(ab.trimBypassDb, 0);
    assert.ok(Math.abs(ab.trimProcessedDb + 6.02) < 0.05);
    assert.ok(Math.abs(ab.trimProcessedLinear - 0.5) < 0.01);

    const switcher = new MasteringAbSwitcher(ab);
    assert.equal(switcher.getMonitorGain().chain, 'A_PROCESSED');
    assert.ok(Math.abs(switcher.getMonitorGain().gainLinear - 0.5) < 0.01);
    assert.equal(switcher.toggle(), 'B_BYPASS');
    assert.equal(switcher.getMonitorGain().gainLinear, 1);
  });
});
