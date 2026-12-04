import type { SoundLibraryCategory, SoundLibraryItemMetadata } from '../types/daw';

/**
 * Normalizes, lowercases, and deduplicates sound-library search tags.
 */
export function normalizeTagList(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = raw.trim().toLowerCase().replace(/[^a-z0-9\- ]+/g, '');
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Creates a sanitized SoundLibraryItemMetadata record with normalized tags and valid BPM/duration.
 */
export function createSoundLibraryEntry(
  input: Omit<SoundLibraryItemMetadata, 'tags'> & { tags?: string[] }
): SoundLibraryItemMetadata {
  const bpm =
    typeof input.bpm === 'number' && Number.isFinite(input.bpm) && input.bpm > 0
      ? Math.max(20, Math.min(300, Math.round(input.bpm)))
      : null;
  const durationSec = Math.max(0.05, Number.isFinite(input.durationSec) ? input.durationSec : 1);

  return {
    ...input,
    title: input.title.trim() || input.fileName,
    genre: input.genre.trim() || 'Electronic',
    instrument: input.instrument.trim() || input.category,
    bpm,
    musicalKey: input.musicalKey?.trim() || null,
    durationSec: Math.round(durationSec * 1000) / 1000,
    tags: normalizeTagList([...(input.tags ?? []), input.category, input.genre, input.instrument]),
  };
}

export const BUILT_IN_SOUND_LIBRARY: SoundLibraryItemMetadata[] = [
  createSoundLibraryEntry({
    id: 'lib-velvet-loop-120',
    title: 'Velvet Groove Full Loop',
    fileName: 'velvet_groove_120.wav',
    url: '/audio-samples/velvet_groove_120.wav',
    category: 'drums',
    genre: 'Deep House',
    instrument: 'Full Drum Kit',
    bpm: 120,
    musicalKey: null,
    durationSec: 4.0,
    tags: ['groove', 'punchy', 'analog', '4/4'],
    isLoop: true,
  }),
  createSoundLibraryEntry({
    id: 'lib-sub-bass-fm',
    title: 'Midnight Reese One-Shot',
    fileName: 'midnight_reese_c1.wav',
    url: '/audio-samples/midnight_reese_c1.wav',
    category: 'bass',
    genre: 'Synthwave',
    instrument: 'Analog Synth Bass',
    bpm: null,
    musicalKey: 'C Minor',
    durationSec: 2.5,
    tags: ['sub', 'warm', 'analog', 'reese'],
    isLoop: false,
  }),
  createSoundLibraryEntry({
    id: 'lib-glass-pad-am',
    title: 'Atmospheric Glass Pad',
    fileName: 'glass_pad_am_124.wav',
    url: '/audio-samples/glass_pad_am_124.wav',
    category: 'synth',
    genre: 'Ambient',
    instrument: 'Polysynth Pad',
    bpm: 124,
    musicalKey: 'A Minor',
    durationSec: 8.0,
    tags: ['lush', 'stereo', 'wide', 'ambient'],
    isLoop: true,
  }),
];

/**
 * Filters SoundLibraryItemMetadata by category cleanly.
 */
export function filterLibraryByCategory(
  items: SoundLibraryItemMetadata[],
  category: SoundLibraryCategory | 'all'
): SoundLibraryItemMetadata[] {
  if (category === 'all') return [...items];
  return items.filter((item) => item.category === category);
}
