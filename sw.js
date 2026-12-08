// Keeps the app, its libraries, fonts and the voice runtime available offline.
const V = 'bl-v20';
// eSpeak's 18 MB voice data keeps its own cache, so app updates don't download it again.
const ES = 'bl-espeak-1';
const SHELL = ['./', 'index.html', 'app.js', 'parse.js', 'es-worker.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'lib/jszip.min.js', 'lib/pdf.min.mjs', 'lib/pdf.worker.min.mjs'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => (k.startsWith('bl-') && k !== V && k !== ES) || k === 'transformers-cache').map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const own = u.origin === location.origin;
  const cdn = /(^|\.)(jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com)$/.test(u.hostname);
  if (!own && !cdn) return;
  if (own && u.pathname.includes('/lib/')) {
    // libraries and large runtime files never change within a version: cache first
    const cn = u.pathname.includes('espeak') ? ES : V;
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => { if (r.ok) { const cl = r.clone(); caches.open(cn).then(c => c.put(e.request, cl)); } return r; })));
  } else if (own) {
    // network first so updates arrive, cache when offline. no-cache: always check with the server,
    // so a new index.html never runs with an old app.js from the browser cache.
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) { const cl = r.clone(); caches.open(V).then(c => c.put(e.request, cl)); } return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
  } else {
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => { if (r.ok || r.type === 'opaque') { const cl = r.clone(); caches.open(V).then(c => c.put(e.request, cl)); } return r; })));
  }
});
