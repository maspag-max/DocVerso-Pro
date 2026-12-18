package it.spagnuolo.docverso.engine

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Traduce il contenuto di un documento mantenendone la struttura: paragrafi, tabelle, stili.
 * [raw] traduce un testo (il motore vero sta fuori: nel browser è Bergamot).
 * Codici, numeri, linee da compilare (____) e caselle (☐) non passano dal traduttore.
 */
class DocTranslator(private val raw: (String) -> String) {

    private val cache = HashMap<String, String>()

    /** Parti da non tradurre: linee da compilare, puntini, tabulazioni, caselle, trattini lunghi. */
    private val keep = Regex("_{3,}|\\.{4,}|\\t|[☐☑☒□■✓✔✗]|-{3,}")
    private val wordy = Regex("\\p{L}{2,}")

    fun text(s: String): String {
        if (s.isBlank()) return s
        if (!keep.containsMatchIn(s)) return chunk(s)
        val out = StringBuilder()
        var last = 0
        for (m in keep.findAll(s)) {
            out.append(chunk(s.substring(last, m.range.first)))
            out.append(m.value)
            last = m.range.last + 1
        }
        out.append(chunk(s.substring(last)))
        return out.toString()
    }

    /** Un pezzo senza parti protette: spazi ai lati conservati, maiuscolo trattato a parte. */
    private fun chunk(s: String): String {
        if (s.isBlank() || !translatable(s)) return s
        val lead = s.takeWhile { it.isWhitespace() }
        val trail = s.takeLastWhile { it.isWhitespace() }
        val core = s.trim()
        val t = cache.getOrPut(core) {
            val letters = core.filter { it.isLetter() }
            // TUTTO MAIUSCOLO: il traduttore lavora meglio sul testo normale, poi si rimette maiuscolo
            val caps = letters.length > 3 && letters.count { it.isUpperCase() } >= letters.length * 0.8f
            val src = if (caps) core.lowercase().replaceFirstChar { it.uppercase() } else core
            val res = runCatching { raw(src) }.getOrNull()?.takeIf { it.isNotBlank() } ?: core
            if (caps) res.uppercase() else res
        }
        return lead + t + trail
    }

    /** C'è almeno una parola vera? (codici come "SPGMSM70S08A509E" o "90.44.6" restano come sono) */
    private fun translatable(s: String): Boolean =
        s.split(Regex("\\s+")).any { w -> val c = w.trim { !it.isLetterOrDigit() }; c.length >= 2 && c.none { it.isDigit() } && wordy.matches(c) }

    // ------------------------------------------------------------------ contenuti delle pagine

    fun items(list: List<DocItem>): List<DocItem> = list.map { item(it) }

    fun item(i: DocItem): DocItem = when (i) {
        is DocItem.Text -> i.copy(text = i.text.split('\n').joinToString("\n") { text(it) })
        is DocItem.Table -> i.copy(rows = i.rows.map { r -> r.map { c -> c.split('\n').joinToString("\n") { text(it) } } })
        is DocItem.Image -> i
        is DocItem.ExactPage -> exact(i)
    }

    /**
     * Pagina esatta tradotta. Il margine inferiore si riduce quasi a zero: le posizioni restano quelle
     * dell'originale (sono misurate dall'alto), ma se il testo tradotto prende una riga in più la pagina
     * ha spazio di riserva e la riga a piè di pagina non scivola sulla pagina dopo.
     */
    private fun exact(p: DocItem.ExactPage): DocItem.ExactPage {
        // Larghezza utile di ogni blocco: la colonna in cui sta (le fasce finiscono con SectionMark)
        val full = p.widthPt - p.marginL - p.marginR
        val widths = FloatArray(p.blocks.size) { full }
        var start = 0
        p.blocks.forEachIndexed { i, b ->
            if (b is DocItem.SectionMark) {
                var col = 0
                for (k in start until i) {
                    if (p.blocks[k] is DocItem.ColumnBreak) col++
                    widths[k] = b.cols.getOrNull(col) ?: full
                }
                start = i + 1
            }
        }
        // Testo che scorre (paragrafi di più righe): niente riduzione paragrafo per paragrafo, ma un'unica
        // riduzione per colonna (carattere e interlinea), così il testo tradotto occupa lo stesso spazio
        // Figure e immagini ferme sulla pagina: il testo non può spostarsi, quindi si stringe riga per riga.
        // Altrimenti il testo va a capo liberamente e, se serve, si adatta l'intera pagina (PageFit)
        val fixed = p.anchors.any { !it.behind && it.h > 8f && it.w > 8f }
        val out = p.blocks.mapIndexed { i, b ->
            when (b) {
                is DocItem.Para -> if (!fixed && b.frame == null && hanging(b)) para(if (b.firstLinePt != 0f) b else splitBullet(b)) else if (!fixed && b.pieces.size <= 1 && b.frame == null) para(b) else if (flowing(b, widths[i])) para(b) else wrapFit(fit(para(b), b, widths[i]), b, widths[i])
                is DocItem.Grid -> grid(b)
                else -> b
            }
        }.toMutableList()
        var from = 0
        for (i in 0..out.size) {
            val end = i == out.size || out[i] is DocItem.ColumnBreak || out[i] is DocItem.SectionMark
            if (!end) continue
            val idx = (from until i).filter { k -> (p.blocks[k] as? DocItem.Para)?.let { flowing(it, widths[k]) } == true }
            val grown = idx.sumOf { width((out[it] as DocItem.Para).pieces.flatMap { p -> p.runs }).toDouble() }
            val orig = idx.sumOf { width((p.blocks[it] as DocItem.Para).pieces.flatMap { p -> p.runs }).toDouble() }
            if (fixed && orig > 0 && grown > orig) {
                val f = (1.0 / kotlin.math.sqrt(grown / orig * 1.05)).toFloat().coerceIn(0.85f, 1f)
                for (k in idx) {
                    val q = out[k] as DocItem.Para
                    out[k] = q.copy(
                        linePt = q.linePt * f, beforePt = q.beforePt,
                        pieces = q.pieces.map { pc -> pc.copy(runs = pc.runs.map { r -> r.copy(sizePt = ((r.sizePt * f * 2f).roundToInt() / 2f).coerceAtLeast(4f)) }) },
                    )
                }
            }
            from = i + 1
        }
        return PageFit.fit(DocItem.ExactPage(p.widthPt, p.heightPt, p.marginL, p.marginT, p.marginR, min(p.marginB, 2f), out, p.anchors, p.boxes.map { b -> DocItem.TextBox(b.x, b.y, b.w, b.h, runs(b.runs), b.upward) }))
    }

    /** Paragrafo di testo che va a capo (più righe nell'originale), non un'etichetta o un pezzo di riga. */
    private fun flowing(b: DocItem.Para, usable: Float): Boolean {
        if (b.frame != null || b.align != DocItem.Align.LEFT || b.pieces.isEmpty()) return false
        // Un pezzo solo, o pallino/numero dell'elenco + testo
        val listItem = b.pieces.size == 2 && b.pieces[0].runs.sumOf { it.text.trim().length } <= 3
        if (b.pieces.size != 1 && !listItem) return false
        val last = b.pieces.last()
        return width(last.runs) > (usable - last.x - b.rightPt) * 1.15f
    }

    private fun para(p: DocItem.Para): DocItem.Para =
        // Il testo tradotto può essere più lungo: le righe in posizione fissa diventano libere di andare a capo
        p.copy(pieces = p.pieces.map { piece(it) }, frame = if (p.align == DocItem.Align.CENTER) p.frame else p.frame?.let { f -> floatArrayOf(f[0], f[1], max(f[2] * 1.4f, f[2] + 40f), f[3]) })

    /** Larghezza stimata di un testo, con le misure del suo carattere. */
    private fun width(rs: List<DocItem.Run>) = rs.sumOf { r -> (Widths.of(r.text, r.font, r.bold) * r.sizePt).toDouble() }.toFloat()

    /**
     * Righe con più pezzi affiancati (es. "INDIRIZZO: …   CAP: …   PROV: …"): se un pezzo tradotto non
     * sta più nel suo spazio, il carattere si riduce un poco (fino al 70%) per non spostare il resto.
     */
    private fun fit(t: DocItem.Para, orig: DocItem.Para, usable: Float): DocItem.Para {
        if (t.pieces.size < 2 || t.frame != null) return t
        val ps = t.pieces
        val out = ps.mapIndexed { k, pc ->
            val next = ps.getOrNull(k + 1)
            val avail = when {
                pc.align == DocItem.Align.RIGHT -> pc.x - (ps.getOrNull(k - 1)?.let { it.x + width(it.runs) } ?: 0f)
                next == null -> usable - pc.x
                next.align == DocItem.Align.RIGHT -> next.x - width(next.runs) - pc.x
                else -> next.x - pc.x
            } - 4f
            val need = width(pc.runs)
            val had = width(orig.pieces[k].runs)
            // Si riduce solo ciò che è cresciuto con la traduzione e non ci sta più
            if (need <= avail || need <= had || avail <= 0f) pc
            else {
                val f = (avail / need).coerceIn(0.7f, 1f)
                pc.copy(runs = pc.runs.map { r -> r.copy(sizePt = ((r.sizePt * f * 2f).roundToInt() / 2f).coerceAtLeast(4f)) })
            }
        }
        return t.copy(pieces = out)
    }

    /**
     * Paragrafo di un solo pezzo (anche su più righe): se il testo tradotto avrebbe bisogno di più righe
     * dell'originale, il carattere si riduce un poco (fino all'80%) perché resti nelle stesse righe e
     * non sposti in basso il resto della pagina. [lines] = righe dell'originale, se note.
     */
    private fun wrapFit(t: DocItem.Para, orig: DocItem.Para, usable: Float, lines: Int? = null): DocItem.Para {
        if (t.pieces.size != 1 || orig.pieces.size != 1 || t.frame != null) return t
        val pc = t.pieces[0]
        val avail = usable - (if (t.align == DocItem.Align.LEFT) pc.x else 0f) - t.rightPt
        if (avail <= 10f) return t
        val w0 = width(orig.pieces[0].runs); val w1 = width(pc.runs)
        if (w1 <= w0) return t
        val n0 = lines ?: kotlin.math.ceil(w0 * 0.98f / avail).toInt().coerceAtLeast(1)
        val n1 = kotlin.math.ceil(w1 / avail).toInt()
        if (n1 <= n0) return t
        val f = (n0 * avail * 0.96f / w1).coerceIn(0.8f, 1f)
        return t.copy(pieces = listOf(pc.copy(runs = pc.runs.map { r -> r.copy(sizePt = ((r.sizePt * f * 2f).roundToInt() / 2f).coerceAtLeast(4f)) })))
    }

    private fun piece(pc: DocItem.Piece): DocItem.Piece = pc.copy(runs = runs(pc.runs))

    /** Pezzi con stili diversi: se uno prevale si traduce la frase intera con quello stile, altrimenti pezzo per pezzo. */
    private fun runs(rs: List<DocItem.Run>): List<DocItem.Run> {
        if (rs.isEmpty()) return rs
        if (rs.size == 1) return listOf(rs[0].copy(text = text(rs[0].text)))
        val total = rs.sumOf { it.text.length }
        val main = rs.maxBy { it.text.length }
        return if (main.text.length >= total * 0.6f) listOf(main.copy(text = text(rs.joinToString("") { it.text })))
        else rs.map { it.copy(text = text(it.text)) }
    }

    private fun grid(g: DocItem.Grid): DocItem.Grid = g.copy(
        growRows = true, // le righe si allungano se il testo tradotto va a capo
        rows = g.rows.mapIndexed { r, row ->
            var col = 0
            row.copy(cells = row.cells.map { c ->
                val w = g.cols.subList(col.coerceAtMost(g.cols.size), (col + c.span).coerceAtMost(g.cols.size)).sum()
                val at = col
                col += c.span
                // Testo a metà altezza nell'originale: resta a metà anche se la riga si allunga
                val h = row.heightPt + (if (c.vMerge == 1) below(g, r, at) else 0f)
                val text = c.paras.sumOf { (it.beforePt + it.linePt).toDouble() }.toFloat()
                val first = c.paras.firstOrNull()
                val middle = c.vMerge != 2 && first != null && first.beforePt > 1.5f && abs(first.beforePt - (h - text)) < max(3f, first.linePt * 0.45f)
                val ps = if (middle) listOf(first!!.copy(beforePt = 0f)) + c.paras.drop(1) else c.paras
                c.copy(paras = paragraphs(align(ps, w), w).map { wordFit(para(it), w) }, middle = middle)
            })
        },
    )

    /** Altezza delle righe sotto [r] che continuano la cella unita nella colonna [at]. */
    private fun below(g: DocItem.Grid, r: Int, at: Int): Float {
        var sum = 0f
        for (k in r + 1 until g.rows.size) {
            var col = 0
            if (g.rows[k].cells.none { c -> (col == at && c.vMerge == 2).also { col += c.span } }) break
            sum += g.rows[k].heightPt
        }
        return sum
    }

    /** Se la parola più lunga non sta nella cella, il carattere si riduce quanto basta (non si spezzano le parole). */
    private fun wordFit(p: DocItem.Para, w: Float): DocItem.Para {
        val pc = p.pieces.lastOrNull() ?: return p
        if (p.pieces.size > 2) return p
        val avail = w - 2f - (if (p.align == DocItem.Align.LEFT) pc.x else 0f) - max(0f, p.rightPt)
        val longest = pc.runs.maxOfOrNull { r -> r.text.split(' ', '-', '/').maxOfOrNull { Widths.of(it, r.font, r.bold) * r.sizePt } ?: 0f } ?: 0f
        if (avail <= 6f || longest <= avail) return p
        val f = (avail / longest).coerceAtLeast(0.6f)
        return p.copy(linePt = p.linePt * max(f, 0.8f), pieces = p.pieces.map { q -> q.copy(runs = q.runs.map { it.copy(sizePt = (kotlin.math.floor(it.sizePt * f * 2f) / 2f).coerceAtLeast(4f)) }) })
    }

    private val bullet = ExactLayout.marker
    private val bulletStart = Regex("^([-–—•▪]|[a-z]\\)|\\d{1,2}\\)) +(?=\\S)")

    /**
     * Le righe di una cella → i suoi paragrafi: una riga continua la precedente se quella arrivava fino al bordo
     * (la parola dopo non ci sarebbe stata); pallini, spazi vuoti e righe corte cominciano un paragrafo nuovo.
     */
    private fun paragraphs(ps: List<DocItem.Para>, w: Float): List<DocItem.Para> {
        if (ps.any { it.frame != null } || ps.size < 2 && ps.none { it.pieces.size == 1 && bulletStart.containsMatchIn(it.pieces[0].runs.joinToString("") { r -> r.text }) }) return ps
        val out = ArrayList<DocItem.Para>()
        var lastLine: DocItem.Para? = null
        for (p0 in ps) {
            val p = splitBullet(p0)
            val prev = out.lastOrNull(); val ll = lastLine
            val starts = p.pieces.size == 2 && bullet.matches(p.pieces[0].runs.joinToString("") { it.text }.trim())
            val plain = p.pieces.size == 1
            val join = prev != null && ll != null && plain && !starts && prev.align == p.align &&
                (prev.pieces.size == 1 || prev.pieces.size == 2 && bullet.matches(prev.pieces[0].runs.joinToString("") { it.text }.trim())) &&
                p.beforePt < p.linePt * 0.45f && abs(size(p) - size(ll)) <= max(1.2f, size(ll) * 0.22f) && run {
                    val end = (if (p.align == DocItem.Align.LEFT) ll.pieces.last().x else 0f) + width(ll.pieces.last().runs)
                    val word = p.pieces[0].runs.firstOrNull()?.let { r -> Widths.of(r.text.trim().substringBefore(' '), r.font, r.bold) * r.sizePt } ?: 0f
                    // Margine interno della cella: quello dell'originale a sinistra vale anche a destra
                    val tail = ll.pieces.last().runs.lastOrNull()?.text?.trimEnd()?.lastOrNull()
                    // Minuscola dopo una riga senza punteggiatura finale: la frase continua
                    val goesOn = p.pieces[0].runs.firstOrNull()?.text?.trimStart()?.firstOrNull()?.isLowerCase() == true && tail != null && tail !in ".;:"
                    val inner = if (p.align == DocItem.Align.LEFT) min(p.pieces[0].x, 6f) else 4f
                    goesOn || end + word * 0.95f + 1.5f > w - inner || ll.pieces.last().runs.lastOrNull()?.text?.trimEnd()?.endsWith("-") == true
                }
            if (!join) out += p
            else {
                val body = prev!!.pieces.last()
                val runs = ArrayList(body.runs)
                val last = runs.removeAt(runs.size - 1)
                val t = last.text.trimEnd()
                val next = p.pieces[0].runs.firstOrNull()?.text?.trimStart()?.firstOrNull()
                runs += when {
                    t.endsWith("-") && t.length > 1 && next?.isLowerCase() == true -> last.copy(text = if (ExactLayout.compound.containsMatchIn(t)) t else t.dropLast(1))
                    t.endsWith("/") -> last.copy(text = t)
                    else -> last.copy(text = "$t ")
                }
                runs += p.pieces[0].runs
                out[out.size - 1] = prev.copy(pieces = prev.pieces.dropLast(1) + body.copy(runs = merge(runs)))
            }
            lastLine = p
        }
        return out.map { p -> uniform(p) }
    }

    private fun size(p: DocItem.Para) = p.pieces.lastOrNull()?.runs?.maxOfOrNull { it.sizePt } ?: 0f

    /** Un paragrafo nato da più righe misurate una per una: un corpo solo (il più usato). */
    private fun uniform(p: DocItem.Para): DocItem.Para {
        val runs = p.pieces.lastOrNull()?.runs ?: return p
        val main = runs.filter { it.raisePt == 0f }.groupBy { it.sizePt }.maxByOrNull { e -> e.value.sumOf { it.text.length } }?.key ?: return p
        return p.copy(pieces = p.pieces.dropLast(1).map { q -> q.copy(runs = q.runs.map { it.copy(sizePt = main) }) } +
            p.pieces.last().copy(runs = merge(runs.map { if (it.raisePt == 0f) it.copy(sizePt = main) else it })))
    }

    /** Elenco, titolo numerato o nota: il segno e il suo testo (che può andare a capo con il rientro). */
    private fun hanging(p: DocItem.Para) = p.align == DocItem.Align.LEFT && when (p.pieces.size) {
        1 -> p.firstLinePt == 0f && bulletStart.containsMatchIn(p.pieces[0].runs.joinToString("") { it.text })
        2 -> p.pieces[1].align == DocItem.Align.LEFT && bullet.matches(p.pieces[0].runs.joinToString("") { it.text }.trim())
        else -> false
    }

    /**
     * Righe di una cella centrate (o tutte allineate a sinistra): misurate una per una qualcuna sembra diversa.
     * Si decide per la cella intera.
     */
    private fun align(ps: List<DocItem.Para>, w: Float): List<DocItem.Para> {
        if (ps.size < 2 || ps.any { it.pieces.size != 1 || it.firstLinePt != 0f || bulletStart.containsMatchIn(it.pieces[0].runs.joinToString("") { r -> r.text }) }) return ps
        val left = ps.map { p -> val n = width(p.pieces[0].runs); when (p.align) { DocItem.Align.CENTER -> (w - n) / 2f; DocItem.Align.RIGHT -> w - p.rightPt - n; else -> p.pieces[0].x } }
        val mid = ps.indices.map { left[it] + width(ps[it].pieces[0].runs) / 2f }
        fun dev(a: List<Float>): Float { val m = a.sorted()[a.size / 2]; return a.map { abs(it - m) }.max() }
        val size = size(ps[0])
        return when {
            dev(mid) < size * 0.75f && dev(mid) < dev(left) -> ps.map { p -> p.copy(align = DocItem.Align.CENTER, rightPt = 0f, pieces = listOf(p.pieces[0].copy(x = 0f))) }
            dev(left) < size * 0.5f -> { val x = left.sorted()[left.size / 2]; ps.map { p -> p.copy(align = DocItem.Align.LEFT, rightPt = 0f, pieces = listOf(p.pieces[0].copy(x = x))) } }
            else -> ps
        }
    }

    /** "— testo" in un pezzo solo → trattino e testo separati, con il rientro delle righe dopo. */
    private fun splitBullet(p: DocItem.Para): DocItem.Para {
        if (p.pieces.size == 2 && bullet.matches(p.pieces[0].runs.joinToString("") { it.text }.trim()) && p.firstLinePt == 0f && p.align == DocItem.Align.LEFT)
            return p.copy(pieces = listOf(p.pieces[0].copy(x = p.pieces[1].x), p.pieces[1]), firstLinePt = p.pieces[0].x - p.pieces[1].x)
        if (p.pieces.size != 1) return p
        val first = p.pieces[0].runs.firstOrNull() ?: return p
        val m = bulletStart.find(first.text) ?: return p
        val mark = m.value.trim()
        val x = p.pieces[0].x
        val at = x + Widths.of(m.value, first.font, first.bold) * first.sizePt
        val rest = listOf(first.copy(text = first.text.substring(m.value.length))) + p.pieces[0].runs.drop(1)
        return p.copy(align = DocItem.Align.LEFT, pieces = listOf(DocItem.Piece(at, listOf(first.copy(text = mark))), DocItem.Piece(at, rest)), firstLinePt = x - at)
    }

    private fun merge(rs: List<DocItem.Run>): List<DocItem.Run> {
        val out = ArrayList<DocItem.Run>()
        for (r in rs) {
            val l = out.lastOrNull()
            if (l != null && l.copy(text = "") == r.copy(text = "")) out[out.size - 1] = l.copy(text = l.text + r.text) else out += r
        }
        return out
    }
}
