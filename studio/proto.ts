export const SAMPLE_RATE = 48_000;
export const MAX_PEERS = 24;

export type PeerRole = "host" | "guest" | "listener" | "device";
export type PairKind = "video" | "audio" | "both";

export type ClientMsg =
  | {
      t: "hello";
      name: string;
      role: string;
      pairTarget?: string;
      pairKind?: PairKind;
    }
  | { t: "rec"; on: boolean }
  | { t: "name"; name: string }
  | {
      t: "media";
      hasVideo: boolean;
      hasAudio: boolean;
      videoSource: string;
      audioSource: string;
    }
  | { t: "signal"; to: string; payload: unknown };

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

export type ServerMsg =
  | {
      t: "welcome";
      id: string;
      role: PeerRole;
      peers: PeerInfo[];
      recording: boolean;
      sid: string;
    }
  | { t: "join"; peer: PeerInfo }
  | { t: "leave"; id: string }
  | { t: "name"; id: string; name: string }
  | { t: "role"; id: string; role: PeerRole }
  | {
      t: "media";
      id: string;
      hasVideo: boolean;
      hasAudio: boolean;
      videoSource: string;
      audioSource: string;
    }
  | { t: "signal"; from: string; payload: unknown }
  | { t: "rec"; on: boolean; sid: string }
  | { t: "session_updated"; session: SessionInfo }
  | { t: "err"; m: string };

export function cleanName(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) continue;
    out += ch;
    if ([...out].length >= 32) break;
  }
  const trimmed = out.trim();
  return trimmed.length === 0 ? "Guest" : trimmed;
}

export function cleanRole(raw: string): PeerRole {
  if (raw === "host") return "host";
  if (raw === "listener") return "listener";
  if (raw === "device") return "device";
  return "guest";
}

export function cleanPairKind(raw: unknown): PairKind {
  if (raw === "audio") return "audio";
  if (raw === "both") return "both";
  return "video";
}
