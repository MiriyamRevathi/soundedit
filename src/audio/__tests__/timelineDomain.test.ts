import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultEffects,
  createDefaultEq,
  createDefaultMaster,
  createDefaultSynth,
  createDefaultDrumPatterns,
  type AudioClip,
  type AudioTrack,
  type ProjectData,
} from '../../types/daw';
import {
  applyClipNonDestructiveEdit,
  applyCrossfadeBetweenClips,
  assignTrackToGroup,
  barBeatToSeconds,
  buildFolderTrackTree,
  computeClipMovePatch,
  computeClipTrimLeftPatch,
  computeClipTrimRightPatch,
  computeCrossfadeGainPair,
  createAutomationLane,
  createTrackGroup,
  deleteClipFromTracks,
  deserializeTimelineState,
  detectAdjacentClipOverlap,
  duplicateClipInTracks,
  evaluateAutomationLaneAtTime,
  formatBarBeatPosition,
  formatTimecodeMs,
  getGridStepSeconds,
  MIN_CLIP_DURATION_SEC,
  removeAutomationPoint,
  resetClipNonDestructiveEdits,
  rippleDeleteRange,
  rippleInsertGap,
  secondsToBarBeat,
  selectClipsInRange,
  serializeTimelineState,
  snapSecondsToMusicalGrid,
  splitClipInTracks,
  toggleGroupCollapsed,
  updateClipInTracks,
  upsertAutomationPoint,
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

describe('Deterministic clip move and trim operations (PR 022)', () => {
  it('clamps move at 0, right trim within sourceDuration, and left trim within offset/duration bounds', () => {
    assert.deepEqual(computeClipMovePatch(2.0, -5.0), { startTime: 0 });
    assert.deepEqual(computeClipMovePatch(1.2, 0.7, (s) => Math.round(s * 2) / 2), { startTime: 2 });

    assert.deepEqual(computeClipTrimRightPatch(1.0, 3.0, 5.0, 10.0), { duration: 4.0 });
    assert.deepEqual(computeClipTrimRightPatch(1.0, 3.0, 5.0, -10.0), { duration: MIN_CLIP_DURATION_SEC });

    const leftForward = computeClipTrimLeftPatch(2.0, 0.5, 4.0, 1.25);
    assert.deepEqual(leftForward, { startTime: 3.25, offset: 1.75, duration: 2.75 });

    const leftClampedToOffset = computeClipTrimLeftPatch(2.0, 0.5, 4.0, -3.0);
    assert.deepEqual(leftClampedToOffset, { startTime: 1.5, offset: 0, duration: 4.5 });

    const leftClampedToMinDur = computeClipTrimLeftPatch(2.0, 0.5, 4.0, 10.0);
    assert.deepEqual(leftClampedToMinDur, {
      startTime: 5.9,
      offset: 4.4,
      duration: MIN_CLIP_DURATION_SEC,
    });
  });
});

describe('Non-destructive clip edit metadata (PR 023)', () => {
  it('applies clamped non-destructive edits without mutating source asset fields and supports reset', () => {
    const clip = makeClip();
    const edited = applyClipNonDestructiveEdit(
      clip,
      { reversed: true, playbackRate: 10, pitchSemitones: -40, regionMuted: true },
      'Reverse & Pitch'
    );
    assert.equal(edited.fileName, clip.fileName);
    assert.equal(edited.sourceDuration, clip.sourceDuration);
    assert.equal(edited.edits?.reversed, true);
    assert.equal(edited.edits?.playbackRate, 4);
    assert.equal(edited.edits?.pitchSemitones, -24);
    assert.equal(edited.edits?.regionMuted, true);
    assert.deepEqual(edited.edits?.editHistory, ['Reverse & Pitch']);
    assert.equal(clip.edits, undefined);

    const reset = resetClipNonDestructiveEdits(edited);
    assert.equal(reset.edits, undefined);
  });
});

describe('Crossfade clip boundaries (PR 024)', () => {
  it('computes equal-power and linear gain pairs and applies symmetric crossfade fades', () => {
    const [outMid, inMid] = computeCrossfadeGainPair(0.5, 'equal-power');
    assert.ok(Math.abs(outMid * outMid + inMid * inMid - 1) < 1e-6);
    assert.deepEqual(computeCrossfadeGainPair(0.25, 'linear'), [0.75, 0.25]);

    const c1 = makeClip({ id: 'c1', startTime: 0, duration: 2.0 });
    const c2 = makeClip({ id: 'c2', startTime: 2.0, duration: 2.0 });
    assert.equal(detectAdjacentClipOverlap(c1, c2), null);

    const res = applyCrossfadeBetweenClips([c1, c2], 'c1', 'c2', 0.4, 'equal-power');
    assert.equal(res.spec.durationSec, 0.4);
    assert.equal(res.spec.startSec, 1.6);
    assert.equal(res.clips[0].fadeOut, 0.4);
    assert.equal(res.clips[1].fadeIn, 0.4);
    assert.equal(res.clips[1].startTime, 1.6);

    const overlap = detectAdjacentClipOverlap(res.clips[0], res.clips[1]);
    assert.ok(overlap);
    assert.equal(overlap.overlapSec, 0.4);
  });
});

describe('Tempo-aware musical grid snapping (PR 025)', () => {
  it('computes division step sizes and snaps seconds across meters and triplet grids', () => {
    assert.equal(getGridStepSeconds(120, [4, 4], '1/4'), 0.5);
    assert.equal(getGridStepSeconds(120, [4, 4], '1/8'), 0.25);
    assert.equal(getGridStepSeconds(120, [4, 4], '1/16'), 0.125);
    assert.equal(getGridStepSeconds(120, [3, 4], '1/1'), 1.5);
    assert.ok(Math.abs(getGridStepSeconds(120, [4, 4], 'triplet-8') - 1 / 6) < 1e-9);

    assert.equal(snapSecondsToMusicalGrid(0.38, 120, [4, 4], '1/8', true), 0.5);
    assert.equal(snapSecondsToMusicalGrid(0.38, 120, [4, 4], '1/8', false), 0.38);
    assert.equal(snapSecondsToMusicalGrid(-1, 120, [4, 4], '1/4', true), 0);
  });
});

describe('Timecode and bar-beat conversion utilities (PR 026)', () => {
  it('converts between seconds and bar:beat:sixteenth and formats timecodes cleanly', () => {
    assert.equal(formatBarBeatPosition(0, 120, [4, 4]), '001:1:1');
    assert.equal(formatBarBeatPosition(2.0, 120, [4, 4]), '002:1:1');
    assert.equal(formatBarBeatPosition(1.5, 120, [3, 4]), '002:1:1');

    const pos = secondsToBarBeat(2.625, 120, [4, 4]);
    assert.equal(pos.bar, 2);
    assert.equal(pos.beat, 2);
    assert.equal(pos.sixteenth, 2);
    assert.equal(barBeatToSeconds(pos, 120, [4, 4]), 2.625);

    assert.equal(formatTimecodeMs(62.345).formatted, '01:02.345');
    assert.equal(formatTimecodeMs(-5).formatted, '00:00.000');
  });
});

describe('Track grouping and folder tracks (PR 027)', () => {
  it('creates groups, assigns tracks, toggles folder collapse, and builds folder tree', () => {
    const t1 = makeTrack([], 't1');
    const t2 = makeTrack([], 't2');
    const { groups, createdGroup } = createTrackGroup([], 'Drums Bus', '#F472B6', 'grp-drums');
    assert.equal(createdGroup.id, 'grp-drums');

    const assigned = assignTrackToGroup([t1, t2], groups, 't1', 'grp-drums');
    assert.throws(() => assignTrackToGroup(assigned, groups, 't2', 'missing'), /not found/i);

    const treeOpen = buildFolderTrackTree(assigned, groups);
    assert.equal(treeOpen.folders[0].tracks.length, 1);
    assert.equal(treeOpen.folders[0].visibleTracks.length, 1);
    assert.equal(treeOpen.ungrouped.length, 1);

    const collapsedGroups = toggleGroupCollapsed(groups, 'grp-drums');
    const treeCollapsed = buildFolderTrackTree(assigned, collapsedGroups);
    assert.equal(treeCollapsed.folders[0].tracks.length, 1);
    assert.equal(treeCollapsed.folders[0].visibleTracks.length, 0);
  });
});

describe('Ripple edit and range selection (PR 028)', () => {
  it('selects clips intersecting range, ripple-deletes middle hole, and ripple-inserts gap', () => {
    const c1 = makeClip({ id: 'c1', startTime: 0, offset: 0, duration: 4 });
    const c2 = makeClip({ id: 'c2', startTime: 5, offset: 0, duration: 2 });
    const tracks = [makeTrack([c1, c2])];

    const selected = selectClipsInRange(tracks, { startSec: 1.5, endSec: 5.5 });
    assert.equal(selected.length, 2);

    const afterDelete = rippleDeleteRange(tracks, { startSec: 1, endSec: 3 }, () => 'c1-right');
    assert.equal(afterDelete[0].clips.length, 3);
    assert.equal(afterDelete[0].clips[0].duration, 1);
    assert.equal(afterDelete[0].clips[1].startTime, 1);
    assert.equal(afterDelete[0].clips[1].offset, 3);
    assert.equal(afterDelete[0].clips[1].duration, 1);
    assert.equal(afterDelete[0].clips[2].startTime, 3);

    const afterInsert = rippleInsertGap(afterDelete, 1, 2, undefined, () => 'c-gap');
    assert.equal(afterInsert[0].clips[0].startTime, 0);
    assert.equal(afterInsert[0].clips[1].startTime, 3);
    assert.equal(afterInsert[0].clips[2].startTime, 5);
  });
});

describe('Timeline automation lanes (PR 029)', () => {
  it('sorts points, interpolates linearly, clamps targets, and respects enabled flag', () => {
    let lane = createAutomationLane('t1', 'volume');
    assert.equal(evaluateAutomationLaneAtTime(lane, 1.0, 0.8), 0.8);

    lane = upsertAutomationPoint(lane, 4.0, 1.0);
    lane = upsertAutomationPoint(lane, 0.0, 0.0);
    lane = upsertAutomationPoint(lane, 2.0, 0.5);
    assert.equal(lane.points.length, 3);

    assert.equal(evaluateAutomationLaneAtTime(lane, 1.0, 0.8), 0.25);
    assert.equal(evaluateAutomationLaneAtTime(lane, 3.0, 0.8), 0.75);
    assert.equal(evaluateAutomationLaneAtTime(lane, 10.0, 0.8), 1.0);

    lane = upsertAutomationPoint(lane, 4.0, 3.0); // clamps volume to 1.5
    assert.equal(evaluateAutomationLaneAtTime(lane, 4.0, 0.8), 1.5);

    const disabled = { ...lane, enabled: false };
    assert.equal(evaluateAutomationLaneAtTime(disabled, 1.0, 0.75), 0.75);

    const removed = removeAutomationPoint(lane, 2.0);
    assert.equal(removed.points.length, 2);
  });
});

describe('Timeline serialization regression tests (PR 030)', () => {
  it('round-trips clips, non-destructive edits, automation lanes, and groups cleanly', () => {
    const editedClip = applyClipNonDestructiveEdit(
      makeClip({ id: 'c-edit' }),
      { reversed: true, playbackRate: 1.25 },
      'Half-time tweak'
    );
    let volLane = createAutomationLane('t1', 'volume');
    volLane = upsertAutomationPoint(volLane, 0, 0.4);
    volLane = upsertAutomationPoint(volLane, 2, 1.0);

    const track = { ...makeTrack([editedClip], 't1'), groupId: 'g1', automationLanes: [volLane] };
    const { groups } = createTrackGroup([], 'Synths', '#A78BFA', 'g1');

    const project: ProjectData = {
      schemaVersion: 2,
      id: 'proj-serial',
      name: 'Serialization Test',
      description: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      bpm: 112,
      timeSignature: [4, 4],
      sampleRate: 44100,
      loopEnabled: true,
      loopStart: 1,
      loopEnd: 9,
      tracks: [track],
      groups,
      master: createDefaultMaster(),
      synth: createDefaultSynth(),
      midiNotes: [],
      drumPatterns: createDefaultDrumPatterns(),
      activeDrumPatternId: 'pat-a',
    };

    const json = serializeTimelineState(project);
    const restored = deserializeTimelineState(json);
    assert.equal(restored.bpm, 112);
    assert.equal(restored.loopEnabled, true);
    assert.equal(restored.groups[0].id, 'g1');
    assert.equal(restored.tracks[0].clips[0].edits?.reversed, true);
    assert.equal(restored.tracks[0].automationLanes?.[0].points.length, 2);

    assert.throws(() => deserializeTimelineState('{broken'), /malformed/i);
    assert.throws(() => deserializeTimelineState('{}'), /tracks array/i);
  });
});
