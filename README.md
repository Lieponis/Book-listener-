# Book Listener

Drop an EPUB or PDF and hear it read aloud. Runs entirely in your browser, works offline after the first visit, and can be installed on a phone or computer.

- **Voices:** the voices built into your phone or computer (Web Speech API), so it's instant, offline and light on the battery. It reads a paragraph at a time for natural phrasing and highlights the sentence being read. For the best sound, install an "Enhanced" or "Premium" voice in your device's accessibility settings.
- **Languages:** English and Lithuanian are detected automatically (and can be changed under Voice).
- Text extraction with [pdf.js](https://mozilla.github.io/pdf.js/) and [JSZip](https://stuk.github.io/jszip/).

Controls: play/pause (Space), previous/next sentence (← →), previous/next chapter (Shift + ← →), speed, click any sentence to jump. Your place in each book is remembered.

No build step: it's a static site. Libraries are vendored in `lib/` with their licenses.
