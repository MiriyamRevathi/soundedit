import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CURRENT_PROJECT_SCHEMA_VERSION,
  detectProjectSchemaVersion,
  isCurrentSchemaVersion,
  stampProjectSchemaVersion,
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
