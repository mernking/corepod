import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Sparkles, X } from "lucide-react";
import type {
  AudioClip,
  EditorProject,
  SessionInfo,
  VideoClip,
  WorkspaceMode,
} from "./types/studio";
import { TopBar } from "./components/TopBar";
import { MediaPool } from "./components/MediaPool";
import { RecordStudio } from "./components/RecordStudio";
import { EditorWorkspace } from "./components/EditorWorkspace";
import { ExportModal } from "./components/ExportModal";
import {
  STUDIO_PRESETS,
  buildProjectFromSession,
  type StudioPresetBundle,
} from "./lib/projectPresets";
import { decodeAudioPeaks, syntheticPeaks } from "./lib/audioEngine";

const MAX_HISTORY = 40;

async function hydrateSessionProject(session: SessionInfo): Promise<EditorProject> {
  const base = buildProjectFromSession(session);
  const hydratedAudio = await Promise.all(
    base.audioClips.map(async (clip) => {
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
  const maxDur = Math.max(
    base.durationSec,
    ...hydratedAudio.map((a) => a.startSec + a.durationSec),
  );
  return {
    ...base,
    durationSec: Number(maxDur.toFixed(2)),
    audioClips: hydratedAudio,
  };
}

export function App() {
  const initialMode = useMemo<WorkspaceMode>(() => {
    const params = new URLSearchParams(window.location.search);
    if (
      params.has("as") ||
      params.has("role") ||
      params.has("pair") ||
      params.has("room")
    ) {
      return "record";
    }
    return "edit";
  }, []);

  const [mode, setMode] = useState<WorkspaceMode>(initialMode);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [isRecording, setIsRecording] = useState(false);
  const [showPresets, setShowPresets] = useState(false);
  const [showExport, setShowExport] = useState(false);

  const [project, setProject] = useState<EditorProject>(() =>
    buildProjectFromSession(null),
  );
  const [past, setPast] = useState<EditorProject[]>([]);
  const [future, setFuture] = useState<EditorProject[]>([]);

  const fetchSessions = useCallback(async (): Promise<SessionInfo[]> => {
    try {
      const res = await fetch("/api/sessions");
      if (!res.ok) return [];
      const list = (await res.json()) as SessionInfo[];
      setSessions(list);
      return list;
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    let active = true;
    void fetchSessions().then(async (list) => {
      if (!active || list.length === 0) return;
      // Hydrate latest recorded session into editor timeline if user hasn't edited yet
      const hydrated = await hydrateSessionProject(list[0]);
      if (!active) return;
      setProject((prev) => (prev.id === "proj-default" ? hydrated : prev));
    });
    return () => {
      active = false;
    };
  }, [fetchSessions]);

  const updateProject = useCallback((next: EditorProject) => {
    setProject((prev) => {
      if (prev === next) return prev;
      setPast((h) => [...h.slice(-(MAX_HISTORY - 1)), prev]);
      setFuture([]);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    setPast((h) => {
      if (h.length === 0) return h;
      const previous = h[h.length - 1];
      setProject((curr) => {
        setFuture((f) => [curr, ...f.slice(0, MAX_HISTORY - 1)]);
        return previous;
      });
      return h.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f;
      const next = f[0];
      setProject((curr) => {
        setPast((h) => [...h.slice(-(MAX_HISTORY - 1)), curr]);
        return next;
      });
      return f.slice(1);
    });
  }, []);

  const openSessionInEditor = useCallback(async (session: SessionInfo) => {
    const hydrated = await hydrateSessionProject(session);
    setPast([]);
    setFuture([]);
    setProject(hydrated);
    setMode("edit");
  }, []);

  const handleImportProject = useCallback((imported: EditorProject) => {
    setPast([]);
    setFuture([]);
    setProject(imported);
    setMode("edit");
  }, []);

  const handleSessionRecorded = useCallback((session: SessionInfo) => {
    setSessions((prev) => {
      const rest = prev.filter((s) => s.id !== session.id);
      return [session, ...rest];
    });
  }, []);

  const handleImportMediaToCurrent = useCallback(
    async (file: File, kind: "video" | "audio") => {
      const objectUrl = URL.createObjectURL(file);
      const idSuffix = Math.random().toString(36).slice(2, 7);

      if (kind === "video") {
        const probe = document.createElement("video");
        probe.src = objectUrl;
        probe.preload = "metadata";
        const dur = await new Promise<number>((resolve) => {
          probe.onloadedmetadata = () =>
            resolve(Number.isFinite(probe.duration) && probe.duration > 0 ? probe.duration : 15);
          probe.onerror = () => resolve(15);
        });
        const newVideo: VideoClip = {
          id: `vc-imp-${idSuffix}`,
          trackIndex: project.videoClips.length > 0 ? 1 : 0,
          label: file.name.replace(/\.[^.]+$/, ""),
          role: "host",
          srcUrl: objectUrl,
          startSec: 0,
          durationSec: Number(dur.toFixed(2)),
          inSec: 0,
          outSec: Number(dur.toFixed(2)),
          color: project.videoClips.length % 2 === 0 ? "#3b82f6" : "#8b5cf6",
        };
        const decoded = await decodeAudioPeaks(objectUrl, 160);
        const newAudio: AudioClip = {
          id: `ac-imp-${idSuffix}`,
          trackIndex: Math.min(2, project.audioClips.length),
          label: `${file.name.replace(/\.[^.]+$/, "")} (Audio)`,
          role: "host",
          srcUrl: objectUrl,
          startSec: 0,
          durationSec: Number(dur.toFixed(2)),
          inSec: 0,
          outSec: Number(dur.toFixed(2)),
          peaks: decoded.peaks.length ? decoded.peaks : syntheticPeaks(160, 5),
          gainDb: 0,
          pan: 0,
          eqLow: 0,
          eqMid: 0,
          eqHigh: 0,
          compressor: true,
          noiseGate: false,
          muted: false,
          solo: false,
        };
        updateProject({
          ...project,
          durationSec: Math.max(project.durationSec, Number(dur.toFixed(2))),
          videoClips: [...project.videoClips, newVideo],
          audioClips: [...project.audioClips, newAudio],
        });
      } else {
        const decoded = await decodeAudioPeaks(objectUrl, 160);
        const dur = decoded.durationSec > 0 ? decoded.durationSec : 15;
        const newAudio: AudioClip = {
          id: `ac-imp-${idSuffix}`,
          trackIndex: Math.min(2, project.audioClips.length),
          label: file.name.replace(/\.[^.]+$/, ""),
          role: "guest",
          srcUrl: objectUrl,
          startSec: 0,
          durationSec: Number(dur.toFixed(2)),
          inSec: 0,
          outSec: Number(dur.toFixed(2)),
          peaks: decoded.peaks,
          gainDb: 0,
          pan: 0,
          eqLow: 0,
          eqMid: 0,
          eqHigh: 0,
          compressor: true,
          noiseGate: false,
          muted: false,
          solo: false,
        };
        updateProject({
          ...project,
          durationSec: Math.max(project.durationSec, Number(dur.toFixed(2))),
          audioClips: [...project.audioClips, newAudio],
        });
      }
      setMode("edit");
    },
    [project, updateProject],
  );

  const applyPreset = (bundle: StudioPresetBundle) => {
    updateProject({
      ...project,
      composition: {
        ...project.composition,
        ...bundle.composition,
      },
      colorGrade: bundle.colorGrade ? { ...bundle.colorGrade } : project.colorGrade,
    });
    setShowPresets(false);
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0b0c10] text-[#eceae2] overflow-hidden">
      <TopBar
        mode={mode}
        onModeChange={setMode}
        projectTitle={project.title}
        isRecording={isRecording}
        canUndo={past.length > 0}
        canRedo={future.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onOpenPresets={() => setShowPresets(true)}
        onOpenExport={() => setShowExport(true)}
      />

      {mode === "media" && (
        <MediaPool
          sessions={sessions}
          onRefreshSessions={() => void fetchSessions()}
          onOpenSessionInEditor={(s) => void openSessionInEditor(s)}
          onImportProject={handleImportProject}
          onImportMediaToCurrent={(file, kind) =>
            void handleImportMediaToCurrent(file, kind)
          }
          onStartNewRecording={() => setMode("record")}
        />
      )}

      {mode === "record" && (
        <RecordStudio
          onSessionRecorded={handleSessionRecorded}
          onOpenTakeInEditor={(s) => void openSessionInEditor(s)}
          onRecordingStateChange={setIsRecording}
          onRefreshSessions={fetchSessions}
        />
      )}

      {mode === "edit" && (
        <EditorWorkspace project={project} onChangeProject={updateProject} />
      )}

      {/* Presets Picker Modal */}
      {showPresets && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShowPresets(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl bg-[#12151c] border border-white/15 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#22c55e]" />
                <h2 className="text-sm font-semibold text-[#eceae2]">
                  Studio Frame & Color Presets
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowPresets(false)}
                className="p-1 rounded text-[#8e929b] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {STUDIO_PRESETS.map((bundle) => {
                const active =
                  project.composition.aspectRatio === bundle.composition.aspectRatio &&
                  project.composition.layoutMode === bundle.composition.layoutMode &&
                  project.composition.backgroundId ===
                    (bundle.composition.backgroundId ?? project.composition.backgroundId);
                return (
                  <button
                    key={bundle.id}
                    type="button"
                    onClick={() => applyPreset(bundle)}
                    className={`p-3.5 rounded-lg border text-left transition-colors ${
                      active
                        ? "bg-[#1b2420] border-[#22c55e]/60"
                        : "bg-[#161a23] border-white/10 hover:border-white/25"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#eceae2]">
                        {bundle.name}
                      </span>
                      {active && <Check className="w-3.5 h-3.5 text-[#22c55e]" />}
                    </div>
                    <p className="text-[11px] text-[#8e929b] mt-1 leading-relaxed">
                      {bundle.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {showExport && (
        <ExportModal project={project} onClose={() => setShowExport(false)} />
      )}
    </div>
  );
}

export default App;
