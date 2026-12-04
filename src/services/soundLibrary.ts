import type {
  AuditionQueueEntry,
  CommercialLicenseValidationResult,
  SampleAttributionMetadata,
  SampleLicenseType,
  SoundLibraryCategory,
  SoundLibraryItemMetadata,
  WaveformPeakBucket,
} from '../types/daw';

export const DEFAULT_ROYALTY_FREE_ATTRIBUTION: SampleAttributionMetadata = {
  license: 'royalty-free',
  author: 'SoundForge Studio Library',
  attributionRequired: false,
  commercialUseAllowed: true,
};

/**
 * Resolves attribution rules deterministically from a license type if partial metadata is passed.
 */
export function resolveSampleAttribution(
  input?: Partial<SampleAttributionMetadata>
): SampleAttributionMetadata {
  const license: SampleLicenseType = input?.license ?? 'royalty-free';
  const defaultCommercial = license !== 'cc-by-nc-4.0';
  const defaultAttribution = license === 'cc-by-4.0' || license === 'cc-by-nc-4.0';

  return {
    license,
    author: input?.author?.trim() || 'SoundForge Studio Library',
    attributionRequired: input?.attributionRequired ?? defaultAttribution,
    commercialUseAllowed: input?.commercialUseAllowed ?? defaultCommercial,
    ...(input?.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
  };
}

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
    licenseInfo: resolveSampleAttribution(input.licenseInfo),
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

/**
 * Downsamples Float32 PCM samples into fixed-size min/max/rms buckets for instant
 * sound-library waveform preview rendering.
 */
export function computeWaveformPeaks(
  samples: Float32Array,
  bucketCount: number = 64
): WaveformPeakBucket[] {
  const count = Math.max(1, Math.min(2048, Math.floor(bucketCount)));
  if (samples.length === 0) {
    return Array.from({ length: count }, () => ({ min: 0, max: 0, rms: 0 }));
  }

  const out: WaveformPeakBucket[] = [];
  const step = samples.length / count;
  for (let b = 0; b < count; b++) {
    const start = Math.floor(b * step);
    const end = Math.max(start + 1, Math.min(samples.length, Math.floor((b + 1) * step)));
    let min = Infinity;
    let max = -Infinity;
    let sumSq = 0;
    let n = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i];
      if (!Number.isFinite(s)) continue;
      if (s < min) min = s;
      if (s > max) max = s;
      sumSq += s * s;
      n++;
    }
    out.push({
      min: n > 0 ? Math.round(min * 10000) / 10000 : 0,
      max: n > 0 ? Math.round(max * 10000) / 10000 : 0,
      rms: n > 0 ? Math.round(Math.sqrt(sumSq / n) * 10000) / 10000 : 0,
    });
  }
  return out;
}

/**
 * Coordinates single-active sample auditioning in the Sound Library browser so triggering
 * a new preview cleanly stops the prior audition and tracks queue ordering.
 */
export class SoundAuditionQueue {
  private active: AuditionQueueEntry | null = null;
  private queue: AuditionQueueEntry[] = [];
  private stopCallback: (() => void) | null = null;

  auditionNow(
    item: Pick<SoundLibraryItemMetadata, 'id' | 'url' | 'title'>,
    onStopCurrent?: () => void
  ): AuditionQueueEntry {
    this.stopCurrent();
    const entry: AuditionQueueEntry = {
      itemId: item.id,
      url: item.url,
      title: item.title,
      state: 'playing',
      startedAtMs: Date.now(),
    };
    this.active = entry;
    this.stopCallback = onStopCurrent ?? null;
    return { ...entry };
  }

  enqueue(item: Pick<SoundLibraryItemMetadata, 'id' | 'url' | 'title'>): AuditionQueueEntry[] {
    const entry: AuditionQueueEntry = {
      itemId: item.id,
      url: item.url,
      title: item.title,
      state: 'queued',
      startedAtMs: null,
    };
    this.queue.push(entry);
    return this.getPendingQueue();
  }

  advanceNext(): AuditionQueueEntry | null {
    this.stopCurrent();
    const next = this.queue.shift();
    if (!next) return null;
    this.active = { ...next, state: 'playing', startedAtMs: Date.now() };
    return { ...this.active };
  }

  stopCurrent(): void {
    try {
      this.stopCallback?.();
    } catch {
      // Safe stop
    }
    this.stopCallback = null;
    if (this.active) {
      this.active = { ...this.active, state: 'stopped' };
      this.active = null;
    }
  }

  getActive(): AuditionQueueEntry | null {
    return this.active ? { ...this.active } : null;
  }

  getPendingQueue(): AuditionQueueEntry[] {
    return this.queue.map((q) => ({ ...q }));
  }
}

/**
 * Formats deduplicated attribution credit lines for samples requiring credit.
 */
export function formatSampleAttributionCredits(items: SoundLibraryItemMetadata[]): string[] {
  const seen = new Set<string>();
  const credits: string[] = [];

  for (const item of items) {
    const info = resolveSampleAttribution(item.licenseInfo);
    if (!info.attributionRequired) continue;
    const suffix = info.sourceUrl ? ` (${info.sourceUrl})` : '';
    const line = `${item.title} by ${info.author} [${info.license}]${suffix}`;
    if (!seen.has(line)) {
      seen.add(line);
      credits.push(line);
    }
  }

  return credits;
}

/**
 * Checks whether a project's library samples permit commercial export and lists required credits.
 */
export function validateLicenseForCommercialExport(
  items: SoundLibraryItemMetadata[]
): CommercialLicenseValidationResult {
  const blockedItems: CommercialLicenseValidationResult['blockedItems'] = [];
  for (const item of items) {
    const info = resolveSampleAttribution(item.licenseInfo);
    if (!info.commercialUseAllowed) {
      blockedItems.push({ itemId: item.id, title: item.title, license: info.license });
    }
  }

  return {
    allowed: blockedItems.length === 0,
    blockedItems,
    requiredCredits: formatSampleAttributionCredits(items),
  };
}
