# Book Listener

Drop an EPUB or PDF and hear it read aloud in a natural voice. Runs entirely in your browser, works offline after the first visit, and can be installed on a phone or computer.

- **Natural AI voice:** [Kokoro-82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) via [kokoro-js](https://www.npmjs.com/package/kokoro-js), running on your device. About 90 MB is downloaded once and cached. English only.
- **Device voice:** the voices built into your phone or computer (any language).
- Text extraction with [pdf.js](https://mozilla.github.io/pdf.js/) and [JSZip](https://stuk.github.io/jszip/).

Controls: play/pause (Space), previous/next sentence (← →), previous/next chapter (Shift + ← →), speed, click any sentence to jump. Your place in each book is remembered.

No build step: it's a static site. Libraries are vendored in `lib/` with their licenses.
