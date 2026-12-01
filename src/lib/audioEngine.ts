export const SAMPLE_RATE = 48_000;

class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micProcessor: ScriptProcessorNode | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micSink: GainNode | null = null;
  private peerPlayers = new Map<
    string,
    { gain: GainNode; next: number; muted: boolean; volume: number }
  >();
  private previewSource: AudioBufferSourceNode | null = null;

  getContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: SAMPLE_RATE });
    }
    return this.ctx;
  }

  async unlock(): Promise<AudioContext> {
    const c = this.getContext();
    if (c.state !== "running") {
      await c.resume();
    }
    return c;
  }

  async startMic(
    onPcm: (pcm: Int16Array, peak: number) => void,
    deviceId?: string,
  ): Promise<MediaStream | null> {
    await this.unlock();
    this.stopMic();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });
    } catch {
      return null;
    }

    const c = this.getContext();
    this.micStream = stream;
    const source = c.createMediaStreamSource(stream);
    const proc = c.createScriptProcessor(2048, 1, 1);
    const sink = c.createGain();
    sink.gain.value = 0;

    proc.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const fromSr = ev.inputBuffer.sampleRate || c.sampleRate || SAMPLE_RATE;
      const resampled = resampleFloat32(input, fromSr, SAMPLE_RATE);
      const pcm = new Int16Array(resampled.length);
      let peak = 0;
      for (let i = 0; i < resampled.length; i++) {
        const clamped = Math.max(-1, Math.min(1, resampled[i]));
        const abs = Math.abs(clamped);
        if (abs > peak) peak = abs;
        pcm[i] = Math.trunc(clamped * 32767);
      }
      onPcm(pcm, peak);
    };

    source.connect(proc);
    proc.connect(sink);
    sink.connect(c.destination);
    this.micSource = source;
    this.micProcessor = proc;
    this.micSink = sink;
    return stream;
  }

  stopMic(): void {
    try {
      this.micProcessor?.disconnect();
      this.micSource?.disconnect();
      this.micSink?.disconnect();
      this.micStream?.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore cleanup errors
    }
    this.micProcessor = null;
    this.micSource = null;
    this.micSink = null;
    this.micStream = null;
  }

  setPeerMix(id: string, muted: boolean, volume: number): void {
    const c = this.getContext();
    let player = this.peerPlayers.get(id);
    if (!player) {
      const gain = c.createGain();
      gain.connect(c.destination);
      player = { gain, next: 0, muted, volume };
      this.peerPlayers.set(id, player);
    }
    player.muted = muted;
    player.volume = volume;
    player.gain.gain.setTargetAtTime(
      muted ? 0 : Math.max(0, Math.min(2, volume)),
      c.currentTime,
      0.015,
    );
  }

  playPcm(id: string, samples: Float32Array): void {
    if (!samples || samples.length === 0) return;
    const c = this.getContext();
    if (c.state !== "running") {
      void c.resume();
    }
    let player = this.peerPlayers.get(id);
    if (!player) {
      const gain = c.createGain();
      gain.gain.value = 0.9;
      gain.connect(c.destination);
      player = { gain, next: 0, muted: false, volume: 0.9 };
      this.peerPlayers.set(id, player);
    }
    const buf = c.createBuffer(1, samples.length, SAMPLE_RATE);
    buf.copyToChannel(new Float32Array(samples), 0);
    const src = c.createBufferSource();
    src.buffer = buf;
    src.connect(player.gain);
    const now = c.currentTime;
    if (player.next < now + 0.02) player.next = now + 0.09;
    if (player.next > now + 0.45) player.next = now + 0.09;
    src.start(player.next);
    player.next += samples.length / SAMPLE_RATE;
  }

  async playUrl(url: string): Promise<void> {
    const c = await this.unlock();
    this.stopPreview();
    const res = await fetch(url);
    if (!res.ok) return;
    const buf = await res.arrayBuffer();
    const audioBuf = await c.decodeAudioData(buf.slice(0));
    const src = c.createBufferSource();
    src.buffer = audioBuf;
    src.connect(c.destination);
    src.start();
    this.previewSource = src;
  }

  stopPreview(): void {
    if (this.previewSource) {
      try {
        this.previewSource.stop();
      } catch {
        // ignore already ended
      }
      this.previewSource = null;
    }
  }
}

export const audioEngine = new StudioAudioEngine();

export function resampleFloat32(
  input: Float32Array,
  fromSr: number,
  toSr: number,
): Float32Array {
  if (!input || input.length === 0) return new Float32Array(0);
  if (Math.abs(fromSr - toSr) < 1) return input;
  const outLen = Math.max(1, Math.round((input.length * toSr) / fromSr));
  const out = new Float32Array(outLen);
  const ratio = fromSr / toSr;
  const last = input.length - 1;
  for (let i = 0; i < outLen; i++) {
    const x = i * ratio;
    const i0 = Math.min(last, Math.floor(x));
    const i1 = Math.min(last, i0 + 1);
    const f = x - i0;
    out[i] = input[i0] * (1 - f) + input[i1] * f;
  }
  return out;
}

export function extractPeaksFromAudioBuffer(
  buffer: AudioBuffer,
  bins = 180,
): number[] {
  const ch = buffer.getChannelData(0);
  if (!ch || ch.length === 0) return new Array(bins).fill(0.05);
  const step = Math.max(1, Math.floor(ch.length / bins));
  const peaks: number[] = [];
  for (let i = 0; i < bins; i++) {
    const start = i * step;
    const end = Math.min(ch.length, start + step);
    let max = 0;
    for (let j = start; j < end; j++) {
      const v = Math.abs(ch[j]);
      if (v > max) max = v;
    }
    peaks.push(Math.max(0.03, Math.min(1, max)));
  }
  return peaks;
}

export async function decodeAudioPeaks(
  url: string,
  bins = 180,
): Promise<{ peaks: number[]; durationSec: number; buffer: AudioBuffer | null }> {
  try {
    const res = await fetch(url);
    if (!res.ok) return { peaks: syntheticPeaks(bins), durationSec: 0, buffer: null };
    const arr = await res.arrayBuffer();
    const ctx = audioEngine.getContext();
    const decoded = await ctx.decodeAudioData(arr.slice(0));
    return {
      peaks: extractPeaksFromAudioBuffer(decoded, bins),
      durationSec: decoded.duration,
      buffer: decoded,
    };
  } catch {
    return { peaks: syntheticPeaks(bins), durationSec: 0, buffer: null };
  }
}

export function syntheticPeaks(bins = 180, seed = 1): number[] {
  const out: number[] = [];
  for (let i = 0; i < bins; i++) {
    const a = Math.abs(Math.sin(i * 0.27 + seed) * Math.cos(i * 0.11));
    const spike = i % 29 === 0 ? 0.85 : i % 13 === 0 ? 0.55 : 0.14;
    out.push(Math.min(1, Math.max(0.05, a * 0.45 + spike * 0.55)));
  }
  return out;
}

export function encodeWavBlob(
  buffer: AudioBuffer,
  inSec = 0,
  outSec?: number,
  gainDb = 0,
): Blob {
  const sr = buffer.sampleRate || SAMPLE_RATE;
  const startSample = Math.max(0, Math.floor(inSec * sr));
  const endSample = Math.min(
    buffer.length,
    Math.floor((outSec ?? buffer.duration) * sr),
  );
  const length = Math.max(1, endSample - startSample);
  const ch0 = buffer.getChannelData(0);
  const gain = Math.pow(10, gainDb / 20);
  const dataLen = length * 2;
  const ab = new ArrayBuffer(44 + dataLen);
  const view = new DataView(ab);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataLen, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataLen, true);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    const s = Math.max(-1, Math.min(1, (ch0[startSample + i] ?? 0) * gain));
    view.setInt16(offset, Math.trunc(s * 32767), true);
    offset += 2;
  }

  return new Blob([ab], { type: "audio/wav" });
}

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

export function generateTonePcm(freq: number, ms: number): Int16Array {
  const n = Math.floor((SAMPLE_RATE * ms) / 1000);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const env = Math.min(1, t * 30) * Math.min(1, (1 - t) * 12);
    const a = Math.sin((i * freq * Math.PI * 2) / SAMPLE_RATE);
    const b = Math.sin((i * freq * 2 * Math.PI * 2) / SAMPLE_RATE) * 0.25;
    out[i] = Math.trunc((a + b) * env * 0.45 * 32767);
  }
  return out;
}
