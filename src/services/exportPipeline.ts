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

export interface ParsedWavMetadata {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitDepth: number;
  dataBytes: number;
  durationSec: number;
}

export interface ExportIntegrityReport {
  valid: boolean;
  format: ExportAudioFormat;
  byteLength: number;
  headerValid: boolean;
  wavMetadata: ParsedWavMetadata | null;
  sha256Hex: string;
  errors: string[];
}

export interface ExportSidecarMetadata {
  schemaVersion: 1;
  projectId: string;
  fileName: string;
  format: ExportAudioFormat;
  createdAt: string;
  sha256Hex: string;
  byteLength: number;
  sampleRate: number;
  channels: number;
  bitDepth: number;
  durationSec: number;
  loudnessPresetId?: string;
  integratedLufs?: number;
  truePeakDbtp?: number;
  attributionCredits: string[];
}

/**
 * Parses standard 44-byte RIFF/WAVE header fields cleanly without executing untrusted audio frames.
 */
export function parseWavHeaderMetadata(bytes: Uint8Array): ParsedWavMetadata | null {
  if (!hasValidWavHeader(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const audioFormat = view.getUint16(20, true);
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const byteRate = view.getUint32(28, true);
  const blockAlign = view.getUint16(32, true);
  const bitDepth = view.getUint16(34, true);
  const dataTag =
    String.fromCharCode(bytes[36], bytes[37], bytes[38], bytes[39]);
  if (dataTag !== 'data') return null;

  const dataBytes = view.getUint32(40, true);
  if (byteRate <= 0 || channels <= 0 || sampleRate <= 0) return null;

  return {
    audioFormat,
    channels,
    sampleRate,
    byteRate,
    blockAlign,
    bitDepth,
    dataBytes,
    durationSec: Number((dataBytes / byteRate).toFixed(4)),
  };
}

/**
 * Computes SHA-256 hex digest over binary export bytes using WebCrypto (works in Node 22+ and browsers).
 */
export async function computeExportSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Validates exported container headers, duration/sample-rate/channel expectations, and SHA-256 integrity.
 */
export async function verifyExportedAudioIntegrity(
  bytes: Uint8Array,
  format: ExportAudioFormat,
  expected: Partial<{ sampleRate: number; channels: number; bitDepth: number; minDurationSec: number }> = {}
): Promise<ExportIntegrityReport> {
  const errors: string[] = [];
  const sha256Hex = await computeExportSha256Hex(bytes);

  if (bytes.byteLength < 44) {
    errors.push('Export payload is truncated (< 44 bytes).');
    return {
      valid: false,
      format,
      byteLength: bytes.byteLength,
      headerValid: false,
      wavMetadata: null,
      sha256Hex,
      errors,
    };
  }

  let headerValid = true;
  let wavMetadata: ParsedWavMetadata | null = null;

  if (format === 'wav') {
    wavMetadata = parseWavHeaderMetadata(bytes);
    if (!wavMetadata) {
      headerValid = false;
      errors.push('Invalid RIFF/WAVE header.');
    } else {
      if (bytes.byteLength < 44 + wavMetadata.dataBytes) {
        headerValid = false;
        errors.push('WAV payload shorter than declared data chunk size.');
      }
      if (expected.sampleRate && wavMetadata.sampleRate !== expected.sampleRate) {
        errors.push(`Sample rate mismatch: expected ${expected.sampleRate}, got ${wavMetadata.sampleRate}.`);
      }
      if (expected.channels && wavMetadata.channels !== expected.channels) {
        errors.push(`Channel count mismatch: expected ${expected.channels}, got ${wavMetadata.channels}.`);
      }
      if (expected.bitDepth && wavMetadata.bitDepth !== expected.bitDepth) {
        errors.push(`Bit depth mismatch: expected ${expected.bitDepth}, got ${wavMetadata.bitDepth}.`);
      }
      if (expected.minDurationSec && wavMetadata.durationSec < expected.minDurationSec) {
        errors.push(`Duration shorter than minimum ${expected.minDurationSec}s.`);
      }
    }
  } else if (format === 'flac') {
    headerValid =
      bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43; // fLaC
    if (!headerValid) errors.push('Missing fLaC stream header.');
  } else if (format === 'ogg') {
    headerValid =
      bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53; // OggS
    if (!headerValid) errors.push('Missing OggS container header.');
  }

  return {
    valid: headerValid && errors.length === 0,
    format,
    byteLength: bytes.byteLength,
    headerValid,
    wavMetadata,
    sha256Hex,
    errors,
  };
}

/**
 * Generates an immutable `.export-meta.json` sidecar record with SHA-256 digest and attribution credits.
 */
export function createExportSidecarMetadata(
  request: ExportJobRequest,
  integrity: ExportIntegrityReport,
  attributionCredits: string[] = [],
  loudness?: { presetId?: string; integratedLufs?: number; truePeakDbtp?: number }
): ExportSidecarMetadata {
  return {
    schemaVersion: 1,
    projectId: request.projectId,
    fileName: request.fileName,
    format: request.format,
    createdAt: new Date().toISOString(),
    sha256Hex: integrity.sha256Hex,
    byteLength: integrity.byteLength,
    sampleRate: integrity.wavMetadata?.sampleRate ?? request.sampleRate,
    channels: integrity.wavMetadata?.channels ?? request.channels,
    bitDepth: integrity.wavMetadata?.bitDepth ?? request.bitDepth,
    durationSec: integrity.wavMetadata?.durationSec ?? 0,
    ...(loudness?.presetId ? { loudnessPresetId: loudness.presetId } : {}),
    ...(typeof loudness?.integratedLufs === 'number' ? { integratedLufs: loudness.integratedLufs } : {}),
    ...(typeof loudness?.truePeakDbtp === 'number' ? { truePeakDbtp: loudness.truePeakDbtp } : {}),
    attributionCredits: [...attributionCredits],
  };
}
