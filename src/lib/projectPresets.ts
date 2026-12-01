import type {
  AudioClip,
  ColorGradeSettings,
  CompositionSettings,
  EditorProject,
  SessionInfo,
  VideoClip,
} from "../types/studio";
import { syntheticPeaks } from "./audioEngine";

export interface BackgroundSwatch {
  id: string;
  label: string;
  mode: "image" | "gradient";
  stops: [string, string, string?];
  angle: number;
}

export const BACKGROUND_SWATCHES: BackgroundSwatch[] = [
  {
    id: "aurora-slate",
    label: "Slate Aurora",
    mode: "image",
    stops: ["#0b1318", "#18333a", "#0f1e24"],
    angle: 135,
  },
  {
    id: "emerald-studio",
    label: "Booth Moss",
    mode: "image",
    stops: ["#121810", "#22331b", "#0f120d"],
    angle: 145,
  },
  {
    id: "sunset-amber",
    label: "Warm Dusk",
    mode: "image",
    stops: ["#241418", "#5b242c", "#1c1322"],
    angle: 130,
  },
  {
    id: "resolve-violet",
    label: "Resolve Indigo",
    mode: "image",
    stops: ["#121126", "#2c2254", "#0e131f"],
    angle: 140,
  },
  {
    id: "cobalt-mist",
    label: "Cobalt Mist",
    mode: "gradient",
    stops: ["#0b172a", "#1d4ed8", "#0f172a"],
    angle: 125,
  },
  {
    id: "teal-horizon",
    label: "Teal Horizon",
    mode: "gradient",
    stops: ["#091a1c", "#0f766e", "#111827"],
    angle: 135,
  },
  {
    id: "crimson-noir",
    label: "Crimson Noir",
    mode: "gradient",
    stops: ["#1a0b0e", "#7f1d1d", "#0f0d12"],
    angle: 135,
  },
  {
    id: "graphite-matte",
    label: "Graphite Matte",
    mode: "gradient",
    stops: ["#18181b", "#27272a", "#09090b"],
    angle: 160,
  },
];

export const COLOR_GRADE_PRESETS: ColorGradeSettings[] = [
  {
    presetName: "Neutral",
    exposure: 0,
    contrast: 1,
    saturation: 1,
    temperature: 0,
    vignette: 0.12,
  },
  {
    presetName: "Cinema Warm",
    exposure: 0.04,
    contrast: 1.14,
    saturation: 1.08,
    temperature: 14,
    vignette: 0.28,
  },
  {
    presetName: "Teal & Amber",
    exposure: 0.02,
    contrast: 1.18,
    saturation: 1.15,
    temperature: -10,
    vignette: 0.3,
  },
  {
    presetName: "Broadcast Crisp",
    exposure: 0.06,
    contrast: 1.08,
    saturation: 1.1,
    temperature: 4,
    vignette: 0.06,
  },
  {
    presetName: "Noir Mono",
    exposure: 0.03,
    contrast: 1.28,
    saturation: 0,
    temperature: 0,
    vignette: 0.4,
  },
];

export interface StudioPresetBundle {
  id: string;
  name: string;
  description: string;
  composition: Partial<CompositionSettings>;
  colorGrade?: ColorGradeSettings;
}

export const STUDIO_PRESETS: StudioPresetBundle[] = [
  {
    id: "openscreen-frame",
    name: "OpenScreen Frame",
    description: "Rounded cinema frame over dark aurora canvas with soft shadow",
    composition: {
      backgroundMode: "image",
      backgroundId: "aurora-slate",
      padding: 44,
      cornerRadius: 18,
      shadow: 0.65,
      layoutMode: "pip",
      aspectRatio: "16:9",
    },
  },
  {
    id: "podcast-split",
    name: "Podcast Split",
    description: "Dual-host side-by-side frame with Booth Moss backdrop",
    composition: {
      backgroundMode: "image",
      backgroundId: "emerald-studio",
      padding: 28,
      cornerRadius: 14,
      shadow: 0.45,
      layoutMode: "split",
      aspectRatio: "16:9",
    },
  },
  {
    id: "resolve-clean",
    name: "Resolve Fullscreen",
    description: "Edge-to-edge broadcast master with subtle vignette",
    composition: {
      backgroundMode: "color",
      backgroundColor: "#0b0c0f",
      padding: 0,
      cornerRadius: 0,
      shadow: 0,
      layoutMode: "auto",
      aspectRatio: "16:9",
    },
    colorGrade: COLOR_GRADE_PRESETS[3],
  },
  {
    id: "vertical-reel",
    name: "Vertical 9:16 Clip",
    description: "9:16 portrait export layout for shorts and social clips",
    composition: {
      backgroundMode: "gradient",
      backgroundId: "resolve-violet",
      padding: 24,
      cornerRadius: 20,
      shadow: 0.55,
      layoutMode: "split",
      aspectRatio: "9:16",
    },
  },
];

export const DEFAULT_COMPOSITION: CompositionSettings = {
  backgroundMode: "image",
  backgroundId: "aurora-slate",
  backgroundColor: "#0e1217",
  padding: 40,
  cornerRadius: 16,
  shadow: 0.6,
  motionBlur: false,
  aspectRatio: "16:9",
  layoutMode: "auto",
  pipCorner: "bottom-left",
  pipSize: 0.22,
  pipCircle: true,
  mirrorCamera: false,
};

export function buildProjectFromSession(session: SessionInfo | null): EditorProject {
  if (!session) {
    return {
      id: "proj-default",
      title: "Studio Recording · Master Timeline",
      sessionId: null,
      durationSec: 24,
      composition: { ...DEFAULT_COMPOSITION },
      colorGrade: { ...COLOR_GRADE_PRESETS[0] },
      videoClips: [
        {
          id: "vc-host",
          trackIndex: 0,
          label: "Host Camera (V1)",
          role: "host",
          srcUrl: null,
          startSec: 0,
          durationSec: 24,
          inSec: 0,
          outSec: 24,
          color: "#3b82f6",
        },
        {
          id: "vc-guest",
          trackIndex: 1,
          label: "Guest Feed (V2)",
          role: "guest",
          srcUrl: null,
          startSec: 0,
          durationSec: 24,
          inSec: 0,
          outSec: 24,
          color: "#8b5cf6",
        },
      ],
      audioClips: [
        {
          id: "ac-host",
          trackIndex: 0,
          label: "Ada · Host Mic",
          role: "host",
          srcUrl: null,
          startSec: 0,
          durationSec: 24,
          inSec: 0,
          outSec: 24,
          peaks: syntheticPeaks(160, 1),
          gainDb: 0,
          pan: 0,
          eqLow: 1.5,
          eqMid: 0.5,
          eqHigh: 2.0,
          compressor: true,
          noiseGate: true,
          muted: false,
          solo: false,
        },
        {
          id: "ac-guest",
          trackIndex: 1,
          label: "Alex · Guest Mic",
          role: "guest",
          srcUrl: null,
          startSec: 0,
          durationSec: 24,
          inSec: 0,
          outSec: 24,
          peaks: syntheticPeaks(160, 3),
          gainDb: -1.5,
          pan: 0.1,
          eqLow: 0,
          eqMid: 1,
          eqHigh: 1,
          compressor: true,
          noiseGate: false,
          muted: false,
          solo: false,
        },
      ],
      zoomRegions: [
        {
          id: "z-1",
          startSec: 3.5,
          durationSec: 4.5,
          scale: 1.35,
          focusX: 0.5,
          focusY: 0.45,
        },
      ],
      speedSegments: [],
      annotations: [
        {
          id: "ann-1",
          startSec: 1.0,
          durationSec: 5.0,
          text: "Booth Studio",
          subtext: "Multi-track Podcast & Video Take",
          x: 0.08,
          y: 0.84,
          accentColor: "#22c55e",
        },
      ],
    };
  }

  const durationSec = Math.max(4, Number((session.duration_ms / 1000).toFixed(2)));
  const videoTracks = session.tracks.filter(
    (t) => t.kind === "video" || t.file.endsWith(".webm") || t.file.endsWith(".mp4"),
  );
  const audioTracks = session.tracks.filter(
    (t) =>
      t.role !== "mix" &&
      t.kind !== "video" &&
      (t.kind === "audio" || t.file.endsWith(".wav")),
  );
  const fallbackMix = session.tracks.find((t) => t.role === "mix");

  const videoClips: VideoClip[] =
    videoTracks.length > 0
      ? videoTracks.map((t, idx) => ({
          id: `vc-${t.id}-${idx}`,
          trackIndex: Math.min(1, idx),
          label: `${t.name} (${t.role})`,
          role: t.role,
          srcUrl: `/api/sessions/${session.id}/${t.file}`,
          startSec: 0,
          durationSec,
          inSec: 0,
          outSec: durationSec,
          color: idx === 0 ? "#3b82f6" : "#8b5cf6",
        }))
      : [
          {
            id: `vc-synth-${session.id}`,
            trackIndex: 0,
            label: "Studio Waveform Stage",
            role: "host",
            srcUrl: null,
            startSec: 0,
            durationSec,
            inSec: 0,
            outSec: durationSec,
            color: "#3b82f6",
          },
        ];

  const sourceAudio =
    audioTracks.length > 0 ? audioTracks : fallbackMix ? [fallbackMix] : [];

  const audioClips: AudioClip[] = sourceAudio.map((t, idx) => ({
    id: `ac-${t.id}-${idx}`,
    trackIndex: idx % 3,
    label: `${t.name} · ${t.role}`,
    role: t.role,
    srcUrl: `/api/sessions/${session.id}/${t.file}`,
    startSec: 0,
    durationSec,
    inSec: 0,
    outSec: durationSec,
    peaks: syntheticPeaks(160, idx + 2),
    gainDb: 0,
    pan: 0,
    eqLow: 0,
    eqMid: 0,
    eqHigh: 0,
    compressor: true,
    noiseGate: false,
    muted: false,
    solo: false,
  }));

  return {
    id: `proj-${session.id}`,
    title: `Take ${new Date(session.started_unix_ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
    sessionId: session.id,
    durationSec,
    composition: { ...DEFAULT_COMPOSITION },
    colorGrade: { ...COLOR_GRADE_PRESETS[0] },
    videoClips,
    audioClips,
    zoomRegions: [],
    speedSegments: [],
    annotations: [],
  };
}
