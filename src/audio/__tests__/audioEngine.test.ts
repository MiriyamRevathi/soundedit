import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioEngineError,
  AudioNodeConnectionManager,
  computeEffectiveTrackGain,
  computeTimeDomainMetrics,
  createAudioFormatSpec,
  DEFAULT_BROWSER_AUDIO_PROFILES,
  detectAudioCapabilities,
  DSP_SIGNAL_FLOW_STAGES,
  durationForFrames,
  estimateAudioBufferBytes,
  evaluateAudioCompatibilityMatrix,
  framesForDuration,
  getChannelLayout,
  getClipDurationSafe,
  getDspSignalFlowStages,
  normalizeChannelCount,
  normalizeSampleRate,
  resolveClipScheduleWindow,
  safeDisconnectNode,
  SoundForgeAudioEngine,
  SUPPORTED_SAMPLE_RATES,
} from '../audioEngine';
import type { AudioClip, TrackGroup } from '../../types/daw';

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

describe('Deterministic audio-engine unit tests (PR 004)', () => {
  it('computes peak, rms, and clipped sample counts for silence, sine, clipping, and NaN buffers', () => {
    assert.deepEqual(computeTimeDomainMetrics(new Float32Array(0)), { peak: 0, rms: 0, clippedSamples: 0 });
    assert.deepEqual(computeTimeDomainMetrics(new Float32Array(256)), { peak: 0, rms: 0, clippedSamples: 0 });

    const sine = new Float32Array(44100);
    for (let i = 0; i < sine.length; i++) {
      sine[i] = Math.sin((2 * Math.PI * 440 * i) / 44100);
    }
    const sineMetrics = computeTimeDomainMetrics(sine);
    assert.ok(Math.abs(sineMetrics.peak - 1) < 0.005);
    assert.ok(Math.abs(sineMetrics.rms - Math.SQRT1_2) < 0.005);
    assert.equal(sineMetrics.clippedSamples, 0);

    const dirty = new Float32Array([0.5, 1.25, -1.5, Number.NaN, Number.POSITIVE_INFINITY]);
    const dirtyMetrics = computeTimeDomainMetrics(dirty);
    assert.equal(dirtyMetrics.peak, 1.5);
    assert.equal(dirtyMetrics.clippedSamples, 2);
  });

  it('computes effective track gain across mute, solo, and group combinations', () => {
    const groups: TrackGroup[] = [
      { id: 'g1', name: 'Rhythm', color: '#A78BFA', volume: 0.5, muted: false },
      { id: 'g2', name: 'MutedGroup', color: '#F472B6', volume: 1.0, muted: true },
    ];
    assert.equal(computeEffectiveTrackGain({ volume: 0.8, muted: false, solo: false, groupId: 'g1' }, groups, false), 0.4);
    assert.equal(computeEffectiveTrackGain({ volume: 0.8, muted: true, solo: false, groupId: 'g1' }, groups, false), 0);
    assert.equal(computeEffectiveTrackGain({ volume: 0.8, muted: false, solo: false, groupId: 'g2' }, groups, false), 0);
    assert.equal(computeEffectiveTrackGain({ volume: 0.8, muted: false, solo: false, groupId: 'g1' }, groups, true), 0);
    assert.equal(computeEffectiveTrackGain({ volume: 0.8, muted: false, solo: true, groupId: 'g1' }, groups, true), 0.4);
  });

  it('resolves clip schedule windows, pre-roll offsets, fade clamping, and boundary rejections', () => {
    const baseClip: AudioClip = {
      id: 'c1',
      name: 'Stem',
      fileName: 'stem.wav',
      sourceType: 'project',
      startTime: 2.0,
      offset: 0.5,
      duration: 4.0,
      sourceDuration: 6.0,
      fadeIn: 3.0,
      fadeOut: 3.0,
      gain: 0.9,
      color: '#A78BFA',
    };

    const full = resolveClipScheduleWindow(baseClip, 0, 10, 6.0);
    assert.ok(full);
    assert.equal(full.scheduleWhen, 12);
    assert.equal(full.bufferOffset, 0.5);
    assert.equal(full.playDuration, 4.0);
    assert.ok(Math.abs(full.fadeIn - 1.8) < 1e-6);
    assert.ok(Math.abs(full.fadeOut - 1.8) < 1e-6);

    const mid = resolveClipScheduleWindow(baseClip, 3.5, 10, 6.0);
    assert.ok(mid);
    assert.equal(mid.scheduleWhen, 10);
    assert.equal(mid.bufferOffset, 2.0);
    assert.equal(mid.playDuration, 2.5);
    assert.equal(mid.fadeIn, 0);

    assert.equal(resolveClipScheduleWindow(baseClip, 6.0, 10, 6.0), null);
    assert.equal(resolveClipScheduleWindow({ ...baseClip, offset: 6.0 }, 0, 10, 6.0), null);
    assert.equal(getClipDurationSafe({ ...baseClip, duration: 0.001 }), 0.05);
  });
});

describe('Sample-rate and channel-layout utilities (PR 005)', () => {
  it('normalizes and clamps sample rates with safe fallbacks', () => {
    assert.ok(SUPPORTED_SAMPLE_RATES.includes(48000));
    assert.equal(normalizeSampleRate(48000), 48000);
    assert.equal(normalizeSampleRate(1000), 8000);
    assert.equal(normalizeSampleRate(384000), 192000);
    assert.equal(normalizeSampleRate(Number.NaN), 44100);
    assert.equal(normalizeSampleRate(-100, 48000), 48000);
  });

  it('normalizes channel counts, builds AudioFormatSpec, and converts frames/durations', () => {
    assert.equal(normalizeChannelCount(1), 1);
    assert.equal(normalizeChannelCount(2), 2);
    assert.equal(normalizeChannelCount(6), 2);
    assert.equal(getChannelLayout(1), 'mono');
    assert.equal(getChannelLayout(2), 'stereo');

    assert.deepEqual(createAudioFormatSpec(96000, 1), {
      sampleRate: 96000,
      channels: 1,
      layout: 'mono',
    });

    const frames = framesForDuration(2.5, 48000);
    assert.equal(frames, 120000);
    assert.equal(durationForFrames(frames, 48000), 2.5);
    assert.equal(framesForDuration(0, 44100), 0);
    assert.equal(durationForFrames(-5, 44100), 0);
  });
});

describe('Audio buffer memory budgeting (PR 006)', () => {
  it('estimates buffer bytes, evicts LRU entries on budget overflow, and reports oversized buffers', () => {
    const engine = new SoundForgeAudioEngine();
    const b1 = createMockBuffer(44100, 2, 1000); // 8000 bytes
    const b2 = createMockBuffer(44100, 2, 1000); // 8000 bytes
    const b3 = createMockBuffer(44100, 2, 1000); // 8000 bytes
    assert.equal(estimateAudioBufferBytes(b1), 8000);

    engine.setBufferMemoryBudget(16000);
    engine.setCachedBuffer('p1', 'project', 'a.wav', b1);
    engine.setCachedBuffer('p1', 'project', 'b.wav', b2);

    // Touch a.wav so b.wav becomes the least recently used entry
    assert.ok(engine.getCachedBuffer('p1', 'project', 'a.wav'));
    engine.setCachedBuffer('p1', 'project', 'c.wav', b3);

    const stats = engine.getBufferMemoryStats();
    assert.equal(stats.bufferCount, 2);
    assert.equal(stats.totalBytes, 16000);
    assert.equal(stats.evictionCount, 1);
    assert.equal(engine.getCachedBuffer('p1', 'project', 'b.wav'), undefined);
    assert.ok(engine.getCachedBuffer('p1', 'project', 'a.wav'));

    // Single buffer exceeding total budget logs BUDGET_EXCEEDED
    const oversized = createMockBuffer(44100, 2, 3000); // 24000 bytes > 16000
    engine.setCachedBuffer('p1', 'project', 'huge.wav', oversized);
    const errors = engine.getErrorLog();
    assert.equal(errors[errors.length - 1]?.code, 'BUDGET_EXCEEDED');
  });
});

describe('Safe node graph connection management (PR 007)', () => {
  it('prevents duplicate edges and disconnects owned nodes safely', () => {
    const manager = new AudioNodeConnectionManager();
    let connectCalls = 0;
    let disconnectCalls = 0;

    const srcNode = {
      connect: () => {
        connectCalls++;
      },
      disconnect: () => {
        disconnectCalls++;
      },
    };
    const destNode = {} as AudioNode;

    assert.equal(manager.connectOnce('track:t1', srcNode, destNode), true);
    assert.equal(manager.connectOnce('track:t1', srcNode, destNode), false);
    assert.equal(connectCalls, 1);
    assert.equal(manager.getEdgeCount(), 1);

    const removed = manager.disconnectOwner('track:t1');
    assert.equal(removed, 1);
    assert.equal(disconnectCalls, 1);
    assert.equal(manager.getEdgeCount(), 0);
    assert.equal(manager.getDisconnectedCount(), 1);

    assert.equal(
      safeDisconnectNode({
        disconnect: () => {
          throw new Error('already disconnected');
        },
      }),
      false
    );
    assert.equal(safeDisconnectNode(null), false);
  });
});

describe('Engine teardown and resource disposal (PR 008)', () => {
  it('closes AudioContext, clears caches, and supports clean re-initialization after dispose()', async () => {
    let closedCount = 0;
    const MockCtx = class extends (createMockAudioContextClass() as unknown as {
      new (): AudioContext;
    }) {
      override async close(): Promise<void> {
        closedCount++;
        await super.close();
      }
    };

    const originalWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      AudioContext: MockCtx,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
    };

    try {
      const engine = new SoundForgeAudioEngine();
      engine.ensureContext();
      engine.setCachedBuffer('p1', 'project', 'stem.wav', createMockBuffer());
      assert.equal(engine.getLifecycleSnapshot().hasContext, true);
      assert.equal(engine.getLifecycleSnapshot().cachedBufferCount, 1);

      await engine.dispose();
      assert.equal(closedCount, 1);
      assert.equal(engine.getLifecycleState(), 'disposed');
      assert.equal(engine.getLifecycleSnapshot().hasContext, false);
      assert.equal(engine.getLifecycleSnapshot().cachedBufferCount, 0);

      // Verify clean re-initialization after disposal
      engine.ensureContext();
      assert.equal(engine.getLifecycleState(), 'running');

      // Verify clearBuffers: false preserves cached buffers across dispose()
      engine.setCachedBuffer('p1', 'project', 'keep.wav', createMockBuffer());
      await engine.dispose({ clearBuffers: false });
      assert.equal(engine.getLifecycleSnapshot().cachedBufferCount, 1);
      assert.equal(engine.getLifecycleState(), 'disposed');
    } finally {
      if (originalWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = originalWindow;
      }
    }
  });
});

describe('Browser audio compatibility test matrix (PR 009)', () => {
  it('evaluates all baseline browser audio profiles and passes expectations', () => {
    const results = evaluateAudioCompatibilityMatrix(DEFAULT_BROWSER_AUDIO_PROFILES);
    assert.equal(results.length, 4);
    for (const entry of results) {
      assert.equal(entry.passed, true, `Profile ${entry.id} failed compatibility check`);
    }
  });
});

describe('DSP signal-flow architecture metadata (PR 010)', () => {
  it('exposes strictly ordered unique track-to-master DSP stages', () => {
    const stages = getDspSignalFlowStages();
    assert.equal(stages, DSP_SIGNAL_FLOW_STAGES);
    assert.equal(stages.length, 15);
    const ids = new Set<string>();
    stages.forEach((stage, index) => {
      assert.equal(stage.order, index + 1);
      assert.equal(ids.has(stage.id), false);
      ids.add(stage.id);
    });
    assert.equal(stages[0].owner, 'track');
    assert.equal(stages[stages.length - 1].owner, 'master');
  });
});
