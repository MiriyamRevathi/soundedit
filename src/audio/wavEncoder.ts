/**
 * Real RIFF PCM / IEEE-Float WAV encoder & resampler for Web Audio API AudioBuffers.
 * Supports 16-bit PCM, 24-bit PCM, and 32-bit float, mono or stereo.
 */

export type WavDitherMode = 'none' | 'tpdf' | 'noise-shaped';

export interface WavEncodeOptions {
  bitDepth?: 16 | 24 | 32;
  channels?: 1 | 2;
  targetSampleRate?: number;
  dither?: WavDitherMode;
  ditherSeed?: number;
}

export async function resampleAudioBuffer(
  buffer: AudioBuffer,
  targetSampleRate: number,
  targetChannels: 1 | 2 = buffer.numberOfChannels >= 2 ? 2 : 1
): Promise<AudioBuffer> {
  if (buffer.sampleRate === targetSampleRate && buffer.numberOfChannels === targetChannels) {
    return buffer;
  }
  const length = Math.max(1, Math.round(buffer.duration * targetSampleRate));
  const offline = new OfflineAudioContext(targetChannels, length, targetSampleRate);
  const src = offline.createBufferSource();
  src.buffer = buffer;
  src.connect(offline.destination);
  src.start(0);
  return offline.startRendering();
}

export function encodeAudioBufferToWav(
  buffer: AudioBuffer,
  options: WavEncodeOptions = {}
): ArrayBuffer {
  const bitDepth = options.bitDepth ?? 16;
  const numChannels = options.channels ?? (buffer.numberOfChannels >= 2 ? 2 : 1);
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;

  const channelArrays: Float32Array[] = [];
  if (numChannels === 1) {
    const mono = new Float32Array(numFrames);
    if (buffer.numberOfChannels === 1) {
      mono.set(buffer.getChannelData(0));
    } else {
      const left = buffer.getChannelData(0);
      const right = buffer.getChannelData(1);
      for (let i = 0; i < numFrames; i++) {
        mono[i] = (left[i] + right[i]) * 0.5;
      }
    }
    channelArrays.push(mono);
  } else {
    const left = buffer.getChannelData(0);
    const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
    channelArrays.push(left, right);
  }

  return encodeFloatChannelsToWavBuffer(channelArrays, sampleRate, bitDepth, {
    dither: options.dither,
    ditherSeed: options.ditherSeed,
  });
}

export function encodeFloatChannelsToWavBuffer(
  channels: Float32Array[],
  sampleRate: number,
  bitDepth: 16 | 24 | 32 = 16,
  options: { dither?: WavDitherMode; ditherSeed?: number } = {}
): ArrayBuffer {
  const numChannels = channels.length;
  const numFrames = channels[0]?.length ?? 0;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const audioFormat = bitDepth === 32 ? 3 : 1;
  const dither: WavDitherMode = bitDepth === 32 ? 'none' : options.dither ?? 'none';

  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);
  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, audioFormat, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  // Deterministic LCG PRNG for reproducible TPDF / noise-shaped dithering
  let prngState = (options.ditherSeed ?? 202609) >>> 0 || 1;
  const nextRand01 = () => {
    prngState = (prngState * 1664525 + 1013904223) >>> 0;
    return prngState / 0xffffffff;
  };
  const lsbStep = bitDepth === 16 ? 1 / 0x8000 : bitDepth === 24 ? 1 / 0x800000 : 0;
  const errPrev = new Float64Array(numChannels);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const raw = channels[ch][i] ?? 0;
      let target = Number.isFinite(raw) ? raw : 0;
      if (dither !== 'none' && lsbStep > 0) {
        const tpdf = (nextRand01() - nextRand01()) * lsbStep;
        const shaped = dither === 'noise-shaped' ? target - 0.5 * errPrev[ch] + tpdf : target + tpdf;
        target = shaped;
      }
      const s = Math.max(-1, Math.min(1, target));
      if (bitDepth === 16) {
        const qInt = Math.max(-0x8000, Math.min(0x7fff, Math.round(s * 0x8000)));
        if (dither === 'noise-shaped') {
          errPrev[ch] = qInt / 0x8000 - Math.max(-1, Math.min(1, Number.isFinite(raw) ? raw : 0));
        }
        view.setInt16(offset, qInt, true);
        offset += 2;
      } else if (bitDepth === 24) {
        const qInt = Math.max(-0x800000, Math.min(0x7fffff, Math.round(s * 0x800000)));
        if (dither === 'noise-shaped') {
          errPrev[ch] = qInt / 0x800000 - Math.max(-1, Math.min(1, Number.isFinite(raw) ? raw : 0));
        }
        view.setUint8(offset, qInt & 0xff);
        view.setUint8(offset + 1, (qInt >> 8) & 0xff);
        view.setUint8(offset + 2, (qInt >> 16) & 0xff);
        offset += 3;
      } else {
        view.setFloat32(offset, s, true);
        offset += 4;
      }
    }
  }
  return out;
}
