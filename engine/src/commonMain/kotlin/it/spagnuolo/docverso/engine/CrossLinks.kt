package it.spagnuolo.docverso.engine

/**
 * Rimandi interni di norme, rapporti e articoli: titoli numerati ("5.2.1 Generalità"), allegati, tabelle e figure
 * diventano segnalibri; "vedere 5.2.1", "Tabella C.1", "Allegato B" nel testo portano lì con un clic.
 */
class CrossLinks(private val known: Set<String> = emptySet(), val styled: Boolean = false) {

    class Heading(val key: String, val level: Int?) { val name get() = "dv_" + key.replace(Regex("[^A-Za-z0-9]"), "_") }

    private val placed = HashSet<String>()
    /** Vero la prima volta che si incontra il titolo [key]: lì va il segnalibro. */
    fun place(key: String) = key in known && placed.add(key)

    fun headingOf(p: DocItem.Para): Heading? = if (known.isEmpty()) null else detect(p)?.takeIf { it.key in known }

    /** Testo → pezzi (testo, segnalibro o null). [self] = il titolo stesso non rimanda a sé. */
    fun split(text: String, self: String?): List<Pair<String, String?>> {
        if (known.isEmpty() || text.length < 2) return listOf(text to null)
        val hits = ArrayList<Pair<IntRange, String>>()
        fun add(r: IntRange, key: String) { if (key in known && key != self && hits.none { it.first.first <= r.last && r.first <= it.first.last }) hits += r to key }
        for (m in LIST.findAll(text)) {
            val kind = kindOf(m.groupValues[1]) ?: continue
            // La lista dopo "Figure": N.2 e N.3 (il primo numero si porta dietro la parola)
            val from = m.range.first + m.value.length - m.groupValues[2].length
            ITEM.findAll(m.groupValues[2]).forEachIndexed { k, i ->
                val a = from + i.range.first; val b = from + i.range.last
                if (!foreign(text, m.range.first)) add((if (k == 0) m.range.first else a)..b, kind + i.value)
            }
        }
        for (m in CLAUSE.findAll(text)) if (!foreign(text, m.range.first)) add(m.range, m.value)
        if (hits.isEmpty()) return listOf(text to null)
        val out = ArrayList<Pair<String, String?>>()
        var at = 0
        for ((r, key) in hits.sortedBy { it.first.first }) {
            if (r.first > at) out += text.substring(at, r.first) to null
            out += text.substring(r) to Heading(key, null).name
            at = r.last + 1
        }
        if (at < text.length) out += text.substring(at) to null
        return out
    }

    /** Il numero appartiene a un'altra norma ("ISO 12100:2010, 5.4")? */
    private fun foreign(text: String, at: Int) = OTHER.containsMatchIn(text.substring((at - 60).coerceAtLeast(0), at))

    companion object {
        private val NUM = "(?:[A-Z]|\\d{1,2})(?:\\.\\d{1,2})+"
        private val CLAUSE = Regex("(?<![\\p{L}\\d.,:/–-])$NUM(?![\\d\\p{L}]|\\.\\d|,\\d| ?(?:mm|cm|m/s|kg|kW|V|A|%)(?![\\p{L}]))")
        private val LIST = Regex("(?<!\\p{L})([Tt]abell[ae]|Tables?|[Ff]igur[ae]|Figures?|[Aa]llegat[oi]|Annex(?:es)?|[Pp]unt[oi]|Clauses?) ((?:[A-Z]\\.\\d{1,2}|\\d{1,2}|[A-Z])(?![\\p{L}\\d]|\\.\\d)(?:(?:, | e | and | a | to )(?:[A-Z]\\.\\d{1,2}|\\d{1,2}|[A-Z])(?![\\p{L}\\d]|\\.\\d))*)")
        private val ITEM = Regex("[A-Z]\\.\\d{1,2}|\\d{1,2}|[A-Z]")
        private val OTHER = Regex("(?:ISO|IEC|EN|UNI|CEI|DIN|ASTM)[ /][^;()]{0,45}(?:\\d{4}|\\d-\\d)[^;()]{0,25}$")
        private fun kindOf(w: String) = when (w.lowercase().take(3)) { "tab" -> "T"; "fig" -> "F"; "all", "ann" -> "X"; "pun", "cla" -> ""; else -> null }

        private val H_NUM = Regex("^($NUM|\\d{1,2})(?:\\s+(\\S.*))?$")
        private val H_CAP = Regex("^(Tabella|Table|Figura|Figure|Fig\\.) ([A-Z]\\.\\d{1,2}|\\d{1,2}) ?[—–:.-]", RegexOption.IGNORE_CASE)
        private val H_ANNEX = Regex("^(Allegato|Annex|Appendice|Appendix) ([A-Z]{1,2})(?![\\p{L}.])", RegexOption.IGNORE_CASE)

        private fun detect(p: DocItem.Para): Heading? {
            val runs = p.pieces.flatMap { it.runs }
            val text = p.pieces.joinToString(" ") { pc -> pc.runs.joinToString("") { it.text } }.trim()
            if (text.isEmpty() || text.length > 170) return null
            H_CAP.find(text)?.let { return Heading((if (it.groupValues[1].lowercase().startsWith("t")) "T" else "F") + it.groupValues[2], null) }
            if (Regex("\\.{4,}|…{2,}|\\s\\d{1,3}$").containsMatchIn(text)) return null // riga di un indice
            H_ANNEX.find(text)?.let { if (text.length < 30) return Heading("X" + it.groupValues[2], 0) }
            val m = H_NUM.find(text) ?: return null
            val key = m.groupValues[1]; val title = m.groupValues[2]
            val bold = runs.sumOf { if (it.bold) it.text.length else 0 } * 2 > runs.sumOf { it.text.length }
            if (title.isEmpty()) return if ('.' in key) Heading(key, null) else null
            if (!title[0].isUpperCase() || title.endsWith(".") || title.endsWith(";") || title.endsWith(",")) return null
            if ('.' !in key && !bold) return null
            return Heading(key, key.count { it == '.' }.coerceAtMost(8))
        }

        fun of(pages: List<List<DocItem>>, styled: Boolean): CrossLinks {
            val keys = HashSet<String>()
            for (p in pages) for (i in p) if (i is DocItem.ExactPage) for (b in i.blocks) if (b is DocItem.Para && b.frame == null) detect(b)?.let { keys += it.key }
            // Pochi titoli: documento senza struttura numerata, meglio non toccare nulla
            return if (keys.size < 6) CrossLinks() else CrossLinks(keys, styled)
        }
    }
}
