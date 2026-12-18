/**
 * Figure delle pagine scansionate: diagrammi di flusso, grafici, schemi, disegni e formule restano immagini
 * (ricostruirli a pezzi li rovinerebbe); le scritte al loro interno si traducono e si ridisegnano al loro posto.
 */
import type { JsWord } from '../engine-types';
import type { Rgba } from './pdfToWord';

export interface Zone { l: number; t: number; r: number; b: number }
/** Scritta dentro una figura (una o più righe): riquadro nella pagina e testo. */
export interface Label extends Zone {
  text: string; lines: Zone[]; center: boolean; bold: boolean;
  /** Corpo del carattere in pixel. */
  size: number;
  /** Pixel delle lettere (posizioni nella pagina), da cancellare prima di riscrivere. */
  ink: Int32Array;
}
export interface Figure extends Zone { kind: 'figure' | 'formula'; labels: Label[]; /** Dentro una cella di tabella. */ cell?: boolean }

const CAPTION = /^(figure|fig\.?|figura|abbildung|abb\.?|bild)$/i;
const LEGEND = /^(key|legend|legenda|legende|chiave)$/i;
const lum = (c: number) => (77 * (c >> 16 & 255) + 150 * (c >> 8 & 255) + 29 * (c & 255)) >> 8;
const inter = (a: Zone, b: Zone, p = 0) => a.l < b.r + p && a.r > b.l - p && a.t < b.b + p && a.b > b.t - p;
const union = (a: Zone, b: Zone): Zone => ({ l: Math.min(a.l, b.l), t: Math.min(a.t, b.t), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b) });
const inside = (w: Zone, z: Zone) => { const x = (w.l + w.r) / 2, y = (w.t + w.b) / 2; return x > z.l && x < z.r && y > z.t && y < z.b; };

interface Line extends Zone { ws: JsWord[]; text: string }
function linesOf(words: JsWord[]): Line[] {
  const m = new Map<number, JsWord[]>();
  for (const w of words) { const a = m.get(w.line); if (a) a.push(w); else m.set(w.line, [w]); }
  const out: Line[] = [];
  for (const ws of m.values()) {
    ws.sort((a, b) => a.l - b.l);
    // Pezzi lontani sulla stessa riga: righe diverse (etichette affiancate di un disegno)
    let cur: JsWord[] = [];
    const flush = () => { if (cur.length) out.push({ ws: cur, text: cur.map(w => w.text).join(' '), ...cur.map(w => ({ l: w.l, t: w.t, r: w.r, b: w.b })).reduce(union) }); cur = []; };
    for (const w of ws) { const p = cur[cur.length - 1]; if (p && w.l - p.r > (w.b - w.t) * 2.2) flush(); cur.push(w); }
    flush();
  }
  return out;
}

interface Comp extends Zone { n: number; kind: 'rule' | 'table' | 'box' | 'art' | 'dot' }

/** Macchie d'inchiostro che non sono testo riconosciuto, già divise in linee, tabelle, riquadri e disegni. */
function components(w: number, h: number, px: Int32Array, words: JsWord[], medH: number): Comp[] {
  const c = Math.max(2, Math.min(Math.round(w / 620), Math.round(medH / 8))), gw = Math.ceil(w / c), gh = Math.ceil(h / c);
  const ink = new Uint8Array(gw * gh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = px[y * w + x], r = p >> 16 & 255, g = p >> 8 & 255, b = p & 255;
    if (lum(p) < 165 || Math.max(r, g, b) - Math.min(r, g, b) > 70) ink[((y / c) | 0) * gw + ((x / c) | 0)] = 1;
  }
  for (const wd of words) {
    if ((wd.confidence ?? 90) < 45 && wd.text.length < 3) continue;
    for (let y = Math.max(0, Math.floor(wd.t / c) - 1); y <= Math.min(gh - 1, Math.ceil(wd.b / c)); y++)
      for (let x = Math.max(0, Math.floor(wd.l / c) - 1); x <= Math.min(gw - 1, Math.ceil(wd.r / c)); x++) if (ink[y * gw + x] === 1) ink[y * gw + x] = 2;
  }
  // Le linee lunghe che passano dietro una parola restano linee
  const L = Math.round(medH * 3 / c);
  const keepRun = (idx: (k: number) => number, n: number) => { let a = 0; for (let k = 0; k <= n; k++) if (k === n || !ink[idx(k)]) { if (k - a >= L) for (let q = a; q < k; q++) if (ink[idx(q)] === 2) ink[idx(q)] = 3; a = k + 1; } };
  for (let y = 0; y < gh; y++) keepRun(k => y * gw + k, gw);
  for (let x = 0; x < gw; x++) keepRun(k => k * gw + x, gh);
  const on = (i: number) => ink[i] === 1 || ink[i] === 3;
  const seen = new Uint8Array(gw * gh), stack = new Int32Array(gw * gh), out: Comp[] = [];
  for (let s = 0; s < seen.length; s++) {
    if (seen[s] || !on(s)) continue;
    let sp = 0; stack[sp++] = s; seen[s] = 1;
    const cells: number[] = [];
    let l = gw, t = gh, r = 0, b = 0;
    while (sp) {
      const i = stack[--sp], x = i % gw, y = (i / gw) | 0; cells.push(i);
      if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > b) b = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= gw || Y >= gh) continue;
        const j = Y * gw + X; if (!seen[j] && on(j)) { seen[j] = 1; stack[sp++] = j; }
      }
    }
    const bw = r - l + 1, bh = b - t + 1, n = cells.length;
    const zone = { l: l * c, t: t * c, r: (r + 1) * c, b: (b + 1) * c };
    let kind: Comp['kind'];
    if (Math.max(bw, bh) * c < medH * 1.3) kind = 'dot';
    else if (Math.min(bw, bh) <= 3) kind = 'rule';
    else {
      // Quanta parte sta su tratti dritti lunghi, e quante linee attraversano tutta la zona
      const here = new Uint8Array(bw * bh); for (const i of cells) here[((i / gw | 0) - t) * bw + (i % gw - l)] = 1;
      const straight = new Uint8Array(bw * bh);
      const lim = Math.max(6, Math.round(medH * 1.2 / c));
      const hs: number[] = [], vs: number[] = [];
      for (let y = 0; y < bh; y++) { let a = 0, sum = 0; for (let x = 0; x <= bw; x++) if (x === bw || !here[y * bw + x]) { if (x - a >= lim) { for (let k = a; k < x; k++) straight[y * bw + k] = 1; sum += x - a; } a = x + 1; } if (sum >= bw * 0.8) hs.push(y); }
      for (let x = 0; x < bw; x++) { let a = 0, sum = 0; for (let y = 0; y <= bh; y++) if (y === bh || !here[y * bw + x]) { if (y - a >= lim) { for (let k = a; k < y; k++) straight[k * bw + x] = 1; sum += y - a; } a = y + 1; } if (sum >= bh * 0.7) vs.push(x); }
      let st = 0; for (let i = 0; i < here.length; i++) if (straight[i]) st++;
      const groups = (a: number[]) => a.reduce((k, v, i) => k + (i === 0 || v - a[i - 1] > 2 ? 1 : 0), 0);
      const gh_ = groups(hs), gv = groups(vs), lined = st / n;
      const closed = hs.length > 1 && vs.length > 1 && hs[0] <= 2 && hs[hs.length - 1] >= bh - 3 && vs[0] <= 2 && vs[vs.length - 1] >= bw - 3;
      if (lined > 0.86 && ((gh_ >= 3 && gv >= 2) || (gh_ >= 2 && gv >= 3))) kind = 'table';
      else if (lined > 0.7 && gh_ >= 1 && gv >= 2 && words.filter(q => inside(q, zone)).length > 60) kind = 'table'; // tabella con scritte non riconosciute
      else if (lined > 0.86 && closed && (gh_ >= 2 && gv >= 3)) kind = 'table';
      else if (lined > 0.9 && closed) kind = 'box';
      else kind = 'art';
    }
    out.push({ ...zone, n, kind });
  }
  return out;
}

/**
 * Figure e formule della pagina. Le parole dentro una figura vanno tolte dal testo: diventano le sue etichette.
 */
export function findFigures(w: number, h: number, px: Int32Array, words: JsWord[]): Figure[] {
  const hs = words.map(x => x.b - x.t).sort((a, b) => a - b);
  const medH = hs.length ? hs[hs.length >> 1] : h / 110;
  const comps = components(w, h, px, words, medH);
  const lines = linesOf(words);
  const full = lines.filter(l => l.ws.length >= 4 && l.r - l.l > medH * 12), textL = quantile((full.length > 4 ? full : lines).map(l => l.l), full.length > 4 ? 0.04 : 0.1) ?? w * 0.08, textR = quantile(lines.map(l => l.r), 0.95) ?? w * 0.92;
  const textW = Math.max(1, textR - textL);
  // Righe di testo vero e proprio (non etichette): larghe o lunghe
  const prose = lines.filter(l => (l.ws.length >= 8 && l.r - l.l > textW * 0.5) || (l.ws.length >= 5 && l.l < textL + medH * 3 && l.r - l.l > textW * 0.4) || (l.ws.length >= 4 && l.l < textL + medH * 0.8 && /[.:;]$/.test(l.text)));
  const captions = lines.filter(l => CAPTION.test(l.ws[0].text) && l.ws.length >= 2 && /\d/.test(l.ws[1].text) && !(l.ws[2] && /^\p{Ll}/u.test(l.ws[2].text)));
  const legends0 = lines.filter(l => LEGEND.test(l.text.trim()));
  // Riquadri collegati da frecce, con la didascalia "Figura" subito sotto: uno schema, non una tabella
  for (const c of comps) if (c.kind === 'table') {
    if (filled(w, px, c) > 0.65 || legends0.some(k => k.t > c.b - medH * 0.5 && k.t - c.b < medH * 3)) { c.kind = 'art'; continue; }
    const cap = captions.find(k => k.t > c.b - medH * 0.5 && k.t - c.b < medH * 7);
    if (cap && !lines.some(l => l.t > c.b && l.b < cap.t && l.ws.length > 5) && !lines.some(l => /^(table|tabella|tabelle|tableau|tabla)$/i.test(l.ws[0].text) && l.b < c.t + medH && c.t - l.b < medH * 5)) c.kind = 'art';
  }
  const tables = comps.filter(c => c.kind === 'table');
  const legends = lines.filter(l => LEGEND.test(l.text.trim()));
  const inTable = (z: Zone) => tables.some(t => inside(z, t));

  // --- Formule: riga con il numero fra parentesi da solo sul margine destro
  const formulas: Figure[] = [];
  for (const ln of lines) {
    if (ln.ws.length !== 1 || !/^\([A-Z]?\.?\d{1,3}(?:\.\d+)?\)$/.test(ln.text) || ln.r < textR - medH * 4 || inTable(ln)) continue;
    const cy = (ln.t + ln.b) / 2;
    if (prose.some(p => p.t < cy && p.b > cy)) continue;
    // Altezza: si allarga finché ci sono pixel d'inchiostro, fino alla prima fascia bianca
    const x0 = Math.max(0, Math.floor(textL - medH)), x1 = Math.floor(ln.l - medH);
    const rowInk = (y: number) => { for (let x = x0; x < x1; x += 2) if (lum(px[y * w + x]) < 150) return true; return false; };
    let t = Math.floor(cy), b = t, gap = 0;
    for (let y = t; y > 0 && gap < medH * 0.35; y--) if (rowInk(y)) { t = y; gap = 0; } else gap++;
    gap = 0;
    for (let y = b; y < h - 1 && gap < medH * 0.35; y++) if (rowInk(y)) { b = y; gap = 0; } else gap++;
    // Mai sopra le righe di testo vicine
    for (const o of lines) if (o !== ln && (o.ws.length >= 3 || prose.includes(o))) { if (o.b < cy - medH * 0.4) t = Math.max(t, o.b + 3); else if (o.t > cy + medH * 0.4) b = Math.min(b, o.t - 3); }
    if (b - t < medH * 0.5 || b - t > medH * 9) continue;
    let l = x1; for (let y = t; y <= b; y += 2) for (let x = x0; x < l; x++) if (lum(px[y * w + x]) < 150) { l = x; break; }
    formulas.push({ kind: 'formula', l: l - 4, t: Math.min(t, ln.t) - 2, r: Math.min(w, ln.r + 4), b: Math.max(b, ln.b) + 2, labels: [] });
  }

  // --- Disegni: macchie vicine fra loro
  const art = comps.filter(c => (c.kind === 'art' || c.kind === 'box') && !tables.some(t => inter(c, t, 2) && !inside(c, t)) && !formulas.some(f => inter(c, f)));
  // Un riquadro con dentro un paragrafo di testo è un riquadro di testo, non una figura
  const textBox = (z: Zone) => words.filter(q => inside(q, z)).length > 45;
  let groups: { z: Zone; art: number; box: number; area: number; tall?: boolean }[] = art
    .filter(a => !(a.kind === 'box' && textBox(a)))
    .map(a => ({ z: { l: a.l, t: a.t, r: a.r, b: a.b }, art: a.kind === 'art' ? 1 : 0, box: a.kind === 'box' ? 1 : 0, area: (a.r - a.l) * (a.b - a.t), tall: a.b - a.t > medH * 1.7 }));
  const rules = comps.filter(c => c.kind === 'rule' && !inTable(c));
  const separated = (a: Zone, b: Zone) => {
    const t = Math.min(a.b, b.b), d = Math.max(a.t, b.t);
    return d > t && prose.some(p => p.t > t - medH * 0.5 && p.b < d + medH * 0.5);
  };
  const sameTable = (a: Zone, b: Zone) => { const ta = tables.find(t => inside(a, t)), tb = tables.find(t => inside(b, t)); return ta === tb; };
  const merge = (reach: number) => {
    for (let changed = true; changed;) {
      changed = false;
      for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
        const a = groups[i], b = groups[j];
        if (!inter(a.z, b.z, reach) || separated(a.z, b.z) || !sameTable(a.z, b.z)) continue;
        groups[i] = { z: union(a.z, b.z), art: a.art + b.art, box: a.box + b.box, area: a.area + b.area, tall: a.tall || b.tall }; groups.splice(j, 1); changed = true; j--;
      }
      for (let k = rules.length - 1; k >= 0; k--) {
        const g = groups.find(q => inter(q.z, rules[k], medH * 0.9) && !separated(q.z, rules[k]) && sameTable(q.z, rules[k]));
        if (g) { g.z = union(g.z, rules[k]); rules.splice(k, 1); changed = true; }
      }
    }
  };
  merge(medH * 2.2);
  // Figura con la sua didascalia: tutti i disegni fra la didascalia e il testo di sopra sono la stessa figura
  for (const cap of captions) {
    const top = Math.max(h * 0.05, ...prose.filter(p => p.b < cap.t - medH && groups.some(g => g.z.t >= p.b - medH * 0.5 && g.z.b <= cap.t + medH)).map(p => p.b), ...captions.filter(c => c.b < cap.t - 4).map(c => c.b), ...tables.filter(t => t.b < cap.t).map(t => t.b));
    // La legenda sta sotto il disegno: non ne fa parte
    const floor = Math.min(cap.t, ...legends.filter(k => k.t > top + medH * 4 && k.t < cap.t).map(k => k.t));
    const within = (z: Zone) => z.t >= top - medH * 0.5 && z.b <= floor + medH * 0.4 && !inTable(z);
    const mine = groups.filter(g => within(g.z));
    const loose = rules.filter(r => within(r) && Math.max(r.r - r.l, r.b - r.t) > medH * 3);
    if (mine.length + (loose.length > 1 ? 1 : 0) < 1 || (!mine.length && loose.length < 4)) continue;
    const one = mine.reduce((a, b) => ({ z: union(a.z, b.z), art: a.art + b.art, box: a.box + b.box, area: a.area + b.area }), { z: { ...(mine[0]?.z ?? loose[0]) }, art: mine.length ? 0 : 1, box: 0, area: 0 });
    for (const r of loose) one.z = union(one.z, r);
    groups = groups.filter(g => !mine.includes(g)); groups.push(one);
  }
  const figs: Figure[] = [];
  for (const g of groups) {
    const gwid = g.z.r - g.z.l, ghei = g.z.b - g.z.t, cell = inTable(g.z);
    const capped = captions.some(c => c.t > g.z.b - medH && c.t - g.z.b < h * 0.35);
    const big = cell ? Math.min(gwid, ghei) > medH * 3 && g.art > 0 : gwid * ghei > w * h * (capped ? 0.004 : 0.012) && ghei > medH * 2.5 && gwid > medH * 2.5;
    if (!big || (g.art === 0 && g.box < 2 && !capped)) continue;
    let z = g.z;
    const stop = Math.min(h, ...legends.filter(k => k.t > z.t + ghei * 0.5).map(k => k.t - 2), ...captions.filter(k => k.t > z.t + ghei * 0.5).map(k => k.t - 2));
    const roof = Math.max(0, ...prose.filter(p => p.b <= z.t + medH).map(p => p.b + 2));
    // Scritte intorno al disegno (numeri degli assi, lettere di rimando, testo nei riquadri): fanno parte della figura
    for (let pass = 0; pass < 3; pass++) for (const ln of lines) {
      if (cell || prose.includes(ln) || captions.includes(ln) || ln.t >= stop || ln.b <= roof || formulas.some(f => inter(ln, f))) continue;
      if (inter(ln, z, medH * 1.4) && ln.ws.length <= 10 && (inside(ln, z) || ln.r - ln.l < textW * 0.4)) z = union(z, ln);
    }
    const p = Math.round(medH * 0.2);
    z = { l: Math.max(0, z.l - p), t: Math.max(roof, z.t - p), r: Math.min(w, z.r + p), b: Math.min(stop, z.b + p) };
    if (figs.some(f => inter(f, z))) { const f = figs.find(q => inter(q, z))!; Object.assign(f, union(f, z)); continue; }
    figs.push({ kind: 'figure', ...z, labels: [], cell });
  }
  if ((globalThis as any).DOCVERSO_DEBUG) console.error('FIGURE', figs.map(f => `${f.kind} ${f.l|0},${f.t|0}-${f.r|0},${f.b|0}`).join(' ; '), '| medH', medH, '| macchie', comps.filter(c => c.kind !== 'dot').map(c => `${c.kind} ${c.l},${c.t}-${c.r},${c.b}`).slice(0, 40).join(' ; '), '| gruppi', groups.map(g => `${g.art}a${g.box}b ${g.z.l|0},${g.z.t|0}-${g.z.r|0},${g.z.b|0}`).join(' ; '), '| testo', prose.length, '| didascalie', captions.map(c => c.text + '@' + (c.t | 0)).join(' ; '));
  return [...formulas.filter(f => !figs.some(g => inter(f, g))), ...figs];
}

/** Quota della zona che non è carta bianca: una foto la riempie tutta, una tabella (anche con sfondi) no. */
function filled(w: number, px: Int32Array, z: Zone): number {
  let n = 0, k = 0;
  for (let y = Math.floor(z.t); y < z.b; y += 7) for (let x = Math.floor(z.l); x < Math.min(w, z.r); x += 7) { n++; if (lum(px[y * w + x]) < 238) k++; }
  return n ? k / n : 0;
}

/** Cella di una tabella: il suo riquadro e i pixel che le appartengono (anche celle unite di forma qualsiasi). */
export interface Cell extends Zone { id: number; has(x: number, y: number): boolean; /** Pixel accanto a una linea. */ edge(x: number, y: number): boolean }

/** Le celle delle tabelle della pagina: le zone bianche chiuse dalle linee. */
export function tableCells(w: number, h: number, px: Int32Array, words: JsWord[]): Cell[] {
  const hs = words.map(x => x.b - x.t).sort((a, b) => a - b);
  const medH = hs.length ? hs[hs.length >> 1] : h / 110;
  const out: Cell[] = [];
  const comps = components(w, h, px, words, medH);
  const cap = linesOf(words).filter(l => CAPTION.test(l.ws[0].text) && l.ws.length >= 2 && !(l.ws[2] && /^\p{Ll}/u.test(l.ws[2].text)));
  for (const tb of comps) {
    if (tb.kind !== 'table' || filled(w, px, tb) > 0.65 || cap.some(k => k.t > tb.b - medH * 0.5 && k.t - tb.b < medH * 4)) continue;
    const q = 2, gw = Math.ceil((tb.r - tb.l) / q) + 2, gh = Math.ceil((tb.b - tb.t) / q) + 2;
    const dark = new Uint8Array(gw * gh);
    for (let y = tb.t; y < Math.min(h, tb.b); y++) for (let x = tb.l; x < Math.min(w, tb.r); x++) if (lum(px[y * w + x]) < 175) dark[(((y - tb.t) / q | 0) + 1) * gw + ((x - tb.l) / q | 0) + 1] = 1;
    const wall = new Uint8Array(gw * gh), L = Math.round(medH * 3.2 / q), U = Math.round(medH * 1.6 / q), V = Math.round(medH * 1.6 / q);
    // Sottolineature corte: sopra e sotto c'è quasi solo carta (i piedini delle lettere hanno le aste sopra)
    const alone = (y: number, a: number, b: number) => { let up = 0, dn = 0; for (let k = a; k < b; k++) { if (y > 2 && dark[(y - 3) * gw + k]) up++; if (y < gh - 3 && dark[(y + 3) * gw + k]) dn++; } return up < (b - a) * 0.3 && dn < (b - a) * 0.3; };
    for (let y = 0; y < gh; y++) { let a = 0; for (let x = 0; x <= gw; x++) if (x === gw || !dark[y * gw + x]) { if (x - a >= L || (x - a >= U && alone(y, a, x))) for (let k = a; k < x; k++) wall[y * gw + k] = 1; a = x + 1; } }
    for (let x = 0; x < gw; x++) { let a = 0; for (let y = 0; y <= gh; y++) if (y === gh || !dark[y * gw + x]) { if (y - a >= V) for (let k = a; k < y; k++) wall[k * gw + x] = 1; a = y + 1; } }
    // Tabella che continua sulla pagina dopo (senza bordo sotto): le colonne restano separate
    const ring = Math.ceil(6 / q);
    for (let x = 0; x < gw; x++) for (let y = 0; y <= ring; y++) wall[y * gw + x] = wall[(gh - 1 - y) * gw + x] = 1;
    const id = new Int32Array(gw * gh), stack = new Int32Array(gw * gh);
    let n = 0;
    for (let s = 0; s < id.length; s++) {
      const sx = s % gw, sy = (s / gw) | 0;
      if (wall[s] || id[s] || !sx || !sy || sx === gw - 1 || sy === gh - 1) continue;
      n++;
      let sp = 0, l = gw, t = gh, r = 0, b = 0, ink = 0;
      stack[sp++] = s; id[s] = n;
      while (sp) {
        const i = stack[--sp], x = i % gw, y = (i / gw) | 0;
        if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > b) b = y; if (dark[i]) ink++;
        for (const j of [i - 1, i + 1, i - gw, i + gw]) { const X = j % gw, Y = (j / gw) | 0; if (X > 0 && Y > 0 && X < gw - 1 && Y < gh - 1 && !wall[j] && !id[j]) { id[j] = n; stack[sp++] = j; } }
      }
      if (ink < 8 || (r - l) * q < medH * 0.6 || (b - t) * q < medH * 0.7) continue;
      const me = n;
      // Anche i bordi sfumati delle linee (e delle sottolineature) sono fuori dalla cella
      const edge = (i: number) => wall[i] || wall[i - gw] || wall[i + gw] || wall[i - 1] || wall[i + 1];
      out.push({ id: me, l: tb.l + (l - 1) * q, t: tb.t + (t - 1) * q, r: tb.l + r * q, b: tb.t + b * q, has: (x, y) => id[(((y - tb.t) / q | 0) + 1) * gw + ((x - tb.l) / q | 0) + 1] === me, edge: (x, y) => !!edge((((y - tb.t) / q | 0) + 1) * gw + ((x - tb.l) / q | 0) + 1) });
    }
  }
  return out;
}

/** Zone con scritte che il riconoscimento ha saltato (macchie alte come lettere, vicine fra loro): da rileggere. */
export function missedText(w: number, h: number, px: Int32Array, words: JsWord[]): Zone[] {
  const hs = words.map(x => x.b - x.t).sort((a, b) => a - b);
  if (hs.length < 20) return [];
  const medH = hs[hs.length >> 1];
  const small = components(w, h, px, words, medH).filter(c => (c.kind === 'art' || c.kind === 'dot' || c.kind === 'box') && c.b - c.t > medH * 0.5 && c.b - c.t < medH * 1.7 && c.r - c.l > medH * 0.3 && c.r - c.l < medH * 14 && c.t > h * 0.05 && c.b < h * 0.93);
  let z: (Zone & { n: number })[] = small.map(c => ({ l: c.l, t: c.t, r: c.r, b: c.b, n: 1 }));
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < z.length; i++) for (let j = i + 1; j < z.length; j++) if (z[i].l < z[j].r + medH && z[i].r > z[j].l - medH && z[i].t < z[j].b + medH * 0.5 && z[i].b > z[j].t - medH * 0.5) { z[i] = { ...union(z[i], z[j]), n: z[i].n + z[j].n }; z.splice(j, 1); again = true; j--; }
  }
  // Una lettera o una cifra da sola (voci di una legenda) vale se è alta come una lettera
  z = z.filter(q => q.r - q.l > medH * 1.6 || (q.b - q.t > medH * 0.6 && q.b - q.t < medH * 1.3));
  return z.slice(0, 160);
}

function quantile(a: number[], q: number): number | undefined { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) * q)]; }

// ------------------------------------------------------------------ scritte dentro una figura

/** Gruppo di lettere vicine (una o più righe) dentro una figura, separato dalle linee del disegno. */
export interface TextBlock extends Zone { rows: { zone: Zone; ink: number[] }[]; size: number; stem: number }

/**
 * Le scritte di una figura si cercano dalla forma: macchie alte come lettere, staccate da linee e riquadri.
 * Così si leggono senza il disegno intorno e si cancellano senza rovinarlo.
 */
export function textBlocks(w: number, h: number, px: Int32Array, f: Zone, medH: number): TextBlock[] {
  const x0 = Math.max(0, Math.floor(f.l)), y0 = Math.max(0, Math.floor(f.t)), fw = Math.min(w, Math.ceil(f.r)) - x0, fh = Math.min(h, Math.ceil(f.b)) - y0;
  if (fw < 10 || fh < 10) return [];
  const dark = new Uint8Array(fw * fh), seen = new Uint8Array(fw * fh), stack = new Int32Array(fw * fh);
  for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) if (lum(px[(y + y0) * w + x + x0]) < 160) dark[y * fw + x] = 1;
  // Via le linee dritte (riquadri, frecce): una "p" che tocca il bordo del riquadro torna una lettera
  const L = Math.round(medH * 2.4), line = new Uint8Array(fw * fh);
  for (let y = 0; y < fh; y++) { let a = 0; for (let x = 0; x <= fw; x++) if (x === fw || !dark[y * fw + x]) { if (x - a >= L) for (let k = a; k < x; k++) line[y * fw + k] = 1; a = x + 1; } }
  for (let x = 0; x < fw; x++) { let a = 0; for (let y = 0; y <= fh; y++) if (y === fh || !dark[y * fw + x]) { if (y - a >= L) for (let k = a; k < y; k++) line[k * fw + x] = 1; a = y + 1; } }
  for (let i = 0; i < dark.length; i++) if (line[i]) dark[i] = 0;
  interface Glyph extends Zone { px: number[] }
  const glyphs: Glyph[] = [];
  for (let s = 0; s < dark.length; s++) {
    if (!dark[s] || seen[s]) continue;
    let sp = 0, l = fw, t = fh, r = 0, b = 0; stack[sp++] = s; seen[s] = 1;
    const cells: number[] = [];
    while (sp) {
      const i = stack[--sp], x = i % fw, y = (i / fw) | 0; cells.push(i);
      if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > b) b = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= fw || Y >= fh) continue; const j = Y * fw + X; if (dark[j] && !seen[j]) { seen[j] = 1; stack[sp++] = j; } }
    }
    const gw = r - l + 1, gh = b - t + 1;
    if (gh > medH * 1.5 || gw > medH * 4 || cells.length < 3) continue;
    // Un rettangolo pieno o una punta di freccia grande non è una lettera; i trattini sì
    if (gh > medH * 0.5 && gw > medH * 0.5 && cells.length > gw * gh * 0.8) continue;
    // Punta di freccia: attaccata a una linea, piena e senza buchi (una sola striscia per riga o per colonna)
    if (gw > medH * 0.3 && gh > medH * 0.3 && cells.some(i => line[i - 1] || line[i + 1] || line[i - fw] || line[i + fw])) {
      const set = new Set(cells); let rowRuns = 0, colRuns = 0;
      for (const i of cells) { if (!set.has(i - 1)) rowRuns++; if (!set.has(i - fw)) colRuns++; }
      if ((rowRuns <= gh * 1.12 || colRuns <= gw * 1.12) && cells.length > gw * gh * 0.36) continue;
    }
    glyphs.push({ l, t, r: r + 1, b: b + 1, px: cells });
  }
  const tall = glyphs.filter(g => g.b - g.t > medH * 0.38);
  if (!tall.length) return [];
  // Righe: lettere alla stessa altezza e vicine
  interface Row { zone: Zone; gs: Glyph[] }
  const rows: Row[] = [];
  for (const g of tall.sort((a, b) => a.l - b.l)) {
    const row = rows.find(q => { const o = Math.min(q.zone.b, g.b) - Math.max(q.zone.t, g.t); return o > 0.45 * Math.min(g.b - g.t, q.zone.b - q.zone.t) && g.l - q.zone.r < medH * 0.95 && union(q.zone, g).b - union(q.zone, g).t < medH * 1.7; });
    if (row) { row.zone = union(row.zone, g); row.gs.push(g); } else rows.push({ zone: { l: g.l, t: g.t, r: g.r, b: g.b }, gs: [g] });
  }
  // Punti, accenti, virgole e trattini d'elenco vicini a una riga
  for (const g of glyphs) if (g.b - g.t <= medH * 0.38) {
    const row = rows.find(q => g.l > q.zone.l - medH * (g.r - g.l > medH * 0.5 ? 1.3 : 0.5) && g.r < q.zone.r + medH * 0.6 && g.t > q.zone.t - medH * 0.4 && g.b < q.zone.b + medH * 0.35);
    if (row) { row.zone = union(row.zone, g); row.gs.push(g); }
  }
  // Righe impilate → un blocco solo
  const blocks: { rows: Row[] }[] = [];
  for (const row of rows.sort((a, b) => a.zone.t - b.zone.t)) {
    const z = row.zone;
    const host = blocks.find(k => {
      const o = k.rows[k.rows.length - 1].zone, gap = z.t - o.b;
      const over = Math.min(o.r, z.r) - Math.max(o.l, z.l);
      return gap > -medH * 0.4 && gap < medH * 0.62 && over > 0.5 * Math.min(o.r - o.l, z.r - z.l) && (Math.abs((o.l + o.r) / 2 - (z.l + z.r) / 2) < medH * 1.4 || Math.abs(o.l - z.l) < medH * 1.2);
    });
    if (host) host.rows.push(row); else blocks.push({ rows: [row] });
  }
  return blocks.map(k => {
    const hs = k.rows.flatMap(q => q.gs.map(g => g.b - g.t)), big = quantile(hs.filter(v => v > medH * 0.5), 0.8) ?? medH * 0.8;
    // Spessore delle aste: tratto orizzontale mediano
    const runs: number[] = [];
    for (const q of k.rows) for (const g of q.gs) { const s = [...g.px].sort((a, b) => a - b); let n = 1; for (let i = 1; i <= s.length; i++) if (i < s.length && s[i] === s[i - 1] + 1) n++; else { if (n < big) runs.push(n); n = 1; } }
    const size = big / 0.72;
    const out = k.rows.map(q => ({ zone: { l: q.zone.l + x0, t: q.zone.t + y0, r: q.zone.r + x0, b: q.zone.b + y0 }, ink: q.gs.flatMap(g => g.px.map(i => (((i / fw) | 0) + y0) * w + (i % fw) + x0)) }));
    return { ...out.map(q => q.zone).reduce(union), rows: out, size, stem: (quantile(runs, 0.5) ?? 0) / size };
  });
}

/** Blocco letto ([texts] = una stringa per riga) → etichette: i punti di un elenco restano separati. */
export function labelsFrom(b: TextBlock, texts: string[]): Label[] {
  const out: Label[] = [];
  let mergedInk: number[][] = [];
  const spreadOf = (a: number[]) => Math.max(...a) - Math.min(...a);
  // Voci una sotto l'altra, tutte con la maiuscola e allineate a sinistra: scritte separate
  const items = b.rows.length > 1 && b.rows.every((_, i) => /^[\p{Lu}\d]/u.test(texts[i] ?? '')) && spreadOf(b.rows.map(r => r.zone.l)) < b.size * 0.3 && spreadOf(b.rows.map(r => (r.zone.l + r.zone.r) / 2)) > b.size * 0.3;
  b.rows.forEach((row, i) => {
    const t = (texts[i] ?? '').trim();
    const cur = out[out.length - 1];
    const starts = !cur || /^(\d+\)|[a-z]\)|\d+\.\d|[-—–•] ?\p{L})/u.test(t);
    if (starts || items) { out.push({ text: t, lines: [row.zone], ...row.zone, center: true, bold: false, size: b.size, ink: new Int32Array(0) }); mergedInk.push([...row.ink]); return; }
    cur.text = !t ? cur.text : /\p{Ll}-$/u.test(cur.text) ? cur.text.slice(0, -1) + t : (cur.text + ' ' + t).trim();
    cur.lines.push(row.zone); Object.assign(cur, union(cur, row.zone)); mergedInk[mergedInk.length - 1].push(...row.ink);
  });
  // A sinistra: righe con lo stesso inizio e lunghezze diverse, o elenchi
  const ls = b.rows.map(r => r.zone.l), cs = b.rows.map(r => (r.zone.l + r.zone.r) / 2);
  const spread = (a: number[]) => Math.max(...a) - Math.min(...a);
  const left = b.rows.length > 1 && spread(ls) < spread(cs);
  out.forEach((o, i) => { o.ink = Int32Array.from(mergedInk[i]); o.center = !left && !/^[-—–•]/.test(o.text); o.bold = b.stem > 0.145; });
  return out;
}

/** Da tradurre? Numeri, lettere di rimando e sigle restano i pixel originali. */
export const worthTranslating = (s: string) => {
  const t = s.trim();
  if (/^(yes|no|on|off)$/i.test(t)) return true;
  // Una parola sola: deve essere proprio una parola (non "v_rel,max" o una sigla)
  return /\s/.test(t) ? /\p{L}{3,}/u.test(t) : /^\p{L}\p{Ll}{2,}[:;.,]?$|^\p{Lu}{4,}[:;.,]?$|^END$/u.test(t);
};

/** Ciò che serve per scrivere su un'immagine: lo stesso in un browser e in Node. */
export interface Pen { ctx: CanvasRenderingContext2D; result(): Rgba }

/**
 * Ritaglio della figura con le scritte tradotte: si cancella la scritta originale (colore di fondo) e si
 * riscrive quella nuova nello spazio libero intorno, a capo e più piccola se serve.
 */
export function drawLabels(img: Rgba, fig: Figure, pageW: number, translated: (s: string) => string, pen: (img: Rgba) => Pen, serif: boolean): Rgba {
  const todo = fig.labels.map(l => ({ l, text: translated(l.text) })).filter(x => worthTranslating(x.l.text) && x.text && x.text !== x.l.text);
  if (!todo.length) return img;
  const { data, width: w, height: h } = img;
  const at = (x: number, y: number) => { const i = (y * w + x) * 4; return [data[i], data[i + 1], data[i + 2]]; };
  // Corpo: quello più usato nella figura, se la misura è vicina
  const usual = quantile(todo.map(x => x.l.size), 0.5)!;
  const jobs = todo.map(({ l, text }) => {
    const box = { l: l.l - fig.l, t: l.t - fig.t, r: l.r - fig.l, b: l.b - fig.t };
    const size = Math.abs(l.size - usual) < usual * 0.18 ? usual : l.size;
    // Pixel delle lettere (con i bordi sfumati)
    const own = new Set<number>();
    for (const i of l.ink) { const x = i % pageW - fig.l, y = ((i / pageW) | 0) - fig.t; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < w && Y < h) own.add(Y * w + X); } }
    // Colore di fondo: il più comune nel riquadro
    const count = new Map<number, number>();
    const x0 = clamp(box.l - 2, 0, w - 1), x1 = clamp(box.r + 2, 1, w), y0 = clamp(box.t - 2, 0, h - 1), y1 = clamp(box.b + 2, 1, h);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { if (own.has(y * w + x)) continue; const [r, g, b] = at(x, y); const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3); count.set(k, (count.get(k) ?? 0) + 1); }
    const k = [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0x7fff;
    const bg = [(k >> 10 & 31) * 8 + 7, (k >> 5 & 31) * 8 + 7, (k & 31) * 8 + 7].map(v => (v > 246 ? 255 : v));
    const isBg = (x: number, y: number) => { const c = at(x, y); return Math.abs(c[0] - bg[0]) + Math.abs(c[1] - bg[1]) + Math.abs(c[2] - bg[2]) < 110; };
    const free = (x: number, y: number) => own.has(y * w + x) || isBg(x, y);
    // Colore del testo: il pixel più lontano dal fondo
    let far = 0, fg = [0, 0, 0];
    for (const i of l.ink) { const x = i % pageW - fig.l, y = ((i / pageW) | 0) - fig.t; if (x < 0 || y < 0 || x >= w || y >= h) continue; const c = at(x, y), d = Math.abs(c[0] - bg[0]) + Math.abs(c[1] - bg[1]) + Math.abs(c[2] - bg[2]); if (d > far) { far = d; fg = c; } }
    // Spazio libero: il riquadro della scritta si allarga finché trova altro inchiostro (bordo, linea, un'altra scritta)
    const grow = { l: x0, t: y0, r: x1 - 1, b: y1 - 1 };
    const colFree = (x: number) => { for (let y = grow.t; y <= grow.b; y++) if (!free(x, y)) return false; return true; };
    const rowFree = (y: number) => { for (let x = grow.l; x <= grow.r; x++) if (!free(x, y)) return false; return true; };
    const maxX = Math.max(size * 4, (box.r - box.l) * 0.4), maxY = size * 1.4;
    let goL = true, goR = true, goT = true, goB = true;
    for (let s = 0; s < Math.max(maxX, maxY) && (goL || goR || goT || goB); s++) {
      if (goL) goL = s < maxX && grow.l > 1 && colFree(grow.l - 1) && (grow.l--, true);
      if (goR) goR = s < maxX && grow.r < w - 2 && colFree(grow.r + 1) && (grow.r++, true);
      if (goT) goT = s < maxY && grow.t > 1 && rowFree(grow.t - 1) && (grow.t--, true);
      if (goB) goB = s < maxY && grow.b < h - 2 && rowFree(grow.b + 1) && (grow.b++, true);
    }
    return { l, text, own, bg, fg, size, grow, box };
  });
  // Due scritte vicine si dividono lo spazio a metà
  for (const a of jobs) for (const b of jobs) {
    if (a === b || !inter(a.grow, b.grow)) continue;
    if (a.box.b <= b.box.t) { const m = (a.box.b + b.box.t) / 2; a.grow.b = Math.min(a.grow.b, m); b.grow.t = Math.max(b.grow.t, m); }
    else if (a.box.r <= b.box.l) { const m = (a.box.r + b.box.l) / 2; a.grow.r = Math.min(a.grow.r, m); b.grow.l = Math.max(b.grow.l, m); }
  }
  for (const j of jobs) for (const p of j.own) { const i = p * 4; data[i] = j.bg[0]; data[i + 1] = j.bg[1]; data[i + 2] = j.bg[2]; }
  const p = pen(img), ctx = p.ctx;
  const family = serif ? 'Cambria, Caladea, "Times New Roman", "Liberation Serif", serif' : 'Arial, "Liberation Sans", sans-serif';
  for (const j of jobs) {
    const pad = Math.max(1, j.size * 0.1), W = j.grow.r - j.grow.l - 2 * pad, H = j.grow.b - j.grow.t;
    const set = (s: number) => { ctx.font = `${j.l.bold ? 'bold ' : ''}${s}px ${family}`; };
    const fit = (max: number) => { const r: string[] = []; let cur = ''; for (const q of j.text.split(/\s+/)) { const n = cur ? cur + ' ' + q : q; if (cur && ctx.measureText(n).width > max) { r.push(cur); cur = q; } else cur = n; } if (cur) r.push(cur); return r; };
    const own = j.box.r - j.box.l;
    let best: { size: number; rows: string[] } | null = null;
    for (let size = j.size; ; size *= 0.96) {
      set(size);
      // Prima nella larghezza della scritta originale, poi in quella libera
      for (const max of [Math.min(W, own * 1.04), Math.min(W, own * 1.3), W]) {
        const rows = fit(max), wide = Math.max(...rows.map(r => ctx.measureText(r).width));
        if (wide <= W + 1 && rows.length * size * 1.12 <= H + size * 0.2) { best = { size, rows }; break; }
      }
      if (best) break;
      if (size < j.size * 0.55) { best = { size, rows: fit(W) }; break; }
    }
    const { size, rows } = best!;
    set(size);
    const step = size * 1.12, cx = (j.box.l + j.box.r) / 2, top = j.grow.t, bot = j.grow.b - rows.length * step;
    let y = Math.min(Math.max((j.box.t + j.box.b) / 2 - rows.length * step / 2, top), Math.max(top, bot));
    ctx.fillStyle = `rgb(${j.fg.join(',')})`; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    for (const r of rows) {
      const tw = ctx.measureText(r).width;
      const x = j.l.center ? cx - tw / 2 : j.box.l;
      ctx.fillText(r, Math.min(Math.max(x, j.grow.l + pad), Math.max(j.grow.l + pad, j.grow.r - pad - tw)), y + step * 0.8); y += step;
    }
  }
  return p.result();
}

function clamp(v: number, a: number, b: number) { return Math.max(a, Math.min(b, Math.floor(v))); }
