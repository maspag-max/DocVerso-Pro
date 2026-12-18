/**
 * Formule fisse di norme, rapporti e articoli (inglese → italiano): "Annex A (informative)", "Table 3 — …",
 * "Note 1 to entry:", "[SOURCE: …]", "Key", "Scope"… Il traduttore generico le rende ogni volta in modo diverso
 * ("Chiave", "Clausola 5", "Ambito"): qui hanno una forma sola, quella delle norme italiane.
 */

const WHOLE: Record<string, string> = {
  contents: 'Sommario', 'table of contents': 'Sommario', page: 'Pagina', foreword: 'Premessa', 'european foreword': 'Premessa europea', introduction: 'Introduzione',
  scope: 'Scopo e campo di applicazione', 'normative references': 'Riferimenti normativi', 'terms and definitions': 'Termini e definizioni',
  'terms, definitions and abbreviated terms': 'Termini, definizioni e abbreviazioni', 'terms, definitions, symbols and abbreviated terms': 'Termini, definizioni, simboli e abbreviazioni',
  'terms, definitions and symbols': 'Termini, definizioni e simboli', 'symbols and abbreviated terms': 'Simboli e abbreviazioni', 'abbreviated terms': 'Abbreviazioni', abbreviations: 'Abbreviazioni',
  bibliography: 'Bibliografia', references: 'Riferimenti bibliografici', key: 'Legenda', general: 'Generalità', yes: 'Sì', no: 'No', start: 'Inizio', end: 'Fine', stop: 'Arresto',
  'international standard': 'Norma internazionale', 'european standard': 'Norma europea', 'technical specification': 'Specifica tecnica', 'technical report': 'Rapporto tecnico',
  clause: 'Punto', subclause: 'Punto', 'clause/subclause': 'Punto', informative: 'informativo', normative: 'normativo', 'n/a': 'n.a.', 'not applicable': 'Non applicabile',
  'all rights reserved': 'Tutti i diritti riservati', units: 'Unità', unit: 'Unità', symbol: 'Simbolo', 'see note': 'Vedere nota', severity: 'Gravità', exposure: 'Esposizione', avoidance: 'Evitabilità', occurrence: 'Occorrenza',
  origin: 'Origine', 'potential consequences': 'Conseguenze potenziali', requirements: 'Requisiti', requirement: 'Requisito', 'information for use': "Informazioni per l'uso",
  // Pericoli (ISO 12100) e conseguenze: di solito celle di tabella senza contesto
  crushing: 'Schiacciamento', shearing: 'Cesoiamento', 'cutting or severing': 'Taglio o sezionamento', entanglement: 'Impigliamento', 'drawing-in or trapping': 'Trascinamento o intrappolamento', impact: 'Urto',
  'stabbing or puncture': 'Perforazione o puntura', 'friction, abrasion': 'Attrito, abrasione', 'friction or abrasion': 'Attrito o abrasione', 'high-pressure fluid/gas injection or ejection': 'Iniezione o eiezione di fluido/gas ad alta pressione',
  mechanical: 'Meccanico', electrical: 'Elettrico', thermal: 'Termico', noise: 'Rumore', vibration: 'Vibrazioni', radiation: 'Radiazioni', ergonomic: 'Ergonomico',
  // Parti del corpo
  chest: 'Torace', face: 'Viso', neck: 'Collo', pelvis: 'Bacino', temple: 'Tempia', abdomen: 'Addome', 'back and shoulders': 'Schiena e spalle', 'skull and forehead': 'Cranio e fronte', 'middle of forehead': 'Centro della fronte', 'hands and fingers': 'Mani e dita', 'thighs and knees': 'Cosce e ginocchia', 'lower legs': 'Gambe', 'upper leg': 'Coscia', 'lower leg': 'Gamba', kneecap: 'Rotula', sternum: 'Sterno', 'upper arm': 'Braccio', 'lower arm': 'Avambraccio', 'lower arms': 'Avambracci', 'upper arms and elbow joints': 'Braccia e gomiti', 'lower arms and wrist joints': 'Avambracci e polsi',
  mandatory: 'Obbligatorio', optional: 'Facoltativo', conditional: 'Condizionato', none: 'Nessuno',
};
const ID = '(?:[A-Z]{1,2}\\.\\d{1,3}|\\d{1,3}(?:\\.\\d{1,3})*|[A-Z]{1,2}\\d?)';
const kind: Record<string, string> = { table: 'Tabella', figure: 'Figura', formula: 'Formula', equation: 'Equazione', annex: 'Allegato', appendix: 'Appendice', clause: 'Punto', subclause: 'Punto', part: 'Parte', chapter: 'Capitolo', section: 'Sezione', step: 'Passo' };
const status = (s: string) => (/^inf/i.test(s) ? '(informativo)' : '(normativo)');

const CODES = /^[\s©\d:().,;\/+–—-]*(?:(?:UNI|EN|ISO|IEC|CEI|CEN|CENELEC|TS|TR|AMD|PL(?: [a-e])?|SIL|HFT|PFH|en)(?!\p{L})[\s\d:().,;\/+–—-]*)+$/u;

/** Una frase con parti fisse: [before] e [after] sono già in italiano, [core] va ancora tradotto ('' = niente). */
export interface Fixed { before: string; core: string; after: string }
const all = (s: string): Fixed => ({ before: s, core: '', after: '' });
const sameCaps = (src: string, it: string) => (src.length > 1 && src === src.toUpperCase() && /\p{L}/u.test(src) ? it.toUpperCase() : /^\p{Ll}/u.test(src) ? it[0].toLowerCase() + it.slice(1) : it);

export function fixedPhrase(text: string): Fixed | null {
  const t = text.trim().replace(/ {2,}/g, ' ');
  // Solo sigle e numeri di norme ("UNI EN ISO 12100:2010", "PL d"): restano come sono
  if (CODES.test(t)) return all(t);
  const w = t.match(/^(.*?)([:.]?)$/s)!;
  const hit = WHOLE[w[1].toLowerCase()];
  if (hit) return all(sameCaps(w[1], hit) + w[2]);
  let m: RegExpMatchArray | null;
  // Pallino o trattino d'elenco: la formula è quello che segue
  if ((m = t.match(/^([-—–•]\s*)(\S.*)$/))) { const f = fixedPhrase(m[2]); return f ? { ...f, before: m[1] + f.before } : null; }
  if ((m = t.match(/^(Minor|Moderate|Serious|Catastrophic)\s?\((\w{2})\)$/i))) return all(`${({ minor: 'Minore', moderate: 'Moderata', serious: 'Grave', catastrophic: 'Catastrofica' } as Record<string, string>)[m[1].toLowerCase()]} (${m[2]})`);
  if ((m = t.match(/^\((informative|normative)\)$/i))) return all(status(m[1]));
  // Numero di punto + titolo fisso: "1 Scope", "3.1 General"
  if ((m = t.match(/^(\d{1,2}(?:\.\d{1,2})*|[A-Z](?:\.\d{1,2})+)(\s+)(\S.*)$/)) && WHOLE[m[3].toLowerCase()]) return all(m[1] + m[2] + WHOLE[m[3].toLowerCase()]);
  if ((m = t.match(new RegExp(`^(Annex|Appendix) ([A-Z]{1,2})(?:\\s*\\((informative|normative)\\))?(\\s*[—–:-]?\\s*)(.*)$`, 'i'))) && (m[3] || !m[5] || /[—–:]/.test(m[4])))
    return { before: `${sameCaps(m[1], kind[m[1].toLowerCase()])} ${m[2]}${m[3] ? ' ' + status(m[3]) : ''}${m[5] ? m[4] || ' ' : ''}`, core: m[5], after: '' };
  if ((m = t.match(new RegExp(`^(Table|Figure|Formula|Equation|Clause|Subclause|Part|Chapter|Section|Step) (${ID})(\\s*\\((?:continued|concluded)\\))?([.,;:]?)$`, 'i'))))
    return all(`${sameCaps(m[1], kind[m[1].toLowerCase()])} ${m[2]}${m[3] ? ' (continua)' : ''}${m[4]}`);
  if ((m = t.match(new RegExp(`^(Table|Figure|Fig\\.|Part) (${ID})(\\s*\\((?:continued|concluded)\\))?(\\s*[—–:-]\\s*|\\.\\s+)(\\S.*)$`, 'i'))))
    return { before: `${sameCaps(m[1], kind[m[1].toLowerCase()] ?? 'Fig.')} ${m[2]}${m[3] ? ' (continua)' : ''}${m[4]}`, core: m[5], after: '' };
  if ((m = t.match(/^Note\s*(\d+)?\s*to entry\s*[:.]?\s*(.*)$/i))) return { before: `Nota${m[1] ? ' ' + m[1] : ''} alla voce: `, core: m[2], after: '' };
  if ((m = t.match(/^NOTE(?:\s?(\d{1,2}))?(?=[\s:]|$)([:.]?\s*)(.*)$/))) return { before: `NOTA${m[1] ? ' ' + m[1] : ''}${m[3] ? m[2] || ' ' : ''}`, core: m[3], after: '' };
  if ((m = t.match(/^EXAMPLE(?:\s(\d{1,2}))?(?=[\s:]|$)([:.]?\s*)(.*)$/))) return { before: `ESEMPIO${m[1] ? ' ' + m[1] : ''}${m[3] ? m[2] || ' ' : ''}`, core: m[3], after: '' };
  if ((m = t.match(/^\[?SOURCE:\s*(.*?)(\]?)$/))) {
    const q = m[1].match(/^(.*?)(,?\s*modified)(\s*[—–-]+\s*)(.+)$/i);
    const body = (s: string) => s.replace(/\bmodified\b/g, 'modificata').replace(/\bClause\b/g, 'punto').replace(/\bTable\b/g, 'Tabella');
    const open = t.startsWith('[') ? '[FONTE: ' : 'FONTE: ';
    return q ? { before: open + body(q[1]) + ', modificata' + q[3], core: q[4], after: m[2] } : /^[^a-z]*(?:[a-z]+[^a-z]*){0,4}$/.test(m[1]) ? { before: open + body(m[1]) + m[2], core: '', after: '' } : { before: open, core: m[1], after: m[2] };
  }
  if ((m = t.match(/^(.{0,30}?)([—–-]?\s*)All rights reserved(\.?)$/i))) return all(`${m[1]}${m[2]}Tutti i diritti riservati${m[3]}`);
  return null;
}

/** "la clausola 5.2" → "il punto 5.2", con la preposizione giusta. */
const PREP: Record<string, string> = { la: 'il', della: 'del', alla: 'al', dalla: 'dal', nella: 'nel', sulla: 'sul', le: 'i', delle: 'dei', alle: 'ai', dalle: 'dai', nelle: 'nei', sulle: 'sui', una: 'un', questa: 'questo', ciascuna: 'ciascun', ogni: 'ogni', tale: 'tale' };
const TABLE: Record<string, string> = { il: 'la', del: 'della', nel: 'nella', al: 'alla', dal: 'dalla', sul: 'sulla', un: 'una' };
export function polishItalian(s: string): string {
  return s
    // "Table C.2" reso come mobile
    .replace(/(?<!\p{L})(?:(il|del|nel|al|dal|sul|un)(\s+))?tavolo (?=(?:[A-Z]{1,2}\.)?\d)/giu, (m, art: string | undefined, sp: string) => {
      const a = art ? TABLE[art.toLowerCase()] : '';
      return (art ? (/^\p{Lu}/u.test(art) ? a[0].toUpperCase() + a.slice(1) : a) + sp : '') + (/Tavolo/.test(m) ? 'Tabella ' : 'tabella ');
    })
    .replace(/(?<![\p{L}])(?:(la|della|alla|dalla|nella|sulla|le|delle|alle|dalle|nelle|sulle|una|questa|ciascuna)(\s+))?((?:sotto)?clausol)(a|e)(?![\p{L}])/giu, (_, art: string | undefined, sp: string, stem: string, end: string) => {
      const noun = end.toLowerCase() === 'a' ? 'punto' : 'punti';
      const a = art ? PREP[art.toLowerCase()] : '';
      const A = art && /^\p{Lu}/u.test(art) ? a[0].toUpperCase() + a.slice(1) : a;
      return (art ? A + sp : '') + (!art && /^\p{Lu}/u.test(stem) ? noun[0].toUpperCase() + noun.slice(1) : noun);
    })
    // Dopo "punto" i participi femminili più frequenti
    .replace(/(punt[oi] [\d.A-Z]+ (?:è|sono|può essere) \p{L}+)a\b/gu, '$1o')
    .replace(/\bnota (\d+) (?:all['’]ingresso|all['’]entrata|per (?:l['’]ingresso|la voce))/gi, 'nota $1 alla voce');
}
