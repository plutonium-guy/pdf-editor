# Move, hover-delete and file size — design (2026-12-12)

User report: (1) can't move a text box; (2) every edit should be deletable by hovering it and clicking a bin; (3) Compress makes files bigger after a few edits (869 KB → 1.02 MB).

## Findings
- **Move:** dragging works only on the Annotate/Sign tab with the Select tool. With the Text box tool active, clicking a text box opens a new editor instead. Nothing shows that edits can be dragged (no move cursor). The pointerdown handler awaits an async hit test, so a quick click-drag can release before the gesture starts and the box then follows the mouse with no button down. Touch drags scroll the page because `touch-action` stays default in Select mode.
- **Size:** one "Hello world" text box adds 226 KB to big.pdf. The whole LiberationSans TTF is embedded (213 KB stream), along with W/ToUnicode tables built from the font's full cmap. Text boxes, stamps, watermarks and edited text all embed this way. qpdf can't shrink fonts, so Compress can't win the bytes back.
- Inserted JPEG photos are re-encoded as Flate RGB. That is several times larger than the source JPEG.

## Approaches
- Fonts:
  - (a) Subset the font at save time by rewriting the PDF (needs content-stream parsing). Rejected.
  - **(b, chosen)** Embed a glyph-ID-preserving subset instead of the full font, covering a Latin base set plus the characters actually drawn. If later text needs new glyphs, embed a grown subset. Rust only, no PDF rewriting.
- Images: **pass JPEG sources through unchanged** (when EXIF orientation is upright and the image isn't downscaled). PNG keeps Flate, because it is lossless and suits screenshots.
- Compress: same qpdf pass, plus an optional "Compress images" level that re-encodes large opaque page images as JPEG at a target resolution.

## Design
1. `fonts.rs`: `subset_ttf(ttf, chars) -> Vec<u8>`.
   - Keeps glyph IDs and empties every glyph that isn't used (composite components are kept).
   - Truncates to the highest glyph used.
   - Removes hinting and layout tables (fpgm, prep, cvt, hdmx, LTSH, VDMX, kern, GPOS, GSUB, GDEF, DSIG, JSTF, MATH, gasp) and glyph instructions.
   - Uses post format 3.
   - Writes a new cmap (3,1 format 4 for the BMP, plus 3,10 format 12 when needed) holding only the kept characters.
   `font_token(key, text)` embeds a subset covering the base set ∪ every character seen so far. A new token is embedded only when the text needs characters outside the current subset.
2. Images: `ImageData.jpeg: Option<bytes>` → `PdfPageImageObject::new_from_jpeg_reader`. The TS `decodeImage` keeps the original JPEG bytes when the file is a JPEG, orientation is 1 or absent, and no downscale is needed.
3. Hover layer (`src/ui/annotate/hover.ts`):
   - Works on the Annotate and Sign tabs, with any tool, for mouse and pen.
   - Hovering an annotation shows an outline plus a floating bin button ("Delete …"). The bin is also on the selection box, for touch users.
   - In the Select and Text box tools, the hover body has a move cursor and pressing it starts a move.
   - The selection layer hit-tests synchronously against the store cache. The race is fixed, and Select mode sets `touch-action: none` on the selection box.
4. Compress dialog: choose a level.
   - **Lossless:** today's qpdf pass.
   - **Balanced:** images to 150 dpi, JPEG quality 75.
   - **Small:** 100 dpi, quality 60.
   Rust `compress_images(dpi, quality)` re-encodes opaque raster images whose effective resolution is above the target (images with an SMask are skipped), then runs qpdf. The result is never bigger than the normal save.

## Non-goals
Subsetting fonts already inside opened PDFs; a cancel/progress dialog for compression.
