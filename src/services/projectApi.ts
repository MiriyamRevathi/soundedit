import type {
  AutosaveRecoveryPrompt,
  DuplicateAssetMatch,
  ExportRecord,
  LibraryAsset,
  MediaAssetIndex,
  MissingMediaReport,
  ProjectData,
  ProjectPortabilityReport,
  ProjectSnapshotSummary,
  ProjectSummary,
  RelinkMediaEntry,
  ServerCapabilities,
} from '../types/daw';
import {
  MAX_LIBRARY_AUDIO_UPLOAD_BYTES,
  MAX_PROJECT_AUDIO_UPLOAD_BYTES,
  migrateProjectData,
  stampProjectSchemaVersion,
  validateAudioUpload,
  validateProjectPayload,
} from './projectSchema';

const PREFS_KEY = 'soundforge_studio_prefs_v1';

export interface StudioPreferences {
  lastProjectId?: string;
  leftWidth: number;
  rightWidth: number;
  timelineZoom: number;
  snapToGrid: boolean;
}

export function loadStudioPreferences(): StudioPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) {
      return { leftWidth: 264, rightWidth: 300, timelineZoom: 88, snapToGrid: true };
    }
    const parsed = JSON.parse(raw);
    return {
      lastProjectId: typeof parsed.lastProjectId === 'string' ? parsed.lastProjectId : undefined,
      leftWidth: Number(parsed.leftWidth) || 264,
      rightWidth: Number(parsed.rightWidth) || 300,
      timelineZoom: Number(parsed.timelineZoom) || 88,
      snapToGrid: parsed.snapToGrid !== false,
    };
  } catch {
    return { leftWidth: 264, rightWidth: 300, timelineZoom: 88, snapToGrid: true };
  }
}

export function saveStudioPreferences(prefs: Partial<StudioPreferences>): void {
  try {
    const current = loadStudioPreferences();
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...current, ...prefs }));
  } catch {
    // ignore storage quota errors
  }
}

export async function fetchCapabilities(): Promise<ServerCapabilities> {
  const res = await fetch('/api/capabilities');
  if (!res.ok) throw new Error('Failed to load capabilities');
  return res.json();
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const res = await fetch('/api/projects');
  if (!res.ok) throw new Error('Failed to list projects');
  const data = await res.json();
  return data.projects ?? [];
}

export async function loadProject(id: string): Promise<{ project: ProjectData; recoveredFromBackup: boolean }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Failed to load project');
  }
  const data = await res.json();
  const migrated = migrateProjectData(data.project as Record<string, unknown>);
  return {
    project: migrated.project,
    recoveredFromBackup: Boolean(data.recoveredFromBackup),
  };
}

export async function createProject(payload: {
  name: string;
  description: string;
  bpm: number;
  initialData: Partial<ProjectData>;
}): Promise<ProjectData> {
  const res = await fetch('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Failed to create project');
  }
  const data = await res.json();
  return data.project;
}

export async function saveProject(project: ProjectData): Promise<ProjectData> {
  const validation = validateProjectPayload(project);
  if (!validation.valid) {
    throw new Error(validation.errors[0] || 'Invalid project payload');
  }
  const versioned = stampProjectSchemaVersion(project as unknown as Record<string, unknown>);
  const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(versioned),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Failed to save project');
  }
  const data = await res.json();
  return data.project;
}

export async function renameProject(id: string, name: string): Promise<ProjectData> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error('Failed to rename project');
  const data = await res.json();
  return data.project;
}

export async function duplicateProject(id: string): Promise<ProjectData> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/duplicate`, {
    method: 'POST',
  });
  if (!res.ok) throw new Error('Failed to duplicate project');
  const data = await res.json();
  return data.project;
}

export async function deleteProject(id: string): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error('Failed to delete project');
}

export async function listProjectFiles(id: string): Promise<{
  audio: { fileName: string; sizeBytes: number; modifiedAt: string }[];
  exports: { fileName: string; sizeBytes: number; modifiedAt: string }[];
  assets: { fileName: string; sizeBytes: number; modifiedAt: string }[];
}> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/files`);
  if (!res.ok) return { audio: [], exports: [], assets: [] };
  return res.json();
}

export async function getProjectMediaIndex(id: string, rebuild = false): Promise<MediaAssetIndex> {
  const qs = rebuild ? '?rebuild=true' : '';
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/media-index${qs}`);
  if (!res.ok) {
    throw new Error('Failed to load project media index');
  }
  const data = await res.json();
  return data.index;
}

export async function findDuplicateMediaAssets(id: string): Promise<DuplicateAssetMatch[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/media-duplicates`);
  if (!res.ok) return [];
  const data = await res.json();
  return data.duplicates ?? [];
}

export async function checkMissingMedia(id: string): Promise<MissingMediaReport> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/missing-media`);
  if (!res.ok) {
    throw new Error('Failed to check missing media');
  }
  return res.json();
}

export async function relinkProjectMedia(
  id: string,
  relinks: RelinkMediaEntry[]
): Promise<{ project: ProjectData; relinkedCount: number }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/relink-media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ relinks }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Failed to relink project media');
  }
  return res.json();
}

export async function uploadProjectAudio(
  projectId: string,
  fileName: string,
  binary: ArrayBuffer | Blob
): Promise<{
  fileName: string;
  sizeBytes: number;
  duration: number;
  sampleRate: number;
  channels: number;
  sha256?: string;
  duplicateOf?: string | null;
}> {
  const byteLength = binary instanceof ArrayBuffer ? binary.byteLength : binary.size;
  const header = binary instanceof ArrayBuffer ? new Uint8Array(binary, 0, Math.min(16, binary.byteLength)) : undefined;
  const check = validateAudioUpload(fileName, byteLength, header, { maxBytes: MAX_PROJECT_AUDIO_UPLOAD_BYTES });
  if (!check.valid) {
    throw new Error(check.error || 'Invalid audio upload');
  }
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/audio?filename=${encodeURIComponent(fileName)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: binary,
    }
  );
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Failed to upload audio file');
  }
  return res.json();
}

export async function listLibraryAssets(): Promise<LibraryAsset[]> {
  const res = await fetch('/api/library');
  if (!res.ok) return [];
  const data = await res.json();
  return data.assets ?? [];
}

export async function uploadLibraryAsset(fileName: string, binary: ArrayBuffer | Blob): Promise<LibraryAsset> {
  const byteLength = binary instanceof ArrayBuffer ? binary.byteLength : binary.size;
  const header = binary instanceof ArrayBuffer ? new Uint8Array(binary, 0, Math.min(16, binary.byteLength)) : undefined;
  const check = validateAudioUpload(fileName, byteLength, header, { maxBytes: MAX_LIBRARY_AUDIO_UPLOAD_BYTES });
  if (!check.valid) {
    throw new Error(check.error || 'Invalid library sample upload');
  }
  const res = await fetch(`/api/library?filename=${encodeURIComponent(fileName)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: binary,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Failed to upload library sample');
  }
  const data = await res.json();
  return data.asset;
}

export async function deleteLibraryAsset(fileName: string): Promise<void> {
  const res = await fetch(`/api/library/file/${encodeURIComponent(fileName)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error('Failed to delete library sample');
}

export async function listProjectExports(projectId: string): Promise<ExportRecord[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/exports`);
  if (!res.ok) return [];
  const data = await res.json();
  return data.exports ?? [];
}

export async function exportProjectMixdown(
  projectId: string,
  wavData: ArrayBuffer,
  options: {
    format: 'wav' | 'mp3' | 'flac' | 'ogg';
    filename: string;
    sampleRate: number;
    channels: 1 | 2;
    bitrate: string;
  }
): Promise<ExportRecord & { downloadUrl: string }> {
  const params = new URLSearchParams({
    format: options.format,
    filename: options.filename,
    sampleRate: String(options.sampleRate),
    channels: String(options.channels),
    bitrate: options.bitrate,
  });
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/exports?${params.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/wav' },
    body: wavData,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Export failed');
  }
  return res.json();
}

export async function getAutosaveRecoveryPrompt(id: string): Promise<AutosaveRecoveryPrompt> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/autosave`);
  if (!res.ok) {
    throw new Error('Failed to check autosave draft');
  }
  return res.json();
}

export async function saveProjectAutosave(project: ProjectData): Promise<{ savedAt: string; projectId: string }> {
  const versioned = stampProjectSchemaVersion(project as unknown as Record<string, unknown>);
  const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}/autosave`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(versioned),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Failed to save autosave draft');
  }
  return res.json();
}

export async function discardProjectAutosave(id: string): Promise<void> {
  await fetch(`/api/projects/${encodeURIComponent(id)}/autosave`, { method: 'DELETE' });
}

export async function listProjectSnapshots(id: string): Promise<ProjectSnapshotSummary[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/snapshots`);
  if (!res.ok) return [];
  const data = await res.json();
  return data.snapshots ?? [];
}

export async function createProjectSnapshot(id: string, label?: string): Promise<ProjectSnapshotSummary> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/snapshots`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Failed to create snapshot');
  }
  const data = await res.json();
  return data.snapshot;
}

export async function restoreProjectSnapshot(id: string, snapshotId: string): Promise<ProjectData> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshotId)}/restore`,
    { method: 'POST' }
  );
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Failed to restore snapshot');
  }
  const data = await res.json();
  return data.project;
}

export async function verifyProjectPortability(id: string): Promise<ProjectPortabilityReport> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/portability`);
  if (!res.ok) {
    throw new Error('Failed to verify project portability');
  }
  return res.json();
}
