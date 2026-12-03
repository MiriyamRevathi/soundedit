import React, { useRef, useState } from 'react';
import {
  Plus,
  Upload,
  FolderOpen,
  Copy,
  Trash2,
  Download,
  Edit3,
  Layers,
  Mic,
  Activity,
  Sliders,
  Piano,
  Grid3X3,
  BarChart3,
  Sparkles,
  Check,
  X,
} from 'lucide-react';
import type { ProjectData, ProjectSummary, WorkspaceModule } from '../types/daw';

interface DashboardModuleProps {
  activeProject: ProjectData | null;
  projects: ProjectSummary[];
  onCreateProject: (name: string, bpm: number, description: string) => Promise<void>;
  onOpenProject: (id: string) => Promise<void>;
  onRenameProject: (id: string, newName: string) => Promise<void>;
  onDuplicateProject: (id: string) => Promise<void>;
  onDeleteProject: (id: string) => Promise<void>;
  onImportAudioToProject: (file: File) => Promise<void>;
  onSelectModule: (m: WorkspaceModule) => void;
}

export const DashboardModule: React.FC<DashboardModuleProps> = ({
  activeProject,
  projects,
  onCreateProject,
  onOpenProject,
  onRenameProject,
  onDuplicateProject,
  onDeleteProject,
  onImportAudioToProject,
  onSelectModule,
}) => {
  const [newName, setNewName] = useState('');
  const [newBpm, setNewBpm] = useState(118);
  const [newDesc, setNewDesc] = useState('');
  const [creating, setCreating] = useState(false);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newName.trim() || `Studio Session ${projects.length + 1}`;
    setCreating(true);
    try {
      await onCreateProject(title, newBpm, newDesc.trim());
      setNewName('');
      setNewDesc('');
    } finally {
      setCreating(false);
    }
  };

  const shortcuts: { id: WorkspaceModule; title: string; subtitle: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'timeline', title: 'Multitrack Timeline', subtitle: 'Arrange, split, trim & sync clips', icon: Layers },
    { id: 'recorder', title: 'Recording Studio', subtitle: 'Capture microphone takes locally', icon: Mic },
    { id: 'waveform', title: 'Waveform Editor', subtitle: 'Sample-level edits with undo/redo', icon: Activity },
    { id: 'mixer', title: 'Mixer & Equalizer', subtitle: 'Channel strips, buses & 5-band EQ', icon: Sliders },
    { id: 'synth', title: 'Synth & MIDI Roll', subtitle: 'Polyphonic synth & piano roll', icon: Piano },
    { id: 'beats', title: 'Beat & Drum Maker', subtitle: '16-step pattern sequencer', icon: Grid3X3 },
    { id: 'analysis', title: 'Audio Analysis Lab', subtitle: 'Spectrum, spectrogram & loudness', icon: BarChart3 },
    { id: 'mastering', title: 'Mastering Studio', subtitle: 'Master EQ, glue comp & limiter', icon: Sparkles },
  ];

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-[#09090B]">
      <div className="max-w-6xl mx-auto space-y-8">
        {/* Studio Header + Primary Actions */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#2A2735] pb-5">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">
              SoundForge Audio Production Studio
            </h1>
            <p className="text-sm text-[#A8A2B8] mt-1">
              Local-first digital audio workstation · Projects stored in <span className="font-mono text-[#C4B5FD]">SoundForgeProjects/</span>
            </p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={!activeProject}
              className="px-4 py-2 rounded-lg border border-[#2A2735] bg-[#16161C] hover:bg-[#1E1D26] text-xs font-semibold text-[#F8F7FA] flex items-center gap-2 transition-colors disabled:opacity-40 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5 text-[#F472B6]" />
              Import Audio File
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void onImportAudioToProject(file);
                e.target.value = '';
              }}
            />
            <button
              onClick={() => onSelectModule('timeline')}
              disabled={!activeProject}
              className="px-4 py-2 rounded-lg bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white flex items-center gap-2 transition-colors disabled:opacity-40 whitespace-nowrap"
            >
              <Layers className="w-3.5 h-3.5" />
              Open Active Timeline
            </button>
          </div>
        </div>

        {/* Create New Project + Active Session Summary */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleCreate}
            className="lg:col-span-2 bg-[#111115] border border-[#2A2735] rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Create Local Audio Project</h2>
              <span className="text-xs text-[#8B84A3]">Creates project.json, audio/, exports/ & assets/</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="sm:col-span-2 flex flex-col gap-1.5 text-xs text-[#A8A2B8]">
                <span>Project Title</span>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Dusk Horizon EP"
                  className="bg-[#09090B] border border-[#2A2735] rounded-lg px-3 py-2 text-sm text-white placeholder-[#6D6782] focus:outline-none focus:border-[#8B5CF6]"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs text-[#A8A2B8]">
                <span>Tempo (BPM)</span>
                <input
                  type="number"
                  min={40}
                  max={240}
                  value={newBpm}
                  onChange={(e) => setNewBpm(Number(e.target.value) || 120)}
                  className="bg-[#09090B] border border-[#2A2735] rounded-lg px-3 py-2 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-[#8B5CF6]"
                />
              </label>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
              <label className="flex-1 flex flex-col gap-1.5 text-xs text-[#A8A2B8]">
                <span>Session Notes (optional)</span>
                <input
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Vocals, synth stems, drum arrangement..."
                  className="bg-[#09090B] border border-[#2A2735] rounded-lg px-3 py-2 text-sm text-white placeholder-[#6D6782] focus:outline-none focus:border-[#8B5CF6]"
                />
              </label>
              <button
                type="submit"
                disabled={creating}
                className="px-4 py-2.5 rounded-lg bg-[#8B5CF6] hover:bg-[#7C3AED] text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors shrink-0 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                {creating ? 'Creating...' : 'Create Project'}
              </button>
            </div>
          </form>

          {/* Active Session Summary */}
          <div className="bg-[#111115] border border-[#2A2735] rounded-xl p-5 flex flex-col justify-between">
            <div>
              <div className="text-xs text-[#A8A2B8]">Active Session</div>
              <div className="text-lg font-bold text-white mt-1 truncate">
                {activeProject ? activeProject.name : 'No project selected'}
              </div>
              {activeProject && (
                <p className="text-xs text-[#8B84A3] mt-1 line-clamp-2">
                  {activeProject.description || 'Local multitrack audio project.'}
                </p>
              )}
            </div>

            {activeProject && (
              <div className="grid grid-cols-3 gap-2 pt-4 mt-4 border-t border-[#2A2735]">
                <div>
                  <div className="text-[11px] text-[#8B84A3]">Tracks</div>
                  <div className="text-base font-mono tabular-nums font-semibold text-[#C4B5FD]">
                    {activeProject.tracks.length}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[#8B84A3]">Clips</div>
                  <div className="text-base font-mono tabular-nums font-semibold text-[#F472B6]">
                    {activeProject.tracks.reduce((a, t) => a + t.clips.length, 0)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[#8B84A3]">Tempo</div>
                  <div className="text-base font-mono tabular-nums font-semibold text-white">
                    {activeProject.bpm}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Project Manager Table */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Local Project Manager</h2>
            <span className="text-xs text-[#8B84A3] font-mono tabular-nums">
              {projects.length} local {projects.length === 1 ? 'folder' : 'folders'}
            </span>
          </div>

          <div className="bg-[#111115] border border-[#2A2735] rounded-xl overflow-hidden">
            {projects.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#8B84A3]">
                No local projects found. Create your first session above.
              </div>
            ) : (
              <div className="divide-y divide-[#2A2735]">
                {projects.map((p) => {
                  const isActive = activeProject?.id === p.id;
                  const isRenaming = renamingId === p.id;
                  return (
                    <div
                      key={p.id}
                      className={`px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                        isActive ? 'bg-[#191724]' : 'hover:bg-[#15151B]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        {isRenaming ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              className="bg-[#09090B] border border-[#8B5CF6] rounded px-2.5 py-1 text-sm text-white focus:outline-none"
                              autoFocus
                            />
                            <button
                              onClick={async () => {
                                if (renameDraft.trim()) {
                                  await onRenameProject(p.id, renameDraft.trim());
                                }
                                setRenamingId(null);
                              }}
                              className="p-1.5 rounded bg-[#8B5CF6] text-white"
                              title="Confirm rename"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => setRenamingId(null)}
                              className="p-1.5 rounded bg-[#1E1D26] text-[#A8A2B8]"
                              title="Cancel rename"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2.5">
                            <button
                              onClick={() => void onOpenProject(p.id)}
                              className="text-sm font-semibold text-white hover:text-[#C4B5FD] truncate text-left"
                            >
                              {p.name}
                            </button>
                            {isActive && (
                              <span className="text-[11px] font-medium text-[#F472B6]">Active</span>
                            )}
                          </div>
                        )}
                        <div className="text-xs text-[#8B84A3] font-mono tabular-nums mt-0.5 flex flex-wrap items-center gap-x-2">
                          <span>{p.id}/</span>
                          <span aria-hidden="true">·</span>
                          <span>{p.trackCount} tracks</span>
                          <span aria-hidden="true">·</span>
                          <span>{p.clipCount} clips</span>
                          <span aria-hidden="true">·</span>
                          <span>{p.bpm} BPM</span>
                          <span aria-hidden="true">·</span>
                          <span>{p.hasBackup ? 'Backup synced' : 'No backup'}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => void onOpenProject(p.id)}
                          className="px-2.5 py-1.5 rounded-md bg-[#1E1D26] hover:bg-[#8B5CF6] text-xs font-medium text-white flex items-center gap-1.5 transition-colors"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          Open
                        </button>
                        <button
                          onClick={() => {
                            setRenamingId(p.id);
                            setRenameDraft(p.name);
                          }}
                          className="p-1.5 rounded-md bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-[#A8A2B8] hover:text-white"
                          title="Rename project"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => void onDuplicateProject(p.id)}
                          className="p-1.5 rounded-md bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-[#A8A2B8] hover:text-white"
                          title="Duplicate project folder"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <a
                          href={`/api/projects/${encodeURIComponent(p.id)}/archive`}
                          download={`${p.id}.soundforge.json`}
                          className="p-1.5 rounded-md bg-[#16161C] hover:bg-[#1E1D26] border border-[#2A2735] text-[#C4B5FD] hover:text-white"
                          title="Export project archive"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </a>
                        {confirmDeleteId === p.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              onClick={async () => {
                                await onDeleteProject(p.id);
                                setConfirmDeleteId(null);
                              }}
                              className="px-2 py-1 rounded bg-[#FB7185] text-[#09090B] text-[11px] font-semibold"
                            >
                              Delete
                            </button>
                            <button
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-1 rounded bg-[#1E1D26] text-[#A8A2B8] text-[11px]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => setConfirmDeleteId(p.id)}
                            disabled={projects.length <= 1}
                            className="p-1.5 rounded-md bg-[#16161C] hover:bg-[#FB7185]/20 border border-[#2A2735] text-[#8B84A3] hover:text-[#FB7185] disabled:opacity-30"
                            title="Delete local project"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Studio Workspace Shortcuts */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-white">Audio Workspace Shortcuts</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {shortcuts.map((s) => {
              const Icon = s.icon;
              return (
                <button
                  key={s.id}
                  onClick={() => onSelectModule(s.id)}
                  className="p-4 rounded-xl bg-[#111115] border border-[#2A2735] hover:border-[#8B5CF6]/60 hover:bg-[#16151F] transition-colors text-left flex flex-col gap-2"
                >
                  <Icon className="w-4 h-4 text-[#C4B5FD]" />
                  <div>
                    <div className="text-xs font-semibold text-white">{s.title}</div>
                    <div className="text-[11px] text-[#8B84A3] mt-0.5">{s.subtitle}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
};
