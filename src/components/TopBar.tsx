import { Download, Film, Mic, Redo2, SlidersHorizontal, Undo2 } from "lucide-react";
import type { WorkspaceMode } from "../types/studio";

interface TopBarProps {
  mode: WorkspaceMode;
  onModeChange: (mode: WorkspaceMode) => void;
  projectTitle: string;
  isRecording: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onOpenPresets: () => void;
  onOpenExport: () => void;
}

export function TopBar({
  mode,
  onModeChange,
  projectTitle,
  isRecording,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onOpenPresets,
  onOpenExport,
}: TopBarProps) {
  return (
    <header className="h-12 px-4 border-b border-white/10 bg-[#0d0f13] flex items-center justify-between gap-4 shrink-0 select-none">
      {/* Zone 1: Brand & Active Project */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <span className="w-6 h-6 rounded-md bg-[#22c55e] text-[#09110c] flex items-center justify-center font-bold text-xs tracking-tight">
            B
          </span>
          <span className="text-sm font-semibold tracking-tight text-[#eceae2] whitespace-nowrap">
            Booth
          </span>
        </div>
        <span className="text-white/20 text-xs" aria-hidden="true">
          /
        </span>
        <span className="text-xs text-[#9ca3af] truncate max-w-[220px] font-medium">
          {projectTitle}
        </span>
        {isRecording && (
          <span className="inline-flex items-center gap-1.5 text-xs font-mono tabular-nums text-[#ef4444] shrink-0">
            <span className="w-2 h-2 rounded-full bg-[#ef4444] animate-pulse" />
            REC
          </span>
        )}
      </div>

      {/* Zone 2: DaVinci / OpenScreen Mode Switcher */}
      <nav
        aria-label="Studio workspace"
        className="flex items-center gap-1 p-1 rounded-lg bg-[#161920] border border-white/8 shrink-0"
      >
        <button
          type="button"
          onClick={() => onModeChange("media")}
          className={`px-3 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
            mode === "media"
              ? "bg-[#252a35] text-[#eceae2]"
              : "text-[#9ca3af] hover:text-[#eceae2]"
          }`}
        >
          <Film className="w-3.5 h-3.5" />
          Media
        </button>
        <button
          type="button"
          onClick={() => onModeChange("record")}
          className={`px-3 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
            mode === "record"
              ? "bg-[#252a35] text-[#eceae2]"
              : "text-[#9ca3af] hover:text-[#eceae2]"
          }`}
        >
          <Mic className="w-3.5 h-3.5" />
          Record
        </button>
        <button
          type="button"
          onClick={() => onModeChange("edit")}
          className={`px-3 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
            mode === "edit"
              ? "bg-[#252a35] text-[#eceae2]"
              : "text-[#9ca3af] hover:text-[#eceae2]"
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          Edit
        </button>
      </nav>

      {/* Zone 3: History, Presets & Primary Export */}
      <div className="flex items-center gap-2 shrink-0">
        {mode === "edit" && (
          <>
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              title="Undo"
              className="p-1.5 rounded-md text-[#9ca3af] hover:text-[#eceae2] hover:bg-white/5 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              title="Redo"
              className="p-1.5 rounded-md text-[#9ca3af] hover:text-[#eceae2] hover:bg-white/5 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >
              <Redo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onOpenPresets}
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-[#d1d5db] hover:text-white bg-[#161920] border border-white/10 hover:border-white/20 transition-colors whitespace-nowrap shrink-0"
            >
              Presets
            </button>
          </>
        )}
        <button
          type="button"
          onClick={onOpenExport}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold bg-[#22c55e] hover:bg-[#16a34a] text-[#07110a] transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          Export
        </button>
      </div>
    </header>
  );
}
