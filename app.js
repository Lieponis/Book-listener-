import { parseBook, splitSentences } from './parse.js';

const $ = id => document.getElementById(id);
const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('bl:' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('bl:' + k, JSON.stringify(v)); } catch {} }
};

const SPEEDS = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5];
const set = Object.assign({ voices: {}, speed: 1 }, store.get('settings', {}));
if (typeof set.voices !== 'object' || !set.voices) set.voices = {};
const saveSet = () => store.set('settings', set);
const synth = window.speechSynthesis;

let book = null, bookKey = '', pos = { c: 0, i: 0 }, playing = false, token = 0, lang = 'en';

/* ---------- loading a book ---------- */
async function openFile(file) {
  if (!file) return;
  closeAllSheets();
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
    lang = store.get('lang:' + bookKey, null) || detectLang(book);
    status('');
    document.body.classList.add('has-book');
    $('title').textContent = book.title;
    document.title = book.title + ' · Book Listener';
    renderRail();
    const saved = store.get(bookKey, null);
    pos = saved && book.chapters[saved.c] ? { c: saved.c, i: Math.min(saved.i, book.chapters[saved.c].sents.length - 1) } : { c: 0, i: 0 };
    renderChapter();
    fillVoices();
    checkLangVoice();
    store.set('last', bookKey);
    saveToLibrary(file).catch(e => console.warn('library', e));
  } catch (e) {
    console.error(e);
    $('dropMsg').className = 'small err';
    $('dropMsg').textContent = "Couldn't open that file: " + (e.message || e);
    if (book) status("Couldn't open " + file.name + ': ' + (e.message || e));
  }
}

const LANGS = { en: 'English', lt: 'Lithuanian' };
function detectLang(b) {
  if (b.lang) return b.lang.slice(0, 2).toLowerCase();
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
  if (am && !natural) { audio.currentTime = Math.max(0, audio.currentTime + d * 15); return; }
  let { c, i } = pos;
  i += d;
  if (i < 0) { if (c === 0) i = 0; else { c--; i = book.chapters[c].sents.length - 1; } }
  if (i >= book.chapters[c].sents.length) {
    if (c + 1 >= book.chapters.length) { pause(); status('The end.'); return; }
    c++; i = 0;
    if (natural && sleep?.chapter) { pos = { c, i }; renderChapter(); finishSleep(); return; }
  }
  go(c, i, natural);
}
async function chapter(d) {
  const c = pos.c + d;
  if (am) {
    if (d < 0 && audSeek(pos.c, 0, 5)) return;
    if (c >= 0 && c < book.chapters.length && (audSeek(c, 0) || await playChapterAudio(c, 0))) return;
    exitAudio();
  }
  if (d < 0 && pos.i > 2) return go(pos.c, 0);
  if (c >= 0 && c < book.chapters.length) go(c, 0);
}

/* ---------- playback (the device's own voices) ---------- */
function play() {
  if (!book) return;
  playing = true; setPlayIcon();
  if (esVoice() && !am) esUnlock();
  if (am) { audio.play().catch(e => { status('Could not play the audio: ' + e.message); playing = false; setPlayIcon(); }); return; }
  playCurrent();
}
function pause() { playing = false; setPlayIcon(); token++; synth?.cancel(); esAudio.pause(); if (am) audio.pause(); }
function stop() { pause(); }
function halt() { token++; synth?.cancel(); esAudio.pause(); }
// Keep the screen awake while reading: iPhone stops built-in voices when the app goes to the background.
let wake = null;
async function keepAwake(on) {
  try {
    if (on && !wake && 'wakeLock' in navigator) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); }
    if (!on && wake) { await wake.release(); wake = null; }
  } catch { wake = null; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && playing) keepAwake(true); });
function setPlayIcon() {
  keepAwake(playing);
  $('playIco').innerHTML = playing ? '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>' : '<path d="M8 5v14l11-7z"/>';
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}
function playCurrent() {
  const tk = ++token;
  highlight();
  // Speak the rest of the paragraph in one go, so the voice phrases sentences together.
  if (!book.chapters[pos.c].sents[pos.i]) return step(1, true);
  const vol = fadeLevel(), { text, offs, j } = paraFrom(pos.c, pos.i, vol);
  speak(text, tk, offs, pos.i, j - 1, vol);
}
function paraFrom(c, i, vol) {
  const ss = book.chapters[c].sents;
  let text = '', j = i;
  const offs = [];
  // while the sleep timer fades out, go sentence by sentence so the volume can step down
  while (j < ss.length && ss[j].p === ss[i].p && (j === i || (vol === 1 && !(sleep?.chapter && ss.length - j <= 5) && text.length + ss[j].t.length < 1500))) { offs.push(text.length); text += ss[j].t + ' '; j++; }
  return { text: text.trim(), offs, j };
}

let voices = [];
function fillVoices() {
  if (!synth) return;
  const want = lang;
  const score = v => (v.lang.toLowerCase().startsWith(want) ? 100 : 0) + (/premium|enhanced|natural|neural|siri/i.test(v.name) ? 20 : 0) + (/google/i.test(v.name) ? 8 : 0) + (v.localService ? 5 : 0) + (v.default ? 1 : 0);
  voices = synth.getVoices().slice().sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
  const es = ES_VOICES.map(([name, vv]) => { const id = 'es:' + (want === 'lt' ? 'lt' : 'en-us') + vv; return `<option value="${id}">eSpeak · ${name}</option>`; }).join('');
  $('sysVoice').innerHTML = `<optgroup label="This device's voices">${voices.map((v, k) => `<option value="${k}">${esc(v.name)} (${esc(v.lang)})${v.localService ? '' : ' · needs internet'}</option>`).join('') || '<option disabled>No voices found</option>'}</optgroup><optgroup label="eSpeak · same on every device">${es}</optgroup>`;
  const saved = set.voices[want] || '';
  const k = voices.findIndex(v => v.voiceURI === saved);
  $('sysVoice').value = saved.startsWith('es:') ? saved : String(Math.max(0, k));
  if (!$('sysVoice').value) $('sysVoice').value = $('sysVoice').querySelector('option:not([disabled])')?.value || '';
  $('bookLang').value = LANGS[lang] ? lang : 'en';
  updatePill();
}
if (synth) synth.onvoiceschanged = () => { fillVoices(); checkLangVoice(); };
const voice = () => esVoice() ? null : voices[+$('sysVoice').value] || null;
const esVoice = () => { const v = $('sysVoice').value || ''; return v.startsWith('es:') ? v.slice(3) : null; };
// eSpeak NG: robotic but identical on every phone and computer, offline, light on the battery.
const ES_VOICES = [['Male', ''], ['Male 2', '+Andy'], ['Female', '+f3'], ['Female 2', '+Annie']];
function checkLangVoice() {
  if (!book || !voices.length) return;
  if (!esVoice() && !voices.some(v => v.lang.toLowerCase().startsWith(lang))) {
    status(`This device has no ${LANGS[lang] || lang} voice, so another voice will read it. See Voice for tips.`);
  }
}
function speak(text, tk, offs = [0], first = pos.i, last = pos.i, vol = 1) {
  const ev = esVoice();
  if (ev) return esSpeak(text, tk, offs, first, last, vol, ev);
  if (!synth) { status('This browser has no built-in voices.'); return pause(); }
  const u = new SpeechSynthesisUtterance(text);
  const v = voice();
  if (v) { u.voice = v; u.lang = v.lang; }
  u.rate = set.speed;
  u.volume = vol;
  // follow along sentence by sentence while the paragraph is read
  u.onboundary = e => {
    if (tk !== token) return;
    let k = 0; while (k + 1 < offs.length && offs[k + 1] <= e.charIndex) k++;
    if (first + k !== pos.i) { pos.i = first + k; highlight(); }
  };
  u.onend = () => {
    if (tk !== token || !playing) return;
    pos.i = last;
    if (sleep && !sleep.chapter && sleep.left <= 0) { playing = false; step(1, true); return finishSleep(); }
    step(1, true);
  };
  u.onerror = e => { if (tk === token && playing && !/interrupted|canceled/.test(e.error)) { status('The voice stopped (' + e.error + '). Press play to try again.'); pause(); } };
  // iPhone needs the first speak() straight from the tap; after a cancel, give it a moment
  if (synth.speaking || synth.pending) { synth.cancel(); setTimeout(() => { if (tk === token) synth.speak(u); }, 60); }
  else synth.speak(u);
}

/* ---------- eSpeak engine: makes a WAV per paragraph in a worker and plays it ---------- */
const esAudio = new Audio(); esAudio.setAttribute('playsinline', '');
let esW = null, esN = 0, esPre = null, esLoaded = false;
const esCb = new Map();
function esWorker() {
  if (esW) return esW;
  esW = new Worker('es-worker.js', { type: 'module' });
  esW.onmessage = ({ data }) => { if (data.ready) return; const cb = esCb.get(data.id); esCb.delete(data.id); cb?.(data); };
  esW.onerror = () => { for (const cb of esCb.values()) cb({ error: "eSpeak couldn't start in this browser." }); esCb.clear(); esW = null; };
  return esW;
}
function esMake(text, v, vol) {
  const key = [text, v, set.speed, vol].join('|');
  if (esPre?.key === key) return esPre.p;
  const id = ++esN;
  const p = new Promise((res, rej) => {
    esCb.set(id, d => d.error ? rej(new Error(d.error)) : (esLoaded = true, res(new Blob([d.wav], { type: 'audio/wav' }))));
    esWorker().postMessage({ id, text, voice: v, wpm: Math.round(170 * set.speed), amp: Math.round(100 * vol) });
  });
  esPre = { key, p };
  return p;
}
// iPhone only lets audio start from a tap: play a moment of silence during the tap, later paragraphs may then follow.
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
function esUnlock() { if (esAudio.src && !esAudio.paused) return; esAudio.src = SILENT; esAudio.play().catch(() => {}); }
function nextPos(c, i) {
  if (i + 1 < book.chapters[c].sents.length) return { c, i: i + 1 };
  return c + 1 < book.chapters.length ? { c: c + 1, i: 0 } : null;
}
function esSpeak(text, tk, offs, first, last, vol, v) {
  const slow = setTimeout(() => { if (tk === token && !esLoaded) status('Loading eSpeak voices (about 9 MB, first time only)…'); }, 600);
  esMake(text, v, vol).then(blob => {
    clearTimeout(slow);
    if (tk !== token || !playing) return;
    if (/eSpeak voices/.test($('status').textContent)) status('');
    if (esAudio.src.startsWith('blob:')) URL.revokeObjectURL(esAudio.src);
    esAudio.src = URL.createObjectURL(blob);
    esAudio.playbackRate = 1;
    esAudio.ontimeupdate = () => {
      if (tk !== token || !esAudio.duration) return;
      const ch = text.length * esAudio.currentTime / esAudio.duration;
      let k = 0; while (k + 1 < offs.length && offs[k + 1] <= ch) k++;
      if (first + k !== pos.i) { pos.i = first + k; highlight(); }
    };
    esAudio.onended = () => {
      if (tk !== token || !playing) return;
      pos.i = last;
      if (sleep && !sleep.chapter && sleep.left <= 0) { playing = false; step(1, true); return finishSleep(); }
      step(1, true);
    };
    esAudio.play().catch(e => { if (tk === token) { status('Tap play to continue (' + e.message + ').'); pause(); } });
    // make the next paragraph while this one plays, so there is no gap
    const n = nextPos(pos.c, last);
    if (n && !(n.c !== pos.c && sleep?.chapter)) { const vv = fadeLevel(); esMake(paraFrom(n.c, n.i, vv).text, v, vv).catch(() => {}); }
  }).catch(e => { clearTimeout(slow); if (tk === token) { status('eSpeak: ' + e.message); pause(); } });
}

/* ---------- UI ---------- */
function status(t) { $('status').textContent = t; }
function updatePill() {
  $('voicePill').textContent = esVoice() ? 'eSpeak' : (voice()?.name || 'Voice').split(/[(-]/)[0].trim();
}
$('speed').innerHTML = SPEEDS.map(s => `<option value="${s}">${s}×</option>`).join('');
$('speed').value = String(set.speed);
$('speed').onchange = e => {
  set.speed = +e.target.value; saveSet();
  if (book) { renderRail(); highlight(false); document.querySelectorAll('#chaps button')[pos.c]?.classList.add('on'); }
  if (am) audio.playbackRate = set.speed;
  else if (playing) go(pos.c, pos.i);
};
function openSheet() { fillVoices(); $('sheet').classList.add('open'); }
function closeSheet() { closeAllSheets(); }
$('voiceBtn').onclick = $('voicePill').onclick = openSheet;
$('doneBtn').onclick = closeSheet;
$('sheet').onclick = e => { if (e.target === $('sheet')) closeSheet(); };
$('sysVoice').onchange = () => { set.voices[lang] = esVoice() ? $('sysVoice').value : voice()?.voiceURI || ''; saveSet(); updatePill(); if (playing) go(pos.c, pos.i); };
$('bookLang').onchange = e => {
  lang = e.target.value; if (book) store.set('lang:' + bookKey, lang);
  fillVoices(); status(''); checkLangVoice();
  if (playing) go(pos.c, pos.i);
};
$('testBtn').onclick = () => {
  pause();
  const sample = lang === 'lt' ? 'Labas. Štai kaip skambės jūsų knyga.' : 'Hello. This is how I will sound reading your book.';
  if (esVoice()) { esUnlock(); const tk = token; esMake(sample, esVoice(), 1).then(b => { if (tk !== token) return; esAudio.src = URL.createObjectURL(b); esAudio.onended = esAudio.ontimeupdate = null; esAudio.play().catch(() => {}); }).catch(e => status(e.message)); return; }
  if (!synth) return;
  const u = new SpeechSynthesisUtterance(sample);
  const v = voice(); if (v) { u.voice = v; u.lang = v.lang; } u.rate = set.speed;
  synth.cancel(); synth.speak(u);
};

$('play').onclick = () => playing ? pause() : play();
$('back').onclick = () => book && step(-1);
$('fwd').onclick = () => book && step(1);
$('prevCh').onclick = () => book && chapter(-1);
$('nextCh').onclick = () => book && chapter(1);
$('chaps').onclick = e => { const b = e.target.closest('button'); if (b) { go(+b.dataset.c, 0); document.body.classList.remove('rail-open'); } };
$('text').onclick = e => {
  const s = e.target.closest('.s'); if (!s) return;
  if (am && audSeek(pos.c, +s.dataset.i)) { if (!playing) play(); return; }
  if (am) exitAudio();
  go(pos.c, +s.dataset.i); if (!playing) play();
};
$('bar').onclick = e => {
  const r = $('bar').getBoundingClientRect(), f = (e.clientX - r.left) / r.width, ch = book.chapters[pos.c];
  let acc = 0, k = 0; while (k < ch.sents.length - 1 && acc + ch.sents[k].t.length < f * ch.chars) acc += ch.sents[k++].t.length;
  go(pos.c, k);
};
$('chapBtn').onclick = () => document.body.classList.toggle('rail-open');
$('page').onclick = e => { if (!e.target.closest('.s')) document.body.classList.remove('rail-open'); };
$('pickBtn').onclick = $('libPick').onclick = () => $('file').click();
$('openBtn').onclick = async () => { const n = await renderLibrary(); if (n) openSheetEl('libSheet'); else $('file').click(); };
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
if ('serviceWorker' in navigator && location.protocol === 'https:' && location.hostname.endsWith('github.io')) navigator.serviceWorker.register('sw.js').catch(() => {});
/* ---------- library: books kept on this device, so the last one reopens ---------- */
let dbP = null;
const db = () => dbP ||= new Promise((res, rej) => {
  const r = indexedDB.open('book-listener', 2);
  r.onupgradeneeded = () => {
    const d = r.result;
    if (!d.objectStoreNames.contains('books')) d.createObjectStore('books', { keyPath: 'key' });
    if (!d.objectStoreNames.contains('audio')) d.createObjectStore('audio', { keyPath: 'id' });
  };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const tx = async (mode, fn, name = 'books') => { const d = await db(); return new Promise((res, rej) => { const t = d.transaction(name, mode); const q = fn(t.objectStore(name)); t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error); }); };
const libAll = () => tx('readonly', st => st.getAll()).then(a => (a || []).sort((x, y) => y.at - x.at));
async function saveToLibrary(file) {
  navigator.storage?.persist?.().catch(() => {});
  await tx('readwrite', st => st.put({ key: bookKey, name: file.name, type: file.type, blob: file, title: book.title, chapters: book.chapters.length, at: Date.now() }));
  const all = await libAll();
  for (const old of all.slice(8)) { await tx('readwrite', st => st.delete(old.key)); await dropAudio(old.key); }
}
const ago = t => { const d = Math.round((Date.now() - t) / 864e5); return d < 1 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago'; };
async function renderLibrary() {
  let all = [];
  try { all = await libAll(); } catch {}
  const row = r => { const p = store.get(r.key, null); return `<div class="lib-row"><button class="lib-open" data-k="${esc(r.key)}"><b>${esc(r.title || r.name)}</b><small>${p ? `Chapter ${p.c + 1}${r.chapters ? ' of ' + r.chapters : ''} · ` : ''}${ago(r.at)}</small></button><button class="lib-del" data-k="${esc(r.key)}" aria-label="Remove ${esc(r.title || r.name)} from this device"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`; };
  const html = all.map(row).join('');
  $('libList').innerHTML = html; $('recent').innerHTML = all.length ? '<h3>Continue listening</h3>' + html : '';
  return all.length;
}
async function openFromLibrary(key) {
  const r = await tx('readonly', st => st.get(key));
  if (r) await openFile(new File([r.blob], r.name, { type: r.type }));
}
for (const id of ['libList', 'recent']) $(id).onclick = async e => {
  const o = e.target.closest('.lib-open'), d = e.target.closest('.lib-del');
  if (o) openFromLibrary(o.dataset.k);
  if (d) { await tx('readwrite', st => st.delete(d.dataset.k)); await dropAudio(d.dataset.k); if (store.get('last') === d.dataset.k) store.set('last', null); renderLibrary(); }
};

/* ---------- sheets ---------- */
function openSheetEl(id) { $(id).classList.add('open'); }
function closeAllSheets() { document.querySelectorAll('.sheet.open').forEach(x => x.classList.remove('open')); updatePill(); }
document.querySelectorAll('.sheet').forEach(x => x.addEventListener('click', e => { if (e.target === x || e.target.closest('.close-sheet')) closeAllSheets(); }));

/* ---------- sleep timer: counts down while playing, fades the last 30 seconds ---------- */
const FADE = 30000;
let sleep = null, lastTick = Date.now();
function fadeLevel() {
  if (!sleep) return 1;
  if (sleep.chapter) { const left = book.chapters[pos.c].sents.length - pos.i; return left <= 5 ? Math.max(0.2, left / 6) : 1; }
  return sleep.left <= FADE ? Math.max(0.15, sleep.left / FADE) : 1;
}
function setSleep(v) {
  sleep = v === 'off' ? null : v === 'chapter' ? { chapter: true } : { left: v * 60000 };
  updateSleep(); closeAllSheets();
  status(sleep ? (sleep.chapter ? 'Sleep timer: stops at the end of this chapter.' : `Sleep timer: ${fmtMin(v)}.`) : '');
}
function finishSleep() {
  pause(); sleep = null; updateSleep();
  status('Sleep timer finished. Your place is saved.');
}
function updateSleep() {
  const b = $('sleepBtn');
  b.classList.toggle('on', !!sleep);
  const L = Math.max(0, sleep?.left || 0), h = Math.floor(L / 3600000), mm = Math.floor(L / 60000) % 60, ss = String(Math.floor(L / 1000) % 60).padStart(2, '0');
  const t = !sleep ? '' : sleep.chapter ? 'Ch. end' : h ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
  $('sleepTxt').textContent = t;
  document.querySelectorAll('#sleepOpts button').forEach(x => x.classList.toggle('on', sleep ? (sleep.chapter ? x.dataset.v === 'chapter' : false) : x.dataset.v === 'off'));
}
setInterval(() => {
  const now = Date.now(), dt = now - lastTick; lastTick = now;
  if (!sleep || sleep.chapter || !playing || am) return;
  const before = sleep.left;
  sleep.left -= dt;
  updateSleep();
  if (before > FADE && sleep.left <= FADE) go(pos.c, pos.i, false);   // restart this sentence in fade mode
  if (sleep.left <= -10000) finishSleep();                            // safety: never run on past the timer
}, 1000);
$('sleepBtn').onclick = () => { updateSleep(); openSheetEl('sleepSheet'); showWheel(); };
// scroll wheel: 5 minutes to 3 hours in 5-minute steps
const MINS = Array.from({ length: 36 }, (_, k) => (k + 1) * 5);
const fmtMin = m => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ' ' + (m % 60) + ' min' : ''}`;
const wheel = $('wheel');
wheel.innerHTML = MINS.map(m => `<div>${fmtMin(m)}</div>`).join('');
const wheelIdx = () => Math.max(0, Math.min(MINS.length - 1, Math.round(wheel.scrollTop / 44)));
const markWheel = () => { const k = wheelIdx(); wheel.querySelectorAll('div').forEach((d, j) => d.classList.toggle('sel', j === k)); };
wheel.addEventListener('scroll', () => requestAnimationFrame(markWheel), { passive: true });
wheel.onclick = e => { const d = e.target.closest('div'); if (d) wheel.scrollTo({ top: [...wheel.children].indexOf(d) * 44, behavior: 'smooth' }); };
wheel.onkeydown = e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); wheel.scrollTo({ top: (wheelIdx() + (e.key === 'ArrowDown' ? 1 : -1)) * 44, behavior: 'smooth' }); } };
function showWheel() {
  const m = sleep && !sleep.chapter ? Math.ceil(sleep.left / 300000) * 5 : store.get('sleepMin', 30);
  wheel.scrollTop = (Math.max(1, Math.min(36, m / 5)) - 1) * 44; markWheel();
}
$('sleepOpts').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.v === 'wheel') { const m = MINS[wheelIdx()]; store.set('sleepMin', m); setSleep(m); }
  else setSleep(b.dataset.v);
};

/* ---------- start: reopen the last book where you left off ---------- */
(async () => {
  renderLibrary();
  const last = store.get('last', null);
  if (!last) return;
  $('dropMsg').textContent = 'Opening your last book…';
  try { await openFromLibrary(last); } catch { $('dropMsg').textContent = 'Your book never leaves this device. Works offline after the first visit.'; }
})();
/* ---------- lock-screen listening ----------
   iPhone pauses built-in voices when a web app leaves the screen, but keeps real audio playing.
   An iPhone Shortcut ("Make Spoken Audio from Text") turns the chapter into an audio file with
   any voice on the phone, Premium voices included; the reader then plays that file. */
const audio = $('chapAudio');
let am = null;
function textFrom(c, i) {
  const ss = book.chapters[c].sents.slice(i), offs = [];
  let text = '';
  ss.forEach((x, k) => { offs.push(text.length); text += x.t + (ss[k + 1] && ss[k + 1].p !== x.p ? '\n\n' : ' '); });
  return { text: text.trim(), offs, total: text.length || 1 };
}
// Chapter audio is kept on this device per book, so a whole book made once plays chapter after chapter.
const SEP = '\n\n';
const audId = (key, c) => key + '|' + c;
const audRange = key => IDBKeyRange.bound(key + '|', key + '|￿');
// A record holds one file that covers n chapters from its start chapter (n is 1 when the shortcut made one file per chapter).
const audStart = r => +r.id.split('|').pop();
const audAll = () => tx('readonly', st => st.getAll(audRange(bookKey)), 'audio').then(a => a || []).catch(() => []);
const getAud = async (key, c) => (await audAll()).find(r => c >= audStart(r) && c < audStart(r) + (r.n || 1)) || null;
const dropAudio = key => tx('readwrite', st => st.delete(audRange(key)), 'audio').catch(() => {});
async function audioChapters() { const out = []; for (const r of await audAll()) for (let k = 0; k < (r.n || 1); k++) out.push(audStart(r) + k); return [...new Set(out)]; }
async function showAudioState() {
  const have = await audioChapters(), n = book ? book.chapters.length : 0;
  const ready = have.filter(c => c >= pos.c).length;
  $('audState').textContent = !book ? '' : have.length
    ? `Audio ready for ${have.length} of ${n} chapters${ready ? ` (${ready} from here on)` : ''}.` : 'No audio made for this book yet.';
  const saved = have.includes(pos.c), waiting = store.get('amWait', false);
  const m = $('lockMain');
  m.textContent = waiting ? 'Add the audio the shortcut made' : saved ? '▶ Play with the screen locked' : 'Make audio of the book';
  m.onclick = waiting ? () => $('audFile').click() : saved ? () => playChapterAudio(pos.c, pos.i) : () => runShortcut(true);
  $('mkAudio').textContent = saved ? 'Remake from here' : 'Only this chapter';
  $('mkAudio').onclick = saved ? () => runShortcut(true) : () => runShortcut(false);
  const scReady = !!store.get('scOk', false);
  $('howto').open = !scReady; $('howto').hidden = false;
  if (SHORTCUT_URL) { $('scGet').hidden = false; $('scLink').href = SHORTCUT_URL; $('scSteps').hidden = true; }
}
// iCloud link to the ready-made shortcut. Empty until one is shared; then the sheet offers a one-tap install.
const SHORTCUT_URL = '';
// Coming back from Shortcuts: show the sheet with the one button that adds the new audio.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && book && store.get('amWait', false)) { showAudioState(); openSheetEl('lockSheet'); $('lockMsg').textContent = 'Welcome back. Tap the button and choose the newest file.'; }
});
async function runShortcut(whole) {
  if (!book) return;
  const last = whole ? book.chapters.length - 1 : pos.c;
  const parts = [];
  for (let c = pos.c; c <= last; c++) parts.push(textFrom(c, c === pos.c ? pos.i : 0).text || '.');
  store.set('amFrom', { key: bookKey, c: pos.c, i: pos.i, n: parts.length });
  try { await navigator.clipboard.writeText(parts.join(SEP)); }
  catch { $('lockMsg').textContent = "Couldn't copy the text. Try again."; return; }
  store.set('amWait', true);
  $('lockMsg').textContent = whole && parts.length > 1 ? `Making ${parts.length} chapters. A long book takes a while: keep Shortcuts open, then come back here.` : 'Making the chapter. Come back here when Shortcuts is done.';
  location.href = 'shortcuts://run-shortcut?name=' + encodeURIComponent('Book Listener') + '&input=clipboard';
}
$('playAudio').onclick = () => $('audFile').click();
$('audFile').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length || !book) return;
  // The shortcut names the files 1, 2, 3…: sort by that number.
  const num = f => { const m = f.name.match(/(\d+)(?!.*\d)/); return m ? +m[1] : 0; };
  files.sort((a, b) => num(a) - num(b) || a.lastModified - b.lastModified);
  const from = store.get('amFrom', null), ok = from && from.key === bookKey;
  const c0 = ok ? from.c : pos.c, i0 = ok ? from.i : pos.i;
  $('lockMsg').textContent = 'Saving audio on this device…';
  // One file for several chapters (the shortcut read everything in one go): it covers them all.
  const span = files.length === 1 && ok && from.n > 1 ? from.n : 1;
  const end = Math.min(book.chapters.length, c0 + Math.max(files.length, span));
  for (const r of await audAll()) { const a = audStart(r), b = a + (r.n || 1); if (a < end && b > c0) await tx('readwrite', st => st.delete(r.id), 'audio').catch(() => {}); }
  for (let k = 0; k < files.length && c0 + k < book.chapters.length; k++) {
    try { await tx('readwrite', st => st.put({ id: audId(bookKey, c0 + k), i: k ? 0 : i0, n: Math.min(span, book.chapters.length - c0), blob: files[k] }), 'audio'); }
    catch { $('lockMsg').textContent = 'Not enough space to keep all the audio. Playing what fits.'; break; }
  }
  navigator.storage?.persist?.().catch(() => {});
  store.set('amWait', false); store.set('scOk', true); $('lockMsg').textContent = '';
  playChapterAudio(c0, i0);
};
async function playChapterAudio(c, i) {
  const r = await getAud(bookKey, c);
  if (!r) return false;
  startAudio(r, c, i || 0);
  return true;
}
function startAudio(r, c, i) {
  halt();
  const start = audStart(r), n = r.n || 1, marks = [];   // marks: where each sentence starts in the file's text
  let total = 0;
  for (let cc = start; cc < start + n && cc < book.chapters.length; cc++) {
    const t = textFrom(cc, cc === start ? r.i || 0 : 0), i0 = cc === start ? r.i || 0 : 0;
    t.offs.forEach((o, k) => marks.push({ c: cc, i: i0 + k, o: total + o }));
    total += t.total + 2;
  }
  am = { start, n, marks, total: total || 1, cur: c };
  if (audio.src) URL.revokeObjectURL(audio.src);
  audio.src = URL.createObjectURL(r.blob);
  audio.playbackRate = set.speed;
  pos = { c, i: Math.max(i, c === start ? r.i || 0 : 0) }; renderChapter();
  const m = am.marks.find(x => x.c === pos.c && x.i >= pos.i);
  if (m && m.o > 0) audio.addEventListener('loadedmetadata', () => { audio.currentTime = m.o / am.total * audio.duration; }, { once: true });
  closeAllSheets();
  status('Playing chapter audio. You can lock the screen now.');
  play();
}
// Jump within the current file to a sentence; false when it isn't in this file. slack: only if already past it by that many seconds.
function audSeek(c, i, slack = 0) {
  if (!am || !audio.duration) return false;
  const m = am.marks.find(x => x.c === c && x.i >= i);
  if (!m) return false;
  const t = m.o / am.total * audio.duration;
  if (slack && audio.currentTime - t < slack) return false;
  audio.currentTime = t; return true;
}
function exitAudio() { if (!am) return; audio.pause(); am = null; status(''); }
audio.ontimeupdate = () => {
  if (!am || !audio.duration) return;
  const ch = am.total * audio.currentTime / audio.duration, ms = am.marks;
  let lo = 0, hi = ms.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ms[mid].o <= ch) lo = mid; else hi = mid - 1; }
  const m = ms[lo];
  if (m && m.c !== pos.c) {
    pos = { c: m.c, i: m.i }; renderChapter();
    if (sleep?.chapter && m.c !== am.cur) { am.cur = m.c; return finishSleep(); }
    am.cur = m.c;
  } else if (m && m.i !== pos.i) { pos.i = m.i; highlight(); }
  if (sleep && !sleep.chapter) {
    sleep.left -= Math.max(0, (audio.currentTime - (am.lastT ?? audio.currentTime))) / set.speed * 1000; updateSleep();
    if (sleep.left <= 0) { finishSleep(); }
  }
  am.lastT = audio.currentTime;
};
audio.onseeking = () => { if (am) am.lastT = null; };
audio.onended = async () => {
  if (!am) return;
  const next = am.start + am.n;
  if (sleep?.chapter) { am = null; playing = false; setPlayIcon(); sleep = null; updateSleep(); if (next < book.chapters.length) { pos = { c: next, i: 0 }; renderChapter(); } return; }
  if (next < book.chapters.length && await playChapterAudio(next, 0)) return;   // keeps going while locked
  am = null; playing = false; setPlayIcon();
  if (next < book.chapters.length) { pos = { c: next, i: 0 }; renderChapter(); }
  status(next < book.chapters.length ? 'No audio for the next chapter yet. Make it with the lock button.' : 'The end of the book.');
};
$('lockBtn').onclick = () => { showAudioState().catch(() => {}); openSheetEl('lockSheet'); };

fillVoices();
