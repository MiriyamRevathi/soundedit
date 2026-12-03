import type { AudioClip, AudioTrack, ProjectData } from '../types/daw';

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
