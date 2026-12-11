# PDF Editor — Editing core (Sejda parity, round 1)

## Why

The user wants every feature of sejda.com's PDF editor, privately in the browser. This round covers the core editing tools people reach for first. It keeps the product's promises: files never leave the device, the app stays snappy, and everything is undoable.

## Scope (this round)

1. **Edit existing text in place.** Click a line of text in the PDF, edit it inline, and change size, colour, bold/italic and font.
   - If the original font lacks a typed character, a *Font replacement* prompt offers the closest bundled font (with "always use").
   - Scanned pages have no text objects, so clicking them does nothing and shows a hint.
2. **Font library.** About 15 open-licence families (sans, serif, mono, plus Arabic/Devanagari/CJK-capable Noto subsets), each with regular/bold/italic/bold-italic.
   - Fonts are lazy-loaded on first use and embedded in the saved PDF.
   - Used by new text boxes too, which replaces today's non-embedded Helvetica.
3. **Find & replace.** Search box with *Replace* and *Replace all*, plus Match case. Each replacement edits the underlying text object; "Replace all" is one undo step.
4. **Links.** Draw a link area, then choose web address, email, phone, or a page in this document.
   - Existing links can be edited or deleted.
   - If PDFium can't write a page destination, page links fall back to an equivalent action via raw annotation keys; the implementation decides, and the outcome is recorded.
5. **Images.**
   - **Insert:** PNG/JPEG from disk. Move, resize, rotate in 90° steps, delete.
   - **Delete existing images:** click an image in the PDF.
6. **Whiteout.** Drag a white box over content.
   - The UI says plainly that this *covers* content and is not redaction, with a link to the Redact tab.
   - Implemented as an own annotation (movable, restylable, undoable).
7. **Custom stamps.** A stamp dialog with text, colour, and an optional "by {author}" / date line. Recent stamps are remembered in this browser.
8. **More signature styles.** About 10 bundled handwriting fonts (open licence, lazy-loaded with the sign dialog), so typed signatures look the same on every device. Camera capture uses the existing upload flow (`capture` on mobile).

**Out of this round (later rounds):**
- Forms creation.
- Document and page tools (compress, protect/unlock via qpdf-wasm, watermark, page numbers/Bates, bookmarks, metadata, crop/resize/flip/N-up, grayscale, extract images, alternate & mix).
- Conversions (PDF → JPG/PNG/TXT, images → PDF).
- OCR (English).
- Recover unsaved work.

**Excluded:** Office-format conversions and "Publish for others to fill" (it requires uploading the file).

## Approaches considered

- **Existing-text editing.**
  - **(a) Edit PDFium text objects in place** (`PdfPageTextObject::set_text`, font swap): keeps layout and vector text.
  - **(b) Whiteout plus a new text box over the old line**: simple, but leaves the old text in the file (a privacy trap).
  - **Chosen: (a).** Fall back to the font-replacement prompt when glyphs are missing.
- **Undo for edits to existing content** (text, deleting existing images).
  - **(a) Per-edit document snapshots**: simple, but slow on big files.
  - **(b) Inverse operations:** record page, object index, the old text and font, or the removed object's bytes.
  - **Chosen: (b) for text edits**, which are frequent and must be snappy. **Snapshots only for deleting an existing image**, which is rare and has no inverse in PDFium.
  - Object indices stay valid because new content is added as annotations or appended at the end of the object list.
- **Inserted images.**
  - **(a) Page-content image objects**
  - **(b) Own stamp annotations**, like signatures.
  - **Chosen: (b).** It reuses move, resize and undo; the files look the same in every reader.
- **Fonts.** TTF files served from `fonts/` under the content-versioned build, fetched on first use and cached by the service worker at runtime (a new runtime-cache rule, fonts only). Bundled in the precache list: no, to keep first load small.

## Constraints

- **Snappy:** the first page still renders under 1 s. Font and feature assets never block it. A text edit must commit and re-render its page in under 150 ms on a typical page.
- **Size:** the total download, including all fonts, stays within the 25 MB ceiling. The shell stays at or under 300 KB.
- **Privacy:** no network requests except same-origin static assets. The CSP stays as is (fonts are same-origin).
- **Every change** is undoable and marks the document dirty.
- **Licences:** fonts are SIL OFL or Apache 2.0, and the licence texts ship in `fonts/LICENSES`.

## What's left to the builder

- The exact font families and subsets, within the size ceiling.
- The detailed hit-testing for text objects (line vs. object granularity).
- The inline editor's look.
- How page-destination links are written, if the pdfium-render API is missing.
