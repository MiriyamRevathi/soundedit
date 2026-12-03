import React, { useEffect, useRef, useState } from 'react';
import { Plus, RotateCcw } from 'lucide-react';
import type { AudioTrack, EqBand, MeterSnapshot, ProjectData, TrackGroup } from '../types/daw';
import { audioEngine } from '../audio/audioEngine';
import { createDefaultEq } from '../types/daw';

interface MixerEqModuleProps {
  project: ProjectData;
  selectedTrackId: string | null;
  onSelectTrack: (trackId: string) => void;
  onUpdateTrack: (trackId: string, patch: Partial<AudioTrack>) => void;
  onUpdateTrackEq: (trackId: string, bandId: string, patch: Partial<EqBand>) => void;
  onResetTrackEq: (trackId: string, bands: EqBand[]) => void;
  onUpdateGroup: (groupId: string, patch: Partial<TrackGroup>) => void;
  onAddGroup: (name: string) => void;
  onUpdateMasterVolume: (vol: number) => void;
}

const EQ_PRESETS: { name: string; gains: number[] }[] = [
  { name: 'Flat', gains: [0, 0, 0, 0, 0] },
  { name: 'Warm Vocal', gains: [-2.5, 1.5, 2.5, 3.0, 2.0] },
  { name: 'Sub Punch', gains: [4.5, -1.5, 0, 2.0, 1.5] },
  { name: 'Crisp Air', gains: [-1.0, 0, 1.0, 3.5, 5.5] },
  { name: 'Lo-Fi Radio', gains: [-9.0, 3.0, 5.0, -4.0, -10.0] },
];

function meterHeightPct(linear: number): number {
  if (linear <= 1e-4) return 0;
  const db = 20 * Math.log10(linear);
  return Math.max(0, Math.min(100, ((db + 54) / 54) * 100));
}

function formatDb(linear: number): string {
  if (linear <= 1e-4) return '-∞';
  const db = 20 * Math.log10(linear);
  return `${db.toFixed(1)}`;
}

export const MixerEqModule: React.FC<MixerEqModuleProps> = ({
  project,
  selectedTrackId,
  onSelectTrack,
  onUpdateTrack,
  onUpdateTrackEq,
  onResetTrackEq,
  onUpdateGroup,
  onAddGroup,
  onUpdateMasterVolume,
}) => {
  const [meters, setMeters] = useState<MeterSnapshot>(() => audioEngine.getMeterSnapshot());
  const [newGroupName, setNewGroupName] = useState('');
  const eqCanvasRef = useRef<HTMLCanvasElement>(null);

  const selectedTrack =
    project.tracks.find((t) => t.id === selectedTrackId) ?? project.tracks[0] ?? null;

  // Live 30fps VU metering animation loop
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      if (now - last >= 33) {
        last = now;
        setMeters(audioEngine.getMeterSnapshot());
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Draw real mathematical BiquadFilter frequency response curve for the selected track's 5-band EQ
  useEffect(() => {
    const canvas = eqCanvasRef.current;
    if (!canvas || !selectedTrack) return;

    const w = canvas.clientWidth || 720;
    const h = canvas.clientHeight || 190;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#09090B';
    ctx.fillRect(0, 0, w, h);

    // Log frequency grid (20Hz -> 20kHz)
    const minFreq = 20;
    const maxFreq = 20000;
    const freqToX = (f: number) => (Math.log10(f / minFreq) / Math.log10(maxFreq / minFreq)) * w;
    const dbToY = (db: number) => h / 2 - (db / 18) * (h * 0.44);

    const gridFreqs = [30, 60, 100, 250, 500, 1000, 2000, 4000, 8000, 16000];
    ctx.strokeStyle = '#1D1A28';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#7E7893';
    ctx.font = '10px "JetBrains Mono", monospace';
    for (const f of gridFreqs) {
      const x = freqToX(f);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
      ctx.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x + 3, h - 6);
    }

    // Horizontal dB lines
    for (const db of [-12, -6, 0, 6, 12]) {
      const y = dbToY(db);
      ctx.strokeStyle = db === 0 ? '#38324D' : '#1D1A28';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
      ctx.fillStyle = '#7E7893';
      ctx.fillText(`${db > 0 ? '+' : ''}${db}`, 4, y - 3);
    }

    // Compute combined frequency response using real Web Audio BiquadFilterNode math
    const numPoints = 220;
    const freqs = new Float32Array(numPoints);
    for (let i = 0; i < numPoints; i++) {
      freqs[i] = minFreq * Math.pow(maxFreq / minFreq, i / (numPoints - 1));
    }
    const combinedDb = new Float32Array(numPoints);
    const mag = new Float32Array(numPoints);
    const phase = new Float32Array(numPoints);

    const offline = new OfflineAudioContext(1, 128, 44100);
    for (const band of selectedTrack.eq) {
      if (!band.enabled) continue;
      const filter = offline.createBiquadFilter();
      filter.type = band.type;
      filter.frequency.value = band.frequency;
      filter.Q.value = band.q;
      filter.gain.value = band.gain;
      filter.getFrequencyResponse(freqs, mag, phase);
      for (let i = 0; i < numPoints; i++) {
        combinedDb[i] += 20 * Math.log10(Math.max(1e-5, mag[i]));
      }
    }

    // Shaded area under curve
    ctx.beginPath();
    ctx.moveTo(0, dbToY(0));
    for (let i = 0; i < numPoints; i++) {
      ctx.lineTo(freqToX(freqs[i]), dbToY(combinedDb[i]));
    }
    ctx.lineTo(w, dbToY(0));
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, 'rgba(139, 92, 246, 0.24)');
    grad.addColorStop(0.5, 'rgba(196, 181, 253, 0.20)');
    grad.addColorStop(1, 'rgba(244, 114, 182, 0.24)');
    ctx.fillStyle = grad;
    ctx.fill();

    // Curve line
    ctx.strokeStyle = '#C4B5FD';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < numPoints; i++) {
      const x = freqToX(freqs[i]);
      const y = dbToY(combinedDb[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Band control nodes
    for (const band of selectedTrack.eq) {
      const x = freqToX(band.frequency);
      const y = dbToY(band.enabled ? band.gain : 0);
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = band.enabled ? '#F472B6' : '#4C465F';
      ctx.fill();
      ctx.strokeStyle = '#09090B';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }, [selectedTrack]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-[#09090B]">
      {/* Top Half: Equalizer Studio (Module 7) */}
      <div className="border-b border-[#2A2735] bg-[#111115] p-4 space-y-3 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h1 className="text-sm font-bold text-white">Equalizer Studio</h1>
            {selectedTrack && (
              <span className="text-xs text-[#C4B5FD] font-medium">
                {selectedTrack.name} · 5-Band Parametric EQ
              </span>
            )}
          </div>

          {selectedTrack && (
            <div className="flex flex-wrap items-center gap-1.5">
              {EQ_PRESETS.map((preset) => (
                <button
                  key={preset.name}
                  onClick={() => {
                    const next = selectedTrack.eq.map((b, i) => ({
                      ...b,
                      gain: preset.gains[i] ?? 0,
                      enabled: true,
                    }));
                    onResetTrackEq(selectedTrack.id, next);
                  }}
                  className="px-2.5 py-1 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-[11px] text-[#C4BFD4] hover:text-white transition-colors"
                >
                  {preset.name}
                </button>
              ))}
              <button
                onClick={() => onResetTrackEq(selectedTrack.id, createDefaultEq())}
                className="px-2.5 py-1 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-[11px] text-[#A8A2B8] hover:text-white flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
          <div className="xl:col-span-6 rounded-lg border border-[#2A2735] overflow-hidden bg-[#09090B]">
            <canvas ref={eqCanvasRef} className="w-full h-44 block" />
          </div>

          {selectedTrack && (
            <div className="xl:col-span-6 grid grid-cols-5 gap-2">
              {selectedTrack.eq.map((band) => (
                <div
                  key={band.id}
                  className="bg-[#16161C] border border-[#2A2735] rounded-lg p-2.5 flex flex-col justify-between gap-2"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-semibold text-white truncate">{band.label}</span>
                    <input
                      type="checkbox"
                      checked={band.enabled}
                      onChange={(e) =>
                        onUpdateTrackEq(selectedTrack.id, band.id, { enabled: e.target.checked })
                      }
                      className="accent-[#8B5CF6]"
                      title="Enable band"
                    />
                  </div>

                  <label className="flex flex-col gap-1 text-[10px] text-[#A8A2B8]">
                    <div className="flex justify-between font-mono tabular-nums">
                      <span>Gain</span>
                      <span className="text-[#F472B6]">
                        {band.gain > 0 ? `+${band.gain.toFixed(1)}` : band.gain.toFixed(1)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-15}
                      max={15}
                      step={0.5}
                      value={band.gain}
                      onChange={(e) =>
                        onUpdateTrackEq(selectedTrack.id, band.id, { gain: Number(e.target.value) })
                      }
                      className="sf-slider w-full"
                    />
                  </label>

                  <label className="flex flex-col gap-1 text-[10px] text-[#A8A2B8]">
                    <div className="flex justify-between font-mono tabular-nums">
                      <span>Freq</span>
                      <span className="text-[#C4B5FD]">
                        {band.frequency >= 1000
                          ? `${(band.frequency / 1000).toFixed(1)}k`
                          : Math.round(band.frequency)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={band.type === 'lowshelf' ? 30 : band.type === 'highshelf' ? 4000 : 120}
                      max={band.type === 'lowshelf' ? 300 : band.type === 'highshelf' ? 16000 : 8000}
                      step={10}
                      value={band.frequency}
                      onChange={(e) =>
                        onUpdateTrackEq(selectedTrack.id, band.id, { frequency: Number(e.target.value) })
                      }
                      className="sf-slider w-full"
                    />
                  </label>

                  <label className="flex flex-col gap-1 text-[10px] text-[#A8A2B8]">
                    <div className="flex justify-between font-mono tabular-nums">
                      <span>Q</span>
                      <span className="text-white">{band.q.toFixed(1)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.3}
                      max={5}
                      step={0.1}
                      value={band.q}
                      onChange={(e) =>
                        onUpdateTrackEq(selectedTrack.id, band.id, { q: Number(e.target.value) })
                      }
                      className="sf-slider w-full"
                    />
                  </label>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Half: Audio Mixer Console (Module 6) */}
      <div className="flex-1 overflow-x-auto overflow-y-auto p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="text-xs font-semibold text-white">Multitrack Console & Bus Groups</div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (newGroupName.trim()) {
                onAddGroup(newGroupName.trim());
                setNewGroupName('');
              }
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="New group bus..."
              className="bg-[#111115] border border-[#2A2735] rounded px-2.5 py-1 text-xs text-white placeholder-[#6D6782] w-36 focus:outline-none focus:border-[#8B5CF6]"
            />
            <button
              type="submit"
              className="px-2.5 py-1 rounded bg-[#1E1D26] hover:bg-[#8B5CF6] text-xs font-medium text-white flex items-center gap-1"
            >
              <Plus className="w-3 h-3" />
              Group
            </button>
          </form>
        </div>

        <div className="flex items-stretch gap-3 min-h-[300px]">
          {/* Track Channel Strips */}
          {project.tracks.map((track) => {
            const isSelected = track.id === selectedTrack?.id;
            const m = meters.tracks[track.id] ?? { peak: 0, rms: 0 };
            const peakPct = meterHeightPct(m.peak);
            const rmsPct = meterHeightPct(m.rms);
            return (
              <div
                key={track.id}
                onClick={() => onSelectTrack(track.id)}
                className={`w-36 shrink-0 rounded-xl border p-3 flex flex-col justify-between gap-3 cursor-pointer transition-colors ${
                  isSelected
                    ? 'bg-[#191724] border-[#8B5CF6]'
                    : 'bg-[#111115] border-[#2A2735] hover:border-[#3E3952]'
                }`}
              >
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: track.color }} />
                    <span className="text-xs font-semibold text-white truncate">{track.name}</span>
                  </div>
                  <div className="text-[10px] text-[#8B84A3] mt-0.5 truncate">
                    {track.groupId
                      ? project.groups.find((g) => g.id === track.groupId)?.name ?? 'Master'
                      : 'Master Bus'}
                  </div>
                </div>

                {/* Pan */}
                <label className="flex flex-col gap-1 text-[10px] text-[#A8A2B8]">
                  <div className="flex justify-between font-mono tabular-nums">
                    <span>Pan</span>
                    <span>
                      {Math.abs(track.pan) < 0.03
                        ? 'C'
                        : track.pan < 0
                        ? `L${Math.round(-track.pan * 100)}`
                        : `R${Math.round(track.pan * 100)}`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={track.pan}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onUpdateTrack(track.id, { pan: Number(e.target.value) })}
                    className="sf-slider w-full"
                  />
                </label>

                {/* Vertical Meter + Volume Slider */}
                <div className="flex-1 flex items-center justify-center gap-3 py-1">
                  <div className="w-4 h-36 bg-[#09090B] border border-[#2A2735] rounded-sm relative overflow-hidden flex flex-col justify-end">
                    <div
                      style={{ height: `${peakPct}%` }}
                      className="w-full bg-gradient-to-t from-[#8B5CF6] via-[#C4B5FD] to-[#F472B6] opacity-40 absolute bottom-0"
                    />
                    <div
                      style={{ height: `${rmsPct}%` }}
                      className="w-full bg-gradient-to-t from-[#8B5CF6] via-[#C4B5FD] to-[#F472B6] relative"
                    />
                  </div>

                  <div className="flex flex-col items-center gap-2">
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.01}
                      value={track.volume}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => onUpdateTrack(track.id, { volume: Number(e.target.value) })}
                      className="sf-slider w-28 -rotate-90 my-12"
                      aria-label={`${track.name} volume`}
                    />
                  </div>
                </div>

                {/* Level Readout & Mute/Solo */}
                <div className="space-y-2">
                  <div className="flex justify-between text-[10px] font-mono tabular-nums text-[#A8A2B8]">
                    <span>{Math.round(track.volume * 100)}%</span>
                    <span>{formatDb(m.peak)} dB</span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(track.id, { muted: !track.muted });
                      }}
                      className={`py-1 rounded text-[11px] font-bold ${
                        track.muted
                          ? 'bg-[#FB7185] text-[#09090B]'
                          : 'bg-[#1E1D26] text-[#A8A2B8] hover:text-white'
                      }`}
                    >
                      Mute
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateTrack(track.id, { solo: !track.solo });
                      }}
                      className={`py-1 rounded text-[11px] font-bold ${
                        track.solo
                          ? 'bg-[#C4B5FD] text-[#09090B]'
                          : 'bg-[#1E1D26] text-[#A8A2B8] hover:text-white'
                      }`}
                    >
                      Solo
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

          {/* Track Group Buses */}
          {project.groups.map((grp) => (
            <div
              key={grp.id}
              className="w-32 shrink-0 rounded-xl border border-[#3A3052] bg-[#15131E] p-3 flex flex-col justify-between gap-3"
            >
              <div>
                <div className="text-[10px] text-[#C4B5FD] font-semibold">Group Bus</div>
                <div className="text-xs font-bold text-white truncate mt-0.5">{grp.name}</div>
              </div>
              <div className="flex-1 flex items-center justify-center">
                <input
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.02}
                  value={grp.volume}
                  onChange={(e) => onUpdateGroup(grp.id, { volume: Number(e.target.value) })}
                  className="sf-slider w-28 -rotate-90 my-12"
                />
              </div>
              <div className="space-y-1.5">
                <div className="text-center font-mono tabular-nums text-[11px] text-[#C4B5FD]">
                  {Math.round(grp.volume * 100)}%
                </div>
                <button
                  onClick={() => onUpdateGroup(grp.id, { muted: !grp.muted })}
                  className={`w-full py-1 rounded text-[11px] font-bold ${
                    grp.muted
                      ? 'bg-[#FB7185] text-[#09090B]'
                      : 'bg-[#1E1D26] text-[#A8A2B8] hover:text-white'
                  }`}
                >
                  {grp.muted ? 'Muted' : 'Active'}
                </button>
              </div>
            </div>
          ))}

          {/* Master Output Strip */}
          <div className="w-40 shrink-0 rounded-xl border border-[#8B5CF6]/60 bg-[#181523] p-3 flex flex-col justify-between gap-3 ml-auto">
            <div>
              <div className="text-[10px] text-[#F472B6] font-semibold">Master Out</div>
              <div className="text-xs font-bold text-white mt-0.5">Stereo Bus L/R</div>
            </div>

            <div className="flex-1 flex items-center justify-center gap-2">
              <div className="flex gap-1 h-36">
                {[meters.masterLeft, meters.masterRight].map((ch, idx) => (
                  <div
                    key={idx}
                    className="w-3.5 h-full bg-[#09090B] border border-[#2A2735] rounded-sm relative overflow-hidden flex flex-col justify-end"
                  >
                    <div
                      style={{ height: `${meterHeightPct(ch.peak)}%` }}
                      className="w-full bg-gradient-to-t from-[#8B5CF6] via-[#C4B5FD] to-[#FB7185]"
                    />
                  </div>
                ))}
              </div>
              <input
                type="range"
                min={0}
                max={1.3}
                step={0.01}
                value={project.master.volume}
                onChange={(e) => onUpdateMasterVolume(Number(e.target.value))}
                className="sf-slider w-28 -rotate-90 my-12"
                aria-label="Master volume"
              />
            </div>

            <div className="text-center font-mono tabular-nums text-[11px] text-white space-y-0.5">
              <div>{Math.round(project.master.volume * 100)}% Gain</div>
              <div className="text-[10px] text-[#A8A2B8]">
                L {formatDb(meters.masterLeft.peak)} · R {formatDb(meters.masterRight.peak)} dB
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
