import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('Phase 10 release documentation parity (PR 100)', () => {
  it('verifies v1.0.0 package metadata, USER_GUIDE.md, CHANGELOG.md, and README links', () => {
    const root = process.cwd();
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    const guide = fs.readFileSync(path.join(root, 'docs/USER_GUIDE.md'), 'utf8');
    const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');

    assert.equal(pkg.version, '1.0.0');
    assert.ok(readme.includes('docs/USER_GUIDE.md'));
    assert.ok(readme.includes('CHANGELOG.md'));
    assert.ok(guide.includes('SoundForge v1.0.0 User Guide'));
    assert.ok(changelog.includes('## [1.0.0]'));
  });
});
