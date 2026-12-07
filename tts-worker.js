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
    const wav = audio.toWav();
    self.postMessage({ type: 'audio', id: m.id, wav, secs: audio.audio.length / audio.sampling_rate, took: (performance.now() - t0) / 1000 }, [wav]);
  } catch (err) {
    self.postMessage({ type: 'genError', id: m.id, message: String(err?.message || err) });
  }
}
