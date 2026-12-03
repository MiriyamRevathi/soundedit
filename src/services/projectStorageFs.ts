import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AutosaveDraftRecord,
  AutosaveRecoveryPrompt,
  MediaAssetIndex,
  MediaAssetIndexEntry,
  ProjectData,
  ProjectPortabilityIssue,
  ProjectPortabilityReport,
  ProjectSnapshotSummary,
} from '../types/daw';
import {
  CURRENT_PROJECT_SCHEMA_VERSION,
  findMissingProjectMedia,
  migrateProjectData,
  stampProjectSchemaVersion,
  validateProjectPayload,
} from './projectSchema';

export function resolveSafeStoragePath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Path escapes allowed storage root');
  }
  return resolvedTarget;
}

export function atomicWriteJsonFile(targetPath: string, data: unknown): void {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  const serialized = JSON.stringify(data, null, 2);
  try {
    fs.writeFileSync(tempPath, serialized, 'utf-8');
    fs.renameSync(tempPath, targetPath);
  } catch (err) {
    if (fs.existsSync(tempPath)) {
      fs.unlinkSync(tempPath);
    }
    throw err;
  }
}

export function atomicSaveProjectFiles(projDir: string, id: string, payload: unknown): ProjectData {
  const validation = validateProjectPayload(payload);
  if (!validation.valid) {
    throw new Error(validation.errors[0] || 'Invalid project payload');
  }

  const jsonPath = resolveSafeStoragePath(projDir, 'project.json');
  const backupPath = resolveSafeStoragePath(projDir, 'project.backup.json');

  if (fs.existsSync(jsonPath)) {
    fs.copyFileSync(jsonPath, backupPath);
  }

  const migrated = migrateProjectData({ ...(payload as Record<string, unknown>), id });
  const updated = stampProjectSchemaVersion({
    ...migrated.project,
    id,
    schemaVersion: CURRENT_PROJECT_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
  }) as ProjectData;

  atomicWriteJsonFile(jsonPath, updated);
  return updated;
}

export function loadProjectWithRecovery(
  projDir: string,
  id: string
): { project: ProjectData; recoveredFromBackup: boolean; migratedFromVersion: number | null } {
  const jsonPath = resolveSafeStoragePath(projDir, 'project.json');
  const backupPath = resolveSafeStoragePath(projDir, 'project.backup.json');

  let recoveredFromBackup = false;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as Record<string, unknown>;
  } catch {
    if (!fs.existsSync(backupPath)) {
      throw new Error('Project file corrupted and no backup available');
    }
    parsed = JSON.parse(fs.readFileSync(backupPath, 'utf-8')) as Record<string, unknown>;
    atomicWriteJsonFile(jsonPath, parsed);
    recoveredFromBackup = true;
  }

  const migrated = migrateProjectData({ ...parsed, id });
  return {
    project: migrated.project,
    recoveredFromBackup,
    migratedFromVersion: migrated.migrated ? migrated.fromVersion : null,
  };
}

export function readWavMetadataFromFile(filePath: string): { duration: number; sampleRate: number; channels: number } {
  try {
    const fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(44);
    fs.readSync(fd, header, 0, 44, 0);
    fs.closeSync(fd);
    if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WAVE') {
      const channels = header.readUInt16LE(22) || 2;
      const sampleRate = header.readUInt32LE(24) || 44100;
      const byteRate = header.readUInt32LE(28) || sampleRate * channels * 2;
      const dataSize = header.readUInt32LE(40);
      return {
        channels,
        sampleRate,
        duration: Number((dataSize / Math.max(1, byteRate)).toFixed(2)),
      };
    }
  } catch {
    // fallback for unreadable/non-RIFF files
  }
  return { channels: 2, sampleRate: 44100, duration: 0 };
}

export function computeBufferSha256(data: Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function buildProjectMediaIndex(projDir: string, projectId: string): MediaAssetIndex {
  const audioDir = resolveSafeStoragePath(projDir, 'audio');
  const indexPath = resolveSafeStoragePath(projDir, 'assets', 'media-index.json');
  const entries: MediaAssetIndexEntry[] = [];
  const now = new Date().toISOString();

  if (fs.existsSync(audioDir)) {
    for (const fileName of fs.readdirSync(audioDir).sort()) {
      const fullPath = resolveSafeStoragePath(audioDir, fileName);
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      const ext = path.extname(fileName).toLowerCase();
      const meta = ext === '.wav' ? readWavMetadataFromFile(fullPath) : { duration: 0, sampleRate: 44100, channels: 2 };
      const sha256 = computeBufferSha256(fs.readFileSync(fullPath));
      entries.push({
        fileName,
        ext,
        sizeBytes: stat.size,
        duration: meta.duration,
        sampleRate: meta.sampleRate,
        channels: meta.channels,
        sha256,
        indexedAt: now,
      });
    }
  }

  const index: MediaAssetIndex = {
    projectId,
    updatedAt: now,
    entries,
  };
  atomicWriteJsonFile(indexPath, index);
  return index;
}

export function findDuplicateAssetByHash(
  projDir: string,
  projectId: string,
  sha256: string
): MediaAssetIndexEntry | null {
  const index = readOrBuildProjectMediaIndex(projDir, projectId);
  return index.entries.find((e) => e.sha256 === sha256) ?? null;
}

export function listDuplicateMediaGroups(
  projDir: string,
  projectId: string
): Array<{ sha256: string; files: string[] }> {
  const index = buildProjectMediaIndex(projDir, projectId);
  const byHash = new Map<string, string[]>();
  for (const entry of index.entries) {
    if (!entry.sha256) continue;
    const list = byHash.get(entry.sha256) ?? [];
    list.push(entry.fileName);
    byHash.set(entry.sha256, list);
  }
  const groups: Array<{ sha256: string; files: string[] }> = [];
  for (const [sha256, files] of byHash.entries()) {
    if (files.length > 1) {
      groups.push({ sha256, files });
    }
  }
  return groups;
}

export function readOrBuildProjectMediaIndex(projDir: string, projectId: string): MediaAssetIndex {
  const indexPath = resolveSafeStoragePath(projDir, 'assets', 'media-index.json');
  if (fs.existsSync(indexPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as MediaAssetIndex;
      if (parsed && Array.isArray(parsed.entries)) {
        return parsed;
      }
    } catch {
      // rebuild below
    }
  }
  return buildProjectMediaIndex(projDir, projectId);
}

export function upsertMediaIndexEntry(
  projDir: string,
  projectId: string,
  entry: MediaAssetIndexEntry
): MediaAssetIndex {
  const current = readOrBuildProjectMediaIndex(projDir, projectId);
  const filtered = current.entries.filter((item) => item.fileName !== entry.fileName);
  const next: MediaAssetIndex = {
    projectId,
    updatedAt: new Date().toISOString(),
    entries: [...filtered, entry].sort((a, b) => a.fileName.localeCompare(b.fileName)),
  };
  atomicWriteJsonFile(resolveSafeStoragePath(projDir, 'assets', 'media-index.json'), next);
  return next;
}

export function saveAutosaveDraft(
  projDir: string,
  projectId: string,
  payload: unknown,
  savedAt: string = new Date().toISOString()
): AutosaveDraftRecord {
  const validation = validateProjectPayload(payload);
  if (!validation.valid) {
    throw new Error(validation.errors[0] || 'Invalid autosave project payload');
  }
  const migrated = migrateProjectData({ ...(payload as Record<string, unknown>), id: projectId });
  const record: AutosaveDraftRecord = {
    projectId,
    savedAt,
    project: migrated.project,
  };
  atomicWriteJsonFile(resolveSafeStoragePath(projDir, 'project.autosave.json'), record);
  return record;
}

export function loadAutosaveDraft(projDir: string): AutosaveDraftRecord | null {
  const draftPath = resolveSafeStoragePath(projDir, 'project.autosave.json');
  if (!fs.existsSync(draftPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(draftPath, 'utf-8')) as AutosaveDraftRecord;
    if (!parsed || typeof parsed !== 'object' || !parsed.project) return null;
    const migrated = migrateProjectData(parsed.project as unknown as Record<string, unknown>);
    return {
      projectId: String(parsed.projectId || migrated.project.id),
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : migrated.project.updatedAt,
      project: migrated.project,
    };
  } catch {
    return null;
  }
}

export function clearAutosaveDraft(projDir: string): boolean {
  const draftPath = resolveSafeStoragePath(projDir, 'project.autosave.json');
  if (!fs.existsSync(draftPath)) return false;
  fs.unlinkSync(draftPath);
  return true;
}

export function buildAutosaveRecoveryPrompt(
  projDir: string,
  projectId: string
): AutosaveRecoveryPrompt {
  const draft = loadAutosaveDraft(projDir);
  if (!draft) {
    return {
      hasDraft: false,
      isNewerThanSaved: false,
      draftSavedAt: null,
      projectUpdatedAt: null,
      draft: null,
    };
  }
  let projectUpdatedAt: string | null = null;
  try {
    const saved = loadProjectWithRecovery(projDir, projectId);
    projectUpdatedAt = saved.project.updatedAt;
  } catch {
    projectUpdatedAt = null;
  }

  const draftMs = Date.parse(draft.savedAt);
  const savedMs = projectUpdatedAt ? Date.parse(projectUpdatedAt) : 0;
  const isNewerThanSaved = Number.isFinite(draftMs) && (!Number.isFinite(savedMs) || draftMs > savedMs);

  return {
    hasDraft: true,
    isNewerThanSaved,
    draftSavedAt: draft.savedAt,
    projectUpdatedAt,
    draft: draft.project,
  };
}

interface StoredSnapshotFile {
  snapshotId: string;
  label: string;
  createdAt: string;
  project: ProjectData;
}

function sanitizeSnapshotId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 64);
  if (!cleaned) {
    throw new Error('Invalid snapshot identifier');
  }
  return cleaned;
}

export function createProjectSnapshot(
  projDir: string,
  projectId: string,
  label = 'Restore Point'
): ProjectSnapshotSummary {
  const { project } = loadProjectWithRecovery(projDir, projectId);
  const snapshotsDir = resolveSafeStoragePath(projDir, 'snapshots');
  if (!fs.existsSync(snapshotsDir)) {
    fs.mkdirSync(snapshotsDir, { recursive: true });
  }
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const snapshotId = sanitizeSnapshotId(`snap_${stamp}_${Math.random().toString(36).slice(2, 6)}`);
  const cleanLabel = String(label || 'Restore Point').trim().slice(0, 80) || 'Restore Point';
  const payload: StoredSnapshotFile = {
    snapshotId,
    label: cleanLabel,
    createdAt: now.toISOString(),
    project,
  };
  atomicWriteJsonFile(resolveSafeStoragePath(snapshotsDir, `${snapshotId}.json`), payload);
  const clipCount = project.tracks.reduce((sum, t) => sum + t.clips.length, 0);
  return {
    snapshotId,
    label: cleanLabel,
    createdAt: payload.createdAt,
    trackCount: project.tracks.length,
    clipCount,
  };
}

export function listProjectSnapshots(projDir: string): ProjectSnapshotSummary[] {
  const snapshotsDir = resolveSafeStoragePath(projDir, 'snapshots');
  if (!fs.existsSync(snapshotsDir)) return [];
  const items: ProjectSnapshotSummary[] = [];
  for (const fileName of fs.readdirSync(snapshotsDir)) {
    if (!fileName.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(resolveSafeStoragePath(snapshotsDir, fileName), 'utf-8')
      ) as StoredSnapshotFile;
      if (!parsed || !parsed.snapshotId || !parsed.project) continue;
      const tracks = Array.isArray(parsed.project.tracks) ? parsed.project.tracks : [];
      const clipCount = tracks.reduce((sum, t) => sum + (Array.isArray(t.clips) ? t.clips.length : 0), 0);
      items.push({
        snapshotId: parsed.snapshotId,
        label: String(parsed.label || parsed.snapshotId),
        createdAt: String(parsed.createdAt || ''),
        trackCount: tracks.length,
        clipCount,
      });
    } catch {
      // skip corrupted snapshot file
    }
  }
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function restoreProjectSnapshot(
  projDir: string,
  projectId: string,
  snapshotId: string
): ProjectData {
  const safeId = sanitizeSnapshotId(snapshotId);
  const snapPath = resolveSafeStoragePath(projDir, 'snapshots', `${safeId}.json`);
  if (!fs.existsSync(snapPath)) {
    throw new Error('Snapshot not found');
  }
  const parsed = JSON.parse(fs.readFileSync(snapPath, 'utf-8')) as StoredSnapshotFile;
  if (!parsed || !parsed.project) {
    throw new Error('Snapshot payload is invalid');
  }
  return atomicSaveProjectFiles(projDir, projectId, parsed.project);
}

export function verifyProjectPortability(
  projDir: string,
  projectId: string,
  libraryDir?: string
): ProjectPortabilityReport {
  const issues: ProjectPortabilityIssue[] = [];
  const hasBackup = fs.existsSync(resolveSafeStoragePath(projDir, 'project.backup.json'));
  if (!hasBackup) {
    issues.push({
      severity: 'warning',
      code: 'MISSING_BACKUP',
      message: 'project.backup.json is missing; create a save to restore redundancy.',
    });
  }

  let project: ProjectData;
  try {
    project = loadProjectWithRecovery(projDir, projectId).project;
  } catch (err) {
    return {
      projectId,
      portable: false,
      selfContained: false,
      hasBackup,
      schemaVersion: 1,
      externalLibraryClips: [],
      missingMediaCount: 0,
      issues: [
        ...issues,
        {
          severity: 'error',
          code: 'INVALID_SCHEMA',
          message: err instanceof Error ? err.message : 'Unable to load project metadata',
        },
      ],
    };
  }

  const audioDir = resolveSafeStoragePath(projDir, 'audio');
  const projectAudioFiles = new Set(fs.existsSync(audioDir) ? fs.readdirSync(audioDir) : []);
  const libraryFiles = new Set(libraryDir && fs.existsSync(libraryDir) ? fs.readdirSync(libraryDir) : []);

  const externalLibraryClips: string[] = [];
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.fileName.includes('..') || clip.fileName.includes('/') || clip.fileName.includes('\\')) {
        issues.push({
          severity: 'error',
          code: 'UNSAFE_PATH',
          message: `Clip "${clip.name}" uses an unsafe file reference: ${clip.fileName}`,
        });
      }
      if (clip.sourceType === 'library') {
        externalLibraryClips.push(clip.fileName);
        issues.push({
          severity: 'warning',
          code: 'EXTERNAL_LIBRARY_REF',
          message: `Clip "${clip.name}" references shared library sample "${clip.fileName}" outside project/audio/.`,
        });
      }
    }
  }

  const missingReport = findMissingProjectMedia(project, projectAudioFiles, libraryFiles);
  for (const item of missingReport.missing) {
    issues.push({
      severity: 'error',
      code: 'MISSING_MEDIA',
      message: `Missing ${item.sourceType} audio file "${item.fileName}" for clip "${item.clipName}".`,
    });
  }

  const hasErrors = issues.some((i) => i.severity === 'error');
  return {
    projectId,
    portable: !hasErrors,
    selfContained: !hasErrors && externalLibraryClips.length === 0,
    hasBackup,
    schemaVersion: project.schemaVersion ?? CURRENT_PROJECT_SCHEMA_VERSION,
    externalLibraryClips,
    missingMediaCount: missingReport.missingCount,
    issues,
  };
}
