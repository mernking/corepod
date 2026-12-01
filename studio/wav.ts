import fs from "node:fs";
import path from "node:path";
import { SAMPLE_RATE } from "./proto.ts";

export function wavHeader(dataLen: number, sampleRate = SAMPLE_RATE): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE((36 + dataLen) >>> 0, 4);
  h.write("WAVE", 8, "ascii");
  h.write("fmt ", 12, "ascii");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate >>> 0, 24);
  h.writeUInt32LE((sampleRate * 2) >>> 0, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "ascii");
  h.writeUInt32LE(dataLen >>> 0, 40);
  return h;
}

export function silenceGap(
  trackSamples: number,
  timelineSamples: number,
  incoming: number,
): number {
  const startAt = Math.max(0, timelineSamples - incoming);
  const gap = Math.max(0, startAt - trackSamples);
  return Math.min(gap, SAMPLE_RATE * 3);
}

const SILENCE_CHUNK = Buffer.alloc(4096);

export class WavWriter {
  private fd: number;
  private closed = false;
  public samples = 0;

  private constructor(fd: number) {
    this.fd = fd;
  }

  static create(filePath: string): WavWriter {
    const parent = path.dirname(filePath);
    if (parent) {
      fs.mkdirSync(parent, { recursive: true });
    }
    const fd = fs.openSync(filePath, "w+");
    const hdr = wavHeader(0, SAMPLE_RATE);
    fs.writeSync(fd, hdr, 0, 44, 0);
    return new WavWriter(fd);
  }

  writeSilence(n: number): void {
    if (this.closed || n <= 0) return;
    let left = n * 2;
    let offset = 44 + this.samples * 2;
    while (left > 0) {
      const take = Math.min(SILENCE_CHUNK.length, left);
      fs.writeSync(this.fd, SILENCE_CHUNK, 0, take, offset);
      offset += take;
      left -= take;
    }
    this.samples += n;
    this.punchHeader();
  }

  writePcm(pcm: Buffer): void {
    if (this.closed) return;
    const evenLen = pcm.length & ~1;
    if (evenLen === 0) return;
    const slice = evenLen === pcm.length ? pcm : pcm.subarray(0, evenLen);
    const offset = 44 + this.samples * 2;
    fs.writeSync(this.fd, slice, 0, slice.length, offset);
    this.samples += evenLen / 2;
    this.punchHeader();
  }

  padTo(n: number): void {
    if (n > this.samples) {
      this.writeSilence(n - this.samples);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      fs.closeSync(this.fd);
    } catch {
      // ignore close errors
    }
  }

  private punchHeader(): void {
    const rawLen = this.samples * 2;
    const dataLen = rawLen > 0xffffffff ? 0xffffffff : rawLen;
    const hdr = wavHeader(dataLen, SAMPLE_RATE);
    fs.writeSync(this.fd, hdr, 0, 44, 0);
  }
}

export function readPcm(filePath: string): Int16Array {
  const bytes = fs.readFileSync(filePath);
  if (bytes.length < 44) return new Int16Array(0);
  const end = bytes.length & ~1;
  const count = (end - 44) / 2;
  const out = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = bytes.readInt16LE(44 + i * 2);
  }
  return out;
}

export function writeMix(filePath: string, tracks: Int16Array[]): void {
  let n = 0;
  for (const t of tracks) {
    if (t.length > n) n = t.length;
  }
  const mixed = new Int16Array(n);
  const scale = tracks.length <= 1 ? 1.0 : 0.6;
  for (const track of tracks) {
    for (let i = 0; i < track.length; i++) {
      const acc = mixed[i] + Math.trunc(track[i] * scale);
      mixed[i] = acc < -32768 ? -32768 : acc > 32767 ? 32767 : acc;
    }
  }
  const out = Buffer.allocUnsafe(mixed.length * 2);
  for (let i = 0; i < mixed.length; i++) {
    out.writeInt16LE(mixed[i], i * 2);
  }
  const writer = WavWriter.create(filePath);
  try {
    writer.writePcm(out);
  } finally {
    writer.close();
  }
}
