import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILT_IN_SOUND_LIBRARY,
  SoundAuditionQueue,
  computeWaveformPeaks,
  createSoundLibraryEntry,
  filterLibraryByCategory,
  normalizeTagList,
} from '../soundLibrary.ts';

describe('Phase 8 soundLibrary — PR 076 sound-library metadata and tags', () => {
  it('normalizes tags cleanly and enriches built-in catalog metadata', () => {
    assert.deepEqual(normalizeTagList([' Analog ', 'analog', 'Punchy!', '  ']), ['analog', 'punchy']);

    const entry = createSoundLibraryEntry({
      id: 's1',
      title: 'Sub Kick',
      fileName: 'sub_kick.wav',
      url: '/samples/sub_kick.wav',
      category: 'drums',
      genre: 'Techno',
      instrument: '808 Kick',
      bpm: 132,
      musicalKey: null,
      durationSec: 0.6,
      tags: ['808', 'boom'],
      isLoop: false,
    });
    assert.ok(entry.tags.includes('808'));
    assert.ok(entry.tags.includes('techno'));
    assert.equal(filterLibraryByCategory(BUILT_IN_SOUND_LIBRARY, 'bass').length, 1);
  });
});

describe('Phase 8 soundLibrary — PR 077 waveform preview and audition queue', () => {
  it('computes fixed min/max/rms waveform preview buckets cleanly', () => {
    const samples = new Float32Array([-0.8, 0.2, 0.9, -0.1, 0.4, -0.4, 0.1, 0.2]);
    const peaks = computeWaveformPeaks(samples, 4);
    assert.equal(peaks.length, 4);
    assert.equal(peaks[0].min, -0.8);
    assert.equal(peaks[1].max, 0.9);
  });

  it('cancels prior active audition on new preview and advances queued items sequentially', () => {
    let stoppedFirst = false;
    const queue = new SoundAuditionQueue();
    queue.auditionNow(BUILT_IN_SOUND_LIBRARY[0], () => {
      stoppedFirst = true;
    });
    assert.equal(queue.getActive()?.itemId, BUILT_IN_SOUND_LIBRARY[0].id);

    queue.enqueue(BUILT_IN_SOUND_LIBRARY[2]);
    queue.auditionNow(BUILT_IN_SOUND_LIBRARY[1]);
    assert.equal(stoppedFirst, true);
    assert.equal(queue.getActive()?.itemId, BUILT_IN_SOUND_LIBRARY[1].id);

    const next = queue.advanceNext();
    assert.equal(next?.itemId, BUILT_IN_SOUND_LIBRARY[2].id);
    assert.equal(queue.getPendingQueue().length, 0);
  });
});
