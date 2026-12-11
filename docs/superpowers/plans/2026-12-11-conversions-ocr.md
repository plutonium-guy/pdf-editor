# Conversions + OCR (Sejda parity round 4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** PDF → JPG/PNG/TXT export, images → PDF, and English OCR that makes scans searchable.

**Architecture:**
- **Exports** reuse the engine's `render(index, scale)` (ImageBitmap) and `page_text`. Encoding uses OffscreenCanvas, and multiple files are zipped with the existing `zipStore`.
- **Images → PDF** uses lazy pdf-lib (`src/edit/images-to-pdf.ts`, a pure function unit-tested in Node).
- **OCR:**
  - tesseract.js runs in its own worker. Its assets are self-hosted under `ocr/` (copied by `scripts/copy-ocr.mjs` during `ensure-engine`; the service worker runtime-caches them).
  - Recognised words go to Rust `add_text_layer(page, words)`, which appends invisible text objects.

**Tech Stack:** Rust pdf-core / pdfium-render, TypeScript, pdf-lib, tesseract.js 7 + tesseract.js-core 6 (simd-lstm) + @tesseract.js-data/eng (4.0.0_best_int).

**Spec:** `docs/superpowers/specs/2026-12-11-conversions-ocr-design.md`

## Global Constraints

- First load unchanged; shell ≤ 300 KB; OCR assets fetched only on first OCR, never precached.
- Total ≤ 25 MB gzip.
- Same-origin only; CSP unchanged. tesseract runs with `workerBlobURL: false` and local `workerPath`/`corePath`/`langPath`.
- Document changes are one undo step each; exports never dirty the document.

## Review Focus

1. OCR on a rotated scan page → the text layer lines up with the visible words as displayed (search highlights land on the words). Test: Rust `text_layer_on_rotated_page`.
2. OCR then save then reopen → the text is searchable and the page renders unchanged (no visible text). Test: Rust `text_layer_is_invisible_and_searchable`.
3. Cancel OCR mid-run → the document is unchanged and nothing is left to undo. Test: e2e `cancel OCR leaves document unchanged`.
4. Export 300 DPI JPGs of many pages → pages are rendered one at a time (no all-at-once memory spike) and zipped. Test: e2e `export images zip` asserts the zip entry count.
5. Images → PDF with an EXIF-rotated JPEG or a WebP → the page shows the image upright, and non-JPEG input is re-encoded. Test: unit `images to pdf sizes pages` covers PNG/JPEG; WebP is ledgered if untestable in Node.

---

### Task 1: Export as images / text
**Files:** `src/ui/doc/export.ts` (dialogs and logic, registered in `DocTools`), `tests/e2e/export.spec.ts`.
- Images: format JPG/PNG, DPI 72/150/300, pages range (`parseRanges`). Each page is `render(i, dpi/72)` → OffscreenCanvas → blob. One file goes straight to download; several go into `<base> (images).zip`. Progress toast for > 5 pages.
- Text: `pageText(i)` for each page (new client op `pageText`), joined with `\f`, saved as `<base>.txt`.
- [ ] e2e: `export page as png`, `export images zip` (3 entries), `export text` (contains "Page 2 alpha"), `export text on scan shows hint`.
- [ ] FAIL → implement → PASS → commit `feat: export as images and text`.

### Task 2: Images → PDF
**Files:** `src/edit/images-to-pdf.ts` (`imagesToPdf(lib, images: {bytes, type, width, height}[], opts: {size: 'fit'|'a4'|'letter', orientation: 'auto'|'portrait'|'landscape', margin: number}) => Promise<Uint8Array>`), `src/ui/images-dialog.ts`, the dropzone/top-bar Open accepts images (they route to the dialog), Pages "Add files" accepts images (fit pages, inserted via importPages), `tests/unit/images-to-pdf.test.ts`, `tests/e2e/images-to-pdf.spec.ts`.
- Non-JPEG input is decoded with `createImageBitmap` (`imageOrientation: 'from-image'`) and re-encoded to PNG. JPEG is embedded as-is unless EXIF orientation ≠ 1, in which case it's re-encoded.
- [ ] Tests: unit `images to pdf sizes pages` (fit → page = image px at 72 dpi; a4 + landscape + margin → image centred within margins); e2e `create pdf from images` (2 images → 2 pages, title `images.pdf`, dirty), `add image pages in Pages tab`.
- [ ] FAIL → implement → PASS → commit `feat: images to PDF`.

### Task 3: Invisible text layer (core)
**Files:** `crates/pdf-core/src/ocr.rs` (`add_text_layer(page, words: &[OcrWord { text, rect: Rect /* display */ }])`), `tests/textlayer.rs`, wasm/protocol/client `addTextLayer(page, words)`.
- Each word: Helvetica text object, render mode Invisible, size = box height × 0.9 (display), horizontal scale so the advance width equals the box width; the matrix maps display right/up via `to_page_point` like `stamp.rs`. Appended, then one `regenerate_content` per page.
- [ ] Tests: `text_layer_is_invisible_and_searchable` (scan.pdf: render identical before/after; page_text contains words; survives save), `text_layer_on_rotated_page` (rotated.pdf: the word's text_objects rect ≈ the given display rect ±2 pt).
- [ ] FAIL → implement → PASS → commit `feat(core): invisible text layer`.

### Task 4: OCR UI
**Files:** `scripts/copy-ocr.mjs` (copies `tesseract.js/dist/worker.min.js`, `tesseract.js-core/tesseract-core-simd-lstm.{js,wasm}` and the non-simd lstm fallback, plus `@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz` into `public/ocr/`, gitignored; runs in `ensure-engine` and in CI), `src/ocr/ocr.ts` (lazy `createWorker('eng', 1, { workerPath, corePath, langPath, workerBlobURL: false, gzip: true })`, `recognize(canvas) → words {text, bbox, confidence}`), `src/ui/doc/ocr-dialog.ts`, SW runtime cache rule for `ocr/`, size-check update, `tests/e2e/ocr.spec.ts`; fixture `ocr-scan.pdf` (an image of printed text "Invoice 2048 Total due" in a large font, created by make-fixtures by rendering text to PNG with pdf-lib + a pre-rendered PNG stored in the repo).
- Flow:
  1. Choose pages.
  2. For each page: render at 300 DPI greyscale (cap at 4000 px on the long side) → recognize → convert pixel boxes to display points → collect.
  3. When every page is done, one `runStructural('Recognize text', e => for each page addTextLayer)`, `pagesChanged: false`.
  4. Toast.
- Cancel terminates the tesseract worker and discards everything.
- [ ] Tests: e2e `ocr makes scan searchable` (search "Invoice" → 1 match, highlight within the image area), `cancel OCR leaves document unchanged`, `ocr default skips pages with text`; prod e2e `ocr assets cached after first use, not before` (no `ocr/` requests on load).
- [ ] Final: `cargo test -p pdf-core && npx vitest run && npx playwright test && npm run build && npm run test:prod` → commit `feat: OCR (English)`.
