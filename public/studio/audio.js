// Web Audio glue for the egui studio. Capture and playback stay here;
// the Rust engine owns the stream and the takes.

const AudioCtx = window.AudioContext || window.webkitAudioContext;

let ctx = null;
let micStream = null;
let micLive = false;
let preview = null;
const players = new Map();

function context() {
  if (!ctx) ctx = new AudioCtx({ sampleRate: 48000 });
  return ctx;
}

function resample(input, fromSr, toSr) {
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

async function unlock() {
  const c = context();
  if (c.state !== "running") await c.resume();
}

async function startMic(onPcm) {
  await unlock();
  if (micLive) return true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    });
  } catch {
    return false;
  }
  const c = context();
  micStream = stream;
  const source = c.createMediaStreamSource(stream);
  const proc = c.createScriptProcessor(2048, 1, 1);
  const sink = c.createGain();
  sink.gain.value = 0;
  proc.onaudioprocess = (ev) => {
    const input = ev.inputBuffer.getChannelData(0);
    const sr = ev.inputBuffer.sampleRate || c.sampleRate || 48000;
    onPcm(resample(input, sr, 48000));
  };
  source.connect(proc);
  proc.connect(sink);
  sink.connect(c.destination);
  micLive = true;
  return true;
}

function playPcm(id, samples) {
  if (!samples || samples.length === 0) return;
  const c = context();
  if (c.state !== "running") void c.resume();
  let player = players.get(id);
  if (!player) {
    const gain = c.createGain();
    gain.gain.value = 0.9;
    gain.connect(c.destination);
    player = { gain, next: 0 };
    players.set(id, player);
  }
  const buffer = c.createBuffer(1, samples.length, 48000);
  buffer.copyToChannel(samples, 0);
  const src = c.createBufferSource();
  src.buffer = buffer;
  src.connect(player.gain);
  const now = c.currentTime;
  if (player.next < now + 0.02) player.next = now + 0.09;
  if (player.next > now + 0.45) player.next = now + 0.09;
  src.start(player.next);
  player.next += samples.length / 48000;
}

async function playWav(arrayBuffer) {
  const c = context();
  await unlock();
  if (preview) {
    try {
      preview.stop();
    } catch {
      /* already ended */
    }
  }
  const audioBuf = await c.decodeAudioData(arrayBuffer.slice(0));
  const src = c.createBufferSource();
  src.buffer = audioBuf;
  src.connect(c.destination);
  src.start();
  preview = src;
}

window.BoothAudio = { unlock, startMic, playPcm, playWav };
