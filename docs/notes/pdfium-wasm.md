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
