import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILT_IN_SOUND_LIBRARY,
  SoundAuditionQueue,
  SoundLibrarySearchIndex,
  computeWaveformPeaks,
  createSoundLibraryEntry,
  filterLibraryByCategory,
  formatSampleAttributionCredits,
  normalizeTagList,
  validateLicenseForCommercialExport,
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

describe('Phase 8 soundLibrary — PR 078 license and attribution metadata', () => {
  it('blocks CC-BY-NC samples from commercial export and formats CC-BY credits', () => {
    const ccByItem = createSoundLibraryEntry({
      id: 'ext-cc-by',
      title: 'Street Field Loop',
      fileName: 'street.wav',
      url: '/samples/street.wav',
      category: 'fx',
      genre: 'Foley',
      instrument: 'Ambience',
      bpm: null,
      musicalKey: null,
      durationSec: 6.2,
      isLoop: true,
      licenseInfo: {
        license: 'cc-by-4.0',
        author: 'A. Foley',
        attributionRequired: true,
        commercialUseAllowed: true,
        sourceUrl: 'https://example.org/street',
      },
    });
    const ncItem = createSoundLibraryEntry({
      id: 'ext-nc',
      title: 'Non-Commercial Bell',
      fileName: 'bell.wav',
      url: '/samples/bell.wav',
      category: 'fx',
      genre: 'Experimental',
      instrument: 'Bell',
      bpm: null,
      musicalKey: null,
      durationSec: 2.0,
      isLoop: false,
      licenseInfo: {
        license: 'cc-by-nc-4.0',
        author: 'B. Bell',
        attributionRequired: true,
        commercialUseAllowed: false,
      },
    });

    const commercialOk = validateLicenseForCommercialExport([BUILT_IN_SOUND_LIBRARY[0], ccByItem]);
    assert.equal(commercialOk.allowed, true);
    assert.equal(commercialOk.blockedItems.length, 0);
    assert.deepEqual(commercialOk.requiredCredits, [
      'Street Field Loop by A. Foley [cc-by-4.0] (https://example.org/street)',
    ]);

    const blocked = validateLicenseForCommercialExport([ccByItem, ncItem]);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.blockedItems.length, 1);
    assert.equal(blocked.blockedItems[0].itemId, 'ext-nc');
    assert.equal(formatSampleAttributionCredits([ccByItem, ncItem]).length, 2);
  });
});

describe('Phase 8 soundLibrary — PR 079 library search indexing', () => {
  it('filters catalog entries by prefix text, BPM range, musical key, and commercial license', () => {
    const index = new SoundLibrarySearchIndex(BUILT_IN_SOUND_LIBRARY);
    const nonCommercialLoop = createSoundLibraryEntry({
      id: 'nc-loop-122',
      title: 'Private Glass Hats',
      fileName: 'private_hats.wav',
      url: '/samples/private_hats.wav',
      category: 'drums',
      genre: 'Minimal',
      instrument: 'Hi-Hat',
      bpm: 122,
      musicalKey: null,
      durationSec: 4,
      tags: ['crisp', 'minimal'],
      isLoop: true,
      licenseInfo: {
        license: 'cc-by-nc-4.0',
        author: 'C. Creator',
        attributionRequired: true,
        commercialUseAllowed: false,
      },
    });
    index.addOrUpdate(nonCommercialLoop);
    assert.equal(index.size(), 4);

    assert.deepEqual(
      index.search({ text: 'reese' }).map((i) => i.id),
      ['lib-sub-bass-fm']
    );
    assert.deepEqual(
      index.search({ minBpm: 120, maxBpm: 123, commercialOnly: true }).map((i) => i.id),
      ['lib-velvet-loop-120']
    );
    assert.deepEqual(
      index.search({ musicalKey: 'a minor', loopsOnly: true }).map((i) => i.id),
      ['lib-glass-pad-am']
    );

    assert.equal(index.remove('nc-loop-122'), true);
    assert.equal(index.size(), 3);
  });
});
