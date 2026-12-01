export type WorkspaceMode = "media" | "record" | "edit";

export type PeerRole = "host" | "guest" | "listener" | "device";
export type PairKind = "video" | "audio" | "both";

export interface PeerInfo {
  id: string;
  name: string;
  role: PeerRole;
  hasVideo: boolean;
  hasAudio: boolean;
  videoSource: string;
  audioSource: string;
  pairTarget?: string;
  pairKind?: PairKind;
}

export interface TrackInfo {
  id: string;
  name: string;
  role: string;
  file: string;
  kind?: "audio" | "video" | "mix";
}

export interface SessionInfo {
  id: string;
  started_unix_ms: number;
  duration_ms: number;
  sample_rate: number;
  live: boolean;
  tracks: TrackInfo[];
}

export interface LivePeerState extends PeerInfo {
  isSelf: boolean;
  level: number;
  peaks: number[];
  stream: MediaStream | null;
  remoteFrameUrl: string | null;
  mutedLocal: boolean;
  soloLocal: boolean;
  gainLocal: number;
}

export type BackgroundMode = "image" | "gradient" | "color";
export type LayoutMode = "auto" | "split" | "pip" | "spotlight";
export type AspectRatio = "16:9" | "16:10" | "9:16" | "1:1";
export type PipCorner = "bottom-left" | "bottom-right" | "top-left" | "top-right";

export interface CompositionSettings {
  backgroundMode: BackgroundMode;
  backgroundId: string;
  backgroundColor: string;
  padding: number;
  cornerRadius: number;
  shadow: number;
  motionBlur: boolean;
  aspectRatio: AspectRatio;
  layoutMode: LayoutMode;
  pipCorner: PipCorner;
  pipSize: number;
  pipCircle: boolean;
  mirrorCamera: boolean;
}

export interface ColorGradeSettings {
  presetName: string;
  exposure: number; // -0.5 to 0.5
  contrast: number; // 0.5 to 1.8
  saturation: number; // 0 to 2.0
  temperature: number; // -40 to 40
  vignette: number; // 0 to 0.8
}

export interface VideoClip {
  id: string;
  trackIndex: number; // 0 = V1, 1 = V2
  label: string;
  role: string;
  srcUrl: string | null;
  startSec: number;
  durationSec: number;
  inSec: number;
  outSec: number;
  color: string;
}

export interface AudioClip {
  id: string;
  trackIndex: number; // 0 = A1, 1 = A2, 2 = A3
  label: string;
  role: string;
  srcUrl: string | null;
  startSec: number;
  durationSec: number;
  inSec: number;
  outSec: number;
  peaks: number[];
  gainDb: number; // -24 to +12
  pan: number; // -1 to +1
  eqLow: number; // -12 to +12
  eqMid: number; // -12 to +12
  eqHigh: number; // -12 to +12
  compressor: boolean;
  noiseGate: boolean;
  muted: boolean;
  solo: boolean;
}

export interface ZoomRegion {
  id: string;
  startSec: number;
  durationSec: number;
  scale: number; // 1.1 to 3.0
  focusX: number; // 0 to 1
  focusY: number; // 0 to 1
}

export interface SpeedSegment {
  id: string;
  startSec: number;
  durationSec: number;
  rate: number; // 0.5 to 2.0
}

export interface AnnotationItem {
  id: string;
  startSec: number;
  durationSec: number;
  text: string;
  subtext?: string;
  x: number; // 0 to 1
  y: number; // 0 to 1
  accentColor: string;
}

export interface EditorProject {
  id: string;
  title: string;
  sessionId: string | null;
  durationSec: number;
  composition: CompositionSettings;
  colorGrade: ColorGradeSettings;
  videoClips: VideoClip[];
  audioClips: AudioClip[];
  zoomRegions: ZoomRegion[];
  speedSegments: SpeedSegment[];
  annotations: AnnotationItem[];
}

export type EditorTool = "select" | "razor";
export type InspectorTab =
  | "composition"
  | "camera"
  | "audio"
  | "zoom"
  | "annotations"
  | "color";
