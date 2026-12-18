/**
 * Traduzione "con Claude": DocVerso scrive in un file di testo le frasi del documento, numerate; l'utente le fa
 * tradurre a Claude (o a chi vuole) e ridà il file a DocVerso, che le rimette al loro posto nel Word.
 * È l'unico caso in cui il testo esce dal computer, e lo porta fuori l'utente, non l'app.
 */
import type { TranslateBatch } from './pdf/pdfToWord';
import { languageName } from './translate';

const mark = (n: number) => `[[${n}]]`;
/** Impronta del documento: riconosce una traduzione che appartiene a un altro file. */
function fingerprint(texts: string[]): string {
  let h = 2166136261;
  for (const t of texts) for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(36).toUpperCase() + '-' + texts.length;
}

export function exportText(texts: string[], to: string): string {
  const lang = languageName(to).toLowerCase();
  return `ISTRUZIONI PER CLAUDE
Traduci in ${lang} tutte le righe numerate qui sotto e restituisci un file di testo (.txt) completo, dalla prima all'ultima riga, senza fermarti a metà e senza riassumere.
- Ogni riga comincia con il suo numero fra doppie parentesi quadre, per esempio ${mark(1)}: lascialo identico, una riga tradotta per ogni numero, nello stesso ordine.
- Le righe sono i paragrafi, le celle di tabella e le etichette delle figure di un solo documento: usa sempre gli stessi termini per le stesse cose, con la terminologia tecnica ufficiale${to === 'it' ? ' (norme UNI, D.Lgs. 81/2008, regolamento macchine; "shall" = "deve", "should" = "dovrebbe", "may" = "può"; Clause = punto, Annex = Allegato, Key = Legenda, risk assessment = valutazione del rischio)' : ''}.
- Il testo viene da un riconoscimento automatico: correggi gli errori evidenti (lettere scambiate, parole attaccate o spezzate) prima di tradurre.
- Numeri, sigle, codici, riferimenti a norme e unità di misura restano come sono. Non aggiungere note o commenti.
- Le etichette di tabelle e figure devono restare brevi come l'originale.
Documento ${fingerprint(texts)}

${texts.map((t, i) => `${mark(i + 1)} ${t.replace(/\s*\n\s*/g, ' ')}`).join('\n')}
`;
}

/** Righe "[[n]] testo" → traduzioni (le righe senza numero continuano quella prima). */
export function parseText(text: string, count: number): Map<number, string> {
  const out = new Map<number, string>();
  let cur = 0;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:[-*>]\s*)?(?:\*\*)?\[\[\s*(\d+)\s*\]\](?:\*\*)?\s?(.*)$/);
    if (m) { cur = +m[1]; if (cur >= 1 && cur <= count && m[2].trim()) out.set(cur - 1, m[2].trim()); else cur = 0; continue; }
    const t = raw.trim();
    if (cur && t && !/^```/.test(t) && out.has(cur - 1)) out.set(cur - 1, out.get(cur - 1)! + ' ' + t); else if (!t) cur = 0;
  }
  return out;
}

/** Chiede la traduzione all'utente; le righe che mancano passano dal traduttore automatico [fallback]. */
export function assistantTranslate(name: string, to: string, fallback: TranslateBatch): TranslateBatch {
  return async (texts, progress) => {
    const got = await ask(name, texts, to);
    const missing = texts.map((_, i) => i).filter(i => !got.has(i));
    if (missing.length) (await fallback(missing.map(i => texts[i]), progress)).forEach((t, k) => got.set(missing[k], t));
    return texts.map((t, i) => got.get(i) ?? t);
  };
}

function ask(name: string, texts: string[], to: string): Promise<Map<number, string>> {
  return new Promise((resolve, reject) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'pwd assistant';
    const n = texts.length.toLocaleString('it-IT');
    dlg.innerHTML = `<form method="dialog">
      <h3>Traduzione con Claude</h3>
      <p>Il documento è pronto: mancano le ${n} frasi tradotte. Lascia aperta questa finestra.</p>
      <ol>
        <li><button type="button" class="small" data-a="save">Scarica il testo da tradurre</button></li>
        <li>In Claude, in una nuova chat, allega il file e scrivi: <code>Segui le istruzioni nel file e ridammi il file tradotto</code></li>
        <li>Scarica il file tradotto e portalo qui: <label class="small pickbtn">Scegli il file tradotto<input type="file" accept=".txt,.md,text/plain" multiple hidden></label></li>
      </ol>
      <p class="note">Così il testo del documento esce dal computer. Per documenti riservati o protetti da copyright controlla prima di poterlo fare.</p>
      <p class="state" role="status"></p>
      <div class="row"><button type="button" class="small" data-a="go" disabled>Crea il Word</button><button value="no" class="small ghost" formnovalidate>Annulla</button></div>
    </form>`;
    document.body.append(dlg);
    const state = dlg.querySelector<HTMLElement>('.state')!, go = dlg.querySelector<HTMLButtonElement>('[data-a=go]')!;
    const got = new Map<number, string>();
    let done = false;
    dlg.querySelector('[data-a=save]')!.addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([exportText(texts, to)], { type: 'text/plain;charset=utf-8' }));
      a.download = `${name} - testo da tradurre.txt`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    });
    dlg.querySelector('input')!.addEventListener('change', async e => {
      const input = e.target as HTMLInputElement;
      let other = false;
      for (const f of Array.from(input.files ?? [])) {
        const t = await f.text();
        const id = t.match(/Documento ([0-9A-Z]+-\d+)/)?.[1];
        if (id && id !== fingerprint(texts)) { other = true; continue; }
        parseText(t, texts.length).forEach((v, k) => got.set(k, v));
      }
      input.value = '';
      const miss = texts.length - got.size;
      const long = [...got].filter(([k]) => /\p{Ll}{4,} \p{Ll}{4,}/u.test(texts[k])), same = long.filter(([k, v]) => v === texts[k]).length;
      const raw = long.length > 0 && same > long.length * 0.5;
      state.textContent = !got.size ? (other ? 'Questo file è la traduzione di un altro documento.' : 'In questo file non trovo le righe numerate [[1]], [[2]]…: è quello tradotto da Claude?')
        : raw ? 'Questo file non è ancora tradotto: è il testo originale.'
        : miss === 0 ? 'Ci sono tutte le frasi.' : `Trovate ${got.size.toLocaleString('it-IT')} frasi su ${n}. Puoi aggiungere un altro file, oppure continuare: quelle che mancano le traduce il traduttore automatico.`;
      if (raw) got.clear();
      go.disabled = !got.size;
    });
    go.addEventListener('click', () => { done = true; dlg.close(); });
    dlg.addEventListener('close', () => { dlg.remove(); if (done) resolve(got); else reject(new Error('Traduzione annullata.')); });
    dlg.showModal();
  });
}
