import fs from 'fs';
import path from 'path';
import type { ProjectData } from '../types/daw';
import {
  CURRENT_PROJECT_SCHEMA_VERSION,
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
