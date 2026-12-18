# DocVerso Pro

DocVerso con in più la **traduzione accurata**: [TranslateGemma 4B](https://huggingface.co/onnx-community/translategemma-text-4b-it-ONNX)
di Google, eseguito nel browser con WebGPU (Transformers.js + ONNX Runtime). Come in DocVerso, i
documenti non escono dal computer (salvo quando si sceglie la traduzione con Claude).

- Conversioni: PDF → Word fedele, Word → Word tradotto, immagini → PDF/Word, PDF → JPEG/PNG,
  più immagini → un PDF, Word/PowerPoint → PDF (con Office del computer).
- PDF scansionati: filigrana, pagine girate, tabelle lette cella per cella, figure con le scritte tradotte, una
  pagina Word per ogni pagina originale (stesso motore di DocVerso).
- Traduzione **veloce** (Bergamot, Mozilla), **accurata** (TranslateGemma, ~3 GB, lenta) oppure **con Claude**
  (facoltativa: l'utente porta le frasi in una chat e riporta il file tradotto).
- Formule fisse delle norme inglese → italiano (Annex → Allegato, Clause → Punto, Key → Legenda…) con tutti i motori.
- Glossario dei termini tecnici inglese ↔ italiano, valido con entrambi i motori:
  con Bergamot tramite parole vicarie dello stesso genere e numero; con TranslateGemma inserendo il
  termine già tradotto nel testo, con un secondo tentativo tra «» se il modello lo ritraduce.

## Uso in locale

Scarica `DocVerso-Pro-locale.zip` (pagina Actions, ultima esecuzione, sezione Artifacts), estrai la
cartella e fai doppio clic su `DocVerso-Pro.bat`. Per la traduzione accurata senza internet lancia
una volta `ScaricaModelloAccurato.bat` (scarica il modello in `app/modelli/translategemma`).

Realizzata da Massimo Spagnuolo.
