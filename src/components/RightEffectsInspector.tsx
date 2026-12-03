import React from 'react';
import { SlidersHorizontal, Wand2 } from 'lucide-react';
import type { AudioClip, AudioTrack, TrackEffects } from '../types/daw';

interface RightEffectsInspectorProps {
  width: number;
  selectedTrack: AudioTrack | null;
  selectedClip: AudioClip | null;
  onUpdateTrackEffects: (trackId: string, updater: (fx: TrackEffects) => TrackEffects) => void;
  onUpdateClip: (trackId: string, clipId: string, patch: Partial<AudioClip>) => void;
  onApplyClipDsp: (
    operation: 'normalize' | 'fadeIn' | 'fadeOut' | 'noiseGate',
    params?: { thresholdDb?: number; reductionDb?: number }
  ) => void;
}

export const RightEffectsInspector: React.FC<RightEffectsInspectorProps> = ({
  width,
  selectedTrack,
  selectedClip,
  onUpdateTrackEffects,
  onUpdateClip,
  onApplyClipDsp,
}) => {
  if (!selectedTrack) {
    return (
      <aside
        style={{ width }}
        className="shrink-0 bg-[#111115] border-l border-[#2A2735] p-4 flex flex-col justify-center items-center text-center"
      >
        <SlidersHorizontal className="w-5 h-5 text-[#7E7893] mb-2" />
        <div className="text-xs font-medium text-[#C4BFD4]">No Track Selected</div>
        <div className="text-[11px] text-[#7E7893] mt-1">
          Select a track on the timeline or mixer to configure real-time effects and clip DSP.
        </div>
      </aside>
    );
  }

  const fx = selectedTrack.effects;
  const updateFx = (fn: (prev: TrackEffects) => TrackEffects) =>
    onUpdateTrackEffects(selectedTrack.id, fn);

  return (
    <aside
      style={{ width }}
      className="shrink-0 bg-[#111115] border-l border-[#2A2735] flex flex-col h-full overflow-hidden select-none"
    >
      <div className="px-3.5 py-2.5 border-b border-[#2A2735] flex items-center justify-between">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-white truncate">Effects & Filters</div>
          <div className="text-[11px] text-[#A8A2B8] truncate">{selectedTrack.name}</div>
        </div>
        <span
          className="w-2.5 h-2.5 rounded-sm shrink-0"
          style={{ backgroundColor: selectedTrack.color }}
        />
      </div>

      <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-3">
        {/* Selected Clip Quick Processing */}
        {selectedClip && (
          <div className="p-2.5 rounded-lg bg-[#16161C] border border-[#2A2735] space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-[#C4B5FD] truncate">
                Clip · {selectedClip.name}
              </span>
              <span className="text-[10px] font-mono tabular-nums text-[#8B84A3]">
                {selectedClip.duration.toFixed(2)}s
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-[#A8A2B8] flex flex-col gap-1">
                <span>Fade In ({selectedClip.fadeIn.toFixed(2)}s)</span>
                <input
                  type="range"
                  min={0}
                  max={Math.min(3, selectedClip.duration * 0.45)}
                  step={0.02}
                  value={selectedClip.fadeIn}
                  onChange={(e) =>
                    onUpdateClip(selectedTrack.id, selectedClip.id, { fadeIn: Number(e.target.value) })
                  }
                  className="sf-slider w-full"
                />
              </label>
              <label className="text-[11px] text-[#A8A2B8] flex flex-col gap-1">
                <span>Fade Out ({selectedClip.fadeOut.toFixed(2)}s)</span>
                <input
                  type="range"
                  min={0}
                  max={Math.min(3, selectedClip.duration * 0.45)}
                  step={0.02}
                  value={selectedClip.fadeOut}
                  onChange={(e) =>
                    onUpdateClip(selectedTrack.id, selectedClip.id, { fadeOut: Number(e.target.value) })
                  }
                  className="sf-slider w-full"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <button
                onClick={() => onApplyClipDsp('normalize')}
                className="py-1.5 rounded bg-[#1E1D26] hover:bg-[#8B5CF6]/30 border border-[#2A2735] text-[11px] font-medium text-white transition-colors"
              >
                Normalize
              </button>
              <button
                onClick={() => onApplyClipDsp('fadeIn')}
                className="py-1.5 rounded bg-[#1E1D26] hover:bg-[#8B5CF6]/30 border border-[#2A2735] text-[11px] font-medium text-white transition-colors"
              >
                Bake In
              </button>
              <button
                onClick={() => onApplyClipDsp('fadeOut')}
                className="py-1.5 rounded bg-[#1E1D26] hover:bg-[#8B5CF6]/30 border border-[#2A2735] text-[11px] font-medium text-white transition-colors"
              >
                Bake Out
              </button>
            </div>
          </div>
        )}

        {/* Input Gain & HP/LP Filters */}
        <div className="p-2.5 rounded-lg bg-[#16161C] border border-[#2A2735] space-y-2.5">
          <div className="text-[11px] font-semibold text-white">Pre-Amp & Filters</div>

          <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
            <div className="flex justify-between">
              <span>Input Gain</span>
              <span className="font-mono tabular-nums text-[#F8F7FA]">
                {fx.gainDb >= 0 ? `+${fx.gainDb.toFixed(1)}` : fx.gainDb.toFixed(1)} dB
              </span>
            </div>
            <input
              type="range"
              min={-24}
              max={18}
              step={0.5}
              value={fx.gainDb}
              onChange={(e) => updateFx((p) => ({ ...p, gainDb: Number(e.target.value) }))}
              className="sf-slider w-full"
            />
          </label>

          <div className="space-y-1.5 pt-1 border-t border-[#2A2735]">
            <div className="flex items-center justify-between text-[11px]">
              <label className="flex items-center gap-1.5 text-[#C4BFD4] cursor-pointer">
                <input
                  type="checkbox"
                  checked={fx.highPassEnabled}
                  onChange={(e) => updateFx((p) => ({ ...p, highPassEnabled: e.target.checked }))}
                  className="accent-[#8B5CF6]"
                />
                <span>High-Pass Filter</span>
              </label>
              <span className="font-mono tabular-nums text-[#C4B5FD]">{Math.round(fx.highPassHz)} Hz</span>
            </div>
            <input
              type="range"
              min={20}
              max={2000}
              step={5}
              disabled={!fx.highPassEnabled}
              value={fx.highPassHz}
              onChange={(e) => updateFx((p) => ({ ...p, highPassHz: Number(e.target.value) }))}
              className="sf-slider w-full disabled:opacity-35"
            />
          </div>

          <div className="space-y-1.5 pt-1 border-t border-[#2A2735]">
            <div className="flex items-center justify-between text-[11px]">
              <label className="flex items-center gap-1.5 text-[#C4BFD4] cursor-pointer">
                <input
                  type="checkbox"
                  checked={fx.lowPassEnabled}
                  onChange={(e) => updateFx((p) => ({ ...p, lowPassEnabled: e.target.checked }))}
                  className="accent-[#8B5CF6]"
                />
                <span>Low-Pass Filter</span>
              </label>
              <span className="font-mono tabular-nums text-[#C4B5FD]">{Math.round(fx.lowPassHz)} Hz</span>
            </div>
            <input
              type="range"
              min={400}
              max={20000}
              step={50}
              disabled={!fx.lowPassEnabled}
              value={fx.lowPassHz}
              onChange={(e) => updateFx((p) => ({ ...p, lowPassHz: Number(e.target.value) }))}
              className="sf-slider w-full disabled:opacity-35"
            />
          </div>
        </div>

        {/* Dynamics Compressor */}
        <div className="p-2.5 rounded-lg bg-[#16161C] border border-[#2A2735] space-y-2">
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer">
              <input
                type="checkbox"
                checked={fx.compressor.enabled}
                onChange={(e) =>
                  updateFx((p) => ({ ...p, compressor: { ...p.compressor, enabled: e.target.checked } }))
                }
                className="accent-[#8B5CF6]"
              />
              <span>Compressor</span>
            </label>
            <span className="text-[10px] font-mono tabular-nums text-[#A8A2B8]">
              {fx.compressor.threshold} dB · {fx.compressor.ratio}:1
            </span>
          </div>
          {fx.compressor.enabled && (
            <div className="space-y-2 pt-1">
              <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                <div className="flex justify-between">
                  <span>Threshold</span>
                  <span className="font-mono tabular-nums text-white">{fx.compressor.threshold} dB</span>
                </div>
                <input
                  type="range"
                  min={-50}
                  max={0}
                  step={1}
                  value={fx.compressor.threshold}
                  onChange={(e) =>
                    updateFx((p) => ({ ...p, compressor: { ...p.compressor, threshold: Number(e.target.value) } }))
                  }
                  className="sf-slider w-full"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                <div className="flex justify-between">
                  <span>Ratio</span>
                  <span className="font-mono tabular-nums text-white">{fx.compressor.ratio.toFixed(1)}:1</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={16}
                  step={0.2}
                  value={fx.compressor.ratio}
                  onChange={(e) =>
                    updateFx((p) => ({ ...p, compressor: { ...p.compressor, ratio: Number(e.target.value) } }))
                  }
                  className="sf-slider w-full"
                />
              </label>
            </div>
          )}
        </div>

        {/* Tube Distortion */}
        <div className="p-2.5 rounded-lg bg-[#16161C] border border-[#2A2735] space-y-2">
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer">
              <input
                type="checkbox"
                checked={fx.distortion.enabled}
                onChange={(e) =>
                  updateFx((p) => ({ ...p, distortion: { ...p.distortion, enabled: e.target.checked } }))
                }
                className="accent-[#F472B6]"
              />
              <span>Saturation & Distortion</span>
            </label>
            <span className="text-[10px] font-mono tabular-nums text-[#A8A2B8]">
              {Math.round(fx.distortion.mix * 100)}%
            </span>
          </div>
          {fx.distortion.enabled && (
            <div className="space-y-2 pt-1">
              <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                <div className="flex justify-between">
                  <span>Drive</span>
                  <span className="font-mono tabular-nums text-white">{fx.distortion.drive}</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={100}
                  step={1}
                  value={fx.distortion.drive}
                  onChange={(e) =>
                    updateFx((p) => ({ ...p, distortion: { ...p.distortion, drive: Number(e.target.value) } }))
                  }
                  className="sf-slider w-full"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                <div className="flex justify-between">
                  <span>Wet Mix</span>
                  <span className="font-mono tabular-nums text-white">{Math.round(fx.distortion.mix * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={fx.distortion.mix}
                  onChange={(e) =>
                    updateFx((p) => ({ ...p, distortion: { ...p.distortion, mix: Number(e.target.value) } }))
                  }
                  className="sf-slider w-full"
                />
              </label>
            </div>
          )}
        </div>

        {/* Stereo Delay */}
        <div className="p-2.5 rounded-lg bg-[#16161C] border border-[#2A2735] space-y-2">
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer">
              <input
                type="checkbox"
                checked={fx.delay.enabled}
                onChange={(e) =>
                  updateFx((p) => ({ ...p, delay: { ...p.delay, enabled: e.target.checked } }))
                }
                className="accent-[#8B5CF6]"
              />
              <span>Digital Delay</span>
            </label>
            <span className="text-[10px] font-mono tabular-nums text-[#A8A2B8]">
              {Math.round(fx.delay.time * 1000)} ms
            </span>
          </div>
          {fx.delay.enabled && (
            <div className="space-y-2 pt-1">
              <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                <div className="flex justify-between">
                  <span>Time</span>
                  <span className="font-mono tabular-nums text-white">{Math.round(fx.delay.time * 1000)} ms</span>
                </div>
                <input
                  type="range"
                  min={0.03}
                  max={1.2}
                  step={0.01}
                  value={fx.delay.time}
                  onChange={(e) =>
                    updateFx((p) => ({ ...p, delay: { ...p.delay, time: Number(e.target.value) } }))
                  }
                  className="sf-slider w-full"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                <div className="flex justify-between">
                  <span>Feedback</span>
                  <span className="font-mono tabular-nums text-white">{Math.round(fx.delay.feedback * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.85}
                  step={0.02}
                  value={fx.delay.feedback}
                  onChange={(e) =>
                    updateFx((p) => ({ ...p, delay: { ...p.delay, feedback: Number(e.target.value) } }))
                  }
                  className="sf-slider w-full"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                <div className="flex justify-between">
                  <span>Wet Mix</span>
                  <span className="font-mono tabular-nums text-white">{Math.round(fx.delay.mix * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.9}
                  step={0.02}
                  value={fx.delay.mix}
                  onChange={(e) =>
                    updateFx((p) => ({ ...p, delay: { ...p.delay, mix: Number(e.target.value) } }))
                  }
                  className="sf-slider w-full"
                />
              </label>
            </div>
          )}
        </div>

        {/* Tape Echo */}
        <div className="p-2.5 rounded-lg bg-[#16161C] border border-[#2A2735] space-y-2">
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer">
              <input
                type="checkbox"
                checked={fx.echo.enabled}
                onChange={(e) =>
                  updateFx((p) => ({ ...p, echo: { ...p.echo, enabled: e.target.checked } }))
                }
                className="accent-[#F472B6]"
              />
              <span>Damped Echo</span>
            </label>
            <span className="text-[10px] font-mono tabular-nums text-[#A8A2B8]">
              {Math.round(fx.echo.time * 1000)} ms
            </span>
          </div>
          {fx.echo.enabled && (
            <div className="space-y-2 pt-1">
              <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                <div className="flex justify-between">
                  <span>Echo Time</span>
                  <span className="font-mono tabular-nums text-white">{Math.round(fx.echo.time * 1000)} ms</span>
                </div>
                <input
                  type="range"
                  min={0.08}
                  max={1.4}
                  step={0.02}
                  value={fx.echo.time}
                  onChange={(e) =>
                    updateFx((p) => ({ ...p, echo: { ...p.echo, time: Number(e.target.value) } }))
                  }
                  className="sf-slider w-full"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                <div className="flex justify-between">
                  <span>HF Damping</span>
                  <span className="font-mono tabular-nums text-white">{Math.round(fx.echo.dampingHz)} Hz</span>
                </div>
                <input
                  type="range"
                  min={600}
                  max={9000}
                  step={100}
                  value={fx.echo.dampingHz}
                  onChange={(e) =>
                    updateFx((p) => ({ ...p, echo: { ...p.echo, dampingHz: Number(e.target.value) } }))
                  }
                  className="sf-slider w-full"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                <div className="flex justify-between">
                  <span>Wet Mix</span>
                  <span className="font-mono tabular-nums text-white">{Math.round(fx.echo.mix * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.9}
                  step={0.02}
                  value={fx.echo.mix}
                  onChange={(e) =>
                    updateFx((p) => ({ ...p, echo: { ...p.echo, mix: Number(e.target.value) } }))
                  }
                  className="sf-slider w-full"
                />
              </label>
            </div>
          )}
        </div>

        {/* Convolver Reverb */}
        <div className="p-2.5 rounded-lg bg-[#16161C] border border-[#2A2735] space-y-2">
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-1.5 text-[11px] font-semibold text-white cursor-pointer">
              <input
                type="checkbox"
                checked={fx.reverb.enabled}
                onChange={(e) =>
                  updateFx((p) => ({ ...p, reverb: { ...p.reverb, enabled: e.target.checked } }))
                }
                className="accent-[#8B5CF6]"
              />
              <span>Convolution Reverb</span>
            </label>
            <span className="text-[10px] font-mono tabular-nums text-[#A8A2B8]">
              {fx.reverb.decay.toFixed(1)}s
            </span>
          </div>
          {fx.reverb.enabled && (
            <div className="space-y-2 pt-1">
              <div className="grid grid-cols-3 gap-1">
                {(['room', 'plate', 'hall'] as const).map((sz) => (
                  <button
                    key={sz}
                    onClick={() =>
                      updateFx((p) => ({ ...p, reverb: { ...p.reverb, roomSize: sz } }))
                    }
                    className={`py-1 rounded text-[11px] capitalize font-medium ${
                      fx.reverb.roomSize === sz
                        ? 'bg-[#8B5CF6] text-white'
                        : 'bg-[#1E1D26] text-[#A8A2B8] hover:text-white'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
              <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                <div className="flex justify-between">
                  <span>Decay</span>
                  <span className="font-mono tabular-nums text-white">{fx.reverb.decay.toFixed(1)} s</span>
                </div>
                <input
                  type="range"
                  min={0.4}
                  max={5.0}
                  step={0.2}
                  value={fx.reverb.decay}
                  onChange={(e) =>
                    updateFx((p) => ({ ...p, reverb: { ...p.reverb, decay: Number(e.target.value) } }))
                  }
                  className="sf-slider w-full"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                <div className="flex justify-between">
                  <span>Wet Mix</span>
                  <span className="font-mono tabular-nums text-white">{Math.round(fx.reverb.mix * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.85}
                  step={0.02}
                  value={fx.reverb.mix}
                  onChange={(e) =>
                    updateFx((p) => ({ ...p, reverb: { ...p.reverb, mix: Number(e.target.value) } }))
                  }
                  className="sf-slider w-full"
                />
              </label>
            </div>
          )}
        </div>

        {/* Offline Noise Reduction Gate (Honest Experimental Label) */}
        <div className="p-2.5 rounded-lg bg-[#16161C] border border-[#2A2735] space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-white">Noise Reduction Gate</span>
            <span className="text-[10px] text-[#F472B6]">Offline DSP</span>
          </div>
          <p className="text-[10px] text-[#8B84A3] leading-relaxed">
            Adaptive RMS gate attenuates room hiss below threshold on the selected clip. Spectral neural denoise is not enabled in local offline mode.
          </p>
          <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
            <div className="flex justify-between">
              <span>Threshold</span>
              <span className="font-mono tabular-nums text-white">{fx.noiseGate.thresholdDb} dB</span>
            </div>
            <input
              type="range"
              min={-65}
              max={-15}
              step={1}
              value={fx.noiseGate.thresholdDb}
              onChange={(e) =>
                updateFx((p) => ({ ...p, noiseGate: { ...p.noiseGate, thresholdDb: Number(e.target.value) } }))
              }
              className="sf-slider w-full"
            />
          </label>
          <button
            disabled={!selectedClip}
            onClick={() =>
              onApplyClipDsp('noiseGate', {
                thresholdDb: fx.noiseGate.thresholdDb,
                reductionDb: fx.noiseGate.reductionDb,
              })
            }
            className="w-full py-1.5 rounded bg-[#1E1D26] hover:bg-[#8B5CF6]/30 border border-[#2A2735] text-[11px] font-medium text-[#C4B5FD] flex items-center justify-center gap-1.5 disabled:opacity-40"
          >
            <Wand2 className="w-3.5 h-3.5" />
            Apply Gate to Selected Clip
          </button>
        </div>
      </div>
    </aside>
  );
};
