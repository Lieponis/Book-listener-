import { parseBook, splitSentences } from './parse.js';

const $ = id => document.getElementById(id);
const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('bl:' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('bl:' + k, JSON.stringify(v)); } catch {} }
};

// Natural voices that run on the device. Kokoro speaks English, Ingutė (Piper) speaks Lithuanian.
const AI_VOICES = [
  ['af_heart', 'Heart', 'US woman', 'en', 'kokoro'], ['af_bella', 'Bella', 'US woman', 'en', 'kokoro'], ['af_nicole', 'Nicole', 'US woman, soft', 'en', 'kokoro'],
  ['am_michael', 'Michael', 'US man', 'en', 'kokoro'], ['am_fenrir', 'Fenrir', 'US man', 'en', 'kokoro'], ['am_puck', 'Puck', 'US man', 'en', 'kokoro'],
  ['bf_emma', 'Emma', 'UK woman', 'en', 'kokoro'], ['bm_george', 'George', 'UK man', 'en', 'kokoro'], ['bm_fable', 'Fable', 'UK man', 'en', 'kokoro'],
  ['lt_ingute', 'Ingutė', 'moteris', 'lt', 'piper']
].map(([id, name, desc, lang, eng]) => ({ id, name, desc, lang, eng }));
const ENGINES = {
  kokoro: { file: './tts-worker.js', label: 'English AI voice (Kokoro)', size: 'about 90 MB' },
  piper: { file: './piper-worker.js', label: 'Lithuanian AI voice (Ingutė)', size: 'about 85 MB' }
};
const SPEEDS = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5];
const set = Object.assign({ engine: 'ai', voice: { en: 'af_heart', lt: 'lt_ingute' }, sysVoice: '', gpu: false, speed: 1 }, store.get('settings', {}));
if (typeof set.voice !== 'object') set.voice = { en: 'af_heart', lt: 'lt_ingute' };
const saveSet = () => store.set('settings', set);

let book = null, bookKey = '', pos = { c: 0, i: 0 }, playing = false, token = 0, engine = set.engine, lang = 'en';
const curVoice = () => AI_VOICES.find(v => v.id === set.voice[lang] && v.lang === lang) || AI_VOICES.find(v => v.lang === lang);
// two audio players take turns, so the next sentence starts without a gap
const players = [$('aud'), $('aud2')];
let aud = players[0];
const other = () => players[0] === aud ? players[1] : players[0];

/* ---------- loading a book ---------- */
async function openFile(file) {
  if (!file) return;
  stop();
  $('dropMsg').className = 'small';
  $('dropMsg').textContent = 'Reading ' + file.name + '…';
  try {
    const b = await parseBook(file);
    for (const ch of b.chapters) {
      ch.sents = [];
      ch.paras.forEach((p, pi) => splitSentences(p).forEach(t => ch.sents.push({ t, p: pi })));
      ch.chars = ch.sents.reduce((a, s) => a + s.t.length, 0);
    }
    book = b;
    bookKey = 'pos:' + file.name + ':' + file.size;
    engine = set.engine;
    lang = store.get('lang:' + bookKey, null) || detectLang(book);
    status('');
    if (lang === 'other' && engine === 'ai') { engine = 'sys'; status(`This book's language ("${book.lang}") has no AI voice yet, so I'm using a device voice.`); }
    document.body.classList.add('has-book');
    $('title').textContent = book.title;
    document.title = book.title + ' · Book Listener';
    renderRail();
    const saved = store.get(bookKey, null);
    pos = saved && book.chapters[saved.c] ? { c: saved.c, i: Math.min(saved.i, book.chapters[saved.c].sents.length - 1) } : { c: 0, i: 0 };
    renderChapter();
    fillSysVoices();
    updatePill();
    if (engine === 'ai') ensureAI().then(() => { if (book === b && !playing) { getAudio(pos.c, pos.i); prefetch(3); } }).catch(() => {});
  } catch (e) {
    console.error(e);
    $('dropMsg').className = 'small err';
    $('dropMsg').textContent = "Couldn't open that file: " + (e.message || e);
    if (book) status("Couldn't open " + file.name + ': ' + (e.message || e));
  }
}

function detectLang(b) {
  if (b.lang) return /^lt/i.test(b.lang) ? 'lt' : /^en/i.test(b.lang) ? 'en' : 'other';
  const sample = b.chapters.slice(0, 4).map(c => c.paras.join(' ')).join(' ').slice(0, 20000);
  const letters = (sample.match(/\p{L}/gu) || []).length || 1;
  return (sample.match(/[ąčęėįšųūž]/gi) || []).length / letters > 0.01 ? 'lt' : 'en';
}
const mins = chars => Math.max(1, Math.round(chars / 15 / 60 / (set.speed || 1)));
function renderRail() {
  $('chaps').innerHTML = book.chapters.map((c, k) =>
    `<button data-c="${k}">${esc(c.title)}<small>${mins(c.chars)} min</small></button>`).join('');
}
function renderChapter() {
  const ch = book.chapters[pos.c];
  const groups = [];
  ch.sents.forEach((s, k) => (groups[s.p] ||= []).push(`<span class="s" data-i="${k}">${esc(s.t)}</span>`));
  $('text').innerHTML = (ch.head ? '' : `<h2>${esc(ch.title)}</h2>`) + groups.map((g, pi) =>
    !g ? '' : pi === 0 && ch.head ? `<h2>${g.join(' ').replace(/\.<\/span>$/, '</span>')}</h2>` : `<p>${g.join(' ')}</p>`).join('');
  document.querySelectorAll('#chaps button').forEach((b, k) => b.classList.toggle('on', k === pos.c));
  document.querySelector('#chaps .on')?.scrollIntoView({ block: 'nearest' });
  $('page').scrollTop = 0;
  highlight(false);
  mediaMeta();
}
function highlight(scroll = true) {
  document.querySelector('.s.now')?.classList.remove('now');
  const el = document.querySelector(`.s[data-i="${pos.i}"]`);
  if (el) {
    el.classList.add('now');
    if (scroll) {
      const r = el.getBoundingClientRect(), pr = $('page').getBoundingClientRect();
      if (r.top < pr.top + 40 || r.bottom > pr.bottom - 170) el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  }
  const ch = book.chapters[pos.c], n = ch.sents.length;
  const done = ch.sents.slice(0, pos.i).reduce((a, s) => a + s.t.length, 0);
  $('barFill').style.width = (100 * done / Math.max(1, ch.chars)) + '%';
  $('nowCh').textContent = ch.title;
  $('nowPos').textContent = `Chapter ${pos.c + 1} of ${book.chapters.length} · ${mins(ch.chars - done)} min left`;
  store.set(bookKey, pos);
}

/* ---------- navigation ---------- */
function go(c, i, natural = false) {
  const changed = c !== pos.c;
  if (natural) token++; else halt();
  pos = { c, i };
  if (changed) renderChapter(); else highlight();
  if (playing) playCurrent();
}
function step(d, natural = false) {
  let { c, i } = pos;
  i += d;
  if (i < 0) { if (c === 0) i = 0; else { c--; i = book.chapters[c].sents.length - 1; } }
  if (i >= book.chapters[c].sents.length) {
    if (c + 1 >= book.chapters.length) { pause(); status('The end.'); return; }
    c++; i = 0;
  }
  go(c, i, natural);
}
function chapter(d) {
  const c = pos.c + d;
  if (d < 0 && pos.i > 2) return go(pos.c, 0);
  if (c >= 0 && c < book.chapters.length) go(c, 0);
}

/* ---------- playback ---------- */
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
let unlocked = false, audId = '';
function play() {
  if (!book) return;
  if (!unlocked && engine === 'ai') { unlocked = true; for (const a of players) { a.src = SILENT; a.play().catch(() => {}); } }
  playing = true; setPlayIcon();
  if (engine === 'ai' && audId === idOf(pos.c, pos.i) && aud.currentTime > 0 && !aud.ended) { aud.play().catch(() => {}); return; }
  playCurrent();
}
function pause() { playing = false; setPlayIcon(); token++; aud.pause(); if (window.speechSynthesis) speechSynthesis.cancel(); }
function stop() { pause(); audId = ''; }
function halt() { token++; for (const a of players) a.pause(); audId = ''; other().dataset.id = ''; if (window.speechSynthesis) speechSynthesis.cancel(); newEpoch(); }
function setPlayIcon() {
  $('playIco').innerHTML = playing ? '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>' : '<path d="M8 5v14l11-7z"/>';
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}
function playCurrent() {
  const tk = ++token;
  highlight();
  const text = book.chapters[pos.c].sents[pos.i]?.t;
  if (!text) return step(1);
  if (engine === 'sys') return speakSys(text, tk);
  speakAI(tk);
}

/* device voices */
let sysVoices = [];
function fillSysVoices() {
  if (!window.speechSynthesis) return;
  const want = (lang !== 'other' ? lang : book?.lang || navigator.language || 'en').slice(0, 2).toLowerCase();
  const score = v => (v.lang.toLowerCase().startsWith(want) ? 100 : 0) + (/premium|enhanced|natural|neural|siri/i.test(v.name) ? 20 : 0) + (/google/i.test(v.name) ? 8 : 0) + (v.localService ? 5 : 0);
  sysVoices = speechSynthesis.getVoices().slice().sort((a, b) => score(b) - score(a));
  $('sysVoice').innerHTML = sysVoices.map((v, k) => `<option value="${k}">${esc(v.name)} (${esc(v.lang)})${v.localService ? '' : ' · needs internet'}</option>`).join('') || '<option>No device voices found</option>';
  const k = sysVoices.findIndex(v => v.voiceURI === set.sysVoice && v.lang.toLowerCase().startsWith(want));
  $('sysVoice').value = String(Math.max(0, k));
}
if (window.speechSynthesis) speechSynthesis.onvoiceschanged = fillSysVoices;
const sysVoice = () => sysVoices[+$('sysVoice').value] || null;
function speakSys(text, tk) {
  if (!window.speechSynthesis) { status('This browser has no device voices.'); return pause(); }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const v = sysVoice();
  if (v) { u.voice = v; u.lang = v.lang; }
  u.rate = set.speed;
  u.onend = () => { if (tk === token && playing) step(1); };
  u.onerror = e => { if (tk === token && playing && !/interrupted|canceled/.test(e.error)) { status('The device voice stopped (' + e.error + '). Press play to try again.'); pause(); } };
  setTimeout(() => { if (tk === token) speechSynthesis.speak(u); }, 30);
}

/* AI voices: one worker per engine */
let epoch = 0, slow = 0;
const pending = new Map(), cache = new Map();
const idOf = (c, i) => `${c}:${i}:${curVoice()?.id}`;
const curEng = () => curVoice()?.eng || 'kokoro';
function ensureAI(kind = curEng()) {
  const E = ENGINES[kind];
  if (E.readyP) return E.readyP;
  E.state = 'loading'; aiUI('Downloading the voice model (' + E.size + ', only once)…');
  E.readyP = new Promise((res, rej) => {
    E.worker = new Worker(new URL(E.file, import.meta.url), { type: 'module' });
    E.worker.onmessage = ({ data: m }) => {
      const mine = kind === curEng();
      if (m.type === 'progress' && mine) { $('meter').style.width = (100 * m.loaded / m.total) + '%'; aiUI(`Downloading ${E.label}… ${(m.loaded / 1e6).toFixed(0)} of ${(m.total / 1e6).toFixed(0)} MB`); if (playing) status('Downloading the AI voice (once only)… ' + Math.round(100 * m.loaded / m.total) + '%'); }
      if (m.type === 'ready') { E.state = 'ready'; if (mine) { $('meter').style.width = '100%'; aiUI('Ready, saved on this device' + (m.device === 'webgpu' ? ' (graphics card)' : '') + '.'); if (playing) status(''); } res(); }
      if (m.type === 'error') { E.state = 'error'; E.readyP = null; E.worker.terminate(); E.worker = null; if (mine) aiUI("Couldn't load the AI voice: " + m.message); rej(new Error(m.message)); }
      if (m.type === 'audio') {
        const url = URL.createObjectURL(new Blob([m.wav], { type: 'audio/wav' }));
        pending.get(m.id)?.res(url); pending.delete(m.id);
        slow = m.took > m.secs / set.speed ? slow + 1 : 0;
        if (slow === 4 && !set.gpu) status('This device makes the AI voice a little slower than it reads, so you may hear short gaps.');
      }
      if (m.type === 'genError' || m.type === 'skipped') { pending.get(m.id)?.rej(new Error(m.message || 'skipped')); pending.delete(m.id); cache.delete(m.id); }
    };
    E.worker.postMessage({ type: 'load', gpu: set.gpu });
  });
  E.readyP.catch(() => {});
  return E.readyP;
}
function request(id, text, pauseAfter) {
  const v = curVoice(), p = new Promise((res, rej) => pending.set(id, { res, rej }));
  p.catch(() => {});
  ENGINES[v.eng].worker.postMessage({ type: 'gen', id, text, voice: v.id, epoch, pause: pauseAfter ?? 0.15 });
  return p;
}
function getAudio(c, i) {
  const id = idOf(c, i);
  if (!cache.has(id)) {
    const ss = book.chapters[c].sents;
    cache.set(id, request(id, ss[i].t, i + 1 >= ss.length ? 0.8 : ss[i + 1].p !== ss[i].p ? 0.45 : 0.15));
    // keep memory in check
    if (cache.size > 40) { const [k, old] = cache.entries().next().value; cache.delete(k); old.then(u => URL.revokeObjectURL(u), () => {}); }
  }
  return cache.get(id);
}
function newEpoch() {
  epoch++;
  for (const E of Object.values(ENGINES)) E.worker?.postMessage({ type: 'epoch', epoch });
}
function prefetch(n = 8) {
  let { c, i } = pos;
  for (let k = 0; k < n; k++) {
    i++;
    if (i >= book.chapters[c].sents.length) { c++; i = 0; if (c >= book.chapters.length) return; }
    getAudio(c, i);
  }
}
async function speakAI(tk) {
  try {
    if (ENGINES[curEng()].state !== 'ready') status('Getting the AI voice ready…');
    await ensureAI();
    if (tk !== token) return;
    const wait = setTimeout(() => tk === token && status('Preparing voice…'), 400);
    let url;
    try { url = await getAudio(pos.c, pos.i); }
    catch { if (tk === token) { cache.delete(idOf(pos.c, pos.i)); speakAI(tk); } return; }
    clearTimeout(wait);
    if (tk !== token) return;
    if (/^Preparing|^Getting/.test($('status').textContent)) status('');
    const id = idOf(pos.c, pos.i);
    if (other().dataset.id === id) aud = other();          // already loaded and waiting
    else { aud.src = url; aud.dataset.id = id; }
    audId = id;
    aud.playbackRate = set.speed;
    aud.preservesPitch = true;
    await aud.play();
    prefetch();
    preloadNext(tk);
  } catch (e) {
    if (tk !== token) return;
    console.error(e);
    status('AI voice unavailable (' + (e.message || e) + '). Switched to the device voice.');
    engine = 'sys'; updatePill();
    if (playing) playCurrent();
  }
}
// put the next sentence into the idle player as soon as it's ready
async function preloadNext(tk) {
  let { c, i } = pos; i++;
  if (i >= book.chapters[c].sents.length) { c++; i = 0; if (c >= book.chapters.length) return; }
  try {
    const url = await getAudio(c, i);
    if (tk !== token) return;
    const o = other();
    o.src = url; o.dataset.id = idOf(c, i); o.playbackRate = set.speed; o.preservesPitch = true; o.load();
  } catch {}
}
for (const a of players) a.onended = () => { if (a === aud && playing && audId && audId === idOf(pos.c, pos.i)) step(1, true); };

/* ---------- UI ---------- */
function status(t) { $('status').textContent = t; }
function aiUI(t) { $('aiState').textContent = t; }
function updatePill() {
  const name = engine === 'ai' ? curVoice()?.name : (sysVoice()?.name || 'Device').split(/[(-]/)[0].trim();
  $('voicePill').textContent = (engine === 'ai' ? '✦ ' : '') + name;
  $('voicePill').title = engine === 'ai' ? 'Natural AI voice' : 'Device voice';
}
$('speed').innerHTML = SPEEDS.map(s => `<option value="${s}">${s}×</option>`).join('');
$('speed').value = String(set.speed);
$('speed').onchange = e => {
  set.speed = +e.target.value; saveSet();
  for (const a of players) a.playbackRate = set.speed;
  if (book) { renderRail(); highlight(false); document.querySelectorAll('#chaps button')[pos.c]?.classList.add('on'); }
  if (playing && engine === 'sys') go(pos.c, pos.i);
};
function fillAiVoices() {
  $('aiVoice').innerHTML = AI_VOICES.filter(v => v.lang === lang).map(v => `<option value="${v.id}">${v.name} · ${v.desc}</option>`).join('');
  $('aiVoice').value = curVoice()?.id || '';
  $('bookLang').value = lang;
  $('gpuRow').hidden = !('gpu' in navigator) || curEng() !== 'kokoro';
  const E = ENGINES[curEng()];
  $('meter').style.width = E.state === 'ready' ? '100%' : '0';
  aiUI(E.state === 'ready' ? 'Ready, saved on this device.' : E.state === 'loading' ? 'Downloading…' : E.state === 'error' ? "The last download didn't work. Check the internet connection and press Test voice." : `Downloads ${E.size} the first time, then works offline.`);
}
$('gpu').checked = set.gpu;
$('gpuRow').hidden = !('gpu' in navigator);

function syncSheet() {
  fillAiVoices();
  document.querySelectorAll('[name=eng]').forEach(r => r.checked = r.value === engine);
  $('aiOpts').hidden = engine !== 'ai'; $('sysOpts').hidden = engine !== 'sys';
}
function openSheet() { syncSheet(); fillSysVoices(); $('sheet').classList.add('open'); }
function closeSheet() { $('sheet').classList.remove('open'); updatePill(); }
$('voiceBtn').onclick = $('voicePill').onclick = openSheet;
$('doneBtn').onclick = closeSheet;
$('sheet').onclick = e => { if (e.target === $('sheet')) closeSheet(); };
document.querySelectorAll('[name=eng]').forEach(r => r.onchange = () => {
  const was = playing; if (book) halt();
  engine = set.engine = r.value; saveSet();
  if (engine === 'ai' && lang === 'other') { lang = 'en'; if (book) store.set('lang:' + bookKey, lang); }
  syncSheet(); updatePill();
  if (engine === 'ai') ensureAI();
  if (was) playCurrent();
});
$('aiVoice').onchange = e => { set.voice[lang] = e.target.value; saveSet(); updatePill(); if (playing) go(pos.c, pos.i); };
$('bookLang').onchange = e => {
  lang = e.target.value; if (book) store.set('lang:' + bookKey, lang);
  if (lang !== 'other' && engine === 'sys' && set.engine === 'ai') engine = 'ai';
  if (lang === 'other') engine = 'sys';
  syncSheet(); updatePill(); fillSysVoices();
  if (engine === 'ai') ensureAI();
  if (playing) go(pos.c, pos.i);
};
$('sysVoice').onchange = () => { set.sysVoice = sysVoice()?.voiceURI || ''; saveSet(); updatePill(); if (playing) go(pos.c, pos.i); };
$('gpu').onchange = e => {
  set.gpu = e.target.checked; saveSet();
  const E = ENGINES.kokoro;
  if (E.worker) { E.worker.terminate(); E.worker = null; }
  E.readyP = null; E.state = 'off'; cache.clear(); pending.clear();
  if (engine === 'ai') ensureAI();
};
$('testBtn').onclick = async () => {
  const line = lang === 'lt' ? 'Labas. Štai kaip skambės jūsų knyga.' : 'Hello. This is how I will sound reading your book.';
  if (engine === 'sys') { const u = new SpeechSynthesisUtterance(line); const v = sysVoice(); if (v) u.voice = v; u.rate = set.speed; speechSynthesis.cancel(); speechSynthesis.speak(u); return; }
  pause(); aud.src = SILENT; aud.play().catch(() => {});
  try {
    await ensureAI();
    aud.src = await request('test:' + Date.now(), line); audId = ''; aud.playbackRate = set.speed; aud.play();
  } catch (e) { aiUI('Test failed: ' + (e.message || e)); }
};

$('play').onclick = () => playing ? pause() : play();
$('back').onclick = () => book && step(-1);
$('fwd').onclick = () => book && step(1);
$('prevCh').onclick = () => book && chapter(-1);
$('nextCh').onclick = () => book && chapter(1);
$('chaps').onclick = e => { const b = e.target.closest('button'); if (b) { go(+b.dataset.c, 0); document.body.classList.remove('rail-open'); } };
$('text').onclick = e => { const s = e.target.closest('.s'); if (s) { go(pos.c, +s.dataset.i); if (!playing) play(); } };
$('bar').onclick = e => {
  const r = $('bar').getBoundingClientRect(), f = (e.clientX - r.left) / r.width, ch = book.chapters[pos.c];
  let acc = 0, k = 0; while (k < ch.sents.length - 1 && acc + ch.sents[k].t.length < f * ch.chars) acc += ch.sents[k++].t.length;
  go(pos.c, k);
};
$('chapBtn').onclick = () => document.body.classList.toggle('rail-open');
$('page').onclick = e => { if (!e.target.closest('.s')) document.body.classList.remove('rail-open'); };
$('openBtn').onclick = $('pickBtn').onclick = () => $('file').click();
$('file').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', e => { e.preventDefault(); $('drop').classList.remove('over'); openFile(e.dataTransfer.files[0]); });
addEventListener('keydown', e => {
  if (!book || e.target.closest('input,select') || $('sheet').classList.contains('open')) return;
  if (e.code === 'Space') { e.preventDefault(); playing ? pause() : play(); }
  if (e.key === 'ArrowRight') { e.preventDefault(); e.shiftKey ? chapter(1) : step(1); }
  if (e.key === 'ArrowLeft') { e.preventDefault(); e.shiftKey ? chapter(-1) : step(-1); }
});

function mediaMeta() {
  if (!('mediaSession' in navigator) || !book) return;
  navigator.mediaSession.metadata = new MediaMetadata({ title: book.chapters[pos.c].title, artist: book.title, album: 'Book Listener' });
}
if ('mediaSession' in navigator) {
  const h = { play, pause, nexttrack: () => chapter(1), previoustrack: () => chapter(-1), seekforward: () => step(1), seekbackward: () => step(-1) };
  for (const [k, f] of Object.entries(h)) try { navigator.mediaSession.setActionHandler(k, () => book && f()); } catch {}
}
// Opened from "Open with" on an installed app
if ('launchQueue' in window) launchQueue.setConsumer(async p => { if (p.files?.[0]) openFile(await p.files[0].getFile()); });
if ('serviceWorker' in navigator && location.protocol === 'https:' && !location.hostname.endsWith('claude.ai') && !location.hostname.includes('claudeusercontent')) {
  navigator.serviceWorker.register('sw.js').then(() => {
    // The service worker adds the headers that let the voice use several CPU cores; it needs one reload to take effect.
    if (!self.crossOriginIsolated && !sessionStorage.getItem('bl-coi')) {
      sessionStorage.setItem('bl-coi', '1');
      if (navigator.serviceWorker.controller) location.reload();
      else navigator.serviceWorker.addEventListener('controllerchange', () => { if (!book) location.reload(); }, { once: true });
    }
  }).catch(() => {});
}
updatePill();
