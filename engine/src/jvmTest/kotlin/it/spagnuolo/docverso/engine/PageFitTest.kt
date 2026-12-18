package it.spagnuolo.docverso.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PageFitTest {
    private fun run(t: String, size: Float = 10f, bold: Boolean = false) = DocItem.Run(t, "Cambria", size, bold = bold)
    private fun para(t: String, before: Float = 12f, x: Float = 0f, bold: Boolean = false) = DocItem.Para(listOf(DocItem.Piece(x, listOf(run(t, bold = bold)))), before, 12f)
    private fun page(blocks: List<DocItem.Block>) = DocItem.ExactPage(595f, 842f, 50f, 40f, 50f, 2f, blocks, emptyList())

    @Test
    fun paginaCheCiSta() {
        val p = page(List(20) { para("Una riga corta") })
        assertTrue(PageFit.fit(p) === p)
    }

    @Test
    fun primaGliSpaziPoiICaratteri() {
        // 40 righe con spazio: basta stringere gli spazi, il corpo resta 10
        val a = PageFit.fit(page(List(40) { para("Una riga corta") }))
        assertEquals(10f, (a.blocks[0] as DocItem.Para).pieces[0].runs[0].sizePt)
        assertTrue((a.blocks[0] as DocItem.Para).beforePt < 12f)
        // 80 righe: anche i caratteri
        val b = PageFit.fit(page(List(80) { para("Una riga corta", 2f) }))
        assertTrue((b.blocks[0] as DocItem.Para).pieces[0].runs[0].sizePt < 10f)
    }

    @Test
    fun righeDiUnParagrafo() {
        assertEquals(1, PageFit.lines(listOf(run("breve")), 200f))
        assertTrue(PageFit.lines(listOf(run("una frase lunga che di sicuro non può stare in una riga sola di questa larghezza")), 120f) >= 3)
    }

    @Test
    fun rimandiInterni() {
        val titles = listOf("5 Requisiti", "5.2 Progettazione", "5.2.1 Generalità", "5.3 Integrazione", "5.4 Disposizione", "5.5 Funzioni")
        val links = CrossLinks.of(listOf(listOf(page(titles.map { para(it, bold = true) } + para("Tabella C.1 — Funzioni")))), true)
        val parts = links.split("Vedere 5.2.1 e Tabella C.1, non ISO 12100:2010, 5.3.", null)
        assertEquals(listOf("5.2.1", "Tabella C.1"), parts.filter { it.second != null }.map { it.first })
        // Il titolo non rimanda a sé stesso, e "punto 5.2.9" (che non esiste) non rimanda al punto 5
        assertNull(links.split("5.2.1 Generalità", "5.2.1")[0].second)
        assertFalse(links.split("al punto 5.2.9", null).any { it.second != null })
    }

    @Test
    fun paragrafiDiCella() {
        val seen = ArrayList<String>()
        val tr = DocTranslator { s -> seen += s; s }
        fun line(t: String, w: Float, center: Boolean = false) = if (center) DocItem.Para(listOf(DocItem.Piece(0f, listOf(run(t)))), 0f, 12f, align = DocItem.Align.CENTER)
            else DocItem.Para(listOf(DocItem.Piece(w, listOf(run(t)))), 0f, 12f)
        val cell = DocItem.GridCell(1, 0, listOf(line("— end-effector, end-effector", 4f), line("safety functions", 16f), line("— jigs or fixtures", 4f)), 0.5f, 0.5f, 0.5f, 0.5f)
        val wrapped = DocItem.GridCell(1, 0, listOf(line("the guard must be deliber-", 0f, true), line("ately opened", 0f, true)), 0.5f, 0.5f, 0.5f, 0.5f)
        tr.item(page(listOf(DocItem.Grid(0f, 0f, listOf(140f, 120f), listOf(DocItem.GridRow(40f, listOf(cell, wrapped)))))))
        assertTrue(seen.toString(), seen.contains("end-effector, end-effector safety functions"))
        assertTrue(seen.toString(), seen.contains("jigs or fixtures"))
        assertTrue(seen.toString(), seen.contains("the guard must be deliberately opened"))
    }
}
