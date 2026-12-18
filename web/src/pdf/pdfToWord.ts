/**
 * PDF → Word fedele. Pagine digitali: ricostruzione esatta (ExactLayout del motore Kotlin).
 * Pagine scansionate o con testo illeggibile: riconoscimento del testo (OCR) se disponibile,
 * altrimenti la pagina come immagine.
 */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { deflateSync, inflateSync, zipSync } from 'fflate';
import { extractPage, type PdfImage } from './extract';
import { fromK, toK, type JsGlyph, type JsWord } from '../engine-types';
import { padWords } from '../ocr-words';
import * as engine from '../engine/docverso-engine.mjs';
import { covered, dropFakeWords, fixOcrText, fixPageNumbers, fixRunningLines, fixSeries, isSideways, readingScore, reconcile, removeWatermark, rotate90, stampWatermark, vocabulary, watermarkImage, WatermarkFinder, type Watermark } from './clean';
import { drawLabels, findFigures, labelsFrom, missedText, textBlocks, tableCells, worthTranslating, type Figure, type Pen } from './figures';

/** Pixel RGBA (come ImageData). */
export interface Rgba { data: Uint8ClampedArray; width: number; height: number }

/** Pagina disegnata in pixel, da cui si ritagliano disegni, codici a barre e zone immagine. */
export interface Raster {
  width: number;
  height: number;
  crop(x: number, y: number, w: number, h: number): Rgba;
  /** Pixel 0xRRGGBB riga per riga (per l'OCR). */
  pixels(): Int32Array;
  release(): void;
}

/** Ciò che cambia fra browser e Node (canvas, codifica immagini). Le codifiche sono sincrone. */
export interface Platform {
  encodeImage(img: PdfImage): Promise<Uint8Array | null>;
  render(page: PDFPageProxy, scale: number): Promise<Raster>;
  png(img: Rgba): Uint8Array;
  jpeg(img: Rgba, quality: number): Uint8Array;
  /** Raster da pixel 0xRRGGBB (pagina raddrizzata). */
  fromPixels(width: number, height: number, px: Int32Array): Raster;
  /** Per scrivere sopra un'immagine (etichette tradotte delle figure). */
  pen(img: Rgba): Pen;
}

/**
 * Cancella i riquadri dati (pixel del ritaglio) dipingendoli con il colore più comune del loro bordo:
 * le lettere spariscono dal disegno (logo, fascia colorata) e restano solo come testo vero.
 */
export function eraseRects(img: Rgba, rects: number[][]) {
  const { data, width: w, height: h } = img;
  for (const [l0, t0, r0, b0] of rects) {
    const l = Math.max(0, Math.floor(l0)), t = Math.max(0, Math.floor(t0));
    const r = Math.min(w - 1, Math.ceil(r0)), b = Math.min(h - 1, Math.ceil(b0));
    if (r < l || b < t) continue;
    const counts = new Map<number, number>();
    const take = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return;
      const i = (y * w + x) * 4;
      const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    };
    for (let x = l - 2; x <= r + 2; x++) { take(x, t - 2); take(x, b + 2); }
    for (let y = t - 2; y <= b + 2; y++) { take(l - 2, y); take(r + 2, y); }
    let best = -1, n = -1;
    for (const [k, c] of counts) if (c > n) { best = k; n = c; }
    if (best < 0) continue;
    const cr = ((best >> 10) & 31) * 8 + 4, cg = ((best >> 5) & 31) * 8 + 4, cb = (best & 31) * 8 + 4;
    for (let y = t; y <= b; y++) for (let x = l; x <= r; x++) {
      const i = (y * w + x) * 4; data[i] = cr; data[i + 1] = cg; data[i + 2] = cb; data[i + 3] = 255;
    }
  }
}

/** Riconoscimento del testo di una pagina disegnata: parole in pixel con il numero di riga. */
/** [block] = un solo blocco di testo (celle impilate, ritagli), non una pagina da analizzare. */
export type Ocr = (page: Raster, block?: boolean) => Promise<JsWord[] | null>;

export interface Progress { (done: number, total: number, message: string): void }

/** Traduttore di elenchi di frasi (Bergamot o altro). */
export type TranslateBatch = (texts: string[], onProgress?: (done: number, total: number) => void) => Promise<string[]>;

export interface PdfToWordOptions {
  platform: Platform;
  OPS: Record<string, number>;
  ocr?: Ocr;
  translate?: TranslateBatch;
  title?: string;
  progress?: Progress;
  maxPages?: number;
  /** Pagine da riconoscere insieme (una per ogni lavoratore dell'OCR). */
  ocrWorkers?: number;
  /** Ricostruzione delle pagine scansionate: esatta (predefinita) o a flusso. */
  scanMode?: 'exact' | 'flow';
}

/** Risoluzione dei ritagli: 3 = circa 216 dpi, abbastanza nitidi per i codici a barre. */
const CROP_SCALE = 3;
const OCR_SCALE = 300 / 72;

export async function pdfToWord(pdf: PDFDocumentProxy, opt: PdfToWordOptions): Promise<Uint8Array> {
  const total = Math.min(pdf.numPages, opt.maxPages ?? 600);
  const P = opt.platform;
  const builder = new engine.WordBuilder();
  const tell = (n: number, m: string) => opt.progress?.(n, total * 2, m);

  // --- Primo giro: quali pagine sono scansioni, filigrana comune, lettura del testo
  const scans: number[] = [];
  const layers = new Map<number, JsGlyph[]>();
  const digital = new Map<number, Awaited<ReturnType<typeof extractPage>>>();
  for (let n = 1; n <= total; n++) {
    tell((n - 1) / 2, `Pagina ${n} di ${total}: lettura`);
    const page = await pdf.getPage(n);
    const ex = await extractPage(page, opt.OPS, { encodeImage: P.encodeImage });
    if (ex.visibleChars < 3 || engine.looksGarbled(ex.page as any, ex.missing)) {
      scans.push(n);
      if (ex.hidden.filter(g => g.ch.trim()).length >= 20) layers.set(n, ex.hidden);
    } else digital.set(n, ex);
    page.cleanup();
  }
  const draw = async (n: number) => {
    const page = await pdf.getPage(n);
    const r = await P.render(page, OCR_SCALE);
    page.cleanup();
    return r;
  };
  let wm: Watermark | null = null;
  const exact = opt.scanMode !== 'flow' && !!opt.ocr;
  if (exact && scans.length >= 4) {
    tell(total / 2, 'Ricerca della filigrana');
    const finder = new WatermarkFinder();
    const k = Math.min(8, scans.length);
    for (let i = 0; i < k; i++) { const r = await draw(scans[Math.floor((i + 0.5) * scans.length / k)]); finder.add(r.width, r.height, r.pixels()); r.release(); }
    wm = finder.find();
  }
  const read = new Map<number, ScanRead>();
  if (exact) {
    let done = 0;
    const queue = [...scans];
    // Più pagine insieme, quante ne regge il riconoscimento del testo
    const worker = async () => {
      for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
        const r = await draw(n);
        read.set(n, await readScan(r, P, opt.ocr!, wm, layers.get(n)));
        r.release();
        done++;
        tell(total / 2 + done / scans.length * total, `Riconoscimento del testo: ${done} di ${scans.length} pagine`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(opt.ocrWorkers ?? 1, scans.length) }, worker));
    // Le due letture a confronto (OCR e testo già presente nel PDF), con le parole di tutto il documento
    const vocab = vocabulary([...read.values()].flatMap(r => [r.words, r.layer]));
    for (const r of read.values()) {
      if (r.layer) {
        const clear = (x: JsWord) => covered(wm, x) < 0.08;
        r.words = mergeWords(reconcile(r.words, r.layer, vocab, clear), r.layer.filter(x => clear(x) || (vocab.get(x.text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()) ?? 0) > 3));
        r.layer = undefined;
      }
      r.words = fixSeries(fixOcrText(dropFakeWords(r.words, r.height)));
    }
    fixRunningLines([...read.values()]);
    fixPageNumbers([...read].sort((a, b) => a[0] - b[0]).map(([page, r]) => Object.assign(r, { page })));
  }
  // Un solo carattere per tutto il documento, dalle larghezze delle parole
  const sample = [...read.values()].flatMap(r => r.words).filter(w => (w.confidence ?? 0) > 80).slice(0, 6000);
  const font = engine.guessFont(sample.map(w => w.text), new Float64Array(sample.map(w => w.r - w.l)));
  const serif = /times|cambria/i.test(font);

  // --- Secondo giro: pagine Word
  const figures: PendingFigure[] = [];
  for (let n = 1; n <= total; n++) {
    tell(total * 1.5 + (n - 1) / 2, `Pagina ${n} di ${total}: impaginazione`);
    const ex = digital.get(n);
    if (ex) {
      digital.delete(n);
      const page = await pdf.getPage(n);
      const raster = await P.render(page, CROP_SCALE);
      const s = raster.width / ex.page.w;
      const box = (l: number, t: number, r: number, b: number) => {
        const x = Math.max(0, Math.floor(l * s)), y = Math.max(0, Math.floor(t * s));
        const w = Math.min(raster.width - x, Math.ceil((r - l) * s)), h = Math.min(raster.height - y, Math.ceil((b - t) * s));
        return w < 1 || h < 1 ? null : { x, y, w, h };
      };
      builder.addExactPage(ex.page as any, (l, t, r, b) => {
        const c = box(l, t, r, b);
        return c ? toK(P.png(raster.crop(c.x, c.y, c.w, c.h))) : null;
      }, (l, t, r, b, erase) => {
        const c = box(l, t, r, b);
        if (!c) return null;
        const img = raster.crop(c.x, c.y, c.w, c.h);
        eraseRects(img, erase.map((e: ArrayLike<number>) => [e[0] * s - c.x, e[1] * s - c.y, e[2] * s - c.x, e[3] * s - c.y]));
        return toK(P.png(img));
      });
      raster.release();
      page.cleanup();
      continue;
    }
    const raster = await draw(n);
    const done = read.get(n);
    if (done?.words.length) addReadPage(builder, raster, done, P, wm, font, figures, !!opt.translate);
    else {
      const layer = layers.has(n) ? layerWords(layers.get(n)!, raster, OCR_SCALE) : null;
      await addScanPage(builder, raster, P, exact ? undefined : opt.ocr, opt.scanMode, exact ? null : layer);
    }
    raster.release();
  }
  if (wm) {
    const img = watermarkImage(wm);
    const turned = { width: img.height, height: img.width, data: turnRgba(img) };
    builder.setWatermark(toK(P.png(img)), toK(P.png(turned)));
  }
  if (opt.translate) {
    const labels = [...new Set(figures.flatMap(f => f.fig.labels.map(l => l.text)).filter(worthTranslating))];
    await translateBuilder(builder, opt.translate, (d, t) => opt.progress?.(total * 2, total * 2, `Traduzione: ${d} di ${t} frasi`), labels, (map) => {
      for (const f of figures) {
        const img: Rgba = { width: f.width, height: f.height, data: new Uint8ClampedArray(inflateSync(f.packed).buffer as ArrayBuffer) };
        f.bytes = P.jpeg(finish(drawLabels(img, f.fig, f.pageW, s => map.get(s) ?? s, P.pen, serif), f, wm), 0.93);
        f.packed = new Uint8Array();
      }
    });
  } else builder.fitPages();
  opt.progress?.(total * 2, total * 2, 'Scrittura del file Word');
  return zipParts(builder.build(opt.title ?? 'Documento'), figures);
}

/** Figura ritagliata: nel Word c'è un segnaposto, sostituito alla fine dall'immagine con le scritte tradotte. */
interface PendingFigure { mark: string; pageW: number; fig: Figure; /** Ritaglio compresso (le figure sono quasi tutte bianche: in memoria peserebbero 20 MB l'una). */ packed: Uint8Array; width: number; height: number; bytes: Uint8Array; stamp: boolean }

/** Pagina scansionata letta: parole nella pagina raddrizzata ([turn] = girata di 90°, [angle] = inclinazione tolta). */
interface ScanRead { words: JsWord[]; /** Testo già presente nel PDF, se concorda con l'OCR. */ layer?: JsWord[]; figures?: Figure[]; width: number; height: number; turn: 0 | 1 | -1; angle: number; /** Zone da cancellare (testatine di una pagina girata, rimesse in alto e in basso). */ erase?: { l: number; t: number; r: number; b: number }[] }

/** Pixel pronti per la lettura: senza filigrana, girati e raddrizzati. */
function preparePixels(raster: Raster, wm: Watermark | null, turn: 0 | 1 | -1, angle: number) {
  let px = raster.pixels(), w = raster.width, h = raster.height;
  if (wm && wm.width === w && wm.height === h) px = removeWatermark(px, wm);
  if (turn) { px = rotate90(w, h, px, turn === 1); [w, h] = [h, w]; }
  if (angle) px = engine.rotatePixels(w, h, px, -angle) as Int32Array;
  return { px, w, h };
}

async function readScan(raster: Raster, P: Platform, ocr: Ocr, wm: Watermark | null, hidden?: JsGlyph[]): Promise<ScanRead> {
  let { px, w, h } = preparePixels(raster, wm, 0, 0);
  const look: Look = async (a, aw, ah, block) => { const r = P.fromPixels(aw, ah, a); const ws = (await ocr(r, block)) ?? []; r.release(); return ws; };
  /** Pagina di traverso, se girata si legge con un punteggio di almeno [least]. */
  const sideways = async (least: number): Promise<ScanRead | null> => {
    // Di traverso: si prova nei due versi e si tiene quello che si legge
    const a = rotate90(w, h, px, true), b = rotate90(w, h, px, false);
    const wa = await look(a, h, w), wb = await look(b, h, w);
    const cw = readingScore(wa) >= readingScore(wb);
    const ws = cw ? wa : wb;
    if (readingScore(ws) > least) {
      // Testatina e piè di pagina non sono girati: si leggono dritti e si rimettono in cima e in fondo alla pagina orizzontale
      const strip = (await look(px, w, h)).filter(x => (x.b < h * 0.08 || x.t > h * 0.92) && (x.confidence ?? 0) > 60 && x.r - x.l > (x.b - x.t) * 0.4);
      const erase = strip.map(x => cw ? { l: h - x.b - 4, r: h - x.t + 4, t: x.l - 4, b: x.r + 4 } : { l: x.t - 4, r: x.b + 4, t: w - x.r - 4, b: w - x.l + 4 });
      const hit = (x: JsWord) => x.r < h * 0.07 || x.l > h * 0.93 || erase.some(z => (x.l + x.r) / 2 > z.l && (x.l + x.r) / 2 < z.r && (x.t + x.b) / 2 > z.t && (x.t + x.b) / 2 < z.b);
      const rows = new Map<number, JsWord[]>();
      for (const x of strip) { const a = rows.get(x.line); if (a) a.push(x); else rows.set(x.line, [x]); }
      const moved: JsWord[] = [];
      let line = 9500000;
      for (const row of rows.values()) {
        line++;
        const l = Math.min(...row.map(x => x.l)), r = Math.max(...row.map(x => x.r)), top = row[0].t < h / 2;
        const dx = (l + r) / 2 / w * h - (l + r) / 2, dy = (y: number) => top ? y * w / h - y : w - (h - y) * w / h - y;
        const d = dy((row[0].t + row[0].b) / 2);
        for (const x of row) moved.push({ ...x, l: x.l + dx, r: x.r + dx, t: x.t + d, b: x.b + d, base: x.base != null ? x.base + d : x.base, line });
      }
      const turned = rotate90(w, h, px, cw);
      const table = await readCells(turned, h, w, dropFakeWords(ws.filter(x => !hit(x)), w), look);
      const seen = await readFigures(turned, h, w, table, look);
      return { ...seen, words: [...seen.words, ...moved], width: h, height: w, turn: cw ? 1 : -1, angle: 0, erase };
    }
    return null;
  };
  if (isSideways(w, h, px)) { const r = await sideways(60); if (r) return r; }
  let angle = engine.skewAngle(w, h, px);
  const layer = hidden ? layerWords(hidden, raster, OCR_SCALE) : null;
  if (layer && Math.abs(angle) < 0.3) angle = 0; // le posizioni del testo già presente sono su questa immagine
  if (angle !== 0) px = engine.rotatePixels(w, h, px, -angle) as Int32Array;
  let first = await look(px, w, h);
  // Lettura senza senso (poche parole vere): forse la pagina è di traverso ma con poco testo, e dal profilo non si capisce
  const letters = first.reduce((n, x) => n + x.text.replace(/[^\p{L}]/gu, '').length, 0);
  if (first.length > 15 && readingScore(first) < letters * 0.4) { const r = await sideways(Math.max(60, readingScore(first) * 1.5)); if (r) return r; }
  if (Math.abs(angle) >= 0.3) {
    // L'inclinazione può venire da un disegno con linee oblique: si tiene la versione che si legge meglio
    const straight = preparePixels(raster, wm, 0, 0).px, plain = await look(straight, w, h);
    if (readingScore(plain) >= readingScore(first)) { first = plain; px = straight; angle = 0; }
  }
  let words = dropFakeWords(first, h);
  words = await readCells(px, w, h, words, look);
  const seen = await readFigures(px, w, h, words, look);
  words = seen.words;
  // Il testo già presente nel PDF serve solo se è buono: se le due letture non concordano si scarta
  let good: JsWord[] | undefined;
  if (layer && angle === 0) { if (!words.length) words = layer; else if (agreement(words, layer) > 0.8) good = layer; if ((globalThis as any).DOCVERSO_DEBUG) console.error('\nACCORDO', agreement(words, layer).toFixed(2), layer.filter(x => /^(all|rights?|of|the)$/i.test(x.text)).slice(-3).map(x => `${x.text} ${x.l},${x.t}-${x.r},${x.b}`).join('; ')); }
  return { words, figures: seen.figures, layer: good, width: w, height: h, turn: 0, angle };
}

type Look = (a: Int32Array, aw: number, ah: number, block?: boolean) => Promise<JsWord[]>;

/**
 * Tabelle: leggendo la pagina intera le righe di colonne vicine, che non sono alla stessa altezza, si mescolano.
 * Le celle si mettono una sotto l'altra in un'immagine sola e si rileggono: ogni cella resta per conto suo.
 */
async function readCells(px: Int32Array, w: number, h: number, words: JsWord[], look: Look): Promise<JsWord[]> {
  const cells = tableCells(w, h, px, words);
  if (cells.length < 4) return words;
  const pad = 22, gap = 26;
  const W = Math.max(...cells.map(c => c.r - c.l)) + 2 * pad;
  const tops: number[] = [];
  // Di ogni cella solo la parte scritta
  const ink = cells.map(c => {
    let l = c.r, t = c.b, r = c.l, b = c.t;
    for (let y = c.t; y < c.b; y++) for (let x = c.l; x < c.r; x++) { const p = px[y * w + x]; if ((p & 255) + (p >> 8 & 255) + (p >> 16 & 255) < 450 && c.has(x, y) && !c.edge(x, y)) { if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > b) b = y; } }
    return { l, t, r, b };
  });
  let H = gap;
  for (const i of ink) { tops.push(H); H += Math.max(0, i.b - i.t) + gap; }
  if (H > 30000) return words;
  const a = new Int32Array(W * H).fill(0xffffff);
  cells.forEach((c, k) => { const i = ink[k]; for (let y = i.t; y <= i.b; y++) for (let x = i.l; x <= i.r; x++) if (c.has(x, y) && !c.edge(x, y)) a[(tops[k] + y - i.t) * W + pad + x - i.l] = px[y * w + x]; });
  if ((globalThis as any).DOCVERSO_CELLE) (globalThis as any).DOCVERSO_CELLE(a, W, H);
  const got = (await look(a, W, H, true)).filter(q => (q.confidence ?? 0) >= 35);
  const worth = (ws: JsWord[]) => ws.reduce((s, q) => s + Math.max(0, (q.confidence ?? 80) - 30) * q.text.length, 0);
  const inCell = (c: { l: number; t: number; r: number; b: number; has(x: number, y: number): boolean }, q: JsWord) => { const x = Math.round((q.l + q.r) / 2), y = Math.round((q.t + q.b) / 2); return x >= c.l && x < c.r && y >= c.t && y < c.b && c.has(x, y); };
  let rest = words;
  const out: JsWord[] = [];
  cells.forEach((c, k) => {
    const i = ink[k], end = tops[k] + i.b - i.t;
    const mine = got.filter(q => { const y = (q.t + q.b) / 2; return y > tops[k] - gap / 2 && y < end + gap / 2; })
      .map(q => ({ ...q, l: q.l - pad + i.l, r: q.r - pad + i.l, t: q.t - tops[k] + i.t, b: q.b - tops[k] + i.t, base: q.base != null ? q.base - tops[k] + i.t : null }));
    const old = rest.filter(q => inCell(c, q));
    const pick = worth(mine) >= worth(old) * 0.9 ? mine : old;
    rest = rest.filter(q => !old.includes(q));
    // Una "pagina" di righe per ogni cella, numerate dall'alto
    const lines = [...new Set(pick.map(q => q.line))];
    for (const q of pick) out.push({ ...q, line: 8000000 + k * 100 + Math.min(99, lines.indexOf(q.line)) });
  });
  return [...rest, ...out];
}

/**
 * Figure e formule della pagina. Le scritte dentro le figure si rileggono da sole, senza il disegno intorno, e
 * diventano le etichette; le altre scritte saltate dalla prima lettura si aggiungono al testo.
 */
async function readFigures(px: Int32Array, w: number, h: number, words: JsWord[], look: Look): Promise<{ words: JsWord[]; figures: Figure[] }> {
  const figures = findFigures(w, h, px, words);
  const inFig = (x: JsWord) => figures.some(f => (x.l + x.r) / 2 > f.l && (x.l + x.r) / 2 < f.r && (x.t + x.b) / 2 > f.t && (x.t + x.b) / 2 < f.b);
  const text = words.filter(x => !inFig(x));
  const hs = words.map(x => x.b - x.t).sort((a, b) => a - b), medH = hs[hs.length >> 1] || h / 110;
  const notFigures = new Set<Figure>();
  for (const f of figures) {
    if (f.kind !== 'figure') continue;
    const blocks = textBlocks(w, h, px, f, medH);
    const k = 2, pad = 24, gap = 40;
    const rows = blocks.flatMap((b, i) => b.rows.map((r, j) => ({ r, i, j })));
    if (!rows.length) continue;
    const W = Math.ceil(Math.max(...rows.map(q => q.r.zone.r - q.r.zone.l))) * k + 2 * pad;
    const tops: number[] = [];
    let H = gap;
    for (const q of rows) { tops.push(H); H += (q.r.zone.b - q.r.zone.t) * k + gap; }
    if (H > 30000) continue;
    const a = new Int32Array(W * H).fill(0xffffff);
    rows.forEach((q, n) => {
      const z = q.r.zone;
      for (const i of q.r.ink) {
        const x = i % w - z.l, y = ((i / w) | 0) - z.t;
        // La lettera e il suo bordo sfumato
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const c = px[Math.min(h - 1, Math.max(0, y + dy + z.t)) * w + Math.min(w - 1, Math.max(0, x + dx + z.l))];
          const X = pad + (x + dx) * k, Y = tops[n] + (y + dy) * k;
          if (X < 0 || Y < 0) continue;
          for (let v = 0; v < k; v++) for (let u = 0; u < k; u++) a[(Y + v) * W + X + u] = c;
        }
      }
    });
    if ((globalThis as any).DOCVERSO_CELLE) (globalThis as any).DOCVERSO_CELLE(a, W, H);
    const got = (await look(a, W, H, true)).filter(q => (q.confidence ?? 0) >= 30 || q.text.length > 2).sort((p, q) => p.l - q.l);
    {
      // Solo lettere, niente disegno: era testo saltato dalla prima lettura, torna testo
      let dark = 0, ink = 0;
      for (let y = Math.max(0, Math.floor(f.t)); y < Math.min(h, f.b); y++) for (let x = Math.max(0, Math.floor(f.l)); x < Math.min(w, f.r); x++) { const p = px[y * w + x]; if ((p & 255) + (p >> 8 & 255) + (p >> 16 & 255) < 450) dark++; }
      for (const q of rows) ink += q.r.ink.length;
      if (ink > dark * (f.cell ? 0.75 : 0.85)) {
        notFigures.add(f);
        for (const g of got) {
          const cy = (g.t + g.b) / 2, n = rows.findIndex((q, i) => cy > tops[i] - gap / 2 && cy < tops[i] + (q.r.zone.b - q.r.zone.t) * k + gap / 2);
          if (n < 0) continue;
          const z = rows[n].r.zone, X = (v: number) => (v - pad) / k + z.l, Y = (v: number) => (v - tops[n]) / k + z.t;
          text.push({ ...g, l: X(g.l), r: X(g.r), t: Y(g.t), b: Y(g.b), base: g.base != null ? Y(g.base) : null, confidence: Math.max(60, g.confidence ?? 0), line: 9800000 + figures.indexOf(f) * 1000 + n });
        }
        continue;
      }
    }
    const read = rows.map((q, n) => fixOcrText(got.filter(g => { const cy = (g.t + g.b) / 2; return cy > tops[n] - gap / 2 && cy < tops[n] + (q.r.zone.b - q.r.zone.t) * k + gap / 2; }).map(g => ({ ...g, line: n }))).map(g => g.text).join(' '));
    f.labels = blocks.flatMap((b, i) => labelsFrom(b, rows.map((q, n) => (q.i === i ? read[n] : null)).filter((t): t is string => t !== null)));
    if ((globalThis as any).DOCVERSO_DEBUG) console.error('\nETICHETTE', f.labels.map(l => `${l.text} {${Math.round(l.size)} ${l.bold ? 'G' : ''}${l.center ? '' : 'S'}}`).join(' | '), '| aste', blocks.map(b => b.stem.toFixed(3)).join(' '));
  }
  const kept = figures.filter(f => !notFigures.has(f));
  // Scritte saltate fuori dalle figure (la figura si copre di bianco)
  const paper = px.slice();
  for (const f of kept) for (let y = Math.max(0, Math.floor(f.t)); y < Math.min(h, f.b); y++) paper.fill(0xffffff, y * w + Math.max(0, Math.floor(f.l)), y * w + Math.min(w, Math.ceil(f.r)));
  return { words: [...text, ...await readMissed(paper, w, h, text, look)], figures: kept };
}

/** Le scritte saltate (nelle figure, nelle celle) si rileggono da sole: ritagli uno sotto l'altro, ingranditi. */
async function readMissed(px: Int32Array, w: number, h: number, words: JsWord[], look: Look): Promise<JsWord[]> {
  const zones = missedText(w, h, px, words);
  if (!zones.length) return [];
  const k = 2, pad = 24, gap = 36;
  const box = zones.map(z => { const l = Math.max(0, Math.floor(z.l)), t = Math.max(0, Math.floor(z.t)); return { l, t, w: Math.min(w, Math.ceil(z.r)) - l, h: Math.min(h, Math.ceil(z.b)) - t }; });
  const W = Math.max(...box.map(b => b.w)) * k + 2 * pad;
  const tops: number[] = [];
  let H = gap;
  for (const b of box) { tops.push(H); H += b.h * k + gap; }
  if (H > 30000) return [];
  const a = new Int32Array(W * H).fill(0xffffff);
  box.forEach((b, i) => { for (let y = 0; y < b.h * k; y++) for (let x = 0; x < b.w * k; x++) a[(tops[i] + y) * W + pad + x] = px[(b.t + (y >> 1)) * w + b.l + (x >> 1)]; });
  const out: JsWord[] = [];
  for (const q of await look(a, W, H, true)) {
    if ((q.confidence ?? 0) < 60) continue;
    const cy = (q.t + q.b) / 2, i = box.findIndex((b, n) => cy > tops[n] - gap / 2 && cy < tops[n] + b.h * k + gap / 2);
    if (i < 0) continue;
    const y = (v: number) => (v - tops[i]) / k + box[i].t, x = (v: number) => (v - pad) / k + box[i].l;
    const m = { ...q, l: x(q.l), r: x(q.r), t: y(q.t), b: y(q.b), base: q.base != null ? y(q.base) : null, line: 9700000 + i * 100 + q.line % 100 };
    if (!words.some(o => !((o.confidence ?? 90) < 55 && o.text.length < 4) && Math.min(o.r, m.r) - Math.max(o.l, m.l) > 0.4 * (m.r - m.l) && Math.min(o.b, m.b) - Math.max(o.t, m.t) > 0.4 * (m.b - m.t))) out.push(m);
  }
  return out;
}

/** Quota delle parole dello strato di testo che l'OCR ha letto uguali nello stesso punto. */
function agreement(ocr: JsWord[], layer: JsWord[]): number {
  const long = layer.filter(w => w.text.length >= 4);
  if (long.length < 10) return 1;
  const same = long.filter(w => ocr.some(o => o.text === w.text && o.l < w.r && o.r > w.l && o.t < w.b && o.b > w.t));
  return same.length / long.length;
}

function addReadPage(builder: engine.WordBuilder, raster: Raster, read: ScanRead, P: Platform, wm: Watermark | null, font: string, figures: PendingFigure[], translated: boolean) {
  const { px, w, h } = preparePixels(raster, wm, read.turn, read.angle);
  for (const z of read.erase ?? []) for (let y = Math.max(0, Math.floor(z.t)); y < Math.min(h, z.b); y++) px.fill(0xffffff, y * w + Math.max(0, Math.floor(z.l)), y * w + Math.min(w, Math.ceil(z.r)));
  const figs = read.figures ?? [];
  const clean = P.fromPixels(w, h, px);
  const inFig = (x: JsWord) => figs.some(f => (x.l + x.r) / 2 > f.l && (x.l + x.r) / 2 < f.r && (x.t + x.b) / 2 > f.t && (x.t + x.b) / 2 < f.b);
  const pics = figs.map(f => {
    const z = { ...f, l: Math.round(f.l), t: Math.round(f.t), r: Math.round(f.r), b: Math.round(f.b) };
    const img = clean.crop(z.l, z.t, z.r - z.l, z.b - z.t);
    const p: PendingFigure = { pageW: w, mark: `DOCVERSO-FIGURA-${figures.length}`, fig: z, packed: translated ? deflateSync(new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength), { level: 1 }) : new Uint8Array(), width: img.width, height: img.height, bytes: new Uint8Array(), stamp: !!wm && !read.turn && !read.angle && wm.width === w && wm.height === h };
    if (!translated) p.bytes = P.jpeg(finish(img, p, wm), 0.93);
    figures.push(p);
    return { jpeg: toK(new TextEncoder().encode(p.mark)), l: z.l, t: z.t, r: z.r, b: z.b, behind: false };
  });
  // Nella ricostruzione della pagina le zone delle figure sono carta bianca
  const paper = px.slice();
  for (const f of figs) for (let y = Math.max(0, Math.floor(f.t)); y < Math.min(h, f.b); y++) paper.fill(0xffffff, y * w + Math.max(0, Math.floor(f.l)), y * w + Math.min(w, Math.ceil(f.r)));
  const crop = (l: number, t: number, cw: number, ch: number) => toK(P.jpeg(clean.crop(l, t, cw, ch), 0.9));
  builder.addScanExactPage(read.words.filter(x => !inFig(x)) as any, w, h, paper, pics as any, font, crop);
  clean.release();
}

/** Ultimo passaggio di una figura: la filigrana torna sopra, allineata a quella della pagina. */
function finish(img: Rgba, f: PendingFigure, wm: Watermark | null): Rgba {
  if (f.stamp && wm) stampWatermark(img, f.fig.l, f.fig.t, wm);
  return img;
}

/** Immagine girata di 90° in senso orario. */
function turnRgba(img: Rgba): Uint8ClampedArray {
  const { width: w, height: h, data } = img, out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, j = (x * h + (h - 1 - y)) * 4; out[j] = data[i]; out[j + 1] = data[i + 1]; out[j + 2] = data[i + 2]; out[j + 3] = data[i + 3]; }
  return out;
}

/**
 * Pagina da immagine (scansione o foto). Raddrizzata, poi riconoscimento del testo e ricostruzione:
 * "exact" = come un PDF digitale (tabelle dalle linee, testo in posizione); "flow" = impaginazione a flusso
 * di TradScan (più adatta alle foto storte o curve). Senza OCR o senza testo: la pagina come immagine.
 */
export async function addScanPage(builder: engine.WordBuilder, raster: Raster, platform: Platform, ocr?: Ocr, mode: 'exact' | 'flow' = 'exact', given?: JsWord[] | null) {
  let r = raster;
  let px = raster.pixels();
  // Con il testo già riconosciuto nel PDF la pagina non si raddrizza: le posizioni delle sue parole sono su
  // questa immagine. L'OCR di DocVerso legge di solito meglio; dal testo del PDF si prendono le parole che
  // l'OCR ha saltato (trattini degli elenchi, parole corte, numeri)
  if (given?.length) {
    const mine = ocr ? await ocr(r) : null;
    const words = mine?.length ? mergeWords(mine, given) : given;
    const crop = (l: number, t: number, w: number, h: number) => toK(platform.jpeg(r.crop(l, t, w, h), 0.88));
    if (mode === 'exact') builder.addScanExactPage(words as any, r.width, r.height, px, [], fontOf(words), crop);
    else builder.addOcrPage(padWords(words) as any, r.width, r.height, px, crop);
    return;
  }
  if (ocr && mode === 'exact') {
    const angle = engine.skewAngle(r.width, r.height, px);
    // Ruotando dell’angolo opposto la pagina si raddrizza
    if (angle !== 0) { px = engine.rotatePixels(r.width, r.height, px, -angle); r = platform.fromPixels(r.width, r.height, px); }
  }
  const words = ocr ? await ocr(r) : null;
  if (words && words.length > 0) {
    const crop = (l: number, t: number, w: number, h: number) => toK(platform.jpeg(r.crop(l, t, w, h), 0.88));
    if (mode === 'exact') builder.addScanExactPage(words as any, r.width, r.height, px, [], fontOf(words), crop);
    else builder.addOcrPage(padWords(words) as any, r.width, r.height, px, crop);
  } else {
    builder.addImagePage(toK(platform.jpeg(r.crop(0, 0, r.width, r.height), 0.85)), r.width, r.height, 1);
  }
  if (r !== raster) r.release();
}

const fontOf = (ws: JsWord[]) => engine.guessFont(ws.map(w => w.text), new Float64Array(ws.map(w => w.r - w.l)));

/** Traduce tutto il documento in una volta. [labels] = scritte delle figure, consegnate tradotte a [onLabels]. */
export async function translateBuilder(builder: engine.WordBuilder, translate: TranslateBatch, progress?: (done: number, total: number) => void, labels: string[] = [], onLabels?: (map: Map<string, string>) => void) {
  const req = builder.translationRequests();
  const all = [...new Set([...req, ...labels])];
  if (all.length === 0) { onLabels?.(new Map()); return; }
  const out = await translate(all, progress);
  const map = new Map(all.map((s, i) => [s, out[i] || s]));
  req.forEach(s => { const t = map.get(s); if (t) builder.setTranslation(s, t); });
  builder.applyTranslation();
  onLabels?.(map);
}

export function zipParts(parts: engine.DocPart[], figures: PendingFigure[] = []): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const byMark = new Map(figures.map(f => [f.mark, f.bytes]));
  for (const p of parts) {
    const d = fromK(p.data);
    files[p.name] = (d.length < 40 && byMark.get(new TextDecoder().decode(d))) || d;
  }
  return zipSync(files, { level: 6 });
}

/**
 * Parole dallo strato di testo invisibile, in pixel dell'immagine ridisegnata ([scale] pixel per punto).
 * Il riquadro di ogni parola si stringe sull'inchiostro vero (altezza delle lettere, per dimensione e grassetto).
 */
export function layerWords(hidden: JsGlyph[], raster: Raster, scale: number): JsWord[] {
  const gs = hidden.filter(g => g.size > 1).sort((a, b) => a.base - b.base || a.x - b.x);
  // Righe: stessa linea di base
  const rows: JsGlyph[][] = [];
  for (const g of gs) {
    const row = rows.find(r => Math.abs(r[0].base - g.base) < 0.3 * Math.min(r[0].size, g.size));
    if (row) row.push(g); else rows.push([g]);
  }
  rows.sort((a, b) => a[0].base - b[0].base);
  const W = raster.width, H = raster.height;
  const px = raster.pixels();
  const dark = (x: number, y: number) => { const c = px[y * W + x]; return ((c >> 16 & 255) * 3 + (c >> 8 & 255) * 6 + (c & 255)) / 10 < 150; };
  const out: JsWord[] = [];
  rows.forEach((row, line) => {
    row.sort((a, b) => a.x - b.x);
    let cur: JsGlyph[] = [];
    const flush = () => {
      const vis = cur.filter(g => g.ch.trim());
      cur = [];
      if (!vis.length) return;
      const size = Math.max(...vis.map(g => g.size));
      const base = vis.map(g => g.base).sort((a, b) => a - b)[vis.length >> 1];
      let l = Math.max(0, Math.floor(vis[0].x * scale)), r = Math.min(W - 1, Math.ceil((vis[vis.length - 1].x + vis[vis.length - 1].w) * scale));
      let t = Math.max(0, Math.floor((base - size * 0.85) * scale)), b = Math.min(H - 1, Math.ceil((base + size * 0.3) * scale));
      // Inchiostro dentro il riquadro: righe e colonne con pixel scuri
      let it = -1, ib = -1, il = -1, ir = -1;
      for (let y = t; y <= b; y++) for (let x = l; x <= r; x++) if (dark(x, y)) {
        if (it < 0) it = y; ib = y; if (il < 0 || x < il) il = x; if (x > ir) ir = x;
      }
      if (it >= 0 && ib - it >= 2) { t = it; b = ib; l = il; r = ir; }
      out.push({ text: vis.map(g => g.ch).join(''), l, t, r: r + 1, b: b + 1, line, base: base * scale, confidence: 95 } as JsWord);
    };
    for (const g of row) {
      const prev = cur[cur.length - 1];
      if (!g.ch.trim()) { flush(); continue; }
      if (prev && g.x - (prev.x + prev.w) > 0.15 * g.size) flush();
      cur.push(g);
    }
    flush();
  });
  return out;
}

/** Parole dell'OCR più quelle del testo del PDF che non si sovrappongono a nessuna parola dell'OCR. */
function mergeWords(ocr: JsWord[], layer: JsWord[]): JsWord[] {
  const out = [...ocr];
  const lineOf = (w: JsWord) => {
    // Riga dell'OCR alla stessa altezza (per mettere la parola aggiunta sulla riga giusta)
    const cy = (w.t + w.b) / 2;
    const near = ocr.filter(o => cy > o.t && cy < o.b).sort((a, b) => Math.abs((a.t + a.b) / 2 - cy) - Math.abs((b.t + b.b) / 2 - cy))[0];
    return near ? near.line : -1;
  };
  let extraLine = Math.max(0, ...ocr.map(o => o.line)) + 1;
  const med = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1] ?? 0;
  const tall = med(ocr.map(o => o.b - o.t));
  for (const w of layer) {
    if (!/[\p{L}\p{N}]/u.test(w.text)) continue;
    // Scritte enormi che l'OCR non ha visto: un disegno scambiato per lettere da chi ha creato il PDF
    if (tall && w.b - w.t > tall * 1.7) continue;
    const ix = (o: JsWord) => Math.max(0, Math.min(o.r, w.r) - Math.max(o.l, w.l)) * Math.max(0, Math.min(o.b, w.b) - Math.max(o.t, w.t));
    const area = Math.max(1, (w.r - w.l) * (w.b - w.t));
    if (ocr.some(o => ix(o) > 0.15 * area)) continue;
    const line = lineOf(w);
    out.push({ ...w, line: line >= 0 ? line : extraLine++, confidence: 80 } as JsWord);
  }
  return out;
}