import {
  createDefaultDrumPatterns,
  createDefaultEffects,
  createDefaultEq,
  createDefaultMaster,
  createDefaultSynth,
  TRACK_COLORS,
  type AudioTrack,
  type MissingMediaItem,
  type MissingMediaReport,
  type ProjectData,
  type RelinkMediaEntry,
} from '../types/daw';

export const CURRENT_PROJECT_SCHEMA_VERSION = 2;

export interface ProjectValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface ProjectMigrationResult {
  project: ProjectData;
  migrated: boolean;
  fromVersion: number;
  toVersion: number;
}

export function detectProjectSchemaVersion(raw: unknown): number {
  if (!raw || typeof raw !== 'object') return 1;
  const candidate = (raw as { schemaVersion?: unknown }).schemaVersion;
  if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 1) {
    return candidate;
  }
  return 1;
}

export function stampProjectSchemaVersion<T extends Record<string, unknown>>(
  project: T,
  version: number = CURRENT_PROJECT_SCHEMA_VERSION
): T & { schemaVersion: number } {
  return {
    ...project,
    schemaVersion: version,
  };
}

export function isCurrentSchemaVersion(project: Pick<ProjectData, 'schemaVersion'>): boolean {
  return detectProjectSchemaVersion(project) === CURRENT_PROJECT_SCHEMA_VERSION;
}

export function validateProjectPayload(raw: unknown): ProjectValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['Project payload must be a JSON object'], warnings };
  }

  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.tracks)) {
    errors.push('Invalid project payload: tracks array required');
  } else {
    obj.tracks.forEach((track, idx) => {
      if (!track || typeof track !== 'object') {
        errors.push(`Track at index ${idx} must be an object`);
        return;
      }
      const t = track as Record<string, unknown>;
      if (typeof t.id !== 'string' || !t.id.trim()) {
        errors.push(`Track at index ${idx} is missing a string id`);
      }
      if (!Array.isArray(t.clips)) {
        warnings.push(`Track "${String(t.name || t.id || idx)}" has no clips array and will default to []`);
      }
    });
  }

  if (obj.bpm !== undefined) {
    const bpm = Number(obj.bpm);
    if (!Number.isFinite(bpm) || bpm < 20 || bpm > 320) {
      warnings.push('Project BPM is outside recommended bounds (20-320) and will be clamped');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

function normalizeTrack(rawTrack: Record<string, unknown>, idx: number): AudioTrack {
  return {
    id: typeof rawTrack.id === 'string' && rawTrack.id.trim() ? rawTrack.id : `track-${idx + 1}`,
    name: typeof rawTrack.name === 'string' && rawTrack.name.trim() ? rawTrack.name : `Track ${idx + 1}`,
    color:
      typeof rawTrack.color === 'string' && rawTrack.color.trim()
        ? rawTrack.color
        : TRACK_COLORS[idx % TRACK_COLORS.length],
    volume: typeof rawTrack.volume === 'number' && Number.isFinite(rawTrack.volume) ? Math.max(0, rawTrack.volume) : 0.85,
    pan:
      typeof rawTrack.pan === 'number' && Number.isFinite(rawTrack.pan)
        ? Math.max(-1, Math.min(1, rawTrack.pan))
        : 0,
    muted: Boolean(rawTrack.muted),
    solo: Boolean(rawTrack.solo),
    armed: Boolean(rawTrack.armed),
    groupId: typeof rawTrack.groupId === 'string' ? rawTrack.groupId : null,
    eq: Array.isArray(rawTrack.eq) && rawTrack.eq.length > 0 ? (rawTrack.eq as AudioTrack['eq']) : createDefaultEq(),
    effects:
      rawTrack.effects && typeof rawTrack.effects === 'object'
        ? (rawTrack.effects as AudioTrack['effects'])
        : createDefaultEffects(),
    clips: Array.isArray(rawTrack.clips) ? (rawTrack.clips as AudioTrack['clips']) : [],
  };
}

export function migrateProjectData(raw: Record<string, unknown>): ProjectMigrationResult {
  const fromVersion = detectProjectSchemaVersion(raw);
  const validation = validateProjectPayload(raw);
  if (!validation.valid) {
    throw new Error(validation.errors[0] || 'Invalid project payload');
  }

  const now = new Date().toISOString();
  const rawBpm = Number(raw.bpm);
  const bpm = Number.isFinite(rawBpm) ? Math.max(40, Math.min(240, rawBpm)) : 120;
  const rawSr = Number(raw.sampleRate);
  const sampleRate = Number.isFinite(rawSr) ? Math.max(8000, Math.min(192000, Math.round(rawSr))) : 44100;
  const rawTimeSig = Array.isArray(raw.timeSignature) && raw.timeSignature.length === 2 ? raw.timeSignature : [4, 4];
  const drumPatterns =
    Array.isArray(raw.drumPatterns) && raw.drumPatterns.length > 0
      ? (raw.drumPatterns as ProjectData['drumPatterns'])
      : createDefaultDrumPatterns();

  const tracks = (raw.tracks as Record<string, unknown>[]).map((t, idx) => normalizeTrack(t, idx));

  const project: ProjectData = {
    ...(raw as Partial<ProjectData>),
    schemaVersion: CURRENT_PROJECT_SCHEMA_VERSION,
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id : 'Untitled_Session',
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : 'Untitled Session',
    description: typeof raw.description === 'string' ? raw.description : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
    bpm,
    timeSignature: [Number(rawTimeSig[0]) || 4, Number(rawTimeSig[1]) || 4],
    sampleRate,
    loopEnabled: Boolean(raw.loopEnabled),
    loopStart: Number.isFinite(Number(raw.loopStart)) ? Math.max(0, Number(raw.loopStart)) : 0,
    loopEnd: Number.isFinite(Number(raw.loopEnd)) ? Math.max(0, Number(raw.loopEnd)) : 8,
    tracks,
    groups: Array.isArray(raw.groups) ? (raw.groups as ProjectData['groups']) : [],
    master:
      raw.master && typeof raw.master === 'object' ? (raw.master as ProjectData['master']) : createDefaultMaster(),
    synth: raw.synth && typeof raw.synth === 'object' ? (raw.synth as ProjectData['synth']) : createDefaultSynth(),
    midiNotes: Array.isArray(raw.midiNotes) ? (raw.midiNotes as ProjectData['midiNotes']) : [],
    drumPatterns,
    activeDrumPatternId:
      typeof raw.activeDrumPatternId === 'string' && raw.activeDrumPatternId.trim()
        ? raw.activeDrumPatternId
        : drumPatterns[0]?.id ?? 'pat-a',
  };

  return {
    project,
    migrated: fromVersion < CURRENT_PROJECT_SCHEMA_VERSION,
    fromVersion,
    toVersion: CURRENT_PROJECT_SCHEMA_VERSION,
  };
}

export function findMissingProjectMedia(
  project: Pick<ProjectData, 'id' | 'tracks'>,
  projectAudioFiles: ReadonlySet<string>,
  libraryFiles: ReadonlySet<string>
): MissingMediaReport {
  const missing: MissingMediaItem[] = [];
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      const exists =
        clip.sourceType === 'library'
          ? libraryFiles.has(clip.fileName)
          : projectAudioFiles.has(clip.fileName);
      if (!exists) {
        missing.push({
          trackId: track.id,
          trackName: track.name,
          clipId: clip.id,
          clipName: clip.name,
          fileName: clip.fileName,
          sourceType: clip.sourceType,
        });
      }
    }
  }
  return {
    projectId: project.id,
    missingCount: missing.length,
    missing,
  };
}

export function applyClipMediaRelinks(
  project: ProjectData,
  relinks: readonly RelinkMediaEntry[],
  projectAudioFiles: ReadonlySet<string>,
  libraryFiles: ReadonlySet<string>
): { project: ProjectData; relinkedCount: number } {
  const byClipId = new Map<string, RelinkMediaEntry>();
  for (const item of relinks) {
    if (item && typeof item.clipId === 'string' && typeof item.newFileName === 'string' && item.newFileName.trim()) {
      byClipId.set(item.clipId, item);
    }
  }

  let relinkedCount = 0;
  const tracks = project.tracks.map((track) => ({
    ...track,
    clips: track.clips.map((clip) => {
      const entry = byClipId.get(clip.id);
      if (!entry) return clip;
      const targetSource = entry.newSourceType ?? clip.sourceType;
      const targetPool = targetSource === 'library' ? libraryFiles : projectAudioFiles;
      if (!targetPool.has(entry.newFileName)) {
        throw new Error(`Relink target file not found in ${targetSource}: ${entry.newFileName}`);
      }
      relinkedCount++;
      return {
        ...clip,
        fileName: entry.newFileName,
        sourceType: targetSource,
      };
    }),
  }));

  return {
    project: {
      ...project,
      tracks,
      updatedAt: new Date().toISOString(),
    },
    relinkedCount,
  };
}

export const MAX_PROJECT_AUDIO_UPLOAD_BYTES = 60 * 1024 * 1024;
export const MAX_LIBRARY_AUDIO_UPLOAD_BYTES = 25 * 1024 * 1024;
export const ALLOWED_AUDIO_EXTENSIONS = ['.wav', '.mp3', '.ogg', '.webm', '.flac', '.m4a'] as const;

export interface AudioUploadValidationResult {
  valid: boolean;
  ext: string;
  error?: string;
}

function asciiAt(bytes: Uint8Array, offset: number, len: number): string {
  if (bytes.length < offset + len) return '';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

export function validateAudioUploadHeader(ext: string, headerBytes: Uint8Array): { valid: boolean; reason?: string } {
  if (headerBytes.length < 12) {
    return { valid: false, reason: 'Audio header is too short' };
  }
  switch (ext) {
    case '.wav': {
      const valid = asciiAt(headerBytes, 0, 4) === 'RIFF' && asciiAt(headerBytes, 8, 4) === 'WAVE';
      return valid ? { valid: true } : { valid: false, reason: 'Invalid WAV RIFF/WAVE header' };
    }
    case '.flac': {
      return asciiAt(headerBytes, 0, 4) === 'fLaC'
        ? { valid: true }
        : { valid: false, reason: 'Invalid FLAC header' };
    }
    case '.ogg': {
      return asciiAt(headerBytes, 0, 4) === 'OggS'
        ? { valid: true }
        : { valid: false, reason: 'Invalid OGG header' };
    }
    case '.webm': {
      const valid =
        headerBytes[0] === 0x1a &&
        headerBytes[1] === 0x45 &&
        headerBytes[2] === 0xdf &&
        headerBytes[3] === 0xa3;
      return valid ? { valid: true } : { valid: false, reason: 'Invalid WebM EBML header' };
    }
    case '.mp3': {
      const hasId3 = asciiAt(headerBytes, 0, 3) === 'ID3';
      const hasFrameSync = headerBytes[0] === 0xff && (headerBytes[1] & 0xe0) === 0xe0;
      return hasId3 || hasFrameSync ? { valid: true } : { valid: false, reason: 'Invalid MP3 header' };
    }
    case '.m4a': {
      return asciiAt(headerBytes, 4, 4) === 'ftyp'
        ? { valid: true }
        : { valid: false, reason: 'Invalid M4A/MP4 header' };
    }
    default:
      return { valid: false, reason: `Unsupported audio extension: ${ext}` };
  }
}

export function validateAudioUpload(
  fileName: string,
  byteLength: number,
  headerBytes?: Uint8Array,
  options: { maxBytes?: number; minBytes?: number } = {}
): AudioUploadValidationResult {
  const dotIdx = fileName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx).toLowerCase() : '.wav';
  if (!(ALLOWED_AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
    return { valid: false, ext, error: `Unsupported audio extension: ${ext}` };
  }

  const minBytes = options.minBytes ?? 16;
  const maxBytes = options.maxBytes ?? MAX_PROJECT_AUDIO_UPLOAD_BYTES;
  if (!Number.isFinite(byteLength) || byteLength < minBytes) {
    return { valid: false, ext, error: 'Audio payload is empty or too small' };
  }
  if (byteLength > maxBytes) {
    return {
      valid: false,
      ext,
      error: `Audio payload (${byteLength} bytes) exceeds limit (${maxBytes} bytes)`,
    };
  }

  if (headerBytes) {
    const headerCheck = validateAudioUploadHeader(ext, headerBytes);
    if (!headerCheck.valid) {
      return { valid: false, ext, error: headerCheck.reason };
    }
  }

  return { valid: true, ext };
}
