import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { SoundForgeAudioEngine } from '../audioEngine';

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
