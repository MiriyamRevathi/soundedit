import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyClipMediaRelinks,
  CURRENT_PROJECT_SCHEMA_VERSION,
  detectProjectSchemaVersion,
  findMissingProjectMedia,
  isCurrentSchemaVersion,
  MAX_PROJECT_AUDIO_UPLOAD_BYTES,
  migrateProjectData,
  stampProjectSchemaVersion,
  validateAudioUpload,
  validateProjectPayload,
} from '../projectSchema';
import {
  atomicSaveProjectFiles,
  buildAutosaveRecoveryPrompt,
  buildProjectMediaIndex,
  clearAutosaveDraft,
  computeBufferSha256,
  createProjectSnapshot,
  findDuplicateAssetByHash,
  listDuplicateMediaGroups,
  listProjectSnapshots,
  loadProjectWithRecovery,
  readOrBuildProjectMediaIndex,
  resolveSafeStoragePath,
  restoreProjectSnapshot,
  saveAutosaveDraft,
  upsertMediaIndexEntry,
  verifyProjectPortability,
} from '../projectStorageFs';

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

describe('Atomic project save and backup recovery (PR 013)', () => {
  it('writes atomically, rotates backups, and recovers corrupted project.json from backup', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soundforge-pr013-'));
    try {
      const initial = atomicSaveProjectFiles(tmpDir, 'demo', {
        name: 'First Save',
        bpm: 118,
        tracks: [{ id: 't1', name: 'Drums', clips: [] }],
      });
      assert.equal(initial.name, 'First Save');
      assert.equal(fs.existsSync(path.join(tmpDir, 'project.json')), true);

      const second = atomicSaveProjectFiles(tmpDir, 'demo', {
        name: 'Second Save',
        bpm: 124,
        tracks: [{ id: 't1', name: 'Drums', clips: [] }],
      });
      assert.equal(second.name, 'Second Save');
      assert.equal(fs.existsSync(path.join(tmpDir, 'project.backup.json')), true);

      // Corrupt primary project.json and verify recovery from backup
      fs.writeFileSync(path.join(tmpDir, 'project.json'), '{not-valid-json', 'utf-8');
      const recovered = loadProjectWithRecovery(tmpDir, 'demo');
      assert.equal(recovered.recoveredFromBackup, true);
      assert.equal(recovered.project.name, 'First Save');
      assert.equal(recovered.project.bpm, 118);

      // Subsequent load should succeed cleanly without backup flag
      const cleanReload = loadProjectWithRecovery(tmpDir, 'demo');
      assert.equal(cleanReload.recoveredFromBackup, false);
      assert.throws(() => resolveSafeStoragePath(tmpDir, '..', 'escape.json'), /escapes/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

function createMinimalWavBuffer(sampleRate = 44100, channels = 2, frames = 44100): Buffer {
  const blockAlign = channels * 2;
  const byteRate = sampleRate * blockAlign;
  const dataSize = frames * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

describe('Media asset metadata index (PR 014)', () => {
  it('builds and upserts media-index.json with WAV metadata', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soundforge-pr014-'));
    try {
      const audioDir = path.join(tmpDir, 'audio');
      fs.mkdirSync(audioDir, { recursive: true });
      fs.writeFileSync(path.join(audioDir, 'kick.wav'), createMinimalWavBuffer(48000, 1, 24000));

      const built = buildProjectMediaIndex(tmpDir, 'demo');
      assert.equal(built.entries.length, 1);
      assert.equal(built.entries[0].fileName, 'kick.wav');
      assert.equal(built.entries[0].sampleRate, 48000);
      assert.equal(built.entries[0].channels, 1);
      assert.equal(built.entries[0].duration, 0.5);

      const updated = upsertMediaIndexEntry(tmpDir, 'demo', {
        fileName: 'snare.wav',
        ext: '.wav',
        sizeBytes: 1024,
        duration: 0.25,
        sampleRate: 44100,
        channels: 2,
        indexedAt: new Date().toISOString(),
      });
      assert.equal(updated.entries.length, 2);
      assert.equal(readOrBuildProjectMediaIndex(tmpDir, 'demo').entries[1].fileName, 'snare.wav');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Missing-media detection and relink workflow (PR 015)', () => {
  it('detects missing project/library clips and relinks valid targets', () => {
    const migrated = migrateProjectData({
      id: 'proj-relink',
      tracks: [
        {
          id: 't1',
          name: 'Vocals',
          clips: [
            {
              id: 'c1',
              name: 'Lead Take',
              fileName: 'missing_take.wav',
              sourceType: 'project',
              startTime: 0,
              offset: 0,
              duration: 4,
              sourceDuration: 4,
              fadeIn: 0,
              fadeOut: 0,
              gain: 1,
              color: '#A78BFA',
            },
            {
              id: 'c2',
              name: 'Hat Loop',
              fileName: 'lib_hat.wav',
              sourceType: 'library',
              startTime: 0,
              offset: 0,
              duration: 2,
              sourceDuration: 2,
              fadeIn: 0,
              fadeOut: 0,
              gain: 1,
              color: '#F472B6',
            },
          ],
        },
      ],
    });

    const projectPool = new Set(['recovered_take.wav']);
    const libraryPool = new Set(['lib_hat.wav']);

    const report = findMissingProjectMedia(migrated.project, projectPool, libraryPool);
    assert.equal(report.missingCount, 1);
    assert.equal(report.missing[0].clipId, 'c1');

    const relinked = applyClipMediaRelinks(
      migrated.project,
      [{ clipId: 'c1', newFileName: 'recovered_take.wav' }],
      projectPool,
      libraryPool
    );
    assert.equal(relinked.relinkedCount, 1);
    assert.equal(findMissingProjectMedia(relinked.project, projectPool, libraryPool).missingCount, 0);

    assert.throws(
      () =>
        applyClipMediaRelinks(
          migrated.project,
          [{ clipId: 'c1', newFileName: 'still_missing.wav' }],
          projectPool,
          libraryPool
        ),
      /not found/i
    );
  });
});

describe('Project autosave and recovery prompts (PR 016)', () => {
  it('flags newer autosave drafts for recovery prompt and clears them cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soundforge-pr016-'));
    try {
      const saved = atomicSaveProjectFiles(tmpDir, 'demo', {
        name: 'Saved Take',
        bpm: 120,
        tracks: [{ id: 't1', name: 'Synth', clips: [] }],
      });
      assert.equal(buildAutosaveRecoveryPrompt(tmpDir, 'demo').hasDraft, false);

      const futureIso = new Date(Date.parse(saved.updatedAt) + 60_000).toISOString();
      saveAutosaveDraft(tmpDir, 'demo', { ...saved, name: 'Unsaved Draft' }, futureIso);

      const prompt = buildAutosaveRecoveryPrompt(tmpDir, 'demo');
      assert.equal(prompt.hasDraft, true);
      assert.equal(prompt.isNewerThanSaved, true);
      assert.equal(prompt.draft?.name, 'Unsaved Draft');

      const pastIso = new Date(Date.parse(saved.updatedAt) - 60_000).toISOString();
      saveAutosaveDraft(tmpDir, 'demo', { ...saved, name: 'Stale Draft' }, pastIso);
      assert.equal(buildAutosaveRecoveryPrompt(tmpDir, 'demo').isNewerThanSaved, false);

      assert.equal(clearAutosaveDraft(tmpDir), true);
      assert.equal(buildAutosaveRecoveryPrompt(tmpDir, 'demo').hasDraft, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Project snapshots and restore points (PR 017)', () => {
  it('creates, lists, and restores immutable project snapshots', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soundforge-pr017-'));
    try {
      atomicSaveProjectFiles(tmpDir, 'demo', {
        name: 'Pre-Mix',
        bpm: 110,
        tracks: [{ id: 't1', name: 'Bass', clips: [] }],
      });
      const snap = createProjectSnapshot(tmpDir, 'demo', 'Before Mastering');
      assert.equal(snap.label, 'Before Mastering');
      assert.equal(snap.trackCount, 1);

      atomicSaveProjectFiles(tmpDir, 'demo', {
        name: 'Over-Processed',
        bpm: 140,
        tracks: [],
      });

      const list = listProjectSnapshots(tmpDir);
      assert.equal(list.length, 1);
      assert.equal(list[0].snapshotId, snap.snapshotId);

      const restored = restoreProjectSnapshot(tmpDir, 'demo', snap.snapshotId);
      assert.equal(restored.name, 'Pre-Mix');
      assert.equal(restored.bpm, 110);
      assert.equal(restored.tracks.length, 1);
      assert.throws(() => restoreProjectSnapshot(tmpDir, 'demo', 'missing-id'), /not found/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Media import validation and size limits (PR 018)', () => {
  it('validates allowed audio headers and rejects spoofed, oversized, or unsupported uploads', () => {
    const wav = createMinimalWavBuffer(44100, 2, 100);
    assert.equal(validateAudioUpload('stem.wav', wav.length, wav.subarray(0, 16)).valid, true);

    const flacHeader = Buffer.from('fLaC\x00\x00\x00\x22\x10\x00\x10\x00');
    assert.equal(validateAudioUpload('lossless.flac', 2048, flacHeader).valid, true);

    // Spoofed HTML payload claiming to be .wav
    const htmlPayload = Buffer.from('<html><body>not audio</body></html>');
    const spoofed = validateAudioUpload('evil.wav', htmlPayload.length, htmlPayload.subarray(0, 16));
    assert.equal(spoofed.valid, false);
    assert.match(spoofed.error ?? '', /Invalid WAV/i);

    // Unsupported extension
    assert.equal(validateAudioUpload('script.exe', 1024, wav.subarray(0, 16)).valid, false);

    // Oversized payload
    const oversized = validateAudioUpload(
      'huge.wav',
      MAX_PROJECT_AUDIO_UPLOAD_BYTES + 1,
      wav.subarray(0, 16)
    );
    assert.equal(oversized.valid, false);
    assert.match(oversized.error ?? '', /exceeds limit/i);
  });
});

describe('Audio asset hashing and duplicate detection (PR 019)', () => {
  it('computes SHA-256 hashes and detects duplicate audio assets', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soundforge-pr019-'));
    try {
      const audioDir = path.join(tmpDir, 'audio');
      fs.mkdirSync(audioDir, { recursive: true });

      const wavA = createMinimalWavBuffer(44100, 2, 128);
      const wavB = Buffer.from(wavA);
      const wavUnique = createMinimalWavBuffer(48000, 2, 128);

      fs.writeFileSync(path.join(audioDir, 'take1.wav'), wavA);
      fs.writeFileSync(path.join(audioDir, 'take1_copy.wav'), wavB);
      fs.writeFileSync(path.join(audioDir, 'unique.wav'), wavUnique);

      const digestA = computeBufferSha256(wavA);
      assert.equal(digestA.length, 64);
      assert.equal(digestA, computeBufferSha256(wavB));
      assert.notEqual(digestA, computeBufferSha256(wavUnique));

      const match = findDuplicateAssetByHash(tmpDir, 'demo', digestA);
      assert.ok(match);
      assert.equal(match.fileName, 'take1.wav');

      const groups = listDuplicateMediaGroups(tmpDir, 'demo');
      assert.equal(groups.length, 1);
      assert.deepEqual(groups[0].files, ['take1.wav', 'take1_copy.wav']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Project portability verification (PR 020)', () => {
  it('verifies self-contained portability and flags missing, external library, and unsafe clips', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soundforge-pr020-'));
    const libDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soundforge-pr020-lib-'));
    try {
      const audioDir = path.join(tmpDir, 'audio');
      fs.mkdirSync(audioDir, { recursive: true });
      fs.writeFileSync(path.join(audioDir, 'kick.wav'), createMinimalWavBuffer(44100, 2, 128));
      fs.writeFileSync(path.join(libDir, 'shared_hat.wav'), createMinimalWavBuffer(44100, 2, 128));

      // First save + second save so project.backup.json exists
      const basePayload = {
        name: 'Portable Session',
        bpm: 120,
        tracks: [
          {
            id: 't1',
            name: 'Kick',
            clips: [
              {
                id: 'c1',
                name: 'Kick Stem',
                fileName: 'kick.wav',
                sourceType: 'project',
                startTime: 0,
                offset: 0,
                duration: 1,
                sourceDuration: 1,
                fadeIn: 0,
                fadeOut: 0,
                gain: 1,
                color: '#A78BFA',
              },
            ],
          },
        ],
      };
      atomicSaveProjectFiles(tmpDir, 'demo', basePayload);
      atomicSaveProjectFiles(tmpDir, 'demo', basePayload);

      const clean = verifyProjectPortability(tmpDir, 'demo', libDir);
      assert.equal(clean.portable, true);
      assert.equal(clean.selfContained, true);
      assert.equal(clean.hasBackup, true);
      assert.equal(clean.missingMediaCount, 0);

      // Add a library clip reference -> portable=true, selfContained=false
      atomicSaveProjectFiles(tmpDir, 'demo', {
        ...basePayload,
        tracks: [
          {
            ...basePayload.tracks[0],
            clips: [
              ...basePayload.tracks[0].clips,
              {
                ...basePayload.tracks[0].clips[0],
                id: 'c2',
                name: 'Shared Hat',
                fileName: 'shared_hat.wav',
                sourceType: 'library',
              },
            ],
          },
        ],
      });
      const withLib = verifyProjectPortability(tmpDir, 'demo', libDir);
      assert.equal(withLib.portable, true);
      assert.equal(withLib.selfContained, false);
      assert.deepEqual(withLib.externalLibraryClips, ['shared_hat.wav']);

      // Add an unsafe missing clip -> portable=false
      atomicSaveProjectFiles(tmpDir, 'demo', {
        ...basePayload,
        tracks: [
          {
            ...basePayload.tracks[0],
            clips: [
              {
                ...basePayload.tracks[0].clips[0],
                id: 'c3',
                name: 'Broken',
                fileName: '../secret.wav',
              },
            ],
          },
        ],
      });
      const broken = verifyProjectPortability(tmpDir, 'demo', libDir);
      assert.equal(broken.portable, false);
      assert.ok(broken.issues.some((i) => i.code === 'UNSAFE_PATH'));
      assert.ok(broken.issues.some((i) => i.code === 'MISSING_MEDIA'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(libDir, { recursive: true, force: true });
    }
  });
});
