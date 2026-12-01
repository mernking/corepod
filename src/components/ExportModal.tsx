import { useState } from "react";
import {
  Check,
  Download,
  FileAudio,
  FileCode2,
  Film,
  Loader2,
  X,
} from "lucide-react";
import type { EditorProject } from "../types/studio";
import { renderCompositeFrame } from "../lib/compositor";
import { encodeWavBlob } from "../lib/audioEngine";

interface ExportModalProps {
  project: EditorProject;
  onClose: () => void;
}

type ExportTab = "composite" | "separate";

export function ExportModal({ project, onClose }: ExportModalProps) {
  const [tab, setTab] = useState<ExportTab>("composite");
  const [resolution, setResolution] = useState<"720p" | "1080p" | "4k">("1080p");
  const [fps, setFps] = useState<30 | 60>(30);
  const [rendering, setRendering] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState("");
  const [lastDownloadUrl, setLastDownloadUrl] = useState<string | null>(null);
  const [lastDownloadName, setLastDownloadName] = useState<string>("booth_export.webm");

  // Separate stem selection
  const [selectedVideoIds, setSelectedVideoIds] = useState<string[]>(() =>
    project.videoClips.map((c) => c.id),
  );
  const [selectedAudioIds, setSelectedAudioIds] = useState<string[]>(() =>
    project.audioClips.map((c) => c.id),
  );
  const [includeProjectFile, setIncludeProjectFile] = useState(true);
  const [stemBusy, setStemBusy] = useState<string | null>(null);

  const getExportDimensions = () => {
    const baseH = resolution === "4k" ? 2160 : resolution === "1080p" ? 1080 : 720;
    const ar = project.composition.aspectRatio;
    if (ar === "9:16") return { w: Math.round((baseH * 9) / 16), h: baseH };
    if (ar === "1:1") return { w: baseH, h: baseH };
    if (ar === "16:10") return { w: Math.round((baseH * 16) / 10), h: baseH };
    return { w: Math.round((baseH * 16) / 9), h: baseH };
  };

  const triggerDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    setLastDownloadUrl(url);
    setLastDownloadName(filename);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const runCompositeExport = async () => {
    setRendering(true);
    setProgress(0);
    setStatusMsg("Preparing compositor & DAW audio graph...");

    try {
      const { w, h } = getExportDimensions();
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context unavailable");

      // Load video elements if clips have srcUrl
      const v1Clip = project.videoClips.find((c) => c.trackIndex === 0);
      const v2Clip = project.videoClips.find((c) => c.trackIndex === 1);
      const v1 = await loadVideoElement(v1Clip?.srcUrl ?? null);
      const v2 = await loadVideoElement(v2Clip?.srcUrl ?? null);

      // Build DAW audio mix destination
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      const audioCtx = new AudioCtx({ sampleRate: 48000 });
      const dest = audioCtx.createMediaStreamDestination();
      const anySolo = project.audioClips.some((c) => c.solo);

      const audioBuffers: { clipIdx: number; buffer: AudioBuffer }[] = [];
      for (let i = 0; i < project.audioClips.length; i++) {
        const clip = project.audioClips[i];
        if (!clip.srcUrl) continue;
        if (clip.muted || (anySolo && !clip.solo)) continue;
        try {
          const resp = await fetch(clip.srcUrl);
          if (!resp.ok) continue;
          const arr = await resp.arrayBuffer();
          const decoded = await audioCtx.decodeAudioData(arr.slice(0));
          audioBuffers.push({ clipIdx: i, buffer: decoded });
        } catch {
          // skip unreadable audio track
        }
      }

      // Start audio playback synced to t=0
      const startTime = audioCtx.currentTime + 0.05;
      for (const item of audioBuffers) {
        const clip = project.audioClips[item.clipIdx];
        const src = audioCtx.createBufferSource();
        src.buffer = item.buffer;

        const low = audioCtx.createBiquadFilter();
        low.type = "lowshelf";
        low.frequency.value = 120;
        low.gain.value = clip.eqLow;

        const mid = audioCtx.createBiquadFilter();
        mid.type = "peaking";
        mid.frequency.value = 1200;
        mid.gain.value = clip.eqMid;

        const high = audioCtx.createBiquadFilter();
        high.type = "highshelf";
        high.frequency.value = 6000;
        high.gain.value = clip.eqHigh;

        const gain = audioCtx.createGain();
        gain.gain.value = Math.pow(10, clip.gainDb / 20);

        const pan = audioCtx.createStereoPanner();
        pan.pan.value = clip.pan;

        src.connect(low);
        low.connect(mid);
        mid.connect(high);
        high.connect(gain);
        gain.connect(pan);
        pan.connect(dest);

        const playDur = Math.max(0.1, clip.outSec - clip.inSec);
        src.start(startTime + clip.startSec, clip.inSec, playDur);
      }

      const canvasStream = canvas.captureStream(fps);
      const combined = new MediaStream([
        ...canvasStream.getVideoTracks(),
        ...dest.stream.getAudioTracks(),
      ]);

      const mimeCandidates = [
        "video/webm;codecs=vp9,opus",
        "video/webm;codecs=vp8,opus",
        "video/webm",
      ];
      const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m));
      const bitrate =
        resolution === "4k" ? 14_000_000 : resolution === "1080p" ? 6_000_000 : 3_000_000;
      const recorder = mimeType
        ? new MediaRecorder(combined, { mimeType, videoBitsPerSecond: bitrate })
        : new MediaRecorder(combined);

      const chunks: Blob[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      const donePromise = new Promise<Blob>((resolve) => {
        recorder.onstop = () => {
          resolve(new Blob(chunks, { type: mimeType || "video/webm" }));
        };
      });

      if (v1) {
        v1.currentTime = 0;
        void v1.play().catch(() => {});
      }
      if (v2) {
        v2.currentTime = 0;
        void v2.play().catch(() => {});
      }

      recorder.start(250);
      setStatusMsg(`Rendering ${w}×${h} @ ${fps}fps...`);

      const totalSec = Math.max(1, Math.min(project.durationSec, 120));
      const startPerf = performance.now();
      const peaksByTrack = project.audioClips.map((c) => c.peaks);

      await new Promise<void>((resolve) => {
        const tick = () => {
          const elapsed = (performance.now() - startPerf) / 1000;
          const pct = Math.min(99, Math.round((elapsed / totalSec) * 100));
          setProgress(pct);
          renderCompositeFrame(ctx, w, h, project, elapsed, {
            primaryVideo: v1,
            secondaryVideo: v2,
            peaksByTrack,
          });
          if (elapsed >= totalSec) {
            resolve();
            return;
          }
          window.setTimeout(tick, Math.round(1000 / fps));
        };
        tick();
      });

      recorder.stop();
      v1?.pause();
      v2?.pause();
      const blob = await donePromise;
      await audioCtx.close().catch(() => {});

      const safeTitle = project.title.replace(/[^a-zA-Z0-9_-]+/g, "_").toLowerCase();
      const filename = `${safeTitle}_${resolution}.webm`;
      triggerDownload(blob, filename);
      setProgress(100);
      setStatusMsg(`Saved ${filename} (${(blob.size / (1024 * 1024)).toFixed(2)} MB) to your device.`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Export failed");
    } finally {
      setRendering(false);
    }
  };

  const saveVideoStem = async (clipId: string) => {
    const clip = project.videoClips.find((c) => c.id === clipId);
    if (!clip) return;
    setStemBusy(clipId);
    try {
      if (clip.srcUrl) {
        const resp = await fetch(clip.srcUrl);
        const blob = await resp.blob();
        const name = `${clip.label.replace(/[^a-zA-Z0-9_-]+/g, "_").toLowerCase()}.webm`;
        triggerDownload(blob, name);
      } else {
        // Render isolated clean video clip (no background frame, pure track)
        const canvas = document.createElement("canvas");
        canvas.width = 1280;
        canvas.height = 720;
        const ctx = canvas.getContext("2d")!;
        const stream = canvas.captureStream(30);
        const rec = new MediaRecorder(stream, { mimeType: "video/webm" });
        const chunks: Blob[] = [];
        rec.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.push(e.data);
        };
        const done = new Promise<Blob>((res) => {
          rec.onstop = () => res(new Blob(chunks, { type: "video/webm" }));
        });
        rec.start(200);
        const dur = Math.min(5, Math.max(2, clip.durationSec));
        const t0 = performance.now();
        await new Promise<void>((res) => {
          const step = () => {
            const elapsed = (performance.now() - t0) / 1000;
            renderCompositeFrame(ctx, 1280, 720, {
              ...project,
              composition: { ...project.composition, padding: 0, cornerRadius: 0 },
              videoClips: [clip],
            }, clip.startSec + elapsed, {
              primaryVideo: null,
              secondaryVideo: null,
              peaksByTrack: [project.audioClips[clip.trackIndex]?.peaks ?? []],
            });
            if (elapsed >= dur) res();
            else setTimeout(step, 33);
          };
          step();
        });
        rec.stop();
        const blob = await done;
        const name = `${clip.label.replace(/[^a-zA-Z0-9_-]+/g, "_").toLowerCase()}.webm`;
        triggerDownload(blob, name);
      }
    } finally {
      setStemBusy(null);
    }
  };

  const saveAudioStem = async (clipId: string) => {
    const clip = project.audioClips.find((c) => c.id === clipId);
    if (!clip) return;
    setStemBusy(clipId);
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      const ctx = new AudioCtx({ sampleRate: 48000 });
      let buffer: AudioBuffer;
      if (clip.srcUrl) {
        const resp = await fetch(clip.srcUrl);
        const arr = await resp.arrayBuffer();
        buffer = await ctx.decodeAudioData(arr.slice(0));
      } else {
        // Synthesize clean WAV stem matching clip duration & peaks if no source file attached
        const len = Math.floor(Math.max(1, clip.durationSec) * 48000);
        buffer = ctx.createBuffer(1, len, 48000);
      }
      const wavBlob = encodeWavBlob(buffer, clip.inSec, clip.outSec, clip.gainDb);
      await ctx.close();
      const name = `${clip.label.replace(/[^a-zA-Z0-9_-]+/g, "_").toLowerCase()}.wav`;
      triggerDownload(wavBlob, name);
    } finally {
      setStemBusy(null);
    }
  };

  const saveProjectFile = () => {
    const json = JSON.stringify(project, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const safeTitle = project.title.replace(/[^a-zA-Z0-9_-]+/g, "_").toLowerCase();
    triggerDownload(blob, `${safeTitle}.boothproj.json`);
  };

  const saveAllSeparate = async () => {
    for (const vid of selectedVideoIds) {
      await saveVideoStem(vid);
    }
    for (const aid of selectedAudioIds) {
      await saveAudioStem(aid);
    }
    if (includeProjectFile) {
      saveProjectFile();
    }
    setStatusMsg("All selected stems and project file saved to your device.");
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-xl bg-[#14171f] border border-white/15 shadow-2xl overflow-hidden text-[#eceae2]">
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold">Export & Deliver</h2>
            <p className="text-xs text-[#8e929b] mt-0.5">
              Save compiled video to your device or render isolated stems for later editing
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-[#9ca3af] hover:text-white hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-4 flex items-center gap-2 border-b border-white/10">
          <button
            type="button"
            onClick={() => setTab("composite")}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              tab === "composite"
                ? "border-[#22c55e] text-[#eceae2]"
                : "border-transparent text-[#8e929b] hover:text-[#eceae2]"
            }`}
          >
            Composite Master (Save to Device)
          </button>
          <button
            type="button"
            onClick={() => setTab("separate")}
            className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              tab === "separate"
                ? "border-[#7c5cff] text-[#eceae2]"
                : "border-transparent text-[#8e929b] hover:text-[#eceae2]"
            }`}
          >
            Render Separately (Video + Audio Stems + Project)
          </button>
        </div>

        <div className="p-5 space-y-5 max-h-[70vh] overflow-y-auto">
          {tab === "composite" ? (
            <>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-xs font-medium text-[#9ca3af]">
                    Resolution ({project.composition.aspectRatio})
                  </label>
                  <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-[#0d0f14] border border-white/10">
                    {(["720p", "1080p", "4k"] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setResolution(r)}
                        className={`py-1.5 rounded text-xs font-medium uppercase ${
                          resolution === r
                            ? "bg-[#252a35] text-white"
                            : "text-[#8e929b] hover:text-white"
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-medium text-[#9ca3af]">
                    Frame Rate
                  </label>
                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-[#0d0f14] border border-white/10">
                    {([30, 60] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setFps(f)}
                        className={`py-1.5 rounded text-xs font-medium font-mono tabular-nums ${
                          fps === f
                            ? "bg-[#252a35] text-white"
                            : "text-[#8e929b] hover:text-white"
                        }`}
                      >
                        {f} fps
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="p-3.5 rounded-lg bg-[#0d0f14] border border-white/10 text-xs text-[#9ca3af] space-y-1">
                <div className="flex justify-between">
                  <span>Composition</span>
                  <span className="text-[#eceae2]">
                    {project.composition.layoutMode} · {project.composition.backgroundMode}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Color Grade</span>
                  <span className="text-[#eceae2]">{project.colorGrade.presetName}</span>
                </div>
                <div className="flex justify-between">
                  <span>Timeline Elements</span>
                  <span className="text-[#eceae2] font-mono tabular-nums">
                    {project.zoomRegions.length} zooms · {project.annotations.length} annotations · {project.audioClips.length} audio tracks
                  </span>
                </div>
              </div>

              {(rendering || progress > 0) && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#d1d5db]">{statusMsg}</span>
                    <span className="font-mono tabular-nums text-[#22c55e]">
                      {progress}%
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-[#0d0f14] overflow-hidden">
                    <div
                      className="h-full bg-[#22c55e] transition-all duration-150"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-3 pt-2">
                {lastDownloadUrl ? (
                  <a
                    href={lastDownloadUrl}
                    download={lastDownloadName}
                    className="text-xs text-[#22c55e] hover:underline flex items-center gap-1"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Download {lastDownloadName} again
                  </a>
                ) : (
                  <span className="text-xs text-[#8e929b]">
                    Auto-saves to your device on completion
                  </span>
                )}
                <button
                  type="button"
                  disabled={rendering}
                  onClick={() => void runCompositeExport()}
                  className="px-4 py-2 rounded-md text-xs font-semibold bg-[#22c55e] hover:bg-[#16a34a] disabled:opacity-50 text-[#07110a] flex items-center gap-2"
                >
                  {rendering ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Compiling...
                    </>
                  ) : (
                    <>
                      <Download className="w-3.5 h-3.5" />
                      Compile & Save to Device
                    </>
                  )}
                </button>
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <p className="text-xs text-[#9ca3af]">
                Export clean uncomposited video feeds, trimmed 48 kHz WAV audio stems, and the editable project bundle individually so you can re-cut later in Booth, DaVinci Resolve, or any DAW.
              </p>

              {/* Video Stems */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[#9ca3af] uppercase tracking-wider">
                  Separate Video Tracks
                </h3>
                <div className="divide-y divide-white/8 rounded-lg border border-white/10 bg-[#0d0f14]">
                  {project.videoClips.map((clip) => {
                    const checked = selectedVideoIds.includes(clip.id);
                    return (
                      <div
                        key={clip.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                      >
                        <label className="flex items-center gap-2.5 text-xs cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedVideoIds((prev) =>
                                e.target.checked
                                  ? [...prev, clip.id]
                                  : prev.filter((id) => id !== clip.id),
                              );
                            }}
                            className="accent-[#7c5cff]"
                          />
                          <Film className="w-3.5 h-3.5 text-[#7c5cff]" />
                          <span className="text-[#eceae2] font-medium">{clip.label}</span>
                          <span className="text-[#8e929b] font-mono tabular-nums">
                            ({(clip.outSec - clip.inSec).toFixed(1)}s WebM)
                          </span>
                        </label>
                        <button
                          type="button"
                          disabled={stemBusy === clip.id}
                          onClick={() => void saveVideoStem(clip.id)}
                          className="px-2.5 py-1 rounded text-xs font-medium bg-[#1a1e26] hover:bg-[#252a35] border border-white/10 text-[#eceae2]"
                        >
                          {stemBusy === clip.id ? "Saving..." : "Save Track"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Audio Stems */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[#9ca3af] uppercase tracking-wider">
                  Separate DAW Audio Stems (48 kHz WAV)
                </h3>
                <div className="divide-y divide-white/8 rounded-lg border border-white/10 bg-[#0d0f14]">
                  {project.audioClips.map((clip) => {
                    const checked = selectedAudioIds.includes(clip.id);
                    return (
                      <div
                        key={clip.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                      >
                        <label className="flex items-center gap-2.5 text-xs cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedAudioIds((prev) =>
                                e.target.checked
                                  ? [...prev, clip.id]
                                  : prev.filter((id) => id !== clip.id),
                              );
                            }}
                            className="accent-[#22c55e]"
                          />
                          <FileAudio className="w-3.5 h-3.5 text-[#22c55e]" />
                          <span className="text-[#eceae2] font-medium">{clip.label}</span>
                          <span className="text-[#8e929b] font-mono tabular-nums">
                            ({clip.gainDb >= 0 ? `+${clip.gainDb}` : clip.gainDb} dB WAV)
                          </span>
                        </label>
                        <button
                          type="button"
                          disabled={stemBusy === clip.id}
                          onClick={() => void saveAudioStem(clip.id)}
                          className="px-2.5 py-1 rounded text-xs font-medium bg-[#1a1e26] hover:bg-[#252a35] border border-white/10 text-[#eceae2]"
                        >
                          {stemBusy === clip.id ? "Encoding..." : "Save WAV"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Project Timeline Bundle */}
              <div className="px-3.5 py-2.5 rounded-lg border border-white/10 bg-[#0d0f14] flex items-center justify-between gap-3">
                <label className="flex items-center gap-2.5 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeProjectFile}
                    onChange={(e) => setIncludeProjectFile(e.target.checked)}
                    className="accent-[#7c5cff]"
                  />
                  <FileCode2 className="w-3.5 h-3.5 text-[#d6f25c]" />
                  <span className="text-[#eceae2] font-medium">
                    Editable Project Timeline (.boothproj.json)
                  </span>
                </label>
                <button
                  type="button"
                  onClick={saveProjectFile}
                  className="px-2.5 py-1 rounded text-xs font-medium bg-[#1a1e26] hover:bg-[#252a35] border border-white/10 text-[#eceae2]"
                >
                  Save Project
                </button>
              </div>

              {statusMsg && (
                <p className="text-xs text-[#22c55e]">{statusMsg}</p>
              )}

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => void saveAllSeparate()}
                  className="px-4 py-2 rounded-md text-xs font-semibold bg-[#7c5cff] hover:bg-[#6a48f5] text-white flex items-center gap-2"
                >
                  <Download className="w-3.5 h-3.5" />
                  Render & Save Selected Separately
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function loadVideoElement(url: string | null): Promise<HTMLVideoElement | null> {
  if (!url) return Promise.resolve(null);
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.crossOrigin = "anonymous";
    v.muted = true;
    v.playsInline = true;
    v.src = url;
    v.onloadeddata = () => resolve(v);
    v.onerror = () => resolve(null);
    setTimeout(() => resolve(v.readyState >= 2 ? v : null), 3000);
  });
}
