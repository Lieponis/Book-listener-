// eSpeak NG in a worker: turns text into a WAV file, the same on every device, fully offline.
import ESpeakNg from './lib/espeak-ng.js';

let mod = null;
async function load() {
  if (mod) return mod;
  const r = await fetch('./lib/espeak-ng.wasm');
  if (!r.ok) throw new Error('Could not load the eSpeak voices (' + r.status + ')');
  mod = await WebAssembly.compile(await r.arrayBuffer());
  return mod;
}

self.onmessage = async ({ data }) => {
  const { id, text, voice, wpm, amp } = data;
  try {
    const m = await load();
    const es = await ESpeakNg({
      arguments: ['-v', voice, '-s', String(wpm), '-a', String(amp), '-w', '/o.wav', '-f', '/in.txt'],
      preRun: [x => x.FS.writeFile('/in.txt', text)],
      instantiateWasm(imports, ok) { WebAssembly.instantiate(m, imports).then(i => ok(i, m)); return {}; },
      print() {}, printErr() {}
    });
    const wav = es.FS.readFile('/o.wav');
    self.postMessage({ id, wav }, [wav.buffer]);
  } catch (e) {
    self.postMessage({ id, error: String(e && e.message || e) });
  }
};
self.postMessage({ ready: true });
