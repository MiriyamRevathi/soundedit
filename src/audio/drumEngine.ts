import type { DrumLaneKey, DrumPattern } from '../types/daw';

export const DRUM_LANES: { key: DrumLaneKey; label: string; color: string }[] = [
  { key: 'kick', label: 'Kick', color: '#F472B6' },
  { key: 'snare', label: 'Snare', color: '#A78BFA' },
  { key: 'clap', label: 'Clap', color: '#E879F9' },
  { key: 'closedHat', label: 'Closed Hat', color: '#C084FC' },
  { key: 'openHat', label: 'Open Hat', color: '#DDD6FE' },
  { key: 'rim', label: 'Rimshot', color: '#FDA4AF' },
  { key: 'tom', label: 'Low Tom', color: '#8B5CF6' },
  { key: 'perc', label: 'Synth Perc', color: '#F9A8D4' },
];

function createNoiseBuffer(ctx: BaseAudioContext, durationSec: number): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let seed = 918273;
  for (let i = 0; i < len; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    data[i] = (seed / 0xffffffff) * 2 - 1;
  }
  return buf;
}

export function triggerDrumVoice(
  ctx: BaseAudioContext,
  destination: AudioNode,
  lane: DrumLaneKey,
  time: number,
  velocity: number
): void {
  const vel = Math.max(0.05, Math.min(1.2, velocity));

  if (lane === 'kick') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(155, time);
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.085);
    osc.frequency.exponentialRampToValueAtTime(32, time + 0.28);
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(0.95 * vel, time + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.34);
    osc.connect(gain).connect(destination);
    osc.start(time);
    osc.stop(time + 0.36);
    return;
  }

  if (lane === 'snare') {
    // Noise snap
    const noise = ctx.createBufferSource();
    noise.buffer = createNoiseBuffer(ctx, 0.22);
    const bp = ctx.createBiquadFilter();
    bp.type = 'highpass';
    bp.frequency.setValueAtTime(1200, time);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.65 * vel, time);
    nGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.19);
    noise.connect(bp).connect(nGain).connect(destination);
    noise.start(time);
    noise.stop(time + 0.2);

    // Body tone
    const osc = ctx.createOscillator();
    const oGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210, time);
    osc.frequency.exponentialRampToValueAtTime(125, time + 0.09);
    oGain.gain.setValueAtTime(0.48 * vel, time);
    oGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.13);
    osc.connect(oGain).connect(destination);
    osc.start(time);
    osc.stop(time + 0.14);
    return;
  }

  if (lane === 'clap') {
    const noise = ctx.createBufferSource();
    noise.buffer = createNoiseBuffer(ctx, 0.25);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1550, time);
    bp.Q.setValueAtTime(1.4, time);
    const gain = ctx.createGain();
    // Classic multi-burst clap envelope
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.linearRampToValueAtTime(0.7 * vel, time + 0.002);
    gain.gain.linearRampToValueAtTime(0.15 * vel, time + 0.011);
    gain.gain.linearRampToValueAtTime(0.75 * vel, time + 0.014);
    gain.gain.linearRampToValueAtTime(0.15 * vel, time + 0.024);
    gain.gain.linearRampToValueAtTime(0.72 * vel, time + 0.028);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.21);
    noise.connect(bp).connect(gain).connect(destination);
    noise.start(time);
    noise.stop(time + 0.23);
    return;
  }

  if (lane === 'closedHat' || lane === 'openHat') {
    const dur = lane === 'openHat' ? 0.36 : 0.065;
    const noise = ctx.createBufferSource();
    noise.buffer = createNoiseBuffer(ctx, dur + 0.02);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(lane === 'openHat' ? 6800 : 7800, time);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.42 * vel, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    noise.connect(hp).connect(gain).connect(destination);
    noise.start(time);
    noise.stop(time + dur + 0.01);
    return;
  }

  if (lane === 'rim') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(840, time);
    osc.frequency.exponentialRampToValueAtTime(420, time + 0.025);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1800, time);
    gain.gain.setValueAtTime(0.45 * vel, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);
    osc.connect(bp).connect(gain).connect(destination);
    osc.start(time);
    osc.stop(time + 0.05);
    return;
  }

  if (lane === 'tom') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(165, time);
    osc.frequency.exponentialRampToValueAtTime(78, time + 0.2);
    gain.gain.setValueAtTime(0.75 * vel, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.26);
    osc.connect(gain).connect(destination);
    osc.start(time);
    osc.stop(time + 0.28);
    return;
  }

  // perc
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(620, time);
  osc.frequency.exponentialRampToValueAtTime(290, time + 0.08);
  gain.gain.setValueAtTime(0.46 * vel, time);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.11);
  osc.connect(gain).connect(destination);
  osc.start(time);
  osc.stop(time + 0.12);
}

export async function renderDrumPatternToBuffer(
  pattern: DrumPattern,
  bpm: number,
  bars = 2,
  sampleRate = 44100
): Promise<AudioBuffer> {
  const stepSec = 60 / Math.max(40, bpm) / 4; // 16th note
  const totalSteps = pattern.steps * bars;
  const durationSec = totalSteps * stepSec + 0.5;
  const offline = new OfflineAudioContext(2, Math.ceil(durationSec * sampleRate), sampleRate);

  for (let bar = 0; bar < bars; bar++) {
    for (let step = 0; step < pattern.steps; step++) {
      const globalStep = bar * pattern.steps + step;
      const swingOffset = step % 2 === 1 ? pattern.swing * stepSec : 0;
      const time = globalStep * stepSec + swingOffset;

      for (const lane of DRUM_LANES) {
        const stepVel = pattern.lanes[lane.key]?.[step] ?? 0;
        if (stepVel > 0) {
          const laneVol = pattern.volumes[lane.key] ?? 0.8;
          triggerDrumVoice(offline, offline.destination, lane.key, time, stepVel * laneVol);
        }
      }
    }
  }

  return offline.startRendering();
}
