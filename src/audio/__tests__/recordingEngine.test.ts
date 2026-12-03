import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyMediaDeviceError,
  createRecordingDeviceStatus,
  queryMicPermissionState,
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
