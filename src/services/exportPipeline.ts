export type ExportAudioFormat = 'wav' | 'mp3' | 'flac' | 'ogg';

export type ExportJobStatus =
  | 'queued'
  | 'rendering'
  | 'encoding'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ExportJobRequest {
  projectId: string;
  format: ExportAudioFormat;
  fileName: string;
  sampleRate: number;
  bitDepth: 16 | 24 | 32;
  channels: 1 | 2;
  bitrate?: string;
}

export interface ExportJobRecord {
  id: string;
  request: ExportJobRequest;
  status: ExportJobStatus;
  progress: number;
  stageLabel: string;
  createdAtMs: number;
  updatedAtMs: number;
  outputBytes?: number;
  error?: string;
}

export type ExportJobExecutor = (
  job: ExportJobRecord,
  reportProgress: (progress: number, status: 'rendering' | 'encoding', stageLabel: string) => void,
  isCancelled: () => boolean
) => Promise<{ outputBytes: number }>;

/**
 * Bounded export job queue providing deterministic ordering, stage progress tracking,
 * and safe user cancellation across queued and in-flight renders.
 */
export class ExportJobQueue {
  private readonly jobs = new Map<string, ExportJobRecord>();
  private readonly order: string[] = [];
  private readonly cancelledIds = new Set<string>();
  private readonly listeners = new Set<(job: ExportJobRecord) => void>();
  private counter = 0;
  private activeCount = 0;

  constructor(private readonly maxConcurrent: number = 1) {}

  onProgress(listener: (job: ExportJobRecord) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(job: ExportJobRecord): void {
    const snap = { ...job, request: { ...job.request } };
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  enqueue(request: ExportJobRequest, nowMs: number = Date.now()): ExportJobRecord {
    this.counter += 1;
    const id = `export-job-${this.counter}`;
    const record: ExportJobRecord = {
      id,
      request: { ...request },
      status: 'queued',
      progress: 0,
      stageLabel: 'Queued',
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };
    this.jobs.set(id, record);
    this.order.push(id);
    this.emit(record);
    return { ...record, request: { ...record.request } };
  }

  cancel(jobId: string, nowMs: number = Date.now()): boolean {
    const job = this.jobs.get(jobId);
    if (!job || job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return false;
    }
    this.cancelledIds.add(jobId);
    job.status = 'cancelled';
    job.stageLabel = 'Cancelled';
    job.updatedAtMs = nowMs;
    this.emit(job);
    return true;
  }

  async processNext(executor: ExportJobExecutor, nowMs: () => number = () => Date.now()): Promise<ExportJobRecord | null> {
    if (this.activeCount >= Math.max(1, this.maxConcurrent)) return null;
    const nextId = this.order.find((id) => this.jobs.get(id)?.status === 'queued');
    if (!nextId) return null;

    const job = this.jobs.get(nextId)!;
    this.activeCount += 1;
    job.status = 'rendering';
    job.progress = 0.05;
    job.stageLabel = 'Rendering mixdown';
    job.updatedAtMs = nowMs();
    this.emit(job);

    try {
      const result = await executor(
        { ...job, request: { ...job.request } },
        (progress, status, stageLabel) => {
          if (this.cancelledIds.has(job.id)) return;
          job.status = status;
          job.progress = Math.max(0, Math.min(1, progress));
          job.stageLabel = stageLabel;
          job.updatedAtMs = nowMs();
          this.emit(job);
        },
        () => this.cancelledIds.has(job.id)
      );

      if (this.cancelledIds.has(job.id)) {
        job.status = 'cancelled';
        job.stageLabel = 'Cancelled';
      } else {
        job.status = 'completed';
        job.progress = 1;
        job.stageLabel = 'Completed';
        job.outputBytes = result.outputBytes;
      }
    } catch (err) {
      if (!this.cancelledIds.has(job.id)) {
        job.status = 'failed';
        job.stageLabel = 'Failed';
        job.error = (err as Error).message;
      }
    } finally {
      job.updatedAtMs = nowMs();
      this.activeCount = Math.max(0, this.activeCount - 1);
      this.emit(job);
    }

    return { ...job, request: { ...job.request } };
  }

  async drain(executor: ExportJobExecutor): Promise<ExportJobRecord[]> {
    const completed: ExportJobRecord[] = [];
    while (true) {
      const res = await this.processNext(executor);
      if (!res) break;
      completed.push(res);
    }
    return completed;
  }

  getJob(jobId: string): ExportJobRecord | null {
    const j = this.jobs.get(jobId);
    return j ? { ...j, request: { ...j.request } } : null;
  }

  listJobs(): ExportJobRecord[] {
    return this.order.map((id) => {
      const j = this.jobs.get(id)!;
      return { ...j, request: { ...j.request } };
    });
  }
}

export interface FfmpegCapabilityStatus {
  available: boolean;
  version: string | null;
  codecs: { mp3: boolean; flac: boolean; ogg: boolean };
  supportedFormats: ExportAudioFormat[];
}

/**
 * Validates and normalizes FFmpeg audio bitrate strings against safe bounded presets.
 */
export function sanitizeFfmpegBitrate(rawBitrate: string | undefined): string {
  const allowed = new Set(['128k', '192k', '256k', '320k']);
  const clean = String(rawBitrate ?? '320k').trim().toLowerCase();
  return allowed.has(clean) ? clean : '320k';
}

/**
 * Parses `ffmpeg -version` / encoder capability text into structured runtime availability flags.
 */
export function parseFfmpegCapabilities(
  versionOutput: string | null,
  encodersOutput: string | null = null
): FfmpegCapabilityStatus {
  if (!versionOutput || !/ffmpeg version/i.test(versionOutput)) {
    return {
      available: false,
      version: null,
      codecs: { mp3: false, flac: false, ogg: false },
      supportedFormats: ['wav'],
    };
  }

  const verMatch = versionOutput.match(/ffmpeg version\s+([^\s]+)/i);
  const version = verMatch ? verMatch[1] : 'unknown';
  const enc = encodersOutput ?? 'libmp3lame flac libvorbis';
  const codecs = {
    mp3: /\blibmp3lame\b/i.test(enc),
    flac: /\bflac\b/i.test(enc),
    ogg: /\blibvorbis\b/i.test(enc),
  };
  const supportedFormats: ExportAudioFormat[] = ['wav'];
  if (codecs.mp3) supportedFormats.push('mp3');
  if (codecs.flac) supportedFormats.push('flac');
  if (codecs.ogg) supportedFormats.push('ogg');

  return {
    available: true,
    version,
    codecs,
    supportedFormats,
  };
}

/**
 * Validates RIFF/WAVE magic header bytes before accepting raw PCM upload or invoking FFmpeg.
 */
export function hasValidWavHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 44) return false;
  return (
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  );
}

/**
 * Builds deterministic, injection-safe argv array for `execFile('ffmpeg', args)`.
 */
export function buildFfmpegTranscodeArgs(options: {
  inputWavPath: string;
  outputPath: string;
  format: Exclude<ExportAudioFormat, 'wav'>;
  sampleRate: number;
  channels: 1 | 2;
  bitrate?: string;
}): string[] {
  const safeRate = Math.max(8000, Math.min(192000, Math.round(options.sampleRate || 44100)));
  const safeCh = options.channels === 1 ? '1' : '2';
  const safeBitrate = sanitizeFfmpegBitrate(options.bitrate);

  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    options.inputWavPath,
    '-vn',
    '-ar',
    String(safeRate),
    '-ac',
    safeCh,
  ];

  if (options.format === 'mp3') {
    args.push('-c:a', 'libmp3lame', '-b:a', safeBitrate);
  } else if (options.format === 'ogg') {
    args.push('-c:a', 'libvorbis', '-b:a', safeBitrate);
  } else if (options.format === 'flac') {
    args.push('-c:a', 'flac', '-compression_level', '5');
  }

  args.push(options.outputPath);
  return args;
}
