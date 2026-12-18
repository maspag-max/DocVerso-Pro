/**
 * Riconoscimento del testo (OCR) delle pagine scansionate e delle foto, con Tesseract.js.
 * Motore e lingue sono serviti dall'app stessa: le immagini non escono dal computer.
 */
import { createWorker, type Worker } from 'tesseract.js';
import type { Ocr, Raster } from './pdf/pdfToWord';
import { detectLanguage } from './translate';
import { ocrLangs, prepareForOcr, recognizeWithRescue } from './ocr-words';

export const ocrAvailable = true;

const base = import.meta.env.BASE_URL + 'tesseract/';
/** Lettori in parallelo: uno ogni due processori, al massimo tre (ognuno occupa circa 200 MB). */
export const OCR_WORKERS = Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
interface Slot { worker: Worker; langs: string; busy: boolean }
const slots: Slot[] = [];
const waiting: (() => void)[] = [];

async function start(langs: string): Promise<Worker> {
  return createWorker(langs.split('+'), 1, {
    workerPath: new URL(base + 'worker.min.js', location.href).href,
    corePath: new URL(base, location.href).href,
    langPath: new URL(base + 'lang', location.href).href,
    gzip: true,
    workerBlobURL: false,
  });
}

/** Un lettore libero con le lingue giuste (se serve lo avvia); [release] lo restituisce. */
let starting = 0;
async function acquire(langs: string, status?: (m: string) => void): Promise<Slot> {
  for (;;) {
    const ready = slots.find(s => !s.busy && s.langs === langs);
    if (ready) { ready.busy = true; return ready; }
    const old = slots.find(s => !s.busy);
    if (old) { slots.splice(slots.indexOf(old), 1); await old.worker.terminate(); }
    if (slots.length + starting < OCR_WORKERS) {
      if (!slots.length) status?.('Preparazione del riconoscimento del testo…');
      starting++;
      try { const s = { worker: await start(langs), langs, busy: true }; slots.push(s); return s; } finally { starting--; }
    }
    await new Promise<void>(r => waiting.push(r));
  }
}
function release(s: Slot) { s.busy = false; waiting.shift()?.(); }

function toCanvas(r: Raster, block = false): HTMLCanvasElement {
  const img = prepareForOcr(r.crop(0, 0, r.width, r.height), block);
  const c = document.createElement('canvas');
  c.width = r.width; c.height = r.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data) as Uint8ClampedArray<ArrayBuffer>, img.width, img.height), 0, 0);
  return c;
}

/** OCR per la lingua del documento [docLang] (codice ISO, o "auto": la si capisce dalla prima pagina letta). */
export function getOcr(docLang: string, status?: (m: string) => void): Ocr {
  let lang = docLang;
  return async (r: Raster, block) => {
    const slot = await acquire(ocrLangs(lang), status);
    const c = toCanvas(r, block);
    try {
      const w = slot.worker;
      const words = await recognizeWithRescue(r.width, r.height, r.pixels(), async zone => {
        await w.setParameters({ tessedit_pageseg_mode: (zone ? '6' : '3') as any });
        const res = await w.recognize(c, zone ? { rectangle: zone } : {}, { blocks: true, text: false });
        return res.data.blocks as any;
      }, block);
      if (lang === 'auto' && words.length > 60) lang = detectLanguage(words.map(x => x.text).join(' ')) ?? lang;
      return words;
    } finally {
      c.width = c.height = 0;
      release(slot);
    }
  };
}

/** Chiude i lettori (circa 200 MB l'uno): la traduzione accurata ha bisogno di tutta la memoria. */
export async function closeOcr() {
  await Promise.all(slots.splice(0).map(s => s.worker.terminate()));
}
