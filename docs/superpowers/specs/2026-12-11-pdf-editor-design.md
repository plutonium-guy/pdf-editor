# PDF Editor — Design

Date: 2026-12-11
Status: Approved 2026-12-11

## Intent

A private, fully in-browser PDF editor. Files never leave the user's machine. The user wants "all the features" with an intuitive UI, and asked for the option that is **small to download and fast enough**, with the PDF engine driven from **Rust**. It sits alongside the user's other local, browser-only tools (`dicom-viewer`, `duckdb-viewer`, `gif-maker`) and follows their conventions.

## Goals

- Edit PDFs entirely client-side; no network calls with document data.
- Small first load and responsive UI on large documents.
- Cover everyday PDF work: view, annotate, sign, fill forms, page operations, redact, save.
- Intuitive, discoverable UI (Acrobat-style tabbed ribbon — chosen by user).
- Works offline once loaded (PWA).

## Non-goals (v1)

- Editing existing text runs inside the PDF (PDFium cannot do this reliably; would require MuPDF/AGPL).
- OCR (candidate for later, as an on-demand Tesseract WASM download).
- Password/encryption on save (PDFium support limited; investigate later). Opening password-protected PDFs **is** in scope (password param on load). *Revised after review:* PDFium keeps the original password when saving, so a saved copy of a protected file stays protected with the same password (core tests `encrypted_save_keeps_password*`); no warning dialog.
- Server, accounts, cloud storage, collaboration.

## Anti-goals

- Any upload of document content to a server.
- "Redaction" that only draws a black box over content still present in the file. Redaction must remove the underlying text/image/vector content.
- UI freezing while rendering or saving large files.
- Copyleft (AGPL) or source-available (ELv2) dependencies.

## Constraints

- Browser only; WASM + TypeScript.
- Licenses: permissive only (MIT/Apache/BSD).
- Size budget (my call): app shell to interactive drop zone ≤ 300 KB compressed; PDFium + Rust WASM start downloading in parallel immediately. Total before first page renders ≤ 3 MB compressed. If PDFium alone breaks this, the budget moves before features do; feature code (signature fonts, forms UI) is lazy-loaded. CI size gate enforces both numbers.
- **Max file size (decided by user): ~200 MB**, including merged output. Whole file loaded into the WASM heap via `load_pdf_from_bytes`; no chunked loader. Files larger than this show a clear "too large" message rather than crashing.
- Must handle 500+ page documents; rendered bitmaps are never all held at once (visible ± 1 page plus LRU thumbnails).

## Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| MuPDF WASM | Most capable (incl. text edit, redaction), ~3–4 MB, AGPL | Rejected: license, size |
| PDFium WASM driven from TypeScript | Smallest/fast, permissive, no text edit | Viable; not picked |
| **pdfium-render (Rust) + PDFium WASM** | Same engine/features as above, +~0.3–0.5 MB Rust module, Rust codebase for document logic | **Picked by user** |
| Pure Rust (hayro + lopdf) | Possibly smallest, permissive; immature — forms, annotations, redaction self-built | Rejected: months of extra work |
| pdf.js + pdf-lib | Pure JS, ~0.6 MB, slower on heavy files, no real redaction | Rejected |
| pdfluent / rectopdf | Rust, render+edit; AGPL / ELv2 | Rejected: license |

## Architecture

```
┌──────────────── Main thread (TypeScript, Vite) ────────────────┐
│ UI: ribbon tabs, contextual toolbar, thumbnails, canvas,       │
│     properties panel, dialogs                                   │
│ Overlay layer: SVG/DOM for in-progress annotations & selection │
│ Undo/redo command stack                                         │
└───────────────▲─────────────────────────────┬──────────────────┘
                │ postMessage (typed RPC)      │ transferable ArrayBuffers / ImageBitmap
┌───────────────┴─────────────────────────────▼──────────────────┐
│ Web Worker                                                       │
│  Rust crate (wasm-bindgen) "pdf-core"                            │
│    └─ pdfium-render  ──calls──►  PDFium WASM (bblanchon build)   │
│  Exposes: open, render page/tile, text search, annotations CRUD, │
│  form fields, page ops, redact, sign/stamp, save → bytes         │
└─────────────────────────────────────────────────────────────────┘
```

- **pdf-core (Rust):** single crate compiled with `wasm-bindgen`, `opt-level="z"`, LTO, `wasm-opt -Oz`. Owns all document logic. Uses `Pdfium::load_pdf_from_bytes` (browser has no file paths) and saves to a byte vector returned to the UI.
- **PDFium WASM:** prebuilt from `bblanchon/pdfium-binaries`, loaded in the worker and passed to `initialize_pdfium_render()` per pdfium-render's WASM instructions. Pin exact versions of both.
- **Rendering:** render visible pages (plus one ahead/behind) to RGBA in the worker, return as `ImageBitmap` (transferable). Re-render at zoom on idle; show scaled bitmap meanwhile. Thumbnails rendered at low res, lazily, LRU-cached.
- **UI framework:** builder's call. Preference: lightweight (vanilla TS or Preact/Solid) to stay inside size budget. No heavy UI kit.
- **Fonts:** for added text and typed signatures, ship one small embeddable font (e.g. a subset of Inter/Noto Sans) loaded on first use.

## UI (user picked Layout A — tabbed ribbon)

```
┌───────────────────────────────────────────────────────────────────┐
│ 📄 file.pdf  [View][Annotate][Sign][Forms][Pages][Redact]  ↶ ↷ [Save]│
├───────────────────────────────────────────────────────────────────┤
│ contextual toolbar for active tab (e.g. Highlight Underline Ink…) │
├──────┬──────────────────────────────────────────────┬─────────────┤
│thumbs│                 page canvas                  │ properties  │
│ ▢    │                                              │ color, size │
│ ▢    │                                              │ opacity,    │
│ ▢    │                                              │ comments    │
└──────┴──────────────────────────────────────────────┴─────────────┘
```

- **Empty state:** large drop zone + "Open file" button; recent files list from IndexedDB (only if user opts in to keeping copies locally — builder's call on default; prefer off).
- **Thumbnails panel** (left, collapsible): click to jump; doubles as outline/bookmarks tab and search-results tab.
- **Properties panel** (right, collapsible): settings for the active tool or selected annotation; comments list.
- **Tabs and their toolbars:**
  - **View:** zoom (fit width/page, %), single/continuous/two-up, rotate view, search (⌘F), dark mode toggle.
  - **Annotate:** select, highlight, underline, strikeout, freehand ink, rectangle/ellipse/line/arrow, sticky note, text box, stamp (Approved, Draft, etc.).
  - **Sign:** create signature (draw / type / upload image), saved signatures (local only), place & resize, date stamp.
  - **Forms:** fill existing AcroForm fields (text, checkbox, radio, dropdown); highlight fields; flatten on save option.
  - **Pages:** canvas becomes drag-and-drop page grid; rotate, delete, insert blank, extract selected to new PDF, merge (add files), split (by range / every N pages).
  - **Redact:** mark area, mark text by selection, mark all search matches; review list; "Apply redactions" (irreversible, confirm dialog) removes content.
- **Global:** undo/redo (⌘Z / ⇧⌘Z) across all actions; keyboard shortcuts for tools; unsaved-changes guard on close; Save = download edited PDF (and File System Access API "save in place" where supported — builder's call).
- **Theme:** light and dark, follows system by default.

## Feature → PDFium capability mapping

| Feature | How |
|---|---|
| Render, text, search | pdfium-render page render + text page APIs |
| Annotations (highlight/ink/shapes/notes/text/stamp) | Create native PDF annotation objects so they stay editable in other readers. *My call:* existing annotations from other programs can be selected, moved and deleted, and appear in the comments list; full property editing only for the types this editor creates. |
| Signatures | Image page object (drawn/uploaded) or text object (typed) placed on page; not cryptographic digital signatures |
| Forms | Form field APIs; optional flatten |
| Page ops | Page delete/insert/rotate, import pages from other documents (merge/extract/split) |
| Redaction | **Decided by user: rasterize.** On "Apply redactions", each page with a redaction mark is rendered to a bitmap at ≥ 200 DPI (builder may tune), black boxes are burned into the pixels, and all original page objects are replaced by that single image. Only redacted pages lose selectable/searchable text; UI states this in the confirm dialog. Annotations on those pages are flattened first. **Tests must verify** no original text is extractable from redacted pages after save. |
| Save | Save to bytes → Blob download |

## Testing

- Rust unit tests for pdf-core operations against fixture PDFs.
- Playwright end-to-end tests like sibling projects: open, annotate, sign, fill form, reorder pages, redact, save; re-open saved file and assert result (redacted text not extractable).
- Size check in CI/build script: fail if compressed bundle exceeds budget.
- Perf check: open a 500-page fixture, first page visible < 1 s on a typical laptop (target, builder may adjust).

## Left to the builder

- UI framework choice within the size budget.
- RPC message design between main thread and worker.
- Tile-based rendering vs whole-page bitmaps at high zoom.
- Exact keyboard shortcut map, icon set.
- PWA/service worker details.
- Whether to use File System Access API for save-in-place.

## Open risks

- **Redaction via rasterize:** low risk for correctness; spike confirms page-object removal + image insert via pdfium-render and output size at chosen DPI.
- **pdfium-render WASM setup** requires loading two WASM modules and pinning compatible versions; validate in a spike before building UI.
- **Size budget** with PDFium (~1.5–2 MB compressed) + Rust module + UI is tight; measure early.
