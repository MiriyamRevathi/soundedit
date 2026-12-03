import React, { useEffect, useState } from 'react';
import { Download, Play, RotateCcw, CheckCircle2, AlertCircle, Sparkles } from 'lucide-react';
import type {
  EqBand,
  ExportRecord,
  MasterSettings,
  ProjectData,
  ServerCapabilities,
} from '../types/daw';
import { createDefaultEq } from '../types/daw';
import { audioEngine } from '../audio/audioEngine';
import { analyzeAudioBuffer, type AudioAnalysisResult } from '../audio/analysisEngine';
import { encodeAudioBufferToWav } from '../audio/wavEncoder';
import { exportProjectMixdown, listProjectExports } from '../services/projectApi';

interface MasteringExportModuleProps {
  mode: 'mastering' | 'export';
  project: ProjectData;
  capabilities: ServerCapabilities | null;
  isPlaying: boolean;
  onPlayToggle: () => void;
  onUpdateMaster: (updater: (m: MasterSettings) => MasterSettings) => void;
}

export const MasteringExportModule: React.FC<MasteringExportModuleProps> = ({
  mode,
  project,
  capabilities,
  isPlaying,
  onPlayToggle,
  onUpdateMaster,
}) => {
  const master = project.master;

  // Loudness Analysis state
  const [loudnessReport, setLoudnessReport] = useState<AudioAnalysisResult | null>(null);
  const [analyzingMaster, setAnalyzingMaster] = useState(false);

  // Export Studio state
  const [format, setFormat] = useState<'wav' | 'mp3' | 'flac' | 'ogg'>('wav');
  const [sampleRate, setSampleRate] = useState<number>(project.sampleRate || 44100);
  const [bitDepth, setBitDepth] = useState<16 | 24 | 32>(24);
  const [channels, setChannels] = useState<1 | 2>(2);
  const [bitrate, setBitrate] = useState<string>('320k');
  const [fileName, setFileName] = useState<string>(`${project.id}_master`);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [exportsList, setExportsList] = useState<ExportRecord[]>([]);

  useEffect(() => {
    setFileName(`${project.id}_master`);
    void listProjectExports(project.id).then(setExportsList);
  }, [project.id]);

  const runLoudnessScan = async () => {
    setAnalyzingMaster(true);
    try {
      const buf = await audioEngine.renderProjectOffline(project, {
        sampleRate: 44100,
        channels: 2,
      });
      setLoudnessReport(analyzeAudioBuffer(buf));
    } finally {
      setAnalyzingMaster(false);
    }
  };

  const handleExport = async (e: React.FormEvent) => {
    e.preventDefault();
    setExporting(true);
    setExportStatus(null);
    try {
      const rendered = await audioEngine.renderProjectOffline(project, {
        sampleRate,
        channels,
      });
      const wavData = encodeAudioBufferToWav(rendered, {
        bitDepth: format === 'wav' ? bitDepth : 16,
        channels,
      });
      const record = await exportProjectMixdown(project.id, wavData, {
        format,
        filename: fileName.trim() || `${project.id}_master`,
        sampleRate,
        channels,
        bitrate,
      });
      setExportStatus({
        type: 'ok',
        text: `Exported ${record.fileName} (${(record.sizeBytes / 1024).toFixed(1)} KB) to SoundForgeProjects/${project.id}/exports/`,
      });
      const updated = await listProjectExports(project.id);
      setExportsList(updated);
    } catch (err) {
      setExportStatus({
        type: 'err',
        text: (err as Error).message,
      });
    } finally {
      setExporting(false);
    }
  };

  const ffmpegReady = capabilities?.ffmpeg ?? false;

  const updateMasterEq = (bandId: string, patch: Partial<EqBand>) => {
    onUpdateMaster((m) => ({
      ...m,
      eq: m.eq.map((b) => (b.id === bandId ? { ...b, ...patch } : b)),
    }));
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#09090B] p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* MODULE 14: MASTERING STUDIO */}
        {mode === 'mastering' && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#2A2735] pb-4">
              <div>
                <h1 className="text-xl font-bold text-white">Mastering Studio</h1>
                <p className="text-xs text-[#A8A2B8] mt-1">
                  Master bus EQ, bus glue compression, brickwall limiting, A/B bypass preview, and loudness verification
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={onPlayToggle}
                  className="px-3.5 py-2 rounded-lg bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white flex items-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  {isPlaying ? 'Pause Preview' : 'Preview Master'}
                </button>
                <button
                  onClick={() => onUpdateMaster((m) => ({ ...m, bypass: !m.bypass }))}
                  className={`px-3.5 py-2 rounded-lg border text-xs font-semibold transition-colors ${
                    master.bypass
                      ? 'bg-[#FB7185] border-[#FB7185] text-[#09090B]'
                      : 'bg-[#16161C] border-[#2A2735] text-[#C4B5FD] hover:text-white'
                  }`}
                >
                  {master.bypass ? 'Master Chain Bypassed (Dry)' : 'Master Chain Active'}
                </button>
              </div>
            </div>

            {/* Master Output & Loudness Analysis */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              <div className="bg-[#111115] border border-[#2A2735] rounded-xl p-5 space-y-4">
                <div className="text-xs font-semibold text-white">Master Output Gain</div>
                <label className="flex flex-col gap-2 text-xs text-[#A8A2B8]">
                  <div className="flex justify-between font-mono tabular-nums">
                    <span>Output Level</span>
                    <span className="text-[#F472B6]">{Math.round(master.volume * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1.3}
                    step={0.01}
                    value={master.volume}
                    onChange={(e) => onUpdateMaster((m) => ({ ...m, volume: Number(e.target.value) }))}
                    className="sf-slider w-full"
                  />
                </label>

                <div className="pt-3 border-t border-[#2A2735] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">Loudness Analysis</span>
                    <button
                      disabled={analyzingMaster}
                      onClick={() => void runLoudnessScan()}
                      className="px-2.5 py-1 rounded bg-[#1E1D26] hover:bg-[#8B5CF6] text-[11px] font-medium text-white flex items-center gap-1"
                    >
                      <Sparkles className="w-3 h-3" />
                      {analyzingMaster ? 'Scanning...' : 'Measure Mix'}
                    </button>
                  </div>
                  {loudnessReport ? (
                    <div className="grid grid-cols-2 gap-2 font-mono tabular-nums text-xs">
                      <div className="p-2 rounded bg-[#09090B] border border-[#2A2735]">
                        <div className="text-[10px] text-[#8B84A3]">Integrated</div>
                        <div className="text-white font-semibold mt-0.5">
                          {loudnessReport.estimatedLufs.toFixed(1)} LUFS
                        </div>
                      </div>
                      <div className="p-2 rounded bg-[#09090B] border border-[#2A2735]">
                        <div className="text-[10px] text-[#8B84A3]">True Peak</div>
                        <div className="text-[#F472B6] font-semibold mt-0.5">
                          {loudnessReport.peakDb.toFixed(2)} dBFS
                        </div>
                      </div>
                      <div className="p-2 rounded bg-[#09090B] border border-[#2A2735]">
                        <div className="text-[10px] text-[#8B84A3]">RMS Avg</div>
                        <div className="text-[#C4B5FD] font-semibold mt-0.5">
                          {loudnessReport.rmsDb.toFixed(1)} dBFS
                        </div>
                      </div>
                      <div className="p-2 rounded bg-[#09090B] border border-[#2A2735]">
                        <div className="text-[10px] text-[#8B84A3]">Headroom</div>
                        <div className="text-white font-semibold mt-0.5">
                          {Math.max(0, -loudnessReport.peakDb).toFixed(2)} dB
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="text-[11px] text-[#8B84A3]">
                      Click Measure Mix to render your current master chain and inspect LUFS & peak headroom.
                    </div>
                  )}
                </div>
              </div>

              {/* Master Glue Compressor */}
              <div className="bg-[#111115] border border-[#2A2735] rounded-xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 text-xs font-semibold text-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={master.compressor.enabled}
                      onChange={(e) =>
                        onUpdateMaster((m) => ({
                          ...m,
                          compressor: { ...m.compressor, enabled: e.target.checked },
                        }))
                      }
                      className="accent-[#8B5CF6]"
                    />
                    <span>Master Bus Compressor</span>
                  </label>
                  <span className="font-mono text-[11px] text-[#C4B5FD]">
                    {master.compressor.ratio.toFixed(1)}:1
                  </span>
                </div>

                <label className="flex flex-col gap-1 text-xs text-[#A8A2B8]">
                  <div className="flex justify-between font-mono tabular-nums">
                    <span>Threshold</span>
                    <span className="text-white">{master.compressor.threshold} dB</span>
                  </div>
                  <input
                    type="range"
                    min={-40}
                    max={0}
                    step={0.5}
                    value={master.compressor.threshold}
                    onChange={(e) =>
                      onUpdateMaster((m) => ({
                        ...m,
                        compressor: { ...m.compressor, threshold: Number(e.target.value) },
                      }))
                    }
                    className="sf-slider w-full"
                  />
                </label>

                <label className="flex flex-col gap-1 text-xs text-[#A8A2B8]">
                  <div className="flex justify-between font-mono tabular-nums">
                    <span>Ratio</span>
                    <span className="text-white">{master.compressor.ratio.toFixed(1)}:1</span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={10}
                    step={0.1}
                    value={master.compressor.ratio}
                    onChange={(e) =>
                      onUpdateMaster((m) => ({
                        ...m,
                        compressor: { ...m.compressor, ratio: Number(e.target.value) },
                      }))
                    }
                    className="sf-slider w-full"
                  />
                </label>

                <label className="flex flex-col gap-1 text-xs text-[#A8A2B8]">
                  <div className="flex justify-between font-mono tabular-nums">
                    <span>Attack</span>
                    <span className="text-white">{Math.round(master.compressor.attack * 1000)} ms</span>
                  </div>
                  <input
                    type="range"
                    min={0.002}
                    max={0.1}
                    step={0.002}
                    value={master.compressor.attack}
                    onChange={(e) =>
                      onUpdateMaster((m) => ({
                        ...m,
                        compressor: { ...m.compressor, attack: Number(e.target.value) },
                      }))
                    }
                    className="sf-slider w-full"
                  />
                </label>

                <label className="flex flex-col gap-1 text-xs text-[#A8A2B8]">
                  <div className="flex justify-between font-mono tabular-nums">
                    <span>Release</span>
                    <span className="text-white">{Math.round(master.compressor.release * 1000)} ms</span>
                  </div>
                  <input
                    type="range"
                    min={0.04}
                    max={0.8}
                    step={0.02}
                    value={master.compressor.release}
                    onChange={(e) =>
                      onUpdateMaster((m) => ({
                        ...m,
                        compressor: { ...m.compressor, release: Number(e.target.value) },
                      }))
                    }
                    className="sf-slider w-full"
                  />
                </label>
              </div>

              {/* Brickwall Peak Limiter */}
              <div className="bg-[#111115] border border-[#2A2735] rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 text-xs font-semibold text-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={master.limiter.enabled}
                      onChange={(e) =>
                        onUpdateMaster((m) => ({
                          ...m,
                          limiter: { ...m.limiter, enabled: e.target.checked },
                        }))
                      }
                      className="accent-[#F472B6]"
                    />
                    <span>Brickwall Peak Limiter</span>
                  </label>
                  <span className="font-mono text-[11px] text-[#F472B6]">20:1</span>
                </div>

                <label className="flex flex-col gap-1.5 text-xs text-[#A8A2B8]">
                  <div className="flex justify-between font-mono tabular-nums">
                    <span>Output Ceiling</span>
                    <span className="text-white">{master.limiter.ceilingDb.toFixed(1)} dBFS</span>
                  </div>
                  <input
                    type="range"
                    min={-6}
                    max={0}
                    step={0.1}
                    value={master.limiter.ceilingDb}
                    onChange={(e) =>
                      onUpdateMaster((m) => ({
                        ...m,
                        limiter: { ...m.limiter, ceilingDb: Number(e.target.value) },
                      }))
                    }
                    className="sf-slider w-full"
                  />
                </label>

                <label className="flex flex-col gap-1.5 text-xs text-[#A8A2B8]">
                  <div className="flex justify-between font-mono tabular-nums">
                    <span>Release Time</span>
                    <span className="text-white">{Math.round(master.limiter.release * 1000)} ms</span>
                  </div>
                  <input
                    type="range"
                    min={0.02}
                    max={0.4}
                    step={0.01}
                    value={master.limiter.release}
                    onChange={(e) =>
                      onUpdateMaster((m) => ({
                        ...m,
                        limiter: { ...m.limiter, release: Number(e.target.value) },
                      }))
                    }
                    className="sf-slider w-full"
                  />
                </label>

                <p className="text-[11px] text-[#8B84A3] leading-relaxed">
                  Prevents digital clipping on final export bounces while keeping transient punch intact.
                </p>
              </div>
            </div>

            {/* Master 5-Band EQ */}
            <div className="bg-[#111115] border border-[#2A2735] rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-white">Master Linear-Phase Style 5-Band EQ</h2>
                <button
                  onClick={() => onUpdateMaster((m) => ({ ...m, eq: createDefaultEq() }))}
                  className="px-2.5 py-1 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-[11px] text-[#A8A2B8] hover:text-white flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  Flatten EQ
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                {master.eq.map((band) => (
                  <div
                    key={band.id}
                    className="bg-[#16161C] border border-[#2A2735] rounded-lg p-3 space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-white">{band.label}</span>
                      <input
                        type="checkbox"
                        checked={band.enabled}
                        onChange={(e) => updateMasterEq(band.id, { enabled: e.target.checked })}
                        className="accent-[#8B5CF6]"
                      />
                    </div>
                    <label className="flex flex-col gap-1 text-[11px] text-[#A8A2B8]">
                      <div className="flex justify-between font-mono tabular-nums">
                        <span>Gain</span>
                        <span className="text-[#F472B6]">
                          {band.gain > 0 ? `+${band.gain.toFixed(1)}` : band.gain.toFixed(1)} dB
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        step={0.5}
                        value={band.gain}
                        onChange={(e) => updateMasterEq(band.id, { gain: Number(e.target.value) })}
                        className="sf-slider w-full"
                      />
                    </label>
                    <div className="text-[10px] font-mono tabular-nums text-[#8B84A3]">
                      {band.frequency >= 1000 ? `${(band.frequency / 1000).toFixed(1)} kHz` : `${band.frequency} Hz`}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        {/* MODULE 15: EXPORT STUDIO */}
        {mode === 'export' && (
          <>
            <div className="border-b border-[#2A2735] pb-4">
              <h1 className="text-xl font-bold text-white">Export Studio</h1>
              <p className="text-xs text-[#A8A2B8] mt-1">
                Offline multitrack render through track FX, EQ, and Master Bus · Saved locally to{' '}
                <span className="font-mono text-[#C4B5FD]">SoundForgeProjects/{project.id}/exports/</span>
              </p>
            </div>

            <form
              onSubmit={handleExport}
              className="bg-[#111115] border border-[#2A2735] rounded-xl p-6 space-y-5"
            >
              {/* Format Selector */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-white">Output Audio Format</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {(
                    [
                      { id: 'wav', title: 'WAV (PCM / Float)', desc: 'Uncompressed studio master', available: true },
                      { id: 'mp3', title: 'MP3 (LAME)', desc: ffmpegReady ? 'FFmpeg encoder ready' : 'Requires FFmpeg', available: ffmpegReady },
                      { id: 'flac', title: 'FLAC (Lossless)', desc: ffmpegReady ? 'FFmpeg encoder ready' : 'Requires FFmpeg', available: ffmpegReady },
                      { id: 'ogg', title: 'OGG Vorbis', desc: ffmpegReady ? 'FFmpeg encoder ready' : 'Requires FFmpeg', available: ffmpegReady },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      disabled={!item.available}
                      onClick={() => setFormat(item.id)}
                      className={`p-3 rounded-lg border text-left transition-colors disabled:opacity-40 ${
                        format === item.id
                          ? 'bg-[#8B5CF6]/20 border-[#8B5CF6] text-white'
                          : 'bg-[#16161C] border-[#2A2735] text-[#C4BFD4] hover:border-[#4B4366]'
                      }`}
                    >
                      <div className="text-xs font-bold">{item.title}</div>
                      <div className="text-[11px] text-[#8B84A3] mt-0.5">{item.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Encoding Parameters */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <label className="flex flex-col gap-1.5 text-xs text-[#A8A2B8]">
                  <span>Sample Rate</span>
                  <select
                    value={sampleRate}
                    onChange={(e) => setSampleRate(Number(e.target.value))}
                    className="bg-[#09090B] border border-[#2A2735] rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#8B5CF6]"
                  >
                    <option value={44100}>44,100 Hz (CD Standard)</option>
                    <option value={48000}>48,000 Hz (Broadcast / Video)</option>
                    <option value={96000}>96,000 Hz (Hi-Res Master)</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1.5 text-xs text-[#A8A2B8]">
                  <span>{format === 'wav' ? 'Bit Depth' : 'Bitrate / Quality'}</span>
                  {format === 'wav' ? (
                    <select
                      value={bitDepth}
                      onChange={(e) => setBitDepth(Number(e.target.value) as 16 | 24 | 32)}
                      className="bg-[#09090B] border border-[#2A2735] rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#8B5CF6]"
                    >
                      <option value={16}>16-bit PCM</option>
                      <option value={24}>24-bit PCM</option>
                      <option value={32}>32-bit IEEE Float</option>
                    </select>
                  ) : format === 'flac' ? (
                    <div className="bg-[#09090B] border border-[#2A2735] rounded-lg px-3 py-2 text-xs font-mono text-[#A8A2B8]">
                      Lossless Compression
                    </div>
                  ) : (
                    <select
                      value={bitrate}
                      onChange={(e) => setBitrate(e.target.value)}
                      className="bg-[#09090B] border border-[#2A2735] rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#8B5CF6]"
                    >
                      <option value="128k">128 kbps</option>
                      <option value="192k">192 kbps</option>
                      <option value="256k">256 kbps</option>
                      <option value="320k">320 kbps (Studio Max)</option>
                    </select>
                  )}
                </label>

                <label className="flex flex-col gap-1.5 text-xs text-[#A8A2B8]">
                  <span>Channel Count</span>
                  <select
                    value={channels}
                    onChange={(e) => setChannels(Number(e.target.value) as 1 | 2)}
                    className="bg-[#09090B] border border-[#2A2735] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-[#8B5CF6]"
                  >
                    <option value={2}>Stereo (2 Channels)</option>
                    <option value={1}>Mono (1 Channel)</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1.5 text-xs text-[#A8A2B8]">
                  <span>Output Filename</span>
                  <div className="flex items-center bg-[#09090B] border border-[#2A2735] rounded-lg overflow-hidden focus-within:border-[#8B5CF6]">
                    <input
                      type="text"
                      value={fileName}
                      onChange={(e) => setFileName(e.target.value)}
                      className="flex-1 bg-transparent px-3 py-2 text-xs text-white focus:outline-none min-w-0"
                    />
                    <span className="px-2.5 text-xs font-mono text-[#C4B5FD]">.{format}</span>
                  </div>
                </label>
              </div>

              {exportStatus && (
                <div
                  className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
                    exportStatus.type === 'ok'
                      ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/50 text-[#E9D5FF]'
                      : 'bg-[#FB7185]/15 border-[#FB7185]/40 text-[#FDA4AF]'
                  }`}
                >
                  {exportStatus.type === 'ok' ? (
                    <CheckCircle2 className="w-4 h-4 text-[#C4B5FD] shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-[#FB7185] shrink-0" />
                  )}
                  <span>{exportStatus.text}</span>
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                <span className="text-xs text-[#8B84A3] font-mono tabular-nums">
                  Est. mixdown duration: {audioEngine.getProjectDuration(project).toFixed(2)} s
                </span>
                <button
                  type="submit"
                  disabled={exporting}
                  className="px-5 py-2.5 rounded-lg bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white flex items-center gap-2 disabled:opacity-40"
                >
                  <Download className="w-4 h-4" />
                  {exporting ? 'Rendering & Encoding...' : `Render & Export .${format.toUpperCase()}`}
                </button>
              </div>
            </form>

            {/* Local Project Exports History */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white">Local Exports ({exportsList.length})</h2>
                <span className="text-xs text-[#8B84A3] font-mono">
                  SoundForgeProjects/{project.id}/exports/
                </span>
              </div>

              <div className="bg-[#111115] border border-[#2A2735] rounded-xl divide-y divide-[#2A2735]">
                {exportsList.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[#8B84A3]">
                    No exported renders in this project folder yet.
                  </div>
                ) : (
                  exportsList.map((exp) => (
                    <div key={exp.fileName} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">{exp.fileName}</div>
                        <div className="text-[11px] text-[#8B84A3] font-mono tabular-nums">
                          {exp.format.toUpperCase()} · {(exp.sizeBytes / 1024).toFixed(1)} KB ·{' '}
                          {new Date(exp.createdAt).toLocaleString()}
                        </div>
                      </div>
                      <a
                        href={`/api/projects/${encodeURIComponent(project.id)}/exports/${encodeURIComponent(exp.fileName)}`}
                        download={exp.fileName}
                        className="px-3 py-1.5 rounded-md bg-[#1E1D26] hover:bg-[#8B5CF6] text-xs font-medium text-white flex items-center gap-1.5 shrink-0 transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download
                      </a>
                    </div>
                  ))
                )}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
};
