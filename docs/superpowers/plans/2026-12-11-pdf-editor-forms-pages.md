# PDF Editor — Plan 3: Forms and Pages

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable the Forms tab (fill text / checkbox / radio / dropdown / list fields, highlight fields, clear, flatten on save) and the Pages tab (page grid with multi-select and drag-and-drop reorder, rotate, delete, insert blank, extract, merge files, split), all undoable.

**Architecture:** `pdf-core` gains `forms.rs` and `pages.rs`. Form fields are Widget annotations, so they get ids from the Plan 2 annotation id map (`AnnotMap`) and need no second id scheme. Page operations restructure the document; the engine keeps undo **snapshots** (document bytes + a clone of the id map) so a page operation is undone by restoring the snapshot, with annotation ids intact. The UI swaps the canvas for a page grid while the Pages tab is active; after any page operation the viewer, thumbnails, annotation store and selection reload from new `DocInfo`.

**Tech Stack:** as Plans 1–2. No new runtime dependencies (split output with more than one file is packed by a ~80-line store-only ZIP writer in TS).

**Spec:** `docs/superpowers/specs/2026-12-11-pdf-editor-design.md` — UI › Forms, Pages, Global; Feature mapping › Forms, Page ops; Constraints (200 MB incl. merged output, 500+ pages).

**Builds on:** Plan 2 `AnnotMap` (`invalidate_page`), `AnnotStore`, `History`, `Selection`, `Viewer.load/refresh`, `Thumbnails.load/invalidate`, `App.doc/markSaved/history`, `saveDocument`, `confirmDialog`, `showToast`, `tests/e2e/helpers.ts`.

## Global Constraints

- All geometry crossing the RPC boundary is display space: `[x, y, w, h]` points, top-left origin, after /Rotate.
- Max document size 200 MB **including merged output**: a merge whose result would exceed `MAX_BYTES` is refused with `too_large` before importing.
- Must stay responsive on 500-page documents: the page grid renders thumbnails lazily (only visible cells), reusing `Thumbnails`' LRU renderer.
- Every page and form change is undoable (⌘Z) and marks the document dirty.
- Size budget holds (shell ≤ 300 KB gzip, total ≤ 3 MB gzip).

## Review Focus

1. **Undo a page operation after annotating, then undo the annotation** → both undo correctly; annotation ids stay valid across the snapshot restore. Test: Task 3 `restore_snapshot_keeps_annotation_ids`, Task 7 e2e `undo page delete then undo annotation`.
2. **Deleting every page / the last remaining page** → refused ("A PDF needs at least one page"), document unchanged. Test: Task 3 `cannot_delete_all_pages`, Task 6 e2e `delete all pages is refused`.
3. **Merging a file that is password-protected or corrupt** → asks for the password / shows the corrupt-file message; nothing changes on refusal. Test: Task 3 `import_encrypted_needs_password`, Task 7 e2e `merge password-protected file`.
4. **Typing into a form field then pressing ⌘Z** → the field's own text undo while focused; after blur, ⌘Z reverts the committed value. Test: Task 5 e2e `form undo after blur`.
5. **Rotating a page that has annotations made in this session** → they rotate with the page and stay restylable at the right place. Test: Task 2 `rotate_keeps_own_annotations_in_place`.

---

## File Structure

```
crates/pdf-core/src/forms.rs        # FieldInfo, form_fields, form_set_text/checked/choice, flatten
crates/pdf-core/src/pages.rs        # delete/rotate/insert_blank/move/import/extract/split, snapshots
crates/pdf-core/tests/forms.rs  tests/pages.rs
tests/fixtures/form.pdf             # make-fixtures.mjs: text, multiline text, checkbox, radio group (3), combo, list
src/engine/{protocol,client,engine.worker}.ts   # new ops
src/edit/forms.ts                   # FormStore: field cache + undoable value changes
src/ui/forms/forms.ts               # Forms tab toolbar + field overlay inputs
src/ui/pages/grid.ts                # page grid (lazy thumbs, selection, drag reorder)
src/ui/pages/tools.ts               # Pages tab toolbar, merge/split/extract dialogs
src/ui/pages/zip.ts                 # store-only ZIP writer
tests/unit/zip.test.ts  tests/unit/page-select.test.ts
tests/e2e/forms.spec.ts  tests/e2e/pages.spec.ts
```

---

### Task 1: Form fields core + fixture

**Files:** Create `crates/pdf-core/src/forms.rs`, `crates/pdf-core/tests/forms.rs`; modify `lib.rs`, `annot.rs` (expose slot ids for widgets: `pub(crate) fn slot_id(page, index)`), `scripts/make-fixtures.mjs` (form.pdf via pdf-lib `getForm()`: text `name`, multiline `notes`, checkbox `agree`, radio `size` [S, M, L], dropdown `color` [Red, Green, Blue], list `fruit` [Apple, Pear]).

**Interfaces:**
```rust
#[serde(rename_all = "lowercase")] pub enum FieldKind { Text, Checkbox, Radio, Combo, List, Button, Signature, Other }
#[serde(rename_all = "camelCase")]
pub struct FieldInfo { pub id: String, pub page: u32, pub kind: FieldKind, pub name: String, pub rect: Rect,
  pub value: Option<String>, pub checked: bool, pub options: Vec<String>, pub multiline: bool, pub read_only: bool }
impl Document {
  pub fn form_fields(&mut self, page: u32) -> Result<Vec<FieldInfo>, CoreError>;
  pub fn form_set_text(&mut self, id: &str, value: &str) -> Result<(), CoreError>;     // text only
  pub fn form_set_checked(&mut self, id: &str, on: bool) -> Result<(), CoreError>;     // checkbox; radio (on only)
  pub fn form_set_choice(&mut self, id: &str, value: &str) -> Result<(), CoreError>;   // combo/list; value must be an option
  pub fn flattened_copy(&self, pdfium: &Pdfium) -> Result<Vec<u8>, CoreError>;        // save → reload → flatten all pages → save; live doc untouched
}
```
- Field id = the widget's annotation id from `AnnotMap` (radio: each widget its own id, same `name`).
- Errors: wrong kind / read-only / unknown option → `Invalid`.
- Combo/list: pdfium-render has no public setter. **Step 3 decides** between (a) writing `/V` through a text-style setter if pdfium-render exposes one generically, or (b) `FORM_SetIndexSelected` via `PdfiumLibraryBindingsAccessor` if a page/form handle is reachable; if neither works the field kind is reported with `read_only: true` and the UI shows the value disabled with a tooltip "This field can't be changed in the browser yet". Record the outcome in `docs/notes/pdfium-wasm.md`.

- [ ] **Step 1:** Fixture; `npm run fixtures`.
- [ ] **Step 2: Failing tests:** `lists_all_field_kinds` (6 logical fields → 8 widgets incl. 3 radios; names, kinds, options, rects inside page); `set_text_round_trips` (set name "Ada", save, reopen → value "Ada", and `page_text` or render shows it); `multiline_text`; `checkbox_toggle_round_trips`; `radio_selects_one` (set M → S and L unchecked after reopen); `choice_sets_value_or_is_read_only` (per Step 3 outcome); `wrong_kind_is_invalid`; `flattened_copy_has_no_fields_and_keeps_values` (copy reopened: `form_fields` empty on all pages, `page_text(0)` contains "Ada"; live doc still has fields); `field_ids_match_annotation_ids` (ids are disjoint from `annot_list` ids and stable across calls).
- [ ] **Step 3:** `cargo test -p pdf-core --test forms` → FAIL. Implement. → PASS with all prior tests. Notes file updated.
- [ ] **Step 4:** Commit `feat(core): form fields`.

### Task 2: Page operations core

**Files:** Create `crates/pdf-core/src/pages.rs`, `tests/pages.rs`; modify `document.rs` (`Document` keeps `pdfium: &'a Pdfium` so it can create/load documents), `annot.rs` (map re-keying helpers), `lib.rs`.

**Interfaces:**
```rust
impl Document {
  pub fn page_sizes(&self) -> Result<Vec<(f32, f32)>, CoreError>;
  pub fn delete_pages(&mut self, pages: &[u32]) -> Result<(), CoreError>;           // refuses deleting all → Invalid("A PDF needs at least one page")
  pub fn rotate_pages(&mut self, pages: &[u32], quarter_turns: i32) -> Result<(), CoreError>; // ±1, ±2
  pub fn insert_blank(&mut self, at: u32, size: (f32, f32)) -> Result<(), CoreError>;
  pub fn move_pages(&mut self, order: &[u32]) -> Result<(), CoreError>;             // order = new sequence of old indices (a permutation)
  pub fn import_pages(&mut self, bytes: Vec<u8>, password: Option<&str>, at: u32) -> Result<u32, CoreError>; // returns pages added
  pub fn extract_pages(&self, pages: &[u32]) -> Result<Vec<u8>, CoreError>;         // new PDF bytes, in given order
}
```
- AnnotMap follows every op: delete → drop pages and shift keys; insert/import → shift; move → permute keys; rotate → transform own `AnnotData` geometry into the new display space (a quarter turn clockwise maps `(x, y)` on a page of display size `(W, H)` to `(H − y, x)`; rects map by corners and renormalise) and rebuild nothing (PDF coordinates don't change).
- `move_pages`: if pdfium-render offers no in-place move, rebuild via a new document (`create_new_pdf` + `copy_pages_from_document` in order from a reloaded copy), then carry over the AcroForm and outline only if Step 3 shows they survive; otherwise record the loss in the notes and a test asserting what is kept. Decide in Step 3, ledger the ruling.
- `import_pages`: `MAX_BYTES` check on `current save size + bytes.len()` before importing → `TooLarge`. Password errors map like `open`.

- [ ] **Step 1: Failing tests:** `delete_pages_removes_and_keeps_order`; `cannot_delete_all_pages`; `rotate_pages_changes_display_size`; `rotate_keeps_own_annotations_in_place` (rect on page 0, rotate +1 → render shows red at the rotated position and `annot_list` rect = rotated rect; `annot_update` still works); `insert_blank_at_index` (count+1, blank page white, text of following page shifted index); `move_pages_permutation` (order [2,0,1] → page_text order); `move_rejects_non_permutation`; `annotation_ids_follow_moved_pages` (annot on old page 2 is listed on new page 0 with the same id); `import_pages_appends_other_document`; `import_encrypted_needs_password` (`password_required`, then ok with "secret"); `import_too_large_is_refused`; `extract_pages_makes_new_pdf` (2 pages, in given order, source unchanged).
- [ ] **Step 2:** FAIL → implement → `cargo test -p pdf-core` PASS.
- [ ] **Step 3:** Commit `feat(core): page operations`.

### Task 3: Snapshots (undo for structural changes) + RPC

**Files:** Modify `pages.rs`, `wasm.rs`, `src/engine/{protocol,client,engine.worker}.ts`; create `tests/e2e/engine-pages.spec.ts`.

**Interfaces:**
```rust
impl Document {
  pub fn snapshot(&self) -> Result<Snapshot, CoreError>;      // { bytes, annots: AnnotMap clone }
  pub fn restore(&mut self, s: &Snapshot) -> Result<(), CoreError>; // reload from bytes (same password), put the map back
}
```
TS client: `formFields(page)`, `formSetText(id, v)`, `formSetChecked(id, on)`, `formSetChoice(id, v)`, `deletePages(pages)`, `rotatePages(pages, turns)`, `insertBlank(at, size)`, `movePages(order)`, `importPages(bytes, password?, at)`, `extractPages(pages): Promise<Uint8Array>`, `snapshot(): Promise<number>` (worker keeps snapshots by id, LRU of 20 per doc, freed on close), `restore(id)`, `dropSnapshot(id)`, `pageSizes(): Promise<[number, number][]>`; `save({ flatten?: boolean })`. Every structural op resolves with the new `pageSizes`.
- Restore keeps the document's password (re-open with the password given at open time; the worker remembers it per docId).

- [ ] **Step 1: Failing tests:** Rust `restore_snapshot_keeps_annotation_ids` (annot a1 on page 1; snapshot; delete page 0; restore → a1 listed on page 1, `annot_update(a1)` works); `restore_encrypted_doc` (encrypted fixture opened with password, snapshot/restore ok, save still protected); e2e engine round-trip: delete page via client → `pageSizes` length 2 → restore snapshot → 3; flatten save returns bytes whose reopen has no fields.
- [ ] **Step 2:** FAIL → implement → PASS. **Step 3:** Commit `feat(engine): forms, pages and snapshots RPC`.

### Task 4: Structural history + app reload

**Files:** Create `src/edit/structure.ts`; modify `src/ui/app.ts` (`reloadDoc(info: DocInfo)` emits `docChanged`), `src/main.ts` (on `docChanged`: viewer.load(sizes) keeping current page when possible, thumbs.load, new AnnotStore cache, selection cleared), `tests/unit/history.test.ts` (no change expected — structural commands are ordinary Commands).

**Interfaces:** `runStructural(app, label, op: (e: Engine) => Promise<void>): Promise<void>` — takes a snapshot (before), runs `op`, takes a snapshot (after), pushes a Command whose `do` restores "after" (first run already applied) and `undo` restores "before"; both then `app.reloadDoc` with fresh `pageSizes`. Snapshots dropped when their history entry is dropped (History `onDrop` callback — add `onDrop(cb: (cmd) => void)` to History, called for limit-evicted, `clear`ed and redo-discarded entries; unit test `onDrop fires for evicted and discarded entries`).

- [ ] **Step 1:** Failing unit test for `onDrop`; FAIL → implement → PASS.
- [ ] **Step 2:** Commit `feat(edit): structural undo via snapshots`.

### Task 5: Forms tab

**Files:** Create `src/edit/forms.ts`, `src/ui/forms/forms.ts`, `tests/e2e/forms.spec.ts`; modify `src/main.ts`, `src/styles.css`, `src/ui/save.ts` (flatten option).

**Behaviour:** Forms tab toolbar: "Highlight fields" toggle (default on; light blue tint over each field), "Clear form" (resets all editable fields, one undo step), "Flatten when saving" checkbox (persisted per session; Save uses `save({ flatten })`; toast "Saved with form fields flattened"). While the Forms tab is active, each visible page's overlay gets real HTML controls positioned on the fields (text `input`/`textarea` for multiline, `input[type=checkbox]`, `input[type=radio]` grouped by name, `select` for combo/list), labelled with the field name. Values commit on `change` (checkbox/radio/select) or blur/Enter (text) through `FormStore.set(id, value)` → History command (undo restores the previous value) → page re-render. Read-only fields render disabled. Tab order follows page then top-to-bottom. In other tabs, no controls (fields still render via PDFium).

- [ ] **Step 1: Failing e2e:** `forms tab enabled when document has fields` (and shows "This PDF has no form fields" for three-pages.pdf); `fill text field and save round-trip` (type "Ada", blur, save, reopen → field value "Ada" shown in the input); `checkbox and radio`; `dropdown` (per Task 1 outcome: value changes, or control disabled with tooltip); `form undo after blur` (Review Focus 4); `clear form is one undo step`; `flatten on save` (reopened file has no fields; text visible as pixels); `highlight toggle`.
- [ ] **Step 2:** FAIL → implement → PASS. **Step 3:** Commit `feat(ui): forms tab`.

### Task 6: Pages grid and basic page ops

**Files:** Create `src/ui/pages/grid.ts`, `src/ui/pages/tools.ts`, `tests/unit/page-select.test.ts`, `tests/e2e/pages.spec.ts`; modify `src/main.ts`, `src/styles.css`, `src/ui/thumbnails.ts` (export the LRU renderer for reuse).

**Interfaces:** `class PageSelection { selected: Set<number>; anchor: number | null; click(i, mods: { shift, meta }): void; all(n): void; clear(): void }` (pure, unit-tested: click, shift-range, meta-toggle, select all). `class PageGrid { show(sizes); hide(); onReorder(cb: (order: number[]) => void) }` — CSS grid of cells (thumbnail + page number), lazy rendering via IntersectionObserver, keyboard: arrows move focus, Space toggles, ⌘A all, Delete deletes; drag-and-drop (pointer events, drop indicator between cells) of the selected pages.

Toolbar (Pages tab): Rotate left, Rotate right, Delete, Insert blank (after the last selected page, size of that page), Extract, Add files, Split. Buttons that need a selection are disabled without one. Delete of every page → toast "A PDF needs at least one page".

- [ ] **Step 1: Failing unit tests** (`page-select.test.ts`): `click selects one`, `shift extends from anchor`, `meta toggles`, `select all`.
- [ ] **Step 2: Failing e2e:** `pages tab shows grid of all pages`; `rotate selected pages` (thumbnail becomes landscape; back in View, page 1 is landscape); `delete pages and undo`; `delete all pages is refused`; `insert blank page`; `drag to reorder` (move page 3 before page 1 → View shows "Page 3 alpha" on page 1, via search result page); `keyboard select all and rotate`.
- [ ] **Step 3:** FAIL → implement → PASS. **Step 4:** Commit `feat(ui): page grid and page operations`.

### Task 7: Merge, extract, split

**Files:** Create `src/ui/pages/zip.ts`, `tests/unit/zip.test.ts`; modify `src/ui/pages/tools.ts`, `tests/e2e/pages.spec.ts`; `src/ui/dropzone.ts` (multiple files dropped while a document is open → offer "Add to this document" vs "Open first file").

**Behaviour:** Add files: file picker (multiple) → each file imported in order after the selection (or at end); password-protected files ask via the existing password dialog; corrupt → toast, others still added; one undo step for the whole batch. Extract: downloads `{name} (pages 2-3).pdf`. Split dialog: "Every N pages" (N ≥ 1) or "Ranges" (e.g. `1-3, 4, 5-end`, validated with inline error); one result → single download; several → `{name} (split).zip`. Dropping multiple files on an open document asks "Add N files to this document?" (Add / Open first file).

**Interfaces:** `export function zipStore(files: { name: string; bytes: Uint8Array }[]): Uint8Array` (CRC-32, no compression, UTF-8 names); `export function parseRanges(text: string, pageCount: number): number[][] | { error: string }`.

- [ ] **Step 1: Failing unit tests:** `zip round-trips through a minimal reader` (parse central directory, CRCs match); `parseRanges` cases (`"1-3, 5"`, `"4-end"`, reversed range error, out-of-range error, empty error).
- [ ] **Step 2: Failing e2e:** `merge appends pages` (3 + 1 → 4, undo → 3); `merge password-protected file` (password dialog; cancel adds nothing); `extract downloads selected pages` (download reopened → 2 pages); `split every 1 page downloads a zip of 3 PDFs`; `split ranges validation message`; `drop files onto open document offers to add`.
- [ ] **Step 3:** FAIL → implement → PASS. **Step 4:** `cargo test -p pdf-core && npx vitest run && npx playwright test && npm run build && npm run size && npm run test:prod` → all PASS. **Step 5:** Commit `feat(ui): merge, extract and split`.
