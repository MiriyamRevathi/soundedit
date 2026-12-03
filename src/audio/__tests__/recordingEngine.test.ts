import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  InputMonitorController,
  RecordingChunkAccumulator,
  analyzeInputCalibration,
  assembleCompChannels,
  buildAudioCaptureConstraints,
  calculateRecordingPreRollOffset,
  classifyMediaDeviceError,
  computeCountInSchedule,
  computeMonitorGainLinear,
  createRecordingDeviceStatus,
  createTakeLane,
  enumerateAudioInputDevices,
  estimateRoundTripLatencyMs,
  evaluatePunchGate,
  negotiateRecordingFormat,
  queryMicPermissionState,
  recommendInputTrimDb,
  recoverInterruptedRecordingChunks,
  resolveSelectedInputDeviceId,
  selectCompRegion,
  trimChannelDataToPunchWindow,
  validateCompSegments,
  validatePunchRange,
} from '../recordingEngine.ts';
import { encodeFloatChannelsToWavBuffer } from '../wavEncoder.ts';

describe('Phase 4 recordingEngine — PR 031 mic permission and device state', () => {
  it('classifies NotAllowedError into denied state with recovery hint', () => {
    const err = Object.assign(new Error('Permission dismissed'), { name: 'NotAllowedError' });
    const classified = classifyMediaDeviceError(err);
    assert.equal(classified.permission, 'denied');
    assert.equal(classified.code, 'MIC_PERMISSION_DENIED');
    assert.equal(classified.recoverable, true);
    assert.ok(classified.recoveryHint.length > 0);
  });

  it('classifies NotFoundError and NotReadableError as device-lost', () => {
    const notFound = classifyMediaDeviceError({ name: 'NotFoundError', message: 'missing' });
    assert.equal(notFound.permission, 'device-lost');
    assert.equal(notFound.code, 'MIC_DEVICE_NOT_FOUND');

    const busy = classifyMediaDeviceError({ name: 'NotReadableError', message: 'busy' });
    assert.equal(busy.permission, 'device-lost');
    assert.equal(busy.code, 'MIC_DEVICE_BUSY');
  });

  it('queries navigator.permissions safely and handles missing APIs', async () => {
    assert.equal(await queryMicPermissionState(null), 'unavailable');
    assert.equal(
      await queryMicPermissionState({
        mediaDevices: { getUserMedia: async () => ({}) },
      }),
      'prompt'
    );
    assert.equal(
      await queryMicPermissionState({
        mediaDevices: { getUserMedia: async () => ({}) },
        permissions: {
          query: async () => ({ state: 'granted' }),
        },
      }),
      'granted'
    );
    assert.equal(
      await queryMicPermissionState({
        mediaDevices: { getUserMedia: async () => ({}) },
        permissions: {
          query: async () => {
            throw new Error('Permissions API unsupported');
          },
        },
      }),
      'prompt'
    );
  });

  it('builds default RecordingDeviceStatus cleanly', () => {
    const status = createRecordingDeviceStatus({ permission: 'granted', deviceId: 'mic-1' });
    assert.equal(status.permission, 'granted');
    assert.equal(status.deviceId, 'mic-1');
    assert.equal(status.errorMessage, null);
  });
});

describe('Phase 4 recordingEngine — PR 032 input device selection', () => {
  it('enumerates only audioinput devices with fallback labels', async () => {
    const devices = await enumerateAudioInputDevices({
      enumerateDevices: async () => [
        { deviceId: 'out-1', kind: 'audiooutput', label: 'Speakers', groupId: 'g0' },
        { deviceId: 'default', kind: 'audioinput', label: '', groupId: 'g1' },
        { deviceId: 'usb-mic', kind: 'audioinput', label: 'Scarlett 2i2 USB', groupId: 'g2' },
      ],
    });
    assert.equal(devices.length, 2);
    assert.equal(devices[0].label, 'Microphone Input 1');
    assert.equal(devices[0].isDefault, true);
    assert.equal(devices[1].deviceId, 'usb-mic');
    assert.equal(devices[1].label, 'Scarlett 2i2 USB');
  });

  it('resolves selected input device with fallback to default', () => {
    const devices = [
      { deviceId: 'default', label: 'Built-in', groupId: 'g1', isDefault: true },
      { deviceId: 'usb-mic', label: 'USB', groupId: 'g2', isDefault: false },
    ];
    assert.equal(resolveSelectedInputDeviceId(devices, 'usb-mic'), 'usb-mic');
    assert.equal(resolveSelectedInputDeviceId(devices, 'missing-mic'), 'default');
    assert.equal(resolveSelectedInputDeviceId([], 'usb-mic'), '');
  });

  it('builds exact deviceId constraints when non-default device is selected', () => {
    const defaultConstraints = buildAudioCaptureConstraints('default');
    assert.deepEqual(defaultConstraints.audio, {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });

    const specific = buildAudioCaptureConstraints('usb-mic', { sampleRate: 48000, channelCount: 1 });
    assert.deepEqual(specific.audio, {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      deviceId: { exact: 'usb-mic' },
      sampleRate: 48000,
      channelCount: 1,
    });
  });
});

describe('Phase 4 recordingEngine — PR 033 format capability negotiation', () => {
  it('selects preferred codec when supported and falls back otherwise', () => {
    const isSupported = (mime: string) => mime === 'audio/mp4' || mime === 'audio/webm';
    const preferred = negotiateRecordingFormat('audio/mp4', isSupported, true);
    assert.equal(preferred.fallbackMode, 'preferred');
    assert.equal(preferred.selectedMime, 'audio/mp4');

    const alternate = negotiateRecordingFormat('audio/webm;codecs=opus', isSupported, true);
    assert.equal(alternate.fallbackMode, 'supported-alternate');
    assert.equal(alternate.selectedMime, 'audio/webm');
    assert.equal(alternate.supportedFormats.length, 2);
  });

  it('falls back to browser-default when no candidate MIME passes and pcm-wav without MediaRecorder', () => {
    const browserDefault = negotiateRecordingFormat('audio/webm', () => false, true);
    assert.equal(browserDefault.fallbackMode, 'browser-default');
    assert.equal(browserDefault.selectedMime, '');

    const pcmFallback = negotiateRecordingFormat(null, null, false);
    assert.equal(pcmFallback.fallbackMode, 'pcm-wav');
    assert.equal(pcmFallback.supportedFormats.length, 0);
  });
});

describe('Phase 4 recordingEngine — PR 034 input monitoring and latency controls', () => {
  it('computes clamped monitor gains and estimates round-trip latency', () => {
    assert.equal(computeMonitorGainLinear(false, 0.9), 0);
    assert.equal(computeMonitorGainLinear(true, 2.2), 1.5);
    assert.equal(computeMonitorGainLinear(true, 0.75), 0.75);

    assert.equal(estimateRoundTripLatencyMs('interactive'), 10);
    assert.equal(estimateRoundTripLatencyMs('balanced'), 25);
    assert.equal(
      estimateRoundTripLatencyMs('interactive', { baseLatencySec: 0.005, outputLatencySec: 0.008 }),
      13
    );
  });

  it('attaches, updates gain, and detaches safely via InputMonitorController', () => {
    let disconnected = false;
    const gainNode = {
      gain: { value: 0 },
      connect() {},
      disconnect() {
        disconnected = true;
      },
    };
    const ctx = {
      createGain: () => gainNode,
      destination: {},
      baseLatency: 0.004,
      outputLatency: 0.007,
    };
    const source = { connect() {}, disconnect() {} };

    const controller = new InputMonitorController({ enabled: false, gain: 0.8 });
    const cfg = controller.attach(ctx, source);
    assert.equal(controller.isAttached(), true);
    assert.equal(cfg.estimatedLatencyMs, 11);
    assert.equal(gainNode.gain.value, 0);

    controller.update({ enabled: true, gain: 1.1 });
    assert.equal(gainNode.gain.value, 1.1);

    controller.detach();
    assert.equal(disconnected, true);
    assert.equal(controller.isAttached(), false);
  });
});

describe('Phase 4 recordingEngine — PR 035 punch-in and punch-out recording', () => {
  it('validates punch ranges and rejects inverted boundaries when enabled', () => {
    const bad = validatePunchRange({ enabled: true, punchInSec: 10, punchOutSec: 8, preRollSec: 2 });
    assert.equal(bad.valid, false);
    assert.ok(bad.error);

    const good = validatePunchRange({ enabled: true, punchInSec: 4, punchOutSec: 10, preRollSec: -1 });
    assert.equal(good.valid, true);
    assert.equal(good.normalized.preRollSec, 0);
  });

  it('evaluates pre-roll, punched-in, and punched-out gates cleanly', () => {
    const cfg = { enabled: true, punchInSec: 4, punchOutSec: 8, preRollSec: 2 };
    assert.deepEqual(evaluatePunchGate(2.5, cfg), {
      state: 'pre-roll',
      shouldCapture: false,
      shouldStop: false,
    });
    assert.deepEqual(evaluatePunchGate(5.0, cfg), {
      state: 'punched-in',
      shouldCapture: true,
      shouldStop: false,
    });
    assert.deepEqual(evaluatePunchGate(8.0, cfg), {
      state: 'punched-out',
      shouldCapture: false,
      shouldStop: true,
    });
  });

  it('trims Float32 channels accurately to the punch-in/out window', () => {
    const sr = 10;
    const ch = new Float32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const trimmed = trimChannelDataToPunchWindow([ch], sr, 1.0, {
      enabled: true,
      punchInSec: 1.2,
      punchOutSec: 1.6,
      preRollSec: 0,
    });
    assert.deepEqual(Array.from(trimmed[0]), [2, 3, 4, 5]);
  });
});

describe('Phase 4 recordingEngine — PR 036 count-in and metronome recording', () => {
  it('computes bar/beat count-in duration across time signatures', () => {
    assert.equal(calculateRecordingPreRollOffset(120, '4/4', 1), 2);
    assert.equal(calculateRecordingPreRollOffset(120, [3, 4], 2), 3);
    assert.equal(calculateRecordingPreRollOffset(120, '4/4', 0), 0);
  });

  it('builds metronome click schedule with downbeat accents', () => {
    const schedule = computeCountInSchedule(120, '4/4', {
      enabled: true,
      bars: 2,
      clickGain: 0.8,
      accentDownbeat: true,
    });
    assert.equal(schedule.totalDurationSec, 4);
    assert.equal(schedule.events.length, 8);
    assert.equal(schedule.events[0].isDownbeat, true);
    assert.equal(schedule.events[0].frequencyHz, 1200);
    assert.equal(schedule.events[0].gain, 0.8);
    assert.equal(schedule.events[1].isDownbeat, false);
    assert.equal(schedule.events[1].frequencyHz, 880);
    assert.equal(schedule.events[4].bar, 2);
    assert.equal(schedule.events[4].timeSec, 2);
  });
});

describe('Phase 4 recordingEngine — PR 037 take comping and alternate takes', () => {
  it('splits overlapping regions cleanly when selecting comp segments', () => {
    let comp = selectCompRegion([], 'take-1', 0, 4);
    comp = selectCompRegion(comp, 'take-2', 1.5, 2.5);

    assert.equal(comp.length, 3);
    assert.equal(comp[0].takeId, 'take-1');
    assert.equal(comp[0].endSec, 1.5);
    assert.equal(comp[1].takeId, 'take-2');
    assert.equal(comp[2].takeId, 'take-1');
    assert.equal(comp[2].startSec, 2.5);
  });

  it('validates and assembles multi-take comp channels and encodes WAV', () => {
    const sr = 10;
    const take1 = createTakeLane('t1', 1, [new Float32Array(10).fill(0.25)], sr, 'Verse Take 1');
    const take2 = createTakeLane('t2', 2, [new Float32Array(10).fill(0.75)], sr, 'Verse Take 2');
    const comp = selectCompRegion(selectCompRegion([], 't1', 0, 1.0), 't2', 0.4, 0.7);

    const validation = validateCompSegments([take1, take2], comp);
    assert.equal(validation.valid, true);

    const rendered = assembleCompChannels([take1, take2], comp, sr, 0);
    assert.equal(rendered[0].length, 10);
    assert.ok(Math.abs(rendered[0][1] - 0.25) < 1e-5);
    assert.ok(Math.abs(rendered[0][5] - 0.75) < 1e-5);
    assert.ok(Math.abs(rendered[0][8] - 0.25) < 1e-5);

    const wav = encodeFloatChannelsToWavBuffer(rendered, 44100, 16);
    assert.ok(wav.byteLength > 44);
  });
});

describe('Phase 4 recordingEngine — PR 038 recording interruption recovery', () => {
  it('recovers partial encoded chunks cleanly after device interruption', () => {
    const acc = new RecordingChunkAccumulator('rec-1', 'audio/webm;codecs=opus', 48000);
    acc.pushChunk(new Uint8Array([1, 2, 3]), 0.5);
    acc.pushChunk(new Uint8Array([4, 5]), 1.25);
    const snap = acc.markInterrupted('device-lost');

    assert.equal(snap.interruptedReason, 'device-lost');
    assert.equal(snap.chunkCount, 2);
    assert.equal(snap.totalBytes, 5);
    assert.equal(snap.elapsedSec, 1.25);

    const result = acc.recover();
    assert.equal(result.recovered, true);
    assert.equal(result.mode, 'encoded-chunks');
    assert.deepEqual(Array.from(result.payload), [1, 2, 3, 4, 5]);
  });

  it('falls back to valid RIFF WAV recovery from buffered PCM frames when encoded chunks are absent', () => {
    const acc = new RecordingChunkAccumulator('rec-2', 'audio/webm', 44100);
    acc.pushPcmFrameBlock(new Float32Array([0.1, -0.1, 0.2, -0.2]), 0.1);
    acc.markInterrupted('stream-ended');

    const result = acc.recover();
    assert.equal(result.recovered, true);
    assert.equal(result.mode, 'pcm-wav');
    const header = String.fromCharCode(...result.payload.slice(0, 4));
    assert.equal(header, 'RIFF');
    assert.equal(recoverInterruptedRecordingChunks([new Uint8Array(0)]).byteLength, 0);
  });
});

describe('Phase 4 recordingEngine — PR 039 level calibration and clipping alerts', () => {
  it('detects clipping, optimal levels, and too-quiet inputs with trim recommendations', () => {
    const quiet = analyzeInputCalibration(new Float32Array([0.001, -0.002, 0.0015]));
    assert.equal(quiet.status, 'too-quiet');
    assert.equal(quiet.clippedSamples, 0);
    assert.ok(quiet.recommendedTrimDb > 0);

    const optimal = analyzeInputCalibration(new Float32Array([0.25, -0.25, 0.12, -0.12]));
    assert.equal(optimal.status, 'optimal');
    assert.equal(optimal.clippedSamples, 0);
    assert.equal(optimal.alertMessage, null);

    const clipped = analyzeInputCalibration(new Float32Array([0.99, -1.0, 0.4, 0.995]));
    assert.equal(clipped.status, 'clipping');
    assert.equal(clipped.clippedSamples, 3);
    assert.ok(clipped.alertMessage);
    assert.ok(recommendInputTrimDb({ peakDb: 0 }) < 0);
  });
});

describe('Phase 4 recordingEngine — PR 040 recording workflow end-to-end integration', () => {
  it('executes complete mocked recording lifecycle from device selection through punch, comping, recovery, and WAV export', async () => {
    const sampleRate = 48000;
    const permission = await queryMicPermissionState({
      mediaDevices: { getUserMedia: async () => ({}) },
      permissions: { query: async () => ({ state: 'granted' }) },
    });
    assert.equal(permission, 'granted');

    const devices = await enumerateAudioInputDevices({
      enumerateDevices: async () => [
        { deviceId: 'usb-condenser', kind: 'audioinput', label: 'Studio USB Mic', groupId: 'g1' },
      ],
    });
    const deviceId = resolveSelectedInputDeviceId(devices, 'usb-condenser');
    assert.equal(deviceId, 'usb-condenser');
    const constraints = buildAudioCaptureConstraints(deviceId, { sampleRate, channelCount: 1 });
    assert.ok((constraints.audio as MediaTrackConstraints).deviceId);

    const format = negotiateRecordingFormat('audio/webm;codecs=opus', (m) => m === 'audio/webm;codecs=opus', true);
    assert.equal(format.fallbackMode, 'preferred');

    const gainNode = { gain: { value: 0 }, connect() {}, disconnect() {} };
    const monitor = new InputMonitorController({ enabled: true, gain: 0.75, latencyHint: 'interactive' });
    monitor.attach({ createGain: () => gainNode, destination: {}, baseLatency: 0.003, outputLatency: 0.005 }, { connect() {}, disconnect() {} });
    assert.equal(gainNode.gain.value, 0.75);

    const countIn = computeCountInSchedule(120, '4/4', {
      enabled: true,
      bars: 1,
      clickGain: 0.8,
      accentDownbeat: true,
    });
    assert.equal(countIn.totalDurationSec, 2);

    const punch = validatePunchRange({ enabled: true, punchInSec: 2, punchOutSec: 2.5, preRollSec: 1 });
    assert.equal(punch.valid, true);
    assert.equal(evaluatePunchGate(1.5, punch.normalized).state, 'pre-roll');
    assert.equal(evaluatePunchGate(2.1, punch.normalized).shouldCapture, true);

    const rawTake1 = new Float32Array(sampleRate).fill(0.25);
    const trimmedTake1 = trimChannelDataToPunchWindow([rawTake1], sampleRate, 2, punch.normalized);
    assert.equal(trimmedTake1[0].length, sampleRate * 0.5);

    const cal = analyzeInputCalibration(trimmedTake1[0]);
    assert.equal(cal.status, 'optimal');

    const take1 = createTakeLane('rec-take-1', 1, trimmedTake1, sampleRate, 'Main Vocal');
    const take2 = createTakeLane('rec-take-2', 2, [new Float32Array(sampleRate * 0.5).fill(0.4)], sampleRate, 'Alt Vocal');
    const comp = selectCompRegion(selectCompRegion([], 'rec-take-1', 0, 0.5), 'rec-take-2', 0.25, 0.5);
    assert.equal(validateCompSegments([take1, take2], comp).valid, true);

    const compChannels = assembleCompChannels([take1, take2], comp, sampleRate, 0.001);
    const acc = new RecordingChunkAccumulator('e2e-session', format.selectedMime, sampleRate);
    acc.pushPcmFrameBlock(compChannels[0], 0.5);
    acc.markInterrupted('tab-closed-recovery-check');
    const recovered = acc.recover();
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.mode, 'pcm-wav');

    const wav = encodeFloatChannelsToWavBuffer(compChannels, sampleRate, 16);
    const view = new Uint8Array(wav);
    assert.equal(String.fromCharCode(...view.slice(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...view.slice(8, 12)), 'WAVE');

    monitor.detach();
    assert.equal(monitor.isAttached(), false);
  });
});
