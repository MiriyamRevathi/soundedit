import React, { useMemo, useRef, useState } from 'react';
import {
  FolderOpen,
  Layers,
  Mic,
  Activity,
  Sliders,
  Piano,
  Grid3X3,
  BarChart3,
  Sparkles,
  Download,
  Library,
  Search,
  Play,
  Plus,
  Upload,
  FileAudio,
  Trash2,
} from 'lucide-react';
import type { LibraryAsset, ProjectData, ProjectSummary, WorkspaceModule } from '../types/daw';

interface LeftBrowserPanelProps {
  width: number;
  activeModule: WorkspaceModule;
  project: ProjectData | null;
  projects: ProjectSummary[];
  libraryAssets: LibraryAsset[];
  projectAudioFiles: { fileName: string; sizeBytes: number }[];
  onSelectModule: (m: WorkspaceModule) => void;
  onOpenProject: (id: string) => void;
  onPreviewLibraryAsset: (asset: LibraryAsset) => void;
  onAddLibraryAssetToTimeline: (asset: LibraryAsset) => void;
  onImportLibraryFile: (file: File) => void;
  onDeleteLibraryAsset: (fileName: string) => void;
  onAddProjectFileToTimeline: (fileName: string) => void;
}

const NAV_ITEMS: { id: WorkspaceModule; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'dashboard', label: 'Dashboard & Projects', icon: FolderOpen },
  { id: 'timeline', label: 'Multitrack Timeline', icon: Layers },
  { id: 'recorder', label: 'Recording Studio', icon: Mic },
  { id: 'waveform', label: 'Waveform Editor', icon: Activity },
  { id: 'mixer', label: 'Mixer & Equalizer', icon: Sliders },
  { id: 'synth', label: 'Synth & MIDI Roll', icon: Piano },
  { id: 'beats', label: 'Beat & Drum Maker', icon: Grid3X3 },
  { id: 'analysis', label: 'Audio Analysis Lab', icon: BarChart3 },
  { id: 'mastering', label: 'Mastering Studio', icon: Sparkles },
  { id: 'export', label: 'Export Studio', icon: Download },
];

export const LeftBrowserPanel: React.FC<LeftBrowserPanelProps> = ({
  width,
  activeModule,
  project,
  projects,
  libraryAssets,
  projectAudioFiles,
  onSelectModule,
  onOpenProject,
  onPreviewLibraryAsset,
  onAddLibraryAssetToTimeline,
  onImportLibraryFile,
  onDeleteLibraryAsset,
  onAddProjectFileToTimeline,
}) => {
  const [browserTab, setBrowserTab] = useState<'studio' | 'library' | 'files'>('studio');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string>('All');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    libraryAssets.forEach((a) => set.add(a.category));
    return Array.from(set);
  }, [libraryAssets]);

  const filteredAssets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return libraryAssets.filter((a) => {
      if (category !== 'All' && a.category !== category) return false;
      if (q && !a.name.toLowerCase().includes(q) && !a.fileName.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [libraryAssets, search, category]);

  return (
    <aside
      style={{ width }}
      className="shrink-0 bg-[#111115] border-r border-[#2A2735] flex flex-col h-full overflow-hidden select-none"
    >
      {/* Segmented Browser Mode Tabs */}
      <div className="p-2 border-b border-[#2A2735]">
        <div className="grid grid-cols-3 bg-[#09090B] p-1 rounded-lg border border-[#2A2735] gap-1">
          <button
            onClick={() => setBrowserTab('studio')}
            className={`py-1.5 text-[11px] font-semibold rounded transition-colors whitespace-nowrap ${
              browserTab === 'studio' ? 'bg-[#8B5CF6] text-white' : 'text-[#A8A2B8] hover:text-white'
            }`}
          >
            Modules
          </button>
          <button
            onClick={() => setBrowserTab('library')}
            className={`py-1.5 text-[11px] font-semibold rounded transition-colors whitespace-nowrap ${
              browserTab === 'library' ? 'bg-[#8B5CF6] text-white' : 'text-[#A8A2B8] hover:text-white'
            }`}
          >
            Library
          </button>
          <button
            onClick={() => setBrowserTab('files')}
            className={`py-1.5 text-[11px] font-semibold rounded transition-colors whitespace-nowrap ${
              browserTab === 'files' ? 'bg-[#8B5CF6] text-white' : 'text-[#A8A2B8] hover:text-white'
            }`}
          >
            Project
          </button>
        </div>
      </div>

      {/* Tab 1: Studio Modules Navigation */}
      {browserTab === 'studio' && (
        <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-0.5">
          <div className="px-2 pt-1 pb-2 text-[11px] font-medium text-[#A8A2B8]">
            Studio Workspaces
          </div>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeModule === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSelectModule(item.id)}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors text-left ${
                  active
                    ? 'bg-[#8B5CF6]/20 text-white border border-[#8B5CF6]/40'
                    : 'text-[#C4BFD4] hover:bg-[#1A1922] hover:text-white border border-transparent'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#C4B5FD]' : 'text-[#8B84A3]'}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}

          <div className="mt-4 pt-3 border-t border-[#2A2735] px-2">
            <div className="text-[11px] font-medium text-[#A8A2B8] mb-2">Local Projects</div>
            <div className="flex flex-col gap-1">
              {projects.slice(0, 6).map((p) => {
                const isCurrent = project?.id === p.id;
                return (
                  <button
                    key={p.id}
                    onClick={() => onOpenProject(p.id)}
                    className={`w-full text-left px-2 py-1.5 rounded text-xs transition-colors ${
                      isCurrent
                        ? 'bg-[#1E1D26] text-[#F472B6] font-semibold'
                        : 'text-[#A8A2B8] hover:bg-[#1A1922] hover:text-white'
                    }`}
                  >
                    <div className="truncate">{p.name}</div>
                    <div className="text-[10px] text-[#7E7893] font-mono tabular-nums">
                      {p.trackCount} tracks · {p.bpm} BPM
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Sound Library (Module 12) */}
      {browserTab === 'library' && (
        <div className="flex-1 flex flex-col overflow-hidden p-2.5 gap-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-white flex items-center gap-1.5">
              <Library className="w-3.5 h-3.5 text-[#C4B5FD]" />
              Sound Library
            </span>
            <button
              onClick={() => fileInputRef.current?.click()}
              className="px-2 py-1 rounded bg-[#1E1D26] hover:bg-[#2A2738] border border-[#2A2735] text-[11px] font-medium text-[#C4B5FD] flex items-center gap-1"
            >
              <Upload className="w-3 h-3" />
              Import
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportLibraryFile(file);
                e.target.value = '';
              }}
            />
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#7E7893] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search local samples..."
              className="w-full bg-[#09090B] border border-[#2A2735] rounded-md pl-8 pr-2.5 py-1.5 text-xs text-white placeholder-[#6D6782] focus:outline-none focus:border-[#8B5CF6]"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {categories.map((cat) => (
              <button
                key={cat}
                onClick={() => setCategory(cat)}
                className={`px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                  category === cat
                    ? 'bg-[#8B5CF6] text-white'
                    : 'bg-[#16161C] text-[#A8A2B8] hover:text-white'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto flex flex-col gap-1 pr-0.5">
            {filteredAssets.length === 0 ? (
              <div className="text-xs text-[#7E7893] py-6 text-center">
                No matching local audio assets.
              </div>
            ) : (
              filteredAssets.map((asset) => (
                <div
                  key={asset.id}
                  className="p-2 rounded-md bg-[#16161C] border border-[#2A2735] hover:border-[#493E66] transition-colors flex flex-col gap-1.5"
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[#F8F7FA] truncate capitalize">
                        {asset.name}
                      </div>
                      <div className="text-[10px] text-[#8B84A3] font-mono tabular-nums">
                        {asset.category} · {asset.duration > 0 ? `${asset.duration}s` : 'Audio'} · {(asset.sizeBytes / 1024).toFixed(0)} KB
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => onPreviewLibraryAsset(asset)}
                      className="flex-1 py-1 rounded bg-[#1E1D26] hover:bg-[#2A2738] text-[11px] text-[#C4B5FD] flex items-center justify-center gap-1"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      Preview
                    </button>
                    <button
                      onClick={() => onAddLibraryAssetToTimeline(asset)}
                      disabled={!project}
                      className="flex-1 py-1 rounded bg-[#8B5CF6]/20 hover:bg-[#8B5CF6]/35 text-[11px] font-medium text-white flex items-center justify-center gap-1 disabled:opacity-40"
                    >
                      <Plus className="w-3 h-3" />
                      Add Clip
                    </button>
                    {asset.category === 'Imported' && (
                      <button
                        onClick={() => onDeleteLibraryAsset(asset.fileName)}
                        className="p-1 rounded hover:bg-[#FB7185]/20 text-[#8B84A3] hover:text-[#FB7185]"
                        title="Remove from library"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Local Project Folder Tree */}
      {browserTab === 'files' && (
        <div className="flex-1 overflow-y-auto p-2.5 flex flex-col gap-3">
          {!project ? (
            <div className="text-xs text-[#7E7893]">No project opened.</div>
          ) : (
            <>
              <div className="text-xs">
                <div className="text-[#A8A2B8] text-[11px] mb-1">Local Directory</div>
                <div className="font-mono text-[11px] text-[#C4B5FD] bg-[#09090B] border border-[#2A2735] rounded px-2 py-1.5 break-all">
                  SoundForgeProjects/{project.id}/
                </div>
              </div>

              <div>
                <div className="text-[11px] font-semibold text-[#A8A2B8] mb-1.5">
                  audio/ ({projectAudioFiles.length})
                </div>
                <div className="flex flex-col gap-1">
                  {projectAudioFiles.length === 0 ? (
                    <div className="text-[11px] text-[#7E7893]">No audio stems yet.</div>
                  ) : (
                    projectAudioFiles.map((f) => (
                      <div
                        key={f.fileName}
                        className="flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[#16161C] border border-[#2A2735] text-xs"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <FileAudio className="w-3.5 h-3.5 text-[#F472B6] shrink-0" />
                          <span className="truncate text-[11px] text-[#F8F7FA]">{f.fileName}</span>
                        </div>
                        <button
                          onClick={() => onAddProjectFileToTimeline(f.fileName)}
                          className="text-[10px] px-1.5 py-0.5 rounded bg-[#8B5CF6]/20 hover:bg-[#8B5CF6]/40 text-[#C4B5FD] shrink-0"
                          title="Insert onto selected track"
                        >
                          + Place
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div>
                <div className="text-[11px] font-semibold text-[#A8A2B8] mb-1">Metadata & Recovery</div>
                <div className="text-[11px] text-[#8B84A3] space-y-1 font-mono">
                  <div>project.json · Active</div>
                  <div>project.backup.json · Synced</div>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </aside>
  );
};
