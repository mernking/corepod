import { useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Clock,
  FileText,
  Gauge,
  LayoutTemplate,
  MousePointer,
  Music,
  Palette,
  Pause,
  Play,
  Plus,
  Scissors,
  SkipBack,
  Sliders,
  Trash2,
  Volume2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type {
  AudioClip,
  EditorProject,
  EditorTool,
  InspectorTab,
  VideoClip,
} from "../types/studio";
import { renderCompositeFrame } from "../lib/compositor";
import {
  BACKGROUND_SWATCHES,
  COLOR_GRADE_PRESETS,
} from "../lib/projectPresets";

interface EditorWorkspaceProps {
  project: EditorProject;
  onChangeProject: (next: EditorProject) => void;
}

export function EditorWorkspace({
  project,
  onChangeProject,
}: EditorWorkspaceProps) {
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [tool, setTool] = useState<EditorTool>("select");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("composition");
  const [timelineZoom, setTimelineZoom] = useState(1);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(
    project.audioClips[0]?.id ?? project.videoClips[0]?.id ?? null,
  );
  const [selectedZoomId, setSelectedZoomId] = useState<string | null>(
    project.zoomRegions[0]?.id ?? null,
  );
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(
    project.annotations[0]?.id ?? null,
  );

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const primaryVideoRef = useRef<HTMLVideoElement | null>(null);
  const secondaryVideoRef = useRef<HTMLVideoElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const activeAudioNodesRef = useRef<AudioBufferSourceNode[]>([]);
  const audioInputRef = useRef<HTMLInputElement>(null);

  // Sync hidden video elements to clip srcUrls
  const primaryClip = project.videoClips.find((c) => c.trackIndex === 0) ?? null;
  const secondaryClip = project.videoClips.find((c) => c.trackIndex === 1) ?? null;
  const primarySrc = primaryClip?.srcUrl ?? null;
  const secondarySrc = secondaryClip?.srcUrl ?? null;
  const [videoReadyTick, setVideoReadyTick] = useState(0);

  useEffect(() => {
    if (!primarySrc) {
      primaryVideoRef.current = null;
      return;
    }
    const v = document.createElement("video");
    v.crossOrigin = "anonymous";
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.src = primarySrc;
    v.onloadeddata = () => setVideoReadyTick((t) => t + 1);
    primaryVideoRef.current = v;
    return () => {
      v.onloadeddata = null;
      v.pause();
      v.src = "";
    };
  }, [primarySrc]);

  useEffect(() => {
    if (!secondarySrc) {
      secondaryVideoRef.current = null;
      return;
    }
    const v = document.createElement("video");
    v.crossOrigin = "anonymous";
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.src = secondarySrc;
    v.onloadeddata = () => setVideoReadyTick((t) => t + 1);
    secondaryVideoRef.current = v;
    return () => {
      v.onloadeddata = null;
      v.pause();
      v.src = "";
    };
  }, [secondarySrc]);

  // Speed multiplier at playhead
  const speedAtPlayhead = useMemo(() => {
    const seg = project.speedSegments.find(
      (s) => playhead >= s.startSec && playhead <= s.startSec + s.durationSec,
    );
    return seg?.rate ?? 1;
  }, [project.speedSegments, playhead]);

  // Playback loop (advances playhead & syncs videos)
  useEffect(() => {
    if (!playing) {
      primaryVideoRef.current?.pause();
      secondaryVideoRef.current?.pause();
      activeAudioNodesRef.current.forEach((n) => {
        try {
          n.stop();
        } catch {
          // ignore
        }
      });
      activeAudioNodesRef.current = [];
      return;
    }

    if (primaryVideoRef.current && primaryClip) {
      const targetTime = Math.max(0, primaryClip.inSec + (playhead - primaryClip.startSec));
      primaryVideoRef.current.currentTime = targetTime;
      primaryVideoRef.current.playbackRate = speedAtPlayhead;
      void primaryVideoRef.current.play().catch(() => {});
    }
    if (secondaryVideoRef.current && secondaryClip) {
      const targetTime = Math.max(0, secondaryClip.inSec + (playhead - secondaryClip.startSec));
      secondaryVideoRef.current.currentTime = targetTime;
      secondaryVideoRef.current.playbackRate = speedAtPlayhead;
      void secondaryVideoRef.current.play().catch(() => {});
    }

    // Start DAW audio playback with per-track EQ, Gain, Pan, Mute/Solo
    void startDawPlayback(playhead);

    let last = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setPlayhead((prev) => {
        const next = prev + dt * speedAtPlayhead;
        if (next >= project.durationSec) {
          setPlaying(false);
          return 0;
        }
        return next;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  const startDawPlayback = async (atSec: number) => {
    activeAudioNodesRef.current.forEach((n) => {
      try {
        n.stop();
      } catch {
        // ignore
      }
    });
    activeAudioNodesRef.current = [];
    try {
      if (!audioCtxRef.current) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        audioCtxRef.current = new AudioCtx({ sampleRate: 48000 });
      }
      const ctx = audioCtxRef.current;
      if (ctx.state !== "running") await ctx.resume();
      const anySolo = project.audioClips.some((c) => c.solo);

      for (const clip of project.audioClips) {
        if (!clip.srcUrl) continue;
        if (clip.muted || (anySolo && !clip.solo)) continue;
        if (atSec >= clip.startSec + clip.durationSec) continue;
        const resp = await fetch(clip.srcUrl);
        if (!resp.ok) continue;
        const arr = await resp.arrayBuffer();
        const buf = await ctx.decodeAudioData(arr.slice(0));

        const src = ctx.createBufferSource();
        src.buffer = buf;

        const low = ctx.createBiquadFilter();
        low.type = "lowshelf";
        low.frequency.value = 120;
        low.gain.value = clip.eqLow;

        const mid = ctx.createBiquadFilter();
        mid.type = "peaking";
        mid.frequency.value = 1200;
        mid.gain.value = clip.eqMid;

        const high = ctx.createBiquadFilter();
        high.type = "highshelf";
        high.frequency.value = 6000;
        high.gain.value = clip.eqHigh;

        const gain = ctx.createGain();
        gain.gain.value = Math.pow(10, clip.gainDb / 20);

        const pan = ctx.createStereoPanner();
        pan.pan.value = clip.pan;

        src.connect(low);
        low.connect(mid);
        mid.connect(high);
        high.connect(gain);
        gain.connect(pan);
        pan.connect(ctx.destination);

        const offsetInClip = Math.max(0, atSec - clip.startSec);
        const startOffset = clip.inSec + offsetInClip;
        const remaining = Math.max(0.05, clip.durationSec - offsetInClip);
        const delay = Math.max(0, clip.startSec - atSec);
        src.start(ctx.currentTime + delay, startOffset, remaining);
        activeAudioNodesRef.current.push(src);
      }
    } catch {
      // ignore playback decode failures
    }
  };

  // Render composite canvas whenever playhead or project changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (!playing) {
      if (primaryVideoRef.current && primaryVideoRef.current.readyState >= 1 && primaryClip) {
        primaryVideoRef.current.currentTime = Math.max(
          0,
          primaryClip.inSec + (playhead - primaryClip.startSec),
        );
      }
      if (secondaryVideoRef.current && secondaryVideoRef.current.readyState >= 1 && secondaryClip) {
        secondaryVideoRef.current.currentTime = Math.max(
          0,
          secondaryClip.inSec + (playhead - secondaryClip.startSec),
        );
      }
    }

    const peaksByTrack = project.audioClips.map((c) => c.peaks);
    renderCompositeFrame(ctx, canvas.width, canvas.height, project, playhead, {
      primaryVideo: primaryVideoRef.current,
      secondaryVideo: secondaryVideoRef.current,
      peaksByTrack,
    });
  }, [project, playhead, playing, videoReadyTick, primaryClip, secondaryClip]);

  // Keyboard shortcuts matching OpenScreen Studio + DaVinci Resolve
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT")
      ) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === "a" || e.key === "A") {
        addAnnotationAtPlayhead();
      } else if (e.key === "z" || e.key === "Z") {
        addZoomAtPlayhead();
      } else if (e.key === "s" || e.key === "S") {
        setTool((t) => (t === "razor" ? "select" : "razor"));
      } else if (e.key === "t" || e.key === "T") {
        trimSelectedAtPlayhead();
      } else if (e.key === "r" || e.key === "R") {
        addSpeedAtPlayhead();
      } else if (e.key === "m" || e.key === "M") {
        audioInputRef.current?.click();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const addAnnotationAtPlayhead = () => {
    const id = `ann-${Date.now()}`;
    onChangeProject({
      ...project,
      annotations: [
        ...project.annotations,
        {
          id,
          startSec: playhead,
          durationSec: Math.min(4, Math.max(1.5, project.durationSec - playhead)),
          text: "Speaker Note",
          subtext: "Edited in Booth",
          x: 0.08,
          y: 0.84,
          accentColor: "#22c55e",
        },
      ],
    });
    setSelectedAnnId(id);
    setInspectorTab("annotations");
  };

  const addZoomAtPlayhead = () => {
    const id = `zoom-${Date.now()}`;
    onChangeProject({
      ...project,
      zoomRegions: [
        ...project.zoomRegions,
        {
          id,
          startSec: playhead,
          durationSec: Math.min(3.5, Math.max(1.2, project.durationSec - playhead)),
          scale: 1.45,
          focusX: 0.5,
          focusY: 0.48,
        },
      ],
    });
    setSelectedZoomId(id);
    setInspectorTab("zoom");
  };

  const addSpeedAtPlayhead = () => {
    const id = `spd-${Date.now()}`;
    onChangeProject({
      ...project,
      speedSegments: [
        ...project.speedSegments,
        {
          id,
          startSec: playhead,
          durationSec: Math.min(4, Math.max(1.5, project.durationSec - playhead)),
          rate: 1.5,
        },
      ],
    });
  };

  const trimSelectedAtPlayhead = () => {
    if (!selectedClipId) return;
    const vIdx = project.videoClips.findIndex((c) => c.id === selectedClipId);
    if (vIdx >= 0) {
      const c = project.videoClips[vIdx];
      if (playhead > c.startSec + 0.3 && playhead < c.startSec + c.durationSec - 0.3) {
        const nextDur = playhead - c.startSec;
        const updated = [...project.videoClips];
        updated[vIdx] = { ...c, durationSec: nextDur, outSec: c.inSec + nextDur };
        onChangeProject({ ...project, videoClips: updated });
      }
      return;
    }
    const aIdx = project.audioClips.findIndex((c) => c.id === selectedClipId);
    if (aIdx >= 0) {
      const c = project.audioClips[aIdx];
      if (playhead > c.startSec + 0.3 && playhead < c.startSec + c.durationSec - 0.3) {
        const nextDur = playhead - c.startSec;
        const updated = [...project.audioClips];
        updated[aIdx] = { ...c, durationSec: nextDur, outSec: c.inSec + nextDur };
        onChangeProject({ ...project, audioClips: updated });
      }
    }
  };

  const splitClipAtTime = (clip: VideoClip | AudioClip, isVideo: boolean, splitSec: number) => {
    if (splitSec <= clip.startSec + 0.25 || splitSec >= clip.startSec + clip.durationSec - 0.25) {
      return;
    }
    const leftDur = splitSec - clip.startSec;
    const rightDur = clip.durationSec - leftDur;

    if (isVideo) {
      const vc = clip as VideoClip;
      const left: VideoClip = {
        ...vc,
        durationSec: leftDur,
        outSec: vc.inSec + leftDur,
      };
      const right: VideoClip = {
        ...vc,
        id: `${vc.id}_split_${Date.now()}`,
        startSec: splitSec,
        durationSec: rightDur,
        inSec: vc.inSec + leftDur,
        outSec: vc.outSec,
      };
      onChangeProject({
        ...project,
        videoClips: project.videoClips.flatMap((c) =>
          c.id === vc.id ? [left, right] : [c],
        ),
      });
    } else {
      const ac = clip as AudioClip;
      const ratio = Math.max(1, Math.floor((leftDur / ac.durationSec) * ac.peaks.length));
      const left: AudioClip = {
        ...ac,
        durationSec: leftDur,
        outSec: ac.inSec + leftDur,
        peaks: ac.peaks.slice(0, ratio),
      };
      const right: AudioClip = {
        ...ac,
        id: `${ac.id}_split_${Date.now()}`,
        startSec: splitSec,
        durationSec: rightDur,
        inSec: ac.inSec + leftDur,
        outSec: ac.outSec,
        peaks: ac.peaks.slice(ratio),
      };
      onChangeProject({
        ...project,
        audioClips: project.audioClips.flatMap((c) =>
          c.id === ac.id ? [left, right] : [c],
        ),
      });
    }
  };

  const handleImportAudioOverlay = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const id = `ac-import-${Date.now()}`;
    onChangeProject({
      ...project,
      audioClips: [
        ...project.audioClips,
        {
          id,
          trackIndex: Math.min(2, project.audioClips.length),
          label: file.name.replace(/\.[^.]+$/, ""),
          role: "music",
          srcUrl: url,
          startSec: playhead,
          durationSec: Math.min(12, project.durationSec),
          inSec: 0,
          outSec: Math.min(12, project.durationSec),
          peaks: new Array(120).fill(0.35),
          gainDb: -3,
          pan: 0,
          eqLow: 0,
          eqMid: 0,
          eqHigh: 0,
          compressor: false,
          noiseGate: false,
          muted: false,
          solo: false,
        },
      ],
    });
    setSelectedClipId(id);
    setInspectorTab("audio");
    e.target.value = "";
  };

  const handleTimelineScrub = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const sec = frac * project.durationSec;
    setPlayhead(sec);
  };

  const canvasDims = useMemo(() => {
    const ar = project.composition.aspectRatio;
    if (ar === "9:16") return { w: 540, h: 960 };
    if (ar === "1:1") return { w: 720, h: 720 };
    if (ar === "16:10") return { w: 960, h: 600 };
    return { w: 960, h: 540 };
  }, [project.composition.aspectRatio]);

  const selectedAudio = project.audioClips.find((c) => c.id === selectedClipId) ?? project.audioClips[0] ?? null;
  const selectedZoom = project.zoomRegions.find((z) => z.id === selectedZoomId) ?? project.zoomRegions[0] ?? null;
  const selectedAnn = project.annotations.find((a) => a.id === selectedAnnId) ?? project.annotations[0] ?? null;

  const updateSelectedAudio = (patch: Partial<AudioClip>) => {
    if (!selectedAudio) return;
    onChangeProject({
      ...project,
      audioClips: project.audioClips.map((c) =>
        c.id === selectedAudio.id ? { ...c, ...patch } : c,
      ),
    });
  };

  const pct = (sec: number) => `${(sec / Math.max(1, project.durationSec)) * 100}%`;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#0b0c10] text-[#eceae2] overflow-hidden select-none">
      {/* Upper Split: Program Monitor (Left/Center) + Inspector & Icon Rail (Right) */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row border-b border-white/10">
        {/* Program Monitor */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#090a0e]">
          <div className="flex-1 min-h-0 p-4 flex items-center justify-center overflow-hidden">
            <div className="relative h-full max-h-full max-w-full flex items-center justify-center">
              <canvas
                ref={canvasRef}
                width={canvasDims.w}
                height={canvasDims.h}
                onClick={(e) => {
                  if (inspectorTab !== "zoom" || !selectedZoom) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const fx = Math.max(0.1, Math.min(0.9, (e.clientX - rect.left) / rect.width));
                  const fy = Math.max(0.1, Math.min(0.9, (e.clientY - rect.top) / rect.height));
                  onChangeProject({
                    ...project,
                    zoomRegions: project.zoomRegions.map((z) =>
                      z.id === selectedZoom.id ? { ...z, focusX: fx, focusY: fy } : z,
                    ),
                  });
                }}
                className="max-h-full max-w-full rounded-lg shadow-2xl border border-white/10 object-contain cursor-crosshair"
              />
            </div>
          </div>

          {/* Monitor Transport Bar (matches OpenScreen Studio center bar) */}
          <div className="h-12 px-4 border-t border-white/8 bg-[#0e1015] flex items-center justify-between gap-4 shrink-0">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setTool("select")}
                title="Select Tool (V)"
                className={`p-1.5 rounded ${
                  tool === "select"
                    ? "bg-[#252a35] text-white"
                    : "text-[#8e929b] hover:text-white"
                }`}
              >
                <MousePointer className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setTool((t) => (t === "razor" ? "select" : "razor"))}
                title="Razor / Split Tool (S)"
                className={`p-1.5 rounded ${
                  tool === "razor"
                    ? "bg-[#7c5cff] text-white"
                    : "text-[#8e929b] hover:text-white"
                }`}
              >
                <Scissors className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={addAnnotationAtPlayhead}
                title="Add Annotation (A)"
                className="p-1.5 rounded text-[#8e929b] hover:text-white"
              >
                <FileText className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={addZoomAtPlayhead}
                title="Add Zoom (Z)"
                className="p-1.5 rounded text-[#8e929b] hover:text-white"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={addSpeedAtPlayhead}
                title="Add Speed Segment (R)"
                className="p-1.5 rounded text-[#8e929b] hover:text-white"
              >
                <Gauge className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => audioInputRef.current?.click()}
                title="Add Audio / Voiceover (M)"
                className="p-1.5 rounded text-[#8e929b] hover:text-white"
              >
                <Music className="w-3.5 h-3.5" />
              </button>
              <input
                ref={audioInputRef}
                type="file"
                accept="audio/*,.wav,.mp3"
                className="hidden"
                onChange={handleImportAudioOverlay}
              />
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setPlayhead(0)}
                className="p-1.5 rounded text-[#9ca3af] hover:text-white"
                title="Jump to Start"
              >
                <SkipBack className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setPlaying((p) => !p)}
                className="w-8 h-8 rounded-full bg-white text-[#0b0c10] hover:bg-[#e5e7eb] flex items-center justify-center transition-colors"
                title="Play / Pause (Space)"
              >
                {playing ? (
                  <Pause className="w-4 h-4 fill-current" />
                ) : (
                  <Play className="w-4 h-4 fill-current ml-0.5" />
                )}
              </button>
              <span className="font-mono tabular-nums text-xs text-[#eceae2]">
                {formatTc(playhead)}{" "}
                <span className="text-[#6b7280]">/ {formatTc(project.durationSec)}</span>
              </span>
            </div>

            <div className="hidden md:flex items-center gap-2 text-[11px] text-[#8e929b]">
              <button
                type="button"
                onClick={() => setTimelineZoom((z) => Math.max(0.6, z - 0.2))}
                className="p-1 hover:text-white"
                title="Zoom Out Timeline"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono tabular-nums">{Math.round(timelineZoom * 100)}%</span>
              <button
                type="button"
                onClick={() => setTimelineZoom((z) => Math.min(3, z + 0.2))}
                className="p-1 hover:text-white"
                title="Zoom In Timeline"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Right: Inspector Panel + Vertical Icon Rail (OpenScreen + DaVinci Resolve style) */}
        <aside className="w-full lg:w-[360px] border-t lg:border-t-0 lg:border-l border-white/10 bg-[#12141a] flex shrink-0">
          <div className="flex-1 min-w-0 p-4 overflow-y-auto space-y-5">
            {inspectorTab === "composition" && (
              <>
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold">Composition</h2>
                  <span className="text-[11px] text-[#8e929b]">
                    {project.composition.aspectRatio}
                  </span>
                </div>

                {/* Background Type Segmented Control */}
                <div className="space-y-2.5">
                  <label className="text-xs font-medium text-[#9ca3af]">
                    Background
                  </label>
                  <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#0b0d12] border border-white/10">
                    {(["image", "gradient", "color"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() =>
                          onChangeProject({
                            ...project,
                            composition: { ...project.composition, backgroundMode: m },
                          })
                        }
                        className={`py-1 rounded text-xs font-medium capitalize ${
                          project.composition.backgroundMode === m
                            ? "bg-[#252a35] text-white"
                            : "text-[#8e929b] hover:text-white"
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>

                  {project.composition.backgroundMode === "color" ? (
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="color"
                        value={project.composition.backgroundColor}
                        onChange={(e) =>
                          onChangeProject({
                            ...project,
                            composition: {
                              ...project.composition,
                              backgroundColor: e.target.value,
                            },
                          })
                        }
                        className="w-10 h-8 rounded bg-transparent border border-white/15 cursor-pointer"
                      />
                      <span className="text-xs font-mono text-[#9ca3af]">
                        {project.composition.backgroundColor}
                      </span>
                    </div>
                  ) : (
                    <div className="grid grid-cols-4 gap-2 pt-1">
                      {BACKGROUND_SWATCHES.map((sw) => {
                        const active = project.composition.backgroundId === sw.id;
                        return (
                          <button
                            key={sw.id}
                            type="button"
                            title={sw.label}
                            onClick={() =>
                              onChangeProject({
                                ...project,
                                composition: {
                                  ...project.composition,
                                  backgroundMode: sw.mode,
                                  backgroundId: sw.id,
                                },
                              })
                            }
                            className={`h-9 rounded-md border transition-transform ${
                              active
                                ? "border-[#22c55e] scale-105"
                                : "border-white/15 hover:border-white/35"
                            }`}
                            style={{
                              background: `linear-gradient(${sw.angle}deg, ${sw.stops.join(", ")})`,
                            }}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Layout & Aspect Ratio */}
                <div className="space-y-2">
                  <label className="text-xs font-medium text-[#9ca3af]">
                    Stage Layout & Frame Ratio
                  </label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(["auto", "split", "pip", "spotlight"] as const).map((lm) => (
                      <button
                        key={lm}
                        type="button"
                        onClick={() =>
                          onChangeProject({
                            ...project,
                            composition: { ...project.composition, layoutMode: lm },
                          })
                        }
                        className={`py-1.5 rounded text-[11px] font-medium capitalize border ${
                          project.composition.layoutMode === lm
                            ? "bg-[#252a35] border-[#22c55e]/60 text-white"
                            : "bg-[#0b0d12] border-white/10 text-[#8e929b]"
                        }`}
                      >
                        {lm}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-4 gap-1.5 pt-1">
                    {(["16:9", "16:10", "9:16", "1:1"] as const).map((ar) => (
                      <button
                        key={ar}
                        type="button"
                        onClick={() =>
                          onChangeProject({
                            ...project,
                            composition: { ...project.composition, aspectRatio: ar },
                          })
                        }
                        className={`py-1 rounded text-[11px] font-mono border ${
                          project.composition.aspectRatio === ar
                            ? "bg-[#252a35] border-[#7c5cff]/60 text-white"
                            : "bg-[#0b0d12] border-white/10 text-[#8e929b]"
                        }`}
                      >
                        {ar}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Frame Sliders */}
                <div className="space-y-3 pt-1 border-t border-white/8">
                  <SliderRow
                    label="Padding"
                    value={project.composition.padding}
                    min={0}
                    max={100}
                    step={2}
                    unit="%"
                    onChange={(v) =>
                      onChangeProject({
                        ...project,
                        composition: { ...project.composition, padding: v },
                      })
                    }
                  />
                  <SliderRow
                    label="Corner Radius"
                    value={project.composition.cornerRadius}
                    min={0}
                    max={40}
                    step={2}
                    unit="px"
                    onChange={(v) =>
                      onChangeProject({
                        ...project,
                        composition: { ...project.composition, cornerRadius: v },
                      })
                    }
                  />
                  <SliderRow
                    label="Drop Shadow"
                    value={Math.round(project.composition.shadow * 100)}
                    min={0}
                    max={100}
                    step={5}
                    unit="%"
                    onChange={(v) =>
                      onChangeProject({
                        ...project,
                        composition: { ...project.composition, shadow: v / 100 },
                      })
                    }
                  />
                </div>
              </>
            )}

            {inspectorTab === "camera" && (
              <>
                <h2 className="text-sm font-semibold">Camera & PiP Bubble</h2>
                <div className="space-y-3">
                  <label className="text-xs font-medium text-[#9ca3af]">
                    Overlay Corner
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: "bottom-left", label: "Bottom Left" },
                        { id: "bottom-right", label: "Bottom Right" },
                        { id: "top-left", label: "Top Left" },
                        { id: "top-right", label: "Top Right" },
                      ] as const
                    ).map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() =>
                          onChangeProject({
                            ...project,
                            composition: { ...project.composition, pipCorner: c.id },
                          })
                        }
                        className={`py-1.5 px-2 rounded text-xs border ${
                          project.composition.pipCorner === c.id
                            ? "bg-[#252a35] border-[#22c55e]/60 text-white"
                            : "bg-[#0b0d12] border-white/10 text-[#8e929b]"
                        }`}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                  <SliderRow
                    label="Bubble Size"
                    value={Math.round(project.composition.pipSize * 100)}
                    min={12}
                    max={38}
                    step={1}
                    unit="%"
                    onChange={(v) =>
                      onChangeProject({
                        ...project,
                        composition: { ...project.composition, pipSize: v / 100 },
                      })
                    }
                  />
                  <label className="flex items-center justify-between text-xs pt-2 cursor-pointer">
                    <span className="text-[#d1d5db]">Circular Webcam Mask</span>
                    <input
                      type="checkbox"
                      checked={project.composition.pipCircle}
                      onChange={(e) =>
                        onChangeProject({
                          ...project,
                          composition: {
                            ...project.composition,
                            pipCircle: e.target.checked,
                          },
                        })
                      }
                      className="accent-[#22c55e]"
                    />
                  </label>
                  <label className="flex items-center justify-between text-xs cursor-pointer">
                    <span className="text-[#d1d5db]">Mirror Primary Camera</span>
                    <input
                      type="checkbox"
                      checked={project.composition.mirrorCamera}
                      onChange={(e) =>
                        onChangeProject({
                          ...project,
                          composition: {
                            ...project.composition,
                            mirrorCamera: e.target.checked,
                          },
                        })
                      }
                      className="accent-[#22c55e]"
                    />
                  </label>
                </div>
              </>
            )}

            {inspectorTab === "audio" && (
              <>
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold">DAW Fairlight Mixer</h2>
                  <span className="text-[11px] font-mono text-[#22c55e]">
                    {selectedAudio?.label ?? "No Track"}
                  </span>
                </div>
                {selectedAudio ? (
                  <div className="space-y-3.5">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedAudio({ muted: !selectedAudio.muted })
                        }
                        className={`flex-1 py-1.5 rounded text-xs font-semibold border ${
                          selectedAudio.muted
                            ? "bg-[#ef4444]/20 border-[#ef4444]/50 text-[#ef4444]"
                            : "bg-[#0b0d12] border-white/10 text-[#d1d5db]"
                        }`}
                      >
                        Mute (M)
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedAudio({ solo: !selectedAudio.solo })
                        }
                        className={`flex-1 py-1.5 rounded text-xs font-semibold border ${
                          selectedAudio.solo
                            ? "bg-[#eab308]/20 border-[#eab308]/50 text-[#eab308]"
                            : "bg-[#0b0d12] border-white/10 text-[#d1d5db]"
                        }`}
                      >
                        Solo (S)
                      </button>
                    </div>

                    <SliderRow
                      label="Gain"
                      value={selectedAudio.gainDb}
                      min={-24}
                      max={12}
                      step={0.5}
                      unit=" dB"
                      onChange={(v) => updateSelectedAudio({ gainDb: v })}
                    />
                    <SliderRow
                      label="Stereo Pan"
                      value={Math.round(selectedAudio.pan * 100)}
                      min={-100}
                      max={100}
                      step={5}
                      unit="%"
                      onChange={(v) => updateSelectedAudio({ pan: v / 100 })}
                    />

                    <div className="pt-2 border-t border-white/8 space-y-2.5">
                      <span className="text-xs font-medium text-[#9ca3af]">
                        3-Band Parametric EQ
                      </span>
                      <SliderRow
                        label="Low Shelf (120 Hz)"
                        value={selectedAudio.eqLow}
                        min={-12}
                        max={12}
                        step={0.5}
                        unit=" dB"
                        onChange={(v) => updateSelectedAudio({ eqLow: v })}
                      />
                      <SliderRow
                        label="Presence (1.2 kHz)"
                        value={selectedAudio.eqMid}
                        min={-12}
                        max={12}
                        step={0.5}
                        unit=" dB"
                        onChange={(v) => updateSelectedAudio({ eqMid: v })}
                      />
                      <SliderRow
                        label="Air Shelf (6 kHz)"
                        value={selectedAudio.eqHigh}
                        min={-12}
                        max={12}
                        step={0.5}
                        unit=" dB"
                        onChange={(v) => updateSelectedAudio({ eqHigh: v })}
                      />
                    </div>

                    <div className="pt-2 border-t border-white/8 space-y-2">
                      <label className="flex items-center justify-between text-xs cursor-pointer">
                        <span className="text-[#d1d5db]">Broadcast Compressor</span>
                        <input
                          type="checkbox"
                          checked={selectedAudio.compressor}
                          onChange={(e) =>
                            updateSelectedAudio({ compressor: e.target.checked })
                          }
                          className="accent-[#22c55e]"
                        />
                      </label>
                      <label className="flex items-center justify-between text-xs cursor-pointer">
                        <span className="text-[#d1d5db]">Noise Gate (-42 dB)</span>
                        <input
                          type="checkbox"
                          checked={selectedAudio.noiseGate}
                          onChange={(e) =>
                            updateSelectedAudio({ noiseGate: e.target.checked })
                          }
                          className="accent-[#22c55e]"
                        />
                      </label>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[#8e929b]">
                    Select an audio waveform clip on the timeline to mix EQ, gain, and dynamics.
                  </p>
                )}
              </>
            )}

            {inspectorTab === "zoom" && (
              <>
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold">Zoom & Pan Keyframes</h2>
                  <button
                    type="button"
                    onClick={addZoomAtPlayhead}
                    className="px-2 py-1 rounded text-xs bg-[#22c55e] text-[#07110a] font-semibold flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" />
                    Add
                  </button>
                </div>
                {selectedZoom ? (
                  <div className="space-y-3">
                    <p className="text-[11px] text-[#8e929b]">
                      Click directly on the preview monitor to set the zoom target point.
                    </p>
                    <SliderRow
                      label="Zoom Scale"
                      value={selectedZoom.scale}
                      min={1.1}
                      max={3}
                      step={0.05}
                      unit="x"
                      onChange={(v) =>
                        onChangeProject({
                          ...project,
                          zoomRegions: project.zoomRegions.map((z) =>
                            z.id === selectedZoom.id ? { ...z, scale: v } : z,
                          ),
                        })
                      }
                    />
                    <SliderRow
                      label="Duration"
                      value={selectedZoom.durationSec}
                      min={0.5}
                      max={15}
                      step={0.5}
                      unit="s"
                      onChange={(v) =>
                        onChangeProject({
                          ...project,
                          zoomRegions: project.zoomRegions.map((z) =>
                            z.id === selectedZoom.id ? { ...z, durationSec: v } : z,
                          ),
                        })
                      }
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onChangeProject({
                          ...project,
                          zoomRegions: project.zoomRegions.filter(
                            (z) => z.id !== selectedZoom.id,
                          ),
                        })
                      }
                      className="w-full py-1.5 rounded text-xs text-[#ef4444] bg-[#ef4444]/10 border border-[#ef4444]/30 flex items-center justify-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Remove Zoom Region
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-[#8e929b]">
                    Press Z or click Add to insert a smooth zoom region at the playhead.
                  </p>
                )}
              </>
            )}

            {inspectorTab === "annotations" && (
              <>
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold">Annotations & Lower-Thirds</h2>
                  <button
                    type="button"
                    onClick={addAnnotationAtPlayhead}
                    className="px-2 py-1 rounded text-xs bg-[#22c55e] text-[#07110a] font-semibold flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" />
                    Add
                  </button>
                </div>
                {selectedAnn ? (
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label className="text-xs text-[#9ca3af]">Title</label>
                      <input
                        type="text"
                        value={selectedAnn.text}
                        onChange={(e) =>
                          onChangeProject({
                            ...project,
                            annotations: project.annotations.map((a) =>
                              a.id === selectedAnn.id ? { ...a, text: e.target.value } : a,
                            ),
                          })
                        }
                        className="w-full px-2.5 py-1.5 rounded bg-[#0b0d12] border border-white/12 text-xs text-[#eceae2]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs text-[#9ca3af]">Subtitle</label>
                      <input
                        type="text"
                        value={selectedAnn.subtext ?? ""}
                        onChange={(e) =>
                          onChangeProject({
                            ...project,
                            annotations: project.annotations.map((a) =>
                              a.id === selectedAnn.id
                                ? { ...a, subtext: e.target.value }
                                : a,
                            ),
                          })
                        }
                        className="w-full px-2.5 py-1.5 rounded bg-[#0b0d12] border border-white/12 text-xs text-[#eceae2]"
                      />
                    </div>
                    <SliderRow
                      label="Duration"
                      value={selectedAnn.durationSec}
                      min={0.5}
                      max={15}
                      step={0.5}
                      unit="s"
                      onChange={(v) =>
                        onChangeProject({
                          ...project,
                          annotations: project.annotations.map((a) =>
                            a.id === selectedAnn.id ? { ...a, durationSec: v } : a,
                          ),
                        })
                      }
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onChangeProject({
                          ...project,
                          annotations: project.annotations.filter(
                            (a) => a.id !== selectedAnn.id,
                          ),
                        })
                      }
                      className="w-full py-1.5 rounded text-xs text-[#ef4444] bg-[#ef4444]/10 border border-[#ef4444]/30 flex items-center justify-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete Annotation
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-[#8e929b]">
                    Press A or click Add to insert a speaker label or callout at the playhead.
                  </p>
                )}
              </>
            )}

            {inspectorTab === "color" && (
              <>
                <h2 className="text-sm font-semibold">DaVinci Color Grade</h2>
                <div className="grid grid-cols-2 gap-1.5">
                  {COLOR_GRADE_PRESETS.map((preset) => (
                    <button
                      key={preset.presetName}
                      type="button"
                      onClick={() =>
                        onChangeProject({
                          ...project,
                          colorGrade: { ...preset },
                        })
                      }
                      className={`py-1.5 px-2 rounded text-xs border text-left ${
                        project.colorGrade.presetName === preset.presetName
                          ? "bg-[#252a35] border-[#22c55e]/60 text-white"
                          : "bg-[#0b0d12] border-white/10 text-[#8e929b]"
                      }`}
                    >
                      {preset.presetName}
                    </button>
                  ))}
                </div>
                <div className="space-y-3 pt-2 border-t border-white/8">
                  <SliderRow
                    label="Exposure"
                    value={Math.round(project.colorGrade.exposure * 100)}
                    min={-40}
                    max={40}
                    step={2}
                    unit=""
                    onChange={(v) =>
                      onChangeProject({
                        ...project,
                        colorGrade: {
                          ...project.colorGrade,
                          presetName: "Custom",
                          exposure: v / 100,
                        },
                      })
                    }
                  />
                  <SliderRow
                    label="Contrast"
                    value={Math.round(project.colorGrade.contrast * 100)}
                    min={60}
                    max={160}
                    step={2}
                    unit="%"
                    onChange={(v) =>
                      onChangeProject({
                        ...project,
                        colorGrade: {
                          ...project.colorGrade,
                          presetName: "Custom",
                          contrast: v / 100,
                        },
                      })
                    }
                  />
                  <SliderRow
                    label="Saturation"
                    value={Math.round(project.colorGrade.saturation * 100)}
                    min={0}
                    max={180}
                    step={5}
                    unit="%"
                    onChange={(v) =>
                      onChangeProject({
                        ...project,
                        colorGrade: {
                          ...project.colorGrade,
                          presetName: "Custom",
                          saturation: v / 100,
                        },
                      })
                    }
                  />
                  <SliderRow
                    label="Temperature"
                    value={project.colorGrade.temperature}
                    min={-40}
                    max={40}
                    step={2}
                    unit=""
                    onChange={(v) =>
                      onChangeProject({
                        ...project,
                        colorGrade: {
                          ...project.colorGrade,
                          presetName: "Custom",
                          temperature: v,
                        },
                      })
                    }
                  />
                  <SliderRow
                    label="Vignette"
                    value={Math.round(project.colorGrade.vignette * 100)}
                    min={0}
                    max={75}
                    step={5}
                    unit="%"
                    onChange={(v) =>
                      onChangeProject({
                        ...project,
                        colorGrade: {
                          ...project.colorGrade,
                          presetName: "Custom",
                          vignette: v / 100,
                        },
                      })
                    }
                  />
                </div>
              </>
            )}
          </div>

          {/* Rightmost Vertical Inspector Icon Rail */}
          <div className="w-12 border-l border-white/10 bg-[#0d0f13] py-3 flex flex-col items-center gap-2 shrink-0">
            {(
              [
                { id: "composition", icon: LayoutTemplate, label: "Composition" },
                { id: "camera", icon: Camera, label: "Camera & PiP" },
                { id: "audio", icon: Volume2, label: "DAW Audio Mixer" },
                { id: "zoom", icon: ZoomIn, label: "Zoom Keyframes" },
                { id: "annotations", icon: FileText, label: "Annotations" },
                { id: "color", icon: Palette, label: "Color Grade" },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = inspectorTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => setInspectorTab(item.id)}
                  className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors ${
                    active
                      ? "bg-[#1e2621] text-[#22c55e] border border-[#22c55e]/40"
                      : "text-[#8e929b] hover:text-white hover:bg-white/5"
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </button>
              );
            })}
          </div>
        </aside>
      </div>

      {/* Bottom: Unified Multi-Track NLE + DAW Timeline */}
      <section className="h-[290px] bg-[#0d0f14] flex flex-col shrink-0">
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Track Headers (DAW / DaVinci Resolve Track Controls) */}
          <div className="w-40 border-r border-white/10 bg-[#111319] flex flex-col shrink-0 text-[11px]">
            <div className="h-7 px-3 border-b border-white/8 flex items-center text-[#8e929b] font-mono">
              TIMELINE
            </div>
            <div className="h-7 px-3 border-b border-white/6 flex items-center text-[#a78bfa]">
              Annotations (A)
            </div>
            <div className="h-7 px-3 border-b border-white/6 flex items-center text-[#f59e0b]">
              Speed (R)
            </div>
            <div className="h-7 px-3 border-b border-white/6 flex items-center text-[#38bdf8]">
              Zoom (Z)
            </div>
            <div className="h-11 px-3 border-b border-white/6 flex items-center justify-between text-[#93c5fd]">
              <span className="font-medium">V1 · V2 Video</span>
              <span className="font-mono text-[10px] text-[#6b7280]">HD</span>
            </div>
            <div className="flex-1 px-3 py-1.5 flex flex-col justify-around">
              {project.audioClips.slice(0, 2).map((ac, idx) => (
                <div key={ac.id} className="flex items-center justify-between gap-1">
                  <span className="text-[#34d399] truncate font-medium">
                    A{idx + 1} · {ac.label.split("·")[0]}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        onChangeProject({
                          ...project,
                          audioClips: project.audioClips.map((c) =>
                            c.id === ac.id ? { ...c, muted: !c.muted } : c,
                          ),
                        });
                      }}
                      className={`w-4 h-4 rounded text-[9px] font-bold ${
                        ac.muted ? "bg-[#ef4444] text-white" : "bg-[#1e232d] text-[#9ca3af]"
                      }`}
                    >
                      M
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onChangeProject({
                          ...project,
                          audioClips: project.audioClips.map((c) =>
                            c.id === ac.id ? { ...c, solo: !c.solo } : c,
                          ),
                        });
                      }}
                      className={`w-4 h-4 rounded text-[9px] font-bold ${
                        ac.solo ? "bg-[#eab308] text-black" : "bg-[#1e232d] text-[#9ca3af]"
                      }`}
                    >
                      S
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Right Scrollable Track Lanes */}
          <div className="flex-1 overflow-x-auto overflow-y-hidden relative">
            <div
              ref={timelineRef}
              style={{ width: `${Math.max(100, timelineZoom * 100)}%` }}
              className="h-full relative flex flex-col"
            >
              {/* Ruler */}
              <div
                onClick={handleTimelineScrub}
                className="h-7 border-b border-white/10 bg-[#101218] relative cursor-pointer"
              >
                {Array.from({ length: 11 }).map((_, i) => {
                  const t = (project.durationSec / 10) * i;
                  return (
                    <div
                      key={i}
                      style={{ left: `${i * 10}%` }}
                      className="absolute top-0 bottom-0 border-l border-white/10 pl-1 text-[10px] font-mono tabular-nums text-[#8e929b] flex items-center"
                    >
                      {formatTcShort(t)}
                    </div>
                  );
                })}
              </div>

              {/* Annotation Lane */}
              <div
                onClick={handleTimelineScrub}
                className="h-7 border-b border-white/6 relative bg-[#0f1117]"
              >
                {project.annotations.length === 0 && (
                  <span className="absolute inset-0 flex items-center justify-center text-[11px] text-[#4b5563] pointer-events-none">
                    Press A to add annotation
                  </span>
                )}
                {project.annotations.map((ann) => (
                  <button
                    key={ann.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedAnnId(ann.id);
                      setInspectorTab("annotations");
                    }}
                    style={{ left: pct(ann.startSec), width: pct(ann.durationSec) }}
                    className={`absolute top-1 bottom-1 rounded px-2 text-[10px] font-medium truncate text-left ${
                      selectedAnnId === ann.id
                        ? "bg-[#7c5cff] text-white"
                        : "bg-[#4c1d95]/80 text-[#ddd6fe]"
                    }`}
                  >
                    {ann.text}
                  </button>
                ))}
              </div>

              {/* Speed Lane */}
              <div
                onClick={handleTimelineScrub}
                className="h-7 border-b border-white/6 relative bg-[#0e1016]"
              >
                {project.speedSegments.length === 0 && (
                  <span className="absolute inset-0 flex items-center justify-center text-[11px] text-[#4b5563] pointer-events-none">
                    Press R to add speed segment
                  </span>
                )}
                {project.speedSegments.map((seg) => (
                  <button
                    key={seg.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const rates = [0.5, 1.0, 1.5, 2.0];
                      const nextRate = rates[(rates.indexOf(seg.rate) + 1) % rates.length];
                      onChangeProject({
                        ...project,
                        speedSegments: project.speedSegments.map((s) =>
                          s.id === seg.id ? { ...s, rate: nextRate } : s,
                        ),
                      });
                    }}
                    style={{ left: pct(seg.startSec), width: pct(seg.durationSec) }}
                    className="absolute top-1 bottom-1 rounded bg-[#b45309]/80 hover:bg-[#d97706] px-2 text-[10px] font-mono text-white truncate"
                  >
                    {seg.rate}x
                  </button>
                ))}
              </div>

              {/* Zoom Lane */}
              <div
                onClick={handleTimelineScrub}
                className="h-7 border-b border-white/6 relative bg-[#0f1117]"
              >
                {project.zoomRegions.length === 0 && (
                  <span className="absolute inset-0 flex items-center justify-center text-[11px] text-[#4b5563] pointer-events-none">
                    Press Z to add zoom
                  </span>
                )}
                {project.zoomRegions.map((z) => (
                  <button
                    key={z.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedZoomId(z.id);
                      setInspectorTab("zoom");
                    }}
                    style={{ left: pct(z.startSec), width: pct(z.durationSec) }}
                    className={`absolute top-1 bottom-1 rounded px-2 text-[10px] font-mono truncate ${
                      selectedZoomId === z.id
                        ? "bg-[#0ea5e9] text-white"
                        : "bg-[#0369a1]/80 text-[#e0f2fe]"
                    }`}
                  >
                    {z.scale.toFixed(2)}x
                  </button>
                ))}
              </div>

              {/* Video Track Lane */}
              <div
                onClick={handleTimelineScrub}
                className="h-11 border-b border-white/6 relative bg-[#0d1016]"
              >
                {project.videoClips.map((vc) => (
                  <div
                    key={vc.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedClipId(vc.id);
                      if (tool === "razor") {
                        const rect = timelineRef.current?.getBoundingClientRect();
                        if (rect) {
                          const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                          splitClipAtTime(vc, true, frac * project.durationSec);
                        }
                      }
                    }}
                    style={{
                      left: pct(vc.startSec),
                      width: pct(vc.durationSec),
                      top: vc.trackIndex === 0 ? "3px" : "22px",
                      height: "17px",
                    }}
                    className={`absolute rounded px-2 text-[10px] font-medium flex items-center justify-between cursor-pointer overflow-hidden ${
                      selectedClipId === vc.id
                        ? "bg-[#2563eb] text-white ring-1 ring-white/50"
                        : "bg-[#1e3a8a]/85 text-[#dbeafe]"
                    }`}
                  >
                    <span className="truncate">{vc.label}</span>
                  </div>
                ))}
              </div>

              {/* DAW Audio Waveform Lanes (like OpenScreen Studio emerald waveform track!) */}
              <div
                onClick={handleTimelineScrub}
                className="flex-1 relative bg-[#0b0e13] p-1 space-y-1"
              >
                {project.audioClips.map((ac) => (
                  <div
                    key={ac.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedClipId(ac.id);
                      setInspectorTab("audio");
                      if (tool === "razor") {
                        const rect = timelineRef.current?.getBoundingClientRect();
                        if (rect) {
                          const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                          splitClipAtTime(ac, false, frac * project.durationSec);
                        }
                      }
                    }}
                    style={{ left: pct(ac.startSec), width: pct(ac.durationSec) }}
                    className={`relative h-12 rounded-lg overflow-hidden cursor-pointer border transition-colors ${
                      selectedClipId === ac.id
                        ? "border-[#86efac] bg-gradient-to-b from-[#1a6e4c] to-[#0f4733]"
                        : "border-[#22c55e]/30 bg-gradient-to-b from-[#134e37] to-[#0b3324]"
                    } ${ac.muted ? "opacity-40" : ""}`}
                  >
                    <div className="px-2.5 pt-1 flex items-center justify-between text-[11px] font-medium text-[#ecfdf5] relative z-10">
                      <span className="truncate flex items-center gap-1.5">
                        <Sliders className="w-3 h-3 text-[#6ee7b7]" />
                        {ac.label}
                      </span>
                      <span className="font-mono tabular-nums text-[10px] text-[#a7f3d0]">
                        {formatTcShort(ac.durationSec)} · {ac.gainDb >= 0 ? `+${ac.gainDb}` : ac.gainDb}dB
                      </span>
                    </div>
                    {/* Waveform Bars */}
                    <div className="absolute inset-x-1 bottom-1 top-5 flex items-end gap-[2px] opacity-80">
                      {ac.peaks.slice(0, 120).map((pk, idx) => (
                        <div
                          key={idx}
                          className="flex-1 bg-[#6ee7b7] rounded-t-[1px]"
                          style={{ height: `${Math.max(8, pk * 100)}%` }}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              {/* Full-Height Playhead Line (DaVinci / OpenScreen purple scrub head) */}
              <div
                style={{ left: pct(playhead) }}
                className="absolute top-0 bottom-0 w-[2px] bg-[#7c5cff] pointer-events-none z-20"
              >
                <div className="w-3 h-3 -ml-[5px] rounded-full bg-[#7c5cff] border border-white/80" />
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-[#9ca3af]">{label}</span>
        <span className="font-mono tabular-nums text-[#eceae2]">
          {Number.isInteger(step) ? value : value.toFixed(1)}
          {unit}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[#22c55e]"
      />
    </div>
  );
}

function formatTc(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const tenths = Math.floor((sec % 1) * 10);
  return `${m}:${String(s).padStart(2, "0")}.${tenths}`;
}

function formatTcShort(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}
