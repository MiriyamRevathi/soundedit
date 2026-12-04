import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('Phase 10 E2E critical-path spec & route parity (PR 097)', () => {
  it('verifies Playwright config, critical-path E2E spec, and referenced server health/capabilities routes exist', () => {
    const root = process.cwd();
    const configSrc = fs.readFileSync(path.join(root, 'playwright.config.ts'), 'utf8');
    const specSrc = fs.readFileSync(path.join(root, 'tests/e2e/daw-critical-path.spec.ts'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');

    assert.ok(configSrc.includes('/api/health'));
    assert.ok(specSrc.includes("test.describe('SoundForge DAW Critical Paths'"));
    assert.ok(specSrc.includes('/api/capabilities'));
    assert.ok(serverSrc.includes("app.get('/api/health'"));
    assert.ok(serverSrc.includes("app.get('/api/version'"));
    assert.ok(serverSrc.includes("app.get('/api/capabilities'"));
  });
});
