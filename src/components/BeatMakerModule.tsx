import React, { useEffect, useRef, useState } from 'react';
import { Play, Square, PlusCircle, Download, Trash2, Shuffle } from 'lucide-react';
import type { DrumLaneKey, DrumPattern, ProjectData } from '../types/daw';
import { audioEngine } from '../audio/audioEngine';
import { DRUM_LANES, renderDrumPatternToBuffer, triggerDrumVoice } from '../audio/drumEngine';
import { encodeAudioBufferToWav } from '../audio/wavEncoder';

interface BeatMakerModuleProps {
  project: ProjectData;
  onUpdateDrumPatterns: (patterns: DrumPattern[], activeId: string) => void;
  onChangeBpm: (bpm: number) => void;
  onBounceBeatToProject: (
    fileName: string,
    clipName: string,
    wavBytes: ArrayBuffer,
    durationSec: number
  ) => Promise<void>;
}

export const BeatMakerModule: React.FC<BeatMakerModuleProps> = ({
  project,
  onUpdateDrumPatterns,
  onChangeBpm,
  onBounceBeatToProject,
}) => {
  const activePattern =
    project.drumPatterns.find((p) => p.id === project.activeDrumPatternId) ?? project.drumPatterns[0];

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentStep, setCurrentStep] = useState<number>(-1);
  const [barsToBounce, setBarsToBounce] = useState<number>(2);
  const [bouncing, setBouncing] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const timerRef = useRef<number | null>(null);
  const stepRef = useRef<number>(0);
  const patternRef = useRef(activePattern);
  const bpmRef = useRef(project.bpm);
  patternRef.current = activePattern;
  bpmRef.current = project.bpm;

  const stopSequencer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setIsPlaying(false);
    setCurrentStep(-1);
  };

  useEffect(() => {
    return () => stopSequencer();
  }, []);

  const scheduleNextStep = () => {
    const pat = patternRef.current;
    if (!pat) return;
    const ctx = audioEngine.ensureContext();
    const step = stepRef.current % pat.steps;
    setCurrentStep(step);

    const now = ctx.currentTime + 0.015;
    for (const lane of DRUM_LANES) {
      const vel = pat.lanes[lane.key]?.[step] ?? 0;
      if (vel > 0) {
        const vol = pat.volumes[lane.key] ?? 0.8;
        triggerDrumVoice(ctx, audioEngine.getMasterInput(), lane.key, now, vel * vol);
      }
    }

    const baseStepMs = (60 / Math.max(40, bpmRef.current) / 4) * 1000;
    const swingFactor = step % 2 === 0 ? 1 + pat.swing * 0.5 : 1 - pat.swing * 0.5;
    stepRef.current = (step + 1) % pat.steps;
    timerRef.current = window.setTimeout(scheduleNextStep, Math.max(35, baseStepMs * swingFactor));
  };

  const togglePlayback = () => {
    if (isPlaying) {
      stopSequencer();
    } else {
      audioEngine.ensureContext();
      stepRef.current = 0;
      setIsPlaying(true);
      scheduleNextStep();
    }
  };

  const updateActivePattern = (updater: (p: DrumPattern) => DrumPattern) => {
    if (!activePattern) return;
    const next = project.drumPatterns.map((p) => (p.id === activePattern.id ? updater(p) : p));
    onUpdateDrumPatterns(next, activePattern.id);
  };

  const toggleStep = (lane: DrumLaneKey, stepIdx: number) => {
    updateActivePattern((p) => {
      const row = [...(p.lanes[lane] ?? new Array(p.steps).fill(0))];
      const cur = row[stepIdx] ?? 0;
      // Cycle: off -> normal (0.75) -> accent (1.0) -> off
      row[stepIdx] = cur === 0 ? 0.75 : cur < 0.95 ? 1.0 : 0;
      if (row[stepIdx] > 0) {
        const ctx = audioEngine.ensureContext();
        triggerDrumVoice(ctx, audioEngine.getMasterInput(), lane, ctx.currentTime, row[stepIdx] * (p.volumes[lane] ?? 0.8));
      }
      return { ...p, lanes: { ...p.lanes, [lane]: row } };
    });
  };

  const randomizeGroove = () => {
    updateActivePattern((p) => {
      const nextLanes = { ...p.lanes };
      nextLanes.kick = Array.from({ length: p.steps }, (_, i) =>
        i === 0 || i === 8 ? 1 : Math.random() < 0.2 ? 0.75 : 0
      );
      nextLanes.snare = Array.from({ length: p.steps }, (_, i) =>
        i === 4 || i === 12 ? 1 : Math.random() < 0.12 ? 0.55 : 0
      );
      nextLanes.closedHat = Array.from({ length: p.steps }, (_, i) =>
        i % 2 === 0 ? 0.75 : Math.random() < 0.4 ? 0.5 : 0
      );
      nextLanes.openHat = Array.from({ length: p.steps }, (_, i) => (i === 14 ? 0.75 : 0));
      nextLanes.clap = Array.from({ length: p.steps }, (_, i) => (i === 4 || i === 12 ? 0.8 : 0));
      nextLanes.perc = Array.from({ length: p.steps }, () => (Math.random() < 0.18 ? 0.65 : 0));
      return { ...p, lanes: nextLanes };
    });
  };

  const clearPattern = () => {
    updateActivePattern((p) => {
      const empty = {} as Record<DrumLaneKey, number[]>;
      for (const lane of DRUM_LANES) {
        empty[lane.key] = new Array(p.steps).fill(0);
      }
      return { ...p, lanes: empty };
    });
  };

  const handleBounceToTrack = async () => {
    if (!activePattern) return;
    setBouncing(true);
    setStatusMsg('');
    try {
      const buf = await renderDrumPatternToBuffer(activePattern, project.bpm, barsToBounce, project.sampleRate || 44100);
      const wav = encodeAudioBufferToWav(buf, { bitDepth: 16, channels: 2 });
      const fileName = `beat_${activePattern.id}_${Date.now()}.wav`;
      await onBounceBeatToProject(fileName, `${activePattern.name} (${barsToBounce} Bars)`, wav, buf.duration);
      setStatusMsg(`Rendered ${barsToBounce}-bar beat (${buf.duration.toFixed(2)}s) directly onto Timeline`);
    } catch (err) {
      setStatusMsg(`Render error: ${(err as Error).message}`);
    } finally {
      setBouncing(false);
    }
  };

  const handleExportPatternWav = async () => {
    if (!activePattern) return;
    const buf = await renderDrumPatternToBuffer(activePattern, project.bpm, barsToBounce, project.sampleRate || 44100);
    const wav = encodeAudioBufferToWav(buf, { bitDepth: 16, channels: 2 });
    const blob = new Blob([wav], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activePattern.id}_${project.bpm}bpm.wav`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (!activePattern) return null;

  return (
    <div className="flex-1 overflow-y-auto bg-[#09090B] p-6">
      <div className="max-w-6xl mx-auto space-y-5">
        {/* Header & Pattern Transport */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#2A2735] pb-4">
          <div>
            <h1 className="text-xl font-bold text-white">Beat & Rhythm Maker</h1>
            <p className="text-xs text-[#A8A2B8] mt-1">
              8-channel synthesized step sequencer · Click cells to cycle Normal / Accent / Off
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={togglePlayback}
              className={`px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                isPlaying
                  ? 'bg-[#FB7185] text-[#09090B]'
                  : 'bg-[#8B5CF6] hover:bg-[#7C3AED] text-white'
              }`}
            >
              {isPlaying ? <Square className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
              {isPlaying ? 'Stop Pattern' : 'Play Pattern'}
            </button>

            <button
              onClick={randomizeGroove}
              className="px-3 py-2 rounded-lg bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#C4B5FD] flex items-center gap-1.5"
            >
              <Shuffle className="w-3.5 h-3.5" />
              Variation
            </button>

            <button
              onClick={clearPattern}
              className="px-3 py-2 rounded-lg bg-[#16161C] hover:bg-[#FB7185]/20 border border-[#2A2735] text-xs text-[#A8A2B8] hover:text-[#FB7185] flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear
            </button>

            <button
              onClick={() => void handleExportPatternWav()}
              className="px-3 py-2 rounded-lg bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-white flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5 text-[#C4B5FD]" />
              Export WAV
            </button>

            <button
              disabled={bouncing}
              onClick={() => void handleBounceToTrack()}
              className="px-3.5 py-2 rounded-lg bg-[#F472B6] hover:bg-[#EC4899] text-[#09090B] text-xs font-bold flex items-center gap-1.5 disabled:opacity-40"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              {bouncing ? 'Rendering...' : 'Bounce to Track'}
            </button>
          </div>
        </div>

        {/* Pattern Variations & Timing Controls */}
        <div className="bg-[#111115] border border-[#2A2735] rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {project.drumPatterns.map((pat) => (
              <button
                key={pat.id}
                onClick={() => onUpdateDrumPatterns(project.drumPatterns, pat.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  pat.id === activePattern.id
                    ? 'bg-[#8B5CF6] text-white'
                    : 'bg-[#16161C] text-[#A8A2B8] hover:text-white border border-[#2A2735]'
                }`}
              >
                {pat.name}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-[#A8A2B8]">
            <label className="flex items-center gap-2">
              <span>Tempo</span>
              <input
                type="number"
                min={50}
                max={220}
                value={project.bpm}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (v >= 50 && v <= 220) onChangeBpm(v);
                }}
                className="w-16 bg-[#09090B] border border-[#2A2735] rounded px-2 py-1 font-mono tabular-nums text-white text-right"
              />
              <span>BPM</span>
            </label>

            <label className="flex items-center gap-2">
              <span>Swing</span>
              <input
                type="range"
                min={0}
                max={0.45}
                step={0.02}
                value={activePattern.swing}
                onChange={(e) =>
                  updateActivePattern((p) => ({ ...p, swing: Number(e.target.value) }))
                }
                className="sf-slider w-24"
              />
              <span className="font-mono tabular-nums text-white w-9">
                {Math.round(activePattern.swing * 100)}%
              </span>
            </label>

            <label className="flex items-center gap-2">
              <span>Bounce</span>
              <select
                value={barsToBounce}
                onChange={(e) => setBarsToBounce(Number(e.target.value))}
                className="bg-[#09090B] border border-[#2A2735] rounded px-2 py-1 text-xs text-white"
              >
                <option value={1}>1 Bar</option>
                <option value={2}>2 Bars</option>
                <option value={4}>4 Bars</option>
              </select>
            </label>
          </div>
        </div>

        {statusMsg && <div className="text-xs text-[#C4B5FD] px-1">{statusMsg}</div>}

        {/* 16-Step Sequencer Grid */}
        <div className="bg-[#111115] border border-[#2A2735] rounded-xl p-4 overflow-x-auto">
          <div className="min-w-[760px] space-y-2">
            {/* Step Numbers Header */}
            <div className="flex items-center gap-2 pb-1">
              <div className="w-44 shrink-0 text-[11px] font-medium text-[#8B84A3]">Drum Channel</div>
              <div className="flex-1 grid grid-cols-16 gap-1.5">
                {Array.from({ length: activePattern.steps }).map((_, idx) => (
                  <div
                    key={idx}
                    className={`text-center font-mono tabular-nums text-[10px] py-0.5 rounded ${
                      currentStep === idx
                        ? 'bg-[#F472B6] text-[#09090B] font-bold'
                        : idx % 4 === 0
                        ? 'text-[#C4B5FD]'
                        : 'text-[#6D6782]'
                    }`}
                  >
                    {idx + 1}
                  </div>
                ))}
              </div>
            </div>

            {DRUM_LANES.map((lane) => {
              const steps = activePattern.lanes[lane.key] ?? new Array(activePattern.steps).fill(0);
              const vol = activePattern.volumes[lane.key] ?? 0.8;
              return (
                <div key={lane.key} className="flex items-center gap-2">
                  {/* Audition Pad + Volume */}
                  <div className="w-44 shrink-0 flex items-center gap-2 bg-[#16161C] border border-[#2A2735] rounded-lg px-2.5 py-1.5">
                    <button
                      onClick={() => {
                        const ctx = audioEngine.ensureContext();
                        triggerDrumVoice(ctx, audioEngine.getMasterInput(), lane.key, ctx.currentTime, vol);
                      }}
                      className="flex items-center gap-2 text-xs font-semibold text-white hover:text-[#C4B5FD] text-left flex-1 min-w-0"
                      title={`Audition ${lane.label}`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-sm shrink-0"
                        style={{ backgroundColor: lane.color }}
                      />
                      <span className="truncate">{lane.label}</span>
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1.1}
                      step={0.05}
                      value={vol}
                      onChange={(e) =>
                        updateActivePattern((p) => ({
                          ...p,
                          volumes: { ...p.volumes, [lane.key]: Number(e.target.value) },
                        }))
                      }
                      className="sf-slider w-12"
                      title={`${lane.label} volume`}
                    />
                  </div>

                  {/* 16 Steps */}
                  <div className="flex-1 grid grid-cols-16 gap-1.5">
                    {steps.map((vel, sIdx) => {
                      const active = vel > 0;
                      const accent = vel >= 0.95;
                      const isPlayhead = currentStep === sIdx;
                      const isQuarterBeat = sIdx % 4 === 0;
                      return (
                        <button
                          key={sIdx}
                          onClick={() => toggleStep(lane.key, sIdx)}
                          style={
                            active
                              ? {
                                  backgroundColor: accent ? lane.color : `${lane.color}88`,
                                  borderColor: isPlayhead ? '#FFFFFF' : lane.color,
                                }
                              : undefined
                          }
                          className={`h-9 rounded-md border transition-transform active:scale-95 ${
                            active
                              ? 'shadow-sm'
                              : isQuarterBeat
                              ? 'bg-[#191822] border-[#312D42] hover:bg-[#242133]'
                              : 'bg-[#121118] border-[#232030] hover:bg-[#1D1B29]'
                          } ${isPlayhead ? 'ring-1 ring-[#F472B6]' : ''}`}
                          aria-label={`${lane.label} step ${sIdx + 1}`}
                        />
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
