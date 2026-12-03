import type { ProjectData } from '../types/daw';

export const CURRENT_PROJECT_SCHEMA_VERSION = 2;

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
