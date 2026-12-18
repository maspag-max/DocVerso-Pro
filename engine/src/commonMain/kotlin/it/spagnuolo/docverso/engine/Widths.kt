package it.spagnuolo.docverso.engine

/**
 * Larghezze dei caratteri più usati (Arial, Times New Roman, Cambria, Calibri), in frazioni del corpo:
 * servono a stimare quanto occupa un testo e a riconoscere il carattere di una pagina scansionata.
 * Ogni tabella è una stringa: un segno per carattere da spazio a "~", larghezza = (codice - 33) × 0,012.
 */
object Widths {
    private const val ARIAL = "88?OOkY1==AR8=88OOOOOOOOOO88RRROvYY]]YTb]8KYOf]bYb]YT]YpYYT888HO=OOKOO8OO44K4fOOOO=K8OK]KKK=7=R"
    private const val ARIAL_B = "8=IOOk]5==AR8=88OOOOOOOOOO==RRRTr]]]]YTb]8O]Tf]bYb]YT]YpYYT=8=RO=OTOTO=TT88O8kTTTTAO=TObOOKA8AR"
    private const val TIMES = "6=CKKfb0==KP6=68KKKKKKKKKK88PPPFn]YY]TO]]=A]Tk]]O]YOT]]p]]T=8=HK=FKFKF=KK88K8bKKKK=A8KK]KKFI2IN"
    private const val TIMES_B = "6=OKKtf8==KP6=68KKKKKKKKKK==PPPKo]Y]]YTbbAKbYp]bTb]OY]]t]]Y=8=QK=KOFOF=KO8=O8fOKOOFA=OK]KKFB3BL"
    private const val CAMBRIA = "39BUKkZ5AAEO2=2JOOOOOOOOOO77OOODkUTPXQNTZ<;UNeZWPWUJRWSnQQN>J>O@9JOFOJ:JO87M8fOMOOCE=OKaIKGA;A\\"
    private const val CAMBRIA_B = "3=DUNr_6CCGR4=4KRRRRRRRRRR88RRRGnWWQ\\QOW]>=ZOgZ[T[XLVYVqUSP@K@R@9NRHSM<LS;:R;kSPSRGG?SMcMMIB<BR"
    private const val CALIBRI = "4<BKK]Z3::KK6;6AKKKKKKKKKK77KKKHlQNMTJGVU6<LDhWXLYNGJVPkLJH;A;KK9IMDMJ:HM45G4dMMMM>B=MG]EGB;G;K"
    private const val CALIBRI_B = "4<FKK^\\4;;KK6;7EKKKKKKKKKK88KKKHlSPMVJGVV7=ODjXYMZPHJWRmOLI<E<KK:JNDNK;IN56I5eNNNN?B>NH_GHB>I>K"

    /** Lettere accentate → lettera base; segni tipografici → un segno ASCII di larghezza simile. */
    private const val FROM = "àáâãäåèéêëìíîïòóôõöùúûüçñÀÁÂÃÈÉÊËÌÍÒÓÔÙÚÇÑ’‘“”–•°·…≤≥×±"
    private const val TO = "aaaaaaeeeeiiiiooooouuuucnAAAAEEEEIIOOOUUCN''\"\"-*'.M=====" 

    private fun table(font: String?, bold: Boolean): String {
        val f = font?.lowercase() ?: ""
        return when {
            f.startsWith("times") || f.startsWith("georgia") || f.startsWith("garamond") || f.startsWith("palatino") -> if (bold) TIMES_B else TIMES
            f.startsWith("cambria") || f.startsWith("century schoolbook") || f.startsWith("bookman") -> if (bold) CAMBRIA_B else CAMBRIA
            f.startsWith("calibri") || f.startsWith("arial narrow") -> if (bold) CALIBRI_B else CALIBRI
            else -> if (bold) ARIAL_B else ARIAL
        }
    }

    fun of(text: String, font: String?, bold: Boolean = false): Float {
        val t = table(font, bold)
        var w = 0f
        for (c0 in text) {
            if (c0 == '—') { w += 1f; continue }
            var c = c0
            if (c.code > 126) { val k = FROM.indexOf(c); c = if (k in TO.indices) TO[k] else 'n' }
            if (c.code < 32) continue
            w += (t[c.code - 32].code - 33) * 0.012f
        }
        return w
    }

    fun arial(text: String, bold: Boolean = false): Float = of(text, "Arial", bold)

    /**
     * Carattere più probabile di un testo riconosciuto: quello per cui il rapporto fra la larghezza vera e quella
     * stimata cambia meno da una parola all'altra. [words] = testo e larghezza in pixel.
     */
    fun guessFont(words: List<Pair<String, Float>>): String {
        val good = words.filter { (t, w) -> w > 0f && t.length in 4..16 && t.all { it.isLetter() && it.code < 127 } && t.drop(1).all { it.isLowerCase() } }
        if (good.size < 40) return "Arial"
        return listOf("Arial", "Times New Roman", "Cambria", "Calibri").minBy { f ->
            val r = good.map { (t, w) -> w / of(t, f) }.sorted()
            val m = r[r.size / 2]
            // Scarto mediano (le parole in grassetto o lette male non contano)
            r.map { kotlin.math.abs(it / m - 1f) }.sorted()[r.size / 2]
        }
    }
}
