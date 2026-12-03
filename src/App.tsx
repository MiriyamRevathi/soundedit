import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  TRACK_COLORS,
  createDefaultDrumPatterns,
  createDefaultEffects,
  createDefaultEq,
  createDefaultMaster,
  createDefaultSynth,
  type AudioClip,
  type AudioTrack,
  type DrumPattern,
  type EqBand,
  type LibraryAsset,
  type MasterSettings,
  type MidiNote,
  type ProjectData,
  type ProjectSummary,
  type ServerCapabilities,
  type SynthSettings,
  type TrackEffects,
  type TrackGroup,
  type WorkspaceModule,
} from './types/daw';
import { audioEngine } from './audio/audioEngine';
import {
  applyFadeInBuffer,
  applyFadeOutBuffer,
  applyNoiseReductionBuffer,
  normalizeBuffer,
} from './audio/dspEffects';
import { encodeAudioBufferToWav } from './audio/wavEncoder';
import {
  createProject,
  deleteLibraryAsset,
  deleteProject,
  duplicateProject,
  fetchCapabilities,
  listLibraryAssets,
  listProjectFiles,
  listProjects,
  loadProject,
  loadStudioPreferences,
  renameProject,
  saveProject,
  saveStudioPreferences,
  uploadLibraryAsset,
  uploadProjectAudio,
} from './services/projectApi';
import { TopTransportBar } from './components/TopTransportBar';
import { LeftBrowserPanel } from './components/LeftBrowserPanel';
import { RightEffectsInspector } from './components/RightEffectsInspector';
import { DashboardModule } from './components/DashboardModule';
import { TimelineEditorModule } from './components/TimelineEditorModule';
import { RecordingStudioModule } from './components/RecordingStudioModule';
import { WaveformEditorModule } from './components/WaveformEditorModule';
import { MixerEqModule } from './components/MixerEqModule';
import { SynthMidiModule } from './components/SynthMidiModule';
import { BeatMakerModule } from './components/BeatMakerModule';
import { AnalysisLabModule } from './components/AnalysisLabModule';
import { MasteringExportModule } from './components/MasteringExportModule';
import { LandingPage } from './components/LandingPage';

export default function App() {
  const initialPrefs = useRef(loadStudioPreferences());

  const [viewMode, setViewMode] = useState<'landing' | 'studio'>('landing');
  const [activeModule, setActiveModule] = useState<WorkspaceModule>('timeline');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<ProjectData | null>(null);
  const [capabilities, setCapabilities] = useState<ServerCapabilities | null>(null);
  const [libraryAssets, setLibraryAssets] = useState<LibraryAsset[]>([]);
  const [projectAudioFiles, setProjectAudioFiles] = useState<{ fileName: string; sizeBytes: number }[]>([]);

  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [metronomeOn, setMetronomeOn] = useState(false);

  const [leftWidth, setLeftWidth] = useState<number>(initialPrefs.current.leftWidth);
  const [rightWidth, setRightWidth] = useState<number>(initialPrefs.current.rightWidth);
  const [zoomPxPerSec, setZoomPxPerSec] = useState<number>(initialPrefs.current.timelineZoom);
  const [snapToGrid, setSnapToGrid] = useState<boolean>(initialPrefs.current.snapToGrid);

  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [bufferRevision, setBufferRevision] = useState(0);
  const [toast, setToast] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const [bootLoading, setBootLoading] = useState(true);

  const resizingRef = useRef<'left' | 'right' | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((text: string, tone: 'info' | 'error' = 'info') => {
    setToast({ text, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3400);
  }, []);

  const refreshProjectFiles = useCallback(async (projectId: string) => {
    const files = await listProjectFiles(projectId);
    setProjectAudioFiles(files.audio);
  }, []);

  const openProjectById = useCallback(
    async (id: string, switchToTimeline = false) => {
      try {
        audioEngine.stop();
        setIsPlaying(false);
        setPlayheadSec(0);
        const { project: loaded, recoveredFromBackup } = await loadProject(id);
        setProject(loaded);
        setIsDirty(false);
        const firstTrack = loaded.tracks[0] ?? null;
        setSelectedTrackId(firstTrack?.id ?? null);
        setSelectedClipId(firstTrack?.clips[0]?.id ?? null);
        saveStudioPreferences({ lastProjectId: loaded.id });
        await refreshProjectFiles(loaded.id);
        await audioEngine.preloadProjectBuffers(loaded);
        setBufferRevision((r) => r + 1);
        if (switchToTimeline) setActiveModule('timeline');
        if (recoveredFromBackup) {
          showToast('Project metadata was automatically recovered from project.backup.json', 'info');
        }
      } catch (err) {
        showToast((err as Error).message, 'error');
      }
    },
    [refreshProjectFiles, showToast]
  );

  // Initial bootstrap: load capabilities, library, and local projects
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [caps, projList, lib] = await Promise.all([
          fetchCapabilities(),
          listProjects(),
          listLibraryAssets(),
        ]);
        if (!mounted) return;
        setCapabilities(caps);
        setProjects(projList);
        setLibraryAssets(lib);

        const preferredId = initialPrefs.current.lastProjectId;
        const target = projList.find((p) => p.id === preferredId) ?? projList[0];
        if (target) {
          await openProjectById(target.id, false);
        }
      } catch (err) {
        if (mounted) showToast(`Startup error: ${(err as Error).message}`, 'error');
      } finally {
        if (mounted) setBootLoading(false);
      }
    })();
    return () => {
      mounted = false;
      audioEngine.stop();
    };
  }, [openProjectById, showToast]);

  // Keep Web Audio graph continuously synced with React project state
  useEffect(() => {
    if (!project) return;
    audioEngine.syncProjectGraph(project);
  }, [project]);

  // Smooth playhead animation loop while playing
  useEffect(() => {
    if (!isPlaying) return;
    let raf = 0;
    const tick = () => {
      setPlayheadSec(audioEngine.getPlayheadTime());
      if (audioEngine.getIsPlaying()) {
        raf = requestAnimationFrame(tick);
      } else {
        setIsPlaying(false);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying]);

  // Resizable Left & Right Panel Splitters
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!resizingRef.current) return;
      if (resizingRef.current === 'left') {
        const next = Math.max(210, Math.min(380, e.clientX));
        setLeftWidth(next);
        saveStudioPreferences({ leftWidth: next });
      } else {
        const next = Math.max(240, Math.min(420, window.innerWidth - e.clientX));
        setRightWidth(next);
        saveStudioPreferences({ rightWidth: next });
      }
    };
    const onUp = () => {
      resizingRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const mutateProject = useCallback((updater: (prev: ProjectData) => ProjectData) => {
    setProject((prev) => {
      if (!prev) return prev;
      return updater(prev);
    });
    setIsDirty(true);
  }, []);

  const handleSaveProject = useCallback(async () => {
    if (!project) return;
    setIsSaving(true);
    try {
      const saved = await saveProject(project);
      setProject(saved);
      setIsDirty(false);
      const list = await listProjects();
      setProjects(list);
      showToast(`Saved "${saved.name}" to local project folder`);
    } catch (err) {
      showToast(`Save failed: ${(err as Error).message}`, 'error');
    } finally {
      setIsSaving(false);
    }
  }, [project, showToast]);

  const handlePlayPause = useCallback(async () => {
    if (!project) return;
    if (isPlaying) {
      const pausedAt = audioEngine.pause();
      setPlayheadSec(pausedAt);
      setIsPlaying(false);
    } else {
      try {
        await audioEngine.play(project, playheadSec);
        setIsPlaying(true);
      } catch (err) {
        showToast(`Playback failed: ${(err as Error).message}`, 'error');
      }
    }
  }, [project, isPlaying, playheadSec, showToast]);

  const handleStop = useCallback(() => {
    audioEngine.stop();
    setIsPlaying(false);
    setPlayheadSec(0);
  }, []);

  const handleSeek = useCallback(
    (sec: number) => {
      const safe = Math.max(0, sec);
      setPlayheadSec(safe);
      if (isPlaying && project) {
        void audioEngine.play(project, safe);
      } else {
        audioEngine.pause();
      }
    },
    [isPlaying, project]
  );

  // Global keyboard shortcuts: Space = Play/Pause (outside inputs & synth), Ctrl/Cmd+S = Save
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveProject();
        return;
      }
      if (e.code === 'Space') {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
        e.preventDefault();
        void handlePlayPause();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handlePlayPause, handleSaveProject]);

  // Project Manager handlers
  const handleCreateProject = async (name: string, bpm: number, description: string) => {
    const initialTrack: AudioTrack = {
      id: `trk-${Date.now()}`,
      name: 'Audio Track 1',
      color: TRACK_COLORS[0],
      volume: 0.88,
      pan: 0,
      muted: false,
      solo: false,
      armed: true,
      groupId: null,
      eq: createDefaultEq(),
      effects: createDefaultEffects(),
      clips: [],
    };
    const drumPatterns = createDefaultDrumPatterns();
    const created = await createProject({
      name,
      description,
      bpm,
      initialData: {
        timeSignature: [4, 4],
        sampleRate: 44100,
        loopEnabled: false,
        loopStart: 0,
        loopEnd: 8,
        tracks: [initialTrack],
        groups: [{ id: 'grp-main', name: 'Main Bus', color: '#A78BFA', volume: 1, muted: false }],
        master: createDefaultMaster(),
        synth: createDefaultSynth(),
        midiNotes: [],
        drumPatterns,
        activeDrumPatternId: drumPatterns[0].id,
      },
    });
    const list = await listProjects();
    setProjects(list);
    await openProjectById(created.id, true);
    showToast(`Created local project "${created.name}"`);
  };

  const handleRenameProject = async (id: string, newName: string) => {
    const renamed = await renameProject(id, newName);
    const list = await listProjects();
    setProjects(list);
    if (project?.id === id) {
      setProject((prev) => (prev ? { ...prev, name: renamed.name } : prev));
    }
    showToast(`Renamed project to "${renamed.name}"`);
  };

  const handleDuplicateProject = async (id: string) => {
    const copy = await duplicateProject(id);
    const list = await listProjects();
    setProjects(list);
    showToast(`Duplicated project to "${copy.name}"`);
  };

  const handleDeleteProject = async (id: string) => {
    await deleteProject(id);
    const list = await listProjects();
    setProjects(list);
    if (project?.id === id && list[0]) {
      await openProjectById(list[0].id, false);
    }
    showToast('Deleted local project folder');
  };

  // Track & Clip operations
  const handleAddTrack = () => {
    mutateProject((prev) => {
      const idx = prev.tracks.length;
      const newTrack: AudioTrack = {
        id: `trk-${Date.now()}`,
        name: `Audio Track ${idx + 1}`,
        color: TRACK_COLORS[idx % TRACK_COLORS.length],
        volume: 0.85,
        pan: 0,
        muted: false,
        solo: false,
        armed: false,
        groupId: null,
        eq: createDefaultEq(),
        effects: createDefaultEffects(),
        clips: [],
      };
      setSelectedTrackId(newTrack.id);
      return { ...prev, tracks: [...prev.tracks, newTrack] };
    });
  };

  const handleDeleteTrack = (trackId: string) => {
    mutateProject((prev) => {
      if (prev.tracks.length <= 1) return prev;
      const remaining = prev.tracks.filter((t) => t.id !== trackId);
      if (selectedTrackId === trackId) {
        setSelectedTrackId(remaining[0]?.id ?? null);
        setSelectedClipId(remaining[0]?.clips[0]?.id ?? null);
      }
      return { ...prev, tracks: remaining };
    });
  };

  const handleUpdateTrack = (trackId: string, patch: Partial<AudioTrack>) => {
    mutateProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t)),
    }));
  };

  const handleUpdateTrackEffects = (trackId: string, updater: (fx: TrackEffects) => TrackEffects) => {
    mutateProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) => (t.id === trackId ? { ...t, effects: updater(t.effects) } : t)),
    }));
  };

  const handleUpdateTrackEq = (trackId: string, bandId: string, patch: Partial<EqBand>) => {
    mutateProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) =>
        t.id === trackId
          ? { ...t, eq: t.eq.map((b) => (b.id === bandId ? { ...b, ...patch } : b)) }
          : t
      ),
    }));
  };

  const handleResetTrackEq = (trackId: string, bands: EqBand[]) => {
    mutateProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) => (t.id === trackId ? { ...t, eq: bands } : t)),
    }));
  };

  const handleUpdateClip = useCallback(
    (trackId: string, clipId: string, patch: Partial<AudioClip>) => {
      mutateProject((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) =>
          t.id === trackId
            ? { ...t, clips: t.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)) }
            : t
        ),
      }));
    },
    [mutateProject]
  );

  const handleSplitClipAt = (trackId: string, clipId: string, splitLocalSec: number) => {
    mutateProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) => {
        if (t.id !== trackId) return t;
        const idx = t.clips.findIndex((c) => c.id === clipId);
        if (idx === -1) return t;
        const clip = t.clips[idx];
        if (splitLocalSec <= 0.08 || splitLocalSec >= clip.duration - 0.08) return t;

        const first: AudioClip = {
          ...clip,
          duration: Number(splitLocalSec.toFixed(3)),
          fadeOut: Math.min(clip.fadeOut, 0.02),
        };
        const second: AudioClip = {
          ...clip,
          id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          name: `${clip.name} (2)`,
          startTime: Number((clip.startTime + splitLocalSec).toFixed(3)),
          offset: Number((clip.offset + splitLocalSec).toFixed(3)),
          duration: Number((clip.duration - splitLocalSec).toFixed(3)),
          fadeIn: 0.01,
        };
        const nextClips = [...t.clips];
        nextClips.splice(idx, 1, first, second);
        setSelectedClipId(second.id);
        return { ...t, clips: nextClips };
      }),
    }));
  };

  const handleSplitSelectedClip = () => {
    if (!project || !selectedTrackId || !selectedClipId) return;
    const track = project.tracks.find((t) => t.id === selectedTrackId);
    const clip = track?.clips.find((c) => c.id === selectedClipId);
    if (!clip) return;
    const localSplit =
      playheadSec > clip.startTime + 0.08 && playheadSec < clip.startTime + clip.duration - 0.08
        ? playheadSec - clip.startTime
        : clip.duration / 2;
    handleSplitClipAt(selectedTrackId, selectedClipId, localSplit);
    showToast('Split clip into two segments');
  };

  const handleDuplicateSelectedClip = () => {
    if (!project || !selectedTrackId || !selectedClipId) return;
    mutateProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) => {
        if (t.id !== selectedTrackId) return t;
        const orig = t.clips.find((c) => c.id === selectedClipId);
        if (!orig) return t;
        const copy: AudioClip = {
          ...orig,
          id: `clip-${Date.now()}`,
          name: `${orig.name} Copy`,
          startTime: Number((orig.startTime + orig.duration).toFixed(3)),
        };
        setSelectedClipId(copy.id);
        return { ...t, clips: [...t.clips, copy] };
      }),
    }));
  };

  const handleDeleteSelectedClip = () => {
    if (!selectedTrackId || !selectedClipId) return;
    mutateProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) =>
        t.id === selectedTrackId
          ? { ...t, clips: t.clips.filter((c) => c.id !== selectedClipId) }
          : t
      ),
    }));
    setSelectedClipId(null);
  };

  // Import local audio file onto a track
  const handleImportAudioToTrack = async (trackId: string, file: File) => {
    if (!project) return;
    try {
      const arrayBuf = await file.arrayBuffer();
      const ctx = audioEngine.ensureContext();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      const uploaded = await uploadProjectAudio(project.id, file.name, arrayBuf);
      audioEngine.setCachedBuffer(project.id, 'project', uploaded.fileName, decoded);

      const targetTrack = project.tracks.find((t) => t.id === trackId) ?? project.tracks[0];
      if (!targetTrack) return;

      const newClip: AudioClip = {
        id: `clip-${Date.now()}`,
        name: file.name.replace(/\.[^/.]+$/, ''),
        fileName: uploaded.fileName,
        sourceType: 'project',
        startTime: Number(playheadSec.toFixed(3)),
        offset: 0,
        duration: Number(decoded.duration.toFixed(3)),
        sourceDuration: Number(decoded.duration.toFixed(3)),
        fadeIn: 0.01,
        fadeOut: 0.02,
        gain: 1,
        color: targetTrack.color,
      };
      mutateProject((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) =>
          t.id === targetTrack.id ? { ...t, clips: [...t.clips, newClip] } : t
        ),
      }));
      setSelectedTrackId(targetTrack.id);
      setSelectedClipId(newClip.id);
      setBufferRevision((r) => r + 1);
      await refreshProjectFiles(project.id);
      showToast(`Imported "${file.name}" (${decoded.duration.toFixed(2)}s)`);
    } catch (err) {
      showToast(`Audio import failed: ${(err as Error).message}`, 'error');
    }
  };

  // Insert recorded take or bounced MIDI/Drum WAV directly into project & timeline
  const handleInsertGeneratedWav = async (
    fileName: string,
    clipName: string,
    wavBytes: ArrayBuffer,
    durationSec: number,
    targetTrackId?: string | null,
    insertToTimeline = true
  ) => {
    if (!project) return;
    const uploaded = await uploadProjectAudio(project.id, fileName, wavBytes);
    const ctx = audioEngine.ensureContext();
    const decoded = await ctx.decodeAudioData(wavBytes.slice(0));
    audioEngine.setCachedBuffer(project.id, 'project', uploaded.fileName, decoded);
    await refreshProjectFiles(project.id);

    if (!insertToTimeline) {
      showToast(`Saved ${uploaded.fileName} to project/audio/`);
      return;
    }

    const track =
      project.tracks.find((t) => t.id === targetTrackId) ??
      project.tracks.find((t) => t.id === selectedTrackId) ??
      project.tracks[0];
    if (!track) return;

    const newClip: AudioClip = {
      id: `clip-${Date.now()}`,
      name: clipName,
      fileName: uploaded.fileName,
      sourceType: 'project',
      startTime: Number(playheadSec.toFixed(3)),
      offset: 0,
      duration: Number((decoded.duration || durationSec).toFixed(3)),
      sourceDuration: Number((decoded.duration || durationSec).toFixed(3)),
      fadeIn: 0.01,
      fadeOut: 0.02,
      gain: 1,
      color: track.color,
    };
    mutateProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) =>
        t.id === track.id ? { ...t, clips: [...t.clips, newClip] } : t
      ),
    }));
    setSelectedTrackId(track.id);
    setSelectedClipId(newClip.id);
    setBufferRevision((r) => r + 1);
    showToast(`Added "${clipName}" onto ${track.name}`);
  };

  // Commit edited waveform buffer back into local project WAV
  const handleCommitEditedClip = async (
    trackId: string,
    clipId: string,
    newBuffer: AudioBuffer,
    wavBytes: ArrayBuffer,
    newFileName: string
  ) => {
    if (!project) return;
    const uploaded = await uploadProjectAudio(project.id, newFileName, wavBytes);
    audioEngine.setCachedBuffer(project.id, 'project', uploaded.fileName, newBuffer);
    mutateProject((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) =>
        t.id === trackId
          ? {
              ...t,
              clips: t.clips.map((c) =>
                c.id === clipId
                  ? {
                      ...c,
                      fileName: uploaded.fileName,
                      sourceType: 'project',
                      offset: 0,
                      duration: Number(newBuffer.duration.toFixed(3)),
                      sourceDuration: Number(newBuffer.duration.toFixed(3)),
                    }
                  : c
              ),
            }
          : t
      ),
    }));
    setBufferRevision((r) => r + 1);
    await refreshProjectFiles(project.id);
    showToast(`Committed waveform edits to ${uploaded.fileName}`);
  };

  // Quick Clip DSP from Right Inspector (Normalize, Bake Fade In/Out, Noise Gate)
  const handleApplyClipDsp = async (
    operation: 'normalize' | 'fadeIn' | 'fadeOut' | 'noiseGate',
    params?: { thresholdDb?: number; reductionDb?: number }
  ) => {
    if (!project || !selectedTrackId || !selectedClipId) return;
    const track = project.tracks.find((t) => t.id === selectedTrackId);
    const clip = track?.clips.find((c) => c.id === selectedClipId);
    if (!clip) return;
    try {
      const src = await audioEngine.loadBuffer(project.id, clip.sourceType, clip.fileName);
      const ctx = audioEngine.ensureContext();
      let processed: AudioBuffer;
      if (operation === 'normalize') {
        processed = normalizeBuffer(ctx, src, -0.3);
      } else if (operation === 'fadeIn') {
        processed = applyFadeInBuffer(ctx, src, Math.max(0.25, clip.fadeIn || 0.6));
      } else if (operation === 'fadeOut') {
        processed = applyFadeOutBuffer(ctx, src, Math.max(0.25, clip.fadeOut || 0.8));
      } else {
        processed = applyNoiseReductionBuffer(
          ctx,
          src,
          params?.thresholdDb ?? -42,
          params?.reductionDb ?? -22
        );
      }
      const wav = encodeAudioBufferToWav(processed, {
        bitDepth: 16,
        channels: processed.numberOfChannels >= 2 ? 2 : 1,
      });
      const base = clip.fileName.replace(/\.[^/.]+$/, '').replace(/_dsp_\d+$/, '');
      const nextName = `${base}_dsp_${Date.now()}.wav`;
      await handleCommitEditedClip(selectedTrackId, selectedClipId, processed, wav, nextName);
    } catch (err) {
      showToast(`DSP processing failed: ${(err as Error).message}`, 'error');
    }
  };

  // Sound Library handlers
  const handlePreviewLibraryAsset = async (asset: LibraryAsset) => {
    try {
      const buf = await audioEngine.loadBuffer('lib', 'library', asset.fileName);
      audioEngine.playBufferPreview(buf);
    } catch (err) {
      showToast(`Preview failed: ${(err as Error).message}`, 'error');
    }
  };

  const handleAddLibraryAssetToTimeline = async (asset: LibraryAsset) => {
    if (!project) return;
    try {
      const buf = await audioEngine.loadBuffer(project.id, 'library', asset.fileName);
      const track =
        project.tracks.find((t) => t.id === selectedTrackId) ?? project.tracks[0];
      if (!track) return;
      const newClip: AudioClip = {
        id: `clip-${Date.now()}`,
        name: asset.name,
        fileName: asset.fileName,
        sourceType: 'library',
        startTime: Number(playheadSec.toFixed(3)),
        offset: 0,
        duration: Number(buf.duration.toFixed(3)),
        sourceDuration: Number(buf.duration.toFixed(3)),
        fadeIn: 0.01,
        fadeOut: 0.02,
        gain: 1,
        color: track.color,
      };
      mutateProject((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) =>
          t.id === track.id ? { ...t, clips: [...t.clips, newClip] } : t
        ),
      }));
      setSelectedTrackId(track.id);
      setSelectedClipId(newClip.id);
      setBufferRevision((r) => r + 1);
      setActiveModule('timeline');
      showToast(`Placed "${asset.name}" onto ${track.name}`);
    } catch (err) {
      showToast(`Failed to add sample: ${(err as Error).message}`, 'error');
    }
  };

  const handleImportLibraryFile = async (file: File) => {
    try {
      const bytes = await file.arrayBuffer();
      await uploadLibraryAsset(file.name, bytes);
      const updated = await listLibraryAssets();
      setLibraryAssets(updated);
      showToast(`Added "${file.name}" to local Sound Library`);
    } catch (err) {
      showToast((err as Error).message, 'error');
    }
  };

  const handleDeleteLibraryAsset = async (fileName: string) => {
    await deleteLibraryAsset(fileName);
    const updated = await listLibraryAssets();
    setLibraryAssets(updated);
    showToast(`Removed ${fileName} from Sound Library`);
  };

  const handleAddProjectFileToTimeline = async (fileName: string) => {
    if (!project) return;
    try {
      const buf = await audioEngine.loadBuffer(project.id, 'project', fileName);
      const track = project.tracks.find((t) => t.id === selectedTrackId) ?? project.tracks[0];
      if (!track) return;
      const newClip: AudioClip = {
        id: `clip-${Date.now()}`,
        name: fileName.replace(/\.[^/.]+$/, ''),
        fileName,
        sourceType: 'project',
        startTime: Number(playheadSec.toFixed(3)),
        offset: 0,
        duration: Number(buf.duration.toFixed(3)),
        sourceDuration: Number(buf.duration.toFixed(3)),
        fadeIn: 0.01,
        fadeOut: 0.02,
        gain: 1,
        color: track.color,
      };
      mutateProject((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) =>
          t.id === track.id ? { ...t, clips: [...t.clips, newClip] } : t
        ),
      }));
      setSelectedTrackId(track.id);
      setSelectedClipId(newClip.id);
      setBufferRevision((r) => r + 1);
      setActiveModule('timeline');
      showToast(`Inserted ${fileName} onto ${track.name}`);
    } catch (err) {
      showToast((err as Error).message, 'error');
    }
  };

  const selectedTrack = project?.tracks.find((t) => t.id === selectedTrackId) ?? project?.tracks[0] ?? null;
  const selectedClip = selectedTrack?.clips.find((c) => c.id === selectedClipId) ?? null;

  if (viewMode === 'landing') {
    return (
      <LandingPage
        project={project}
        projects={projects}
        capabilities={capabilities}
        isPlaying={isPlaying}
        onPlayPauseDemo={() => void handlePlayPause()}
        onStopDemo={handleStop}
        onLaunchStudio={(mod) => {
          if (mod) setActiveModule(mod);
          setViewMode('studio');
        }}
        onOpenProjectInStudio={(id) => {
          setViewMode('studio');
          void openProjectById(id, true);
        }}
      />
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-[#09090B] text-[#F8F7FA]">
      <TopTransportBar
        project={project}
        activeModule={activeModule}
        isPlaying={isPlaying}
        isRecording={isRecording}
        playheadSec={playheadSec}
        metronomeOn={metronomeOn}
        isDirty={isDirty}
        isSaving={isSaving}
        onPlayPause={() => void handlePlayPause()}
        onStop={handleStop}
        onRewind={() => handleSeek(0)}
        onToggleLoop={() =>
          mutateProject((prev) => ({ ...prev, loopEnabled: !prev.loopEnabled }))
        }
        onToggleMetronome={() => {
          const next = !metronomeOn;
          setMetronomeOn(next);
          audioEngine.setMetronome(next);
        }}
        onOpenRecorder={() => setActiveModule('recorder')}
        onChangeBpm={(bpm) => mutateProject((prev) => ({ ...prev, bpm }))}
        onSaveProject={() => void handleSaveProject()}
        onOpenExport={() => setActiveModule('export')}
        onSelectModule={setActiveModule}
        onOpenLanding={() => setViewMode('landing')}
      />

      {/* Main 3-Pane Resizable DAW Studio Layout */}
      <div className="flex-1 flex overflow-hidden relative">
        <LeftBrowserPanel
          width={leftWidth}
          activeModule={activeModule}
          project={project}
          projects={projects}
          libraryAssets={libraryAssets}
          projectAudioFiles={projectAudioFiles}
          onSelectModule={setActiveModule}
          onOpenProject={(id) => void openProjectById(id, true)}
          onPreviewLibraryAsset={(a) => void handlePreviewLibraryAsset(a)}
          onAddLibraryAssetToTimeline={(a) => void handleAddLibraryAssetToTimeline(a)}
          onImportLibraryFile={(f) => void handleImportLibraryFile(f)}
          onDeleteLibraryAsset={(name) => void handleDeleteLibraryAsset(name)}
          onAddProjectFileToTimeline={(name) => void handleAddProjectFileToTimeline(name)}
        />

        {/* Left Resizable Handle */}
        <div
          onMouseDown={() => {
            resizingRef.current = 'left';
          }}
          className="w-1 bg-transparent hover:bg-[#8B5CF6]/70 cursor-col-resize transition-colors shrink-0"
          title="Drag to resize project browser"
        />

        {/* Center Active Workspace */}
        <main className="flex-1 flex flex-col overflow-hidden min-w-0">
          {bootLoading ? (
            <div className="flex-1 flex items-center justify-center text-xs text-[#A8A2B8]">
              Loading local SoundForge studio workspace...
            </div>
          ) : activeModule === 'dashboard' || !project ? (
            <DashboardModule
              activeProject={project}
              projects={projects}
              onCreateProject={handleCreateProject}
              onOpenProject={(id) => openProjectById(id, true)}
              onRenameProject={handleRenameProject}
              onDuplicateProject={handleDuplicateProject}
              onDeleteProject={handleDeleteProject}
              onImportAudioToProject={async (file) => {
                if (project?.tracks[0]) {
                  await handleImportAudioToTrack(project.tracks[0].id, file);
                  setActiveModule('timeline');
                }
              }}
              onSelectModule={setActiveModule}
            />
          ) : activeModule === 'timeline' ? (
            <TimelineEditorModule
              project={project}
              playheadSec={playheadSec}
              selectedTrackId={selectedTrack?.id ?? null}
              selectedClipId={selectedClip?.id ?? null}
              zoomPxPerSec={zoomPxPerSec}
              snapToGrid={snapToGrid}
              bufferRevision={bufferRevision}
              onSeek={handleSeek}
              onSelectTrack={(tId) => setSelectedTrackId(tId)}
              onSelectClip={(tId, cId) => {
                setSelectedTrackId(tId);
                setSelectedClipId(cId);
              }}
              onZoomChange={(px) => {
                setZoomPxPerSec(px);
                saveStudioPreferences({ timelineZoom: px });
              }}
              onToggleSnap={() => {
                const next = !snapToGrid;
                setSnapToGrid(next);
                saveStudioPreferences({ snapToGrid: next });
              }}
              onAddTrack={handleAddTrack}
              onDeleteTrack={handleDeleteTrack}
              onUpdateTrack={handleUpdateTrack}
              onUpdateClip={handleUpdateClip}
              onSplitSelectedClip={handleSplitSelectedClip}
              onDuplicateSelectedClip={handleDuplicateSelectedClip}
              onDeleteSelectedClip={handleDeleteSelectedClip}
              onOpenWaveformEditor={(tId, cId) => {
                setSelectedTrackId(tId);
                setSelectedClipId(cId);
                setActiveModule('waveform');
              }}
              onImportAudioToTrack={(tId, f) => void handleImportAudioToTrack(tId, f)}
              onUpdateLoopRange={(start, end) =>
                mutateProject((prev) => ({ ...prev, loopStart: start, loopEnd: end }))
              }
            />
          ) : activeModule === 'recorder' ? (
            <RecordingStudioModule
              project={project}
              onRecordingStateChange={setIsRecording}
              onSaveRecordingToProject={(fileName, wavBytes, dur, trackId, insert) =>
                handleInsertGeneratedWav(
                  fileName,
                  fileName.replace(/\.[^/.]+$/, ''),
                  wavBytes,
                  dur,
                  trackId,
                  insert
                )
              }
            />
          ) : activeModule === 'waveform' ? (
            <WaveformEditorModule
              project={project}
              selectedTrackId={selectedTrack?.id ?? null}
              selectedClipId={selectedClip?.id ?? null}
              onSelectClip={(tId, cId) => {
                setSelectedTrackId(tId);
                setSelectedClipId(cId);
              }}
              onCommitEditedClip={handleCommitEditedClip}
              onSplitClipBuffer={(tId, cId, splitSec) => handleSplitClipAt(tId, cId, splitSec)}
            />
          ) : activeModule === 'mixer' ? (
            <MixerEqModule
              project={project}
              selectedTrackId={selectedTrack?.id ?? null}
              onSelectTrack={setSelectedTrackId}
              onUpdateTrack={handleUpdateTrack}
              onUpdateTrackEq={handleUpdateTrackEq}
              onResetTrackEq={handleResetTrackEq}
              onUpdateGroup={(groupId, patch) =>
                mutateProject((prev) => ({
                  ...prev,
                  groups: prev.groups.map((g) => (g.id === groupId ? { ...g, ...patch } : g)),
                }))
              }
              onAddGroup={(name) => {
                const newGrp: TrackGroup = {
                  id: `grp-${Date.now()}`,
                  name,
                  color: TRACK_COLORS[(project.groups.length + 1) % TRACK_COLORS.length],
                  volume: 1,
                  muted: false,
                };
                mutateProject((prev) => ({ ...prev, groups: [...prev.groups, newGrp] }));
              }}
              onUpdateMasterVolume={(volume) =>
                mutateProject((prev) => ({ ...prev, master: { ...prev.master, volume } }))
              }
            />
          ) : activeModule === 'synth' ? (
            <SynthMidiModule
              project={project}
              onUpdateSynth={(patch: Partial<SynthSettings>) =>
                mutateProject((prev) => ({ ...prev, synth: { ...prev.synth, ...patch } }))
              }
              onUpdateMidiNotes={(midiNotes: MidiNote[]) =>
                mutateProject((prev) => ({ ...prev, midiNotes }))
              }
              onBounceAudioToProject={(fileName, clipName, wavBytes, dur) =>
                handleInsertGeneratedWav(fileName, clipName, wavBytes, dur, selectedTrack?.id, true)
              }
            />
          ) : activeModule === 'beats' ? (
            <BeatMakerModule
              project={project}
              onUpdateDrumPatterns={(drumPatterns: DrumPattern[], activeDrumPatternId: string) =>
                mutateProject((prev) => ({ ...prev, drumPatterns, activeDrumPatternId }))
              }
              onChangeBpm={(bpm) => mutateProject((prev) => ({ ...prev, bpm }))}
              onBounceBeatToProject={(fileName, clipName, wavBytes, dur) =>
                handleInsertGeneratedWav(fileName, clipName, wavBytes, dur, selectedTrack?.id, true)
              }
            />
          ) : activeModule === 'analysis' ? (
            <AnalysisLabModule project={project} isPlaying={isPlaying} />
          ) : (
            <MasteringExportModule
              mode={activeModule === 'mastering' ? 'mastering' : 'export'}
              project={project}
              capabilities={capabilities}
              isPlaying={isPlaying}
              onPlayToggle={() => void handlePlayPause()}
              onUpdateMaster={(updater: (m: MasterSettings) => MasterSettings) =>
                mutateProject((prev) => ({ ...prev, master: updater(prev.master) }))
              }
            />
          )}
        </main>

        {/* Right Resizable Handle */}
        <div
          onMouseDown={() => {
            resizingRef.current = 'right';
          }}
          className="w-1 bg-transparent hover:bg-[#8B5CF6]/70 cursor-col-resize transition-colors shrink-0 hidden lg:block"
          title="Drag to resize effects inspector"
        />

        <div className="hidden lg:flex h-full">
          <RightEffectsInspector
            width={rightWidth}
            selectedTrack={selectedTrack}
            selectedClip={selectedClip}
            onUpdateTrackEffects={handleUpdateTrackEffects}
            onUpdateClip={handleUpdateClip}
            onApplyClipDsp={(op, params) => void handleApplyClipDsp(op, params)}
          />
        </div>

        {/* Floating Notification Toast */}
        {toast && (
          <div
            role="status"
            className={`fixed bottom-4 right-4 z-50 px-4 py-2.5 rounded-lg border text-xs font-medium shadow-lg ${
              toast.tone === 'error'
                ? 'bg-[#26121A] border-[#FB7185]/60 text-[#FDA4AF]'
                : 'bg-[#191625] border-[#8B5CF6]/60 text-[#F8F7FA]'
            }`}
          >
            {toast.text}
          </div>
        )}
      </div>
    </div>
  );
}
