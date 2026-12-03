import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { AudioEngineError, detectAudioCapabilities, SoundForgeAudioEngine } from '../audioEngine';

function createMockAudioContextClass(sampleRate = 44100, initialState: AudioContextState = 'running') {
  return class MockAudioContext {
    sampleRate = sampleRate;
    state: AudioContextState = initialState;
    currentTime = 0;
    destination = {} as AudioDestinationNode;

    async resume(): Promise<void> {
      this.state = 'running';
    }

    async close(): Promise<void> {
      this.state = 'closed';
    }
  };
}

function createMockBuffer(sampleRate = 44100, channels = 2, frames = 1024): AudioBuffer {
  const channelData = Array.from({ length: channels }, () => new Float32Array(frames));
  return {
    sampleRate,
    length: frames,
    duration: frames / sampleRate,
    numberOfChannels: channels,
    getChannelData: (ch: number) => channelData[ch] ?? new Float32Array(frames),
    copyFromChannel: () => {},
    copyToChannel: () => {},
  } as unknown as AudioBuffer;
}

describe('SoundForgeAudioEngine lifecycle & ownership contracts (PR 001)', () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).window = {
      AudioContext: createMockAudioContextClass(),
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
    };
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
  });

  it('starts in uninitialized state with zero owned resources', () => {
    const engine = new SoundForgeAudioEngine();
    assert.equal(engine.getLifecycleState(), 'uninitialized');
    const snap = engine.getLifecycleSnapshot();
    assert.deepEqual(snap, {
      state: 'uninitialized',
      hasContext: false,
      sampleRate: null,
      activeTrackCount: 0,
      cachedBufferCount: 0,
      activeSourceCount: 0,
      isPlaying: false,
    });
  });

  it('transitions lifecycle state and notifies listeners on ensureContext()', () => {
    const engine = new SoundForgeAudioEngine();
    const seenStates: string[] = [];
    const unsubscribe = engine.onLifecycleChange((snap) => {
      seenStates.push(snap.state);
    });

    const ctx = engine.ensureContext();
    assert.equal(ctx.sampleRate, 44100);
    assert.equal(engine.getLifecycleState(), 'running');
    assert.deepEqual(seenStates, ['running']);

    unsubscribe();
  });

  it('records explicit buffer ownership metadata when caching buffers', () => {
    const engine = new SoundForgeAudioEngine();
    const buf = createMockBuffer(48000, 2, 512);
    engine.setCachedBuffer('proj-1', 'project', 'stem.wav', buf, {
      owner: 'track',
      mode: 'cloned',
    });

    const key = engine.getBufferKey('proj-1', 'project', 'stem.wav');
    const record = engine.getBufferOwnership(key);
    assert.deepEqual(record, {
      key,
      owner: 'track',
      mode: 'cloned',
      byteLength: 512 * 2 * 4,
    });
    assert.equal(engine.getLifecycleSnapshot().cachedBufferCount, 1);
  });
});

describe('AudioContext capability detection and fallback states (PR 002)', () => {
  it('reports realtime mode when AudioContext and mediaDevices exist', () => {
    const report = detectAudioCapabilities({
      AudioContext: createMockAudioContextClass() as unknown as typeof AudioContext,
      OfflineAudioContext: (class {}) as unknown as typeof OfflineAudioContext,
      navigator: { mediaDevices: { getUserMedia: async () => null } },
    });
    assert.equal(report.supported, true);
    assert.equal(report.mode, 'realtime');
    assert.equal(report.hasWebAudio, true);
    assert.equal(report.hasMediaDevices, true);
    assert.equal(report.fallbackReason, null);
  });

  it('detects webkitAudioContext and offline-only fallback states', () => {
    const webkitReport = detectAudioCapabilities({
      webkitAudioContext: createMockAudioContextClass() as unknown as typeof AudioContext,
    });
    assert.equal(webkitReport.mode, 'realtime');
    assert.equal(webkitReport.hasWebkitWebAudio, true);

    const offlineOnly = detectAudioCapabilities({
      OfflineAudioContext: (class {}) as unknown as typeof OfflineAudioContext,
    });
    assert.equal(offlineOnly.supported, true);
    assert.equal(offlineOnly.mode, 'offline-only');
    assert.match(offlineOnly.fallbackReason ?? '', /offline rendering/i);
  });

  it('transitions engine to error state when Web Audio is unsupported', () => {
    const originalWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {};
    try {
      const engine = new SoundForgeAudioEngine();
      const cap = engine.getCapabilities();
      assert.equal(cap.supported, false);
      assert.equal(cap.mode, 'unsupported');
      assert.throws(() => engine.ensureContext(), /unavailable/i);
      assert.equal(engine.getLifecycleState(), 'error');
    } finally {
      if (originalWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = originalWindow;
      }
    }
  });
});

describe('Centralized audio error reporting (PR 003)', () => {
  it('records structured errors, notifies listeners, and caps ring buffer at 50', () => {
    const engine = new SoundForgeAudioEngine();
    const received: string[] = [];
    const unsubscribe = engine.onError((record) => received.push(record.code));

    for (let i = 0; i < 60; i++) {
      engine.reportError('GRAPH_ERROR', `Graph issue ${i}`, { context: { index: i } });
    }

    assert.equal(received.length, 60);
    const log = engine.getErrorLog();
    assert.equal(log.length, 50);
    assert.equal(log[0].context?.index, 10);
    assert.equal(log[49].context?.index, 59);

    unsubscribe();
    engine.clearErrorLog();
    assert.equal(engine.getErrorLog().length, 0);
  });

  it('reports ASSET_FETCH_FAILED when loadBuffer receives non-OK HTTP status', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({ ok: false, status: 404 })) as unknown as typeof fetch;
    try {
      const engine = new SoundForgeAudioEngine();
      await assert.rejects(
        () => engine.loadBuffer('proj-1', 'project', 'missing.wav'),
        (err: unknown) => err instanceof AudioEngineError && err.code === 'ASSET_FETCH_FAILED'
      );
      const log = engine.getErrorLog();
      assert.equal(log.length, 1);
      assert.equal(log[0].code, 'ASSET_FETCH_FAILED');
      assert.equal(log[0].context?.status, 404);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
