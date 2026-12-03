import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAudioCaptureConstraints,
  classifyMediaDeviceError,
  createRecordingDeviceStatus,
  enumerateAudioInputDevices,
  queryMicPermissionState,
  resolveSelectedInputDeviceId,
} from '../recordingEngine.ts';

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
