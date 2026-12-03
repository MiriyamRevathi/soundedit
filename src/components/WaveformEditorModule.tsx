import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Square,
  Scissors,
  Trash2,
  Undo2,
  Redo2,
  Save,
  ZoomIn,
  ZoomOut,
  VolumeX,
  RotateCcw,
  Sparkles,
  TrendingUp,
  TrendingDown,
  Split,
} from 'lucide-react';
import type { AudioClip, AudioTrack, ProjectData } from '../types/daw';
import { audioEngine } from '../audio/audioEngine';
import {
  applyFadeInBuffer,
  applyFadeOutBuffer,
  applyGainBuffer,
  applyNoiseReductionBuffer,
  deleteRegionBuffer,
  normalizeBuffer,
  reverseBuffer,
  silenceRegionBuffer,
  trimBuffer,
} from '../audio/dspEffects';
import { encodeAudioBufferToWav } from '../audio/wavEncoder';

interface WaveformEditorModuleProps {
  project: ProjectData;
  selectedTrackId: string | null;
  selectedClipId: string | null;
  onSelectClip: (trackId: string, clipId: string) => void;
  onCommitEditedClip: (
    trackId: string,
    clipId: string,
    newBuffer: AudioBuffer,
    wavBytes: ArrayBuffer,
    newFileName: string
  ) => Promise<void>;
  onSplitClipBuffer: (
    trackId: string,
    clipId: string,
    splitTimeSec: number
  ) => void;
}

export const WaveformEditorModule: React.FC<WaveformEditorModuleProps> = ({
  project,
  selectedTrackId,
  selectedClipId,
  onSelectClip,
  onCommitEditedClip,
  onSplitClipBuffer,
}) => {
  const allClips = useMemo(() => {
    const items: { track: AudioTrack; clip: AudioClip }[] = [];
    for (const track of project.tracks) {
      for (const clip of track.clips) {
        items.push({ track, clip });
      }
    }
    return items;
  }, [project.tracks]);

  const activeEntry = useMemo(() => {
    return (
      allClips.find((x) => x.track.id === selectedTrackId && x.clip.id === selectedClipId) ??
      allClips[0] ??
      null
    );
  }, [allClips, selectedTrackId, selectedClipId]);

  const [history, setHistory] = useState<AudioBuffer[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const [zoom, setZoom] = useState<number>(1);
  const [selStart, setSelStart] = useState<number>(0);
  const [selEnd, setSelEnd] = useState<number>(0);
  const [cursorSec, setCursorSec] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>('');

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draggingRef = useRef<{ active: boolean; anchorSec: number }>({ active: false, anchorSec: 0 });

  const currentBuffer = historyIdx >= 0 ? history[historyIdx] : null;

  // Load selected clip buffer into editor history
  useEffect(() => {
    let cancelled = false;
    if (!activeEntry) {
      setHistory([]);
      setHistoryIdx(-1);
      return;
    }
    setLoading(true);
    setStatusMsg('');
    audioEngine
      .loadBuffer(project.id, activeEntry.clip.sourceType, activeEntry.clip.fileName)
      .then((buf) => {
        if (cancelled) return;
        setHistory([buf]);
        setHistoryIdx(0);
        setSelStart(0);
        setSelEnd(0);
        setCursorSec(0);
        setZoom(1);
      })
      .catch((err) => {
        if (!cancelled) setStatusMsg(`Unable to decode audio: ${(err as Error).message}`);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, activeEntry?.clip.id, activeEntry?.clip.fileName, activeEntry?.clip.sourceType]);

  // Draw Stereo/Mono Waveform + Selection Overlay on High-DPI Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !currentBuffer) return;

    const baseWidth = canvas.parentElement?.clientWidth || 900;
    const width = Math.max(baseWidth, Math.floor(baseWidth * zoom));
    const height = 280;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background
    ctx.fillStyle = '#09090B';
    ctx.fillRect(0, 0, width, height);

    const channels = Math.min(2, currentBuffer.numberOfChannels);
    const laneH = height / channels;

    // Grid lines
    ctx.strokeStyle = '#1E1B29';
    ctx.lineWidth = 1;
    const tickInterval = currentBuffer.duration > 10 ? 1 : 0.25;
    for (let t = 0; t <= currentBuffer.duration; t += tickInterval) {
      const x = (t / currentBuffer.duration) * width;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();

      ctx.fillStyle = '#7E7893';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText(`${t.toFixed(2)}s`, x + 4, 12);
    }

    // Channel waveforms
    for (let ch = 0; ch < channels; ch++) {
      const data = currentBuffer.getChannelData(ch);
      const midY = ch * laneH + laneH / 2;

      ctx.strokeStyle = '#2A2735';
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(width, midY);
      ctx.stroke();

      const samplesPerPx = Math.max(1, data.length / width);
      ctx.fillStyle = ch === 0 ? '#C4B5FD' : '#F472B6';

      for (let x = 0; x < width; x++) {
        const s0 = Math.floor(x * samplesPerPx);
        const s1 = Math.min(data.length, s0 + Math.max(1, Math.ceil(samplesPerPx)));
        let min = 0;
        let max = 0;
        const step = Math.max(1, Math.floor((s1 - s0) / 24));
        for (let i = s0; i < s1; i += step) {
          const v = data[i];
          if (v < min) min = v;
          if (v > max) max = v;
        }
        const top = midY - max * (laneH * 0.42);
        const bot = midY - min * (laneH * 0.42);
        ctx.fillRect(x, top, 1, Math.max(1.2, bot - top));
      }
    }

    // Selection overlay
    const sMin = Math.min(selStart, selEnd);
    const sMax = Math.max(selStart, selEnd);
    if (sMax - sMin > 0.005) {
      const x0 = (sMin / currentBuffer.duration) * width;
      const x1 = (sMax / currentBuffer.duration) * width;
      ctx.fillStyle = 'rgba(139, 92, 246, 0.25)';
      ctx.fillRect(x0, 0, x1 - x0, height);
      ctx.strokeStyle = '#A78BFA';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x0, 0);
      ctx.lineTo(x0, height);
      ctx.moveTo(x1, 0);
      ctx.lineTo(x1, height);
      ctx.stroke();
    }

    // Playhead cursor
    const cx = (cursorSec / currentBuffer.duration) * width;
    ctx.strokeStyle = '#F472B6';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, height);
    ctx.stroke();
  }, [currentBuffer, zoom, selStart, selEnd, cursorSec]);

  const pushEdit = (nextBuf: AudioBuffer, msg: string) => {
    setHistory((prev) => [...prev.slice(0, historyIdx + 1), nextBuf]);
    setHistoryIdx((idx) => idx + 1);
    setSelStart(0);
    setSelEnd(0);
    setCursorSec(0);
    setStatusMsg(msg);
  };

  const getTimeFromPointer = (e: React.MouseEvent<HTMLCanvasElement>): number => {
    const canvas = canvasRef.current;
    if (!canvas || !currentBuffer) return 0;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    return ratio * currentBuffer.duration;
  };

  const hasSelection = Math.abs(selEnd - selStart) > 0.01;
  const sMin = Math.min(selStart, selEnd);
  const sMax = Math.max(selStart, selEnd);

  const runDsp = (
    fn: (ctx: BaseAudioContext, buf: AudioBuffer) => AudioBuffer,
    label: string
  ) => {
    if (!currentBuffer) return;
    const ctx = audioEngine.ensureContext();
    const out = fn(ctx, currentBuffer);
    pushEdit(out, label);
  };

  const handleCommit = async () => {
    if (!currentBuffer || !activeEntry) return;
    setSaving(true);
    try {
      const wavBytes = encodeAudioBufferToWav(currentBuffer, {
        bitDepth: 16,
        channels: currentBuffer.numberOfChannels >= 2 ? 2 : 1,
      });
      const base = activeEntry.clip.fileName.replace(/\.[^/.]+$/, '').replace(/_edit_\d+$/, '');
      const nextFileName = `${base}_edit_${Date.now()}.wav`;
      await onCommitEditedClip(activeEntry.track.id, activeEntry.clip.id, currentBuffer, wavBytes, nextFileName);
      setStatusMsg(`Saved edited WAV to project/audio/${nextFileName}`);
    } catch (err) {
      setStatusMsg(`Failed to save waveform: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-[#09090B]">
      {/* Waveform Editor Header */}
      <div className="px-5 py-3 bg-[#111115] border-b border-[#2A2735] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-sm font-bold text-white">Waveform Editor</h1>
          <select
            value={activeEntry ? `${activeEntry.track.id}::${activeEntry.clip.id}` : ''}
            onChange={(e) => {
              const [tId, cId] = e.target.value.split('::');
              if (tId && cId) onSelectClip(tId, cId);
            }}
            className="bg-[#09090B] border border-[#2A2735] rounded-md px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-[#8B5CF6]"
          >
            {allClips.length === 0 ? (
              <option value="">No clips in project</option>
            ) : (
              allClips.map(({ track, clip }) => (
                <option key={clip.id} value={`${track.id}::${clip.id}`}>
                  {track.name} / {clip.name}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            disabled={historyIdx <= 0}
            onClick={() => setHistoryIdx((i) => Math.max(0, i - 1))}
            className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#F8F7FA] flex items-center gap-1 disabled:opacity-35"
            title="Undo waveform edit"
          >
            <Undo2 className="w-3.5 h-3.5" />
            Undo
          </button>
          <button
            disabled={historyIdx < 0 || historyIdx >= history.length - 1}
            onClick={() => setHistoryIdx((i) => Math.min(history.length - 1, i + 1))}
            className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#F8F7FA] flex items-center gap-1 disabled:opacity-35"
            title="Redo waveform edit"
          >
            <Redo2 className="w-3.5 h-3.5" />
            Redo
          </button>
          <button
            disabled={!currentBuffer || saving || historyIdx <= 0}
            onClick={() => void handleCommit()}
            className="px-3.5 py-1.5 rounded bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving WAV...' : 'Commit to Project'}
          </button>
        </div>
      </div>

      {/* DSP & Edit Toolbar */}
      <div className="px-5 py-2.5 bg-[#111115] border-b border-[#2A2735] flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            disabled={!currentBuffer}
            onClick={() => {
              if (!currentBuffer) return;
              if (hasSelection) {
                audioEngine.playBufferPreview(currentBuffer, sMin, sMax - sMin);
              } else {
                audioEngine.playBufferPreview(currentBuffer, cursorSec);
              }
            }}
            className="px-2.5 py-1.5 rounded bg-[#8B5CF6]/20 hover:bg-[#8B5CF6]/35 border border-[#8B5CF6]/50 text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-35"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            {hasSelection ? 'Play Region' : 'Play'}
          </button>

          <button
            onClick={() => audioEngine.stopPreview()}
            className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#A8A2B8] hover:text-white flex items-center gap-1"
          >
            <Square className="w-3 h-3 fill-current" />
            Stop
          </button>

          <div className="w-px h-5 bg-[#2A2735] mx-1" />

          <button
            disabled={!hasSelection}
            onClick={() => runDsp((c, b) => trimBuffer(c, b, sMin, sMax), `Trimmed to ${sMin.toFixed(2)}s – ${sMax.toFixed(2)}s`)}
            className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#F8F7FA] flex items-center gap-1 disabled:opacity-35"
          >
            <Scissors className="w-3.5 h-3.5 text-[#C4B5FD]" />
            Trim
          </button>

          <button
            disabled={!hasSelection}
            onClick={() => runDsp((c, b) => deleteRegionBuffer(c, b, sMin, sMax), `Deleted region (${(sMax - sMin).toFixed(2)}s)`)}
            className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#FB7185]/20 border border-[#2A2735] text-xs text-[#F8F7FA] flex items-center gap-1 disabled:opacity-35"
          >
            <Trash2 className="w-3.5 h-3.5 text-[#FB7185]" />
            Delete Region
          </button>

          <button
            disabled={!hasSelection}
            onClick={() => runDsp((c, b) => silenceRegionBuffer(c, b, sMin, sMax), 'Silenced selected region')}
            className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#F8F7FA] flex items-center gap-1 disabled:opacity-35"
          >
            <VolumeX className="w-3.5 h-3.5 text-[#A8A2B8]" />
            Silence
          </button>

          <button
            disabled={!activeEntry || !currentBuffer || cursorSec <= 0.05 || cursorSec >= currentBuffer.duration - 0.05}
            onClick={() => {
              if (activeEntry) {
                onSplitClipBuffer(activeEntry.track.id, activeEntry.clip.id, cursorSec);
                setStatusMsg(`Split clip on timeline at ${cursorSec.toFixed(2)}s`);
              }
            }}
            className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#F8F7FA] flex items-center gap-1 disabled:opacity-35"
            title="Split clip on timeline at cursor position"
          >
            <Split className="w-3.5 h-3.5 text-[#F472B6]" />
            Split Clip
          </button>

          <div className="w-px h-5 bg-[#2A2735] mx-1" />

          <button
            disabled={!currentBuffer}
            onClick={() => runDsp((c, b) => normalizeBuffer(c, b, -0.3), 'Normalized peak to -0.3 dBFS')}
            className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#C4B5FD] flex items-center gap-1 disabled:opacity-35"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Normalize
          </button>

          <button
            disabled={!currentBuffer}
            onClick={() =>
              runDsp(
                (c, b) => applyFadeInBuffer(c, b, hasSelection ? sMax - sMin : Math.min(1.0, b.duration * 0.25), hasSelection ? sMin : 0),
                'Applied equal-power Fade In'
              )
            }
            className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#F8F7FA] flex items-center gap-1 disabled:opacity-35"
          >
            <TrendingUp className="w-3.5 h-3.5 text-[#C4B5FD]" />
            Fade In
          </button>

          <button
            disabled={!currentBuffer}
            onClick={() =>
              runDsp(
                (c, b) => applyFadeOutBuffer(c, b, hasSelection ? sMax - sMin : Math.min(1.0, b.duration * 0.25), hasSelection ? sMax : b.duration),
                'Applied equal-power Fade Out'
              )
            }
            className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#F8F7FA] flex items-center gap-1 disabled:opacity-35"
          >
            <TrendingDown className="w-3.5 h-3.5 text-[#F472B6]" />
            Fade Out
          </button>

          <button
            disabled={!currentBuffer}
            onClick={() => runDsp((c, b) => applyGainBuffer(c, b, 3), 'Boosted gain +3 dB')}
            className="px-2 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs font-mono text-[#F8F7FA] disabled:opacity-35"
          >
            +3dB
          </button>

          <button
            disabled={!currentBuffer}
            onClick={() => runDsp((c, b) => applyGainBuffer(c, b, -3), 'Attenuated gain -3 dB')}
            className="px-2 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs font-mono text-[#F8F7FA] disabled:opacity-35"
          >
            -3dB
          </button>

          <button
            disabled={!currentBuffer}
            onClick={() => runDsp((c, b) => reverseBuffer(c, b), 'Reversed audio buffer')}
            className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#F8F7FA] flex items-center gap-1 disabled:opacity-35"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reverse
          </button>

          <button
            disabled={!currentBuffer}
            onClick={() => runDsp((c, b) => applyNoiseReductionBuffer(c, b, -42, -20), 'Applied adaptive RMS noise reduction gate')}
            className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#F472B6] disabled:opacity-35"
          >
            Denoise Gate
          </button>
        </div>

        {/* Zoom Control */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setZoom((z) => Math.max(1, z - 1))}
            className="p-1 text-[#A8A2B8] hover:text-white"
            title="Zoom Out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={1}
            max={16}
            step={0.5}
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            className="sf-slider w-20"
          />
          <button
            onClick={() => setZoom((z) => Math.min(16, z + 1))}
            className="p-1 text-[#A8A2B8] hover:text-white"
            title="Zoom In"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono tabular-nums text-[11px] text-[#A8A2B8] w-10 text-right">
            {zoom.toFixed(1)}x
          </span>
        </div>
      </div>

      {/* Main Interactive Waveform Viewport */}
      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {loading ? (
          <div className="h-72 rounded-xl bg-[#111115] border border-[#2A2735] flex items-center justify-center text-xs text-[#A8A2B8]">
            Decoding audio samples...
          </div>
        ) : !currentBuffer ? (
          <div className="h-72 rounded-xl bg-[#111115] border border-[#2A2735] flex items-center justify-center text-xs text-[#8B84A3]">
            Select or import an audio clip to inspect and edit its waveform.
          </div>
        ) : (
          <div className="rounded-xl bg-[#111115] border border-[#2A2735] overflow-hidden">
            <div className="px-4 py-2 border-b border-[#2A2735] flex flex-wrap items-center justify-between gap-2 text-xs text-[#A8A2B8]">
              <div className="font-mono tabular-nums flex items-center gap-3">
                <span>Duration {currentBuffer.duration.toFixed(3)}s</span>
                <span aria-hidden="true">·</span>
                <span>{currentBuffer.sampleRate} Hz</span>
                <span aria-hidden="true">·</span>
                <span>{currentBuffer.numberOfChannels === 1 ? 'Mono' : `${currentBuffer.numberOfChannels}ch Stereo`}</span>
                <span aria-hidden="true">·</span>
                <span>Cursor {cursorSec.toFixed(3)}s</span>
              </div>
              <div className="font-mono tabular-nums text-[#C4B5FD]">
                {hasSelection
                  ? `Selection: ${sMin.toFixed(3)}s – ${sMax.toFixed(3)}s (${(sMax - sMin).toFixed(3)}s)`
                  : 'Click and drag on waveform to select a region'}
              </div>
            </div>

            <div className="overflow-x-auto bg-[#09090B]">
              <canvas
                ref={canvasRef}
                onMouseDown={(e) => {
                  const t = getTimeFromPointer(e);
                  draggingRef.current = { active: true, anchorSec: t };
                  setCursorSec(t);
                  setSelStart(t);
                  setSelEnd(t);
                }}
                onMouseMove={(e) => {
                  if (!draggingRef.current.active) return;
                  const t = getTimeFromPointer(e);
                  setSelStart(draggingRef.current.anchorSec);
                  setSelEnd(t);
                }}
                onMouseUp={() => {
                  draggingRef.current.active = false;
                }}
                onMouseLeave={() => {
                  draggingRef.current.active = false;
                }}
                className="cursor-crosshair block"
              />
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between text-xs text-[#8B84A3] px-1">
          <span>
            History: Step {Math.max(0, historyIdx + 1)} of {Math.max(1, history.length)}
            {statusMsg && ` · ${statusMsg}`}
          </span>
          <span>Left channel: Lavender · Right channel: Soft Pink</span>
        </div>
      </div>
    </div>
  );
};
