import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ExportJobQueue, type ExportJobStatus } from '../exportPipeline.ts';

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
