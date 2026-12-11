# Editing core (Sejda parity round 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Edit existing text in place, an embedded font library, find & replace, links, insert/delete images, whiteout, custom stamps and handwriting signature styles.

**Architecture:**
- pdf-core gains `fonts.rs` (embedded TrueType registry), `content.rs` (page text/image objects: list, edit, delete) and `links.rs`.
- Fonts are static TTFs under `public/fonts/`. They are lazy-fetched by a TS `FontLibrary` and passed to the engine once per document (`font_load`).
- Edits to existing text are undone with inverse operations. Deleting an existing image uses a snapshot.
- New visual items (images, whiteout, stamps) are own annotations, reusing Plan 2.

**Spec:** `docs/superpowers/specs/2026-12-11-editing-core-design.md`

## Global Constraints

- First page still renders under 1 s (perf e2e). Fonts and features never load before first use.
- A text edit commits and re-renders its page in under 150 ms on a normal page (asserted in e2e as "under 500 ms", which allows for CI noise).
- Total download ≤ 25 MB gzip; shell ≤ 300 KB.
- Only same-origin requests. Fonts are SIL OFL or Apache 2.0, with licences in `public/fonts/LICENSES/`.
- Every change is undoable (⌘Z) and marks the document dirty.

## Review Focus

1. **Editing text whose embedded font is a subset without the typed glyph** → Font replacement prompt; on confirm, the line uses the bundled font and the saved file renders it. Test: Task 2 `edit_text_missing_glyph_reports_chars`, Task 3 e2e `font replacement prompt`.
2. **Undo a text edit after other edits on the same page** (new annotations, another text edit) → restores exactly the original text and style. Test: Task 2 `undo_text_edit_after_other_edits`.
3. **Replace all across many pages, then undo** → one undo step, every page restored. Test: Task 4 e2e `replace all is one undo step`.
4. **Link clicked in another reader** → the URI or page destination works after save. Test: Task 5 `link_round_trips_uri_and_page`.
5. **Fonts offline after first use** → a text box in a font used once before still works offline. Test: Task 1 prod e2e `fonts cached after first use`.

---

### Task 1: Font library + embedded fonts for new text

**Files:**
- Create: `scripts/fetch-fonts.mjs` (pinned URLs and sha256 → `public/fonts/*.ttf`, `public/fonts/fonts.json`, `LICENSES/`), `crates/pdf-core/src/fonts.rs`, `src/edit/fonts.ts`, `tests/unit/fonts.test.ts`.
- Modify: `annot.rs` (`AnnotData.font_family`, `font_style`), `wasm.rs`, protocol/worker/client (`fontLoad(family, style, bytes)`), the properties panel font picker, `src/sw/core.ts` (runtime cache for `fonts/`), the size check.

**Interfaces:**
- `Document::font_load(&mut self, key: &str, ttf: Vec<u8>) -> Result<(), CoreError>` (key = `"Family|regular|bold|italic|bolditalic"`).
- `AnnotData { font_family: Option<String>, bold: bool, italic: bool }`. Text, Stamp and Note build with the loaded font when present, otherwise Helvetica.
- TS: `FontLibrary.families(): FontFamily[]`, `FontLibrary.ensure(engine, family, style): Promise<void>` (fetch once, load into the engine once per docId).

**Families:**
- Text: Liberation Sans/Serif/Mono (metric-compatible with Arial/Times/Courier), Lato, Open Sans, PT Sans, PT Serif, Noto Sans, Noto Serif, Source Code Pro (statics; 4 styles where available).
- Handwriting (Task 7): ~10.

- [ ] Tests:
  - Rust `text_box_with_embedded_font_round_trips` (saved bytes contain `/FontFile2`; reopened text extracts "Café ŞĞ"; the glyph renders dark pixels).
  - Unit `FontLibrary fetches once and loads per document`.
  - SW unit `fonts are cached at runtime, documents never`.
  - e2e `font picker changes text box font`.
  - Prod e2e `fonts cached after first use`.
- [ ] FAIL → implement → PASS → commit `feat: embedded font library`.

### Task 2: Existing text objects (core)

**Files:** `crates/pdf-core/src/content.rs`, `tests/content.rs`, `wasm.rs`.

**Interfaces:**
```rust
pub struct TextObjInfo { index: u32, rect: Rect, text: String, font: String, size: f32, color: String, bold: bool, italic: bool, editable: bool }
fn text_objects(&self, page) -> Vec<TextObjInfo>                 // display space, PDFium object order
fn text_object_at(&self, page, point) -> Option<TextObjInfo>     // topmost containing the point (2 pt tolerance)
fn text_edit(&mut self, page, index, edit: &TextEdit) -> Result<TextEditUndo, CoreError>
    // TextEdit { text, size?, color?, font_family?, bold?, italic? }
    // Missing glyphs → CoreError::MissingGlyphs(chars) (code "missing_glyphs")
fn text_restore(&mut self, page, undo: &TextEditUndo) -> Result<(), CoreError>   // exact inverse
```
The object is replaced in place: same index and matrix, regenerated content. `TextEditUndo` carries the old object's text, font handle key and style.

- [ ] Tests: `lists_text_objects_with_rects`, `edit_text_changes_extracted_text`, `edit_text_style_size_color`, `edit_text_missing_glyph_reports_chars`, `edit_with_bundled_font_after_missing_glyph`, `undo_text_edit_after_other_edits`, `edit_on_rotated_page`.
- [ ] FAIL → implement → PASS → commit `feat(core): edit existing text`.

### Task 3: Edit text UI

**Files:** `src/ui/annotate/edit-text.ts`, `src/edit/content.ts` (ContentStore: undoable text edits), `tests/e2e/edit-text.spec.ts`; modify tools (new tool "Edit text", key E), styles.

**Behaviour:**
- With Edit text active, hovering a text object outlines it. Clicking opens an inline editor over it (same font size, colour, and a close web font).
- The properties panel shows the font family, size, colour and B/I.
- Enter or blur commits; Esc cancels; Shift+Enter is ignored (single line).
- `missing_glyphs` opens "Font replacement": "{font} has no {chars}. Use {closest bundled font} instead?" with Replace, Cancel and "Always use for this font".
- A click on a page without text objects shows the toast "This page has no editable text (it may be a scan)."

- [ ] e2e: `edit text in place and save round-trip`, `font replacement prompt`, `undo text edit`, `edit text is snappy` (commit → page re-rendered < 500 ms), `scanned page hint`.
- [ ] FAIL → implement → PASS → commit `feat(ui): edit existing text`.

### Task 4: Find & replace

**Files:** `content.rs` (`replace_text(query, replacement, case_sensitive, limit) -> Vec<(page, TextEditUndo)>`), the search bar (replace row, toggled by a "Replace" button or ⌘⌥F), `tests/e2e/replace.spec.ts`.

**Behaviour:**
- Replace changes the current match. Replace all changes every match as one undo step (undo restores each object).
- Matches that span text objects are replaced when the entire match lies within one object, otherwise skipped. The toast reports "Replaced N of M (K span several text runs and were skipped)".
- Missing glyphs fall back to the replacement font automatically, with a toast.

- [ ] Tests: Rust `replace_all_across_pages`, `replace_respects_case`; e2e `replace current match`, `replace all is one undo step`.
- [ ] FAIL → implement → PASS → commit `feat: find and replace`.

### Task 5: Links

**Files:** `crates/pdf-core/src/links.rs`, `tests/links.rs`, `src/ui/annotate/links.ts`, `tests/e2e/links.spec.ts`.

**Interfaces:**
- `LinkInfo { id, page, rect, target: LinkTarget }`, where `LinkTarget = Uri(String) | Page(u32)`.
- `links(page)`, `link_create(page, rect, target) -> id`, `link_update(id, target)`, `link_delete(id)`, `link_restore`.
- Ids come from AnnotMap. Link widgets are no longer filtered out of the map; annot_list still hides them.

**Behaviour:**
- Link tool (key K→ "Link", key I): drag a rect, then the dialog: Web address / Email / Phone / Page in this document.
- Email and phone are stored as `mailto:` and `tel:` URIs.
- In Select mode, clicking an existing link shows the same dialog with Delete.
- Page targets: try PDFium; if there is no writer, set `/Dest [page /Fit]` through raw annotation keys (the Rust test proves it after save via `FPDFLink_GetDest`).

- [ ] Tests: `link_round_trips_uri_and_page`, `link_update_and_delete_undo`; e2e `add web link`, `edit existing link`, `page link`.
- [ ] FAIL → implement → PASS → commit `feat: links`.

### Task 6: Images

**Files:** `content.rs` (`image_objects(page)`, `image_delete(page, index)`), `src/ui/annotate/images.ts`, `tests/e2e/images.spec.ts`; modify `annot.rs` (rotation for own images through the existing `rotation` field: `annot_rotate(id, quarter_turns)`).

**Behaviour:**
- Insert image: file picker (PNG/JPEG, downscaled to ≤ 2000 px), placed at the page centre or by click, as an own image annotation.
- Toolbar on selection: Rotate 90°, Delete.
- Delete existing image (Select mode, click a page image): one undo step, using a snapshot.

- [ ] Tests: Rust `image_objects_and_delete`, `rotate_own_image`; e2e `insert move resize rotate image`, `delete existing image and undo`.
- [ ] FAIL → implement → PASS → commit `feat: images`.

### Task 7: Whiteout, custom stamps, signature styles

**Files:** `src/ui/annotate/tools.ts`, `src/ui/annotate/stamp-dialog.ts`, `src/ui/sign/sign-dialog.ts`, `scripts/fetch-fonts.mjs` (handwriting set), `tests/e2e/whiteout-stamps.spec.ts`.

**Behaviour:**
- **Whiteout:** tool W draws an own Rect annotation with white fill and no visible border. The first use shows the hint "Whiteout covers content; it doesn't remove it. Use Redact to remove."
- **Custom stamp:** "Custom…" in the stamp menu → dialog (text, colour, "by {name}", date format: none / date / date + time) → placed like stamps. The last 5 are remembered in localStorage and appear in the menu.
- **Signature styles:** the Type tab lists about 10 handwriting fonts, loaded with `FontFace` from `fonts/` on dialog open. Their previews render once loaded.

- [ ] e2e: `whiteout covers text and is undoable`, `custom stamp with author and date`, `typed signature styles load`.
- [ ] Final: `cargo test -p pdf-core && npx vitest run && npx playwright test && npm run build && npm run test:prod` → commit `feat: whiteout, custom stamps, signature styles`.
