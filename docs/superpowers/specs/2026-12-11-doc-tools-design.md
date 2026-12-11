# PDF Editor — Document & page tools (Sejda parity, round 3)

## Why
Sejda's separate tools are what people use next after editing: shrink a file, lock or unlock it,
watermark it, number pages, add bookmarks, fix metadata, crop/resize/flip/N-up pages, turn it
grayscale, pull images out. All in the browser, private.

## Scope
New **"Document"** menu (top-bar button next to Save) opening a tools panel, plus page tools in the
Pages tab:
1. **Compress** (qpdf-wasm: object streams, recompress streams; optional image downsampling via
   PDFium render→JPEG for image-heavy pages at 150 / 96 dpi) — shows before/after size.
2. **Protect / Unlock**: set open password and permissions (print, copy, edit, forms) with AES-256;
   unlock with the password (removes encryption). qpdf-wasm.
3. **Repair**: re-save through qpdf (fixes broken xref) — also offered automatically when a file is
   "corrupt" on open.
4. **Watermark**: text (font, size, colour, opacity, rotation, position) or image; pages: all /
   range. Added as page content without touching existing content streams.
5. **Header & footer / Page numbers / Bates**: text with tokens `{page}`, `{pages}`, `{date}`,
   `{file}`, Bates prefix + start + digits; 6 positions; margins; font; pages range.
6. **Bookmarks**: create / rename / delete / reorder bookmarks (outline) pointing at pages.
7. **Metadata**: title, author, subject, keywords, creator, producer, dates; **clear all**.
   Redaction carry-over: after applying redactions, offer to also clear metadata and remove
   bookmarks whose titles contain redacted text.
8. **Page tools (Pages tab)**: crop (draw box on a page, apply to selected/all), resize (page size
   presets + margins, scale content), flip horizontal/vertical, N-up (2/4/6/9 per sheet, sheet size),
   alternate & mix (interleave another PDF), remove annotations (all / by type), split by
   bookmarks, split in half (two-page scans), split by size.
9. **Grayscale** (convert pages: rasterize option for exact result, or recolour vectors+images).
10. **Extract images** (all embedded images → PNG/JPEG in a ZIP).

Out: deskew (needs image analysis; later if time), workflows.

## Approaches
- Encryption, compression, repair: **qpdf-wasm** (lazy, ~1.4 MB) — PDFium can't write encryption;
  pdf-lib can't either. Chosen.
- Page-content additions (watermark, headers, Bates): **PDFium page objects** appended (new
  content stream; existing streams untouched — verified by the layout check from round 1) with
  embedded bundled fonts. pdf-lib alternative rejected (no custom-font embedding without fontkit).
- Outline/metadata: **pdf-lib** object edits (round-2 pipeline). Crop/flip/resize: PDFium page
  boxes + content transforms; N-up: pdfium-render `tile_into_new_document`.

## Constraints
Undoable (snapshot), private, lazy-loaded heavy parts, size budget, snappy first load.
