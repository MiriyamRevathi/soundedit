import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultEffects,
  createDefaultEq,
  type AudioClip,
  type AudioTrack,
} from '../../types/daw';
import {
  deleteClipFromTracks,
  duplicateClipInTracks,
  splitClipInTracks,
  updateClipInTracks,
} from '../timelineDomain';

function makeClip(overrides: Partial<AudioClip> = {}): AudioClip {
  return {
    id: 'clip-1',
    name: 'Bass Line',
    fileName: 'bass.wav',
    sourceType: 'project',
    startTime: 1,
    offset: 0.5,
    duration: 4,
    sourceDuration: 8,
    fadeIn: 0.1,
    fadeOut: 0.2,
    gain: 1,
    color: '#A78BFA',
    ...overrides,
  };
}

function makeTrack(clips: AudioClip[] = [makeClip()], id = 'track-1'): AudioTrack {
  return {
    id,
    name: 'Track 1',
    color: '#A78BFA',
    volume: 0.85,
    pan: 0,
    muted: false,
    solo: false,
    armed: false,
    groupId: null,
    eq: createDefaultEq(),
    effects: createDefaultEffects(),
    clips,
  };
}

describe('Timeline domain layer extraction (PR 021)', () => {
  it('splits, duplicates, updates, and deletes clips without mutating input arrays', () => {
    const original = [makeTrack()];

    const split = splitClipInTracks(original, 'track-1', 'clip-1', 1.5, () => 'clip-2');
    assert.equal(split.createdClipId, 'clip-2');
    assert.equal(split.tracks[0].clips.length, 2);
    assert.equal(split.tracks[0].clips[0].duration, 1.5);
    assert.equal(split.tracks[0].clips[1].startTime, 2.5);
    assert.equal(split.tracks[0].clips[1].offset, 2.0);
    assert.equal(split.tracks[0].clips[1].duration, 2.5);
    assert.equal(original[0].clips.length, 1);

    const noSplit = splitClipInTracks(original, 'track-1', 'clip-1', 0.02);
    assert.equal(noSplit.createdClipId, null);

    const dup = duplicateClipInTracks(original, 'track-1', 'clip-1', () => 'clip-dup');
    assert.equal(dup.createdClipId, 'clip-dup');
    assert.equal(dup.tracks[0].clips[1].startTime, 5);

    const updated = updateClipInTracks(dup.tracks, 'track-1', 'clip-dup', { gain: 0.5 });
    assert.equal(updated[0].clips[1].gain, 0.5);

    const deleted = deleteClipFromTracks(updated, 'track-1', 'clip-dup');
    assert.equal(deleted[0].clips.length, 1);
  });
});
