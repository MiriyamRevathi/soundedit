import React from 'react';
import {
  Play,
  Pause,
  Square,
  SkipBack,
  Repeat,
  Circle,
  Save,
  Download,
  AudioWaveform,
  Timer,
} from 'lucide-react';
import type { ProjectData, WorkspaceModule } from '../types/daw';

interface TopTransportBarProps {
  project: ProjectData | null;
  activeModule: WorkspaceModule;
  isPlaying: boolean;
  isRecording: boolean;
  playheadSec: number;
  metronomeOn: boolean;
  isDirty: boolean;
  isSaving: boolean;
  onPlayPause: () => void;
  onStop: () => void;
  onRewind: () => void;
  onToggleLoop: () => void;
  onToggleMetronome: () => void;
  onOpenRecorder: () => void;
  onChangeBpm: (bpm: number) => void;
  onSaveProject: () => void;
  onOpenExport: () => void;
  onSelectModule: (m: WorkspaceModule) => void;
  onOpenLanding: () => void;
}

function formatTimecode(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.floor((safe - Math.floor(safe)) * 1000);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function formatBarBeat(sec: number, bpm: number, beatsPerBar: number): string {
  const totalBeats = (Math.max(0, sec) / 60) * Math.max(40, bpm);
  const bar = Math.floor(totalBeats / beatsPerBar) + 1;
  const beat = Math.floor(totalBeats % beatsPerBar) + 1;
  const sub = Math.floor((totalBeats - Math.floor(totalBeats)) * 4) + 1;
  return `${String(bar).padStart(3, '0')}:${beat}:${sub}`;
}

export const TopTransportBar: React.FC<TopTransportBarProps> = ({
  project,
  activeModule,
  isPlaying,
  isRecording,
  playheadSec,
  metronomeOn,
  isDirty,
  isSaving,
  onPlayPause,
  onStop,
  onRewind,
  onToggleLoop,
  onToggleMetronome,
  onOpenRecorder,
  onChangeBpm,
  onSaveProject,
  onOpenExport,
  onSelectModule,
  onOpenLanding,
}) => {
  const bpm = project?.bpm ?? 120;
  const beatsPerBar = project?.timeSignature?.[0] ?? 4;

  return (
    <header className="h-14 shrink-0 bg-[#111115] border-b border-[#2A2735] px-4 flex items-center justify-between gap-6 select-none">
      {/* Zone 1: Brand Wordmark & Project Breadcrumb */}
      <div className="flex items-center gap-3 min-w-0 shrink-0">
        <button
          onClick={onOpenLanding}
          className="flex items-center gap-2 text-left group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] rounded px-1 py-0.5"
          title="Return to SoundForge Landing Page"
        >
          <span className="w-7 h-7 rounded-md bg-[#8B5CF6]/20 border border-[#8B5CF6]/50 flex items-center justify-center text-[#C4B5FD]">
            <AudioWaveform className="w-4 h-4" />
          </span>
          <span className="text-[15px] font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            SoundForge
          </span>
        </button>

        {project && (
          <div className="hidden lg:flex items-center gap-2 text-xs text-[#A8A2B8] min-w-0">
            <span aria-hidden="true">/</span>
            <button
              onClick={() => onSelectModule('timeline')}
              className="text-[#F8F7FA] font-medium truncate max-w-[180px] hover:text-[#C4B5FD] transition-colors"
              title={project.name}
            >
              {project.name}
            </button>
            {isDirty && (
              <span className="text-[#F472B6] text-[11px] font-medium whitespace-nowrap">
                Unsaved
              </span>
            )}
          </div>
        )}
      </div>

      {/* Zone 2: Precision DAW Transport & Timecode */}
      <div className="flex items-center gap-2.5 shrink-0">
        <div className="flex items-center bg-[#09090B] border border-[#2A2735] rounded-lg p-1 gap-0.5">
          <button
            onClick={onRewind}
            className="p-2 rounded text-[#A8A2B8] hover:text-white hover:bg-[#1E1D26] transition-colors"
            title="Return to Start (00:00)"
            aria-label="Return to start"
          >
            <SkipBack className="w-4 h-4" />
          </button>

          <button
            onClick={onPlayPause}
            className={`px-3 py-1.5 rounded flex items-center gap-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              isPlaying
                ? 'bg-[#8B5CF6] text-white'
                : 'text-[#F8F7FA] hover:bg-[#1E1D26]'
            }`}
            title="Play / Pause (Space)"
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <button
            onClick={onStop}
            className="p-2 rounded text-[#A8A2B8] hover:text-white hover:bg-[#1E1D26] transition-colors"
            title="Stop & Reset Playhead"
            aria-label="Stop"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
          </button>

          <button
            onClick={onOpenRecorder}
            className={`p-2 rounded transition-colors ${
              isRecording
                ? 'bg-[#FB7185] text-[#09090B]'
                : activeModule === 'recorder'
                ? 'bg-[#F472B6]/20 text-[#F472B6]'
                : 'text-[#F472B6] hover:bg-[#1E1D26]'
            }`}
            title="Audio Recording Studio"
            aria-label="Open recording studio"
          >
            <Circle className="w-3.5 h-3.5 fill-current" />
          </button>

          <div className="w-px h-5 bg-[#2A2735] mx-1" />

          <button
            onClick={onToggleLoop}
            className={`p-2 rounded transition-colors ${
              project?.loopEnabled
                ? 'bg-[#8B5CF6]/25 text-[#C4B5FD]'
                : 'text-[#A8A2B8] hover:text-white hover:bg-[#1E1D26]'
            }`}
            title="Toggle Loop Playback"
            aria-label="Toggle loop"
          >
            <Repeat className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={onToggleMetronome}
            className={`p-2 rounded transition-colors ${
              metronomeOn
                ? 'bg-[#F472B6]/25 text-[#F472B6]'
                : 'text-[#A8A2B8] hover:text-white hover:bg-[#1E1D26]'
            }`}
            title="Toggle Metronome Click"
            aria-label="Toggle metronome"
          >
            <Timer className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Timecode & Tempo LCD */}
        <div className="hidden md:flex items-center gap-3 bg-[#09090B] border border-[#2A2735] rounded-lg px-3 py-1.5">
          <div className="flex flex-col leading-none">
            <span className="font-mono tabular-nums text-sm font-semibold text-[#F8F7FA]">
              {formatTimecode(playheadSec)}
            </span>
            <span className="font-mono tabular-nums text-[10px] text-[#A8A2B8] mt-0.5">
              Bar {formatBarBeat(playheadSec, bpm, beatsPerBar)}
            </span>
          </div>

          <div className="w-px h-6 bg-[#2A2735]" />

          <label className="flex items-center gap-1.5 text-xs text-[#A8A2B8]">
            <span>BPM</span>
            <input
              type="number"
              min={40}
              max={240}
              value={bpm}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v >= 40 && v <= 240) onChangeBpm(v);
              }}
              className="w-14 bg-[#16161C] border border-[#2A2735] rounded px-1.5 py-0.5 font-mono tabular-nums text-xs text-white text-right focus:outline-none focus:border-[#8B5CF6]"
            />
          </label>

          <span className="font-mono tabular-nums text-xs text-[#C4B5FD]">
            {beatsPerBar}/{project?.timeSignature?.[1] ?? 4}
          </span>
        </div>
      </div>

      {/* Zone 3: Save & Export Actions */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          onClick={onSaveProject}
          disabled={!project || isSaving}
          className="px-3 py-2 rounded-lg border border-[#2A2735] bg-[#16161C] hover:bg-[#1E1D26] text-xs font-medium text-[#F8F7FA] flex items-center gap-1.5 transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
          title="Save Project Locally (Ctrl+S)"
        >
          <Save className="w-3.5 h-3.5 text-[#C4B5FD]" />
          <span>{isSaving ? 'Saving...' : 'Save'}</span>
        </button>

        <button
          onClick={onOpenExport}
          className="px-3.5 py-2 rounded-lg bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
};
