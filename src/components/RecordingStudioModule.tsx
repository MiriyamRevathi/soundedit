import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Mic, Square, Pause, Play, Save, PlusCircle, Trash2, AlertCircle } from 'lucide-react';
import type {
  AudioInputDeviceInfo,
  CountInConfig,
  InputMonitorConfig,
  MicPermissionState,
  MonitorLatencyHint,
  ProjectData,
  PunchRangeConfig,
} from '../types/daw';
import { audioEngine } from '../audio/audioEngine';
import { encodeAudioBufferToWav } from '../audio/wavEncoder';
import {
  InputMonitorController,
  buildAudioCaptureConstraints,
  calculateRecordingPreRollOffset,
  classifyMediaDeviceError,
  enumerateAudioInputDevices,
  negotiateRecordingFormat,
  queryMicPermissionState,
  resolveSelectedInputDeviceId,
  validatePunchRange,
} from '../audio/recordingEngine';

interface RecordingStudioModuleProps {
  project: ProjectData;
  onRecordingStateChange: (recording: boolean) => void;
  onSaveRecordingToProject: (
    fileName: string,
    wavBytes: ArrayBuffer,
    durationSec: number,
    targetTrackId: string | null,
    insertToTimeline: boolean
  ) => Promise<void>;
}

interface RecordedTake {
  id: string;
  name: string;
  blob: Blob;
  mimeType: string;
  durationSec: number;
  createdAt: string;
  audioBuffer: AudioBuffer | null;
  savedToProject: boolean;
}

export const RecordingStudioModule: React.FC<RecordingStudioModuleProps> = ({
  project,
  onRecordingStateChange,
  onSaveRecordingToProject,
}) => {
  const formatNegotiation = useMemo(() => negotiateRecordingFormat(), []);
  const supportedFormats = formatNegotiation.supportedFormats;

  const [selectedMime, setSelectedMime] = useState<string>(formatNegotiation.selectedMime);
  const [targetTrackId, setTargetTrackId] = useState<string>(
    project.tracks.find((t) => t.armed)?.id ?? project.tracks[0]?.id ?? ''
  );
  const [micReady, setMicReady] = useState(false);
  const [micPermission, setMicPermission] = useState<MicPermissionState>('prompt');
  const [audioInputs, setAudioInputs] = useState<AudioInputDeviceInfo[]>([]);
  const [selectedInputDeviceId, setSelectedInputDeviceId] = useState<string>('');
  const [micError, setMicError] = useState<string | null>(null);
  const [micHint, setMicHint] = useState<string | null>(null);
  const [monitorConfig, setMonitorConfig] = useState<InputMonitorConfig>(() => ({
    enabled: false,
    gain: 0.85,
    latencyHint: 'interactive',
    estimatedLatencyMs: 10,
  }));
  const [punchConfig, setPunchConfig] = useState<PunchRangeConfig>({
    enabled: false,
    punchInSec: 4,
    punchOutSec: 12,
    preRollSec: 2,
  });
  const [countInConfig, setCountInConfig] = useState<CountInConfig>({
    enabled: true,
    bars: 1,
    clickGain: 0.7,
    accentDownbeat: true,
  });
  const [recordState, setRecordState] = useState<'idle' | 'recording' | 'paused'>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [inputPeakDb, setInputPeakDb] = useState(-60);
  const [takes, setTakes] = useState<RecordedTake[]>([]);
  const [savingTakeId, setSavingTakeId] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const monitorControllerRef = useRef<InputMonitorController>(new InputMonitorController());
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const elapsedRef = useRef<number>(0);

  const stopMicStream = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (timerRef.current) clearInterval(timerRef.current);
    monitorControllerRef.current.detach();
    sourceRef.current?.disconnect();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    analyserRef.current = null;
    setMicReady(false);
  };

  useEffect(() => {
    return () => {
      stopMicStream();
      onRecordingStateChange(false);
    };
  }, []);

  useEffect(() => {
    let active = true;
    void queryMicPermissionState().then((state) => {
      if (active) setMicPermission(state);
    });
    void enumerateAudioInputDevices().then((devices) => {
      if (!active) return;
      setAudioInputs(devices);
      setSelectedInputDeviceId((prev) => resolveSelectedInputDeviceId(devices, prev));
    });
    return () => {
      active = false;
    };
  }, []);

  const enableMicrophone = async (overrideDeviceId?: string): Promise<MediaStream | null> => {
    setMicError(null);
    setMicHint(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicPermission('unavailable');
      setMicError('Browser microphone capture API (MediaDevices) is unavailable in this context.');
      return null;
    }
    try {
      const targetDeviceId = overrideDeviceId ?? selectedInputDeviceId;
      const stream = await navigator.mediaDevices.getUserMedia(
        buildAudioCaptureConstraints(targetDeviceId)
      );
      streamRef.current = stream;
      setMicPermission('granted');
      const devices = await enumerateAudioInputDevices();
      setAudioInputs(devices);
      setSelectedInputDeviceId((prev) => resolveSelectedInputDeviceId(devices, targetDeviceId || prev));
      const [audioTrack] = stream.getAudioTracks();
      if (audioTrack) {
        audioTrack.onended = () => {
          setMicPermission('device-lost');
          setMicReady(false);
          setMicError('Microphone stream ended unexpectedly.');
          setMicHint('Reconnect the input device and re-enable the microphone.');
        };
      }
      const ctx = audioEngine.ensureContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      const nextMonitorConfig = monitorControllerRef.current.attach(ctx, source);
      setMonitorConfig(nextMonitorConfig);
      sourceRef.current = source;
      analyserRef.current = analyser;
      setMicReady(true);
      startVisualizerLoop();
      return stream;
    } catch (err) {
      const classified = classifyMediaDeviceError(err);
      setMicPermission(classified.permission);
      setMicError(classified.message);
      setMicHint(classified.recoveryHint);
      return null;
    }
  };

  const startVisualizerLoop = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    const buf = new Float32Array(1024);
    const draw = () => {
      const canvas = canvasRef.current;
      const analyser = analyserRef.current;
      if (canvas && analyser) {
        const w = canvas.clientWidth || 640;
        const h = canvas.clientHeight || 160;
        const dpr = window.devicePixelRatio || 1;
        if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
          canvas.width = w * dpr;
          canvas.height = h * dpr;
        }
        const c = canvas.getContext('2d');
        if (c) {
          c.setTransform(dpr, 0, 0, dpr, 0, 0);
          c.fillStyle = '#09090B';
          c.fillRect(0, 0, w, h);

          // Subtle center grid line
          c.strokeStyle = '#252232';
          c.beginPath();
          c.moveTo(0, h / 2);
          c.lineTo(w, h / 2);
          c.stroke();

          analyser.getFloatTimeDomainData(buf);
          let peak = 0;
          for (let i = 0; i < buf.length; i++) {
            const a = Math.abs(buf[i]);
            if (a > peak) peak = a;
          }
          setInputPeakDb(peak > 1e-5 ? Math.max(-60, 20 * Math.log10(peak)) : -60);

          c.strokeStyle = '#F472B6';
          c.lineWidth = 2;
          c.beginPath();
          for (let i = 0; i < buf.length; i++) {
            const x = (i / (buf.length - 1)) * w;
            const y = h / 2 - buf[i] * (h * 0.42);
            if (i === 0) c.moveTo(x, y);
            else c.lineTo(x, y);
          }
          c.stroke();
        }
      }
      rafRef.current = requestAnimationFrame(draw);
    };
    rafRef.current = requestAnimationFrame(draw);
  };

  const handleStartRecording = async () => {
    setMicError(null);
    let stream = streamRef.current;
    if (!stream) {
      stream = await enableMicrophone();
    }
    if (!stream) return;

    chunksRef.current = [];
    try {
      const options: MediaRecorderOptions = selectedMime ? { mimeType: selectedMime } : {};
      const recorder = new MediaRecorder(stream, options);
      recorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        const mime = recorder.mimeType || selectedMime || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: mime });
        let decoded: AudioBuffer | null = null;
        try {
          const ctx = audioEngine.ensureContext();
          const arr = await blob.arrayBuffer();
          decoded = await ctx.decodeAudioData(arr.slice(0));
        } catch {
          // Some browsers need fallback duration from timer
        }
        const take: RecordedTake = {
          id: `take-${Date.now()}`,
          name: `Vocal Take ${takes.length + 1}`,
          blob,
          mimeType: mime,
          durationSec: decoded?.duration ?? Math.max(0.2, elapsedRef.current),
          createdAt: new Date().toLocaleTimeString(),
          audioBuffer: decoded,
          savedToProject: false,
        };
        setTakes((prev) => [take, ...prev]);
        setRecordState('idle');
        onRecordingStateChange(false);
      };

      elapsedRef.current = 0;
      setElapsedSec(0);
      recorder.start(150);
      setRecordState('recording');
      onRecordingStateChange(true);

      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = window.setInterval(() => {
        if (recorderRef.current?.state === 'recording') {
          elapsedRef.current += 0.1;
          setElapsedSec(Number(elapsedRef.current.toFixed(1)));
        }
      }, 100);
    } catch (err) {
      setMicError(`Could not start MediaRecorder: ${(err as Error).message}`);
    }
  };

  const handlePauseResume = () => {
    const rec = recorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording' && typeof rec.pause === 'function') {
      rec.pause();
      setRecordState('paused');
    } else if (rec.state === 'paused' && typeof rec.resume === 'function') {
      rec.resume();
      setRecordState('recording');
    }
  };

  const handleStopRecording = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  };

  const handlePreviewTake = (take: RecordedTake) => {
    if (take.audioBuffer) {
      audioEngine.playBufferPreview(take.audioBuffer);
    } else {
      const url = URL.createObjectURL(take.blob);
      const audio = new Audio(url);
      void audio.play();
      audio.onended = () => URL.revokeObjectURL(url);
    }
  };

  const handleCommitTake = async (take: RecordedTake, insertToTimeline: boolean) => {
    setSavingTakeId(take.id);
    try {
      let wavBytes: ArrayBuffer;
      let dur = take.durationSec;
      let buffer = take.audioBuffer;
      if (!buffer) {
        const ctx = audioEngine.ensureContext();
        buffer = await ctx.decodeAudioData((await take.blob.arrayBuffer()).slice(0));
        dur = buffer.duration;
      }
      wavBytes = encodeAudioBufferToWav(buffer, { bitDepth: 16, channels: buffer.numberOfChannels >= 2 ? 2 : 1 });
      const safeName = `${take.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now()}.wav`;
      await onSaveRecordingToProject(safeName, wavBytes, dur, targetTrackId || null, insertToTimeline);
      setTakes((prev) =>
        prev.map((t) => (t.id === take.id ? { ...t, savedToProject: true } : t))
      );
    } catch (err) {
      setMicError(`Failed to save recording: ${(err as Error).message}`);
    } finally {
      setSavingTakeId(null);
    }
  };

  const meterPercent = Math.max(0, Math.min(100, ((inputPeakDb + 60) / 60) * 100));

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-[#09090B]">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#2A2735] pb-4">
          <div>
            <h1 className="text-xl font-bold text-white">Audio Recording Studio</h1>
            <p className="text-xs text-[#A8A2B8] mt-1">
              Live browser microphone capture · Converts takes to 16-bit PCM WAV inside <span className="font-mono text-[#C4B5FD]">{project.id}/audio/</span>
            </p>
          </div>
          {!micReady ? (
            <button
              onClick={() => void enableMicrophone()}
              className="px-4 py-2 rounded-lg bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white flex items-center gap-2 whitespace-nowrap"
            >
              <Mic className="w-4 h-4" />
              Enable Microphone Input
            </button>
          ) : (
            <button
              onClick={stopMicStream}
              className="px-3.5 py-2 rounded-lg bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#A8A2B8] whitespace-nowrap"
            >
              Release Microphone
            </button>
          )}
        </div>

        {micError && (
          <div className="p-3.5 rounded-lg bg-[#FB7185]/15 border border-[#FB7185]/40 text-xs text-[#FDA4AF] flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold uppercase tracking-wider text-[10px] text-[#FDA4AF]/90">
                Mic State: {micPermission}
              </div>
              <div>{micError}</div>
              {micHint && <div className="text-[#FECDD3]/80">{micHint}</div>}
            </div>
          </div>
        )}

        {/* Live Input Scope & Transport Deck */}
        <div className="bg-[#111115] border border-[#2A2735] rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              {recordState === 'idle' ? (
                <button
                  onClick={() => void handleStartRecording()}
                  className="px-4 py-2.5 rounded-lg bg-[#F472B6] hover:bg-[#EC4899] text-[#09090B] text-xs font-bold flex items-center gap-2 transition-colors"
                >
                  <Mic className="w-4 h-4" />
                  Start Recording
                </button>
              ) : (
                <>
                  <button
                    onClick={handlePauseResume}
                    className="px-3.5 py-2.5 rounded-lg bg-[#1E1D26] hover:bg-[#2A2738] border border-[#2A2735] text-xs font-semibold text-white flex items-center gap-1.5"
                  >
                    {recordState === 'paused' ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                    {recordState === 'paused' ? 'Resume' : 'Pause'}
                  </button>
                  <button
                    onClick={handleStopRecording}
                    className="px-4 py-2.5 rounded-lg bg-[#FB7185] hover:bg-[#F43F5E] text-[#09090B] text-xs font-bold flex items-center gap-1.5"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                    Stop Take
                  </button>
                </>
              )}

              <div className="font-mono tabular-nums text-lg font-semibold text-white ml-2">
                {String(Math.floor(elapsedSec / 60)).padStart(2, '0')}:
                {String(Math.floor(elapsedSec % 60)).padStart(2, '0')}.
                {Math.floor((elapsedSec % 1) * 10)}
              </div>
              {recordState === 'recording' && (
                <span className="text-xs font-semibold text-[#FB7185]">Recording live</span>
              )}
              {recordState === 'paused' && (
                <span className="text-xs font-semibold text-[#C4B5FD]">Paused</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="text-xs text-[#A8A2B8] flex items-center gap-2">
                <span>Input Device</span>
                <select
                  value={selectedInputDeviceId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedInputDeviceId(nextId);
                    if (micReady && recordState === 'idle') {
                      void enableMicrophone(nextId);
                    }
                  }}
                  disabled={recordState !== 'idle'}
                  className="bg-[#09090B] border border-[#2A2735] rounded-md px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-[#8B5CF6] max-w-[180px]"
                >
                  {audioInputs.length === 0 ? (
                    <option value="">Default Input</option>
                  ) : (
                    audioInputs.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))
                  )}
                </select>
              </label>

              <label className="text-xs text-[#A8A2B8] flex items-center gap-2">
                <span>Capture Format</span>
                <select
                  value={selectedMime}
                  onChange={(e) => setSelectedMime(e.target.value)}
                  disabled={recordState !== 'idle'}
                  className="bg-[#09090B] border border-[#2A2735] rounded-md px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-[#8B5CF6]"
                >
                  {supportedFormats.length === 0 ? (
                    <option value="">Browser Default</option>
                  ) : (
                    supportedFormats.map((f) => (
                      <option key={f.mime} value={f.mime}>
                        {f.label}
                      </option>
                    ))
                  )}
                </select>
              </label>

              <label className="text-xs text-[#A8A2B8] flex items-center gap-2">
                <span>Input Monitor</span>
                <button
                  type="button"
                  onClick={() => {
                    const updated = monitorControllerRef.current.update({
                      enabled: !monitorConfig.enabled,
                    });
                    setMonitorConfig(updated);
                  }}
                  className={`px-2 py-1 rounded text-[11px] font-semibold border transition-colors ${
                    monitorConfig.enabled
                      ? 'bg-[#8B5CF6]/20 border-[#8B5CF6] text-white'
                      : 'bg-[#09090B] border-[#2A2735] text-[#A8A2B8]'
                  }`}
                >
                  {monitorConfig.enabled ? `On (~${monitorConfig.estimatedLatencyMs}ms)` : 'Muted'}
                </button>
                <select
                  value={monitorConfig.latencyHint}
                  onChange={(e) => {
                    const updated = monitorControllerRef.current.update({
                      latencyHint: e.target.value as MonitorLatencyHint,
                    });
                    setMonitorConfig(updated);
                  }}
                  className="bg-[#09090B] border border-[#2A2735] rounded-md px-2 py-1 text-[11px] text-white focus:outline-none focus:border-[#8B5CF6]"
                >
                  <option value="interactive">Low Latency</option>
                  <option value="balanced">Balanced</option>
                  <option value="playback">Playback</option>
                </select>
              </label>

              <label className="text-xs text-[#A8A2B8] flex items-center gap-2">
                <span>Destination Track</span>
                <select
                  value={targetTrackId}
                  onChange={(e) => setTargetTrackId(e.target.value)}
                  className="bg-[#09090B] border border-[#2A2735] rounded-md px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-[#8B5CF6]"
                >
                  {project.tracks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex items-center gap-1.5 text-xs text-[#A8A2B8]">
                <button
                  type="button"
                  onClick={() =>
                    setPunchConfig((prev) =>
                      validatePunchRange({ ...prev, enabled: !prev.enabled }).normalized
                    )
                  }
                  className={`px-2 py-1 rounded text-[11px] font-semibold border transition-colors ${
                    punchConfig.enabled
                      ? 'bg-[#F472B6]/20 border-[#F472B6] text-white'
                      : 'bg-[#09090B] border-[#2A2735] text-[#A8A2B8]'
                  }`}
                >
                  {punchConfig.enabled
                    ? `Punch ${punchConfig.punchInSec}s–${punchConfig.punchOutSec}s`
                    : 'Punch Off'}
                </button>
                <select
                  aria-label="Count-in bars"
                  value={countInConfig.enabled ? countInConfig.bars : 0}
                  onChange={(e) => {
                    const bars = Number(e.target.value) as 0 | 1 | 2 | 4;
                    setCountInConfig((prev) => ({
                      ...prev,
                      enabled: bars > 0,
                      bars,
                    }));
                  }}
                  className="bg-[#09090B] border border-[#2A2735] rounded-md px-2 py-1 text-[11px] text-white focus:outline-none focus:border-[#8B5CF6]"
                >
                  <option value={0}>Count-in Off</option>
                  <option value={1}>
                    Count-in 1 Bar ({calculateRecordingPreRollOffset(project.bpm, project.timeSignature, 1).toFixed(1)}s)
                  </option>
                  <option value={2}>Count-in 2 Bars</option>
                  <option value={4}>Count-in 4 Bars</option>
                </select>
              </div>
            </div>
          </div>

          {/* Live Oscilloscope Canvas */}
          <div className="rounded-lg border border-[#2A2735] overflow-hidden bg-[#09090B]">
            <canvas ref={canvasRef} className="w-full h-40 block" />
          </div>

          {/* Input Peak Meter */}
          <div className="flex items-center gap-3">
            <span className="text-[11px] text-[#A8A2B8] w-20">Input Level</span>
            <div className="flex-1 h-2.5 bg-[#09090B] rounded-full overflow-hidden border border-[#2A2735]">
              <div
                style={{ width: `${meterPercent}%` }}
                className="h-full bg-gradient-to-r from-[#8B5CF6] via-[#C4B5FD] to-[#F472B6] transition-[width] duration-75"
              />
            </div>
            <span className="font-mono tabular-nums text-xs text-[#F8F7FA] w-16 text-right">
              {inputPeakDb <= -59 ? '-∞' : `${inputPeakDb.toFixed(1)} dB`}
            </span>
            {inputPeakDb >= -1.0 ? (
              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-[#FB7185]/20 border border-[#FB7185]/50 text-[#FDA4AF]">
                CLIP
              </span>
            ) : inputPeakDb >= -4.0 ? (
              <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/40 text-amber-200">
                HOT
              </span>
            ) : (
              <span className="text-[10px] font-medium uppercase px-2 py-0.5 rounded bg-[#1E1D26] text-[#A8A2B8]">
                OK
              </span>
            )}
          </div>
        </div>

        {/* Recorded Takes List */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Session Takes ({takes.length})</h2>
            <span className="text-xs text-[#8B84A3]">Preview and commit takes directly to your timeline</span>
          </div>

          {takes.length === 0 ? (
            <div className="bg-[#111115] border border-[#2A2735] rounded-xl p-8 text-center text-xs text-[#8B84A3]">
              No recordings captured in this session yet. Click Start Recording to capture microphone audio.
            </div>
          ) : (
            <div className="bg-[#111115] border border-[#2A2735] rounded-xl divide-y divide-[#2A2735]">
              {takes.map((take) => (
                <div key={take.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <input
                      type="text"
                      value={take.name}
                      onChange={(e) =>
                        setTakes((prev) =>
                          prev.map((t) => (t.id === take.id ? { ...t, name: e.target.value } : t))
                        )
                      }
                      className="bg-transparent text-sm font-semibold text-white focus:outline-none focus:bg-[#09090B] focus:px-1.5 rounded"
                    />
                    <div className="text-xs text-[#8B84A3] font-mono tabular-nums mt-0.5">
                      {take.durationSec.toFixed(2)}s · {(take.blob.size / 1024).toFixed(1)} KB · {take.createdAt}
                      {take.savedToProject && ' · Saved to project/audio/'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => handlePreviewTake(take)}
                      className="px-3 py-1.5 rounded-md bg-[#1E1D26] hover:bg-[#2A2738] text-xs font-medium text-white flex items-center gap-1.5"
                    >
                      <Play className="w-3.5 h-3.5 fill-current text-[#C4B5FD]" />
                      Preview
                    </button>
                    <button
                      onClick={() => void handleCommitTake(take, false)}
                      disabled={savingTakeId === take.id}
                      className="px-3 py-1.5 rounded-md bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs font-medium text-[#C4B5FD] flex items-center gap-1.5"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Save WAV
                    </button>
                    <button
                      onClick={() => void handleCommitTake(take, true)}
                      disabled={savingTakeId === take.id}
                      className="px-3 py-1.5 rounded-md bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white flex items-center gap-1.5"
                    >
                      <PlusCircle className="w-3.5 h-3.5" />
                      Insert to Track
                    </button>
                    <button
                      onClick={() => setTakes((prev) => prev.filter((t) => t.id !== take.id))}
                      className="p-1.5 rounded-md hover:bg-[#FB7185]/20 text-[#8B84A3] hover:text-[#FB7185]"
                      title="Discard take"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
