// Keeps the app, its libraries, fonts and the voice runtime available offline.
const V = 'bl-v2';
const SHELL = ['./', 'index.html', 'app.js', 'parse.js', 'tts-worker.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'piper-worker.js', 'lib/jszip.min.js', 'lib/pdf.min.mjs', 'lib/pdf.worker.min.mjs', 'lib/kokoro.web.js',
  'lib/ort/ort.wasm.min.mjs', 'lib/ort/ort-wasm-simd-threaded.mjs', 'lib/piper/piper_phonemize.mjs'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('bl-') && k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const own = u.origin === location.origin;
  const cdn = /(^|\.)(jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com)$/.test(u.hostname);
  if (!own && !cdn) return; // model files are cached by the voice library itself
  if (own && u.pathname.includes('/lib/')) {
    // libraries and large runtime files never change within a version: cache first
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => { if (r.ok) { const cl = r.clone(); caches.open(V).then(c => c.put(e.request, cl)); } return r; })));
  } else if (own) {
    // network first so updates arrive, cache when offline
    e.respondWith(fetch(e.request).then(r => { if (r.ok) { const cl = r.clone(); caches.open(V).then(c => c.put(e.request, cl)); } return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
  } else {
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => { if (r.ok || r.type === 'opaque') { const cl = r.clone(); caches.open(V).then(c => c.put(e.request, cl)); } return r; })));
  }
});
