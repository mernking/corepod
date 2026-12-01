import type { PairKind, PeerInfo, PeerRole, SessionInfo } from "../types/studio";
import { audioEngine, generateTonePcm } from "./audioEngine";

export interface RoomEventHandlers {
  onWelcome?: (id: string, role: PeerRole, peers: PeerInfo[], recording: boolean, sid: string) => void;
  onPeersChange?: (peers: PeerInfo[]) => void;
  onAudioLevel?: (id: string, peak: number) => void;
  onRemoteStream?: (id: string, stream: MediaStream) => void;
  onRemoteFrame?: (id: string, dataUrl: string) => void;
  onRecordingChange?: (recording: boolean, sid: string) => void;
  onSessionUpdated?: (session: SessionInfo) => void;
  onStatus?: (msg: string) => void;
  onConnectionChange?: (connected: boolean) => void;
}

export class BoothRoomClient {
  private ws: WebSocket | null = null;
  private pcs = new Map<string, RTCPeerConnection>();
  private remoteStreams = new Map<string, MediaStream>();
  private selfId = "";
  private selfRole: PeerRole = "guest";
  private peers = new Map<string, PeerInfo>();
  private localStream: MediaStream | null = null;
  private frameTimer: number | null = null;
  private captureCanvas: HTMLCanvasElement | null = null;
  private captureVideo: HTMLVideoElement | null = null;
  private handlers: RoomEventHandlers;
  private connected = false;
  private shouldStayConnected = false;
  private lastJoinConfig: {
    name: string;
    role: PeerRole;
    pairTarget?: string;
    pairKind?: PairKind;
  } | null = null;

  constructor(handlers: RoomEventHandlers) {
    this.handlers = handlers;
  }

  getSelfId(): string {
    return this.selfId;
  }

  getSelfRole(): PeerRole {
    return this.selfRole;
  }

  isConnected(): boolean {
    return this.connected;
  }

  connect(opts: {
    name: string;
    role: PeerRole;
    pairTarget?: string;
    pairKind?: PairKind;
  }): void {
    this.disconnect();
    this.shouldStayConnected = true;
    this.lastJoinConfig = opts;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws`;
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onopen = () => {
      this.connected = true;
      this.handlers.onConnectionChange?.(true);
      ws.send(
        JSON.stringify({
          t: "hello",
          name: opts.name,
          role: opts.role,
          pairTarget: opts.pairTarget,
          pairKind: opts.pairKind,
        }),
      );
    };

    ws.onmessage = async (ev) => {
      if (typeof ev.data === "string") {
        await this.handleText(ev.data);
        return;
      }
      this.handleBinary(new Uint8Array(ev.data as ArrayBuffer));
    };

    ws.onclose = () => {
      this.connected = false;
      this.handlers.onConnectionChange?.(false);
      this.cleanupPeers();
      if (this.shouldStayConnected && this.lastJoinConfig) {
        window.setTimeout(() => {
          if (this.shouldStayConnected && this.lastJoinConfig && !this.connected) {
            this.connect(this.lastJoinConfig);
          }
        }, 1500);
      }
    };

    ws.onerror = () => {
      this.handlers.onStatus?.("Studio link interrupted — retrying");
    };
  }

  disconnect(): void {
    this.shouldStayConnected = false;
    this.stopVideoRelay();
    this.cleanupPeers();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.connected = false;
    this.handlers.onConnectionChange?.(false);
  }

  private cleanupPeers(): void {
    for (const pc of this.pcs.values()) {
      try {
        pc.close();
      } catch {
        // ignore
      }
    }
    this.pcs.clear();
    this.remoteStreams.clear();
    this.peers.clear();
  }

  setLocalMediaStream(stream: MediaStream | null): void {
    this.localStream = stream;
    for (const [peerId, pc] of this.pcs) {
      const senders = pc.getSenders();
      senders.forEach((s) => {
        try {
          pc.removeTrack(s);
        } catch {
          // ignore
        }
      });
      if (stream) {
        stream.getTracks().forEach((track) => {
          pc.addTrack(track, stream);
        });
      }
      void this.negotiate(peerId, pc);
    }

    if (stream && stream.getVideoTracks().length > 0) {
      this.startVideoRelay(stream);
    } else {
      this.stopVideoRelay();
    }
  }

  sendMediaState(state: {
    hasVideo: boolean;
    hasAudio: boolean;
    videoSource: string;
    audioSource: string;
  }): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ t: "media", ...state }));
    }
  }

  sendName(name: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ t: "name", name }));
    }
  }

  sendRecord(on: boolean): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ t: "rec", on }));
    }
  }

  sendPcm(pcm: Int16Array): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || pcm.length === 0) {
      return;
    }
    const copy = new Uint8Array(pcm.byteLength);
    copy.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    this.ws.send(copy);
  }

  sendTestTone(freq = 440): number {
    const pcm = generateTonePcm(freq, 460);
    this.sendPcm(pcm);
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      const v = Math.abs(pcm[i]) / 32768;
      if (v > peak) peak = v;
    }
    return peak;
  }

  private startVideoRelay(stream: MediaStream): void {
    this.stopVideoRelay();
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    void video.play().catch(() => {});

    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 270;
    const ctx = canvas.getContext("2d");

    this.captureVideo = video;
    this.captureCanvas = canvas;

    this.frameTimer = window.setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !ctx) return;
      if (video.readyState < 2) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => {
          if (!blob || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
          void blob.arrayBuffer().then((buf) => {
            if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
            const out = new Uint8Array(2 + buf.byteLength);
            out[0] = 0x56; // 'V'
            out[1] = 0x31; // '1'
            out.set(new Uint8Array(buf), 2);
            this.ws.send(out);
          });
        },
        "image/jpeg",
        0.62,
      );
    }, 110);
  }

  private stopVideoRelay(): void {
    if (this.frameTimer !== null) {
      window.clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
    if (this.captureVideo) {
      this.captureVideo.srcObject = null;
      this.captureVideo = null;
    }
    this.captureCanvas = null;
  }

  private async handleText(text: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    const t = msg.t;
    if (t === "welcome") {
      this.selfId = String(msg.id ?? "");
      this.selfRole = (msg.role as PeerRole) ?? "guest";
      const list = (msg.peers as PeerInfo[]) ?? [];
      this.peers.clear();
      for (const p of list) {
        this.peers.set(p.id, p);
        if (this.selfId < p.id) {
          this.ensurePeerConnection(p.id, true);
        }
      }
      this.handlers.onWelcome?.(
        this.selfId,
        this.selfRole,
        list,
        Boolean(msg.recording),
        String(msg.sid ?? ""),
      );
      this.emitPeers();
    } else if (t === "join") {
      const peer = msg.peer as PeerInfo | undefined;
      if (peer && peer.id !== this.selfId) {
        this.peers.set(peer.id, peer);
        this.emitPeers();
        if (this.selfId < peer.id) {
          this.ensurePeerConnection(peer.id, true);
        }
      }
    } else if (t === "leave") {
      const id = String(msg.id ?? "");
      this.peers.delete(id);
      const pc = this.pcs.get(id);
      if (pc) {
        pc.close();
        this.pcs.delete(id);
      }
      this.remoteStreams.delete(id);
      this.emitPeers();
    } else if (t === "name") {
      const id = String(msg.id ?? "");
      const p = this.peers.get(id);
      if (p) {
        p.name = String(msg.name ?? p.name);
        this.emitPeers();
      }
    } else if (t === "role") {
      const id = String(msg.id ?? "");
      const role = (msg.role as PeerRole) ?? "guest";
      if (id === this.selfId) {
        this.selfRole = role;
      } else {
        const p = this.peers.get(id);
        if (p) p.role = role;
      }
      this.emitPeers();
    } else if (t === "media") {
      const id = String(msg.id ?? "");
      const p = this.peers.get(id);
      if (p) {
        p.hasVideo = Boolean(msg.hasVideo);
        p.hasAudio = Boolean(msg.hasAudio);
        p.videoSource = String(msg.videoSource ?? p.videoSource);
        p.audioSource = String(msg.audioSource ?? p.audioSource);
        this.emitPeers();
      }
    } else if (t === "signal") {
      const from = String(msg.from ?? "");
      await this.handleSignal(from, msg.payload);
    } else if (t === "rec") {
      this.handlers.onRecordingChange?.(
        Boolean(msg.on),
        String(msg.sid ?? ""),
      );
    } else if (t === "session_updated") {
      const session = msg.session as SessionInfo | undefined;
      if (session) this.handlers.onSessionUpdated?.(session);
    } else if (t === "err") {
      this.handlers.onStatus?.(String(msg.m ?? "Studio error"));
    }
  }

  private handleBinary(bytes: Uint8Array): void {
    if (bytes.length < 5) return;
    const isAudio = bytes[0] === 0x42 && bytes[1] === 0x31; // B1
    const isVideo = bytes[0] === 0x56 && bytes[1] === 0x31; // V1
    if (!isAudio && !isVideo) return;

    let i = 2;
    const idLen = bytes[i++];
    if (i + idLen >= bytes.length) return;
    const id = new TextDecoder().decode(bytes.subarray(i, i + idLen));
    i += idLen;
    const nameLen = bytes[i++];
    if (i + nameLen > bytes.length) return;
    i += nameLen;
    const payload = bytes.subarray(i);

    if (isAudio) {
      if (payload.length % 2 !== 0) return;
      const sampleCount = payload.length / 2;
      const f32 = new Float32Array(sampleCount);
      const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      let peak = 0;
      for (let s = 0; s < sampleCount; s++) {
        const val = dv.getInt16(s * 2, true) / 32768;
        f32[s] = val;
        const abs = Math.abs(val);
        if (abs > peak) peak = abs;
      }
      if (id !== this.selfId) {
        audioEngine.playPcm(id, f32);
      }
      this.handlers.onAudioLevel?.(id, peak);
    } else if (isVideo) {
      const blob = new Blob([new Uint8Array(payload)], { type: "image/jpeg" });
      const url = URL.createObjectURL(blob);
      this.handlers.onRemoteFrame?.(id, url);
    }
  }

  private ensurePeerConnection(peerId: string, initiator: boolean): RTCPeerConnection {
    const existing = this.pcs.get(peerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });
    this.pcs.set(peerId, pc);

    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => {
        pc.addTrack(track, this.localStream!);
      });
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(
          JSON.stringify({
            t: "signal",
            to: peerId,
            payload: { candidate: ev.candidate },
          }),
        );
      }
    };

    pc.ontrack = (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      this.remoteStreams.set(peerId, stream);
      this.handlers.onRemoteStream?.(peerId, stream);
    };

    if (initiator) {
      void this.negotiate(peerId, pc);
    }
    return pc;
  }

  private async negotiate(peerId: string, pc: RTCPeerConnection): Promise<void> {
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(
          JSON.stringify({
            t: "signal",
            to: peerId,
            payload: { sdp: pc.localDescription },
          }),
        );
      }
    } catch {
      // fallback relay remains active
    }
  }

  private async handleSignal(from: string, payload: unknown): Promise<void> {
    if (!payload || typeof payload !== "object") return;
    const data = payload as {
      sdp?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
    };
    const pc = this.ensurePeerConnection(from, false);
    try {
      if (data.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        if (data.sdp.type === "offer") {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          this.ws?.send(
            JSON.stringify({
              t: "signal",
              to: from,
              payload: { sdp: pc.localDescription },
            }),
          );
        }
      } else if (data.candidate) {
        await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
      }
    } catch {
      // ignore stale signaling candidates
    }
  }

  private emitPeers(): void {
    this.handlers.onPeersChange?.(Array.from(this.peers.values()));
  }
}
