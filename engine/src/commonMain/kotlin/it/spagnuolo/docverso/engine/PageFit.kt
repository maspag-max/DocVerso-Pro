package it.spagnuolo.docverso.engine

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Una pagina dell'originale = una pagina Word. Stima l'altezza del contenuto (righe a capo comprese) e, se non
 * ci sta, stringe prima gli spazi fra i paragrafi e poi, poco per volta, i caratteri di tutta la pagina:
 * così il testo resta uniforme e nulla scivola sulla pagina dopo.
 */
object PageFit {

    /** Spazi × [s], caratteri e interlinea × [f]. */
    private val LEVELS = listOf(
        0.93f to 1f, 0.86f to 1f, 0.78f to 1f, 0.7f to 1f, 0.6f to 1f, 0.52f to 1f, 0.45f to 1f, 0.4f to 0.97f, 0.35f to 0.95f, 0.3f to 0.92f, 0.28f to 0.9f, 0.25f to 0.88f,
        0.22f to 0.86f, 0.2f to 0.83f, 0.18f to 0.8f, 0.15f to 0.77f, 0.12f to 0.74f, 0.1f to 0.7f, 0.05f to 0.66f, 0f to 0.62f,
    )

    fun fit(p: DocItem.ExactPage): DocItem.ExactPage {
        // Fin dove può arrivare il testo: il piè di pagina in posizione fissa, se c'è
        val foot = p.blocks.mapNotNull { (it as? DocItem.Para)?.frame?.get(1) }.filter { it > p.heightPt * 0.88f }.minOrNull()
        val room = min(p.heightPt - p.marginT - p.marginB - 12f, (foot ?: p.heightPt) - p.marginT - 3f)
        val full = p.widthPt - p.marginL - p.marginR
        if (p.blocks.isEmpty() || height(p.blocks, full) <= room) return p
        var best = p.blocks
        for ((s, f) in LEVELS) {
            best = p.blocks.map { scale(it, s, f) }
            if (height(best, full) <= room) break
        }
        return DocItem.ExactPage(p.widthPt, p.heightPt, p.marginL, p.marginT, p.marginR, p.marginB, best, p.anchors, p.boxes)
    }

    // ---------------------------------------------------------------- altezza

    private fun height(blocks: List<DocItem.Block>, full: Float): Float {
        var total = 0f
        var from = 0
        fun zone(to: Int, cols: List<Float>) {
            var col = 0; var h = 0f; var tallest = 0f
            for (k in from until to) when (val b = blocks[k]) {
                is DocItem.ColumnBreak -> { tallest = max(tallest, h); h = 0f; col++ }
                else -> h += block(b, cols.getOrNull(col) ?: full)
            }
            total += max(tallest, h)
        }
        blocks.forEachIndexed { i, b -> if (b is DocItem.SectionMark) { zone(i, b.cols); from = i + 1 } }
        zone(blocks.size, emptyList())
        return total
    }

    private fun block(b: DocItem.Block, w: Float): Float = when (b) {
        is DocItem.Para -> para(b, w)
        is DocItem.Grid -> b.beforePt + rows(b).sum() + b.rows.size * 0.8f
        is DocItem.InlinePic -> b.beforePt + b.h + 1.5f
        else -> 0f
    }

    /** Righe che il testo occupa in [w] punti. */
    fun lines(runs: List<DocItem.Run>, w: Float, first: Float = 0f): Int {
        if (w <= 4f) return 1
        var n = 1; var x = first
        var word = 0f; var pendingSpace = 0f
        fun endWord() {
            if (word <= 0f) return
            if (x > first && x + pendingSpace + word > w) { n++; x = 0f } else x += pendingSpace
            x += word
            while (x > w * 1.001f && word > w) { n++; x -= w }
            word = 0f; pendingSpace = 0f
        }
        for (r in runs) {
            var start = 0
            for (i in 0..r.text.length) {
                val c = r.text.getOrNull(i)
                if (c == null || c == ' ' || c == '-' || c == '/') {
                    val end = if (c == '-' || c == '/') i + 1 else i
                    if (end > start) word += Widths.of(r.text.substring(start, end), r.font, r.bold) * r.sizePt * 1.02f
                    if (c != null) { endWord(); if (c == ' ') pendingSpace = Widths.of(" ", r.font) * r.sizePt }
                    start = i + 1
                }
            }
        }
        endWord()
        return n
    }

    fun para(p: DocItem.Para, w: Float): Float {
        if (p.frame != null) return 0f
        if (p.pieces.isEmpty()) return p.beforePt + p.linePt
        val last = p.pieces.last()
        val x = if (p.align == DocItem.Align.LEFT && last.align == DocItem.Align.LEFT) last.x else 0f
        val n = if (last.align != DocItem.Align.LEFT) 1
        else lines(last.runs, w - x - p.rightPt, if (p.pieces.size == 1) p.firstLinePt else 0f)
        return p.beforePt + n * p.linePt
    }

    private fun cellHeight(c: DocItem.GridCell, w: Float) = c.paras.sumOf { para(it, w).toDouble() }.toFloat()

    /** Altezze vere delle righe di una tabella (anche con celle unite in verticale). */
    private fun rows(g: DocItem.Grid): FloatArray {
        val h = FloatArray(g.rows.size) { g.rows[it].heightPt }
        if (!g.growRows) return h
        class Span(val from: Int, val col: Int, val need: Float)
        val spans = ArrayList<Span>()
        g.rows.forEachIndexed { r, row ->
            var col = 0
            for (c in row.cells) {
                val w = (col until min(col + c.span, g.cols.size)).sumOf { g.cols[it].toDouble() }.toFloat()
                val need = cellHeight(c, w - 0.5f)
                if (c.vMerge == 1) spans += Span(r, col, need) else if (c.vMerge == 0) h[r] = max(h[r], need)
                col += c.span
            }
        }
        for (s in spans) {
            var last = s.from
            while (last + 1 < g.rows.size) {
                var col = 0; var cont = false
                for (c in g.rows[last + 1].cells) { if (col == s.col && c.vMerge == 2) cont = true; col += c.span }
                if (!cont) break
                last++
            }
            val have = (s.from..last).sumOf { h[it].toDouble() }.toFloat()
            if (s.need > have) h[last] += s.need - have
        }
        return h
    }

    // ---------------------------------------------------------------- riduzione

    private fun size(v: Float, f: Float) = if (f == 1f) v else ((v * f * 2f).roundToInt() / 2f).coerceAtLeast(4f)
    private fun shrink(p: DocItem.Para, s: Float, f: Float) = p.copy(
        // Un paragrafo vuoto è solo spazio
        beforePt = p.beforePt * s, linePt = if (p.pieces.isEmpty()) max(0.6f, p.linePt * s) else p.linePt * f,
        pieces = p.pieces.map { pc -> pc.copy(runs = pc.runs.map { r -> r.copy(sizePt = size(r.sizePt, f), raisePt = r.raisePt * f) }) },
    )

    private fun scale(b: DocItem.Block, s: Float, f: Float): DocItem.Block = when (b) {
        is DocItem.Para -> if (b.frame != null) b else shrink(b, s, f)
        is DocItem.InlinePic -> { val k = max(f, 0.7f); DocItem.InlinePic(b.bytes, b.png, b.x + b.w * (1 - k) / 2f, b.w * k, b.h * k, b.beforePt * s) }
        is DocItem.Grid -> b.copy(rows = b.rows.map { r ->
            val cells = r.cells.map { c -> c.copy(paras = c.paras.map { shrink(it, s, f) }) }
            // L'aria in più dentro le righe si stringe, fino all'altezza del testo
            val text = cells.filter { it.vMerge == 0 }.maxOfOrNull { c -> c.paras.sumOf { (it.beforePt + it.linePt).toDouble() } }?.toFloat() ?: 0f
            r.copy(heightPt = if (b.growRows) max(min(text, r.heightPt), r.heightPt * max(s, 0.3f) * f) else r.heightPt, cells = cells)
        })
        else -> b
    }
}
