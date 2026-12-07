// Turns an EPUB or PDF file into { title, lang, chapters: [{ title, paras: [string] }] }
const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,dd,dt,figcaption,td,th,div';
const clean = s => s.replace(/­/g, '').replace(/[ \t \r\n]+/g, ' ').trim();

export async function parseBook(file) {
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf.slice(0, 5));
  const isPdf = String.fromCharCode(...head) === '%PDF-' || /\.pdf$/i.test(file.name);
  const book = isPdf ? await parsePdf(buf) : await parseEpub(buf);
  book.title = book.title || file.name.replace(/\.(epub|pdf)$/i, '');
  book.chapters = book.chapters.filter(c => c.paras.length);
  if (!book.chapters.length) throw new Error(isPdf
    ? 'No text found in this PDF. It may be scanned images, which need OCR first.'
    : 'No readable text found in this EPUB.');
  return book;
}

/* ---------------- EPUB ---------------- */
function xml(str, type = 'application/xml') {
  const d = new DOMParser().parseFromString(str, type);
  if (d.querySelector('parsererror') && type !== 'text/html') return xml(str, 'text/html');
  return d;
}
const byLocal = (root, name) => [...root.getElementsByTagName('*')].filter(e => e.localName === name);
function resolve(base, href) {
  const u = new URL(href, 'http://x/' + base);
  return decodeURIComponent(u.pathname.slice(1));
}

async function parseEpub(buf) {
  const zip = await JSZip.loadAsync(buf);
  const read = p => { const f = zip.file(p); return f ? f.async('string') : null; };
  const cont = await read('META-INF/container.xml');
  if (!cont) throw new Error('This does not look like an EPUB file.');
  const opfPath = byLocal(xml(cont), 'rootfile')[0].getAttribute('full-path');
  const opf = xml(await read(opfPath));
  const opfDir = opfPath.includes('/') ? opfPath.replace(/[^/]*$/, '') : '';
  const title = clean(byLocal(opf, 'title')[0]?.textContent || '');
  const lang = clean(byLocal(opf, 'language')[0]?.textContent || '');
  const items = {};
  for (const it of byLocal(opf, 'item')) items[it.getAttribute('id')] = {
    href: resolve(opfDir, it.getAttribute('href')), type: it.getAttribute('media-type') || '', props: it.getAttribute('properties') || '' };
  const spineEl = byLocal(opf, 'spine')[0];
  const spine = byLocal(opf, 'itemref').filter(r => r.getAttribute('linear') !== 'no').map(r => items[r.getAttribute('idref')]).filter(Boolean);

  // table of contents: href (no fragment) -> title, first one wins
  const toc = {};
  const add = (base, href, t) => { if (!href || !t) return; const k = resolve(base, href.split('#')[0]); if (!(k in toc)) toc[k] = clean(t); };
  const nav = Object.values(items).find(i => i.props.split(/\s+/).includes('nav'));
  if (nav) {
    const s = await read(nav.href);
    if (s) {
      const d = xml(s), base = nav.href.replace(/[^/]*$/, '');
      const tocNav = byLocal(d, 'nav').find(n => /toc/.test(n.getAttribute('epub:type') || n.getAttribute('type') || n.getAttribute('role') || '')) || byLocal(d, 'nav')[0];
      if (tocNav) for (const a of byLocal(tocNav, 'a')) add(base, a.getAttribute('href'), a.textContent);
    }
  }
  const ncxId = spineEl?.getAttribute('toc');
  const ncx = items[ncxId] || Object.values(items).find(i => i.type.includes('ncx'));
  if (ncx && !Object.keys(toc).length) {
    const s = await read(ncx.href);
    if (s) {
      const d = xml(s), base = ncx.href.replace(/[^/]*$/, '');
      for (const np of byLocal(d, 'navPoint')) add(base, byLocal(np, 'content')[0]?.getAttribute('src'), byLocal(np, 'text')[0]?.textContent);
    }
  }

  const chapters = [];
  let n = 0;
  for (const it of spine) {
    if (!/html|xml/.test(it.type) && !/\.x?html?$/i.test(it.href)) continue;
    const s = await read(it.href);
    if (!s) continue;
    const d = xml(s, 'application/xhtml+xml');
    const body = d.body || byLocal(d, 'body')[0];
    if (!body) continue;
    for (const e of body.querySelectorAll('script,style,noscript,rt,rp')) e.remove();
    for (const a of body.querySelectorAll('a[epub\\:type=noteref], sup a')) a.remove();
    const all = [...body.querySelectorAll(BLOCKS)];
    const leaves = all.filter(e => !e.querySelector(BLOCKS));
    let paras = leaves.map(e => clean(e.textContent)).filter(Boolean);
    if (!paras.length) paras = body.textContent.split(/\n\s*\n/).map(clean).filter(Boolean);
    if (!paras.length) continue;
    n++;
    const h = body.querySelector('h1,h2,h3');
    const t = toc[it.href] || (h && clean(h.textContent)) || 'Section ' + n;
    // drop the heading line if it repeats the title, so it isn't read twice
    if (paras[0] && paras[0].length < 100 && t.toLowerCase().includes(paras[0].toLowerCase().replace(/[.:]$/, ''))) paras.shift();
    chapters.push({ title: t.slice(0, 120), head: true, paras: [t.replace(/[.!?:;,]*$/, '') + '.', ...paras] });
  }
  return { title, lang, chapters };
}

/* ---------------- PDF ---------------- */
let pdfjs;
async function loadPdfjs() {
  if (pdfjs) return pdfjs;
  pdfjs = await import('./lib/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./lib/pdf.worker.min.mjs', import.meta.url).href;
  return pdfjs;
}

async function parsePdf(buf) {
  const lib = await loadPdfjs();
  const task = lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false });
  const pdf = await task.promise;
  const meta = await pdf.getMetadata().catch(() => null);
  const title = clean(meta?.info?.Title || '');
  const lang = clean(meta?.info?.Language || '');

  // 1. lines per page, remembering each line's height on the page
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const lines = [];
    let cur = '', y0 = null, lastY = null;
    const push = () => { const t = cur.replace(/\s+/g, ' ').trim(); if (t) lines.push({ t, y: y0 }); cur = ''; y0 = null; };
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      const y = it.transform ? it.transform[5] : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 2 && cur.trim()) push();
      if (y0 === null && it.str.trim()) y0 = y;
      cur += it.str;
      if (it.hasEOL) push();
      if (y !== null) lastY = y;
    }
    push();
    pages.push(lines);
    page.cleanup();
  }

  // 2. drop running headers/footers and page numbers
  const key = l => l.replace(/\d+/g, '#').toLowerCase();
  const freq = {};
  for (const ls of pages) for (const k of new Set([...ls.slice(0, 2), ...ls.slice(-2)].map(l => key(l.t)))) freq[k] = (freq[k] || 0) + 1;
  const limit = Math.max(3, pages.length * 0.3);
  const pagesClean = pages.map(ls => ls.filter((l, i) => {
    if (/^[\divxlc\s.\-–—]+$/i.test(l.t) && l.t.length < 12) return false;
    const edge = i < 2 || i >= ls.length - 2;
    return !(edge && freq[key(l.t)] >= limit);
  }));
  // mark lines that follow a bigger vertical gap than usual: a new paragraph
  const gaps = [];
  for (const ls of pagesClean) for (let i = 1; i < ls.length; i++) if (ls[i].y != null && ls[i - 1].y != null) gaps.push(Math.abs(ls[i - 1].y - ls[i].y));
  gaps.sort((a, b) => a - b);
  const lineGap = gaps[Math.floor(gaps.length * 0.4)] || 14;
  for (const ls of pagesClean) ls.forEach((l, i) => { l.br = i === 0 || l.y == null || ls[i - 1].y == null || Math.abs(ls[i - 1].y - l.y) > lineGap * 1.45; });

  // 3. lines -> paragraphs
  const lens = pagesClean.flat().map(l => l.t.length).sort((a, b) => a - b);
  const typical = lens[Math.floor(lens.length * 0.8)] || 60;
  const toParas = ls => {
    const out = []; let cur = '', prevShort = false;
    for (const { t: l, br } of ls) {
      if (cur && (prevShort || (br && /[.!?:"”’)]$/.test(cur)))) { out.push(cur); cur = ''; }
      if (!cur) cur = l;
      else if (/[a-zà-ž]-$/i.test(cur)) cur = cur.slice(0, -1) + l;
      else cur += ' ' + l;
      prevShort = /[.!?:"”’)]$/.test(l) && l.length < typical * 0.75;
    }
    if (cur) out.push(cur);
    return out;
  };

  // 4. chapters from the outline, else blocks of pages
  let starts = [];
  const outline = await pdf.getOutline().catch(() => null);
  if (outline?.length) {
    let level = outline;
    if (outline.length < 3 && outline.some(o => o.items?.length >= 3)) level = outline.flatMap(o => [o, ...(o.items || [])]);
    for (const o of level) {
      try {
        let dest = o.dest;
        if (typeof dest === 'string') dest = await pdf.getDestination(dest);
        if (!Array.isArray(dest)) continue;
        const ref = dest[0];
        const idx = typeof ref === 'number' ? ref : await pdf.getPageIndex(ref);
        starts.push({ page: idx, title: clean(o.title) || 'Chapter' });
      } catch { /* skip broken entries */ }
    }
    starts.sort((a, b) => a.page - b.page);
    starts = starts.filter((s, i) => i === 0 || s.page > starts[i - 1].page);
    if (starts.length && starts[0].page > 0) starts.unshift({ page: 0, title: 'Opening pages' });
  }
  if (starts.length < 2) {
    const step = pages.length > 40 ? 10 : 5;
    starts = [];
    for (let p = 0; p < pages.length; p += step) starts.push({ page: p, title: `Pages ${p + 1}–${Math.min(p + step, pages.length)}` });
  }
  const chapters = starts.map((s, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].page : pages.length;
    const paras = toParas(pagesClean.slice(s.page, end).flat());
    const tt = clean(s.title);
    if (paras[0]?.startsWith(tt)) { paras[0] = paras[0].slice(tt.length).trim(); if (!paras[0]) paras.shift(); }
    const named = !/^Pages \d/.test(s.title);
    return { title: s.title.slice(0, 120), head: named, paras: named ? [s.title.replace(/[.!?:;,]*$/, '') + '.', ...paras] : paras };
  });
  await task.destroy();
  return { title, lang, chapters };
}

/* ---------------- sentences ---------------- */
const seg = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('en', { granularity: 'sentence' }) : null;
export function splitSentences(text, max = 280) {
  let parts = seg ? [...seg.segment(text)].map(s => s.segment.trim()) : text.match(/[^.!?]+[.!?]+["”’)]*\s*|[^.!?]+$/g)?.map(s => s.trim()) || [text];
  parts = parts.filter(Boolean);
  const out = [];
  for (const p of parts) {
    if (p.length <= max) { out.push(p); continue; }
    let cur = '';
    for (const w of p.split(/(?<=[,;:—–])\s+|\s+/)) {
      if ((cur + ' ' + w).length > max && cur) { out.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
    }
    if (cur) out.push(cur);
  }
  return out;
}
