import type { MicPermissionState, RecordingDeviceStatus } from '../types/daw';

export interface ClassifiedMediaDeviceError {
  permission: MicPermissionState;
  code: string;
  message: string;
  recoveryHint: string;
  recoverable: boolean;
}

/**
 * Maps browser MediaDevices / getUserMedia errors into structured permission
 * and device-state diagnostics with actionable recovery guidance.
 */
export function classifyMediaDeviceError(err: unknown): ClassifiedMediaDeviceError {
  const errName =
    err && typeof err === 'object' && 'name' in err && typeof (err as { name?: unknown }).name === 'string'
      ? (err as { name: string }).name
      : 'Error';
  const rawMessage =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message
        : String(err ?? 'Unknown microphone error');

  switch (errName) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return {
        permission: 'denied',
        code: 'MIC_PERMISSION_DENIED',
        message: 'Microphone permission was denied by the browser or operating system.',
        recoveryHint: 'Allow microphone access in site permissions and click Enable Microphone again.',
        recoverable: true,
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return {
        permission: 'device-lost',
        code: 'MIC_DEVICE_NOT_FOUND',
        message: 'No active microphone input device was found.',
        recoveryHint: 'Connect or enable an audio input device, then refresh input devices.',
        recoverable: true,
      };
    case 'NotReadableError':
    case 'TrackStartError':
      return {
        permission: 'device-lost',
        code: 'MIC_DEVICE_BUSY',
        message: 'The microphone is currently unavailable or in use by another application.',
        recoveryHint: 'Close other apps using the microphone or switch to another input device.',
        recoverable: true,
      };
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return {
        permission: 'device-lost',
        code: 'MIC_CONSTRAINT_UNSATISFIED',
        message: 'Requested audio input constraints are not supported by the selected device.',
        recoveryHint: 'Select another input device or fall back to default browser input settings.',
        recoverable: true,
      };
    case 'AbortError':
      return {
        permission: 'device-lost',
        code: 'MIC_DEVICE_ABORTED',
        message: 'Audio input initialization was interrupted before the stream opened.',
        recoveryHint: 'Retry enabling the microphone.',
        recoverable: true,
      };
    default:
      return {
        permission: 'unavailable',
        code: 'MIC_UNAVAILABLE',
        message: rawMessage || 'Unable to access microphone input.',
        recoveryHint: 'Verify browser media permissions and reload the studio if needed.',
        recoverable: false,
      };
  }
}

export interface NavigatorPermissionsLike {
  mediaDevices?: {
    getUserMedia?: unknown;
  };
  permissions?: {
    query(descriptor: { name: string }): Promise<{ state: string }>;
  };
}

/**
 * Queries current microphone permission state without prompting when supported,
 * gracefully degrading to 'prompt' or 'unavailable'.
 */
export async function queryMicPermissionState(
  nav?: NavigatorPermissionsLike | null
): Promise<MicPermissionState> {
  const targetNav = nav === undefined && typeof navigator !== 'undefined' ? (navigator as NavigatorPermissionsLike) : nav;
  if (!targetNav?.mediaDevices?.getUserMedia) {
    return 'unavailable';
  }
  if (!targetNav.permissions?.query) {
    return 'prompt';
  }
  try {
    const status = await targetNav.permissions.query({ name: 'microphone' });
    if (status.state === 'granted' || status.state === 'denied' || status.state === 'prompt') {
      return status.state;
    }
    return 'prompt';
  } catch {
    return 'prompt';
  }
}

/**
 * Creates a safe initial or updated RecordingDeviceStatus snapshot.
 */
export function createRecordingDeviceStatus(
  overrides: Partial<RecordingDeviceStatus> = {}
): RecordingDeviceStatus {
  return {
    permission: 'prompt',
    deviceId: null,
    deviceLabel: 'Default Microphone',
    errorMessage: null,
    recoveryHint: null,
    ...overrides,
  };
}
