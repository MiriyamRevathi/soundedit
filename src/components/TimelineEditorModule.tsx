import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  Scissors,
  Copy,
  Trash2,
  Activity,
  Upload,
  ZoomIn,
  ZoomOut,
  Magnet,
} from 'lucide-react';
import type { AudioClip, AudioTrack, ProjectData } from '../types/daw';
import { audioEngine } from '../audio/audioEngine';

interface TimelineEditorModuleProps {
  project: ProjectData;
  playheadSec: number;
  selectedTrackId: string | null;
  selectedClipId: string | null;
  zoomPxPerSec: number;
  snapToGrid: boolean;
  bufferRevision: number;
  onSeek: (sec: number) => void;
  onSelectTrack: (trackId: string) => void;
  onSelectClip: (trackId: string, clipId: string) => void;
  onZoomChange: (px: number) => void;
  onToggleSnap: () => void;
  onAddTrack: () => void;
  onDeleteTrack: (trackId: string) => void;
  onUpdateTrack: (trackId: string, patch: Partial<AudioTrack>) => void;
  onUpdateClip: (trackId: string, clipId: string, patch: Partial<AudioClip>) => void;
  onSplitSelectedClip: () => void;
  onDuplicateSelectedClip: () => void;
  onDeleteSelectedClip: () => void;
  onOpenWaveformEditor: (trackId: string, clipId: string) => void;
  onImportAudioToTrack: (trackId: string, file: File) => void;
  onUpdateLoopRange: (start: number, end: number) => void;
}

interface ClipWaveformCanvasProps {
  projectId: string;
  clip: AudioClip;
  widthPx: number;
  heightPx: number;
  bufferRevision: number;
}

const ClipWaveformCanvas: React.FC<ClipWaveformCanvasProps> = ({
  projectId,
  clip,
  widthPx,
  heightPx,
  bufferRevision,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const w = Math.max(12, Math.floor(widthPx));
    const h = Math.max(24, Math.floor(heightPx));
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const buffer = audioEngine.getCachedBuffer(projectId, clip.sourceType, clip.fileName);
    const midY = h / 2;

    if (!buffer) {
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(w, midY);
      ctx.stroke();
      return;
    }

    const ch0 = buffer.getChannelData(0);
    const startSample = Math.max(0, Math.floor(clip.offset * buffer.sampleRate));
    const visibleSamples = Math.max(1, Math.floor(clip.duration * buffer.sampleRate));
    const samplesPerPixel = Math.max(1, visibleSamples / w);

    ctx.fillStyle = 'rgba(248, 247, 250, 0.85)';
    for (let x = 0; x < w; x++) {
      const s0 = startSample + Math.floor(x * samplesPerPixel);
      const s1 = Math.min(ch0.length, s0 + Math.max(1, Math.ceil(samplesPerPixel)));
      let min = 0;
      let max = 0;
      const step = Math.max(1, Math.floor((s1 - s0) / 16));
      for (let i = s0; i < s1; i += step) {
        const v = ch0[i] ?? 0;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      const top = midY - max * (h * 0.44);
      const bottom = midY - min * (h * 0.44);
      ctx.fillRect(x, top, 1, Math.max(1.2, bottom - top));
    }

    // Center axis hairline
    ctx.fillStyle = 'rgba(9, 9, 11, 0.28)';
    ctx.fillRect(0, midY, w, 1);
  }, [projectId, clip.fileName, clip.sourceType, clip.offset, clip.duration, widthPx, heightPx, bufferRevision]);

  return <canvas ref={canvasRef} style={{ width: widthPx, height: heightPx }} className="block pointer-events-none" />;
};

export const TimelineEditorModule: React.FC<TimelineEditorModuleProps> = ({
  project,
  playheadSec,
  selectedTrackId,
  selectedClipId,
  zoomPxPerSec,
  snapToGrid,
  bufferRevision,
  onSeek,
  onSelectTrack,
  onSelectClip,
  onZoomChange,
  onToggleSnap,
  onAddTrack,
  onDeleteTrack,
  onUpdateTrack,
  onUpdateClip,
  onSplitSelectedClip,
  onDuplicateSelectedClip,
  onDeleteSelectedClip,
  onOpenWaveformEditor,
  onImportAudioToTrack,
  onUpdateLoopRange,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const importTargetTrackRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [dragState, setDragState] = useState<{
    mode: 'move' | 'trim-left' | 'trim-right';
    trackId: string;
    clipId: string;
    startX: number;
    origStartTime: number;
    origOffset: number;
    origDuration: number;
    sourceDuration: number;
  } | null>(null);

  const beatSec = 60 / Math.max(40, project.bpm);
  const snapStep = beatSec / 2; // 8th-note snap
  const snapValue = (sec: number) => (snapToGrid ? Math.round(sec / snapStep) * snapStep : sec);

  const maxClipEnd = project.tracks.reduce(
    (max, t) => t.clips.reduce((m, c) => Math.max(m, c.startTime + c.duration), max),
    16
  );
  const totalTimelineSec = Math.max(32, Math.ceil(maxClipEnd + 12));
  const timelineWidthPx = totalTimelineSec * zoomPxPerSec;

  useEffect(() => {
    if (!dragState) return;
    const handleMove = (e: MouseEvent) => {
      const dx = e.clientX - dragState.startX;
      const dt = dx / zoomPxPerSec;

      if (dragState.mode === 'move') {
        const nextStart = Math.max(0, snapValue(dragState.origStartTime + dt));
        onUpdateClip(dragState.trackId, dragState.clipId, {
          startTime: Number(nextStart.toFixed(3)),
        });
      } else if (dragState.mode === 'trim-right') {
        const maxDur = Math.max(0.1, dragState.sourceDuration - dragState.origOffset);
        const nextDur = Math.max(0.1, Math.min(maxDur, snapValue(dragState.origDuration + dt)));
        onUpdateClip(dragState.trackId, dragState.clipId, {
          duration: Number(nextDur.toFixed(3)),
        });
      } else if (dragState.mode === 'trim-left') {
        const clampedDt = Math.max(
          -dragState.origOffset,
          Math.min(dragState.origDuration - 0.1, dt)
        );
        const nextStart = Math.max(0, snapValue(dragState.origStartTime + clampedDt));
        const actualDt = nextStart - dragState.origStartTime;
        const nextOffset = Math.max(0, dragState.origOffset + actualDt);
        const nextDur = Math.max(0.1, dragState.origDuration - actualDt);
        onUpdateClip(dragState.trackId, dragState.clipId, {
          startTime: Number(nextStart.toFixed(3)),
          offset: Number(nextOffset.toFixed(3)),
          duration: Number(nextDur.toFixed(3)),
        });
      }
    };
    const handleUp = () => setDragState(null);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [dragState, zoomPxPerSec, snapToGrid, snapStep, onUpdateClip]);

  const handleRulerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const sec = Math.max(0, x / zoomPxPerSec);
    onSeek(sec);
  };

  // Compute grid lines per beat
  const totalBeats = Math.ceil(totalTimelineSec / beatSec);
  const beatsPerBar = project.timeSignature[0] || 4;

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-[#09090B] select-none">
      {/* Timeline Toolbar */}
      <div className="h-11 shrink-0 bg-[#111115] border-b border-[#2A2735] px-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            onClick={onAddTrack}
            className="px-2.5 py-1.5 rounded-md bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Track
          </button>

          <div className="w-px h-5 bg-[#2A2735] mx-1" />

          <button
            onClick={onSplitSelectedClip}
            disabled={!selectedClipId}
            className="px-2.5 py-1.5 rounded-md bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#F8F7FA] flex items-center gap-1.5 disabled:opacity-35 whitespace-nowrap shrink-0"
            title="Split selected clip at playhead"
          >
            <Scissors className="w-3.5 h-3.5 text-[#C4B5FD]" />
            Split
          </button>

          <button
            onClick={onDuplicateSelectedClip}
            disabled={!selectedClipId}
            className="px-2.5 py-1.5 rounded-md bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#F8F7FA] flex items-center gap-1.5 disabled:opacity-35 whitespace-nowrap shrink-0"
            title="Duplicate selected clip"
          >
            <Copy className="w-3.5 h-3.5 text-[#C4B5FD]" />
            Duplicate
          </button>

          <button
            onClick={() => {
              if (selectedTrackId && selectedClipId) {
                onOpenWaveformEditor(selectedTrackId, selectedClipId);
              }
            }}
            disabled={!selectedClipId}
            className="px-2.5 py-1.5 rounded-md bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#F8F7FA] flex items-center gap-1.5 disabled:opacity-35 whitespace-nowrap shrink-0"
          >
            <Activity className="w-3.5 h-3.5 text-[#F472B6]" />
            Edit Waveform
          </button>

          <button
            onClick={onDeleteSelectedClip}
            disabled={!selectedClipId}
            className="px-2.5 py-1.5 rounded-md bg-[#16161C] hover:bg-[#FB7185]/20 border border-[#2A2735] text-xs text-[#A8A2B8] hover:text-[#FB7185] flex items-center gap-1.5 disabled:opacity-35 whitespace-nowrap shrink-0"
            title="Delete selected clip"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete
          </button>
        </div>

        {/* Snap, Loop Range & Zoom Controls */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            onClick={onToggleSnap}
            className={`px-2 py-1 rounded text-xs font-medium flex items-center gap-1 border transition-colors ${
              snapToGrid
                ? 'bg-[#8B5CF6]/20 border-[#8B5CF6]/50 text-[#C4B5FD]'
                : 'bg-[#16161C] border-[#2A2735] text-[#8B84A3]'
            }`}
            title="Toggle Beat Grid Snap"
          >
            <Magnet className="w-3.5 h-3.5" />
            Snap
          </button>

          <div className="hidden xl:flex items-center gap-1.5 text-[11px] text-[#A8A2B8] font-mono tabular-nums">
            <span>Loop</span>
            <input
              type="number"
              min={0}
              max={totalTimelineSec}
              step={0.5}
              value={project.loopStart}
              onChange={(e) => onUpdateLoopRange(Math.max(0, Number(e.target.value)), project.loopEnd)}
              className="w-12 bg-[#09090B] border border-[#2A2735] rounded px-1 py-0.5 text-white text-right"
            />
            <span>–</span>
            <input
              type="number"
              min={0.5}
              max={totalTimelineSec}
              step={0.5}
              value={project.loopEnd}
              onChange={(e) =>
                onUpdateLoopRange(project.loopStart, Math.max(project.loopStart + 0.5, Number(e.target.value)))
              }
              className="w-12 bg-[#09090B] border border-[#2A2735] rounded px-1 py-0.5 text-white text-right"
            />
            <span>s</span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => onZoomChange(Math.max(30, zoomPxPerSec - 20))}
              className="p-1 text-[#A8A2B8] hover:text-white"
              title="Zoom Out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <input
              type="range"
              min={30}
              max={240}
              step={4}
              value={zoomPxPerSec}
              onChange={(e) => onZoomChange(Number(e.target.value))}
              className="sf-slider w-20"
            />
            <button
              onClick={() => onZoomChange(Math.min(240, zoomPxPerSec + 20))}
              className="p-1 text-[#A8A2B8] hover:text-white"
              title="Zoom In"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Hidden File Input for Per-Track Audio Import */}
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file && importTargetTrackRef.current) {
            onImportAudioToTrack(importTargetTrackRef.current, file);
          }
          e.target.value = '';
        }}
      />

      {/* Main Split: Fixed Track Headers + Horizontally Scrollable Multitrack Lanes */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left Track Headers Column */}
        <div className="w-60 shrink-0 bg-[#111115] border-r border-[#2A2735] flex flex-col overflow-y-auto">
          <div className="h-8 shrink-0 border-b border-[#2A2735] px-3 flex items-center justify-between text-[11px] text-[#8B84A3]">
            <span>Tracks ({project.tracks.length})</span>
            <span className="font-mono tabular-nums">{project.bpm} BPM</span>
          </div>

          {project.tracks.map((track) => {
            const selected = track.id === selectedTrackId;
            return (
              <div
                key={track.id}
                onClick={() => onSelectTrack(track.id)}
                className={`h-24 shrink-0 border-b border-[#2A2735] px-3 py-2 flex flex-col justify-between cursor-pointer transition-colors ${
                  selected ? 'bg-[#191724]' : 'bg-[#111115] hover:bg-[#15151C]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span
                      className="w-2.5 h-2.5 rounded-sm shrink-0"
                      style={{ backgroundColor: track.color }}
                    />
                    <input
                      type="text"
                      value={track.name}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => onUpdateTrack(track.id, { name: e.target.value })}
                      className="bg-transparent text-xs font-semibold text-white truncate w-full focus:outline-none focus:bg-[#09090B] focus:px-1 rounded"
                    />
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        importTargetTrackRef.current = track.id;
                        fileInputRef.current?.click();
                      }}
                      className="p-1 rounded hover:bg-[#2A2738] text-[#A8A2B8] hover:text-white"
                      title="Import audio clip to track"
                    >
                      <Upload className="w-3 h-3" />
                    </button>
                    {project.tracks.length > 1 && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteTrack(track.id);
                        }}
                        className="p-1 rounded hover:bg-[#FB7185]/20 text-[#7E7893] hover:text-[#FB7185]"
                        title="Delete track"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Mute / Solo / Arm */}
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateTrack(track.id, { muted: !track.muted });
                    }}
                    className={`w-6 h-5 rounded text-[10px] font-bold transition-colors ${
                      track.muted
                        ? 'bg-[#FB7185] text-[#09090B]'
                        : 'bg-[#1E1D26] text-[#A8A2B8] hover:text-white'
                    }`}
                    title="Mute track"
                  >
                    M
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateTrack(track.id, { solo: !track.solo });
                    }}
                    className={`w-6 h-5 rounded text-[10px] font-bold transition-colors ${
                      track.solo
                        ? 'bg-[#C4B5FD] text-[#09090B]'
                        : 'bg-[#1E1D26] text-[#A8A2B8] hover:text-white'
                    }`}
                    title="Solo track"
                  >
                    S
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateTrack(track.id, { armed: !track.armed });
                    }}
                    className={`w-6 h-5 rounded text-[10px] font-bold transition-colors ${
                      track.armed
                        ? 'bg-[#F472B6] text-[#09090B]'
                        : 'bg-[#1E1D26] text-[#A8A2B8] hover:text-white'
                    }`}
                    title="Arm for recording"
                  >
                    R
                  </button>

                  <select
                    value={track.groupId ?? ''}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onUpdateTrack(track.id, { groupId: e.target.value || null })}
                    className="ml-auto bg-[#09090B] border border-[#2A2735] rounded px-1.5 py-0.5 text-[10px] text-[#A8A2B8] max-w-[92px] focus:outline-none"
                    title="Assign Track Group"
                  >
                    <option value="">Master</option>
                    {project.groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Volume & Pan Sliders */}
                <div className="flex items-center gap-2 text-[10px] text-[#8B84A3]">
                  <span className="w-6 font-mono tabular-nums">
                    {Math.round(track.volume * 100)}%
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.02}
                    value={track.volume}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onUpdateTrack(track.id, { volume: Number(e.target.value) })}
                    className="sf-slider flex-1"
                    title="Track volume"
                  />
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={track.pan}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onUpdateTrack(track.id, { pan: Number(e.target.value) })}
                    className="sf-slider w-12"
                    title={`Pan: ${track.pan === 0 ? 'Center' : track.pan < 0 ? `L${Math.round(-track.pan * 100)}` : `R${Math.round(track.pan * 100)}`}`}
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* Scrollable Multitrack Grid & Clips Area */}
        <div ref={scrollContainerRef} className="flex-1 overflow-auto relative bg-[#09090B]">
          <div style={{ width: timelineWidthPx }} className="relative min-h-full">
            {/* Time Ruler */}
            <div
              onClick={handleRulerClick}
              className="h-8 sticky top-0 z-20 bg-[#111115] border-b border-[#2A2735] relative cursor-pointer"
            >
              {/* Loop Region Band */}
              {project.loopEnabled && project.loopEnd > project.loopStart && (
                <div
                  style={{
                    left: project.loopStart * zoomPxPerSec,
                    width: (project.loopEnd - project.loopStart) * zoomPxPerSec,
                  }}
                  className="absolute top-0 h-2 bg-[#8B5CF6]/70 pointer-events-none"
                />
              )}

              {Array.from({ length: totalBeats }).map((_, beatIdx) => {
                const sec = beatIdx * beatSec;
                const x = sec * zoomPxPerSec;
                const isBar = beatIdx % beatsPerBar === 0;
                const barNum = Math.floor(beatIdx / beatsPerBar) + 1;
                return (
                  <div
                    key={beatIdx}
                    style={{ left: x }}
                    className={`absolute top-0 bottom-0 border-l ${
                      isBar ? 'border-[#453E5C]' : 'border-[#211E2B]'
                    }`}
                  >
                    {isBar && (
                      <span className="text-[10px] font-mono tabular-nums text-[#A8A2B8] pl-1.5 pt-2.5 block">
                        {barNum} · {sec.toFixed(1)}s
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Track Lanes */}
            <div className="relative">
              {/* Vertical Beat Grid Lines */}
              <div className="absolute inset-0 pointer-events-none">
                {Array.from({ length: totalBeats }).map((_, beatIdx) => {
                  const isBar = beatIdx % beatsPerBar === 0;
                  return (
                    <div
                      key={beatIdx}
                      style={{ left: beatIdx * beatSec * zoomPxPerSec }}
                      className={`absolute top-0 bottom-0 border-l ${
                        isBar ? 'border-[#221F2D]' : 'border-[#15141C]'
                      }`}
                    />
                  );
                })}
              </div>

              {project.tracks.map((track) => {
                const isSelectedTrack = track.id === selectedTrackId;
                return (
                  <div
                    key={track.id}
                    onClick={() => onSelectTrack(track.id)}
                    className={`h-24 border-b border-[#221F2D] relative ${
                      isSelectedTrack ? 'bg-[#121118]/70' : ''
                    }`}
                  >
                    {track.clips.map((clip) => {
                      const leftPx = clip.startTime * zoomPxPerSec;
                      const widthPx = Math.max(24, clip.duration * zoomPxPerSec);
                      const isSelected = clip.id === selectedClipId;
                      return (
                        <div
                          key={clip.id}
                          style={{
                            left: leftPx,
                            width: widthPx,
                            backgroundColor: `${clip.color || track.color}26`,
                            borderColor: isSelected ? '#F8F7FA' : `${clip.color || track.color}99`,
                          }}
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            onSelectClip(track.id, clip.id);
                            setDragState({
                              mode: 'move',
                              trackId: track.id,
                              clipId: clip.id,
                              startX: e.clientX,
                              origStartTime: clip.startTime,
                              origOffset: clip.offset,
                              origDuration: clip.duration,
                              sourceDuration: clip.sourceDuration || clip.duration + clip.offset,
                            });
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            onOpenWaveformEditor(track.id, clip.id);
                          }}
                          className="absolute top-2 bottom-2 rounded-md border overflow-hidden cursor-grab active:cursor-grabbing group"
                        >
                          {/* Clip Header */}
                          <div
                            style={{ backgroundColor: `${clip.color || track.color}40` }}
                            className="h-5 px-2 flex items-center justify-between text-[10px] font-semibold text-white truncate"
                          >
                            <span className="truncate">{clip.name}</span>
                            <span className="font-mono tabular-nums text-[9px] text-[#E5E1F0] ml-1 shrink-0">
                              {clip.duration.toFixed(1)}s
                            </span>
                          </div>

                          {/* Actual Decoded Audio Waveform Canvas */}
                          <div className="relative h-[calc(100%-20px)] w-full">
                            <ClipWaveformCanvas
                              projectId={project.id}
                              clip={clip}
                              widthPx={widthPx}
                              heightPx={60}
                              bufferRevision={bufferRevision}
                            />
                          </div>

                          {/* Left Trim Handle */}
                          <div
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              onSelectClip(track.id, clip.id);
                              setDragState({
                                mode: 'trim-left',
                                trackId: track.id,
                                clipId: clip.id,
                                startX: e.clientX,
                                origStartTime: clip.startTime,
                                origOffset: clip.offset,
                                origDuration: clip.duration,
                                sourceDuration: clip.sourceDuration || clip.duration + clip.offset,
                              });
                            }}
                            className="absolute top-0 bottom-0 left-0 w-2 cursor-ew-resize hover:bg-[#F472B6]/60 transition-colors"
                            title="Drag to trim clip start"
                          />

                          {/* Right Trim Handle */}
                          <div
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              onSelectClip(track.id, clip.id);
                              setDragState({
                                mode: 'trim-right',
                                trackId: track.id,
                                clipId: clip.id,
                                startX: e.clientX,
                                origStartTime: clip.startTime,
                                origOffset: clip.offset,
                                origDuration: clip.duration,
                                sourceDuration: clip.sourceDuration || clip.duration + clip.offset,
                              });
                            }}
                            className="absolute top-0 bottom-0 right-0 w-2 cursor-ew-resize hover:bg-[#F472B6]/60 transition-colors"
                            title="Drag to resize clip duration"
                          />
                        </div>
                      );
                    })}
                  </div>
                );
              })}

              {/* Playhead Cursor Line */}
              <div
                style={{ transform: `translateX(${playheadSec * zoomPxPerSec}px)` }}
                className="absolute top-0 bottom-0 left-0 w-px bg-[#F472B6] pointer-events-none z-30"
              >
                <div className="w-2.5 h-2.5 -ml-[4.5px] -mt-1 bg-[#F472B6] rotate-45" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
