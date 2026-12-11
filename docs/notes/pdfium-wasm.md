# PDFium + pdf-core in the browser

## Versions (pinned)
- pdfium-render `=0.9.7`, feature `pdfium_8179` (default features off: no `image` crate).
- PDFium `chromium/8179` from bblanchon/pdfium-binaries (`pdfium-wasm.tgz`, `pdfium-mac-arm64.tgz`), sha256 in `scripts/pdfium-version.json`.
- The pdfium-render README warns that bblanchon WASM builds have a non-growable heap; build 8179 includes `growMemory`, and a 500-page fixture opens fine (smoke e2e).

## How the two modules are wired (module worker)
1. `scripts/build-core.sh` wraps Emscripten's `pdfium.js` as `public/engine/pdfium.mjs`:
   - prepends `var Module = globalThis.__PDFIUM_CONFIG__;` so config (locateFile, onRuntimeInitialized) is honoured;
   - appends `export default Module;` and `attachWasmExports()`, which sets `Module.wasmExports` and `globalThis.wasmTable`.
     This build keeps `wasmExports` private, and pdfium-render needs the function table from one of those places.
2. The worker sets `__PDFIUM_CONFIG__`, dynamic-imports `pdfium.mjs`, awaits runtime init, calls `attachWasmExports()`.
3. The worker dynamic-imports `pdf_core.js` (wasm-pack `--target web`), inits it, then calls `initialize_pdfium_render(Module, rustModule, false)`.
4. Asset base URL reaches the worker via the Worker `name` option (no `import.meta` needed in the worker).
- Debugging: enable pdfium-render feature `console_log` and pass `true` as the debug flag to see binding errors.
- Classic workers did not work under the Vite dev server (`export {}` / `import.meta` injected), hence the module worker.

## Sizes (release, measured 2026-12-11)
| file | raw | gzip | brotli |
|---|---|---|---|
| pdfium.wasm | 5.59 MB | 2.53 MB | 2.00 MB |
| pdfium.mjs | 166 KB | 30 KB | 26 KB |
| pdf_core_bg.wasm | 334 KB | 98 KB | 77 KB |
| pdf_core.js | 24 KB | 5.6 KB | 4.9 KB |
Engine total gzip ≈ 2.67 MB → ~330 KB left in the 3 MB budget for UI code.

## Rasterize redaction (crates/pdf-core/src/redact.rs)
1. `PdfPage::flatten()` (PDFium built-in; crate feature `flatten` must stay OFF — that variant is unimplemented) and reload the page.
2. Add black filled rect paths (`create_path_object_rect`) for each area (display rect → page rect via `geom::to_page_rect`), `regenerate_content()`.
3. Temporarily `set_rotation(None)`, render at 200 DPI without annotations/forms.
4. Copy the bitmap into a new `PdfPageImageObject` (`set_bitmap`) before mutating the page (bitmap borrows the page).
5. Remove all page objects and annotations; scale image to page size, translate to crop/media box origin, add it; restore rotation; regenerate.
- Saved size for a Letter page at 200 DPI (mostly white): well under 3 MB (test `redacted_page_stays_under_size_cap`).

## Annotations (Plan 2)

- pdfium-render cannot write `/NM`, so ids live in an engine-side map (`annot.rs`, one slot per
  PDFium annotation, same order). Ids do not survive save/reopen; reopened annotations are foreign.
- PDFium generates appearances itself (at first render) for Highlight / Underline / StrikeOut
  (from QuadPoints, Acrobat order TL, TR, BL, BR — pdfium-render's `PdfQuadPoints::from_rect`
  uses a different order that PDFium's generator misreads), Square and Text (note icon).
- Rect, Ellipse, Ink, Line and Arrow are **Ink** annotations whose appearance is the appended
  path objects (Square has no public border-width setter in pdfium-render, so Rect is Ink too).
- Text box and Stamp are **Stamp** annotations with appended Helvetica text objects (FreeText
  needs `/DA`, which pdfium-render cannot set). Text box `/Contents` = its text.
- Images (signatures) are Stamp annotations with an image object. pdfium-render can only build
  an image object from pixels on wasm through its `image_025` feature (`PdfPageImageObject::new`
  takes a `DynamicImage`); no codecs are enabled, so the size cost is small (total 2.60 → 2.61 MB).
  Alpha becomes an SMask, so transparent pixels stay transparent.
- Moving a foreign annotation = `FPDFAnnot_SetRect`; PDFium refits the appearance, including
  Ink/Stamp. Own annotations are rebuilt from their data instead (z-order moves to the top).

## Form fields

- pdfium-render 0.9.7's field setters are not enough: the radio setter writes the button's
  *current* /AS (usually `Off`) as /V, combo and list fields have no setter, and text `set_value`
  writes /V without regenerating the appearance.
- pdf-core instead drives PDFium's own form-fill API (`FORM_*`), as a viewer does on click or
  keystroke: text = `FORM_SetFocusedAnnot` + `FORM_SelectAllText` + `FORM_ReplaceSelection`;
  checkbox / radio = `FORM_OnLButtonDown/Up` at the widget centre; combo / list =
  `FORM_SetIndexSelected`; then `FORM_ForceToKillFocus` commits. Each op is wrapped in
  `FORM_OnAfterLoadPage` / `FORM_OnBeforeClosePage`.
- The raw handles this needs (`PdfForm::handle`, `PdfPage::page_handle`, `PdfDocument::handle`)
  are `pub(crate)` upstream. `npm run fetch:pdfium` downloads the pdfium-render crate
  (sha256-pinned in `scripts/pdfium-version.json`), makes those three accessors `pub`, and writes
  it to `vendor/pdfium-render`, which the workspace `Cargo.toml` uses via `[patch.crates-io]`.
  The WASM PDFium build exports all `FORM_*` functions.
- Checked state is read from the widget's /AS (on-state name vs `Off`). pdfium-render's
  `is_checked` reports unselected radio buttons as checked when the group has no /V, and
  `FPDFAnnot_IsChecked` returns false once the form page view is closed.
- Multi-line text: PDFium's edit control uses `\r` line breaks; values are normalised to `\n`.
- Flatten (`flattened_copy`) uses `FPDFPage_Flatten(FLAT_PRINT)` on a reloaded copy; it flattens
  annotations as well as fields.
