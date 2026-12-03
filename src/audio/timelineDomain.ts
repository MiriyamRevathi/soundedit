import type {
  AudioClip,
  AudioTrack,
  AutomationLane,
  AutomationPoint,
  AutomationTarget,
  BarBeatPosition,
  ClipCrossfadeSpec,
  ClipEditMetadata,
  CrossfadeCurve,
  FolderTrackNode,
  GridDivision,
  ProjectData,
  TimecodeParts,
  TimelineRangeSelection,
  TimelineSerializationSnapshot,
  TrackGroup,
} from '../types/daw';

export const MIN_CLIP_DURATION_SEC = 0.1;

function roundMs(sec: number): number {
  return Number(sec.toFixed(3));
}

export function computeClipMovePatch(
  origStartTime: number,
  deltaSec: number,
  snapFn: (sec: number) => number = (s) => s
): Pick<AudioClip, 'startTime'> {
  const safeStart = Number.isFinite(origStartTime) ? origStartTime : 0;
  const safeDelta = Number.isFinite(deltaSec) ? deltaSec : 0;
  const nextStart = Math.max(0, snapFn(safeStart + safeDelta));
  return { startTime: roundMs(nextStart) };
}

export function computeClipTrimRightPatch(
  origOffset: number,
  origDuration: number,
  sourceDuration: number,
  deltaSec: number,
  snapFn: (sec: number) => number = (s) => s
): Pick<AudioClip, 'duration'> {
  const safeOffset = Math.max(0, Number.isFinite(origOffset) ? origOffset : 0);
  const safeSourceDur = Math.max(MIN_CLIP_DURATION_SEC, Number.isFinite(sourceDuration) ? sourceDuration : origDuration);
  const maxDur = Math.max(MIN_CLIP_DURATION_SEC, safeSourceDur - safeOffset);
  const safeDelta = Number.isFinite(deltaSec) ? deltaSec : 0;
  const nextDur = Math.max(MIN_CLIP_DURATION_SEC, Math.min(maxDur, snapFn(origDuration + safeDelta)));
  return { duration: roundMs(nextDur) };
}

export function computeClipTrimLeftPatch(
  origStartTime: number,
  origOffset: number,
  origDuration: number,
  deltaSec: number,
  snapFn: (sec: number) => number = (s) => s
): Pick<AudioClip, 'startTime' | 'offset' | 'duration'> {
  const safeStart = Math.max(0, Number.isFinite(origStartTime) ? origStartTime : 0);
  const safeOffset = Math.max(0, Number.isFinite(origOffset) ? origOffset : 0);
  const safeDur = Math.max(MIN_CLIP_DURATION_SEC, Number.isFinite(origDuration) ? origDuration : MIN_CLIP_DURATION_SEC);
  const safeDelta = Number.isFinite(deltaSec) ? deltaSec : 0;

  const clampedDt = Math.max(-safeOffset, Math.min(safeDur - MIN_CLIP_DURATION_SEC, safeDelta));
  const nextStart = Math.max(0, snapFn(safeStart + clampedDt));
  const actualDt = Math.max(-safeOffset, Math.min(safeDur - MIN_CLIP_DURATION_SEC, nextStart - safeStart));
  const finalStart = Math.max(0, safeStart + actualDt);
  const nextOffset = Math.max(0, safeOffset + actualDt);
  const nextDur = Math.max(MIN_CLIP_DURATION_SEC, safeDur - actualDt);

  return {
    startTime: roundMs(finalStart),
    offset: roundMs(nextOffset),
    duration: roundMs(nextDur),
  };
}

export function updateClipInTracks(
  tracks: readonly AudioTrack[],
  trackId: string,
  clipId: string,
  patch: Partial<AudioClip>
): AudioTrack[] {
  return tracks.map((t) =>
    t.id === trackId
      ? { ...t, clips: t.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)) }
      : t
  );
}

export function splitClipInTracks(
  tracks: readonly AudioTrack[],
  trackId: string,
  clipId: string,
  splitLocalSec: number,
  createId: () => string = () => `clip-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`
): { tracks: AudioTrack[]; createdClipId: string | null } {
  let createdClipId: string | null = null;
  const nextTracks = tracks.map((t) => {
    if (t.id !== trackId) return t;
    const idx = t.clips.findIndex((c) => c.id === clipId);
    if (idx === -1) return t;
    const clip = t.clips[idx];
    if (!Number.isFinite(splitLocalSec) || splitLocalSec <= 0.08 || splitLocalSec >= clip.duration - 0.08) {
      return t;
    }

    const first: AudioClip = {
      ...clip,
      duration: Number(splitLocalSec.toFixed(3)),
      fadeOut: Math.min(clip.fadeOut, 0.02),
    };
    const secondId = createId();
    const second: AudioClip = {
      ...clip,
      id: secondId,
      name: `${clip.name} (2)`,
      startTime: Number((clip.startTime + splitLocalSec).toFixed(3)),
      offset: Number((clip.offset + splitLocalSec).toFixed(3)),
      duration: Number((clip.duration - splitLocalSec).toFixed(3)),
      fadeIn: 0.01,
    };
    createdClipId = secondId;
    const nextClips = [...t.clips];
    nextClips.splice(idx, 1, first, second);
    return { ...t, clips: nextClips };
  });

  return { tracks: nextTracks, createdClipId };
}

export function duplicateClipInTracks(
  tracks: readonly AudioTrack[],
  trackId: string,
  clipId: string,
  createId: () => string = () => `clip-${Date.now()}`
): { tracks: AudioTrack[]; createdClipId: string | null } {
  let createdClipId: string | null = null;
  const nextTracks = tracks.map((t) => {
    if (t.id !== trackId) return t;
    const orig = t.clips.find((c) => c.id === clipId);
    if (!orig) return t;
    const copyId = createId();
    const copy: AudioClip = {
      ...orig,
      id: copyId,
      name: `${orig.name} Copy`,
      startTime: Number((orig.startTime + orig.duration).toFixed(3)),
    };
    createdClipId = copyId;
    return { ...t, clips: [...t.clips, copy] };
  });
  return { tracks: nextTracks, createdClipId };
}

export function deleteClipFromTracks(
  tracks: readonly AudioTrack[],
  trackId: string,
  clipId: string
): AudioTrack[] {
  return tracks.map((t) =>
    t.id === trackId ? { ...t, clips: t.clips.filter((c) => c.id !== clipId) } : t
  );
}

export function splitClipInProject(
  project: ProjectData,
  trackId: string,
  clipId: string,
  splitLocalSec: number,
  createId?: () => string
): { project: ProjectData; createdClipId: string | null } {
  const res = splitClipInTracks(project.tracks, trackId, clipId, splitLocalSec, createId);
  return {
    project: { ...project, tracks: res.tracks },
    createdClipId: res.createdClipId,
  };
}

export function applyClipNonDestructiveEdit(
  clip: AudioClip,
  patch: Partial<Omit<ClipEditMetadata, 'editHistory'>>,
  historyLabel?: string
): AudioClip {
  const prev = clip.edits ?? {};
  const nextRate =
    patch.playbackRate !== undefined && Number.isFinite(patch.playbackRate)
      ? Math.max(0.25, Math.min(4, patch.playbackRate))
      : prev.playbackRate;
  const nextPitch =
    patch.pitchSemitones !== undefined && Number.isFinite(patch.pitchSemitones)
      ? Math.max(-24, Math.min(24, patch.pitchSemitones))
      : prev.pitchSemitones;
  const history = [...(prev.editHistory ?? [])];
  if (historyLabel) {
    history.push(historyLabel);
  }
  return {
    ...clip,
    edits: {
      ...prev,
      ...patch,
      ...(nextRate !== undefined ? { playbackRate: nextRate } : {}),
      ...(nextPitch !== undefined ? { pitchSemitones: nextPitch } : {}),
      editHistory: history.slice(-50),
    },
  };
}

export function resetClipNonDestructiveEdits(clip: AudioClip): AudioClip {
  const { edits: _removed, ...rest } = clip;
  return { ...rest };
}

export function computeCrossfadeGainPair(
  progress: number,
  curve: CrossfadeCurve = 'equal-power'
): [number, number] {
  const t = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  if (curve === 'linear') {
    return [1 - t, t];
  }
  const angle = t * (Math.PI / 2);
  return [Math.cos(angle), Math.sin(angle)];
}

export function detectAdjacentClipOverlap(
  left: AudioClip,
  right: AudioClip
): { overlapSec: number; startSec: number } | null {
  const leftEnd = left.startTime + left.duration;
  const rightEnd = right.startTime + right.duration;
  const startSec = Math.max(left.startTime, right.startTime);
  const endSec = Math.min(leftEnd, rightEnd);
  if (endSec <= startSec) {
    return null;
  }
  return {
    overlapSec: roundMs(endSec - startSec),
    startSec: roundMs(startSec),
  };
}

export function applyCrossfadeBetweenClips(
  clips: readonly AudioClip[],
  leftClipId: string,
  rightClipId: string,
  requestedSec = 0.25,
  curve: CrossfadeCurve = 'equal-power'
): { clips: AudioClip[]; spec: ClipCrossfadeSpec } {
  const left = clips.find((c) => c.id === leftClipId);
  const right = clips.find((c) => c.id === rightClipId);
  if (!left || !right) {
    throw new Error('Both left and right clips must exist on the track to create a crossfade');
  }
  if (left.id === right.id) {
    throw new Error('Cannot crossfade a clip with itself');
  }

  const orderedLeft = left.startTime <= right.startTime ? left : right;
  const orderedRight = orderedLeft === left ? right : left;
  const maxSafeFade = Math.min(orderedLeft.duration, orderedRight.duration) * 0.45;
  const existing = detectAdjacentClipOverlap(orderedLeft, orderedRight);
  const durationSec = roundMs(
    Math.max(0.02, Math.min(maxSafeFade, existing ? existing.overlapSec : requestedSec))
  );

  const rightStart = existing ? orderedRight.startTime : Math.max(0, roundMs(orderedLeft.startTime + orderedLeft.duration - durationSec));
  const spec: ClipCrossfadeSpec = {
    leftClipId: orderedLeft.id,
    rightClipId: orderedRight.id,
    startSec: roundMs(rightStart),
    durationSec,
    curve,
  };

  const nextClips = clips.map((c) => {
    if (c.id === orderedLeft.id) {
      return { ...c, fadeOut: durationSec };
    }
    if (c.id === orderedRight.id) {
      return { ...c, startTime: spec.startSec, fadeIn: durationSec };
    }
    return c;
  });

  return { clips: nextClips, spec };
}

export function normalizeBpm(bpm: number): number {
  if (!Number.isFinite(bpm)) return 120;
  return Math.max(40, Math.min(240, bpm));
}

export function getGridStepSeconds(
  bpm: number,
  timeSignature: readonly [number, number] = [4, 4],
  division: GridDivision = '1/8'
): number {
  const safeBpm = normalizeBpm(bpm);
  const numerator = Number.isFinite(timeSignature[0]) && timeSignature[0] > 0 ? timeSignature[0] : 4;
  const denominator = Number.isFinite(timeSignature[1]) && timeSignature[1] > 0 ? timeSignature[1] : 4;
  const beatSec = (60 / safeBpm) * (4 / denominator);

  switch (division) {
    case '1/1':
      return beatSec * numerator;
    case '1/2':
      return beatSec * 2;
    case '1/4':
      return beatSec;
    case '1/8':
      return beatSec / 2;
    case '1/16':
      return beatSec / 4;
    case '1/32':
      return beatSec / 8;
    case 'triplet-8':
      return beatSec / 3;
    default:
      return beatSec / 2;
  }
}

export function snapSecondsToMusicalGrid(
  sec: number,
  bpm: number,
  timeSignature: readonly [number, number] = [4, 4],
  division: GridDivision = '1/8',
  enabled = true
): number {
  const safeSec = Math.max(0, Number.isFinite(sec) ? sec : 0);
  if (!enabled) return safeSec;
  const step = getGridStepSeconds(bpm, timeSignature, division);
  if (step <= 0) return safeSec;
  return Math.max(0, Math.round(safeSec / step) * step);
}

export function secondsToBarBeat(
  sec: number,
  bpm: number,
  timeSignature: readonly [number, number] = [4, 4]
): BarBeatPosition {
  const safeSec = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const safeBpm = normalizeBpm(bpm);
  const numerator = Number.isFinite(timeSignature[0]) && timeSignature[0] > 0 ? Math.floor(timeSignature[0]) : 4;
  const denominator = Number.isFinite(timeSignature[1]) && timeSignature[1] > 0 ? timeSignature[1] : 4;
  const beatSec = (60 / safeBpm) * (4 / denominator);
  const totalBeats = safeSec / beatSec;
  const totalSixteenths = Math.floor(totalBeats * 4 + 1e-9);
  const sixteenthsPerBar = numerator * 4;

  const bar = Math.floor(totalSixteenths / sixteenthsPerBar) + 1;
  const withinBarSixteenths = totalSixteenths % sixteenthsPerBar;
  const beat = Math.floor(withinBarSixteenths / 4) + 1;
  const sixteenth = (withinBarSixteenths % 4) + 1;

  return {
    bar,
    beat,
    sixteenth,
    totalBeats: roundMs(totalBeats),
  };
}

export function barBeatToSeconds(
  pos: Pick<BarBeatPosition, 'bar' | 'beat' | 'sixteenth'>,
  bpm: number,
  timeSignature: readonly [number, number] = [4, 4]
): number {
  const safeBpm = normalizeBpm(bpm);
  const numerator = Number.isFinite(timeSignature[0]) && timeSignature[0] > 0 ? Math.floor(timeSignature[0]) : 4;
  const denominator = Number.isFinite(timeSignature[1]) && timeSignature[1] > 0 ? timeSignature[1] : 4;
  const beatSec = (60 / safeBpm) * (4 / denominator);

  const barIdx = Math.max(0, Math.floor((pos.bar || 1) - 1));
  const beatIdx = Math.max(0, Math.floor((pos.beat || 1) - 1));
  const sixIdx = Math.max(0, Math.floor((pos.sixteenth || 1) - 1));
  const beats = barIdx * numerator + beatIdx + sixIdx / 4;
  return roundMs(beats * beatSec);
}

export function formatBarBeatPosition(
  sec: number,
  bpm: number,
  timeSignature: readonly [number, number] = [4, 4]
): string {
  const p = secondsToBarBeat(sec, bpm, timeSignature);
  return `${String(p.bar).padStart(3, '0')}:${p.beat}:${p.sixteenth}`;
}

export function formatTimecodeMs(sec: number): TimecodeParts {
  const safeMs = Math.max(0, Math.round((Number.isFinite(sec) ? sec : 0) * 1000));
  const minutes = Math.floor(safeMs / 60000);
  const seconds = Math.floor((safeMs % 60000) / 1000);
  const millis = safeMs % 1000;
  const formatted = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(
    millis
  ).padStart(3, '0')}`;
  return { minutes, seconds, millis, formatted };
}

export function createTrackGroup(
  groups: readonly TrackGroup[],
  name: string,
  color = '#A78BFA',
  id = `group-${Date.now()}-${groups.length + 1}`
): { groups: TrackGroup[]; createdGroup: TrackGroup } {
  const cleanName = String(name || 'Group Bus').trim() || 'Group Bus';
  const createdGroup: TrackGroup = {
    id,
    name: cleanName,
    color,
    volume: 1,
    muted: false,
    collapsed: false,
  };
  return {
    groups: [...groups, createdGroup],
    createdGroup,
  };
}

export function assignTrackToGroup(
  tracks: readonly AudioTrack[],
  groups: readonly TrackGroup[],
  trackId: string,
  groupId: string | null
): AudioTrack[] {
  if (groupId !== null && !groups.some((g) => g.id === groupId)) {
    throw new Error(`Track group not found: ${groupId}`);
  }
  return tracks.map((t) => (t.id === trackId ? { ...t, groupId } : t));
}

export function toggleGroupCollapsed(groups: readonly TrackGroup[], groupId: string): TrackGroup[] {
  return groups.map((g) => (g.id === groupId ? { ...g, collapsed: !g.collapsed } : g));
}

export function buildFolderTrackTree(
  tracks: readonly AudioTrack[],
  groups: readonly TrackGroup[]
): { folders: FolderTrackNode[]; ungrouped: AudioTrack[] } {
  const validGroupIds = new Set(groups.map((g) => g.id));
  const folders: FolderTrackNode[] = groups.map((group) => {
    const children = tracks.filter((t) => t.groupId === group.id);
    return {
      group,
      tracks: children,
      visibleTracks: group.collapsed ? [] : children,
    };
  });
  const ungrouped = tracks.filter((t) => !t.groupId || !validGroupIds.has(t.groupId));
  return { folders, ungrouped };
}

export function selectClipsInRange(
  tracks: readonly AudioTrack[],
  range: TimelineRangeSelection
): Array<{ trackId: string; clip: AudioClip }> {
  const startSec = Math.max(0, Math.min(range.startSec, range.endSec));
  const endSec = Math.max(startSec, Math.max(range.startSec, range.endSec));
  if (endSec <= startSec) return [];
  const trackFilter = range.trackIds ? new Set(range.trackIds) : null;

  const hits: Array<{ trackId: string; clip: AudioClip }> = [];
  for (const track of tracks) {
    if (trackFilter && !trackFilter.has(track.id)) continue;
    for (const clip of track.clips) {
      const clipEnd = clip.startTime + clip.duration;
      if (clipEnd > startSec && clip.startTime < endSec) {
        hits.push({ trackId: track.id, clip });
      }
    }
  }
  return hits;
}

export function rippleDeleteRange(
  tracks: readonly AudioTrack[],
  range: TimelineRangeSelection,
  createId: () => string = () => `clip-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`
): AudioTrack[] {
  const startSec = Math.max(0, Math.min(range.startSec, range.endSec));
  const endSec = Math.max(startSec, Math.max(range.startSec, range.endSec));
  const gap = roundMs(endSec - startSec);
  if (gap <= 0) return [...tracks];
  const trackFilter = range.trackIds ? new Set(range.trackIds) : null;

  return tracks.map((track) => {
    if (trackFilter && !trackFilter.has(track.id)) return track;
    const nextClips: AudioClip[] = [];

    for (const clip of track.clips) {
      const clipStart = clip.startTime;
      const clipEnd = clip.startTime + clip.duration;

      if (clipEnd <= startSec) {
        nextClips.push(clip);
      } else if (clipStart >= endSec) {
        nextClips.push({ ...clip, startTime: roundMs(Math.max(0, clipStart - gap)) });
      } else if (clipStart >= startSec && clipEnd <= endSec) {
        // Fully inside deleted range -> removed
        continue;
      } else if (clipStart < startSec && clipEnd > endSec) {
        // Range cuts a hole inside the clip -> split into left + shifted right
        const leftDur = roundMs(startSec - clipStart);
        const rightOffsetDelta = roundMs(endSec - clipStart);
        const rightDur = roundMs(clipEnd - endSec);
        if (leftDur >= MIN_CLIP_DURATION_SEC) {
          nextClips.push({ ...clip, duration: leftDur });
        }
        if (rightDur >= MIN_CLIP_DURATION_SEC) {
          nextClips.push({
            ...clip,
            id: createId(),
            name: `${clip.name} (2)`,
            startTime: roundMs(startSec),
            offset: roundMs(clip.offset + rightOffsetDelta),
            duration: rightDur,
          });
        }
      } else if (clipStart < startSec) {
        // Overlaps left boundary -> trim right edge
        const leftDur = roundMs(startSec - clipStart);
        if (leftDur >= MIN_CLIP_DURATION_SEC) {
          nextClips.push({ ...clip, duration: leftDur });
        }
      } else {
        // Overlaps right boundary -> trim left edge and shift to startSec
        const trimDelta = roundMs(endSec - clipStart);
        const nextDur = roundMs(clip.duration - trimDelta);
        if (nextDur >= MIN_CLIP_DURATION_SEC) {
          nextClips.push({
            ...clip,
            startTime: roundMs(startSec),
            offset: roundMs(clip.offset + trimDelta),
            duration: nextDur,
          });
        }
      }
    }

    return { ...track, clips: nextClips };
  });
}

export function rippleInsertGap(
  tracks: readonly AudioTrack[],
  atSec: number,
  gapSec: number,
  trackIds?: readonly string[],
  createId: () => string = () => `clip-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`
): AudioTrack[] {
  const safeAt = Math.max(0, Number.isFinite(atSec) ? atSec : 0);
  const safeGap = Math.max(0, Number.isFinite(gapSec) ? gapSec : 0);
  if (safeGap <= 0) return [...tracks];
  const trackFilter = trackIds ? new Set(trackIds) : null;

  return tracks.map((track) => {
    if (trackFilter && !trackFilter.has(track.id)) return track;
    const nextClips: AudioClip[] = [];

    for (const clip of track.clips) {
      const clipEnd = clip.startTime + clip.duration;
      if (clipEnd <= safeAt) {
        nextClips.push(clip);
      } else if (clip.startTime >= safeAt) {
        nextClips.push({ ...clip, startTime: roundMs(clip.startTime + safeGap) });
      } else {
        const leftDur = roundMs(safeAt - clip.startTime);
        const rightDur = roundMs(clip.duration - leftDur);
        if (leftDur >= MIN_CLIP_DURATION_SEC) {
          nextClips.push({ ...clip, duration: leftDur });
        }
        if (rightDur >= MIN_CLIP_DURATION_SEC) {
          nextClips.push({
            ...clip,
            id: createId(),
            name: `${clip.name} (2)`,
            startTime: roundMs(safeAt + safeGap),
            offset: roundMs(clip.offset + leftDur),
            duration: rightDur,
          });
        }
      }
    }

    return { ...track, clips: nextClips };
  });
}

export function clampAutomationValue(target: AutomationTarget, value: number): number {
  const safe = Number.isFinite(value) ? value : 0;
  if (target === 'pan') {
    return Math.max(-1, Math.min(1, safe));
  }
  return Math.max(0, Math.min(1.5, safe));
}

export function createAutomationLane(
  trackId: string,
  target: AutomationTarget,
  id = `auto-${trackId}-${target}`
): AutomationLane {
  return {
    id,
    trackId,
    target,
    enabled: true,
    points: [],
  };
}

export function upsertAutomationPoint(
  lane: AutomationLane,
  timeSec: number,
  value: number
): AutomationLane {
  const safeTime = roundMs(Math.max(0, Number.isFinite(timeSec) ? timeSec : 0));
  const safeValue = clampAutomationValue(lane.target, value);
  const filtered = lane.points.filter((p) => Math.abs(p.timeSec - safeTime) > 0.001);
  const nextPoints: AutomationPoint[] = [...filtered, { timeSec: safeTime, value: safeValue }].sort(
    (a, b) => a.timeSec - b.timeSec
  );
  return { ...lane, points: nextPoints };
}

export function removeAutomationPoint(
  lane: AutomationLane,
  timeSec: number,
  toleranceSec = 0.01
): AutomationLane {
  return {
    ...lane,
    points: lane.points.filter((p) => Math.abs(p.timeSec - timeSec) > toleranceSec),
  };
}

export function evaluateAutomationLaneAtTime(
  lane: AutomationLane,
  timeSec: number,
  fallbackValue: number
): number {
  if (!lane.enabled || lane.points.length === 0) {
    return clampAutomationValue(lane.target, fallbackValue);
  }
  const safeTime = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
  const sorted = [...lane.points].sort((a, b) => a.timeSec - b.timeSec);
  if (safeTime <= sorted[0].timeSec) {
    return clampAutomationValue(lane.target, sorted[0].value);
  }
  const last = sorted[sorted.length - 1];
  if (safeTime >= last.timeSec) {
    return clampAutomationValue(lane.target, last.value);
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (safeTime >= a.timeSec && safeTime <= b.timeSec) {
      const span = b.timeSec - a.timeSec;
      if (span <= 0) return clampAutomationValue(lane.target, b.value);
      const t = (safeTime - a.timeSec) / span;
      return clampAutomationValue(lane.target, a.value + (b.value - a.value) * t);
    }
  }
  return clampAutomationValue(lane.target, fallbackValue);
}

export function serializeTimelineState(
  project: Pick<
    ProjectData,
    'schemaVersion' | 'bpm' | 'timeSignature' | 'loopEnabled' | 'loopStart' | 'loopEnd' | 'groups' | 'tracks'
  >
): string {
  const snapshot: TimelineSerializationSnapshot = {
    schemaVersion: project.schemaVersion ?? 2,
    bpm: normalizeBpm(project.bpm),
    timeSignature: [project.timeSignature[0] || 4, project.timeSignature[1] || 4],
    loopEnabled: Boolean(project.loopEnabled),
    loopStart: Math.max(0, Number(project.loopStart) || 0),
    loopEnd: Math.max(0.5, Number(project.loopEnd) || 8),
    groups: project.groups.map((g) => ({ ...g })),
    tracks: project.tracks.map((t) => ({
      ...t,
      clips: t.clips.map((c) => ({
        ...c,
        ...(c.edits ? { edits: { ...c.edits, editHistory: c.edits.editHistory ? [...c.edits.editHistory] : undefined } } : {}),
      })),
      ...(t.automationLanes
        ? {
            automationLanes: t.automationLanes.map((l) => ({
              ...l,
              points: l.points.map((p) => ({ ...p })),
            })),
          }
        : {}),
    })),
  };
  return JSON.stringify(snapshot, null, 2);
}

export function deserializeTimelineState(json: string): TimelineSerializationSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('Timeline JSON is malformed');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Timeline snapshot must be a JSON object');
  }
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.tracks)) {
    throw new Error('Timeline snapshot requires a tracks array');
  }

  const ts = Array.isArray(obj.timeSignature) && obj.timeSignature.length === 2 ? obj.timeSignature : [4, 4];
  const groups = Array.isArray(obj.groups) ? (obj.groups as TrackGroup[]) : [];

  return {
    schemaVersion: typeof obj.schemaVersion === 'number' ? obj.schemaVersion : 1,
    bpm: normalizeBpm(Number(obj.bpm)),
    timeSignature: [Number(ts[0]) || 4, Number(ts[1]) || 4],
    loopEnabled: Boolean(obj.loopEnabled),
    loopStart: Math.max(0, Number(obj.loopStart) || 0),
    loopEnd: Math.max(0.5, Number(obj.loopEnd) || 8),
    groups,
    tracks: (obj.tracks as AudioTrack[]).map((t) => ({
      ...t,
      clips: Array.isArray(t.clips) ? t.clips : [],
      ...(Array.isArray(t.automationLanes) ? { automationLanes: t.automationLanes } : {}),
    })),
  };
}
