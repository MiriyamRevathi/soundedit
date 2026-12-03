import React, { useEffect, useRef, useState } from 'react';
import { Play, Square, PlusCircle, Trash2, Sparkles } from 'lucide-react';
import type { MidiNote, ProjectData, SynthSettings } from '../types/daw';
import { audioEngine } from '../audio/audioEngine';
import { midiNoteToName, synthEngine } from '../audio/synthEngine';
import { encodeAudioBufferToWav } from '../audio/wavEncoder';

interface SynthMidiModuleProps {
  project: ProjectData;
  onUpdateSynth: (patch: Partial<SynthSettings>) => void;
  onUpdateMidiNotes: (notes: MidiNote[]) => void;
  onBounceAudioToProject: (
    fileName: string,
    clipName: string,
    wavBytes: ArrayBuffer,
    durationSec: number
  ) => Promise<void>;
}

const KEYBOARD_MAP: Record<string, number> = {
  a: 60,
  w: 61,
  s: 62,
  e: 63,
  d: 64,
  f: 65,
  t: 66,
  g: 67,
  y: 68,
  h: 69,
  u: 70,
  j: 71,
  k: 72,
  o: 73,
  l: 74,
};

const PIANO_ROLL_PITCHES = Array.from({ length: 25 }, (_, i) => 72 - i); // C5 down to C3
const TOTAL_BEATS = 8;
const SUBDIVISIONS = 2; // 8th-note columns => 16 columns
const TOTAL_COLS = TOTAL_BEATS * SUBDIVISIONS;

function isBlackKey(midi: number): boolean {
  return [1, 3, 6, 8, 10].includes(midi % 12);
}

export const SynthMidiModule: React.FC<SynthMidiModuleProps> = ({
  project,
  onUpdateSynth,
  onUpdateMidiNotes,
  onBounceAudioToProject,
}) => {
  const synth = project.synth;
  const notes = project.midiNotes;

  const [activeKeys, setActiveKeys] = useState<Set<number>>(new Set());
  const [noteDuration, setNoteDuration] = useState<number>(1.0);
  const [noteVelocity, setNoteVelocity] = useState<number>(0.85);
  const [isPlayingSeq, setIsPlayingSeq] = useState(false);
  const [playBeat, setPlayBeat] = useState<number>(0);
  const [bouncing, setBouncing] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const seqTimerRef = useRef<number | null>(null);
  const synthRef = useRef(synth);
  synthRef.current = synth;

  const triggerNoteDown = (midi: number) => {
    const ctx = audioEngine.ensureContext();
    synthEngine.noteOn(ctx, audioEngine.getMasterInput(), midi, synthRef.current, noteVelocity);
    setActiveKeys((prev) => new Set(prev).add(midi));
  };

  const triggerNoteUp = (midi: number) => {
    const ctx = audioEngine.ensureContext();
    synthEngine.noteOff(ctx, midi, synthRef.current.release);
    setActiveKeys((prev) => {
      const next = new Set(prev);
      next.delete(midi);
      return next;
    });
  };

  // Computer keyboard playable synth
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const pitch = KEYBOARD_MAP[e.key.toLowerCase()];
      if (pitch !== undefined) {
        triggerNoteDown(pitch);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const pitch = KEYBOARD_MAP[e.key.toLowerCase()];
      if (pitch !== undefined) {
        triggerNoteUp(pitch);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [noteVelocity]);

  useEffect(() => {
    return () => {
      if (seqTimerRef.current) clearInterval(seqTimerRef.current);
    };
  }, []);

  const stopMidiPlayback = () => {
    if (seqTimerRef.current) {
      clearInterval(seqTimerRef.current);
      seqTimerRef.current = null;
    }
    setIsPlayingSeq(false);
    setPlayBeat(0);
  };

  const playMidiSequence = () => {
    stopMidiPlayback();
    const ctx = audioEngine.ensureContext();
    const secPerBeat = 60 / Math.max(40, project.bpm);
    const startAt = ctx.currentTime + 0.04;

    for (const n of notes) {
      const t = startAt + n.startBeat * secPerBeat;
      const dur = Math.max(0.06, n.durationBeats * secPerBeat);
      synthEngine.triggerVoice(ctx, audioEngine.getMasterInput(), n.pitch, synth, t, dur, n.velocity);
    }

    setIsPlayingSeq(true);
    seqTimerRef.current = window.setInterval(() => {
      const elapsedBeats = (ctx.currentTime - startAt) / secPerBeat;
      if (elapsedBeats >= TOTAL_BEATS) {
        stopMidiPlayback();
      } else {
        setPlayBeat(Math.max(0, elapsedBeats));
      }
    }, 30);
  };

  const togglePianoRollCell = (pitch: number, colIdx: number) => {
    const startBeat = colIdx / SUBDIVISIONS;
    const existing = notes.find(
      (n) => n.pitch === pitch && startBeat >= n.startBeat && startBeat < n.startBeat + n.durationBeats
    );
    if (existing) {
      onUpdateMidiNotes(notes.filter((n) => n.id !== existing.id));
    } else {
      const ctx = audioEngine.ensureContext();
      synthEngine.triggerVoice(
        ctx,
        audioEngine.getMasterInput(),
        pitch,
        synth,
        ctx.currentTime,
        0.22,
        noteVelocity
      );
      const nextNote: MidiNote = {
        id: `midi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        pitch,
        startBeat,
        durationBeats: Math.min(noteDuration, TOTAL_BEATS - startBeat),
        velocity: noteVelocity,
      };
      onUpdateMidiNotes([...notes, nextNote]);
    }
  };

  const loadChordProgression = () => {
    const preset: MidiNote[] = [
      { id: 'c1', pitch: 57, startBeat: 0, durationBeats: 2, velocity: 0.8 },
      { id: 'c2', pitch: 60, startBeat: 0, durationBeats: 2, velocity: 0.78 },
      { id: 'c3', pitch: 64, startBeat: 0, durationBeats: 2, velocity: 0.84 },
      { id: 'c4', pitch: 53, startBeat: 2, durationBeats: 2, velocity: 0.82 },
      { id: 'c5', pitch: 57, startBeat: 2, durationBeats: 2, velocity: 0.78 },
      { id: 'c6', pitch: 60, startBeat: 2, durationBeats: 2, velocity: 0.82 },
      { id: 'c7', pitch: 60, startBeat: 4, durationBeats: 2, velocity: 0.84 },
      { id: 'c8', pitch: 64, startBeat: 4, durationBeats: 2, velocity: 0.8 },
      { id: 'c9', pitch: 67, startBeat: 4, durationBeats: 2, velocity: 0.88 },
      { id: 'c10', pitch: 55, startBeat: 6, durationBeats: 2, velocity: 0.82 },
      { id: 'c11', pitch: 59, startBeat: 6, durationBeats: 2, velocity: 0.78 },
      { id: 'c12', pitch: 62, startBeat: 6, durationBeats: 2, velocity: 0.85 },
    ];
    onUpdateMidiNotes(preset);
  };

  const handleBounceToTimeline = async () => {
    if (notes.length === 0) return;
    setBouncing(true);
    setStatusMsg('');
    try {
      const buf = await synthEngine.renderMidiToBuffer(notes, synth, project.bpm, project.sampleRate || 44100);
      const wav = encodeAudioBufferToWav(buf, { bitDepth: 16, channels: 2 });
      const fileName = `synth_midi_${Date.now()}.wav`;
      await onBounceAudioToProject(fileName, `Synth MIDI (${synth.waveform})`, wav, buf.duration);
      setStatusMsg(`Bounced MIDI synth render (${buf.duration.toFixed(2)}s) onto Timeline`);
    } catch (err) {
      setStatusMsg(`Bounce failed: ${(err as Error).message}`);
    } finally {
      setBouncing(false);
    }
  };

  const playableKeys = Array.from({ length: 25 }, (_, i) => 48 + i); // C3..C5

  return (
    <div className="flex-1 flex flex-col overflow-y-auto bg-[#09090B] p-5 gap-5">
      {/* Module 9: Polyphonic Synthesizer Rack */}
      <section className="bg-[#111115] border border-[#2A2735] rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-sm font-bold text-white">Virtual Synthesizer & MIDI Studio</h1>
            <p className="text-xs text-[#8B84A3]">
              Dual-oscillator Web Audio polyphonic synth · Play via mouse or keys <span className="font-mono text-[#C4B5FD]">A–L</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {(['sine', 'triangle', 'sawtooth', 'square'] as OscillatorType[]).map((wf) => (
              <button
                key={wf}
                onClick={() => onUpdateSynth({ waveform: wf })}
                className={`px-2.5 py-1 rounded text-xs font-medium capitalize transition-colors ${
                  synth.waveform === wf
                    ? 'bg-[#8B5CF6] text-white'
                    : 'bg-[#16161C] text-[#A8A2B8] hover:text-white border border-[#2A2735]'
                }`}
              >
                {wf}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
          <label className="bg-[#16161C] border border-[#2A2735] rounded-lg p-2.5 flex flex-col gap-1.5 text-[11px] text-[#A8A2B8]">
            <div className="flex justify-between font-mono tabular-nums">
              <span>Cutoff</span>
              <span className="text-[#C4B5FD]">{Math.round(synth.cutoff)} Hz</span>
            </div>
            <input
              type="range"
              min={120}
              max={14000}
              step={20}
              value={synth.cutoff}
              onChange={(e) => onUpdateSynth({ cutoff: Number(e.target.value) })}
              className="sf-slider w-full"
            />
          </label>

          <label className="bg-[#16161C] border border-[#2A2735] rounded-lg p-2.5 flex flex-col gap-1.5 text-[11px] text-[#A8A2B8]">
            <div className="flex justify-between font-mono tabular-nums">
              <span>Resonance</span>
              <span className="text-[#F472B6]">{synth.resonance.toFixed(1)}</span>
            </div>
            <input
              type="range"
              min={0.5}
              max={15}
              step={0.1}
              value={synth.resonance}
              onChange={(e) => onUpdateSynth({ resonance: Number(e.target.value) })}
              className="sf-slider w-full"
            />
          </label>

          <label className="bg-[#16161C] border border-[#2A2735] rounded-lg p-2.5 flex flex-col gap-1.5 text-[11px] text-[#A8A2B8]">
            <div className="flex justify-between font-mono tabular-nums">
              <span>Detune</span>
              <span className="text-white">{synth.detune} ct</span>
            </div>
            <input
              type="range"
              min={0}
              max={40}
              step={1}
              value={synth.detune}
              onChange={(e) => onUpdateSynth({ detune: Number(e.target.value) })}
              className="sf-slider w-full"
            />
          </label>

          <label className="bg-[#16161C] border border-[#2A2735] rounded-lg p-2.5 flex flex-col gap-1.5 text-[11px] text-[#A8A2B8]">
            <div className="flex justify-between font-mono tabular-nums">
              <span>Sub Osc</span>
              <span className="text-white">{Math.round(synth.subMix * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={synth.subMix}
              onChange={(e) => onUpdateSynth({ subMix: Number(e.target.value) })}
              className="sf-slider w-full"
            />
          </label>

          <label className="bg-[#16161C] border border-[#2A2735] rounded-lg p-2.5 flex flex-col gap-1.5 text-[11px] text-[#A8A2B8]">
            <div className="flex justify-between font-mono tabular-nums">
              <span>Octave</span>
              <span className="text-[#C4B5FD]">{synth.octave > 0 ? `+${synth.octave}` : synth.octave}</span>
            </div>
            <input
              type="range"
              min={-2}
              max={2}
              step={1}
              value={synth.octave}
              onChange={(e) => onUpdateSynth({ octave: Number(e.target.value) })}
              className="sf-slider w-full"
            />
          </label>

          <label className="bg-[#16161C] border border-[#2A2735] rounded-lg p-2.5 flex flex-col gap-1.5 text-[11px] text-[#A8A2B8]">
            <div className="flex justify-between font-mono tabular-nums">
              <span>Output</span>
              <span className="text-white">{Math.round(synth.gain * 100)}%</span>
            </div>
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={synth.gain}
              onChange={(e) => onUpdateSynth({ gain: Number(e.target.value) })}
              className="sf-slider w-full"
            />
          </label>
        </div>

        {/* ADSR Envelope Row */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {(
            [
              ['Attack', 'attack', 0.005, 1.5, 0.005, 's'],
              ['Decay', 'decay', 0.02, 2.0, 0.02, 's'],
              ['Sustain', 'sustain', 0.05, 1.0, 0.02, ''],
              ['Release', 'release', 0.04, 2.5, 0.02, 's'],
            ] as const
          ).map(([label, key, min, max, step, unit]) => (
            <label
              key={key}
              className="bg-[#16161C] border border-[#2A2735] rounded-lg p-2.5 flex flex-col gap-1.5 text-[11px] text-[#A8A2B8]"
            >
              <div className="flex justify-between font-mono tabular-nums">
                <span>{label}</span>
                <span className="text-[#F472B6]">
                  {synth[key].toFixed(2)}
                  {unit}
                </span>
              </div>
              <input
                type="range"
                min={min}
                max={max}
                step={step}
                value={synth[key]}
                onChange={(e) => onUpdateSynth({ [key]: Number(e.target.value) })}
                className="sf-slider w-full"
              />
            </label>
          ))}
        </div>

        {/* Interactive Playable Keyboard */}
        <div className="flex gap-1 overflow-x-auto pb-1">
          {playableKeys.map((midi) => {
            const black = isBlackKey(midi);
            const active = activeKeys.has(midi);
            return (
              <button
                key={midi}
                onMouseDown={() => triggerNoteDown(midi)}
                onMouseUp={() => triggerNoteUp(midi)}
                onMouseLeave={() => {
                  if (active) triggerNoteUp(midi);
                }}
                className={`h-16 min-w-[30px] flex-1 rounded-b-md border flex flex-col justify-end items-center pb-1.5 text-[10px] font-mono select-none transition-colors ${
                  active
                    ? 'bg-[#F472B6] border-[#F472B6] text-[#09090B] font-bold'
                    : black
                    ? 'bg-[#171620] border-[#2A2735] text-[#8B84A3] hover:bg-[#272436]'
                    : 'bg-[#262333] border-[#38334D] text-[#E9E4F5] hover:bg-[#342F47]'
                }`}
              >
                {midiNoteToName(midi)}
              </button>
            );
          })}
        </div>
      </section>

      {/* Module 10: Piano-Roll MIDI Editor */}
      <section className="bg-[#111115] border border-[#2A2735] rounded-xl p-4 space-y-3 flex-1 flex flex-col min-h-[380px]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-bold text-white">MIDI Piano Roll</h2>
            <span className="text-xs font-mono tabular-nums text-[#8B84A3]">
              {notes.length} notes · {project.bpm} BPM
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={isPlayingSeq ? stopMidiPlayback : playMidiSequence}
              className="px-3 py-1.5 rounded-md bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white flex items-center gap-1.5"
            >
              {isPlayingSeq ? <Square className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
              {isPlayingSeq ? 'Stop MIDI' : 'Play MIDI'}
            </button>

            <label className="flex items-center gap-1.5 text-xs text-[#A8A2B8]">
              <span>Len</span>
              <select
                value={noteDuration}
                onChange={(e) => setNoteDuration(Number(e.target.value))}
                className="bg-[#09090B] border border-[#2A2735] rounded px-2 py-1 text-xs text-white"
              >
                <option value={0.5}>1/8 Beat</option>
                <option value={1}>1 Beat</option>
                <option value={1.5}>1.5 Beats</option>
                <option value={2}>2 Beats</option>
              </select>
            </label>

            <label className="flex items-center gap-1.5 text-xs text-[#A8A2B8]">
              <span>Vel</span>
              <input
                type="range"
                min={0.2}
                max={1}
                step={0.05}
                value={noteVelocity}
                onChange={(e) => setNoteVelocity(Number(e.target.value))}
                className="sf-slider w-16"
              />
              <span className="font-mono tabular-nums text-[11px] text-white w-8">
                {Math.round(noteVelocity * 100)}
              </span>
            </label>

            <button
              onClick={loadChordProgression}
              className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-xs text-[#C4B5FD] flex items-center gap-1"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Am9 Chords
            </button>

            <button
              onClick={() => onUpdateMidiNotes([])}
              className="px-2.5 py-1.5 rounded bg-[#16161C] hover:bg-[#FB7185]/20 border border-[#2A2735] text-xs text-[#A8A2B8] hover:text-[#FB7185] flex items-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear
            </button>

            <button
              disabled={notes.length === 0 || bouncing}
              onClick={() => void handleBounceToTimeline()}
              className="px-3 py-1.5 rounded-md bg-[#F472B6] hover:bg-[#EC4899] text-[#09090B] text-xs font-bold flex items-center gap-1.5 disabled:opacity-40"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              {bouncing ? 'Bouncing...' : 'Bounce to Track'}
            </button>
          </div>
        </div>

        {statusMsg && <div className="text-xs text-[#C4B5FD]">{statusMsg}</div>}

        {/* Piano Roll Matrix */}
        <div className="flex-1 overflow-auto rounded-lg border border-[#2A2735] bg-[#09090B] relative">
          <div className="min-w-[680px] relative">
            {/* Beat Header */}
            <div className="flex border-b border-[#2A2735] sticky top-0 z-10 bg-[#111115]">
              <div className="w-14 shrink-0 border-r border-[#2A2735] px-2 py-1 text-[10px] text-[#8B84A3]">
                Pitch
              </div>
              <div className="flex-1 grid grid-cols-16">
                {Array.from({ length: TOTAL_COLS }).map((_, c) => (
                  <div
                    key={c}
                    className={`py-1 text-center font-mono tabular-nums text-[10px] border-r border-[#1F1C2A] ${
                      c % 2 === 0 ? 'text-[#C4B5FD]' : 'text-[#5F5973]'
                    }`}
                  >
                    {c % 2 === 0 ? `B${c / 2 + 1}` : '·'}
                  </div>
                ))}
              </div>
            </div>

            {/* Rows */}
            <div className="relative">
              {PIANO_ROLL_PITCHES.map((pitch) => {
                const black = isBlackKey(pitch);
                return (
                  <div key={pitch} className="flex h-6 border-b border-[#191722]">
                    <button
                      onMouseDown={() => triggerNoteDown(pitch)}
                      onMouseUp={() => triggerNoteUp(pitch)}
                      onMouseLeave={() => {
                        if (activeKeys.has(pitch)) triggerNoteUp(pitch);
                      }}
                      className={`w-14 shrink-0 border-r border-[#2A2735] px-2 text-left font-mono text-[10px] flex items-center justify-between ${
                        black ? 'bg-[#121118] text-[#8B84A3]' : 'bg-[#1B1924] text-[#F8F7FA]'
                      }`}
                    >
                      <span>{midiNoteToName(pitch)}</span>
                    </button>

                    <div className="flex-1 relative grid grid-cols-16">
                      {Array.from({ length: TOTAL_COLS }).map((_, colIdx) => (
                        <button
                          key={colIdx}
                          onClick={() => togglePianoRollCell(pitch, colIdx)}
                          className={`border-r transition-colors ${
                            colIdx % 8 === 0
                              ? 'border-[#322D45]'
                              : colIdx % 2 === 0
                              ? 'border-[#211E2D]'
                              : 'border-[#16141F]'
                          } ${black ? 'bg-[#0D0C12]' : 'bg-[#111017]'} hover:bg-[#8B5CF6]/20`}
                          aria-label={`${midiNoteToName(pitch)} step ${colIdx + 1}`}
                        />
                      ))}

                      {/* Rendered MIDI Note Blocks for this pitch row */}
                      {notes
                        .filter((n) => n.pitch === pitch)
                        .map((n) => (
                          <div
                            key={n.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              onUpdateMidiNotes(notes.filter((x) => x.id !== n.id));
                            }}
                            style={{
                              left: `${(n.startBeat / TOTAL_BEATS) * 100}%`,
                              width: `${(n.durationBeats / TOTAL_BEATS) * 100}%`,
                              opacity: 0.55 + n.velocity * 0.45,
                            }}
                            className="absolute top-0.5 bottom-0.5 rounded-sm bg-gradient-to-r from-[#8B5CF6] to-[#F472B6] border border-white/40 px-1 text-[9px] font-mono text-white flex items-center truncate cursor-pointer hover:brightness-110"
                            title="Click to remove note"
                          >
                            {midiNoteToName(n.pitch)}
                          </div>
                        ))}
                    </div>
                  </div>
                );
              })}

              {/* Moving MIDI Playhead */}
              {isPlayingSeq && (
                <div
                  style={{
                    left: `calc(56px + ${(playBeat / TOTAL_BEATS) * 100}% * (1 - 56 / 1000))`,
                  }}
                  className="absolute top-0 bottom-0 w-0.5 bg-[#F472B6] pointer-events-none z-20"
                />
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
