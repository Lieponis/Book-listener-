// Runs the Kokoro voice model off the main thread.
import { KokoroTTS } from './lib/kokoro.web.js';

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let tts = null;
let chain = Promise.resolve();
let epoch = 0; // requests from before the last jump are skipped

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'load') load(m.gpu);
  if (m.type === 'epoch') epoch = m.epoch;
  if (m.type === 'gen') chain = chain.then(() => gen(m));
};

async function load(wantGpu) {
  try {
    let device = 'wasm', dtype = 'q8';
    if (wantGpu && self.navigator?.gpu) {
      try { if (await navigator.gpu.requestAdapter()) { device = 'webgpu'; dtype = 'fp32'; } } catch {}
    }
    const files = {};
    tts = await KokoroTTS.from_pretrained(MODEL, {
      dtype, device,
      progress_callback: p => {
        if (p.status === 'progress' && p.total) {
          files[p.file] = [p.loaded, p.total];
          const v = Object.values(files);
          self.postMessage({ type: 'progress', loaded: v.reduce((a, b) => a + b[0], 0), total: v.reduce((a, b) => a + b[1], 0) });
        }
      }
    });
    self.postMessage({ type: 'ready', device });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err?.message || err) });
  }
}

async function gen(m) {
  if (m.epoch < epoch) return self.postMessage({ type: 'skipped', id: m.id });
  if (!tts) return self.postMessage({ type: 'genError', id: m.id, message: 'Voice not loaded' });
  try {
    const t0 = performance.now();
    const audio = await tts.generate(m.text, { voice: m.voice });
    const sr = audio.sampling_rate, pcm = trimPad(audio.audio, sr, m.pause);
    const wav = toWav(pcm, sr);
    self.postMessage({ type: 'audio', id: m.id, wav, secs: pcm.length / sr, took: (performance.now() - t0) / 1000 }, [wav]);
  } catch (err) {
    self.postMessage({ type: 'genError', id: m.id, message: String(err?.message || err) });
  }
}

// Cut the silence the model leaves at both ends, then add a natural pause after the sentence.
function trimPad(pcm, sr, pause) {
  const thr = 0.01;
  let a = 0, b = pcm.length - 1;
  while (a < b && Math.abs(pcm[a]) < thr) a++;
  while (b > a && Math.abs(pcm[b]) < thr) b--;
  a = Math.max(0, a - Math.round(sr * 0.02)); b = Math.min(pcm.length - 1, b + Math.round(sr * 0.06));
  const out = new Float32Array(b - a + 1 + Math.round(sr * (pause ?? 0.15)));
  out.set(pcm.subarray(a, b + 1));
  return out;
}

function toWav(f32, sr) {
  const buf = new ArrayBuffer(44 + f32.length * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + f32.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, f32.length * 2, true);
  for (let i = 0; i < f32.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, f32[i])) * 32767, true);
  return buf;
}
