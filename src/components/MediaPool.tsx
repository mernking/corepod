import { useRef, useState } from "react";
import {
  FileAudio,
  Film,
  FolderOpen,
  Play,
  Plus,
  Scissors,
  Square,
  Upload,
} from "lucide-react";
import type { EditorProject, SessionInfo } from "../types/studio";
import { audioEngine, decodeAudioPeaks } from "../lib/audioEngine";
import { buildProjectFromSession } from "../lib/projectPresets";

interface MediaPoolProps {
  sessions: SessionInfo[];
  onRefreshSessions: () => void;
  onOpenSessionInEditor: (session: SessionInfo) => void;
  onImportProject: (project: EditorProject) => void;
  onImportMediaToCurrent: (file: File, kind: "video" | "audio") => void;
  onStartNewRecording: () => void;
}

export function MediaPool({
  sessions,
  onRefreshSessions,
  onOpenSessionInEditor,
  onImportProject,
  onImportMediaToCurrent,
  onStartNewRecording,
}: MediaPoolProps) {
  const [selectedId, setSelectedId] = useState<string | null>(
    sessions[0]?.id ?? null,
  );
  const [playingUrl, setPlayingUrl] = useState<string | null>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);

  const selected = sessions.find((s) => s.id === selectedId) ?? sessions[0] ?? null;

  const togglePlay = async (url: string) => {
    if (playingUrl === url) {
      audioEngine.stopPreview();
      setPlayingUrl(null);
      return;
    }
    setPlayingUrl(url);
    await audioEngine.playUrl(url);
  };

  const handleMediaFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isVideo = file.type.startsWith("video/") || /\.(mp4|webm|mov)$/i.test(file.name);
    onImportMediaToCurrent(file, isVideo ? "video" : "audio");
    e.target.value = "";
  };

  const handleProjectFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as EditorProject;
      if (parsed && Array.isArray(parsed.audioClips) && parsed.composition) {
        onImportProject(parsed);
      }
    } catch {
      // ignore invalid project json
    }
    e.target.value = "";
  };

  const handleOpenInEditor = async (session: SessionInfo) => {
    const proj = buildProjectFromSession(session);
    // Decode real waveform peaks for audio clips when available
    const updatedAudio = await Promise.all(
      proj.audioClips.map(async (clip) => {
        if (!clip.srcUrl) return clip;
        const decoded = await decodeAudioPeaks(clip.srcUrl, 160);
        return {
          ...clip,
          peaks: decoded.peaks,
          durationSec: decoded.durationSec > 0 ? decoded.durationSec : clip.durationSec,
          outSec: decoded.durationSec > 0 ? decoded.durationSec : clip.outSec,
        };
      }),
    );
    onImportProject({ ...proj, audioClips: updatedAudio });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row bg-[#0b0c10] text-[#eceae2]">
      {/* Left: Media Pool Bins & Import */}
      <aside className="w-full lg:w-80 border-b lg:border-b-0 lg:border-r border-white/10 bg-[#111318] flex flex-col shrink-0">
        <div className="p-4 border-b border-white/10 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#eceae2]">Media Pool</h2>
            <p className="text-xs text-[#8e929b] mt-0.5">
              Recorded takes and imported stems
            </p>
          </div>
          <button
            type="button"
            onClick={onRefreshSessions}
            className="px-2.5 py-1 rounded text-xs text-[#d1d5db] bg-[#1a1e26] border border-white/10 hover:border-white/20"
          >
            Refresh
          </button>
        </div>

        <div className="p-3 grid grid-cols-2 gap-2 border-b border-white/10">
          <button
            type="button"
            onClick={() => mediaInputRef.current?.click()}
            className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium bg-[#1a1e26] hover:bg-[#232834] border border-white/10 text-[#eceae2]"
          >
            <Upload className="w-3.5 h-3.5 text-[#22c55e]" />
            Import Media
          </button>
          <button
            type="button"
            onClick={() => projectInputRef.current?.click()}
            className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium bg-[#1a1e26] hover:bg-[#232834] border border-white/10 text-[#eceae2]"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[#7c5cff]" />
            Load Project
          </button>
          <input
            ref={mediaInputRef}
            type="file"
            accept="video/*,audio/*,.webm,.mp4,.wav,.mp3"
            className="hidden"
            onChange={handleMediaFile}
          />
          <input
            ref={projectInputRef}
            type="file"
            accept=".json,.boothproj.json"
            className="hidden"
            onChange={handleProjectFile}
          />
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {sessions.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#8e929b]">
              No takes recorded yet. Switch to Record to capture video and voice tracks.
            </div>
          ) : (
            sessions.map((s) => {
              const isSelected = selected?.id === s.id;
              const videoCount = s.tracks.filter(
                (t) => t.kind === "video" || t.file.endsWith(".webm"),
              ).length;
              const audioCount = s.tracks.filter(
                (t) => t.kind !== "video" && t.role !== "mix" && !t.file.endsWith(".webm"),
              ).length;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelectedId(s.id)}
                  className={`w-full text-left p-3 rounded-lg border transition-colors ${
                    isSelected
                      ? "bg-[#1b2029] border-[#22c55e]/50"
                      : "bg-transparent border-transparent hover:bg-white/5"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#eceae2]">
                      Take · {new Date(s.started_unix_ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-[#8e929b]">
                      {formatMs(s.duration_ms)}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-[#8e929b]">
                    <span>{videoCount} video</span>
                    <span aria-hidden="true">·</span>
                    <span>{audioCount} audio</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {(s.sample_rate / 1000).toFixed(0)}kHz
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="p-3 border-t border-white/10">
          <button
            type="button"
            onClick={onStartNewRecording}
            className="w-full py-2 px-3 rounded-md text-xs font-semibold bg-[#22c55e] hover:bg-[#16a34a] text-[#07110a] flex items-center justify-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            New Studio Recording
          </button>
        </div>
      </aside>

      {/* Right: Selected Take Inspector & Stems */}
      <section className="flex-1 min-w-0 p-6 overflow-y-auto">
        {selected ? (
          <div className="max-w-4xl mx-auto space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-white/10">
              <div>
                <h1 className="text-xl font-semibold text-[#eceae2]">
                  Session {selected.id}
                </h1>
                <p className="text-xs text-[#8e929b] mt-1 font-mono tabular-nums">
                  Duration {formatMs(selected.duration_ms)} · {selected.sample_rate} Hz PCM · {selected.tracks.length} tracks
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleOpenInEditor(selected)}
                  className="px-4 py-2 rounded-md text-xs font-semibold bg-[#7c5cff] hover:bg-[#6a48f5] text-white flex items-center gap-1.5"
                >
                  <Scissors className="w-3.5 h-3.5" />
                  Open in Editor
                </button>
              </div>
            </div>

            {/* Video Tracks Preview */}
            {selected.tracks.some((t) => t.kind === "video" || t.file.endsWith(".webm")) && (
              <div className="space-y-3">
                <h3 className="text-xs font-semibold text-[#9ca3af] uppercase tracking-wider">
                  Video Streams
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {selected.tracks
                    .filter((t) => t.kind === "video" || t.file.endsWith(".webm"))
                    .map((track) => {
                      const url = `/api/sessions/${selected.id}/${track.file}`;
                      return (
                        <div
                          key={track.id}
                          className="rounded-lg bg-[#14171f] border border-white/10 overflow-hidden"
                        >
                          <video
                            src={url}
                            controls
                            className="w-full aspect-video bg-black object-cover"
                          />
                          <div className="px-3 py-2 flex items-center justify-between text-xs">
                            <span className="font-medium text-[#eceae2] flex items-center gap-1.5">
                              <Film className="w-3.5 h-3.5 text-[#7c5cff]" />
                              {track.name} ({track.role})
                            </span>
                            <a
                              href={url}
                              download={`${selected.id}_${track.file}`}
                              className="text-[#22c55e] hover:underline"
                            >
                              Save WebM
                            </a>
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}

            {/* Audio Stems */}
            <div className="space-y-3">
              <h3 className="text-xs font-semibold text-[#9ca3af] uppercase tracking-wider">
                Audio Tracks & Mix
              </h3>
              <div className="divide-y divide-white/8 rounded-lg border border-white/10 bg-[#14171f]">
                {selected.tracks
                  .filter((t) => t.kind !== "video" && !t.file.endsWith(".webm"))
                  .map((track) => {
                    const url = `/api/sessions/${selected.id}/${track.file}`;
                    const isPlaying = playingUrl === url;
                    return (
                      <div
                        key={track.id}
                        className="px-4 py-3 flex items-center justify-between gap-4"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <button
                            type="button"
                            onClick={() => void togglePlay(url)}
                            className="w-8 h-8 rounded-md bg-[#1f2430] hover:bg-[#2a3140] flex items-center justify-center text-[#22c55e] shrink-0"
                          >
                            {isPlaying ? (
                              <Square className="w-3.5 h-3.5 fill-current" />
                            ) : (
                              <Play className="w-3.5 h-3.5 fill-current" />
                            )}
                          </button>
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[#eceae2] truncate flex items-center gap-2">
                              <FileAudio className="w-3.5 h-3.5 text-[#22c55e] shrink-0" />
                              {track.name}
                            </div>
                            <div className="text-[11px] text-[#8e929b]">
                              {track.role === "mix" ? "Master Mixdown" : `Isolated ${track.role} track`} · {track.file}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <a
                            href={url}
                            download={`${selected.id}_${track.file}`}
                            className="px-2.5 py-1 rounded text-xs font-medium bg-[#1f2430] hover:bg-[#2a3140] text-[#eceae2] border border-white/10"
                          >
                            Save WAV
                          </a>
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>
        ) : (
          <div className="h-full flex flex-col items-center justify-center text-center p-8">
            <Film className="w-10 h-10 text-[#4b5563] mb-3" />
            <h2 className="text-sm font-semibold text-[#eceae2]">
              No Recording Selected
            </h2>
            <p className="text-xs text-[#8e929b] max-w-sm mt-1">
              Record a session in the Studio tab or import local video and audio files to assemble an edit.
            </p>
            <button
              type="button"
              onClick={() => onOpenSessionInEditor}
              className="hidden"
            />
          </div>
        )}
      </section>
    </div>
  );
}

function formatMs(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
