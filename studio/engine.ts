import fs from "node:fs";
import type { Server as HttpServer } from "node:http";
import os from "node:os";
import path from "node:path";
import express, { type Express, type Request, type Response } from "express";
import { WebSocket, WebSocketServer } from "ws";
import {
  cleanName,
  cleanPairKind,
  cleanRole,
  MAX_PEERS,
  SAMPLE_RATE,
  type ClientMsg,
  type PairKind,
  type PeerInfo,
  type PeerRole,
  type ServerMsg,
  type SessionInfo,
  type TrackInfo,
} from "./proto.ts";
import { readPcm, silenceGap, WavWriter, writeMix } from "./wav.ts";

interface Peer {
  id: string;
  name: string;
  role: PeerRole;
  hasVideo: boolean;
  hasAudio: boolean;
  videoSource: string;
  audioSource: string;
  pairTarget?: string;
  pairKind?: PairKind;
  ws: WebSocket;
}

interface LiveTrack {
  name: string;
  role: string;
  wav: WavWriter;
}

interface Recording {
  id: string;
  startedNs: bigint;
  startedUnixMs: number;
  tracks: Map<string, LiveTrack>;
  dir: string;
}

interface Studio {
  nextId: number;
  peers: Map<string, Peer>;
  hostId: string | null;
  recording: Recording | null;
}

export function attachBoothEngine(app: Express, server: HttpServer): void {
  const dataDir = resolveDataDir();
  recoverSessions(dataDir);

  const studio: Studio = {
    nextId: 0,
    peers: new Map(),
    hostId: null,
    recording: null,
  };

  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      peers: studio.peers.size,
      recording: studio.recording !== null,
    });
  });

  app.get("/api/sessions", (_req: Request, res: Response) => {
    res.json(readSessions(dataDir));
  });

  app.post(
    "/api/sessions/:id/video/:trackId",
    express.raw({ type: ["video/*", "application/octet-stream"], limit: "250mb" }),
    (req: Request, res: Response) => {
      const id = String(req.params.id ?? "");
      const trackId = String(req.params.trackId ?? "");
      const rawName = String(req.query.name ?? trackId);
      const rawRole = String(req.query.role ?? "guest");
      if (!safeId(id) || !safeTrackId(trackId)) {
        res.status(400).json({ error: "invalid session or track id" });
        return;
      }
      const body = req.body as Buffer;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        res.status(400).json({ error: "empty video body" });
        return;
      }
      const sessionDir = path.join(dataDir, id);
      if (!fs.existsSync(sessionDir)) {
        fs.mkdirSync(sessionDir, { recursive: true });
      }
      const file = `${trackId}.webm`;
      const filePath = path.join(sessionDir, file);
      fs.writeFileSync(filePath, body);

      const metaPath = path.join(sessionDir, "meta.json");
      let meta: SessionInfo;
      if (fs.existsSync(metaPath)) {
        meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as SessionInfo;
      } else {
        meta = {
          id,
          started_unix_ms: Number(id) || Date.now(),
          duration_ms: 0,
          sample_rate: SAMPLE_RATE,
          live: false,
          tracks: [],
        };
      }
      const existingIdx = meta.tracks.findIndex((t) => t.file === file);
      const trackInfo: TrackInfo = {
        id: `${trackId}_video`,
        name: cleanName(rawName),
        role: rawRole,
        file,
        kind: "video",
      };
      if (existingIdx >= 0) {
        meta.tracks[existingIdx] = trackInfo;
      } else {
        meta.tracks.push(trackInfo);
      }
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf8");
      broadcast(studio, "", { t: "session_updated", session: meta });
      res.json({ ok: true, file, size: body.length, session: meta });
    },
  );

  app.get("/api/sessions/:id/:file", (req: Request, res: Response) => {
    const id = String(req.params.id ?? "");
    const file = String(req.params.file ?? "");
    if (!safeId(id) || !safeMediaFile(file)) {
      res.status(404).end();
      return;
    }
    const filePath = path.join(dataDir, id, file);
    if (!fs.existsSync(filePath)) {
      res.status(404).end();
      return;
    }
    const stat = fs.statSync(filePath);
    const contentType = file.endsWith(".webm")
      ? "video/webm"
      : file.endsWith(".mp4")
        ? "video/mp4"
        : "audio/wav";

    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, "").split("-");
      const start = Number.parseInt(parts[0] || "0", 10);
      const end = parts[1] ? Number.parseInt(parts[1], 10) : stat.size - 1;
      if (
        Number.isNaN(start) ||
        Number.isNaN(end) ||
        start < 0 ||
        end >= stat.size ||
        start > end
      ) {
        res.status(416).setHeader("Content-Range", `bytes */${stat.size}`).end();
        return;
      }
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Length", String(end - start + 1));
      res.setHeader("Content-Type", contentType);
      res.setHeader("Cache-Control", "no-store");
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Length", String(stat.size));
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "no-store");
    fs.createReadStream(filePath).pipe(res);
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
  });

  server.on("upgrade", (req, socket, head) => {
    const rawUrl = req.url || "/";
    const pathname = rawUrl.split("?")[0];
    if (pathname !== "/ws") return;
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws: WebSocket) => {
    let peerId: string | null = null;

    ws.on("message", (data, isBinary) => {
      if (peerId === null) {
        if (isBinary) {
          sendJson(ws, { t: "err", m: "say hello first" });
          ws.close();
          return;
        }
        const text = rawDataToString(data);
        let msg: ClientMsg | null = null;
        try {
          msg = JSON.parse(text) as ClientMsg;
        } catch {
          msg = null;
        }
        if (!msg || msg.t !== "hello") {
          sendJson(ws, { t: "err", m: "say hello first" });
          ws.close();
          return;
        }
        if (studio.peers.size >= MAX_PEERS) {
          sendJson(ws, { t: "err", m: "studio is full" });
          ws.close();
          return;
        }

        studio.nextId += 1;
        const id = `p${studio.nextId.toString(16)}`;
        let role = cleanRole(String(msg.role ?? ""));
        if (role === "host" && studio.hostId !== null) {
          role = "guest";
        }
        const name = cleanName(String(msg.name ?? ""));
        if (role === "host") {
          studio.hostId = id;
        }
        const pairTarget =
          typeof msg.pairTarget === "string" && msg.pairTarget.trim()
            ? msg.pairTarget.trim().slice(0, 24)
            : undefined;
        const pairKind =
          role === "device" ? cleanPairKind(msg.pairKind) : undefined;

        const peers = peerInfos(studio);
        const { recording, sid } = recFlag(studio);

        const peer: Peer = {
          id,
          name,
          role,
          hasVideo: role === "device" && pairKind !== "audio",
          hasAudio: role !== "listener" && (role !== "device" || pairKind !== "video"),
          videoSource: role === "listener" ? "none" : "local",
          audioSource: role === "listener" ? "muted" : "local",
          pairTarget,
          pairKind,
          ws,
        };
        studio.peers.set(id, peer);
        if (studio.recording && role !== "listener") {
          openTrack(studio.recording, id, name, role, true);
        }

        sendJson(ws, {
          t: "welcome",
          id,
          role,
          peers,
          recording,
          sid,
        });
        broadcast(studio, id, {
          t: "join",
          peer: toPeerInfo(peer),
        });
        peerId = id;
        return;
      }

      if (!isBinary) {
        handleText(studio, dataDir, peerId, rawDataToString(data));
      } else {
        const buf = rawDataToBuffer(data);
        handleBinary(studio, peerId, buf);
      }
    });

    ws.on("close", () => {
      if (peerId !== null) {
        leave(studio, peerId);
        peerId = null;
      }
    });

    ws.on("error", () => {
      if (peerId !== null) {
        leave(studio, peerId);
        peerId = null;
      }
    });
  });
}

function toPeerInfo(p: Peer): PeerInfo {
  return {
    id: p.id,
    name: p.name,
    role: p.role,
    hasVideo: p.hasVideo,
    hasAudio: p.hasAudio,
    videoSource: p.videoSource,
    audioSource: p.audioSource,
    pairTarget: p.pairTarget,
    pairKind: p.pairKind,
  };
}

function rawDataToString(data: unknown): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return String(data);
}

function rawDataToBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  return Buffer.alloc(0);
}

function handleText(
  studio: Studio,
  dataDir: string,
  id: string,
  text: string,
): void {
  let msg: ClientMsg;
  try {
    msg = JSON.parse(text) as ClientMsg;
  } catch {
    return;
  }
  if (!msg || typeof msg !== "object") return;

  if (msg.t === "name") {
    const name = cleanName(String(msg.name ?? ""));
    const peer = studio.peers.get(id);
    if (!peer) return;
    peer.name = name;
    if (studio.recording) {
      const track = studio.recording.tracks.get(id);
      if (track) track.name = name;
    }
    broadcast(studio, "", { t: "name", id, name });
  } else if (msg.t === "media") {
    const peer = studio.peers.get(id);
    if (!peer) return;
    peer.hasVideo = Boolean(msg.hasVideo);
    peer.hasAudio = Boolean(msg.hasAudio);
    peer.videoSource = String(msg.videoSource ?? peer.videoSource).slice(0, 48);
    peer.audioSource = String(msg.audioSource ?? peer.audioSource).slice(0, 48);
    broadcast(studio, "", {
      t: "media",
      id,
      hasVideo: peer.hasVideo,
      hasAudio: peer.hasAudio,
      videoSource: peer.videoSource,
      audioSource: peer.audioSource,
    });
  } else if (msg.t === "signal") {
    const target = studio.peers.get(String(msg.to ?? ""));
    if (target && target.ws.readyState === WebSocket.OPEN) {
      sendJson(target.ws, {
        t: "signal",
        from: id,
        payload: msg.payload,
      });
    }
  } else if (msg.t === "rec") {
    if (studio.hostId !== id) {
      const peer = studio.peers.get(id);
      if (peer) {
        sendJson(peer.ws, { t: "err", m: "only the host records" });
      }
      return;
    }
    if (msg.on) {
      if (!studio.recording) {
        startRecording(studio, dataDir);
      }
    } else if (studio.recording) {
      stopRecording(studio);
    }
  }
}

function handleBinary(studio: Studio, id: string, bin: Buffer): void {
  // Check if binary frame is B2 video relay packet: b"V1" + payload
  if (
    bin.length > 4 &&
    bin[0] === 0x56 && // 'V'
    bin[1] === 0x31 // '1'
  ) {
    handleVideoFrame(studio, id, bin.subarray(2));
    return;
  }
  handleAudio(studio, id, bin);
}

function handleVideoFrame(studio: Studio, id: string, jpegPayload: Buffer): void {
  if (jpegPayload.length === 0 || jpegPayload.length > 1024 * 1024) return;
  const peer = studio.peers.get(id);
  if (!peer) return;
  const frame = encodeBinaryFrame(0x56, 0x31, id, peer.name, jpegPayload);
  for (const [pid, other] of studio.peers) {
    if (pid === id) continue;
    if (other.ws.readyState === WebSocket.OPEN) {
      other.ws.send(frame, { binary: true });
    }
  }
}

function handleAudio(studio: Studio, id: string, bin: Buffer): void {
  const pcmLen = bin.length & ~1;
  if (pcmLen === 0 || pcmLen > SAMPLE_RATE * 4) return;
  const pcm = pcmLen === bin.length ? bin : bin.subarray(0, pcmLen);

  const peer = studio.peers.get(id);
  if (!peer) return;
  if (peer.role === "listener") return;
  const { name, role } = peer;

  const frame = encodeBinaryFrame(0x42, 0x31, id, name, pcm);
  for (const [pid, other] of studio.peers) {
    if (pid === id) continue;
    if (other.ws.readyState === WebSocket.OPEN) {
      other.ws.send(frame, { binary: true });
    }
  }

  const rec = studio.recording;
  if (!rec) return;
  const timeline = timelineSamples(rec.startedNs);

  if (!rec.tracks.has(id)) {
    openTrack(rec, id, name, role, false);
  }
  const track = rec.tracks.get(id);
  if (!track) return;

  const gap = silenceGap(track.wav.samples, timeline, pcm.length / 2);
  if (gap > 0) {
    track.wav.writeSilence(gap);
  }
  track.wav.writePcm(pcm);
}

function startRecording(studio: Studio, dataDir: string): void {
  const nowMs = Date.now();
  const id = String(nowMs);
  const dir = path.join(dataDir, id);
  fs.mkdirSync(dir, { recursive: true });

  const rec: Recording = {
    id,
    startedNs: process.hrtime.bigint(),
    startedUnixMs: nowMs,
    tracks: new Map(),
    dir,
  };

  for (const [pid, p] of studio.peers) {
    if (p.role !== "listener") {
      openTrack(rec, pid, p.name, p.role, false);
    }
  }

  studio.recording = rec;
  broadcast(studio, "", { t: "rec", on: true, sid: id });
}

function stopRecording(studio: Studio): void {
  const rec = studio.recording;
  if (!rec) return;
  studio.recording = null;
  finalize(rec);
  broadcast(studio, "", { t: "rec", on: false, sid: rec.id });
}

function openTrack(
  rec: Recording,
  id: string,
  name: string,
  role: string,
  padNow: boolean,
): void {
  const filePath = path.join(rec.dir, `${id}.wav`);
  let wav: WavWriter;
  try {
    wav = WavWriter.create(filePath);
  } catch (err) {
    console.error("track create failed:", err);
    return;
  }
  if (padNow) {
    wav.writeSilence(timelineSamples(rec.startedNs));
  }
  rec.tracks.set(id, { name, role, wav });
}

function finalize(rec: Recording): void {
  const timeline = timelineSamples(rec.startedNs);
  for (const track of rec.tracks.values()) {
    try {
      track.wav.padTo(timeline);
    } finally {
      track.wav.close();
    }
  }

  const pcmTracks: Int16Array[] = [];
  const infos: TrackInfo[] = [];
  for (const [id, track] of rec.tracks) {
    const file = `${id}.wav`;
    const filePath = path.join(rec.dir, file);
    try {
      pcmTracks.push(readPcm(filePath));
    } catch {
      // ignore missing/unreadable track
    }
    infos.push({
      id,
      name: track.name,
      role: track.role,
      file,
      kind: "audio",
    });
  }

  try {
    writeMix(path.join(rec.dir, "mix.wav"), pcmTracks);
    infos.unshift({
      id: "mix",
      name: "Mix",
      role: "mix",
      file: "mix.wav",
      kind: "mix",
    });
  } catch (err) {
    console.error("mix write failed:", err);
  }

  const durationMs = Math.floor((timeline * 1000) / SAMPLE_RATE);
  const metaPath = path.join(rec.dir, "meta.json");
  let existingVideos: TrackInfo[] = [];
  if (fs.existsSync(metaPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(metaPath, "utf8")) as SessionInfo;
      existingVideos = existing.tracks.filter((t) => t.kind === "video");
    } catch {
      existingVideos = [];
    }
  }

  const meta: SessionInfo = {
    id: rec.id,
    started_unix_ms: rec.startedUnixMs,
    duration_ms: durationMs,
    sample_rate: SAMPLE_RATE,
    live: false,
    tracks: [...infos, ...existingVideos],
  };

  try {
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf8");
  } catch (err) {
    console.error("meta write failed:", err);
  }
}

function leave(studio: Studio, id: string): void {
  if (!studio.peers.has(id)) return;
  studio.peers.delete(id);
  const wasHost = studio.hostId === id;
  broadcast(studio, "", { t: "leave", id });
  if (wasHost) {
    let nextHostId: string | null = null;
    for (const [pid, p] of studio.peers) {
      if (p.role === "guest" || p.role === "host") {
        nextHostId = pid;
        break;
      }
    }
    studio.hostId = nextHostId;
    if (nextHostId !== null) {
      const peer = studio.peers.get(nextHostId);
      if (peer) peer.role = "host";
      broadcast(studio, "", { t: "role", id: nextHostId, role: "host" });
    }
    if (studio.recording) {
      stopRecording(studio);
    }
  }
}

function broadcast(studio: Studio, skip: string, msg: ServerMsg): void {
  const text = JSON.stringify(msg);
  for (const [id, peer] of studio.peers) {
    if (id === skip) continue;
    if (peer.ws.readyState === WebSocket.OPEN) {
      peer.ws.send(text);
    }
  }
}

function sendJson(ws: WebSocket, msg: ServerMsg): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function peerInfos(studio: Studio): PeerInfo[] {
  const out: PeerInfo[] = [];
  for (const p of studio.peers.values()) {
    out.push(toPeerInfo(p));
  }
  return out;
}

function recFlag(studio: Studio): { recording: boolean; sid: string } {
  if (studio.recording) {
    return { recording: true, sid: studio.recording.id };
  }
  return { recording: false, sid: "" };
}

function encodeBinaryFrame(
  magic0: number,
  magic1: number,
  id: string,
  name: string,
  payload: Buffer,
): Buffer {
  const idB = Buffer.from(id, "utf8");
  const nameB = Buffer.from(name, "utf8");
  const idLen = Math.min(idB.length, 255);
  const nameLen = Math.min(nameB.length, 255);
  const out = Buffer.allocUnsafe(4 + idLen + nameLen + payload.length);
  out[0] = magic0;
  out[1] = magic1;
  out[2] = idLen;
  idB.copy(out, 3, 0, idLen);
  out[3 + idLen] = nameLen;
  nameB.copy(out, 4 + idLen, 0, nameLen);
  payload.copy(out, 4 + idLen + nameLen);
  return out;
}

function timelineSamples(startedNs: bigint): number {
  const elapsedNs = process.hrtime.bigint() - startedNs;
  const elapsedSec = Number(elapsedNs) / 1e9;
  return Math.max(0, Math.floor(elapsedSec * SAMPLE_RATE));
}

function safeId(id: string): boolean {
  return id.length > 0 && id.length < 24 && /^[0-9]+$/.test(id);
}

function safeTrackId(id: string): boolean {
  return id.length > 0 && id.length < 32 && /^[a-zA-Z0-9_-]+$/.test(id);
}

function safeMediaFile(file: string): boolean {
  const ext = file.endsWith(".wav")
    ? ".wav"
    : file.endsWith(".webm")
      ? ".webm"
      : file.endsWith(".mp4")
        ? ".mp4"
        : null;
  if (!ext) return false;
  const stem = file.slice(0, -ext.length);
  return stem.length > 0 && stem.length < 40 && /^[a-zA-Z0-9_-]+$/.test(stem);
}

function readSessions(root: string): SessionInfo[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: SessionInfo[] = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const metaPath = path.join(root, ent.name, "meta.json");
    try {
      const text = fs.readFileSync(metaPath, "utf8");
      const info = JSON.parse(text) as SessionInfo;
      out.push(info);
    } catch {
      continue;
    }
  }
  out.sort((a, b) => b.started_unix_ms - a.started_unix_ms);
  return out;
}

function recoverSessions(root: string): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const metaPath = path.join(root, ent.name, "meta.json");
    try {
      const text = fs.readFileSync(metaPath, "utf8");
      const info = JSON.parse(text) as SessionInfo;
      if (!info.live) continue;
      info.live = false;
      fs.writeFileSync(metaPath, JSON.stringify(info, null, 2), "utf8");
    } catch {
      continue;
    }
  }
}

function resolveDataDir(): string {
  const envDir = process.env.BOOTH_DATA?.trim();
  const candidates = [
    ...(envDir ? [path.resolve(envDir)] : []),
    path.join(process.cwd(), "booth-data"),
    path.join(os.tmpdir(), "booth-data"),
  ];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch {
      continue;
    }
  }
  return path.join(os.tmpdir(), "booth-data");
}
