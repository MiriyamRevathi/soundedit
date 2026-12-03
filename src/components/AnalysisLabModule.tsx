import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Radio } from 'lucide-react';
import type { AudioClip, AudioTrack, ProjectData } from '../types/daw';
import { audioEngine } from '../audio/audioEngine';
import { analyzeAudioBuffer, type AudioAnalysisResult } from '../audio/analysisEngine';

interface AnalysisLabModuleProps {
  project: ProjectData;
  isPlaying: boolean;
}

function spectrogramColor(norm: number): [number, number, number] {
  // Custom deep charcoal -> plum -> violet -> lavender -> soft pink -> white colormap (no blue/cyan)
  const v = Math.max(0, Math.min(1, norm));
  if (v < 0.25) {
    const t = v / 0.25;
    return [Math.round(9 + t * 44), Math.round(9 + t * 14), Math.round(11 + t * 68)];
  }
  if (v < 0.55) {
    const t = (v - 0.25) / 0.3;
    return [Math.round(53 + t * 86), Math.round(23 + t * 69), Math.round(79 + t * 167)];
  }
  if (v < 0.82) {
    const t = (v - 0.55) / 0.27;
    return [Math.round(139 + t * 105), Math.round(92 + t * 22), Math.round(246 - t * 64)];
  }
  const t = (v - 0.82) / 0.18;
  return [Math.round(244 + t * 11), Math.round(114 + t * 134), Math.round(182 + t * 68)];
}

export const AnalysisLabModule: React.FC<AnalysisLabModuleProps> = ({ project, isPlaying }) => {
  const clipChoices = useMemo(() => {
    const list: { key: string; label: string; track: AudioTrack; clip: AudioClip }[] = [];
    for (const track of project.tracks) {
      for (const clip of track.clips) {
        list.push({
          key: `${track.id}::${clip.id}`,
          label: `${track.name} / ${clip.name}`,
          track,
          clip,
        });
      }
    }
    return list;
  }, [project.tracks]);

  const [sourceKey, setSourceKey] = useState<string>('__master__');
  const [analyzing, setAnalyzing] = useState(false);
  const [result, setResult] = useState<AudioAnalysisResult | null>(null);
  const [analyzedBuffer, setAnalyzedBuffer] = useState<AudioBuffer | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const waveformCanvasRef = useRef<HTMLCanvasElement>(null);
  const spectrumCanvasRef = useRef<HTMLCanvasElement>(null);
  const spectrogramCanvasRef = useRef<HTMLCanvasElement>(null);

  const runAnalysis = async (targetKey: string) => {
    setAnalyzing(true);
    setErrorMsg(null);
    try {
      let buf: AudioBuffer;
      if (targetKey === '__master__') {
        const dur = Math.min(20, audioEngine.getProjectDuration(project));
        buf = await audioEngine.renderProjectOffline(project, {
          sampleRate: 44100,
          channels: 2,
          durationSec: dur,
        });
      } else {
        const match = clipChoices.find((c) => c.key === targetKey);
        if (!match) {
          throw new Error('Selected clip not found');
        }
        buf = await audioEngine.loadBuffer(project.id, match.clip.sourceType, match.clip.fileName);
      }
      setAnalyzedBuffer(buf);
      setResult(analyzeAudioBuffer(buf));
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setAnalyzing(false);
    }
  };

  useEffect(() => {
    void runAnalysis(sourceKey);
  }, [project.id, sourceKey]);

  // Draw Static Waveform
  useEffect(() => {
    const canvas = waveformCanvasRef.current;
    if (!canvas || !analyzedBuffer) return;
    const w = canvas.clientWidth || 720;
    const h = canvas.clientHeight || 130;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#09090B';
    ctx.fillRect(0, 0, w, h);

    const ch0 = analyzedBuffer.getChannelData(0);
    const midY = h / 2;
    ctx.strokeStyle = '#252233';
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    const spp = Math.max(1, ch0.length / w);
    ctx.fillStyle = '#C4B5FD';
    for (let x = 0; x < w; x++) {
      const s0 = Math.floor(x * spp);
      const s1 = Math.min(ch0.length, s0 + Math.max(1, Math.ceil(spp)));
      let min = 0;
      let max = 0;
      const step = Math.max(1, Math.floor((s1 - s0) / 20));
      for (let i = s0; i < s1; i += step) {
        const v = ch0[i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      ctx.fillRect(x, midY - max * (h * 0.44), 1, Math.max(1, (max - min) * (h * 0.44)));
    }
  }, [analyzedBuffer]);

  // Draw Spectrum (switches to real-time live playback FFT when playing!)
  useEffect(() => {
    let raf = 0;
    const drawSpectrum = () => {
      const canvas = spectrumCanvasRef.current;
      if (canvas) {
        const w = canvas.clientWidth || 720;
        const h = canvas.clientHeight || 180;
        const dpr = window.devicePixelRatio || 1;
        if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
          canvas.width = w * dpr;
          canvas.height = h * dpr;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.fillStyle = '#09090B';
          ctx.fillRect(0, 0, w, h);

          const minF = 20;
          const maxF = 20000;
          const freqToX = (f: number) =>
            (Math.log10(Math.max(minF, f) / minF) / Math.log10(maxF / minF)) * w;

          // Frequency guide lines
          ctx.strokeStyle = '#1D1A28';
          ctx.fillStyle = '#7E7893';
          ctx.font = '10px "JetBrains Mono", monospace';
          for (const f of [50, 100, 250, 500, 1000, 2000, 4000, 8000, 16000]) {
            const x = freqToX(f);
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, h);
            ctx.stroke();
            ctx.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x + 3, h - 5);
          }

          let mags: Float32Array | null = null;
          let sr = result?.sampleRate ?? 44100;
          let fftBins = 512;

          if (isPlaying) {
            const snap = audioEngine.getMeterSnapshot();
            mags = snap.spectrum;
            fftBins = mags.length;
          } else if (result) {
            mags = result.spectrumMagnitudesDb;
            fftBins = mags.length;
          }

          if (mags) {
            ctx.beginPath();
            ctx.moveTo(0, h);
            for (let k = 1; k < fftBins; k++) {
              const f = (k * (sr / 2)) / fftBins;
              if (f < minF || f > maxF) continue;
              const x = freqToX(f);
              const db = Math.max(-100, Math.min(0, mags[k]));
              const y = h - ((db + 100) / 100) * (h - 16);
              ctx.lineTo(x, y);
            }
            ctx.lineTo(w, h);
            ctx.closePath();
            const grad = ctx.createLinearGradient(0, 0, 0, h);
            grad.addColorStop(0, 'rgba(244, 114, 182, 0.55)');
            grad.addColorStop(0.5, 'rgba(139, 92, 246, 0.35)');
            grad.addColorStop(1, 'rgba(139, 92, 246, 0.04)');
            ctx.fillStyle = grad;
            ctx.fill();

            ctx.strokeStyle = '#F472B6';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            let started = false;
            for (let k = 1; k < fftBins; k++) {
              const f = (k * (sr / 2)) / fftBins;
              if (f < minF || f > maxF) continue;
              const x = freqToX(f);
              const db = Math.max(-100, Math.min(0, mags[k]));
              const y = h - ((db + 100) / 100) * (h - 16);
              if (!started) {
                ctx.moveTo(x, y);
                started = true;
              } else {
                ctx.lineTo(x, y);
              }
            }
            ctx.stroke();
          }
        }
      }
      if (isPlaying) {
        raf = requestAnimationFrame(drawSpectrum);
      }
    };
    drawSpectrum();
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [result, isPlaying]);

  // Draw 2D Time-Frequency Spectrogram
  useEffect(() => {
    const canvas = spectrogramCanvasRef.current;
    if (!canvas || !result || result.spectrogramFrames.length === 0) return;

    const frames = result.spectrogramFrames;
    const numTime = frames.length;
    const numBins = Math.min(200, result.spectrogramBins);
    canvas.width = numTime;
    canvas.height = numBins;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(numTime, numBins);
    for (let x = 0; x < numTime; x++) {
      const frame = frames[x];
      for (let y = 0; y < numBins; y++) {
        const binIdx = Math.floor(Math.pow(y / numBins, 1.8) * (result.spectrogramBins - 1));
        const db = frame[binIdx] ?? -100;
        const norm = (db + 92) / 84;
        const [r, g, b] = spectrogramColor(norm);
        const py = numBins - 1 - y;
        const idx = (py * numTime + x) * 4;
        img.data[idx] = r;
        img.data[idx + 1] = g;
        img.data[idx + 2] = b;
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [result]);

  return (
    <div className="flex-1 overflow-y-auto bg-[#09090B] p-6">
      <div className="max-w-6xl mx-auto space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#2A2735] pb-4">
          <div>
            <h1 className="text-xl font-bold text-white">Audio Analysis Lab</h1>
            <p className="text-xs text-[#A8A2B8] mt-1">
              Real Radix-2 FFT spectrum, time-frequency spectrogram, RMS/Peak metering, and integrated loudness
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <select
              value={sourceKey}
              onChange={(e) => setSourceKey(e.target.value)}
              className="bg-[#111115] border border-[#2A2735] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#8B5CF6]"
            >
              <option value="__master__">Master Project Mixdown</option>
              {clipChoices.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </select>
            <button
              onClick={() => void runAnalysis(sourceKey)}
              disabled={analyzing}
              className="px-3.5 py-2 rounded-lg bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${analyzing ? 'animate-spin' : ''}`} />
              {analyzing ? 'Analyzing...' : 'Re-Analyze'}
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-lg bg-[#FB7185]/15 border border-[#FB7185]/40 text-xs text-[#FDA4AF]">
            {errorMsg}
          </div>
        )}

        {/* Quantitative Metrics Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
          {[
            { label: 'Peak Level', value: result ? `${result.peakDb.toFixed(1)} dBFS` : '—', accent: '#F472B6' },
            { label: 'RMS Level', value: result ? `${result.rmsDb.toFixed(1)} dBFS` : '—', accent: '#C4B5FD' },
            { label: 'Est. Loudness', value: result ? `${result.estimatedLufs.toFixed(1)} LUFS` : '—', accent: '#FFFFFF' },
            { label: 'Crest Factor', value: result ? `${result.crestFactorDb.toFixed(1)} dB` : '—', accent: '#FFFFFF' },
            { label: 'Peak Freq', value: result ? `${Math.round(result.dominantFrequencyHz)} Hz` : '—', accent: '#C4B5FD' },
            { label: 'Duration', value: result ? `${result.duration.toFixed(2)} s` : '—', accent: '#FFFFFF' },
            { label: 'Sample Rate', value: result ? `${result.sampleRate} Hz` : '—', accent: '#FFFFFF' },
            { label: 'Channels', value: result ? (result.channels === 1 ? 'Mono (1)' : `Stereo (${result.channels})`) : '—', accent: '#FFFFFF' },
          ].map((m) => (
            <div key={m.label} className="bg-[#111115] border border-[#2A2735] rounded-lg p-3">
              <div className="text-[10px] text-[#8B84A3]">{m.label}</div>
              <div
                style={{ color: m.accent }}
                className="text-sm font-mono tabular-nums font-semibold mt-1"
              >
                {m.value}
              </div>
            </div>
          ))}
        </div>

        {/* Waveform View */}
        <section className="bg-[#111115] border border-[#2A2735] rounded-xl p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-white">Time-Domain Waveform</span>
            {result && (
              <span className="font-mono tabular-nums text-[#8B84A3]">
                {result.lengthSamples.toLocaleString()} samples · ZCR {Math.round(result.zeroCrossingRate)} /s
              </span>
            )}
          </div>
          <div className="rounded-lg border border-[#2A2735] overflow-hidden bg-[#09090B]">
            <canvas ref={waveformCanvasRef} className="w-full h-32 block" />
          </div>
        </section>

        {/* Spectrum + Spectrogram Split */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <section className="bg-[#111115] border border-[#2A2735] rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-white">Frequency Spectrum (20 Hz – 20 kHz)</span>
              <span className="text-[11px] text-[#F472B6] flex items-center gap-1">
                {isPlaying && <Radio className="w-3 h-3" />}
                {isPlaying ? 'Live Playback FFT' : 'Offline Average FFT'}
              </span>
            </div>
            <div className="rounded-lg border border-[#2A2735] overflow-hidden bg-[#09090B]">
              <canvas ref={spectrumCanvasRef} className="w-full h-48 block" />
            </div>
          </section>

          <section className="bg-[#111115] border border-[#2A2735] rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-white">2D Time-Frequency Spectrogram</span>
              <span className="text-[11px] text-[#A8A2B8]">1024-pt Hann STFT</span>
            </div>
            <div className="rounded-lg border border-[#2A2735] overflow-hidden bg-[#09090B]">
              <canvas
                ref={spectrogramCanvasRef}
                className="w-full h-48 block"
                style={{ imageRendering: 'auto' }}
              />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
