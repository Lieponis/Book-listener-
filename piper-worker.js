// Runs the Lithuanian Piper voice (Ingutė) off the main thread.
import * as ort from './lib/ort/ort.wasm.min.mjs';
import { createPiperPhonemize } from './lib/piper/piper_phonemize.mjs';

const VOICE = 'https://huggingface.co/RobertasTa/android-lt/resolve/main/';
const LIB = new URL('./lib/', import.meta.url).href;
ort.env.wasm.wasmPaths = LIB + 'ort/';
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;

let session = null, wasmBinary = null, dataPkg = null, dictBytes = null, idMap = null;
let chain = Promise.resolve(), epoch = 0;
const SR = 22050;

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'load') chain = chain.then(load);
  if (m.type === 'epoch') epoch = m.epoch;
  if (m.type === 'gen') chain = chain.then(() => gen(m));
};

// download with progress, kept in the Cache API so it works offline afterwards
async function getFile(url, onProgress) {
  const cache = await caches.open('bl-voices');
  let res = await cache.match(url);
  if (!res) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Download failed (${r.status}) for ${url.split('/').pop()}`);
    const total = +r.headers.get('Content-Length') || 0;
    const reader = r.body.getReader(); const parts = []; let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onProgress?.(got, total); }
    const blob = new Blob(parts);
    await cache.put(url, new Response(blob, { headers: { 'Content-Type': 'application/octet-stream' } })).catch(() => {});
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Uint8Array(await res.arrayBuffer());
}

async function load() {
  try {
    const sizes = { model: 63.5e6, dict: 2.2e6, data: 18.1e6 }, got = { model: 0, dict: 0, data: 0 };
    const prog = k => (l) => { got[k] = l; self.postMessage({ type: 'progress', loaded: got.model + got.dict + got.data, total: sizes.model + sizes.dict + sizes.data }); };
    const [model, tokens, dict, data, wasm] = await Promise.all([
      getFile(VOICE + 'lt_LT-ingute-medium.onnx', prog('model')),
      getFile(VOICE + 'tokens.txt'),
      getFile(VOICE + 'lt_dict', prog('dict')).catch(() => null),
      getFile(LIB + 'piper/piper_phonemize.data', prog('data')),
      getFile(LIB + 'piper/piper_phonemize.wasm')
    ]);
    idMap = parseTokens(new TextDecoder().decode(tokens));
    dictBytes = dict; dataPkg = data.buffer; wasmBinary = wasm.buffer;
    session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
    // check the stress dictionary works with this phonemizer; fall back to the built-in one if not
    if (dictBytes) { try { const t = await phonemize('Labas rytas.'); if (!t?.phonemes?.length) dictBytes = null; } catch { dictBytes = null; } }
    self.postMessage({ type: 'ready', device: 'wasm', dict: !!dictBytes });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err?.message || err) });
  }
}

function parseTokens(txt) {
  const map = new Map();
  for (const line of txt.split('\n')) {
    if (!line.trim() && !line.startsWith(' ')) continue;
    const m = line.match(/^(.*)\s(\d+)\s*$/u);
    if (m) map.set(m[1] === '' ? ' ' : m[1], +m[2]);
  }
  return map;
}

// text -> phoneme strings (espeak-ng, Lithuanian)
async function phonemize(text) {
  let out = null;
  const mod = await createPiperPhonemize({
    print: d => { try { out = JSON.parse(d); } catch {} },
    printErr: () => {},
    ...(wasmBinary ? { wasmBinary, getPreloadedPackage: () => dataPkg } : {}),
    locateFile: u => LIB + 'piper/' + u.split('/').pop()
  });
  if (dictBytes) { try { mod.FS.writeFile('/espeak-ng-data/lt_dict', dictBytes); } catch {} }
  mod.callMain(['-l', 'lt', '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
  return out;
}

function toIds(out) {
  // Prefer mapping the phoneme text ourselves with the voice's own tokens.txt
  const ph = out?.phonemes;
  if (ph && idMap) {
    const seq = Array.isArray(ph) ? ph.flat().join('') : String(ph);
    const pad = idMap.get('_') ?? 0;
    const ids = [idMap.get('^') ?? 1, pad];
    for (const ch of seq) { const id = idMap.get(ch); if (id === undefined) continue; ids.push(id, pad); }
    ids.push(idMap.get('$') ?? 2);
    return ids;
  }
  return out?.phoneme_ids;
}

async function gen(m) {
  if (m.epoch < epoch) return self.postMessage({ type: 'skipped', id: m.id });
  if (!session) return self.postMessage({ type: 'genError', id: m.id, message: 'Voice not loaded' });
  try {
    const t0 = performance.now();
    const ids = toIds(await phonemize(m.text));
    if (!ids?.length) throw new Error('Could not read this text');
    const feeds = {
      input: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
      input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
      scales: new ort.Tensor('float32', Float32Array.from([0.667, m.lengthScale || 1.15, 0.8]), [3])
    };
    if (session.inputNames.includes('sid')) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
    const res = await session.run(feeds);
    const pcm = trimPad(res[session.outputNames[0]].data, SR, m.pause);
    const wav = toWav(pcm, SR);
    self.postMessage({ type: 'audio', id: m.id, wav, secs: pcm.length / SR, took: (performance.now() - t0) / 1000 }, [wav]);
  } catch (err) {
    self.postMessage({ type: 'genError', id: m.id, message: String(err?.message || err) });
  }
}

function toWav(f32, sr) {
  // gentle peak normalisation (Piper output can be quiet or clip)
  let peak = 0; for (const v of f32) peak = Math.max(peak, Math.abs(v));
  const g = peak > 0 ? Math.min(0.95 / peak, 4) : 1;
  const buf = new ArrayBuffer(44 + f32.length * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + f32.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, f32.length * 2, true);
  for (let i = 0; i < f32.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, f32[i] * g)) * 32767, true);
  return buf;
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
