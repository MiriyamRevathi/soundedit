import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Square,
  ArrowRight,
  FolderOpen,
  Layers,
  Mic,
  Activity,
  Sliders,
  Piano,
  Grid3X3,
  BarChart3,
  Sparkles,
  Download,
  Library,
} from 'lucide-react';
import type {
  ProjectData,
  ProjectSummary,
  ServerCapabilities,
  WorkspaceModule,
} from '../types/daw';
import { audioEngine } from '../audio/audioEngine';

const HERO_IMG = '/src/assets/images/hero_soundforge_console_1796023671280.jpg';
const SYNTH_IMG = '/src/assets/images/studio_synth_rack_1796023672366.jpg';
const MASTER_IMG = '/src/assets/images/studio_mastering_desk_1796023672244.jpg';

interface LandingPageProps {
  project: ProjectData | null;
  projects: ProjectSummary[];
  capabilities: ServerCapabilities | null;
  isPlaying: boolean;
  onPlayPauseDemo: () => void;
  onStopDemo: () => void;
  onLaunchStudio: (module?: WorkspaceModule) => void;
  onOpenProjectInStudio: (id: string) => void;
}

interface ResilientImageProps {
  src: string;
  alt: string;
  title: string;
  className?: string;
}

const ResilientStudioImage: React.FC<ResilientImageProps> = ({ src, alt, title, className }) => {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        className={`w-full h-full bg-gradient-to-br from-[#1A1626] via-[#111115] to-[#231422] flex flex-col items-center justify-center p-6 text-center ${className ?? ''}`}
      >
        <div className="text-sm font-semibold text-[#C4B5FD]">{title}</div>
        <div className="text-xs text-[#8B84A3] mt-1">SoundForge Studio Environment</div>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
};

const MODULE_DIRECTORY: {
  num: string;
  title: string;
  summary: string;
  module: WorkspaceModule;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { num: '01', title: 'Audio Dashboard & Project Manager', summary: 'Create, rename, duplicate, archive, and recover local project folders.', module: 'dashboard', icon: FolderOpen },
  { num: '02', title: 'Multitrack Timeline Editor', summary: 'Arrange decoded audio clips with drag, edge-trim, split, snap, and loop ranges.', module: 'timeline', icon: Layers },
  { num: '03', title: 'Audio Recording Studio', summary: 'Capture live browser microphone takes with oscilloscope, pause/resume, and WAV commit.', module: 'recorder', icon: Mic },
  { num: '04', title: 'Waveform Editor', summary: 'Sample-level stereo canvas with zoom, selection trim/delete, normalize, fade, and undo/redo.', module: 'waveform', icon: Activity },
  { num: '05', title: 'Audio Mixer & Equalizer Studio', summary: 'Animated channel VU meters, group buses, panning, and 5-band parametric EQ response curves.', module: 'mixer', icon: Sliders },
  { num: '06', title: 'Virtual Instruments & MIDI Roll', summary: 'Dual-oscillator polyphonic synth, ADSR, piano roll sequencer, and offline bounce to track.', module: 'synth', icon: Piano },
  { num: '07', title: 'Beat & Rhythm Maker', summary: '8-channel synthesized 16-step drum machine with velocity accents, swing, and WAV export.', module: 'beats', icon: Grid3X3 },
  { num: '08', title: 'Audio Analysis Lab', summary: 'Radix-2 FFT spectrum, 2D time-frequency spectrogram, Peak/RMS dBFS, and LUFS estimation.', module: 'analysis', icon: BarChart3 },
  { num: '09', title: 'Mastering Studio', summary: 'Master EQ, bus glue compression, brickwall peak limiter, A/B bypass, and loudness scan.', module: 'mastering', icon: Sparkles },
  { num: '10', title: 'Export Studio & Sound Library', summary: 'Offline mixdown to WAV (16/24/32-bit float), MP3, FLAC, and OGG plus local sample browser.', module: 'export', icon: Download },
];

export const LandingPage: React.FC<LandingPageProps> = ({
  project,
  projects,
  capabilities,
  isPlaying,
  onPlayPauseDemo,
  onStopDemo,
  onLaunchStudio,
  onOpenProjectInStudio,
}) => {
  const spectrumRef = useRef<HTMLCanvasElement>(null);

  // Real-time live FFT visualizer when user auditions the starter mix directly from the landing page
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const canvas = spectrumRef.current;
      if (canvas) {
        const w = canvas.clientWidth || 640;
        const h = canvas.clientHeight || 112;
        const dpr = window.devicePixelRatio || 1;
        if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
          canvas.width = w * dpr;
          canvas.height = h * dpr;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.fillStyle = '#0B0A10';
          ctx.fillRect(0, 0, w, h);

          // Horizontal reference hairlines
          ctx.strokeStyle = '#1E1B2A';
          ctx.lineWidth = 1;
          for (const frac of [0.25, 0.5, 0.75]) {
            ctx.beginPath();
            ctx.moveTo(0, h * frac);
            ctx.lineTo(w, h * frac);
            ctx.stroke();
          }

          const barCount = 48;
          const gap = 3;
          const barW = Math.max(2, (w - gap * (barCount - 1)) / barCount);

          if (isPlaying) {
            const snap = audioEngine.getMeterSnapshot();
            const bins = snap.spectrum;
            for (let i = 0; i < barCount; i++) {
              const binIdx = Math.min(
                bins.length - 1,
                Math.floor(Math.pow(i / barCount, 1.7) * (bins.length * 0.55)) + 1
              );
              const db = Math.max(-96, Math.min(-6, bins[binIdx] ?? -96));
              const norm = (db + 96) / 90;
              const barH = Math.max(3, norm * (h - 14));
              const x = i * (barW + gap);
              const grad = ctx.createLinearGradient(0, h - barH, 0, h);
              grad.addColorStop(0, '#F472B6');
              grad.addColorStop(0.45, '#C4B5FD');
              grad.addColorStop(1, '#8B5CF6');
              ctx.fillStyle = grad;
              ctx.fillRect(x, h - barH, barW, barH);
            }
          } else {
            // Static baseline spectrum indicator when idle
            for (let i = 0; i < barCount; i++) {
              const shape =
                Math.exp(-Math.pow((i - 10) / 14, 2)) * 0.42 +
                Math.exp(-Math.pow((i - 28) / 12, 2)) * 0.28 +
                0.08;
              const barH = Math.max(4, shape * (h - 24));
              const x = i * (barW + gap);
              ctx.fillStyle = '#2A253A';
              ctx.fillRect(x, h - barH, barW, barH);
            }
          }
        }
      }
      if (isPlaying) {
        raf = requestAnimationFrame(draw);
      }
    };
    draw();
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [isPlaying]);

  const formatsLabel = capabilities?.supportedFormats
    ? capabilities.supportedFormats.map((f) => f.toUpperCase()).join(' / ')
    : 'WAV / MP3 / FLAC / OGG';

  return (
    <div className="h-screen w-screen overflow-y-auto bg-[#09090B] text-[#F8F7FA] scroll-smooth">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 bg-[#09090B]/92 backdrop-blur-md border-b border-[#242130]">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            SoundForge
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#A8A2B8]">
            <a
              href="#capabilities"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Capabilities
            </a>
            <a
              href="#engine"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Audio Engine
            </a>
            <a
              href="#architecture"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Architecture
            </a>
            <a
              href="#modules"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Modules
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              onClick={() => onLaunchStudio('timeline')}
              className="px-4 py-2 rounded-lg bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              Launch Studio
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        {/* Section 1: Hero Proposition + Dominant 16:9 Studio Visual */}
        <section className="max-w-7xl mx-auto px-6 pt-14 pb-16 lg:pt-20 lg:pb-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-5 flex flex-col justify-between gap-8">
              <div className="space-y-5">
                <div className="text-xs font-medium text-[#C4B5FD]">
                  Local-First Digital Audio Workstation · Web Audio API & FFmpeg
                </div>

                <h1
                  style={{ fontSize: 'clamp(2.25rem, 3.8vw, 3.6rem)', textWrap: 'balance' }}
                  className="font-bold leading-[1.08] tracking-tight text-white"
                >
                  Record, edit, mix, and master directly in your browser.
                </h1>

                <p className="text-[15px] leading-relaxed text-[#A8A2B8] max-w-xl">
                  SoundForge combines a low-latency multitrack Web Audio engine with local folder
                  storage. Import stems, capture live microphone takes, sculpt waveforms, sequence
                  drums and MIDI, and export mastered audio with zero databases or cloud lock-in.
                </p>
              </div>

              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    onClick={() => onLaunchStudio('timeline')}
                    className="px-5 py-3 rounded-lg bg-[#8B5CF6] hover:bg-[#7C3AED] text-sm font-semibold text-white flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>Open Production Studio</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  <button
                    onClick={isPlaying ? onStopDemo : onPlayPauseDemo}
                    className="px-4 py-3 rounded-lg border border-[#2A2735] bg-[#111115] hover:bg-[#191724] text-sm font-medium text-[#F8F7FA] flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
                  >
                    {isPlaying ? (
                      <>
                        <Square className="w-3.5 h-3.5 fill-current text-[#F472B6]" />
                        <span>Stop Demo Mix</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 fill-current text-[#C4B5FD]" />
                        <span>Audition Starter Mix</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="text-xs text-[#8B84A3] font-mono tabular-nums">
                  {project
                    ? `Ready: ${project.name} · ${project.tracks.length} stems · ${project.bpm} BPM`
                    : 'Loading local studio session...'}
                </div>
              </div>
            </div>

            <div className="lg:col-span-7">
              <div className="relative w-full h-full min-h-[300px] lg:min-h-[430px] rounded-xl overflow-hidden border border-[#2A2735] bg-[#111115]">
                <ResilientStudioImage
                  src={HERO_IMG}
                  alt="Dark charcoal mastering console with lavender and soft pink analog level meters"
                  title="SoundForge Mastering Console"
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#09090B]/85 via-[#09090B]/20 to-transparent pointer-events-none" />
                <div className="absolute bottom-0 inset-x-0 p-5 flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <div className="text-xs font-medium text-[#F472B6]">
                      Real-Time Signal Routing
                    </div>
                    <div className="text-sm font-semibold text-white mt-0.5">
                      Per-track 5-band parametric EQ, bus groups, convolution reverb, and brickwall mastering
                    </div>
                  </div>
                  <div className="font-mono tabular-nums text-xs text-[#C4B5FD]">
                    44.1 / 48 / 96 kHz
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Full-width 4-column specification strip below hero split */}
          <div className="mt-12 pt-8 border-t border-[#242130] grid grid-cols-2 lg:grid-cols-4 gap-6">
            <div>
              <div className="font-mono tabular-nums text-2xl font-bold text-white">15</div>
              <div className="text-xs text-[#A8A2B8] mt-1">Integrated DAW modules</div>
            </div>
            <div>
              <div className="font-mono tabular-nums text-2xl font-bold text-[#C4B5FD]">
                {formatsLabel}
              </div>
              <div className="text-xs text-[#A8A2B8] mt-1">Native offline export formats</div>
            </div>
            <div>
              <div className="font-mono tabular-nums text-2xl font-bold text-[#F472B6]">32-bit</div>
              <div className="text-xs text-[#A8A2B8] mt-1">Float WAV & Web Audio DSP pipeline</div>
            </div>
            <div>
              <div className="font-mono tabular-nums text-2xl font-bold text-white">Zero DB</div>
              <div className="text-xs text-[#A8A2B8] mt-1">Pure local JSON & WAV project folders</div>
            </div>
          </div>
        </section>

        {/* Section 2: Live Audio Engine Proof */}
        <section id="engine" className="border-y border-[#242130] bg-[#111115]">
          <div className="max-w-7xl mx-auto px-6 py-16 space-y-8">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div className="max-w-2xl">
                <div className="text-xs font-medium text-[#F472B6]">Live Web Audio Engine</div>
                <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-white mt-1">
                  Real audio playback and live FFT metering before you even open a track.
                </h2>
              </div>
              <div className="flex items-center gap-2.5 shrink-0">
                <button
                  onClick={isPlaying ? onStopDemo : onPlayPauseDemo}
                  className="px-4 py-2 rounded-lg bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white flex items-center gap-2 transition-colors whitespace-nowrap"
                >
                  {isPlaying ? (
                    <>
                      <Square className="w-3.5 h-3.5 fill-current" />
                      <span>Stop Playback</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>Play Midnight Velvet Session</span>
                    </>
                  )}
                </button>
                <button
                  onClick={() => onLaunchStudio('analysis')}
                  className="px-4 py-2 rounded-lg border border-[#2A2735] bg-[#16161C] hover:bg-[#1E1D26] text-xs font-medium text-[#F8F7FA] transition-colors whitespace-nowrap"
                >
                  Open Analysis Lab
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-[#2A2735] bg-[#0B0A10] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#A8A2B8]">
                <span className="font-mono tabular-nums text-[#C4B5FD]">
                  {isPlaying
                    ? 'Live Master Bus FFT · 4-Stem Multitrack Graph Active'
                    : 'Idle Master Bus · Press Play to stream real Web Audio API stems'}
                </span>
                <span className="font-mono tabular-nums">
                  {project
                    ? `${project.name} · ${project.bpm} BPM · ${project.sampleRate} Hz`
                    : '44100 Hz Stereo'}
                </span>
              </div>
              <canvas ref={spectrumRef} className="w-full h-28 block rounded" />
            </div>
          </div>
        </section>

        {/* Section 3: Asymmetric Capabilities Bento Grid */}
        <section id="capabilities" className="max-w-7xl mx-auto px-6 py-20 space-y-10">
          <div className="max-w-2xl">
            <div className="text-xs font-medium text-[#C4B5FD]">Core Studio Capabilities</div>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-white mt-1">
              Built like a studio desk, engineered for real waveform and multitrack work.
            </h2>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* 01 — Wide Card (col-span-2) */}
            <div className="lg:col-span-2 rounded-xl border border-[#2A2735] bg-[#111115] p-6 flex flex-col justify-between gap-6">
              <div className="space-y-2.5">
                <h3 className="text-lg font-semibold text-white">
                  01. Multitrack Arrangement & Sample-Level Waveform Editing
                </h3>
                <p className="text-sm text-[#A8A2B8] leading-relaxed max-w-2xl">
                  Every clip renders its actual decoded audio buffer peaks on a high-DPI canvas.
                  Drag clips along beat-snapped lanes, trim start and end handles, split at the
                  playhead, or double-click into the Waveform Editor for destructive trim, region
                  delete, equal-power fades, peak normalization, noise gating, and full undo/redo.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-[#242130]">
                <div className="text-xs font-mono tabular-nums text-[#8B84A3]">
                  Timeline Snap · Loop Ranges · Undo/Redo History · WAV Commit
                </div>
                <button
                  onClick={() => onLaunchStudio('waveform')}
                  className="text-xs font-semibold text-[#C4B5FD] hover:text-white flex items-center gap-1.5 transition-colors"
                >
                  <span>Open Waveform Editor</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* 02 — Visual Card with Studio Synth Photo */}
            <div className="rounded-xl border border-[#2A2735] bg-[#111115] overflow-hidden flex flex-col">
              <div className="aspect-[4/3] w-full overflow-hidden border-b border-[#2A2735]">
                <ResilientStudioImage
                  src={SYNTH_IMG}
                  alt="Analog synthesizer rotary controls and studio condenser microphone in dark room"
                  title="Recording & Virtual Instruments"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="p-5 flex-1 flex flex-col justify-between gap-4">
                <div className="space-y-1.5">
                  <h3 className="text-base font-semibold text-white">
                    02. Live Capture, Polyphonic Synth & Beat Sequencer
                  </h3>
                  <p className="text-xs text-[#A8A2B8] leading-relaxed">
                    Record microphone takes with live oscilloscope metering, perform melodies on
                    the dual-oscillator synth and MIDI piano roll, or program 8-channel drum
                    grooves and bounce them directly onto your timeline.
                  </p>
                </div>
                <div className="flex items-center gap-4 text-xs font-semibold">
                  <button
                    onClick={() => onLaunchStudio('recorder')}
                    className="text-[#F472B6] hover:text-white transition-colors"
                  >
                    Recording Studio
                  </button>
                  <button
                    onClick={() => onLaunchStudio('synth')}
                    className="text-[#C4B5FD] hover:text-white transition-colors"
                  >
                    Synth & MIDI
                  </button>
                  <button
                    onClick={() => onLaunchStudio('beats')}
                    className="text-[#C4B5FD] hover:text-white transition-colors"
                  >
                    Beat Maker
                  </button>
                </div>
              </div>
            </div>

            {/* 03 — Visual Card with Mastering Desk Photo */}
            <div className="rounded-xl border border-[#2A2735] bg-[#111115] overflow-hidden flex flex-col">
              <div className="aspect-[4/3] w-full overflow-hidden border-b border-[#2A2735]">
                <ResilientStudioImage
                  src={MASTER_IMG}
                  alt="Dark mastering studio desk with reference monitors and headphones"
                  title="Mixing Console & Equalizer"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="p-5 flex-1 flex flex-col justify-between gap-4">
                <div className="space-y-1.5">
                  <h3 className="text-base font-semibold text-white">
                    03. Console Mixing, 5-Band EQ & Real-Time Effects
                  </h3>
                  <p className="text-xs text-[#A8A2B8] leading-relaxed">
                    Sculpt each track with real BiquadFilter EQ response plotting, stereo panning,
                    group buses, convolution reverb (Room/Plate/Hall), digital delay, tape echo,
                    tube saturation, and dynamics compression.
                  </p>
                </div>
                <button
                  onClick={() => onLaunchStudio('mixer')}
                  className="text-xs font-semibold text-[#C4B5FD] hover:text-white flex items-center gap-1.5 transition-colors self-start"
                >
                  <span>Open Mixer & Equalizer</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* 04 — Wide Card (col-span-2) */}
            <div className="lg:col-span-2 rounded-xl border border-[#2A2735] bg-[#111115] p-6 flex flex-col justify-between gap-6">
              <div className="space-y-2.5">
                <h3 className="text-lg font-semibold text-white">
                  04. Mastering Chain, Spectral Analysis & Multi-Format Export
                </h3>
                <p className="text-sm text-[#A8A2B8] leading-relaxed max-w-2xl">
                  Inspect your full mix or individual stems using Radix-2 FFT frequency analysis,
                  2D time-frequency spectrograms, Peak/RMS meters, and integrated LUFS estimates.
                  Apply master EQ, bus glue compression, and brickwall peak limiting, then render
                  offline at 44.1 kHz, 48 kHz, or 96 kHz to WAV, MP3, FLAC, or OGG.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-[#242130]">
                <div className="text-xs font-mono tabular-nums text-[#8B84A3]">
                  16/24/32-bit WAV · FFmpeg MP3/FLAC/OGG · A/B Master Bypass
                </div>
                <div className="flex items-center gap-5">
                  <button
                    onClick={() => onLaunchStudio('mastering')}
                    className="text-xs font-semibold text-[#F472B6] hover:text-white transition-colors"
                  >
                    Mastering Studio
                  </button>
                  <button
                    onClick={() => onLaunchStudio('export')}
                    className="text-xs font-semibold text-[#C4B5FD] hover:text-white flex items-center gap-1.5 transition-colors"
                  >
                    <span>Export Studio</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Section 4: Local-First Architecture & Live Local Sessions */}
        <section id="architecture" className="border-t border-[#242130] bg-[#111115]">
          <div className="max-w-7xl mx-auto px-6 py-20 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-5 space-y-4">
              <div className="text-xs font-medium text-[#F472B6]">Zero-Database Architecture</div>
              <h2 className="text-2xl font-bold tracking-tight text-white">
                Your audio stays in plain local folders you own.
              </h2>
              <p className="text-sm text-[#A8A2B8] leading-relaxed">
                Every session writes atomic JSON metadata with automatic backup recovery alongside
                uncompressed WAV stems and rendered exports. No SQLite, no PostgreSQL, no remote
                cloud bucket, and no external API keys.
              </p>

              <pre className="rounded-xl border border-[#2A2735] bg-[#09090B] p-4 font-mono text-xs text-[#C4B5FD] leading-relaxed overflow-x-auto">
{`SoundForgeProjects/
├── _SoundLibrary/
│   ├── kick_deep_analog.wav
│   └── pad_lavender_chord.wav
└── Midnight_Velvet_Session/
    ├── project.json
    ├── project.backup.json
    ├── audio/
    ├── exports/
    └── assets/`}
              </pre>
            </div>

            <div className="lg:col-span-7 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  Local Projects on Disk ({projects.length})
                </h3>
                <button
                  onClick={() => onLaunchStudio('dashboard')}
                  className="text-xs font-medium text-[#C4B5FD] hover:text-white transition-colors"
                >
                  Manage All Projects
                </button>
              </div>

              <div className="rounded-xl border border-[#2A2735] bg-[#09090B] divide-y divide-[#242130]">
                {projects.length === 0 ? (
                  <div className="p-6 text-xs text-[#8B84A3]">
                    No local projects detected yet. Launch the studio to create your first session.
                  </div>
                ) : (
                  projects.map((p) => (
                    <div
                      key={p.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#14131C] transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">{p.name}</div>
                        <div className="text-xs font-mono tabular-nums text-[#8B84A3] mt-0.5">
                          {p.id}/ · {p.trackCount} tracks · {p.clipCount} clips · {p.bpm} BPM ·{' '}
                          {p.hasBackup ? 'Backup verified' : 'Standard save'}
                        </div>
                      </div>
                      <button
                        onClick={() => onOpenProjectInStudio(p.id)}
                        className="px-3.5 py-2 rounded-lg bg-[#1E1D26] hover:bg-[#8B5CF6] text-xs font-semibold text-white transition-colors shrink-0 whitespace-nowrap"
                      >
                        Open Session
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Section 5: Complete Studio Modules Index */}
        <section id="modules" className="max-w-7xl mx-auto px-6 py-20 space-y-8">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <div className="text-xs font-medium text-[#C4B5FD]">Workspace Directory</div>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-white mt-1">
                Jump straight into any production workspace.
              </h2>
            </div>
            <button
              onClick={() => onLaunchStudio('timeline')}
              className="text-xs font-semibold text-[#F472B6] hover:text-white flex items-center gap-1.5 transition-colors self-start sm:self-auto"
            >
              <Library className="w-3.5 h-3.5" />
              <span>Open Full Workstation</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {MODULE_DIRECTORY.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.num}
                  onClick={() => onLaunchStudio(item.module)}
                  className="p-4 rounded-xl border border-[#2A2735] bg-[#111115] hover:border-[#8B5CF6]/60 hover:bg-[#161520] transition-colors text-left flex items-start justify-between gap-4 group"
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <span className="font-mono tabular-nums text-xs text-[#8B84A3] pt-0.5 shrink-0">
                      {item.num}.
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-white group-hover:text-[#C4B5FD] transition-colors">
                        {item.title}
                      </div>
                      <div className="text-xs text-[#8B84A3] mt-1 leading-relaxed">
                        {item.summary}
                      </div>
                    </div>
                  </div>
                  <Icon className="w-4 h-4 text-[#7E7893] group-hover:text-[#F472B6] shrink-0 mt-0.5 transition-colors" />
                </button>
              );
            })}
          </div>
        </section>

        {/* Section 6: Final CTA & Quiet Footer */}
        <section className="border-t border-[#242130] bg-[#111115]">
          <div className="max-w-7xl mx-auto px-6 py-16 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="space-y-1.5">
              <h2 className="text-2xl font-bold tracking-tight text-white">
                Ready to start your next session?
              </h2>
              <p className="text-sm text-[#A8A2B8]">
                Open the starter 4-stem session or create a fresh multitrack folder locally.
              </p>
            </div>
            <button
              onClick={() => onLaunchStudio('timeline')}
              className="px-6 py-3 rounded-lg bg-[#8B5CF6] hover:bg-[#7C3AED] text-sm font-semibold text-white flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <span>Launch SoundForge Studio</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#242130] bg-[#09090B]">
        <div className="max-w-7xl mx-auto px-6 py-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#8B84A3]">
          <div className="font-semibold text-white">SoundForge — Audio Production Studio</div>
          <div className="flex items-center gap-6">
            <a href="#capabilities" className="hover:text-white transition-colors">
              Capabilities
            </a>
            <a href="#engine" className="hover:text-white transition-colors">
              Audio Engine
            </a>
            <a href="#architecture" className="hover:text-white transition-colors">
              Architecture
            </a>
            <button
              onClick={() => onLaunchStudio('dashboard')}
              className="hover:text-white transition-colors"
            >
              Projects
            </button>
          </div>
          <div>Local filesystem storage · No cloud accounts</div>
        </div>
      </footer>
    </div>
  );
};
