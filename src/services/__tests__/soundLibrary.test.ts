import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILT_IN_SOUND_LIBRARY,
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
