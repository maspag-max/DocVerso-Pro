/**
 * Pulizia delle pagine scansionate prima del riconoscimento del testo:
 * - filigrana ("CONSULTAZIONE", "BOZZA"…): il segno chiaro uguale su tutte le pagine si toglie dai pixel
 *   (il testo sotto torna leggibile) e si rimette nel Word, dietro al testo;
 * - pagine ruotate di 90° (tabelle larghe messe di traverso): si riconoscono dalla direzione delle righe;
 * - testatine e piè di pagina: la stessa riga letta su molte pagine si corregge con la lettura più frequente.
 */
import type { JsWord } from '../engine-types';

const lum = (c: number) => (77 * (c >> 16 & 255) + 150 * (c >> 8 & 255) + 29 * (c & 255)) >> 8;

// ------------------------------------------------------------------ filigrana

export interface Watermark {
  width: number; height: number;
  /** Quanta filigrana c'è in ogni pixel: 0 = niente, 255 = piena. */
  mask: Uint8Array;
  /** Come la filigrana cambia il nero ([lo]) e il bianco ([hi]). */
  lo: number; hi: number;
}

/** Raccoglie le pagine campione e trova la filigrana comune. */
export class WatermarkFinder {
  private max: Uint8Array | null = null;
  private min: Uint8Array | null = null;
  private w = 0; private h = 0; private n = 0;

  add(width: number, height: number, px: Int32Array) {
    if (!this.max) { this.w = width; this.h = height; this.max = new Uint8Array(px.length); this.min = new Uint8Array(px.length).fill(255); }
    if (width !== this.w || height !== this.h) return;
    const max = this.max!, min = this.min!;
    for (let i = 0; i < px.length; i++) { const v = lum(px[i]); if (v > max[i]) max[i] = v; if (v < min[i]) min[i] = v; }
    this.n++;
  }

  /** La filigrana, oppure null se le pagine non ne hanno una. Servono almeno quattro pagine della stessa misura. */
  find(): Watermark | null {
    if (!this.max || !this.min || this.n < 4) return null;
    const { max, min, w, h } = this;
    const hist = new Uint32Array(256);
    for (let i = 0; i < max.length; i++) hist[max[i]]++;
    // Carta: il livello più comune fra quelli chiari; filigrana: un secondo livello netto, più scuro della carta
    let paper = 255; for (let v = 200; v < 256; v++) if (hist[v] > hist[paper]) paper = v;
    let hi = -1;
    for (let v = 120; v <= paper - 8; v++) if (hi < 0 || hist[v] > hist[hi]) hi = v;
    if (hi < 0) return null;
    let around = 0, all = 0;
    for (let v = 100; v <= paper - 6; v++) { all += hist[v]; if (Math.abs(v - hi) <= 3) around += hist[v]; }
    const share = around / max.length;
    if (share < 0.004 || share > 0.45 || around < all * 0.5) return null;
    // Solo zone larghe: i bordi sfumati delle scritte uguali su ogni pagina (testatine) non sono filigrana
    const core = new Uint8Array(w * h);
    const r = Math.max(2, Math.round(w / 700));
    const run = new Int32Array(w);
    for (let y = 0; y < h; y++) {
      let k = 0;
      for (let x = 0; x < w; x++) {
        const on = Math.abs(max[y * w + x] - hi) <= 6;
        k = on ? k + 1 : 0;
        run[x] = on ? run[x] + 1 : 0;
        if (k >= r && run[x] >= r) core[y * w + x] = 1;
      }
    }
    const mask = new Uint8Array(w * h);
    let kept = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (max[i] >= paper - 1) continue;
      let near = false;
      for (let dy = 0; dy <= 2 * r && !near; dy += r) for (let dx = -r; dx <= 2 * r && !near; dx += r) {
        const xx = x + dx, yy = y + dy; if (xx >= 0 && xx < w && yy < h && core[yy * w + xx]) near = true;
      }
      if (!near) continue;
      mask[i] = Math.max(0, Math.min(255, Math.round((paper - max[i]) / (paper - hi) * 255)));
      kept++;
    }
    if (kept < w * h * 0.004) return null;
    // Nero sotto la filigrana: il valore più scuro trovato dove la filigrana è piena
    const dark = new Uint32Array(256); let tot = 0;
    for (let i = 0; i < mask.length; i++) if (mask[i] > 240) { dark[min[i]]++; tot++; }
    let lo = 0, acc = 0;
    for (; lo < 255; lo++) { acc += dark[lo]; if (acc > Math.max(30, tot * 0.002)) break; }
    return { width: w, height: h, mask, lo: Math.min(lo, hi - 60), hi };
  }
}

/** Pagina senza filigrana: ogni pixel torna al colore che aveva sotto. */
export function removeWatermark(px: Int32Array, wm: Watermark): Int32Array {
  const out = new Int32Array(px.length);
  const a = 1 - (wm.hi - wm.lo) / 255;
  for (let i = 0; i < px.length; i++) {
    const m = wm.mask[i];
    if (!m) { out[i] = px[i]; continue; }
    const t = m / 255, d = 1 - a * t, o = wm.lo * t, c = px[i];
    const f = (v: number) => { const q = (v - o) / d; return q < 0 ? 0 : q > 255 ? 255 : Math.round(q); };
    out[i] = (f(c >> 16 & 255) << 16) | (f(c >> 8 & 255) << 8) | f(c & 255);
  }
  return out;
}

/** Rimette la filigrana sopra un ritaglio (figura), perché combaci con quella della pagina. */
export function stampWatermark(img: { data: Uint8ClampedArray; width: number; height: number }, l: number, t: number, wm: Watermark) {
  const a = 1 - (wm.hi - wm.lo) / 255;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const X = x + l, Y = y + t;
    if (X < 0 || Y < 0 || X >= wm.width || Y >= wm.height) continue;
    const m = wm.mask[Y * wm.width + X]; if (!m) continue;
    const k = m / 255, i = (y * img.width + x) * 4;
    for (let c = 0; c < 3; c++) img.data[i + c] = img.data[i + c] * (1 - a * k) + wm.lo * k;
  }
}

/** Filigrana come immagine (RGBA, fondo trasparente), ridotta: va una volta sola nella testatina del Word. */
export function watermarkImage(wm: Watermark, step = 2): { data: Uint8ClampedArray; width: number; height: number } {
  const w = Math.floor(wm.width / step), h = Math.floor(wm.height / step);
  const data = new Uint8ClampedArray(w * h * 4);
  const a = 1 - (wm.hi - wm.lo) / 255, g = a > 0 ? Math.min(255, wm.lo / a) : 200;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = g; data[i + 3] = wm.mask[y * step * wm.width + x * step] * a;
  }
  return { data, width: w, height: h };
}

// ------------------------------------------------------------------ pagine ruotate

/** Vero se le righe di testo corrono in verticale (pagina girata di 90°). */
export function isSideways(w: number, h: number, px: Int32Array): boolean {
  const s = Math.max(1, Math.round(w / 800)), gw = Math.floor(w / s), gh = Math.floor(h / s);
  const row = new Float64Array(gh), col = new Float64Array(gw);
  let n = 0;
  const dark = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (lum(px[y * s * w + x * s]) < 140) dark[y * gw + x] = 1;
  // Le linee lunghe (tabelle) non contano: solo il testo
  const L = Math.round(gw / 14);
  const skip = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) { let a = 0; for (let x = 0; x <= gw; x++) if (x === gw || !dark[y * gw + x]) { if (x - a >= L) for (let k = a; k < x; k++) skip[y * gw + k] = 1; a = x + 1; } }
  for (let x = 0; x < gw; x++) { let a = 0; for (let y = 0; y <= gh; y++) if (y === gh || !dark[y * gw + x]) { if (y - a >= L) for (let k = a; k < y; k++) skip[k * gw + x] = 1; a = y + 1; } }
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (dark[y * gw + x] && !skip[y * gw + x]) { row[y]++; col[x]++; n++; }
  if (n < 1500) return false;
  // Fra una riga e l'altra c'è carta bianca: il profilo lungo la direzione giusta sale e scende molto di più
  const wave = (p: Float64Array) => { let d = 0, e = 0; for (let i = 2; i < p.length; i++) { const q = p[i] - p[i - 2]; d += q * q; e += p[i] * p[i]; } return e ? d / e : 0; };
  return wave(col) > wave(row) * 1.6;
}

/** Pagina girata di 90°: [cw] = in senso orario. */
export function rotate90(w: number, h: number, px: Int32Array, cw: boolean): Int32Array {
  const out = new Int32Array(px.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = cw ? h - 1 - y : y, Y = cw ? x : w - 1 - x;
    out[Y * h + X] = px[y * w + x];
  }
  return out;
}

/** Quanto è credibile una lettura: lettere riconosciute con sicurezza. */
export const readingScore = (ws: JsWord[]) => ws.reduce((s, w) => s + (((w.confidence ?? 0) > 70 && /^[\p{L}]{3,}[.,;:)]?$/u.test(w.text)) ? w.text.length : 0), 0);

// ------------------------------------------------------------------ testatine e piè di pagina uguali

function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const n = a.length, m = b.length;
  if (!n || !m || Math.abs(n - m) > Math.max(n, m) * 0.4) return 0;
  let prev = Array.from({ length: m + 1 }, (_, i) => i);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[m] / Math.max(n, m);
}

export interface PageWords { words: JsWord[]; width: number; height: number }

/**
 * La riga in cima o in fondo alla pagina è quasi sempre la stessa: se su una pagina è letta male ("© [150 2025")
 * si usa la lettura più frequente. I numeri di pagina restano quelli di ogni pagina.
 */
export function fixRunningLines(pages: (PageWords | null)[]) {
  interface Ln { text: string; ws: JsWord[]; x: number; y: number; conf: number; page: PageWords }
  const found: Ln[] = [];
  for (const p of pages) {
    if (!p) continue;
    const band = p.words.filter(w => w.b < p.height * 0.075 || w.t > p.height * 0.925);
    const rows: JsWord[][] = [];
    for (const w of [...band].sort((a, b) => a.l - b.l)) {
      const row = rows.find(r => { const o = r[r.length - 1]; return Math.abs((o.t + o.b) / 2 - (w.t + w.b) / 2) < Math.max(o.b - o.t, w.b - w.t) * 0.6 && w.l - o.r < (w.b - w.t) * 3; });
      if (row) row.push(w); else rows.push([w]);
    }
    for (const ws of rows) {
      const text = ws.map(w => w.text).join(' ');
      if (text.length < 6 || !/\p{L}{2}/u.test(text)) continue;
      found.push({ text, ws, x: ws[0].l / p.width, y: ws[0].b / p.height, conf: ws.reduce((s, w) => s + (w.confidence ?? 80), 0) / ws.length, page: p });
    }
  }
  // "ISO 2025 – All rights reserved": il simbolo © quasi mai viene letto
  for (const f of found) if (/^(ISO|IEC|CEN|CENELEC|UNI|CEI)\b.{0,12}\d{4}.{0,4}All rights/.test(f.text)) { f.ws[0].text = '© ' + f.ws[0].text; f.ws[0].l -= (f.ws[0].b - f.ws[0].t) * 1.1; f.text = '© ' + f.text; }
  const used = new Set<Ln>();
  for (const a of found) {
    if (used.has(a)) continue;
    const group = found.filter(b => !used.has(b) && Math.abs(a.y - b.y) < 0.012 && similarity(a.text, b.text) >= 0.6);
    group.forEach(g => used.add(g));
    // Pezzi della stessa riga letti separatamente: una riga sola
    for (const g of group) for (const q of g.ws) q.line = g.ws[0].line;
    if (group.length < 3) continue;
    for (const g of group) for (const q of g.ws) q.confidence = Math.max(q.confidence ?? 0, 90);
    const score = new Map<string, number>();
    for (const g of group) score.set(g.text, (score.get(g.text) ?? 0) + g.conf);
    // Fra le letture frequenti la più lunga: spesso manca un pezzo in fondo o all'inizio
    const ranked = [...score].sort((p, q) => q[1] - p[1]);
    if ((globalThis as any).DOCVERSO_DEBUG) console.error('\nRIGHE UGUALI', ranked.map(r => `${r[0]}=${Math.round(r[1])}`).join(' | '));
    const best = ranked.filter(r => r[1] >= ranked[0][1] * 0.35).sort((p, q) => q[0].length - p[0].length)[0][0];
    const model = group.find(g => g.text === best)!;
    for (const g of group) if (g.text !== best) {
      const l = Math.min(...g.ws.map(w => w.l)), t = Math.min(...g.ws.map(w => w.t));
      const ml = Math.min(...model.ws.map(w => w.l)), mt = Math.min(...model.ws.map(w => w.t));
      const line = g.ws[0].line, gone = new Set(g.ws);
      // Manca l'inizio: si allinea a destra, altrimenti a sinistra
      const shift = best.endsWith(g.text) ? Math.max(...g.ws.map(w => w.r)) - Math.max(...model.ws.map(w => w.r)) : l - ml;
      g.page.words = g.page.words.filter(w => !gone.has(w));
      for (const w of model.ws) g.page.words.push({ ...w, l: w.l + shift, r: w.r + shift, t: w.t - mt + t, b: w.b - mt + t, base: w.base != null ? w.base - mt + t : null, line });
    }
  }
}

// ------------------------------------------------------------------ errori tipici dell'OCR

const DASH = /^[-—–‒_~=]{1,3}$/;

/** Sigle di norme lette male, trattini degli elenchi, barre al posto della "I". */
export function fixOcrText(ws: JsWord[]): JsWord[] {
  const out = ws.map(w => {
    let t = w.text
      .replace(/^([(\["“]?)(?:[1lI|\[]S[O0]|IS0|\[SO|1SO|\[150|I50|lSO)(?=$|[\/ ,.;:)-]|\d)/, '$1ISO')
      .replace(/^([(\["“]?)(?:[1l|\[]EC|1EC)(?=$|[\/ ,.;:)-])/, '$1IEC')
      .replace(/\]\.(?=\d)/g, 'J.').replace(/^\|\.(?=\d)/, 'I.')
      .replace(/^([1-9])\.([A-Z])\b/, '$1.$2');
    return t === w.text ? w : { ...w, text: t };
  });
  const byLine = new Map<number, JsWord[]>();
  for (const w of out) { const a = byLine.get(w.line); if (a) a.push(w); else byLine.set(w.line, [w]); }
  const drop = new Set<JsWord>();
  for (const row of byLine.values()) {
    row.sort((a, b) => a.l - b.l);
    // "Annex ]", "Figure [.2": la J letta come parentesi
    row.forEach((w, i) => { if (i && /^(Annex|Table|Figure|Formula|Clause|Allegato|Tabella|Figura)$/i.test(row[i - 1].text)) w.text = w.text.replace(/^[\[\]](?=$|\.\d|[,.;:)])/, 'J'); });
    // Trattino d'elenco letto in più pezzi ("-—", "-_"): uno solo
    if (row.length > 1 && DASH.test(row[0].text)) {
      let k = 1; while (k < row.length - 1 && DASH.test(row[k].text) && row[k].l - row[k - 1].r < (row[k].b - row[k].t + 12) * 1.5) { drop.add(row[k]); row[0].r = Math.max(row[0].r, row[k].r); k++; }
      row[0].text = '—';
    } else if (row.length > 1) {
      const m = row[0].text.match(/^([-—–_]{1,3})(\p{L}.*)$/u);
      if (m) row[0].text = m[2];
    }
  }
  return out.filter(w => !drop.has(w));
}

/** Via le "parole" altissime e strette: frecce, graffe e disegni scambiati per lettere. */
export function dropFakeWords(ws: JsWord[], pageH: number): JsWord[] {
  const hs = ws.map(w => w.b - w.t).sort((a, b) => a - b), med = hs[hs.length >> 1] ?? 0;
  if (!med) return ws;
  return ws.filter(w => {
    const h = w.b - w.t, n = w.text.length;
    // Una lettera sola letta due volte ("xX", "Cc")
    if (n > 1 && n < 4 && /^(\p{L})\1+$/iu.test(w.text) && w.r - w.l < h * 1.5) w.text = h > med * 0.8 ? w.text[0].toUpperCase() : w.text[0].toLowerCase();
    // "Sensors" alto quanto una x: è minuscolo ("sensors")
    if (/^[COSUVWXZ][acemnorsuvwxz]{2,}[.,;:]?$/.test(w.text) && h < med * 0.74) w.text = w.text[0].toLowerCase() + w.text.slice(1);
    if (n < 2 || h < med * 1.6 || (w.r - w.l) / n > h * 0.4) return true;
    // Numero di pagina con il riquadro troppo alto: si tiene, con l'altezza giusta
    if (/^\d+$/.test(w.text) && w.b > pageH * 0.9 && h < med * 3) { w.t = w.b - med; w.base = null; return true; }
    return false;
  });
}

/** Numeri di pagina: crescono di uno, quindi uno letto male si corregge con quelli delle altre pagine. */
export function fixPageNumbers(pages: ({ page: number } & PageWords)[]) {
  const found: { w: JsWord; n: number; page: number }[] = [];
  for (const p of pages) {
    const low = p.words.filter(w => w.t > p.height * 0.9 && /^\d{1,4}$/.test(w.text) && !p.words.some(o => o !== w && o.line === w.line));
    if (low.length) { const w = low.sort((a, b) => b.b - a.b)[0]; found.push({ w, n: +w.text, page: p.page }); }
  }
  if (found.length < 8) return;
  const votes = new Map<number, number>();
  for (const f of found) votes.set(f.n - f.page, (votes.get(f.n - f.page) ?? 0) + 1);
  // Scarti diversi per parti diverse del documento: si corregge solo chi è in disaccordo con entrambi i vicini
  found.forEach((f, i) => {
    const near = found.slice(Math.max(0, i - 3), i + 4).filter(o => o !== f).map(o => o.n - o.page);
    const best = near.sort((a, b) => near.filter(x => x === b).length - near.filter(x => x === a).length)[0];
    if (best !== f.n - f.page && near.filter(x => x === best).length >= 4) f.w.text = String(f.page + best);
  });
}

// ------------------------------------------------------------------ due letture a confronto

const bare = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

/** Quante volte compare ogni parola nel documento (nelle due letture). */
export function vocabulary(lists: (JsWord[] | undefined)[]): Map<string, number> {
  const v = new Map<string, number>();
  for (const l of lists) for (const w of l ?? []) { const k = bare(w.text); if (k) v.set(k, (v.get(k) ?? 0) + 1); }
  return v;
}

/**
 * Il PDF scansionato ha già un suo strato di testo: dove le due letture dicono cose diverse si sceglie la più
 * credibile. Parole attaccate ("ofthe") e numeri di punto senza un punto ("5.29" per "5.2.9") si correggono così.
 * [trust] = la zona non è coperta dalla filigrana (lì lo strato di testo è quasi sempre sbagliato).
 */
export function reconcile(ocr: JsWord[], layer: JsWord[], vocab: Map<string, number>, trust: (w: JsWord) => boolean): JsWord[] {
  const out: JsWord[] = [], gone = new Set<JsWord>();
  const seen = (s: string) => vocab.get(bare(s)) ?? 0;
  const vo = (a: JsWord, b: JsWord) => Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5 * Math.min(a.b - a.t, b.b - b.t);
  for (const o of ocr) {
    if (gone.has(o)) continue;
    const L = layer.filter(x => vo(x, o) && (x.l + x.r) / 2 > o.l - 2 && (x.l + x.r) / 2 < o.r + 2).sort((a, b) => a.l - b.l);
    if (L.length >= 2 && L.length <= 6 && bare(L.map(x => x.text).join('')) === bare(o.text) && /\p{L}{4}|\d/u.test(o.text) && L.every(x => bare(x.text))) {
      L.forEach((x, i) => out.push({ ...o, text: x.text, l: i ? x.l : o.l, r: i === L.length - 1 ? o.r : x.r }));
      continue;
    }
    const x = L[0] ?? layer.find(q => vo(q, o) && (o.l + o.r) / 2 > q.l && (o.l + o.r) / 2 < q.r);
    if (L.length <= 1 && x && x.text !== o.text) {
      const a = o.text, b = x.text;
      const digits = (s: string) => s.replace(/\D/g, '');
      // Numeri di punto: stesse cifre, un punto in più
      if (/^[(\[]?[A-Z\d]{1,2}(\.\d{1,2})+[,.;:)\]]*$/.test(b) && digits(a) === digits(b) && digits(a).length >= 2 && b.split('.').length > a.split('.').length && /^[(\[]?[A-Z\d.,]+[;:)\]]*$/.test(a)) { out.push({ ...o, text: b }); continue; }
      // Stesse cifre tranne una: vale il numero che nel documento c'è di più; a pari merito lo strato di testo, se la zona è pulita
      const num = /^[(\[]?\d{1,2}(\.\d{1,2})+[,.;:)\]]*$/;
      if (num.test(b) && /^[(\[]?[\d.]+[,.;:)\]]*$/.test(a) && digits(a).length === digits(b).length && digits(a) !== digits(b) && (seen(b) > seen(a) || (trust(x) && seen(b) >= seen(a) - 1))) { out.push({ ...o, text: b }); continue; }
      // "Al", "AZ" → "A1", "A2"; "51" → "S1"
      if (/^[A-Z][lIZOS]$/.test(a) && /^[A-Z]\d$/.test(b) && a[0] === b[0]) { out.push({ ...o, text: b }); continue; }
      if (/^\(?5\d\)?$/.test(a) && /^\(?[sS$]\d\)?$/.test(b) && a.replace('5', '').slice(-1) === b.slice(-1)) { out.push({ ...o, text: a.replace('5', 'S') }); continue; }
      // Parola letta a metà ("use" per "Clause"), se quella intera è una parola del documento
      const A = bare(a), B = bare(b);
      const good = /^[(\["“]?\p{L}[\p{L}-]*[.,;:)\]"”]*$/u.test(b) && (trust(x) || seen(b) > 2);
      if (good && B.length > A.length && A.length >= 2 && (B.endsWith(A) || B.startsWith(A)) && x.r - x.l > (o.r - o.l) * 1.2 && seen(b) > 1) {
        for (const q of ocr) if (q !== o && vo(q, x) && (q.l + q.r) / 2 > x.l && (q.l + q.r) / 2 < x.r && !out.includes(q)) gone.add(q);
        const dup = out.findIndex(q => vo(q, x) && (q.l + q.r) / 2 > x.l && (q.l + q.r) / 2 < x.r);
        if (dup >= 0) out.splice(dup, 1);
        out.push({ ...o, text: b, l: Math.min(o.l, x.l), r: Math.max(o.r, x.r) }); continue;
      }
      if (trust(x) && a.length >= 4 && /\p{Ll}:$/u.test(a) && b === a.slice(0, -1) + 's') { out.push({ ...o, text: b }); continue; }
      // Quasi uguali: vince la parola che nel documento c'è davvero
      if (good && B.length >= 4 && Math.abs(A.length - B.length) <= 1 && similarity(A, B) >= 0.6 && seen(b) > Math.max(2, seen(a) * ((o.confidence ?? 80) < 75 && trust(x) ? 0.5 : 3))) { out.push({ ...o, text: b }); continue; }
    }
    out.push(o);
  }
  return out;
}

/** Quota della zona coperta dalla filigrana. */
export function covered(wm: Watermark | null, z: { l: number; t: number; r: number; b: number }): number {
  if (!wm) return 0;
  let n = 0, k = 0;
  for (let y = Math.max(0, Math.floor(z.t)); y < Math.min(wm.height, z.b); y += 3) for (let x = Math.max(0, Math.floor(z.l)); x < Math.min(wm.width, z.r); x += 3) { n++; if (wm.mask[y * wm.width + x] > 100) k++; }
  return n ? k / n : 0;
}

/** "51, 52, 53" al posto di "S1, S2, S3" (livelli di gravità, sigle): si capisce dalle altre sigle della pagina. */
export function fixSeries(ws: JsWord[]): JsWord[] {
  const five = ws.filter(w => /^\(?5[1-9]\)?$/.test(w.text));
  if (!five.length) return ws;
  const alone = (w: JsWord) => !ws.some(o => o !== w && o.line === w.line && /\p{L}{2}|\d/u.test(o.text) && Math.abs((o.l + o.r) / 2 - (w.l + w.r) / 2) < (w.b - w.t) * 5 && !/^\(/.test(w.text));
  const known = ws.some(w => /^\(?S[1-9]\)?$/.test(w.text));
  const par = new Set(five.filter(w => /^\(5\d\)$/.test(w.text)).map(w => w.text));
  const series = par.size >= 3 && par.has('(51)') && par.has('(52)');
  return ws.map(w => (five.includes(w) && ((series && w.text.startsWith('(')) || (known && alone(w))) ? { ...w, text: w.text.replace('5', 'S') } : w));
}
