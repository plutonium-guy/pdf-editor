# PDF Editor

A private PDF editor that runs entirely in your browser. Files are opened, edited and saved on
your device; nothing is uploaded (the production build ships a Content Security Policy that
blocks network access to anything but the app itself).

**Engine:** [PDFium](https://pdfium.googlesource.com/pdfium/) compiled to WebAssembly, driven from
a Rust crate (`crates/pdf-core`, using [pdfium-render](https://github.com/ajrcarey/pdfium-render))
also compiled to WebAssembly. Both run in a Web Worker so the UI never freezes.

## Features
- Open by drag & drop or file picker (up to 200 MB), password-protected PDFs
- Fast lazy rendering of large documents, thumbnails, outline, search (⌘F)
- Zoom (fit width / fit page / 25–800%), single / continuous / two-page layouts, rotate view
- Light and dark themes (follows the system)
- Annotate: highlight, underline, strikeout (drag over text), freehand draw, rectangle,
  ellipse, line, arrow, sticky note, text box, stamps — all native PDF annotations that stay
  visible and movable in other readers
- Select, move, resize, restyle and delete annotations; comments on any annotation, with a
  document-wide Comments list
- Sign: draw, type or upload a signature (saved only in this browser), initials, date stamp
- Undo / redo for every edit (⌘Z / ⇧⌘Z); asks before discarding unsaved edits
- Save (⌘S) downloads the edited PDF
- Core: rasterize redaction (UI in a later stage)

## Development

Prerequisites: Node 20+, Rust with the `wasm32-unknown-unknown` target, `wasm-pack`, and `uv`
(only to regenerate the encrypted test fixture).

```sh
npm install
npm run fetch:pdfium   # pinned PDFium builds → vendor/ (sha256-checked)
npm run fixtures       # test PDFs → tests/fixtures/
npm run build:core     # pdf-core → WASM, engine assets → public/engine/
npm run dev            # http://localhost:5321
```

Tests:

```sh
npm run test:rust      # native Rust tests against the pinned native PDFium
npm test               # unit tests (vitest)
npm run test:e2e       # browser tests (Playwright, Chromium)
npm run build && npm run size   # production build + download-size budget
npm run test:prod      # browser tests against the production build
```

See `docs/notes/pdfium-wasm.md` for how the two WASM modules are wired together.

## License
MIT. PDFium is BSD-3-Clause; pdfium-render is MIT/Apache-2.0.
