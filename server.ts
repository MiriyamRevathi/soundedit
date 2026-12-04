import express from 'express';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { createServer as createViteServer } from 'vite';
import {
  applyClipMediaRelinks,
  findMissingProjectMedia,
  MAX_LIBRARY_AUDIO_UPLOAD_BYTES,
  MAX_PROJECT_AUDIO_UPLOAD_BYTES,
  stampProjectSchemaVersion,
  validateAudioUpload,
} from './src/services/projectSchema';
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
  readWavMetadataFromFile,
  restoreProjectSnapshot,
  saveAutosaveDraft,
  upsertMediaIndexEntry,
  verifyProjectPortability,
} from './src/services/projectStorageFs';

import {
  buildFfmpegTranscodeArgs,
  hasValidWavHeader,
  sanitizeFfmpegBitrate,
} from './src/services/exportPipeline';

const execFileAsync = promisify(execFile);

const ROOT_DIR = process.cwd();
const PROJECTS_ROOT = path.resolve(ROOT_DIR, 'SoundForgeProjects');
const LIBRARY_ROOT = path.resolve(PROJECTS_ROOT, '_SoundLibrary');

const ALLOWED_AUDIO_EXTS = new Set(['.wav', '.mp3', '.ogg', '.webm', '.flac', '.m4a']);

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function sanitizeId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  if (!cleaned || cleaned === '_SoundLibrary') {
    throw new Error('Invalid project identifier');
  }
  return cleaned;
}

function sanitizeFilename(raw: string): string {
  const base = path.basename(String(raw || '').trim()).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!base || base.startsWith('.')) {
    throw new Error('Invalid filename');
  }
  return base.slice(0, 120);
}

function resolveSafePath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Path escapes allowed storage root');
  }
  return resolvedTarget;
}

/**
 * Pure Node PCM WAV builder used to bootstrap authentic local studio starter stems & library samples
 * without requiring external network assets or any database.
 */
function buildStereoWav(sampleRate: number, left: Float32Array, right: Float32Array): Buffer {
  const numFrames = left.length;
  const numChannels = 2;
  const bitDepth = 16;
  const blockAlign = numChannels * 2;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitDepth, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buf.writeInt16LE(l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff), offset);
    buf.writeInt16LE(r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff), offset + 2);
    offset += 4;
  }
  return buf;
}

function generateStarterAudioAssets(): void {
  ensureDir(PROJECTS_ROOT);
  ensureDir(LIBRARY_ROOT);

  const sr = 44100;
  const bpm = 112;
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const loopSec = barSec * 4; // 4 bars (~8.57s)
  const loopFrames = Math.floor(loopSec * sr);

  // 1. Starter Library Samples
  const makeLibrarySample = (
    fileName: string,
    durationSec: number,
    synthFn: (t: number, i: number, rand: () => number) => [number, number]
  ) => {
    const dest = resolveSafePath(LIBRARY_ROOT, fileName);
    if (fs.existsSync(dest)) return;
    const frames = Math.floor(durationSec * sr);
    const L = new Float32Array(frames);
    const R = new Float32Array(frames);
    let seed = fileName.length * 7919 + 1337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };
    for (let i = 0; i < frames; i++) {
      const [l, r] = synthFn(i / sr, i, rand);
      L[i] = l;
      R[i] = r;
    }
    fs.writeFileSync(dest, buildStereoWav(sr, L, R));
  };

  // Library one-shots & studio loops
  makeLibrarySample('kick_deep_analog.wav', 0.45, (t) => {
    const freq = 42 + 115 * Math.exp(-t * 36);
    const env = Math.exp(-t * 9.5) * Math.min(1, t / 0.003);
    const s = Math.sin(2 * Math.PI * (42 * t + (115 / 36) * (1 - Math.exp(-t * 36)))) * env * 0.9;
    return [s, s];
  });

  makeLibrarySample('snare_crisp_studio.wav', 0.32, (t, _i, rand) => {
    const body = Math.sin(2 * Math.PI * 195 * t) * Math.exp(-t * 24) * 0.48;
    const snap = rand() * Math.exp(-t * 16) * 0.55;
    const v = (body + snap) * Math.min(1, t / 0.002);
    return [v, v * 0.96];
  });

  makeLibrarySample('hihat_silky_closed.wav', 0.14, (t, _i, rand) => {
    const n = rand() * Math.exp(-t * 48) * 0.52;
    const metallic = Math.sin(2 * Math.PI * 6420 * t) * Math.exp(-t * 40) * 0.16;
    return [n + metallic, (n - metallic) * 0.95];
  });

  makeLibrarySample('pad_lavender_chord.wav', 4.0, (t) => {
    const freqs = [220, 261.63, 329.63, 392.0, 493.88]; // Am9
    const env = Math.min(1, t / 0.65) * Math.min(1, (4.0 - t) / 0.9);
    let l = 0;
    let r = 0;
    freqs.forEach((f, idx) => {
      const detune = (idx - 2) * 0.45;
      l += Math.sin(2 * Math.PI * (f + detune) * t) * 0.14;
      r += Math.sin(2 * Math.PI * (f - detune) * t + 0.5) * 0.14;
    });
    const shimmer = 0.85 + 0.15 * Math.sin(2 * Math.PI * 0.75 * t);
    return [l * env * shimmer, r * env * shimmer];
  });

  makeLibrarySample('bass_sub_pulse.wav', 2.0, (t) => {
    const env = Math.min(1, t / 0.015) * Math.exp(-t * 1.4);
    const f = 55; // A1
    const s = (Math.sin(2 * Math.PI * f * t) * 0.72 + Math.sin(2 * Math.PI * f * 2 * t) * 0.24) * env;
    return [s, s];
  });

  makeLibrarySample('pluck_violet_arp.wav', 2.14, (t) => {
    const notes = [440, 523.25, 659.25, 783.99, 659.25, 523.25, 493.88, 392.0];
    const stepDur = 2.14 / notes.length;
    const idx = Math.min(notes.length - 1, Math.floor(t / stepDur));
    const lt = t - idx * stepDur;
    const f = notes[idx];
    const env = Math.min(1, lt / 0.005) * Math.exp(-lt * 11);
    const s = (Math.sin(2 * Math.PI * f * lt) * 0.6 + Math.sin(2 * Math.PI * f * 2 * lt) * 0.25) * env;
    const pan = (idx % 2 === 0 ? -0.3 : 0.3);
    return [s * (1 - pan), s * (1 + pan)];
  });

  // 2. Default Starter Project: "Midnight_Velvet_Session"
  const starterId = 'Midnight_Velvet_Session';
  const starterDir = resolveSafePath(PROJECTS_ROOT, starterId);
  const projectJsonPath = resolveSafePath(starterDir, 'project.json');
  if (!fs.existsSync(projectJsonPath)) {
    const audioDir = resolveSafePath(starterDir, 'audio');
    const exportsDir = resolveSafePath(starterDir, 'exports');
    const assetsDir = resolveSafePath(starterDir, 'assets');
    ensureDir(audioDir);
    ensureDir(exportsDir);
    ensureDir(assetsDir);

    // Stem 1: Analog Drum Groove (4 bars at 112 BPM)
    {
      const L = new Float32Array(loopFrames);
      const R = new Float32Array(loopFrames);
      let seed = 4421;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return (seed / 0xffffffff) * 2 - 1;
      };
      const stepSec = beatSec / 4;
      const totalSteps = 64;
      for (let step = 0; step < totalSteps; step++) {
        const startFrame = Math.floor(step * stepSec * sr);
        const s16 = step % 16;
        const hasKick = s16 === 0 || s16 === 6 || s16 === 8 || s16 === 14;
        const hasSnare = s16 === 4 || s16 === 12;
        const hasHat = s16 % 2 === 0 || s16 === 15;

        if (hasKick) {
          const len = Math.floor(0.28 * sr);
          for (let k = 0; k < len && startFrame + k < loopFrames; k++) {
            const t = k / sr;
            const env = Math.exp(-t * 12) * Math.min(1, t / 0.003);
            const v = Math.sin(2 * Math.PI * (44 * t + (105 / 34) * (1 - Math.exp(-t * 34)))) * env * 0.72;
            L[startFrame + k] += v;
            R[startFrame + k] += v;
          }
        }
        if (hasSnare) {
          const len = Math.floor(0.22 * sr);
          for (let k = 0; k < len && startFrame + k < loopFrames; k++) {
            const t = k / sr;
            const body = Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 25) * 0.34;
            const noise = rand() * Math.exp(-t * 17) * 0.36;
            const v = (body + noise) * Math.min(1, t / 0.002);
            L[startFrame + k] += v;
            R[startFrame + k] += v * 0.94;
          }
        }
        if (hasHat) {
          const len = Math.floor(0.08 * sr);
          const amp = s16 % 4 === 2 ? 0.24 : 0.14;
          for (let k = 0; k < len && startFrame + k < loopFrames; k++) {
            const t = k / sr;
            const v = rand() * Math.exp(-t * 58) * amp;
            L[startFrame + k] += v * 0.85;
            R[startFrame + k] += v * 1.1;
          }
        }
      }
      fs.writeFileSync(resolveSafePath(audioDir, 'drums_velvet_112bpm.wav'), buildStereoWav(sr, L, R));
    }

    // Stem 2: Warm Analog Bassline (4 bars: A1 - F1 - C2 - G1)
    {
      const L = new Float32Array(loopFrames);
      const R = new Float32Array(loopFrames);
      const bassRoots = [55.0, 43.65, 65.41, 49.0];
      for (let bar = 0; bar < 4; bar++) {
        const f = bassRoots[bar];
        const barStart = Math.floor(bar * barSec * sr);
        const barFrames = Math.floor(barSec * sr);
        for (let k = 0; k < barFrames && barStart + k < loopFrames; k++) {
          const t = k / sr;
          const beatPos = (t % beatSec) / beatSec;
          const pulseEnv = Math.min(1, beatPos / 0.03) * Math.exp(-beatPos * 1.8);
          const v =
            (Math.sin(2 * Math.PI * f * t) * 0.56 +
              Math.sin(2 * Math.PI * f * 2 * t) * 0.22 +
              Math.sin(2 * Math.PI * f * 3 * t) * 0.08) *
            pulseEnv;
          L[barStart + k] = v;
          R[barStart + k] = v;
        }
      }
      fs.writeFileSync(resolveSafePath(audioDir, 'bass_analog_sub.wav'), buildStereoWav(sr, L, R));
    }

    // Stem 3: Lush Lavender Synth Pad (4 bars: Am9 - Fmaj7 - Cmaj9 - G6)
    {
      const L = new Float32Array(loopFrames);
      const R = new Float32Array(loopFrames);
      const chords = [
        [220.0, 261.63, 329.63, 392.0, 493.88],
        [174.61, 220.0, 261.63, 329.63, 392.0],
        [261.63, 329.63, 392.0, 493.88, 587.33],
        [196.0, 246.94, 293.66, 329.63, 440.0],
      ];
      for (let bar = 0; bar < 4; bar++) {
        const chord = chords[bar];
        const barStart = Math.floor(bar * barSec * sr);
        const barFrames = Math.floor(barSec * sr);
        for (let k = 0; k < barFrames && barStart + k < loopFrames; k++) {
          const t = k / sr;
          const env = Math.min(1, t / 0.28) * Math.min(1, (barSec - t) / 0.35);
          let l = 0;
          let r = 0;
          chord.forEach((f, idx) => {
            const det = (idx - 2) * 0.35;
            l += Math.sin(2 * Math.PI * (f + det) * t) * 0.11;
            r += Math.sin(2 * Math.PI * (f - det) * t + 0.6) * 0.11;
          });
          const lfo = 0.88 + 0.12 * Math.sin(2 * Math.PI * 1.1 * t);
          L[barStart + k] = l * env * lfo;
          R[barStart + k] = r * env * lfo;
        }
      }
      fs.writeFileSync(resolveSafePath(audioDir, 'synth_lavender_pad.wav'), buildStereoWav(sr, L, R));
    }

    // Stem 4: Soft Pink Arpeggio Lead (2 bars)
    {
      const arpFrames = Math.floor(barSec * 2 * sr);
      const L = new Float32Array(arpFrames);
      const R = new Float32Array(arpFrames);
      const scale = [440, 523.25, 659.25, 783.99, 987.77, 783.99, 659.25, 523.25];
      const stepDur = beatSec / 2;
      const steps = Math.floor((barSec * 2) / stepDur);
      for (let s = 0; s < steps; s++) {
        const f = scale[s % scale.length];
        const startF = Math.floor(s * stepDur * sr);
        const lenF = Math.floor(stepDur * sr);
        const pan = s % 2 === 0 ? -0.35 : 0.35;
        for (let k = 0; k < lenF && startF + k < arpFrames; k++) {
          const t = k / sr;
          const env = Math.min(1, t / 0.008) * Math.exp(-t * 8.5);
          const v = (Math.sin(2 * Math.PI * f * t) * 0.42 + Math.sin(2 * Math.PI * f * 2 * t) * 0.15) * env;
          L[startF + k] += v * (1 - pan);
          R[startF + k] += v * (1 + pan);
        }
      }
      fs.writeFileSync(resolveSafePath(audioDir, 'lead_pink_arpeggio.wav'), buildStereoWav(sr, L, R));
    }

    const now = new Date().toISOString();
    const defaultEq = [
      { id: 'low-shelf', label: 'Low', type: 'lowshelf', frequency: 80, gain: 0, q: 0.7, enabled: true },
      { id: 'low-mid', label: 'Low-Mid', type: 'peaking', frequency: 250, gain: 0, q: 1.1, enabled: true },
      { id: 'mid', label: 'Mid', type: 'peaking', frequency: 1000, gain: 0, q: 1.0, enabled: true },
      { id: 'high-mid', label: 'High-Mid', type: 'peaking', frequency: 4000, gain: 0, q: 1.2, enabled: true },
      { id: 'high-shelf', label: 'Air', type: 'highshelf', frequency: 11000, gain: 0, q: 0.7, enabled: true },
    ];
    const defaultFx = {
      gainDb: 0,
      highPassEnabled: false,
      highPassHz: 60,
      lowPassEnabled: false,
      lowPassHz: 18000,
      compressor: { enabled: false, threshold: -18, ratio: 3.5, attack: 0.01, release: 0.18, knee: 12 },
      distortion: { enabled: false, drive: 18, mix: 0.35 },
      delay: { enabled: false, time: 0.25, feedback: 0.35, mix: 0.28 },
      echo: { enabled: false, time: 0.42, feedback: 0.48, dampingHz: 3200, mix: 0.32 },
      reverb: { enabled: false, decay: 2.2, roomSize: 'plate', mix: 0.25 },
      noiseGate: { enabled: false, thresholdDb: -45, reductionDb: -24 },
    };

    const starterProject = stampProjectSchemaVersion({
      id: starterId,
      name: 'Midnight Velvet Session',
      description: 'Four-stem nocturnal electronic studio arrangement ready for multitrack mixing, effects, and mastering.',
      createdAt: now,
      updatedAt: now,
      bpm,
      timeSignature: [4, 4],
      sampleRate: sr,
      loopEnabled: true,
      loopStart: 0,
      loopEnd: Number(loopSec.toFixed(3)),
      groups: [
        { id: 'grp-rhythm', name: 'Rhythm Bus', color: '#F472B6', volume: 1.0, muted: false },
        { id: 'grp-synths', name: 'Synth Bus', color: '#A78BFA', volume: 1.0, muted: false },
      ],
      tracks: [
        {
          id: 'trk-drums',
          name: 'Analog Drums',
          color: '#F472B6',
          volume: 0.88,
          pan: 0,
          muted: false,
          solo: false,
          armed: false,
          groupId: 'grp-rhythm',
          eq: structuredClone(defaultEq),
          effects: {
            ...structuredClone(defaultFx),
            compressor: { enabled: true, threshold: -16, ratio: 3.2, attack: 0.008, release: 0.14, knee: 8 },
          },
          clips: [
            {
              id: 'clip-drums-1',
              name: 'Velvet Groove 112',
              fileName: 'drums_velvet_112bpm.wav',
              sourceType: 'project',
              startTime: 0,
              offset: 0,
              duration: Number(loopSec.toFixed(3)),
              sourceDuration: Number(loopSec.toFixed(3)),
              fadeIn: 0.01,
              fadeOut: 0.02,
              gain: 1,
              color: '#F472B6',
            },
          ],
        },
        {
          id: 'trk-bass',
          name: 'Sub Bass',
          color: '#C084FC',
          volume: 0.82,
          pan: 0,
          muted: false,
          solo: false,
          armed: false,
          groupId: 'grp-rhythm',
          eq: structuredClone(defaultEq),
          effects: structuredClone(defaultFx),
          clips: [
            {
              id: 'clip-bass-1',
              name: 'Analog Sub Line',
              fileName: 'bass_analog_sub.wav',
              sourceType: 'project',
              startTime: 0,
              offset: 0,
              duration: Number(loopSec.toFixed(3)),
              sourceDuration: Number(loopSec.toFixed(3)),
              fadeIn: 0.02,
              fadeOut: 0.05,
              gain: 1,
              color: '#C084FC',
            },
          ],
        },
        {
          id: 'trk-pad',
          name: 'Lavender Pad',
          color: '#A78BFA',
          volume: 0.76,
          pan: -0.08,
          muted: false,
          solo: false,
          armed: false,
          groupId: 'grp-synths',
          eq: structuredClone(defaultEq),
          effects: {
            ...structuredClone(defaultFx),
            highPassEnabled: true,
            highPassHz: 110,
            reverb: { enabled: true, decay: 2.6, roomSize: 'hall', mix: 0.24 },
          },
          clips: [
            {
              id: 'clip-pad-1',
              name: 'Am9 Progression',
              fileName: 'synth_lavender_pad.wav',
              sourceType: 'project',
              startTime: 0,
              offset: 0,
              duration: Number(loopSec.toFixed(3)),
              sourceDuration: Number(loopSec.toFixed(3)),
              fadeIn: 0.08,
              fadeOut: 0.12,
              gain: 1,
              color: '#A78BFA',
            },
          ],
        },
        {
          id: 'trk-arp',
          name: 'Rose Arpeggio',
          color: '#E879F9',
          volume: 0.72,
          pan: 0.12,
          muted: false,
          solo: false,
          armed: false,
          groupId: 'grp-synths',
          eq: structuredClone(defaultEq),
          effects: {
            ...structuredClone(defaultFx),
            delay: { enabled: true, time: Number((beatSec * 0.75).toFixed(3)), feedback: 0.32, mix: 0.24 },
          },
          clips: [
            {
              id: 'clip-arp-1',
              name: 'Pink Arp Lead',
              fileName: 'lead_pink_arpeggio.wav',
              sourceType: 'project',
              startTime: Number((barSec * 2).toFixed(3)),
              offset: 0,
              duration: Number((barSec * 2).toFixed(3)),
              sourceDuration: Number((barSec * 2).toFixed(3)),
              fadeIn: 0.02,
              fadeOut: 0.08,
              gain: 1,
              color: '#E879F9',
            },
          ],
        },
      ],
      master: {
        volume: 0.92,
        bypass: false,
        eq: structuredClone(defaultEq),
        compressor: { enabled: true, threshold: -14, ratio: 2.2, attack: 0.015, release: 0.2 },
        limiter: { enabled: true, ceilingDb: -0.5, release: 0.08 },
      },
      synth: {
        waveform: 'sawtooth',
        subWaveform: 'sine',
        subMix: 0.35,
        detune: 9,
        octave: 0,
        cutoff: 2600,
        resonance: 2.4,
        attack: 0.015,
        decay: 0.24,
        sustain: 0.62,
        release: 0.42,
        gain: 0.65,
      },
      midiNotes: [
        { id: 'n1', pitch: 57, startBeat: 0, durationBeats: 1.5, velocity: 0.85 },
        { id: 'n2', pitch: 60, startBeat: 1.5, durationBeats: 1, velocity: 0.78 },
        { id: 'n3', pitch: 64, startBeat: 2.5, durationBeats: 1.5, velocity: 0.9 },
        { id: 'n4', pitch: 67, startBeat: 4, durationBeats: 1.5, velocity: 0.85 },
        { id: 'n5', pitch: 64, startBeat: 5.5, durationBeats: 1, velocity: 0.76 },
        { id: 'n6', pitch: 62, startBeat: 6.5, durationBeats: 1.5, velocity: 0.88 },
      ],
      drumPatterns: [
        {
          id: 'pat-a',
          name: 'Pattern A · Velvet Groove',
          steps: 16,
          swing: 0.08,
          lanes: {
            kick: [1, 0, 0, 0, 0, 0, 0.8, 0, 1, 0, 0.6, 0, 0, 0, 0.7, 0],
            snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0.45],
            closedHat: [0.7, 0.4, 0.8, 0.4, 0.7, 0.4, 0.85, 0.4, 0.7, 0.4, 0.8, 0.4, 0.7, 0.4, 0.8, 0.5],
            openHat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.75, 0],
            clap: [0, 0, 0, 0, 0.85, 0, 0, 0, 0, 0, 0, 0, 0.9, 0, 0, 0],
            rim: [0, 0, 0.5, 0, 0, 0, 0, 0.4, 0, 0, 0.5, 0, 0, 0, 0, 0],
            tom: new Array(16).fill(0),
            perc: [0, 0, 0, 0.55, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0.6, 0, 0],
          },
          volumes: { kick: 0.95, snare: 0.85, closedHat: 0.65, openHat: 0.6, clap: 0.78, rim: 0.6, tom: 0.72, perc: 0.65 },
        },
        {
          id: 'pat-b',
          name: 'Pattern B · Driving Four',
          steps: 16,
          swing: 0.04,
          lanes: {
            kick: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
            snare: [0, 0, 0, 0, 0.9, 0, 0, 0, 0, 0, 0, 0, 0.9, 0, 0, 0],
            closedHat: [0.5, 0.5, 0.9, 0.5, 0.5, 0.5, 0.9, 0.5, 0.5, 0.5, 0.9, 0.5, 0.5, 0.5, 0.9, 0.6],
            openHat: [0, 0, 0.7, 0, 0, 0, 0.7, 0, 0, 0, 0.7, 0, 0, 0, 0.7, 0],
            clap: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
            rim: new Array(16).fill(0),
            tom: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.7, 0.85, 0.95],
            perc: [0, 0.45, 0, 0, 0, 0.45, 0, 0, 0, 0.45, 0, 0, 0, 0.45, 0, 0],
          },
          volumes: { kick: 0.95, snare: 0.85, closedHat: 0.65, openHat: 0.6, clap: 0.78, rim: 0.6, tom: 0.72, perc: 0.65 },
        },
      ],
      activeDrumPatternId: 'pat-a',
    });

    const jsonStr = JSON.stringify(starterProject, null, 2);
    fs.writeFileSync(projectJsonPath, jsonStr, 'utf-8');
    fs.writeFileSync(resolveSafePath(starterDir, 'project.backup.json'), jsonStr, 'utf-8');
  }
}

async function detectBinary(name: string): Promise<boolean> {
  try {
    await execFileAsync(name, ['-version'], { timeout: 3000 });
    return true;
  } catch {
    try {
      await execFileAsync(name, ['--version'], { timeout: 3000 });
      return true;
    } catch {
      return false;
    }
  }
}

function readWavMeta(filePath: string): { duration: number; sampleRate: number; channels: number } {
  try {
    const fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(44);
    fs.readSync(fd, header, 0, 44, 0);
    fs.closeSync(fd);
    if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WAVE') {
      const channels = header.readUInt16LE(22) || 2;
      const sampleRate = header.readUInt32LE(24) || 44100;
      const byteRate = header.readUInt32LE(28) || sampleRate * channels * 2;
      const dataSize = header.readUInt32LE(40);
      return {
        channels,
        sampleRate,
        duration: Number((dataSize / Math.max(1, byteRate)).toFixed(2)),
      };
    }
  } catch {
    // fallback
  }
  return { channels: 2, sampleRate: 44100, duration: 0 };
}

function getAudioMime(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case '.wav':
      return 'audio/wav';
    case '.mp3':
      return 'audio/mpeg';
    case '.ogg':
      return 'audio/ogg';
    case '.flac':
      return 'audio/flac';
    case '.webm':
      return 'audio/webm';
    case '.m4a':
      return 'audio/mp4';
    default:
      return 'application/octet-stream';
  }
}

async function startServer() {
  generateStarterAudioAssets();

  const [hasFfmpeg, hasPython3] = await Promise.all([
    detectBinary('ffmpeg'),
    detectBinary('python3'),
  ]);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '15mb' }));

  // Capabilities endpoint
  app.get('/api/capabilities', (_req, res) => {
    res.json({
      ffmpeg: hasFfmpeg,
      python3: hasPython3,
      supportedFormats: hasFfmpeg ? ['wav', 'mp3', 'flac', 'ogg'] : ['wav'],
      storageRoot: 'SoundForgeProjects',
    });
  });

  // Service health & version endpoints
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'soundforge-express-api',
      version: '1.0.0',
      checks: {
        storageRootReady: fs.existsSync(PROJECTS_ROOT),
        ffmpeg: hasFfmpeg,
        python3: hasPython3,
      },
    });
  });

  app.get('/api/version', (_req, res) => {
    res.json({
      service: 'soundforge-express-api',
      version: '1.0.0',
      schemaVersion: '1.0',
      nodeVersion: process.version,
      ffmpeg: hasFfmpeg,
      python3: hasPython3,
    });
  });

  // List all local projects
  app.get('/api/projects', (_req, res) => {
    try {
      ensureDir(PROJECTS_ROOT);
      const entries = fs.readdirSync(PROJECTS_ROOT, { withFileTypes: true });
      const summaries = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('_')) continue;
        const projDir = resolveSafePath(PROJECTS_ROOT, entry.name);
        const jsonPath = resolveSafePath(projDir, 'project.json');
        const backupPath = resolveSafePath(projDir, 'project.backup.json');
        if (!fs.existsSync(jsonPath) && !fs.existsSync(backupPath)) continue;
        try {
          const raw = fs.readFileSync(fs.existsSync(jsonPath) ? jsonPath : backupPath, 'utf-8');
          const data = JSON.parse(raw);
          const tracks = Array.isArray(data.tracks) ? data.tracks : [];
          const clipCount = tracks.reduce(
            (sum: number, t: { clips?: unknown[] }) => sum + (Array.isArray(t.clips) ? t.clips.length : 0),
            0
          );
          summaries.push({
            id: entry.name,
            name: String(data.name || entry.name),
            description: String(data.description || ''),
            bpm: Number(data.bpm || 120),
            trackCount: tracks.length,
            clipCount,
            updatedAt: String(data.updatedAt || new Date().toISOString()),
            createdAt: String(data.createdAt || new Date().toISOString()),
            hasBackup: fs.existsSync(backupPath),
          });
        } catch {
          // Skip unreadable project folder
        }
      }
      summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      res.json({ projects: summaries });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Create new project
  app.post('/api/projects', (req, res) => {
    try {
      const name = String(req.body?.name || 'Untitled Session').trim().slice(0, 80);
      const description = String(req.body?.description || '').trim().slice(0, 240);
      const bpm = Math.max(40, Math.min(240, Number(req.body?.bpm) || 120));
      const baseId = sanitizeId(name.replace(/\s+/g, '_') || `Session_${Date.now()}`);
      let id = baseId;
      let suffix = 2;
      while (fs.existsSync(resolveSafePath(PROJECTS_ROOT, id))) {
        id = `${baseId}_${suffix++}`;
      }

      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      ensureDir(projDir);
      ensureDir(resolveSafePath(projDir, 'audio'));
      ensureDir(resolveSafePath(projDir, 'exports'));
      ensureDir(resolveSafePath(projDir, 'assets'));

      const now = new Date().toISOString();
      const projectData = stampProjectSchemaVersion({
        ...req.body?.initialData,
        id,
        name,
        description,
        bpm,
        createdAt: now,
        updatedAt: now,
      });

      const serialized = JSON.stringify(projectData, null, 2);
      fs.writeFileSync(resolveSafePath(projDir, 'project.json'), serialized, 'utf-8');
      fs.writeFileSync(resolveSafePath(projDir, 'project.backup.json'), serialized, 'utf-8');

      res.status(201).json({ project: projectData });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Load project (with automatic backup recovery if project.json is corrupted)
  app.get('/api/projects/:id', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      res.json(loadProjectWithRecovery(projDir, id));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Save project atomically with backup
  app.put('/api/projects/:id', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const updated = atomicSaveProjectFiles(projDir, id, req.body);
      clearAutosaveDraft(projDir);
      res.json({ project: updated });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Rename project display name
  app.post('/api/projects/:id/rename', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const newName = String(req.body?.name || '').trim().slice(0, 80);
      if (!newName) {
        res.status(400).json({ error: 'Project name is required' });
        return;
      }
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      const jsonPath = resolveSafePath(projDir, 'project.json');
      const data = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
      data.name = newName;
      data.updatedAt = new Date().toISOString();
      fs.writeFileSync(jsonPath, JSON.stringify(data, null, 2), 'utf-8');
      res.json({ project: data });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Duplicate project folder & audio assets
  app.post('/api/projects/:id/duplicate', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const srcDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(srcDir)) {
        res.status(404).json({ error: 'Source project not found' });
        return;
      }

      let copyId = `${id}_Copy`;
      let idx = 2;
      while (fs.existsSync(resolveSafePath(PROJECTS_ROOT, copyId))) {
        copyId = `${id}_Copy_${idx++}`;
      }
      const dstDir = resolveSafePath(PROJECTS_ROOT, copyId);
      fs.cpSync(srcDir, dstDir, { recursive: true });

      const dstJson = resolveSafePath(dstDir, 'project.json');
      const data = JSON.parse(fs.readFileSync(dstJson, 'utf-8'));
      const now = new Date().toISOString();
      data.id = copyId;
      data.name = `${data.name} (Copy)`;
      data.createdAt = now;
      data.updatedAt = now;
      fs.writeFileSync(dstJson, JSON.stringify(data, null, 2), 'utf-8');
      fs.writeFileSync(resolveSafePath(dstDir, 'project.backup.json'), JSON.stringify(data, null, 2), 'utf-8');

      res.status(201).json({ project: data });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Delete project folder
  app.delete('/api/projects/:id', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      fs.rmSync(projDir, { recursive: true, force: true });
      res.json({ deleted: id });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // List project local folder files
  app.get('/api/projects/:id/files', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      const listDirFiles = (sub: string) => {
        const d = resolveSafePath(projDir, sub);
        if (!fs.existsSync(d)) return [];
        return fs.readdirSync(d).map((f) => {
          const full = resolveSafePath(d, f);
          const stat = fs.statSync(full);
          return {
            fileName: f,
            sizeBytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
          };
        });
      };
      res.json({
        audio: listDirFiles('audio'),
        exports: listDirFiles('exports'),
        assets: listDirFiles('assets'),
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Media asset metadata index
  app.get('/api/projects/:id/media-index', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const rebuild = req.query.rebuild === 'true';
      const index = rebuild ? buildProjectMediaIndex(projDir, id) : readOrBuildProjectMediaIndex(projDir, id);
      res.json({ index });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/projects/:id/media-duplicates', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      res.json({ duplicates: listDuplicateMediaGroups(projDir, id) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Missing media detection & relink workflow
  app.get('/api/projects/:id/missing-media', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const { project } = loadProjectWithRecovery(projDir, id);
      const audioDir = resolveSafePath(projDir, 'audio');
      const projectFiles = new Set(fs.existsSync(audioDir) ? fs.readdirSync(audioDir) : []);
      const libraryFiles = new Set(fs.existsSync(LIBRARY_ROOT) ? fs.readdirSync(LIBRARY_ROOT) : []);
      res.json(findMissingProjectMedia(project, projectFiles, libraryFiles));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/projects/:id/relink-media', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const relinks = Array.isArray(req.body?.relinks) ? req.body.relinks : [];
      const { project } = loadProjectWithRecovery(projDir, id);
      const audioDir = resolveSafePath(projDir, 'audio');
      const projectFiles = new Set(fs.existsSync(audioDir) ? fs.readdirSync(audioDir) : []);
      const libraryFiles = new Set(fs.existsSync(LIBRARY_ROOT) ? fs.readdirSync(LIBRARY_ROOT) : []);
      const result = applyClipMediaRelinks(project, relinks, projectFiles, libraryFiles);
      const saved = atomicSaveProjectFiles(projDir, id, result.project);
      res.json({ project: saved, relinkedCount: result.relinkedCount });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Project autosave draft & recovery prompt
  app.get('/api/projects/:id/autosave', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      res.json(buildAutosaveRecoveryPrompt(projDir, id));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.put('/api/projects/:id/autosave', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const record = saveAutosaveDraft(projDir, id, req.body);
      res.json({ savedAt: record.savedAt, projectId: record.projectId });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/projects/:id/autosave', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      res.json({ cleared: clearAutosaveDraft(projDir) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Project snapshots & restore points
  app.get('/api/projects/:id/snapshots', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      res.json({ snapshots: listProjectSnapshots(projDir) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/projects/:id/snapshots', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const snapshot = createProjectSnapshot(projDir, id, req.body?.label);
      res.status(201).json({ snapshot });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/projects/:id/snapshots/:snapshotId/restore', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const project = restoreProjectSnapshot(projDir, id, req.params.snapshotId);
      res.json({ project });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Project portability verification
  app.get('/api/projects/:id/portability', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      if (!fs.existsSync(projDir)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      res.json(verifyProjectPortability(projDir, id, LIBRARY_ROOT));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Upload raw binary audio file into project/audio/
  app.post(
    '/api/projects/:id/audio',
    express.raw({ type: '*/*', limit: '60mb' }),
    (req, res) => {
      try {
        const id = sanitizeId(req.params.id);
        const rawName = String(req.query.filename || `clip_${Date.now()}.wav`);
        const safeName = sanitizeFilename(rawName);
        const ext = path.extname(safeName).toLowerCase() || '.wav';
        if (!ALLOWED_AUDIO_EXTS.has(ext)) {
          res.status(400).json({ error: `Unsupported audio extension: ${ext}` });
          return;
        }
        const finalName = path.extname(safeName) ? safeName : `${safeName}.wav`;
        const audioDir = resolveSafePath(PROJECTS_ROOT, id, 'audio');
        ensureDir(audioDir);

        const targetPath = resolveSafePath(audioDir, finalName);
        const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.from([]);
        const uploadCheck = validateAudioUpload(finalName, bodyBuf.length, bodyBuf.subarray(0, 16), {
          maxBytes: MAX_PROJECT_AUDIO_UPLOAD_BYTES,
        });
        if (!uploadCheck.valid) {
          res.status(400).json({ error: uploadCheck.error || 'Invalid audio upload' });
          return;
        }
        const projDir = resolveSafePath(PROJECTS_ROOT, id);
        const sha256 = computeBufferSha256(bodyBuf);
        const duplicate = findDuplicateAssetByHash(projDir, id, sha256);
        if (req.query.dedupe === 'true' && duplicate) {
          res.status(200).json({
            fileName: duplicate.fileName,
            sizeBytes: duplicate.sizeBytes,
            duration: duplicate.duration,
            sampleRate: duplicate.sampleRate,
            channels: duplicate.channels,
            sha256,
            duplicateOf: duplicate.fileName,
          });
          return;
        }
        fs.writeFileSync(targetPath, bodyBuf);
        const meta = ext === '.wav' ? readWavMetadataFromFile(targetPath) : { duration: 0, sampleRate: 44100, channels: 2 };
        upsertMediaIndexEntry(projDir, id, {
          fileName: finalName,
          ext,
          sizeBytes: bodyBuf.length,
          duration: meta.duration,
          sampleRate: meta.sampleRate,
          channels: meta.channels,
          sha256,
          indexedAt: new Date().toISOString(),
        });
        res.status(201).json({
          fileName: finalName,
          sizeBytes: bodyBuf.length,
          ...meta,
          sha256,
          duplicateOf: duplicate ? duplicate.fileName : null,
        });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  // Stream local audio file from project/audio/
  app.get('/api/projects/:id/audio/:filename', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const fileName = sanitizeFilename(req.params.filename);
      const filePath = resolveSafePath(PROJECTS_ROOT, id, 'audio', fileName);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'Audio file not found' });
        return;
      }
      res.setHeader('Content-Type', getAudioMime(fileName));
      res.setHeader('Cache-Control', 'no-cache');
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Export studio endpoint: accepts rendered WAV binary, saves WAV or transcodes via FFmpeg to MP3/FLAC/OGG
  app.post(
    '/api/projects/:id/exports',
    express.raw({ type: '*/*', limit: '100mb' }),
    async (req, res) => {
      try {
        const id = sanitizeId(req.params.id);
        const format = String(req.query.format || 'wav').toLowerCase();
        const baseNameRaw = String(req.query.filename || `${id}_mixdown`).replace(/\.[^/.]+$/, '');
        const safeBase = sanitizeFilename(baseNameRaw || 'mixdown');
        const sampleRate = Math.max(8000, Math.min(192000, Number(req.query.sampleRate) || 44100));
        const channels = Number(req.query.channels) === 1 ? 1 : 2;
        const bitrate = sanitizeFfmpegBitrate(req.query.bitrate as string | undefined);

        if (!['wav', 'mp3', 'flac', 'ogg'].includes(format)) {
          res.status(400).json({ error: `Unsupported export format: ${format}` });
          return;
        }

        const exportsDir = resolveSafePath(PROJECTS_ROOT, id, 'exports');
        ensureDir(exportsDir);
        const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.from([]);
        if (!hasValidWavHeader(bodyBuf)) {
          res.status(400).json({ error: 'Invalid rendered WAV payload (missing RIFF/WAVE header)' });
          return;
        }

        const outFileName = `${safeBase}.${format}`;
        const outPath = resolveSafePath(exportsDir, outFileName);

        if (format === 'wav') {
          fs.writeFileSync(outPath, bodyBuf);
        } else {
          const ffmpegReady = hasFfmpeg || (await detectBinary('ffmpeg'));
          if (!ffmpegReady) {
            res.status(501).json({ error: `FFmpeg is required on the host to encode ${format.toUpperCase()}` });
            return;
          }
          const tmpWav = resolveSafePath(exportsDir, `.tmp_${Date.now()}.wav`);
          fs.writeFileSync(tmpWav, bodyBuf);
          try {
            const ffArgs = buildFfmpegTranscodeArgs({
              inputWavPath: tmpWav,
              outputPath: outPath,
              format: format as 'mp3' | 'flac' | 'ogg',
              sampleRate,
              channels,
              bitrate,
            });
            await execFileAsync('ffmpeg', ffArgs, { timeout: 60000 });
          } finally {
            if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
          }
        }

        const stat = fs.statSync(outPath);
        res.status(201).json({
          fileName: outFileName,
          format,
          sizeBytes: stat.size,
          createdAt: stat.mtime.toISOString(),
          downloadUrl: `/api/projects/${encodeURIComponent(id)}/exports/${encodeURIComponent(outFileName)}`,
        });
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  // List project exports
  app.get('/api/projects/:id/exports', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const exportsDir = resolveSafePath(PROJECTS_ROOT, id, 'exports');
      if (!fs.existsSync(exportsDir)) {
        res.json({ exports: [] });
        return;
      }
      const files = fs
        .readdirSync(exportsDir)
        .filter((f) => !f.startsWith('.'))
        .map((f) => {
          const stat = fs.statSync(resolveSafePath(exportsDir, f));
          return {
            fileName: f,
            format: path.extname(f).replace('.', '').toLowerCase(),
            sizeBytes: stat.size,
            createdAt: stat.mtime.toISOString(),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      res.json({ exports: files });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Download an exported audio file
  app.get('/api/projects/:id/exports/:filename', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const fileName = sanitizeFilename(req.params.filename);
      const filePath = resolveSafePath(PROJECTS_ROOT, id, 'exports', fileName);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'Export file not found' });
        return;
      }
      res.setHeader('Content-Type', getAudioMime(fileName));
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Export self-contained project archive JSON (metadata + base64 embedded local stems)
  app.get('/api/projects/:id/archive', (req, res) => {
    try {
      const id = sanitizeId(req.params.id);
      const projDir = resolveSafePath(PROJECTS_ROOT, id);
      const jsonPath = resolveSafePath(projDir, 'project.json');
      if (!fs.existsSync(jsonPath)) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const project = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
      const audioDir = resolveSafePath(projDir, 'audio');
      const embeddedAudio: Record<string, string> = {};
      if (fs.existsSync(audioDir)) {
        for (const f of fs.readdirSync(audioDir)) {
          const p = resolveSafePath(audioDir, f);
          if (fs.statSync(p).isFile() && fs.statSync(p).size <= 20 * 1024 * 1024) {
            embeddedAudio[f] = fs.readFileSync(p).toString('base64');
          }
        }
      }
      const archive = {
        format: 'soundforge-archive-v1',
        exportedAt: new Date().toISOString(),
        project,
        audioFilesBase64: embeddedAudio,
      };
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${id}.soundforge.json"`);
      res.send(JSON.stringify(archive, null, 2));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Sound Library: list all reusable local samples
  app.get('/api/library', (_req, res) => {
    try {
      ensureDir(LIBRARY_ROOT);
      const files = fs
        .readdirSync(LIBRARY_ROOT)
        .filter((f) => ALLOWED_AUDIO_EXTS.has(path.extname(f).toLowerCase()))
        .map((f) => {
          const full = resolveSafePath(LIBRARY_ROOT, f);
          const stat = fs.statSync(full);
          const meta = path.extname(f).toLowerCase() === '.wav' ? readWavMeta(full) : { duration: 0, sampleRate: 44100, channels: 2 };
          const lower = f.toLowerCase();
          const category = lower.includes('kick') || lower.includes('snare') || lower.includes('hat') || lower.includes('drum')
            ? 'Drums'
            : lower.includes('bass')
            ? 'Bass'
            : lower.includes('pad') || lower.includes('chord')
            ? 'Pads'
            : lower.includes('pluck') || lower.includes('arp') || lower.includes('synth')
            ? 'Synths'
            : 'Imported';
          return {
            id: f,
            name: f.replace(/\.[^/.]+$/, '').replace(/_/g, ' '),
            fileName: f,
            category,
            duration: meta.duration,
            sampleRate: meta.sampleRate,
            channels: meta.channels,
            sizeBytes: stat.size,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      res.json({ assets: files });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Sound Library: upload new sample
  app.post('/api/library', express.raw({ type: '*/*', limit: '40mb' }), (req, res) => {
    try {
      ensureDir(LIBRARY_ROOT);
      const safeName = sanitizeFilename(String(req.query.filename || `sample_${Date.now()}.wav`));
      const ext = path.extname(safeName).toLowerCase();
      if (!ALLOWED_AUDIO_EXTS.has(ext)) {
        res.status(400).json({ error: `Unsupported audio format: ${ext}` });
        return;
      }
      const target = resolveSafePath(LIBRARY_ROOT, safeName);
      const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.from([]);
      const uploadCheck = validateAudioUpload(safeName, bodyBuf.length, bodyBuf.subarray(0, 16), {
        maxBytes: MAX_LIBRARY_AUDIO_UPLOAD_BYTES,
      });
      if (!uploadCheck.valid) {
        res.status(400).json({ error: uploadCheck.error || 'Invalid sample upload' });
        return;
      }
      fs.writeFileSync(target, bodyBuf);
      const meta = ext === '.wav' ? readWavMeta(target) : { duration: 0, sampleRate: 44100, channels: 2 };
      res.status(201).json({
        asset: {
          id: safeName,
          name: safeName.replace(/\.[^/.]+$/, '').replace(/_/g, ' '),
          fileName: safeName,
          category: 'Imported',
          duration: meta.duration,
          sampleRate: meta.sampleRate,
          channels: meta.channels,
          sizeBytes: bodyBuf.length,
        },
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Sound Library: stream sample
  app.get('/api/library/file/:filename', (req, res) => {
    try {
      const fileName = sanitizeFilename(req.params.filename);
      const filePath = resolveSafePath(LIBRARY_ROOT, fileName);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'Library asset not found' });
        return;
      }
      res.setHeader('Content-Type', getAudioMime(fileName));
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Sound Library: delete sample
  app.delete('/api/library/file/:filename', (req, res) => {
    try {
      const fileName = sanitizeFilename(req.params.filename);
      const filePath = resolveSafePath(LIBRARY_ROOT, fileName);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      res.json({ deleted: fileName });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Mount Vite middleware in dev or serve built dist/ in production
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SoundForge studio server running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SoundForge server:', err);
  process.exit(1);
});
