import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CURRENT_PROJECT_SCHEMA_VERSION,
  detectProjectSchemaVersion,
  isCurrentSchemaVersion,
  migrateProjectData,
  stampProjectSchemaVersion,
  validateProjectPayload,
} from '../projectSchema';

describe('SoundForge project schema versioning (PR 011)', () => {
  it('defaults legacy unversioned projects to schema version 1', () => {
    assert.equal(detectProjectSchemaVersion({ id: 'legacy', tracks: [] }), 1);
    assert.equal(detectProjectSchemaVersion(null), 1);
    assert.equal(detectProjectSchemaVersion({ schemaVersion: -3 }), 1);
  });

  it('stamps and validates the current project schema version', () => {
    const stamped = stampProjectSchemaVersion({ id: 'proj-1', name: 'Demo', tracks: [] });
    assert.equal(stamped.schemaVersion, CURRENT_PROJECT_SCHEMA_VERSION);
    assert.equal(isCurrentSchemaVersion(stamped), true);
    assert.equal(isCurrentSchemaVersion({}), false);
  });
});

describe('Project validation and migration pipeline (PR 012)', () => {
  it('rejects malformed payloads and flags out-of-range BPM warnings', () => {
    assert.equal(validateProjectPayload(null).valid, false);
    assert.equal(validateProjectPayload([]).valid, false);
    assert.equal(validateProjectPayload({ id: 'p1' }).valid, false);
    assert.equal(validateProjectPayload({ tracks: [{ id: '' }] }).valid, false);

    const warnRes = validateProjectPayload({ tracks: [{ id: 't1' }], bpm: 999 });
    assert.equal(warnRes.valid, true);
    assert.ok(warnRes.warnings.length >= 2);
  });

  it('migrates legacy v1 project payloads to v2 with safe defaults and clamping', () => {
    const legacy = {
      id: 'legacy-session',
      name: 'Legacy Mix',
      bpm: 400,
      sampleRate: 4000,
      tracks: [{ id: 't1', name: 'Lead', clips: [] }],
    };

    const res = migrateProjectData(legacy);
    assert.equal(res.migrated, true);
    assert.equal(res.fromVersion, 1);
    assert.equal(res.toVersion, CURRENT_PROJECT_SCHEMA_VERSION);
    assert.equal(res.project.schemaVersion, CURRENT_PROJECT_SCHEMA_VERSION);
    assert.equal(res.project.bpm, 240);
    assert.equal(res.project.sampleRate, 8000);
    assert.ok(Array.isArray(res.project.groups));
    assert.ok(Array.isArray(res.project.midiNotes));
    assert.ok(res.project.drumPatterns.length >= 1);
    assert.equal(res.project.tracks[0].eq.length, 5);
  });
});
