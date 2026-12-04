import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ExportJobQueue,
  buildFfmpegTranscodeArgs,
  createExportSidecarMetadata,
  hasValidWavHeader,
  parseFfmpegCapabilities,
  parseWavHeaderMetadata,
  sanitizeFfmpegBitrate,
  verifyExportedAudioIntegrity,
  type ExportJobStatus,
} from '../exportPipeline.ts';
import { encodeFloatChannelsToWavBuffer } from '../../audio/wavEncoder.ts';

describe('Phase 9 exportPipeline — PR 087 export job queue and progress reporting', () => {
  it('processes queued export jobs sequentially, streams progress stages, and honors cancellation', async () => {
    const queue = new ExportJobQueue(1);
    const seenStages: Array<{ id: string; status: ExportJobStatus; progress: number }> = [];
    const unsubscribe = queue.onProgress((job) => {
      seenStages.push({ id: job.id, status: job.status, progress: job.progress });
    });

    const j1 = queue.enqueue({
      projectId: 'proj-1',
      format: 'wav',
      fileName: 'master_v1.wav',
      sampleRate: 48000,
      bitDepth: 24,
      channels: 2,
    });
    const j2 = queue.enqueue({
      projectId: 'proj-1',
      format: 'flac',
      fileName: 'master_v1.flac',
      sampleRate: 48000,
      bitDepth: 24,
      channels: 2,
    });
    const j3 = queue.enqueue({
      projectId: 'proj-1',
      format: 'mp3',
      fileName: 'master_v1.mp3',
      sampleRate: 44100,
      bitDepth: 16,
      channels: 2,
      bitrate: '320k',
    });

    assert.equal(queue.cancel(j2.id), true);
    assert.equal(queue.cancel(j2.id), false);

    const results = await queue.drain(async (job, reportProgress) => {
      reportProgress(0.45, 'rendering', 'Offline mixing tracks');
      reportProgress(0.85, 'encoding', `Encoding ${job.request.format.toUpperCase()}`);
      return { outputBytes: job.request.format === 'wav' ? 96044 : 18200 };
    });

    unsubscribe();
    assert.equal(results.length, 2);
    assert.equal(queue.getJob(j1.id)?.status, 'completed');
    assert.equal(queue.getJob(j1.id)?.outputBytes, 96044);
    assert.equal(queue.getJob(j2.id)?.status, 'cancelled');
    assert.equal(queue.getJob(j3.id)?.status, 'completed');
    assert.ok(seenStages.some((s) => s.id === j1.id && s.status === 'encoding' && s.progress === 0.85));
  });
});

describe('Phase 9 wavEncoder — PR 088 WAV bit-depth and dither options', () => {
  it('encodes 16-bit, 24-bit PCM, and 32-bit float headers accurately and decorrelates low-level signal via TPDF dither', () => {
    const sampleRate = 48000;
    const frames = 2048;
    // Ultra-quiet -93 dBFS sine below 0.5 LSB of 16-bit PCM (0x8000^-1 = -90.3 dB)
    const tiny = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      tiny[i] = 0.00001 * Math.sin((2 * Math.PI * 1000 * i) / sampleRate);
    }

    const pcm16None = new DataView(encodeFloatChannelsToWavBuffer([tiny], sampleRate, 16, { dither: 'none' }));
    const pcm16Tpdf = new DataView(encodeFloatChannelsToWavBuffer([tiny], sampleRate, 16, { dither: 'tpdf', ditherSeed: 99 }));
    const pcm24Shaped = new DataView(encodeFloatChannelsToWavBuffer([tiny], sampleRate, 24, { dither: 'noise-shaped', ditherSeed: 99 }));
    const float32 = new DataView(encodeFloatChannelsToWavBuffer([tiny], sampleRate, 32));

    assert.equal(pcm16None.getUint16(20, true), 1); // PCM
    assert.equal(pcm16None.getUint16(34, true), 16);
    assert.equal(pcm24Shaped.getUint16(34, true), 24);
    assert.equal(pcm24Shaped.byteLength, 44 + frames * 3);
    assert.equal(float32.getUint16(20, true), 3); // IEEE Float
    assert.equal(float32.getUint16(34, true), 32);

    // Without dither, ultra-quiet sine quantizes identically to all zeros; with TPDF it produces ±1 LSB activity
    let nonZeroNone = 0;
    let nonZeroTpdf = 0;
    for (let i = 0; i < frames; i++) {
      if (pcm16None.getInt16(44 + i * 2, true) !== 0) nonZeroNone++;
      if (pcm16Tpdf.getInt16(44 + i * 2, true) !== 0) nonZeroTpdf++;
    }
    assert.equal(nonZeroNone, 0);
    assert.ok(nonZeroTpdf > 100);
  });
});

describe('Phase 9 exportPipeline — PR 089 FFmpeg availability and format conversion hardening', () => {
  it('parses FFmpeg availability/codecs, validates RIFF/WAVE header bytes, and builds safe transcode argv', () => {
    const missing = parseFfmpegCapabilities(null);
    assert.equal(missing.available, false);
    assert.deepEqual(missing.supportedFormats, ['wav']);

    const ready = parseFfmpegCapabilities(
      'ffmpeg version 7.0.1-static',
      'libmp3lame\nflac\nlibvorbis'
    );
    assert.equal(ready.available, true);
    assert.equal(ready.version, '7.0.1-static');
    assert.deepEqual(ready.supportedFormats, ['wav', 'mp3', 'flac', 'ogg']);

    assert.equal(sanitizeFfmpegBitrate('evil;rm'), '320k');
    assert.equal(sanitizeFfmpegBitrate('192k'), '192k');

    const bogusWav = new Uint8Array(64).fill(0x41);
    assert.equal(hasValidWavHeader(bogusWav), false);
    const validWav = new Uint8Array(encodeFloatChannelsToWavBuffer([new Float32Array(32)], 44100, 16));
    assert.equal(hasValidWavHeader(validWav), true);

    const args = buildFfmpegTranscodeArgs({
      inputWavPath: '/tmp/in.wav',
      outputPath: '/tmp/out.mp3',
      format: 'mp3',
      sampleRate: 48000,
      channels: 2,
      bitrate: '256k',
    });
    assert.ok(args.includes('libmp3lame'));
    assert.ok(args.includes('256k'));
    assert.ok(args.includes('-vn'));
    assert.equal(args[args.length - 1], '/tmp/out.mp3');
  });
});

describe('Phase 9 exportPipeline — PR 090 exported-file metadata and integrity validation', () => {
  it('verifies valid WAV export SHA-256 and metadata while flagging truncated or mismatched payloads', async () => {
    const sampleRate = 48000;
    const frames = 24000; // 0.5s
    const wavBytes = new Uint8Array(
      encodeFloatChannelsToWavBuffer(
        [new Float32Array(frames), new Float32Array(frames)],
        sampleRate,
        24
      )
    );

    const parsed = parseWavHeaderMetadata(wavBytes);
    assert.ok(parsed);
    assert.equal(parsed.channels, 2);
    assert.equal(parsed.sampleRate, 48000);
    assert.equal(parsed.bitDepth, 24);
    assert.equal(parsed.durationSec, 0.5);

    const okReport = await verifyExportedAudioIntegrity(wavBytes, 'wav', {
      sampleRate: 48000,
      channels: 2,
      bitDepth: 24,
      minDurationSec: 0.4,
    });
    assert.equal(okReport.valid, true);
    assert.equal(okReport.sha256Hex.length, 64);

    const sidecar = createExportSidecarMetadata(
      {
        projectId: 'proj-90',
        format: 'wav',
        fileName: 'final_master.wav',
        sampleRate: 48000,
        bitDepth: 24,
        channels: 2,
      },
      okReport,
      ['Street Loop by A. Artist [cc-by-4.0]'],
      { presetId: 'spotify-streaming', integratedLufs: -14.1, truePeakDbtp: -1.1 }
    );
    assert.equal(sidecar.sha256Hex, okReport.sha256Hex);
    assert.equal(sidecar.attributionCredits.length, 1);

    const truncated = wavBytes.slice(0, 100);
    const badReport = await verifyExportedAudioIntegrity(truncated, 'wav');
    assert.equal(badReport.valid, false);
    assert.ok(badReport.errors.some((e) => e.includes('shorter')));
  });
});
