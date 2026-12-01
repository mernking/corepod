import { useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  Check,
  Copy,
  Eye,
  EyeOff,
  Headphones,
  Link2,
  Mic,
  MicOff,
  Monitor,
  Radio,
  Scissors,
  Sliders,
  Square,
  Users,
  Video,
  Volume2,
  VolumeX,
} from "lucide-react";
import type {
  LivePeerState,
  PairKind,
  PeerInfo,
  PeerRole,
  SessionInfo,
} from "../types/studio";
import { audioEngine } from "../lib/audioEngine";
import { BoothRoomClient } from "../lib/roomClient";

interface RecordStudioProps {
  onSessionRecorded: (session: SessionInfo) => void;
  onOpenTakeInEditor: (session: SessionInfo) => void;
  onRecordingStateChange: (recording: boolean) => void;
  onRefreshSessions: () => Promise<SessionInfo[]>;
}

type VideoMode = "camera" | "screen" | "paired" | "off";
type AudioMode = "mic" | "paired" | "tone" | "muted";

export function RecordStudio({
  onSessionRecorded,
  onOpenTakeInEditor,
  onRecordingStateChange,
  onRefreshSessions,
}: RecordStudioProps) {
  // Parse URL params for guest / listener / companion device pairing
  const urlParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const initialRole: PeerRole = useMemo(() => {
    const as = urlParams.get("as");
    const role = urlParams.get("role");
    if (role === "device" || urlParams.get("pair")) return "device";
    if (as === "listener") return "listener";
    if (as === "guest") return "guest";
    return "host";
  }, [urlParams]);
  const pairTargetParam = urlParams.get("for") ?? undefined;
  const pairKindParam = (urlParams.get("pair") as PairKind | null) ?? undefined;

  const [inRoom, setInRoom] = useState(false);
  const [name, setName] = useState(() => {
    const saved = localStorage.getItem("booth-name");
    if (saved) return saved;
    if (initialRole === "device") return "2nd Camera";
    if (initialRole === "listener") return "Listener";
    return initialRole === "guest" ? "Alex" : "Ada";
  });
  const [pickedRole, setPickedRole] = useState<PeerRole>(initialRole);
  const [selfId, setSelfId] = useState("");
  const [selfRole, setSelfRole] = useState<PeerRole>(initialRole);
  const [wsConnected, setWsConnected] = useState(false);
  const [peers, setPeers] = useState<LivePeerState[]>([]);
  const [showListeners, setShowListeners] = useState(true);
  const [showPairPanel, setShowPairPanel] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Local media routing (can split video & audio across devices!)
  const [videoMode, setVideoMode] = useState<VideoMode>(
    initialRole === "listener"
      ? "off"
      : initialRole === "device" && pairKindParam === "audio"
        ? "off"
        : "camera",
  );
  const [audioMode, setAudioMode] = useState<AudioMode>(
    initialRole === "listener"
      ? "muted"
      : initialRole === "device" && pairKindParam === "video"
        ? "muted"
        : "mic",
  );
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState<string>("");
  const [selectedAudioId, setSelectedAudioId] = useState<string>("");

  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null);
  const [selfLevel, setSelfLevel] = useState(0);
  const [selfPeaks, setSelfPeaks] = useState<number[]>(() => new Array(36).fill(0.05));
  const [selfMuted, setSelfMuted] = useState(false);
  const [selfGain, setSelfGain] = useState(1);

  const [recording, setRecording] = useState(false);
  const [activeSid, setActiveSid] = useState("");
  const [recElapsedSec, setRecElapsedSec] = useState(0);
  const [statusMsg, setStatusMsg] = useState("");
  const [lastCompletedTake, setLastCompletedTake] = useState<SessionInfo | null>(null);

  const clientRef = useRef<BoothRoomClient | null>(null);
  const mediaRecordersRef = useRef<
    Map<
      string,
      {
        recorder: MediaRecorder;
        chunks: Blob[];
        name: string;
        role: string;
        cleanup?: () => void;
      }
    >
  >(new Map());
  const uploadPromisesRef = useRef<Promise<void>[]>([]);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const remoteFramesRef = useRef<Map<string, string>>(new Map());
  const peerAudioRef = useRef<Map<string, { level: number; peaks: number[]; muted: boolean; solo: boolean; gain: number }>>(new Map());
  const activeSidRef = useRef("");

  const peersRef = useRef<LivePeerState[]>(peers);
  const selfIdRef = useRef(selfId);
  const selfRoleRef = useRef<PeerRole>(selfRole);
  const nameRef = useRef(name);
  const videoModeRef = useRef<VideoMode>(videoMode);
  const audioModeRef = useRef<AudioMode>(audioMode);
  const localVideoStreamRef = useRef<MediaStream | null>(localVideoStream);
  const selfMutedRef = useRef(selfMuted);
  const selfGainRef = useRef(selfGain);

  useEffect(() => {
    peersRef.current = peers;
  }, [peers]);

  useEffect(() => {
    selfIdRef.current = selfId;
  }, [selfId]);

  useEffect(() => {
    selfRoleRef.current = selfRole;
  }, [selfRole]);

  useEffect(() => {
    nameRef.current = name;
  }, [name]);

  useEffect(() => {
    videoModeRef.current = videoMode;
  }, [videoMode]);

  useEffect(() => {
    audioModeRef.current = audioMode;
  }, [audioMode]);

  useEffect(() => {
    localVideoStreamRef.current = localVideoStream;
  }, [localVideoStream]);

  useEffect(() => {
    selfMutedRef.current = selfMuted;
  }, [selfMuted]);

  useEffect(() => {
    selfGainRef.current = selfGain;
  }, [selfGain]);

  useEffect(() => {
    activeSidRef.current = activeSid;
  }, [activeSid]);

  useEffect(() => {
    onRecordingStateChange(recording);
  }, [recording, onRecordingStateChange]);

  // Enumerate cameras & mics
  const refreshDevices = async () => {
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      setVideoDevices(devs.filter((d) => d.kind === "videoinput"));
      setAudioDevices(devs.filter((d) => d.kind === "audioinput"));
    } catch {
      // ignore if permissions not granted yet
    }
  };

  useEffect(() => {
    void refreshDevices();
  }, []);

  // Recording clock
  useEffect(() => {
    if (!recording) {
      setRecElapsedSec(0);
      return;
    }
    const t0 = performance.now();
    const id = window.setInterval(() => {
      setRecElapsedSec((performance.now() - t0) / 1000);
    }, 100);
    return () => window.clearInterval(id);
  }, [recording]);

  // Decay self & peer levels smoothly
  useEffect(() => {
    const id = window.setInterval(() => {
      setSelfLevel((v) => (v < 0.015 ? 0 : v * 0.84));
      setPeers((prev) =>
        prev.map((p) => {
          const st = peerAudioRef.current.get(p.id);
          if (!st) return p;
          st.level = st.level < 0.015 ? 0 : st.level * 0.84;
          return { ...p, level: st.level, peaks: [...st.peaks] };
        }),
      );
    }, 50);
    return () => window.clearInterval(id);
  }, []);

  // Sync local video element
  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = localVideoStream;
    }
  }, [localVideoStream, inRoom]);

  // Auto-join if opened as a paired companion device
  useEffect(() => {
    if (initialRole === "device" && pairTargetParam && !inRoom) {
      enterRoom();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clientRef.current?.disconnect();
      audioEngine.stopMic();
      localVideoStream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mergePeerList = (rawPeers: PeerInfo[]) => {
    setPeers(
      rawPeers.map((p) => {
        const audio = peerAudioRef.current.get(p.id) ?? {
          level: 0,
          peaks: new Array(36).fill(0.04),
          muted: false,
          solo: false,
          gain: 1,
        };
        peerAudioRef.current.set(p.id, audio);
        return {
          ...p,
          isSelf: false,
          level: audio.level,
          peaks: audio.peaks,
          stream: remoteStreamsRef.current.get(p.id) ?? null,
          remoteFrameUrl: remoteFramesRef.current.get(p.id) ?? null,
          mutedLocal: audio.muted,
          soloLocal: audio.solo,
          gainLocal: audio.gain,
        };
      }),
    );
  };

  const applyVideoCapture = async (mode: VideoMode, deviceId?: string) => {
    localVideoStream?.getTracks().forEach((t) => t.stop());
    if (mode === "off" || mode === "paired") {
      setLocalVideoStream(null);
      clientRef.current?.setLocalMediaStream(null);
      clientRef.current?.sendMediaState({
        hasVideo: mode === "paired",
        hasAudio: audioMode !== "muted",
        videoSource: mode,
        audioSource: audioMode,
      });
      return;
    }
    try {
      const stream =
        mode === "screen"
          ? await navigator.mediaDevices.getDisplayMedia({
              video: { width: { ideal: 1920 }, height: { ideal: 1080 } },
              audio: false,
            })
          : await navigator.mediaDevices.getUserMedia({
              video: {
                deviceId: deviceId ? { exact: deviceId } : undefined,
                width: { ideal: 1280 },
                height: { ideal: 720 },
              },
              audio: false,
            });
      setLocalVideoStream(stream);
      clientRef.current?.setLocalMediaStream(stream);
      clientRef.current?.sendMediaState({
        hasVideo: true,
        hasAudio: audioMode !== "muted",
        videoSource: mode,
        audioSource: audioMode,
      });
      void refreshDevices();
    } catch {
      setStatusMsg(
        mode === "screen"
          ? "Screen share cancelled or blocked"
          : "Camera unavailable — check permissions or pair another device",
      );
      setLocalVideoStream(null);
      setVideoMode("off");
    }
  };

  const applyAudioCapture = async (mode: AudioMode, deviceId?: string) => {
    audioEngine.stopMic();
    if (mode === "muted" || mode === "paired" || mode === "tone") {
      clientRef.current?.sendMediaState({
        hasVideo: videoMode !== "off",
        hasAudio: mode !== "muted",
        videoSource: videoMode,
        audioSource: mode,
      });
      return;
    }
    const stream = await audioEngine.startMic((pcm, peak) => {
      const gain = selfGainRef.current;
      let scaledPeak = peak;
      if (gain !== 1) {
        scaledPeak = 0;
        for (let i = 0; i < pcm.length; i++) {
          const v = Math.max(-32768, Math.min(32767, Math.round(pcm[i] * gain)));
          pcm[i] = v;
          const abs = Math.abs(v) / 32768;
          if (abs > scaledPeak) scaledPeak = abs;
        }
      }
      setSelfLevel((prev) => Math.max(prev, scaledPeak));
      setSelfPeaks((prev) => [...prev.slice(-35), Math.max(0.04, scaledPeak)]);
      if (!selfMutedRef.current) {
        clientRef.current?.sendPcm(pcm);
      }
    }, deviceId);
    if (!stream) {
      setStatusMsg("Microphone unavailable — use Test Tone or pair a companion mic");
    } else {
      void refreshDevices();
    }
    clientRef.current?.sendMediaState({
      hasVideo: videoModeRef.current !== "off",
      hasAudio: Boolean(stream),
      videoSource: videoModeRef.current,
      audioSource: mode,
    });
  };

  const startLocalVideoRecorders = (sid: string) => {
    mediaRecordersRef.current.clear();
    uploadPromisesRef.current = [];

    const curPeers = peersRef.current;
    const curSelfId = selfIdRef.current;
    const curSelfRole = selfRoleRef.current;
    const curName = nameRef.current;
    const curVideoMode = videoModeRef.current;
    const curLocalStream = localVideoStreamRef.current;

    // 1. Record self video (or paired device video bound to self!)
    if (curSelfRole !== "listener") {
      const pairedCam = curPeers.find(
        (p) => p.role === "device" && p.pairTarget === curSelfId && p.pairKind !== "audio",
      );
      const selfStream =
        curVideoMode === "paired" && pairedCam?.stream
          ? pairedCam.stream
          : curLocalStream;

      if (selfStream && selfStream.getVideoTracks().length > 0) {
        startStreamRecorder(sid, curSelfId || "self", curName, curSelfRole, selfStream);
      } else if (curVideoMode === "paired" && pairedCam) {
        startFrameRelayRecorder(sid, curSelfId || "self", curName, curSelfRole, pairedCam.id);
      }
    }

    // 2. Record any remote guest/host video streams directly to separate tracks
    for (const peer of curPeers) {
      if (peer.role === "listener" || peer.role === "device") continue;
      const pairedForPeer = curPeers.find(
        (d) => d.role === "device" && d.pairTarget === peer.id && d.pairKind !== "audio",
      );
      const stream = pairedForPeer?.stream ?? peer.stream;
      if (stream && stream.getVideoTracks().length > 0) {
        startStreamRecorder(sid, peer.id, peer.name, peer.role, stream);
      } else if (pairedForPeer?.remoteFrameUrl || peer.remoteFrameUrl) {
        startFrameRelayRecorder(
          sid,
          peer.id,
          peer.name,
          peer.role,
          pairedForPeer?.id ?? peer.id,
        );
      }
    }
  };

  const pickVideoMimeType = (): string | undefined => {
    const candidates = [
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm",
    ];
    for (const m of candidates) {
      if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) {
        return m;
      }
    }
    return undefined;
  };

  const startFrameRelayRecorder = (
    sid: string,
    trackId: string,
    trackName: string,
    trackRole: string,
    frameSourcePeerId: string,
  ) => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let timerId = 0;
    const drawLatest = () => {
      const url = remoteFramesRef.current.get(frameSourcePeerId);
      if (!url) return;
      const img = new Image();
      img.onload = () => {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      };
      img.src = url;
    };
    drawLatest();
    timerId = window.setInterval(drawLatest, 66);

    const stream = canvas.captureStream(15);
    startStreamRecorder(sid, trackId, trackName, trackRole, stream, () => {
      window.clearInterval(timerId);
    });
  };

  const startStreamRecorder = (
    sid: string,
    trackId: string,
    trackName: string,
    trackRole: string,
    stream: MediaStream,
    cleanup?: () => void,
  ) => {
    try {
      const mimeType = pickVideoMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_500_000 })
        : new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        cleanup?.();
        const blob = new Blob(chunks, { type: mimeType || "video/webm" });
        if (blob.size === 0) return;
        const targetSid = sid || activeSidRef.current;
        if (!targetSid) return;
        const upload = (async () => {
          try {
            const resp = await fetch(
              `/api/sessions/${targetSid}/video/${trackId}?name=${encodeURIComponent(trackName)}&role=${encodeURIComponent(trackRole)}`,
              {
                method: "POST",
                headers: { "Content-Type": mimeType || "video/webm" },
                body: blob,
              },
            );
            if (resp.ok) {
              const data = (await resp.json()) as { session?: SessionInfo };
              if (data.session) {
                setLastCompletedTake(data.session);
                onSessionRecorded(data.session);
              }
            }
          } catch {
            // ignore upload errors
          }
        })();
        uploadPromisesRef.current.push(upload);
      };
      recorder.start(500);
      mediaRecordersRef.current.set(trackId, {
        recorder,
        chunks,
        name: trackName,
        role: trackRole,
        cleanup,
      });
    } catch {
      cleanup?.();
    }
  };

  const stopLocalVideoRecorders = () => {
    for (const entry of mediaRecordersRef.current.values()) {
      try {
        if (entry.recorder.state !== "inactive") {
          entry.recorder.stop();
        } else {
          entry.cleanup?.();
        }
      } catch {
        entry.cleanup?.();
      }
    }
  };

  const enterRoom = () => {
    const clean = name.trim() || "Ada";
    setName(clean);
    localStorage.setItem("booth-name", clean);
    setStatusMsg("");

    const client = new BoothRoomClient({
      onWelcome: (id, role, list, isRec, sid) => {
        setSelfId(id);
        setSelfRole(role);
        setRecording(isRec);
        setActiveSid(sid);
        mergePeerList(list);
      },
      onPeersChange: (list) => {
        mergePeerList(list);
      },
      onAudioLevel: (id, peak) => {
        const existing = peerAudioRef.current.get(id) ?? {
          level: 0,
          peaks: new Array(36).fill(0.04),
          muted: false,
          solo: false,
          gain: 1,
        };
        existing.level = Math.max(existing.level, peak);
        existing.peaks = [...existing.peaks.slice(-35), Math.max(0.04, peak)];
        peerAudioRef.current.set(id, existing);

        if (audioModeRef.current === "paired") {
          const pairedMic = peersRef.current.find(
            (p) =>
              p.id === id &&
              p.role === "device" &&
              p.pairTarget === selfIdRef.current &&
              p.pairKind !== "video",
          );
          if (pairedMic) {
            setSelfLevel((prev) => Math.max(prev, peak));
            setSelfPeaks((prev) => [...prev.slice(-35), Math.max(0.04, peak)]);
          }
        }
      },
      onRemoteStream: (id, stream) => {
        remoteStreamsRef.current.set(id, stream);
        setPeers((prev) =>
          prev.map((p) => (p.id === id ? { ...p, stream } : p)),
        );
      },
      onRemoteFrame: (id, url) => {
        const old = remoteFramesRef.current.get(id);
        if (old) URL.revokeObjectURL(old);
        remoteFramesRef.current.set(id, url);
        setPeers((prev) =>
          prev.map((p) => (p.id === id ? { ...p, remoteFrameUrl: url } : p)),
        );
      },
      onRecordingChange: async (on, sid) => {
        setRecording(on);
        setActiveSid(sid);
        if (on) {
          startLocalVideoRecorders(sid);
        } else {
          stopLocalVideoRecorders();
          window.setTimeout(async () => {
            await Promise.allSettled(uploadPromisesRef.current);
            const list = await onRefreshSessions();
            const found = list.find((s) => s.id === sid) ?? list[0];
            if (found) {
              setLastCompletedTake(found);
              onSessionRecorded(found);
            }
          }, 450);
        }
      },
      onSessionUpdated: (session) => {
        setLastCompletedTake(session);
        onSessionRecorded(session);
      },
      onStatus: (m) => setStatusMsg(m),
      onConnectionChange: (c) => setWsConnected(c),
    });

    clientRef.current = client;
    client.connect({
      name: clean,
      role: pickedRole,
      pairTarget: pairTargetParam,
      pairKind: pairKindParam,
    });
    setInRoom(true);

    if (pickedRole !== "listener") {
      if (videoMode !== "off" && videoMode !== "paired") {
        void applyVideoCapture(videoMode, selectedVideoId || undefined);
      }
      if (audioMode === "mic") {
        void applyAudioCapture("mic", selectedAudioId || undefined);
      }
    }
  };

  const leaveRoom = () => {
    if (recording) {
      clientRef.current?.sendRecord(false);
      stopLocalVideoRecorders();
    }
    clientRef.current?.disconnect();
    clientRef.current = null;
    audioEngine.stopMic();
    localVideoStream?.getTracks().forEach((t) => t.stop());
    setLocalVideoStream(null);
    setInRoom(false);
    setPeers([]);
    setRecording(false);
  };

  const toggleRecord = () => {
    if (!clientRef.current || selfRole !== "host") return;
    clientRef.current.sendRecord(!recording);
  };

  const triggerTone = () => {
    const peak = clientRef.current?.sendTestTone(440) ?? 0.6;
    setSelfLevel(peak);
    setSelfPeaks((prev) => [...prev.slice(-35), peak]);
  };

  const copyLink = async (key: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      setStatusMsg(url);
    }
  };

  // Resolve paired companion devices
  const pairedCameraForSelf = peers.find(
    (p) => p.role === "device" && p.pairTarget === selfId && p.pairKind !== "audio",
  );
  const pairedMicForSelf = peers.find(
    (p) => p.role === "device" && p.pairTarget === selfId && p.pairKind !== "video",
  );

  // Separate speakers (host/guest) and listeners
  const activeSpeakers = peers.filter((p) => p.role === "host" || p.role === "guest");
  const listeners = peers.filter((p) => p.role === "listener");
  const totalListenerCount = listeners.length + (selfRole === "listener" ? 1 : 0);

  const origin = window.location.origin;
  const pairVideoUrl = `${origin}/?role=device&pair=video&for=${encodeURIComponent(selfId || "p1")}`;
  const pairAudioUrl = `${origin}/?role=device&pair=audio&for=${encodeURIComponent(selfId || "p1")}`;
  const guestInviteUrl = `${origin}/?as=guest`;
  const listenerInviteUrl = `${origin}/?as=listener`;

  if (!inRoom) {
    return (
      <div className="flex-1 min-h-0 bg-[#0b0c10] text-[#eceae2] overflow-y-auto p-6 flex items-center justify-center">
        <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-5 gap-6 items-stretch">
          {/* Left: Live Camera & Mic Check Preview */}
          <div className="lg:col-span-3 rounded-xl bg-[#12151c] border border-white/10 p-5 flex flex-col justify-between gap-4">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-lg font-semibold text-[#eceae2]">
                  Studio Green Room
                </h1>
                <p className="text-xs text-[#8e929b] mt-0.5">
                  Configure camera, mic, or cross-device video/audio pairing before entering
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-[#22c55e]">
                48 kHz · HD Video
              </span>
            </div>

            <div className="relative aspect-video rounded-lg bg-[#090b0f] border border-white/10 overflow-hidden flex items-center justify-center">
              {localVideoStream ? (
                <video
                  ref={localVideoRef}
                  autoPlay
                  muted
                  playsInline
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="text-center space-y-2 p-6">
                  <Camera className="w-8 h-8 text-[#4b5563] mx-auto" />
                  <p className="text-xs text-[#8e929b]">
                    {videoMode === "paired"
                      ? "Video will stream from your paired companion camera"
                      : "Camera preview idle — test camera below or enter with audio/paired device"}
                  </p>
                </div>
              )}
              <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const next = videoMode === "camera" ? "off" : "camera";
                      setVideoMode(next);
                      void applyVideoCapture(next, selectedVideoId || undefined);
                    }}
                    className="px-3 py-1.5 rounded-md text-xs font-medium bg-black/70 hover:bg-black/90 border border-white/15 text-white flex items-center gap-1.5 backdrop-blur-sm"
                  >
                    {localVideoStream ? (
                      <>
                        <CameraOff className="w-3.5 h-3.5 text-[#ef4444]" />
                        Stop Camera
                      </>
                    ) : (
                      <>
                        <Camera className="w-3.5 h-3.5 text-[#22c55e]" />
                        Check Camera
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = videoMode === "screen" ? "off" : "screen";
                      setVideoMode(next);
                      void applyVideoCapture(next);
                    }}
                    className="px-3 py-1.5 rounded-md text-xs font-medium bg-black/70 hover:bg-black/90 border border-white/15 text-white flex items-center gap-1.5 backdrop-blur-sm"
                  >
                    <Monitor className="w-3.5 h-3.5 text-[#7c5cff]" />
                    {videoMode === "screen" ? "Stop Screen" : "Share Screen"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAudioMode("mic");
                      void applyAudioCapture("mic", selectedAudioId || undefined);
                    }}
                    className="px-3 py-1.5 rounded-md text-xs font-medium bg-black/70 hover:bg-black/90 border border-white/15 text-white flex items-center gap-1.5 backdrop-blur-sm"
                  >
                    <Mic className="w-3.5 h-3.5 text-[#22c55e]" />
                    Check Mic
                  </button>
                </div>
                {/* Live input meter */}
                <div className="flex items-center gap-1 bg-black/70 px-2.5 py-1.5 rounded-md border border-white/15 backdrop-blur-sm">
                  {selfPeaks.slice(-16).map((pk, idx) => (
                    <span
                      key={idx}
                      className="w-1 rounded-full bg-[#22c55e] transition-all"
                      style={{ height: `${Math.max(4, pk * 20)}px` }}
                    />
                  ))}
                </div>
              </div>
            </div>

            {statusMsg && <p className="text-xs text-[#ef4444]">{statusMsg}</p>}
          </div>

          {/* Right: Role & Device Setup */}
          <div className="lg:col-span-2 rounded-xl bg-[#12151c] border border-white/10 p-5 flex flex-col justify-between gap-4">
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#9ca3af]">
                  Your Name
                </label>
                <input
                  type="text"
                  value={name}
                  maxLength={32}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 rounded-md bg-[#0a0c10] border border-white/12 text-sm text-[#eceae2] focus:outline-none focus:border-[#22c55e]"
                  placeholder="Enter display name"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#9ca3af]">
                  Room Role
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      { id: "host", label: "Host" },
                      { id: "guest", label: "Guest" },
                      { id: "listener", label: "Listener" },
                      { id: "device", label: "2nd Camera/Mic" },
                    ] as const
                  ).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setPickedRole(r.id)}
                      className={`px-3 py-2 rounded-md text-xs font-medium border transition-colors ${
                        pickedRole === r.id
                          ? "bg-[#22c55e] text-[#07110a] border-[#22c55e] font-semibold"
                          : "bg-[#0a0c10] text-[#9ca3af] border-white/10 hover:text-white"
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>

              {pickedRole !== "listener" && (
                <div className="space-y-2.5 pt-1 border-t border-white/8">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[#9ca3af]">
                      Video Feed Source
                    </label>
                    <select
                      value={videoMode}
                      onChange={(e) => setVideoMode(e.target.value as VideoMode)}
                      className="w-full px-2.5 py-2 rounded-md bg-[#0a0c10] border border-white/12 text-xs text-[#eceae2]"
                    >
                      <option value="camera">This Device Camera</option>
                      <option value="screen">Screen / App Share</option>
                      <option value="paired">Paired Remote Device Camera</option>
                      <option value="off">Video Off</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-[#9ca3af]">
                      Audio Feed Source
                    </label>
                    <select
                      value={audioMode}
                      onChange={(e) => setAudioMode(e.target.value as AudioMode)}
                      className="w-full px-2.5 py-2 rounded-md bg-[#0a0c10] border border-white/12 text-xs text-[#eceae2]"
                    >
                      <option value="mic">This Device Microphone</option>
                      <option value="paired">Paired Remote Device Mic</option>
                      <option value="tone">Test Tone Generator</option>
                      <option value="muted">Muted</option>
                    </select>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={enterRoom}
              className="w-full py-2.5 px-4 rounded-md text-sm font-semibold bg-[#22c55e] hover:bg-[#16a34a] text-[#07110a] transition-colors"
            >
              Enter Studio Room
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#0b0c10] text-[#eceae2]">
      {/* Studio Room Sub-Header: Room Info, Listener Toggle, Cross-Device Pairing */}
      <div className="px-4 py-2.5 border-b border-white/10 bg-[#111318] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 text-xs">
          <span
            className={`inline-flex items-center gap-1.5 font-medium ${
              wsConnected ? "text-[#22c55e]" : "text-[#f59e0b]"
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            {wsConnected ? "Room Live" : "Connecting"}
          </span>
          <span className="text-white/20" aria-hidden="true">
            ·
          </span>
          <span className="text-[#9ca3af] font-mono tabular-nums">
            {activeSpeakers.length + (selfRole === "host" || selfRole === "guest" ? 1 : 0)} Speakers · {totalListenerCount} Listeners
          </span>
          {statusMsg && (
            <>
              <span className="text-white/20" aria-hidden="true">
                ·
              </span>
              <span className="text-[#ef4444]">{statusMsg}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Toggle Listeners Button */}
          <button
            type="button"
            onClick={() => setShowListeners((v) => !v)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              showListeners
                ? "bg-[#1e2430] border-[#7c5cff]/50 text-[#eceae2]"
                : "bg-[#151820] border-white/10 text-[#9ca3af] hover:text-white"
            }`}
          >
            {showListeners ? (
              <Eye className="w-3.5 h-3.5 text-[#7c5cff]" />
            ) : (
              <EyeOff className="w-3.5 h-3.5" />
            )}
            {showListeners
              ? `Hide Listeners (${totalListenerCount})`
              : `Show Listeners (${totalListenerCount})`}
          </button>

          {/* Pair Another Device Button */}
          <button
            type="button"
            onClick={() => setShowPairPanel((v) => !v)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium border flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              showPairPanel
                ? "bg-[#22c55e]/15 border-[#22c55e]/60 text-[#22c55e]"
                : "bg-[#151820] border-white/10 text-[#eceae2] hover:border-white/25"
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            Pair 2nd Camera / Mic
          </button>

          {lastCompletedTake && (
            <button
              type="button"
              onClick={() => onOpenTakeInEditor(lastCompletedTake)}
              className="px-3 py-1.5 rounded-md text-xs font-semibold bg-[#7c5cff] hover:bg-[#6a48f5] text-white flex items-center gap-1.5 whitespace-nowrap"
            >
              <Scissors className="w-3.5 h-3.5" />
              Edit Last Take
            </button>
          )}

          <button
            type="button"
            onClick={leaveRoom}
            className="px-3 py-1.5 rounded-md text-xs font-medium bg-[#1a1d24] hover:bg-[#252a34] border border-white/10 text-[#d1d5db]"
          >
            Leave
          </button>
        </div>
      </div>

      {/* Expandable Cross-Device Pairing & Source Routing Drawer */}
      {showPairPanel && (
        <div className="px-4 py-3.5 border-b border-white/10 bg-[#141821] grid grid-cols-1 lg:grid-cols-3 gap-4 shrink-0">
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-[#eceae2] flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-[#22c55e]" />
              Active Device Routing (Split Video & Audio)
            </h3>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] text-[#8e929b] block mb-1">
                  Video Source
                </label>
                <select
                  value={videoMode}
                  onChange={(e) => {
                    const m = e.target.value as VideoMode;
                    setVideoMode(m);
                    void applyVideoCapture(m, selectedVideoId || undefined);
                  }}
                  className="w-full px-2 py-1.5 rounded bg-[#0b0d12] border border-white/12 text-xs text-[#eceae2]"
                >
                  <option value="camera">This Device Camera</option>
                  <option value="screen">Screen Share</option>
                  <option value="paired">Paired Remote Camera</option>
                  <option value="off">Video Off</option>
                </select>
              </div>
              <div>
                <label className="text-[11px] text-[#8e929b] block mb-1">
                  Audio Source
                </label>
                <select
                  value={audioMode}
                  onChange={(e) => {
                    const m = e.target.value as AudioMode;
                    setAudioMode(m);
                    void applyAudioCapture(m, selectedAudioId || undefined);
                  }}
                  className="w-full px-2 py-1.5 rounded bg-[#0b0d12] border border-white/12 text-xs text-[#eceae2]"
                >
                  <option value="mic">This Device Mic</option>
                  <option value="paired">Paired Remote Mic</option>
                  <option value="tone">Test Tone</option>
                  <option value="muted">Muted</option>
                </select>
              </div>
            </div>
            {(videoDevices.length > 0 || audioDevices.length > 0) && (
              <div className="grid grid-cols-2 gap-2 pt-1">
                {videoDevices.length > 0 && (
                  <select
                    value={selectedVideoId}
                    onChange={(e) => {
                      setSelectedVideoId(e.target.value);
                      if (videoMode === "camera") {
                        void applyVideoCapture("camera", e.target.value);
                      }
                    }}
                    className="px-2 py-1 rounded bg-[#0b0d12] border border-white/10 text-[11px] text-[#9ca3af]"
                  >
                    <option value="">Default Camera</option>
                    {videoDevices.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId}>
                        {d.label || `Camera ${i + 1}`}
                      </option>
                    ))}
                  </select>
                )}
                {audioDevices.length > 0 && (
                  <select
                    value={selectedAudioId}
                    onChange={(e) => {
                      setSelectedAudioId(e.target.value);
                      if (audioMode === "mic") {
                        void applyAudioCapture("mic", e.target.value);
                      }
                    }}
                    className="px-2 py-1 rounded bg-[#0b0d12] border border-white/10 text-[11px] text-[#9ca3af]"
                  >
                    <option value="">Default Microphone</option>
                    {audioDevices.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId}>
                        {d.label || `Mic ${i + 1}`}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-[#eceae2]">
              Pair Remote Camera / Mic Device
            </h3>
            <p className="text-[11px] text-[#8e929b]">
              Open on another phone or laptop to stream its camera while keeping sound on your main device (or vice versa).
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void copyLink("cam", pairVideoUrl)}
                className="px-2.5 py-1.5 rounded bg-[#1b202b] hover:bg-[#252b3a] border border-white/10 text-xs flex items-center gap-1.5"
              >
                {copiedKey === "cam" ? (
                  <Check className="w-3.5 h-3.5 text-[#22c55e]" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-[#7c5cff]" />
                )}
                Copy Remote Camera Link
              </button>
              <button
                type="button"
                onClick={() => void copyLink("mic", pairAudioUrl)}
                className="px-2.5 py-1.5 rounded bg-[#1b202b] hover:bg-[#252b3a] border border-white/10 text-xs flex items-center gap-1.5"
              >
                {copiedKey === "mic" ? (
                  <Check className="w-3.5 h-3.5 text-[#22c55e]" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-[#22c55e]" />
                )}
                Copy Remote Mic Link
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-[#eceae2]">
              Invite Room Guests & Listeners
            </h3>
            <p className="text-[11px] text-[#8e929b]">
              Share room links for co-hosts/guests or passive audience listeners.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void copyLink("guest", guestInviteUrl)}
                className="px-2.5 py-1.5 rounded bg-[#1b202b] hover:bg-[#252b3a] border border-white/10 text-xs flex items-center gap-1.5"
              >
                {copiedKey === "guest" ? (
                  <Check className="w-3.5 h-3.5 text-[#22c55e]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                Guest Link
              </button>
              <button
                type="button"
                onClick={() => void copyLink("listener", listenerInviteUrl)}
                className="px-2.5 py-1.5 rounded bg-[#1b202b] hover:bg-[#252b3a] border border-white/10 text-xs flex items-center gap-1.5"
              >
                {copiedKey === "listener" ? (
                  <Check className="w-3.5 h-3.5 text-[#22c55e]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                Listener Link
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Stage + Optional Listeners Roster */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        {/* Video Stage Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {/* Self Seat Card (if not purely a listener) */}
          {selfRole !== "listener" && (
            <div className="rounded-xl bg-[#13161d] border border-[#22c55e]/40 overflow-hidden flex flex-col">
              <div className="relative aspect-video bg-[#090b0f] flex items-center justify-center overflow-hidden">
                {videoMode === "paired" && pairedCameraForSelf ? (
                  <RemoteVideoSurface peer={pairedCameraForSelf} />
                ) : localVideoStream ? (
                  <video
                    ref={localVideoRef}
                    autoPlay
                    muted
                    playsInline
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="flex flex-col items-center gap-2 text-[#6b7280]">
                    <Video className="w-8 h-8" />
                    <span className="text-xs">
                      {videoMode === "paired"
                        ? "Waiting for paired remote camera..."
                        : "Camera off — audio active"}
                    </span>
                  </div>
                )}

                <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-black/70 text-[11px] font-medium text-white backdrop-blur-sm">
                  {name} · {selfRole === "host" ? "Host (You)" : selfRole === "device" ? "Companion Device" : "Guest (You)"}
                </div>
                <div className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-black/70 text-[10px] font-mono text-[#22c55e] backdrop-blur-sm">
                  {videoMode === "paired"
                    ? "Remote Cam"
                    : videoMode === "screen"
                      ? "Screen"
                      : localVideoStream
                        ? "Local Cam"
                        : "Audio Only"}
                  {" + "}
                  {audioMode === "paired" && pairedMicForSelf
                    ? "Remote Mic"
                    : audioMode === "muted"
                      ? "Muted"
                      : "Local Mic"}
                </div>
              </div>

              <div className="p-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#9ca3af] font-mono tabular-nums">
                    Input Peak {Math.round(selfLevel * 100)}%
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSelfMuted((m) => !m)}
                      className={`px-2 py-1 rounded text-[11px] font-medium ${
                        selfMuted
                          ? "bg-[#ef4444]/20 text-[#ef4444]"
                          : "bg-[#1d222c] text-[#eceae2]"
                      }`}
                    >
                      {selfMuted ? "Muted" : "Live"}
                    </button>
                    <button
                      type="button"
                      onClick={triggerTone}
                      className="px-2 py-1 rounded text-[11px] bg-[#1d222c] hover:bg-[#262c39] text-[#d1d5db]"
                    >
                      Tone
                    </button>
                  </div>
                </div>
                <div className="h-6 flex items-center gap-0.5 bg-[#0a0c10] rounded px-1.5">
                  {selfPeaks.map((pk, idx) => (
                    <div
                      key={idx}
                      className="flex-1 rounded-sm bg-[#22c55e]"
                      style={{ height: `${Math.max(12, pk * 100)}%`, opacity: 0.85 }}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Remote Speakers (Hosts & Guests) */}
          {activeSpeakers.map((peer) => {
            const pairedCam = peers.find(
              (d) => d.role === "device" && d.pairTarget === peer.id && d.pairKind !== "audio",
            );
            const displayPeer = pairedCam ? { ...peer, stream: pairedCam.stream ?? peer.stream, remoteFrameUrl: pairedCam.remoteFrameUrl ?? peer.remoteFrameUrl } : peer;
            return (
              <div
                key={peer.id}
                className="rounded-xl bg-[#13161d] border border-white/10 overflow-hidden flex flex-col"
              >
                <div className="relative aspect-video bg-[#090b0f] flex items-center justify-center overflow-hidden">
                  <RemoteVideoSurface peer={displayPeer} />
                  <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-black/70 text-[11px] font-medium text-white backdrop-blur-sm">
                    {peer.name} · {peer.role === "host" ? "Host" : "Guest"}
                  </div>
                  {pairedCam && (
                    <div className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-[#7c5cff]/80 text-[10px] font-medium text-white">
                      2nd Device Cam
                    </div>
                  )}
                </div>

                <div className="p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#9ca3af] font-mono tabular-nums">
                      Track {peer.id} · {peer.hasAudio ? "Audio Live" : "Audio Muted"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const st = peerAudioRef.current.get(peer.id);
                        if (!st) return;
                        st.muted = !st.muted;
                        audioEngine.setPeerMix(peer.id, st.muted, st.gain);
                        setPeers((prev) =>
                          prev.map((x) =>
                            x.id === peer.id ? { ...x, mutedLocal: st.muted } : x,
                          ),
                        );
                      }}
                      className="p-1 rounded bg-[#1d222c] hover:bg-[#262c39] text-[#d1d5db]"
                      title={peer.mutedLocal ? "Unmute here" : "Mute here"}
                    >
                      {peer.mutedLocal ? (
                        <VolumeX className="w-3.5 h-3.5 text-[#ef4444]" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5 text-[#22c55e]" />
                      )}
                    </button>
                  </div>
                  <div className="h-6 flex items-center gap-0.5 bg-[#0a0c10] rounded px-1.5">
                    {peer.peaks.map((pk, idx) => (
                      <div
                        key={idx}
                        className="flex-1 rounded-sm bg-[#7c5cff]"
                        style={{ height: `${Math.max(12, pk * 100)}%`, opacity: 0.85 }}
                      />
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Listeners Section (Toggled via "Show Listeners / Hide Listeners" button!) */}
        {showListeners && (
          <div className="rounded-xl bg-[#12151c] border border-white/10 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Headphones className="w-4 h-4 text-[#7c5cff]" />
                <h3 className="text-xs font-semibold text-[#eceae2]">
                  Room Listeners ({totalListenerCount})
                </h3>
              </div>
              <span className="text-[11px] text-[#8e929b]">
                Listeners watch and hear the room without recording a speaker track
              </span>
            </div>

            {totalListenerCount === 0 ? (
              <div className="py-3 text-xs text-[#8e929b] flex items-center justify-between">
                <span>No listeners in the room yet. Share the Listener link to let audience members join live.</span>
                <button
                  type="button"
                  onClick={() => void copyLink("listener-inline", listenerInviteUrl)}
                  className="px-2.5 py-1 rounded bg-[#1b202b] hover:bg-[#252b3a] border border-white/10 text-xs text-[#eceae2]"
                >
                  {copiedKey === "listener-inline" ? "Copied!" : "Copy Listener Link"}
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
                {selfRole === "listener" && (
                  <div className="px-3 py-2 rounded-lg bg-[#1a1f2b] border border-[#7c5cff]/50 flex items-center gap-2">
                    <Users className="w-3.5 h-3.5 text-[#7c5cff] shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium truncate">{name} (You)</div>
                      <div className="text-[10px] text-[#8e929b]">Listener</div>
                    </div>
                  </div>
                )}
                {listeners.map((l) => (
                  <div
                    key={l.id}
                    className="px-3 py-2 rounded-lg bg-[#181b23] border border-white/8 flex items-center gap-2"
                  >
                    <Headphones className="w-3.5 h-3.5 text-[#9ca3af] shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium truncate">{l.name}</div>
                      <div className="text-[10px] text-[#8e929b]">Listener</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom DAW Channel Strip & Master Transport Bar */}
      <footer className="border-t border-white/10 bg-[#111318] px-4 py-3 flex flex-wrap items-center justify-between gap-4 shrink-0">
        {/* Channel Faders */}
        <div className="flex items-center gap-3 overflow-x-auto py-0.5">
          {selfRole !== "listener" && (
            <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#171a22] border border-white/8">
              <span className="text-[11px] font-medium text-[#eceae2] max-w-[70px] truncate">
                {name}
              </span>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={selfGain}
                onChange={(e) => setSelfGain(Number(e.target.value))}
                className="w-16 accent-[#22c55e]"
                title="Channel Gain"
              />
            </div>
          )}
          {activeSpeakers.map((peer) => (
            <div
              key={peer.id}
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#171a22] border border-white/8"
            >
              <span className="text-[11px] font-medium text-[#d1d5db] max-w-[70px] truncate">
                {peer.name}
              </span>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={peer.gainLocal}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  const st = peerAudioRef.current.get(peer.id);
                  if (st) {
                    st.gain = val;
                    audioEngine.setPeerMix(peer.id, st.muted, val);
                  }
                  setPeers((prev) =>
                    prev.map((p) => (p.id === peer.id ? { ...p, gainLocal: val } : p)),
                  );
                }}
                className="w-16 accent-[#7c5cff]"
                title="Monitor Gain"
              />
            </div>
          ))}
        </div>

        {/* Transport Controls */}
        <div className="flex items-center gap-2.5 ml-auto">
          {selfRole !== "listener" && (
            <>
              <button
                type="button"
                onClick={() => {
                  if (audioMode === "muted") {
                    setAudioMode("mic");
                    void applyAudioCapture("mic", selectedAudioId || undefined);
                  } else {
                    setAudioMode("muted");
                    void applyAudioCapture("muted");
                  }
                }}
                className={`px-3 py-2 rounded-md text-xs font-medium flex items-center gap-1.5 border ${
                  audioMode === "muted"
                    ? "bg-[#ef4444]/15 border-[#ef4444]/40 text-[#ef4444]"
                    : "bg-[#1a1e26] border-white/10 text-[#eceae2]"
                }`}
              >
                {audioMode === "muted" ? (
                  <MicOff className="w-3.5 h-3.5" />
                ) : (
                  <Mic className="w-3.5 h-3.5 text-[#22c55e]" />
                )}
                {audioMode === "muted" ? "Mic Muted" : "Mic Live"}
              </button>

              <button
                type="button"
                onClick={() => {
                  const next: VideoMode = videoMode === "camera" ? "off" : "camera";
                  setVideoMode(next);
                  void applyVideoCapture(next, selectedVideoId || undefined);
                }}
                className={`px-3 py-2 rounded-md text-xs font-medium flex items-center gap-1.5 border ${
                  videoMode === "off"
                    ? "bg-[#1a1e26] border-white/10 text-[#9ca3af]"
                    : "bg-[#1a1e26] border-[#22c55e]/40 text-[#eceae2]"
                }`}
              >
                {videoMode === "off" ? (
                  <CameraOff className="w-3.5 h-3.5" />
                ) : (
                  <Camera className="w-3.5 h-3.5 text-[#22c55e]" />
                )}
                {videoMode === "off" ? "Cam Off" : "Cam Live"}
              </button>

              <button
                type="button"
                onClick={() => {
                  const next: VideoMode = videoMode === "screen" ? "camera" : "screen";
                  setVideoMode(next);
                  void applyVideoCapture(next);
                }}
                className={`px-3 py-2 rounded-md text-xs font-medium flex items-center gap-1.5 border ${
                  videoMode === "screen"
                    ? "bg-[#7c5cff]/20 border-[#7c5cff]/50 text-[#eceae2]"
                    : "bg-[#1a1e26] border-white/10 text-[#d1d5db]"
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
                Screen
              </button>
            </>
          )}

          <span className="px-2.5 font-mono tabular-nums text-sm text-[#eceae2]">
            {formatClock(recElapsedSec)}
          </span>

          {selfRole === "host" ? (
            <button
              type="button"
              onClick={toggleRecord}
              className={`px-4 py-2 rounded-md text-xs font-semibold flex items-center gap-2 transition-colors ${
                recording
                  ? "bg-[#252a35] hover:bg-[#323948] text-white border border-white/15"
                  : "bg-[#e23d2b] hover:bg-[#c83323] text-white"
              }`}
            >
              {recording ? (
                <>
                  <Square className="w-3.5 h-3.5 fill-[#e23d2b] text-[#e23d2b]" />
                  Stop Recording
                </>
              ) : (
                <>
                  <span className="w-2.5 h-2.5 rounded-full bg-white" />
                  Record Take
                </>
              )}
            </button>
          ) : (
            <span className="text-xs text-[#8e929b] px-2">
              {recording ? "Recording active" : "Waiting for host to record"}
            </span>
          )}
        </div>
      </footer>
    </div>
  );
}

function RemoteVideoSurface({ peer }: { peer: LivePeerState }) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (videoRef.current && peer.stream) {
      videoRef.current.srcObject = peer.stream;
    }
  }, [peer.stream]);

  if (peer.stream && peer.stream.getVideoTracks().length > 0) {
    return (
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="w-full h-full object-cover"
      />
    );
  }

  if (peer.remoteFrameUrl) {
    return (
      <img
        src={peer.remoteFrameUrl}
        alt={`${peer.name} video stream`}
        className="w-full h-full object-cover"
      />
    );
  }

  return (
    <div className="flex flex-col items-center gap-2 text-[#6b7280]">
      <Video className="w-7 h-7" />
      <span className="text-xs">
        {peer.hasVideo ? "Receiving video..." : "Audio stream"}
      </span>
    </div>
  );
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const tenths = Math.floor((sec % 1) * 10);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}
