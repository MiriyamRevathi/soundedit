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
} from '../services/projectSchema';

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const err = await res.json();
      if (err?.error) msg = err.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const studioApi = {
  getCapabilities(): Promise<ServerCapabilities> {
    return jsonRequest('/api/capabilities');
  },

  async listProjects(): Promise<ProjectSummary[]> {
    const data = await jsonRequest<{ projects: ProjectSummary[] }>('/api/projects');
    return data.projects;
  },

  async getProject(id: string): Promise<{ project: ProjectData; recoveredFromBackup: boolean }> {
    const data = await jsonRequest<{ project: Record<string, unknown>; recoveredFromBackup: boolean }>(
      `/api/projects/${encodeURIComponent(id)}`
    );
    const migrated = migrateProjectData(data.project);
    return {
      project: migrated.project,
      recoveredFromBackup: Boolean(data.recoveredFromBackup),
    };
  },

  async createProject(payload: {
    name: string;
    description: string;
    bpm: number;
    initialData: Partial<ProjectData>;
  }): Promise<ProjectData> {
    const data = await jsonRequest<{ project: ProjectData }>('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return data.project;
  },

  async saveProject(project: ProjectData): Promise<ProjectData> {
    const validation = validateProjectPayload(project);
    if (!validation.valid) {
      throw new Error(validation.errors[0] || 'Invalid project payload');
    }
    const versioned = stampProjectSchemaVersion(project as unknown as Record<string, unknown>);
    const data = await jsonRequest<{ project: ProjectData }>(
      `/api/projects/${encodeURIComponent(project.id)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(versioned),
      }
    );
    return data.project;
  },

  async renameProject(id: string, name: string): Promise<ProjectData> {
    const data = await jsonRequest<{ project: ProjectData }>(
      `/api/projects/${encodeURIComponent(id)}/rename`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      }
    );
    return data.project;
  },

  async duplicateProject(id: string): Promise<ProjectData> {
    const data = await jsonRequest<{ project: ProjectData }>(
      `/api/projects/${encodeURIComponent(id)}/duplicate`,
      { method: 'POST' }
    );
    return data.project;
  },

  async deleteProject(id: string): Promise<void> {
    await jsonRequest(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async listProjectFiles(id: string): Promise<{
    audio: { fileName: string; sizeBytes: number; modifiedAt: string }[];
    exports: { fileName: string; sizeBytes: number; modifiedAt: string }[];
    assets: { fileName: string; sizeBytes: number; modifiedAt: string }[];
  }> {
    return jsonRequest(`/api/projects/${encodeURIComponent(id)}/files`);
  },

  async getProjectMediaIndex(id: string, rebuild = false): Promise<MediaAssetIndex> {
    const qs = rebuild ? '?rebuild=true' : '';
    const data = await jsonRequest<{ index: MediaAssetIndex }>(
      `/api/projects/${encodeURIComponent(id)}/media-index${qs}`
    );
    return data.index;
  },

  async findDuplicateMediaAssets(id: string): Promise<DuplicateAssetMatch[]> {
    const data = await jsonRequest<{ duplicates: DuplicateAssetMatch[] }>(
      `/api/projects/${encodeURIComponent(id)}/media-duplicates`
    );
    return data.duplicates;
  },

  async checkMissingMedia(id: string): Promise<MissingMediaReport> {
    return jsonRequest(`/api/projects/${encodeURIComponent(id)}/missing-media`);
  },

  async relinkProjectMedia(
    id: string,
    relinks: RelinkMediaEntry[]
  ): Promise<{ project: ProjectData; relinkedCount: number }> {
    return jsonRequest(`/api/projects/${encodeURIComponent(id)}/relink-media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relinks }),
    });
  },

  async getAutosaveRecoveryPrompt(id: string): Promise<AutosaveRecoveryPrompt> {
    return jsonRequest(`/api/projects/${encodeURIComponent(id)}/autosave`);
  },

  async saveProjectAutosave(project: ProjectData): Promise<{ savedAt: string; projectId: string }> {
    const versioned = stampProjectSchemaVersion(project as unknown as Record<string, unknown>);
    return jsonRequest(`/api/projects/${encodeURIComponent(project.id)}/autosave`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(versioned),
    });
  },

  async discardProjectAutosave(id: string): Promise<{ cleared: boolean }> {
    return jsonRequest(`/api/projects/${encodeURIComponent(id)}/autosave`, { method: 'DELETE' });
  },

  async listProjectSnapshots(id: string): Promise<ProjectSnapshotSummary[]> {
    const data = await jsonRequest<{ snapshots: ProjectSnapshotSummary[] }>(
      `/api/projects/${encodeURIComponent(id)}/snapshots`
    );
    return data.snapshots;
  },

  async createProjectSnapshot(id: string, label?: string): Promise<ProjectSnapshotSummary> {
    const data = await jsonRequest<{ snapshot: ProjectSnapshotSummary }>(
      `/api/projects/${encodeURIComponent(id)}/snapshots`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label }),
      }
    );
    return data.snapshot;
  },

  async restoreProjectSnapshot(id: string, snapshotId: string): Promise<ProjectData> {
    const data = await jsonRequest<{ project: ProjectData }>(
      `/api/projects/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshotId)}/restore`,
      { method: 'POST' }
    );
    return data.project;
  },

  async verifyProjectPortability(id: string): Promise<ProjectPortabilityReport> {
    return jsonRequest(`/api/projects/${encodeURIComponent(id)}/portability`);
  },

  async uploadProjectAudio(
    projectId: string,
    fileName: string,
    data: ArrayBuffer | Blob
  ): Promise<{ fileName: string; sizeBytes: number; duration: number; sampleRate: number; channels: number }> {
    const byteLength = data instanceof ArrayBuffer ? data.byteLength : data.size;
    const header = data instanceof ArrayBuffer ? new Uint8Array(data, 0, Math.min(16, data.byteLength)) : undefined;
    const check = validateAudioUpload(fileName, byteLength, header, { maxBytes: MAX_PROJECT_AUDIO_UPLOAD_BYTES });
    if (!check.valid) {
      throw new Error(check.error || 'Invalid audio upload');
    }
    const res = await fetch(
      `/api/projects/${encodeURIComponent(projectId)}/audio?filename=${encodeURIComponent(fileName)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: data,
      }
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error || 'Failed to upload audio file');
    }
    return res.json();
  },

  async listExports(projectId: string): Promise<ExportRecord[]> {
    const data = await jsonRequest<{ exports: ExportRecord[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/exports`
    );
    return data.exports;
  },

  async exportProjectAudio(
    projectId: string,
    wavData: ArrayBuffer,
    options: {
      filename: string;
      format: 'wav' | 'mp3' | 'flac' | 'ogg';
      sampleRate: number;
      channels: 1 | 2;
      bitrate: string;
    }
  ): Promise<ExportRecord & { downloadUrl: string }> {
    const params = new URLSearchParams({
      filename: options.filename,
      format: options.format,
      sampleRate: String(options.sampleRate),
      channels: String(options.channels),
      bitrate: options.bitrate,
    });
    const res = await fetch(
      `/api/projects/${encodeURIComponent(projectId)}/exports?${params.toString()}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: wavData,
      }
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error || 'Failed to render export');
    }
    return res.json();
  },

  async listLibrary(): Promise<LibraryAsset[]> {
    const data = await jsonRequest<{ assets: LibraryAsset[] }>('/api/library');
    return data.assets;
  },

  async uploadLibraryAsset(fileName: string, data: ArrayBuffer | Blob): Promise<LibraryAsset> {
    const byteLength = data instanceof ArrayBuffer ? data.byteLength : data.size;
    const header = data instanceof ArrayBuffer ? new Uint8Array(data, 0, Math.min(16, data.byteLength)) : undefined;
    const check = validateAudioUpload(fileName, byteLength, header, { maxBytes: MAX_LIBRARY_AUDIO_UPLOAD_BYTES });
    if (!check.valid) {
      throw new Error(check.error || 'Invalid library sample upload');
    }
    const res = await fetch(`/api/library?filename=${encodeURIComponent(fileName)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: data,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error || 'Failed to upload library sample');
    }
    const parsed = await res.json();
    return parsed.asset;
  },

  async deleteLibraryAsset(fileName: string): Promise<void> {
    await jsonRequest(`/api/library/file/${encodeURIComponent(fileName)}`, { method: 'DELETE' });
  },
};
