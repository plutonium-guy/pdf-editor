# PDF Editor — Conversions + OCR (Sejda parity, round 4)

## Why

This is the last round of sejda.com parity that the user scoped in:
- conversions limited to images and text (no Office formats);
- OCR in English only.

People turn scans into searchable PDFs, pull pages out as pictures or plain text, and build a PDF from phone photos. All of it happens on the device, like everything else.

## Scope

1. **PDF → images.** Document tools → "Export as images…".
   - Format: JPG (quality 85) or PNG.
   - Resolution: 72 / 150 / 300 DPI.
   - Pages: all, or a range.
   - One page downloads a single file; more than one downloads a zip (`<name> (page N).jpg`).
   - Pages are rendered by the existing engine one at a time, so memory stays flat on long documents.
2. **PDF → text.** Document tools → "Export as text".
   - Downloads a UTF-8 `.txt` file, with pages separated by a form feed (`\f`).
   - If the document has no text, the toast says: "No text found — try Recognize text (OCR) first."
3. **Images → PDF.**
   - The start screen and the Open menu get "Create PDF from images…": pick PNG/JPEG/WebP/GIF (first frame) files.
   - A dialog sets the order (drag), page size (Fit to image / A4 / Letter), orientation (auto per image / portrait / landscape) and margin (none / small).
   - Builds a new PDF with pdf-lib (lazy) and opens it as an unsaved document named `images.pdf`.
   - The Pages tab "Add files" also accepts images. Each image becomes a page (Fit to image) inserted like a PDF.
4. **OCR (English).** Document tools → "Recognize text (OCR)…".
   - Pages: "Pages without text" (default), "All pages", or a range.
   - Each page is rendered at 300 DPI in greyscale. Tesseract (tesseract.js, LSTM, `eng` best_int) recognises words with their boxes.
   - The engine then adds an **invisible text layer** (render mode 3, Helvetica, horizontally scaled to each word's box) to the page, so the PDF becomes searchable and selectable while it looks the same.
   - One undo step for the whole run.
   - A progress dialog shows "Page 3 of 12" with Cancel. Cancel stops after the current page and keeps nothing: the run is all or nothing.
   - The run ends with the toast "Recognized text on N pages."

**Out:** languages other than English; Office formats; OCR layout reconstruction (columns and tables come out as words, not structure); "Publish for others to fill".

## Approaches

- **OCR engine.**
  - (a) tesseract.js, self-hosted: about 1.06 MB gzip for the core WASM plus 2.95 MB for eng best_int. Proven and Apache-2.0.
  - (b) An ONNX text-detection plus recognition model (larger, more glue).
  - (c) Tesseract compiled into our own WASM (build pain).
  - **Chosen: (a)**, loaded only on first OCR. The files are copied from node_modules into `ocr/` at build time, never precached, and runtime-cached by the service worker like fonts. Options: `workerBlobURL: false` and local `workerPath`/`corePath`/`langPath`, so all requests stay same-origin.
- **Searchable layer.**
  - (a) Invisible text objects in the page content (what Acrobat and ocrmypdf do).
  - (b) Annotations.
  - **Chosen: (a)**, written by Rust (`add_text_layer`), appended without rewriting existing content (proven by the round 3 stamp test).
- **Images → PDF.**
  - (a) pdf-lib, already lazy-loaded.
  - (b) PDFium image objects.
  - **Chosen: (a)**, because pdf-lib embeds JPEGs without re-encoding. Other formats are decoded with `createImageBitmap` and re-encoded to PNG; WebP/GIF become PNG.

## Constraints

- First load is unchanged: the shell stays ≤ 300 KB, and OCR assets are never fetched before first use.
- The total download stays ≤ 25 MB gzip (about 13.5 MB expected).
- Same-origin only, and the CSP is unchanged. OCR works offline after its first use.
- OCR must not freeze the UI: it runs in its own worker, and page rendering uses the engine worker.
- Every document change is undoable. Exports don't change the document.

## Left to the builder

- Dialog layouts.
- The JPEG encoder (OffscreenCanvas `convertToBlob`).
- How word boxes map to text matrices.
- The OCR confidence threshold. Builder's call: drop words under 30% confidence.
