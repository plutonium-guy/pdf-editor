# PDF Editor — Plan 2: Annotate, Sign, Undo/Redo

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable the Annotate and Sign tabs: create, select, move, resize, restyle and delete native PDF annotations (highlight, underline, strikeout, ink, rectangle, ellipse, line, arrow, sticky note, text box, stamp) and signatures (drawn / typed / uploaded image, date stamp), with undo/redo across every action and an unsaved-changes guard.

**Architecture:** `pdf-core` gains an `annot` module. The engine keeps an **id map** per page (`Vec<AnnotSlot>` parallel to PDFium's annotation order) because pdfium-render cannot write `/NM`; every annotation mutation goes through the engine, so the map stays in sync. Annotations this editor creates carry their full `AnnotData` in the map (so they can be rebuilt when restyled or restored by undo); annotations from other programs are listed as `kind: "other"` and support move, hide-delete and comments only. Appearance comes from PDFium: markup types use quad points (PDFium generates the appearance), drawn shapes / stamps / text / images are Ink or Stamp annotations with appended page objects. UI draws live previews in the per-page overlay (SVG), commits to the engine, then re-renders the page.

**Tech Stack:** as Plan 1. No new runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-11-pdf-editor-design.md` — sections UI › Annotate, Sign, Global; Feature mapping › Annotations, Signatures.

**Builds on (Plan 1 interfaces):** `Document`, `geom::{to_display_rect,to_page_rect}`, `Engine` RPC, `Viewer.overlay(page)` (unrotated display space, CSS var `--s` = CSS px per point), `Viewer.refresh(pages)`, `Thumbnails.invalidate(pages)`, `Ribbon.setTools/enableTab/setPressed/onChange`, `App.markSaved()`, `confirmDialog`, `showToast`.

## Global Constraints

- All geometry crossing the RPC boundary is display space: `[x, y, w, h]` points, top-left origin, after /Rotate.
- Colors are `#rrggbb` strings; opacity is 0–1.
- Annotations must be native PDF annotations so they stay visible and movable in other readers.
- Saved signatures live only in this browser (`localStorage` key `pdf-editor.signatures`), never in the document until placed.
- No new runtime dependencies; typed signatures use the system cursive font stack `"Segoe Script", "Brush Script MT", "Snell Roundhand", cursive` rendered to an image.
- Size budget from Plan 1 still holds (shell ≤ 300 KB gzip, total ≤ 3 MB gzip).

## Review Focus

1. **Undo after save, then edit again** → undo history keeps working; deleted foreign annotations that were physically removed at save cannot be restored, and their history entries are dropped without breaking neighbours. Test: Task 4 `history drops entries for purged ids`.
2. **Annotating a rotated page (/Rotate 90) or after "Rotate view"** → the annotation lands exactly where the pointer drew it. Test: Task 1 `create_on_rotated_page_lands_in_display_space`, Task 5 e2e `draws rectangle on rotated page`.
3. **Closing the tab or opening another file with unsaved edits** → asked to confirm; cancelling keeps the work. Test: Task 8 e2e `open another file with unsaved edits asks first`.
4. **Very small or zero-size drags (accidental click with the rectangle tool)** → nothing is created. Test: Task 5 e2e `tiny drag creates nothing`.
5. **Huge uploaded signature image (e.g. 6000×4000 photo)** → downscaled to ≤ 1200 px on the long side before it reaches the engine; no freeze. Test: Task 7 unit `prepareSignatureImage downsizes`.

---

## File Structure

```
crates/pdf-core/src/annot.rs          # AnnotKind, AnnotData, AnnotInfo, id map, create/list/update/delete/move/hide/purge
crates/pdf-core/src/text_select.rs    # text_rects_between
crates/pdf-core/tests/annot.rs  tests/text_select.rs
tests/fixtures/annotated.pdf          # made by make-fixtures.mjs: page 1 has a foreign Square + Text annotation
src/engine/protocol.ts  client.ts  engine.worker.ts   # new ops
src/edit/history.ts                   # undo/redo stack
src/edit/annotations.ts               # AnnotStore: per-page cache of AnnotInfo, commands (create/update/delete/move) through History
src/ui/annotate/tools.ts              # Annotate tab toolbar + tool state
src/ui/annotate/layer.ts              # pointer handling + SVG previews in page overlays
src/ui/annotate/selection.ts          # select tool: hit test, handles, move/resize, Delete
src/ui/annotate/properties.ts         # right panel: color/opacity/width/font size + comment + comments list
src/ui/sign/signatures.ts             # saved signatures (localStorage), prepareSignatureImage
src/ui/sign/sign-dialog.ts            # draw / type / upload dialog
src/ui/sign/tools.ts                  # Sign tab toolbar
tests/unit/history.test.ts  tests/unit/signatures.test.ts
tests/e2e/annotate.spec.ts  tests/e2e/select.spec.ts  tests/e2e/sign.spec.ts  tests/e2e/undo.spec.ts
```

---

### Task 1: Annotation core — model, id map, create/list/delete/move/hide

**Files:** Create `crates/pdf-core/src/annot.rs`, `crates/pdf-core/tests/annot.rs`; modify `lib.rs`, `document.rs` (Document gains `annots: AnnotMap` built lazily per page), `scripts/make-fixtures.mjs` (annotated.pdf).

**Interfaces (Rust, all serde-serializable; TS mirrors in Task 4):**
```rust
pub type Rect = [f32; 4];               // display space
pub type Point = [f32; 2];
#[serde(rename_all = "lowercase")]
pub enum AnnotKind { Highlight, Underline, Strikeout, Ink, Rect, Ellipse, Line, Arrow, Note, Text, Stamp, Image, Other }
pub struct AnnotData {
    pub kind: AnnotKind,
    pub rect: Option<Rect>,              // rect/ellipse/note/text/stamp/image bounds
    pub rects: Vec<Rect>,                // highlight/underline/strikeout line boxes
    pub paths: Vec<Vec<Point>>,          // ink strokes; line/arrow = one 2-point path
    pub color: String, pub opacity: f32, pub width: f32,
    pub fill: Option<String>,            // rect/ellipse interior
    pub text: Option<String>,            // note comment, text-box text, stamp label
    pub font_size: Option<f32>,          // text box
    pub image: Option<ImageData>,        // signature image
}
pub struct ImageData { pub width: u32, pub height: u32, pub rgba: Vec<u8> }   // serde: rgba as bytes
pub struct AnnotInfo { pub id: String, pub page: u32, pub kind: AnnotKind, pub rect: Rect, pub own: bool,
                       pub data: Option<AnnotData>, pub contents: Option<String>, pub author: Option<String> }
impl Document {
  pub fn annot_list(&mut self, page: u32) -> Result<Vec<AnnotInfo>, CoreError>;         // excludes hidden (deleted) and Popup/Widget/Link
  pub fn annot_create(&mut self, page: u32, data: &AnnotData, id: Option<&str>) -> Result<String, CoreError>; // id given → reuse (undo)
  pub fn annot_update(&mut self, id: &str, data: &AnnotData) -> Result<(), CoreError>;  // own only: rebuild (delete+create, same id)
  pub fn annot_delete(&mut self, id: &str) -> Result<(), CoreError>;  // own → removed; foreign → hidden
  pub fn annot_restore(&mut self, id: &str) -> Result<(), CoreError>; // un-hide a foreign delete (undo)
  pub fn annot_move(&mut self, id: &str, rect: Rect) -> Result<(), CoreError>; // set bounds (move/resize); own data updated too
  pub fn annot_set_contents(&mut self, id: &str, text: &str) -> Result<(), CoreError>;
  pub fn purge_hidden(&mut self) -> Result<Vec<String>, CoreError>; // physically remove hidden foreign annots; returns purged ids
}
```
- Ids: `"a{n}"` from a per-document counter; existing annotations get ids on first `annot_list` of their page.
- Errors: unknown id → `CoreError::Invalid("unknown annotation")`; update of foreign → `Invalid("read-only annotation")`.
- PDF mapping (decided): Highlight/Underline/Strikeout → native subtype with one attachment point per rect + color/alpha. Note → Text annotation (icon "Comment") with `/Contents`. Rect → Square (stroke color/width, optional interior). Ellipse, Ink, Line, Arrow → Ink annotation with appended path objects (arrow = line + two head strokes, head length `max(8, 3*width)` pt at 30°). Stamp → Stamp annotation with appended rounded-rect border path + centred Helvetica-Bold text, label uppercased. Text → FreeText **if** Step 3 shows PDFium renders a FreeText created by pdfium-render; otherwise Stamp with appended Helvetica text objects (one per line) and `/Contents` = text. Image → Stamp with an appended image object (`PdfPageImageObject::new` + `set_bitmap` from an RGBA→BGRA `PdfBitmap`; if pdfium-render cannot build a bitmap from bytes on wasm, fall back to a Stamp with image object created via `create_image_object` after enabling the `image` crate feature for decoding — note size impact in `docs/notes/pdfium-wasm.md`). Every created annotation: `set_creator("PDF Editor")`, flags printable.
- `annot_list` rect for markup = union of rects; `kind` mapped back from subtype (Square→Rect, Text→Note, …) for own annots from `data.kind`.

- [ ] **Step 1: Fixture.** `make-fixtures.mjs` writes `annotated.pdf`: `three-pages.pdf` copy whose page 1 has a Square annotation (red, `/Rect [100 500 300 600]`, `/T (Alice)`, `/Contents (Check this)`) and a Text annotation at `[400 700 420 720]`. Run `npm run fixtures`.
- [ ] **Step 2: Write failing tests** `tests/annot.rs` (helper `dark_at(doc, page, x, y) -> bool` renders at scale 1 and checks pixel luminance < 200; `color_at` returns RGB):

```rust
#[test] fn lists_foreign_annotations() { let mut d = open("annotated.pdf"); let l = d.annot_list(0).unwrap();
    assert_eq!(l.len(), 2); let sq = l.iter().find(|a| a.kind == AnnotKind::Other || a.contents.as_deref() == Some("Check this")).unwrap();
    assert!(!sq.own); assert_eq!(sq.author.as_deref(), Some("Alice")); assert_close_rect(sq.rect, [100.0, 192.0, 200.0, 100.0]); }
#[test] fn highlight_renders_and_round_trips() { /* create Highlight over the "Page 1 alpha" search rects, yellow #ffd400 opacity 0.5;
    color_at centre is yellowish (r>200,g>180,b<150); save+reopen → annot_list(0) has 1 item whose subtype maps to Other (foreign after reopen) and rect ≈ hit rect */ }
#[test] fn underline_and_strikeout_render() { /* dark pixel row appears below / through the text box */ }
#[test] fn rect_renders_stroke_not_fill() { /* create Rect [100,100,200,100] #e5484d width 3; edge pixel red-ish; centre white */ }
#[test] fn rect_with_fill_renders_fill() { /* fill #3d63ff → centre blue-ish */ }
#[test] fn ellipse_renders() { /* point on ellipse edge (rightmost) dark, bbox corner white */ }
#[test] fn ink_renders_path() { /* path [[50,50],[150,50]] width 4 → pixel at (100,50) dark */ }
#[test] fn arrow_has_head() { /* arrow [[50,300],[250,300]] → pixel near (244,296) dark (head stroke) */ }
#[test] fn note_has_contents() { /* create Note rect [500,40,20,20] text "Hello" → list shows contents "Hello", own true */ }
#[test] fn text_box_renders_text() { /* create Text rect [72,400,300,40] text "Hello box" font 14 → page_text(0) contains "Hello box" OR dark pixels inside rect; record which path (FreeText or Stamp) in notes */ }
#[test] fn stamp_renders_label() { /* Stamp "Approved" → dark/colored pixels inside rect */ }
#[test] fn image_annotation_renders_pixels() { /* 4x4 solid black RGBA image into rect [100,600,80,40] → centre dark */ }
#[test] fn create_on_rotated_page_lands_in_display_space() { /* rotated.pdf: Rect [100,100,120,60] → render (display orientation) has red pixel at (100,130) and annot_list rect ≈ input */ }
#[test] fn delete_own_removes() { /* create, delete → annot_list empty, render white at former spot */ }
#[test] fn delete_foreign_hides_and_restore_unhides() { /* annotated.pdf delete Square id → list len 1, pixel at its edge white; restore → len 2, edge red again */ }
#[test] fn purge_hidden_removes_physically() { /* delete foreign, purge → returns [id]; save+reopen → list len 1 */ }
#[test] fn update_rebuilds_with_same_id() { /* create rect red, update to blue → same id, edge blue, list len 1 */ }
#[test] fn update_foreign_is_rejected() { assert_eq!(…annot_update(foreign_id, &data).unwrap_err().code(), "invalid"); }
#[test] fn move_changes_rect_and_rendering() { /* move own rect to [300,300,100,100] → old edge white, new edge red; works on foreign too */ }
#[test] fn create_with_given_id_reuses_it() { /* create(…, Some("a99")) → returns "a99"; later create returns a fresh id ≠ "a99" */ }
#[test] fn unknown_id_errors() { assert_eq!(open("three-pages.pdf").annot_delete("zzz").unwrap_err().code(), "invalid"); }
#[test] fn annotations_survive_save_in_other_reader_terms() { /* create one of each kind on a page, save, reopen: annot_list len == number created, all kinds render (non-white pixel inside each rect) */ }
```

- [ ] **Step 3:** `cargo test -p pdf-core --test annot` → FAIL (unresolved items).
- [ ] **Step 4:** Implement `annot.rs`. The id map is invalidated per page by any external page mutation (Plan 3 will call `annots.invalidate_page`). Record in `docs/notes/pdfium-wasm.md`: which subtypes PDFium generated appearances for, and the FreeText decision.
- [ ] **Step 5:** `cargo test -p pdf-core` → all PASS (Plan 1 tests too).
- [ ] **Step 6:** Commit `feat(core): annotations with engine-side ids`.

### Task 2: Text selection geometry

**Files:** Create `crates/pdf-core/src/text_select.rs`, `tests/text_select.rs`; modify `lib.rs`.

**Interfaces:** `Document::text_rects_between(&self, page: u32, from: Point, to: Point) -> Result<Vec<Rect>, CoreError>` — characters from the one nearest `from` to the one nearest `to` (either order), merged into one rect per text line, display space. Empty vec if the page has no text or both points are > 20 pt from any char.

- [ ] **Step 1: Failing tests:** `selects_single_word_line` (drag across "Page 1 alpha" at its baseline area → 1 rect, width ≈ hit width of "Page 1 alpha" ±6pt); `reverse_drag_same_result`; `multi_line_gives_rect_per_line` (page 2 from start of "Page 2 alpha" to end of "SECRET-TOKEN-42" → 2 rects); `far_from_text_returns_empty`; `rotated_page_rects_in_display_space` (rotated.pdf → rect taller than wide).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement via pdfium-render text chars (nearest char by loose bounds distance; group by line when vertical centre differs by > half the char height). **Step 4:** PASS. **Step 5:** Commit `feat(core): text selection rects`.

### Task 3: Engine RPC for annotations and text selection

**Files:** Modify `crates/pdf-core/src/wasm.rs`, `src/engine/{protocol.ts,client.ts,engine.worker.ts}`; create `tests/e2e/engine-annot.spec.ts`.

**Interfaces (TS):** types `AnnotKind`, `AnnotData`, `AnnotInfo` mirroring Rust (camelCase: `fontSize`; `image: { width, height, rgba: Uint8Array }`). Client methods: `annotList(page): Promise<AnnotInfo[]>`, `annotCreate(page, data, id?): Promise<string>`, `annotUpdate(id, data)`, `annotDelete(id)`, `annotRestore(id)`, `annotMove(id, rect)`, `annotSetContents(id, text)`, `purgeHidden(): Promise<string[]>`, `textRectsBetween(page, from, to): Promise<Rect[]>`. Every mutating call resolves after the change is applied; all return `EngineError` on failure. Worker `save` op calls `purge_hidden()` before saving and includes purged ids in its reply: `save(): Promise<{ bytes: Uint8Array; purged: string[] }>` (update `src/ui/save.ts`).

- [ ] **Step 1: Failing e2e** (pattern from smoke.spec `engine search and outline round-trip`): create a Rect on three-pages page 0 via `annotCreate`, `annotList(0)` returns it with `own: true`; `render(0,1)` differs from before (compare a pixel via OffscreenCanvas); `save()` returns `%PDF` bytes and `purged: []`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm run build:core && npx playwright test engine-annot save` → PASS. **Step 5:** Commit `feat(engine): annotation RPC`.

### Task 4: History (undo/redo), AnnotStore, dirty tracking

**Files:** Create `src/edit/history.ts`, `src/edit/annotations.ts`, `tests/unit/history.test.ts`; modify `src/ui/app.ts` (undo/redo buttons, ⌘Z / ⇧⌘Z / ⌘Y, `dirty` state), `src/ui/save.ts` (call `history.dropIds(purged)`, `app.markSaved()`).

**Interfaces:**
```ts
export interface Command { label: string; ids?: string[]; do(): Promise<void>; undo(): Promise<void>; }
export class History {
  constructor(opts?: { limit?: number /* 200 */ });
  async push(cmd: Command): Promise<void>;    // runs cmd.do(), clears redo stack
  async undo(): Promise<boolean>; async redo(): Promise<boolean>;
  canUndo(): boolean; canRedo(): boolean; undoLabel(): string | null; redoLabel(): string | null;
  dropIds(ids: string[]): void;               // removes entries whose ids intersect (purged at save)
  clear(): void; onChange(cb: () => void): void;
  readonly dirty: boolean; markClean(): void; // dirty = position differs from last markClean position
}
export class AnnotStore {           // per open document
  constructor(engine: Engine, history: History, onPagesChanged: (pages: number[]) => void);
  list(page: number): Promise<AnnotInfo[]>;                // cached until a change on that page
  create(page: number, data: AnnotData): Promise<string>;  // via History
  update(id: string, data: AnnotData): Promise<void>;      // own only, via History (undo restores old data)
  move(id: string, rect: Rect): Promise<void>;             // via History (undo moves back)
  remove(id: string): Promise<void>;                       // via History (undo: own → create(page, data, id); foreign → restore)
  setContents(id: string, text: string): Promise<void>;    // via History
  find(id: string): AnnotInfo | undefined;  pageOf(id): number | undefined;
  onChange(cb: (pages: number[]) => void): void;
}
```
- Calls are serialized (a mutation waits for the previous one) so fast clicks can't interleave.
- Undo/redo buttons enable from `canUndo/canRedo`; tooltip "Undo {label}". Commands run while a mutation is pending are queued, not dropped.

- [ ] **Step 1: Failing unit tests** (fake commands recording calls): `push runs do and enables undo`; `undo then redo replays`; `push after undo clears redo`; `limit drops oldest`; `dirty tracks position` (push → dirty; markClean → clean; undo → dirty; redo → clean); `history drops entries for purged ids` (3 commands, middle has ids ['a2'] → dropIds(['a2']) → undo twice runs 3rd then 1st undo); `concurrent push calls run in order`.
- [ ] **Step 2:** `npx vitest run history` → FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit `feat(edit): history and annotation store`.

### Task 5: Annotate tab — drawing tools and live previews

**Files:** Create `src/ui/annotate/{tools.ts,layer.ts}`, `tests/e2e/annotate.spec.ts`; modify `src/main.ts`, `src/styles.css`, `src/ui/ribbon.ts` usage (enable 'annotate').

**Interfaces:** `type ToolId = 'select'|'highlight'|'underline'|'strikeout'|'ink'|'rect'|'ellipse'|'line'|'arrow'|'note'|'text'|'stamp'`; `class AnnotateTools { tool: ToolId; style: { color: string; opacity: number; width: number; fill: string | null; fontSize: number }; setTool(t: ToolId): void; onChange(cb) }`; `class AnnotationLayer { constructor(viewer: Viewer, store: AnnotStore, tools: AnnotateTools, engine: Engine) }` — attaches pointer handlers to each page overlay while the Annotate or Sign tab is active; overlay gets `pointer-events: auto` only then.
- Toolbar (Annotate tab, labels/shortcuts): Select (V), Highlight (H), Underline (U), Strikeout (K), Draw (P), Rectangle (R), Ellipse (O), Line (L), Arrow (A), Note (N), Text box (T), Stamp (S, opens menu: Approved, Draft, Confidential, Reviewed, Rejected), then color swatches (#ffd400 default for markup, #e5484d default for shapes/ink, #17181c, #3d63ff, #30a46c), Width (1/2/4/8) for stroke tools.
- Behaviour: markup tools → drag selects text (`textRectsBetween`, preview = translucent rects), release creates. Ink → freehand (points every ≥ 1.5 pt, simplified with Ramer-Douglas-Peucker ε 0.6 pt before commit). Rect/Ellipse/Line/Arrow → drag (Shift constrains square/circle/45°). Drags smaller than 3 pt in both axes create nothing. Note → click creates 20×20 note then opens properties panel comment field focused. Text box → click opens an inline `textarea` at the point (font size from style, width 240 pt); Enter+⌘ or blur commits (empty → nothing). Stamp → choose label, click places 150×44 stamp centred at pointer. Esc cancels an in-progress drag/text. After create, tool stays active (except Note/Stamp/Text which return to Select).
- Pointer → display space: `(clientX - overlayRect.left) / s`, rotated inverse of view rotation (reuse `Viewer.clientToPage(page, clientX, clientY): [number, number]` — **add to Viewer**, inverse of `pageToClient`, with unit test in `tests/unit/viewer-geom.test.ts` for rotations 0/90/180/270).

- [ ] **Step 1: Failing e2e** `annotate.spec.ts` (helpers: `drag(page, pageIndex, from:[x,y], to:[x,y])` converts display points → client via `page.evaluate` on `.page-slot` boxes; `pixel(page, i, x, y)` reads the rendered canvas): `annotate tab enabled`, `highlight text by dragging` (yellowish pixel over "Page 1 alpha"), `underline and strikeout create annotations` (store list length via `window` not allowed → check thumbnails? use comments panel count in Task 6; here check pixels), `draw ink stroke`, `draws rectangle`, `draws rectangle on rotated page`, `ellipse line arrow`, `tiny drag creates nothing` (pixel unchanged & Undo disabled), `sticky note opens comment field`, `text box commit with ⌘Enter`, `stamp approved`, `escape cancels drag`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npx playwright test annotate` → PASS. **Step 5:** Commit `feat(ui): annotate tools`.

### Task 6: Select, move, resize, delete, properties and comments

**Files:** Create `src/ui/annotate/{selection.ts,properties.ts}`, `tests/e2e/select.spec.ts`; modify `layer.ts`, `src/styles.css`.

**Interfaces:** `class Selection { selected: string | null; select(id: string | null): void; onChange(cb) }`. Hit test uses `AnnotStore.list(page)` rects (topmost = last). Selected annotation shows a dashed box + 8 handles (corner + edge; markup types: no handles, not movable). Drag body → `store.move`; drag handle → `store.move` with new rect (min 6 pt); arrow keys nudge 1 pt (Shift 10 pt); Delete/Backspace → `store.remove`. Properties panel (right): for own annots, color swatches, opacity slider (10–100%), width (stroke kinds), font size (text), fill toggle (rect/ellipse) → `store.update`; for all: Comment textarea (`setContents`, committed on blur) and Author line; empty selection shows **Comments** list: every annotation with contents, grouped by page ("Page N"), click selects + scrolls to it.

- [ ] **Step 1: Failing e2e:** `click selects annotation and shows properties`, `drag moves annotation` (pixel moves), `resize with corner handle`, `delete key removes`, `change color updates rendering`, `foreign annotation can move and delete but not restyle` (annotated.pdf: no color swatches, comment shows "Check this", author "Alice"), `comments list navigates`, `escape clears selection`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit `feat(ui): selection and properties`.

### Task 7: Sign tab — create, save and place signatures; date stamp

**Files:** Create `src/ui/sign/{signatures.ts,sign-dialog.ts,tools.ts}`, `tests/unit/signatures.test.ts`, `tests/e2e/sign.spec.ts`; modify `src/main.ts`.

**Interfaces:**
```ts
export interface SavedSignature { id: string; kind: 'drawn' | 'typed' | 'image'; dataUrl: string /* PNG, transparent bg */; width: number; height: number; createdAt: number }
export function loadSignatures(): SavedSignature[];  export function saveSignature(s: SavedSignature): void;  export function deleteSignature(id: string): void;  // max 10, newest first
export async function prepareSignatureImage(src: CanvasImageSource, w: number, h: number): Promise<{ width: number; height: number; rgba: Uint8Array }>; // trims transparent margins, longest side ≤ 1200 px
export function openSignDialog(): Promise<SavedSignature | null>;  // tabs Draw / Type / Upload; "Save signature" checkbox (default on)
```
- Draw: canvas 600×200, pointer smoothing, ink color selectable (black / blue #1f3fb3), Clear button. Type: text input + 3 font variants from the cursive stack, preview. Upload: PNG/JPG, white background removed (pixels with all channels > 235 become transparent).
- Sign toolbar: "Add signature" (opens dialog), saved signatures as thumbnails (click → placement mode; × to delete), "Date" (places today's date as a Text annotation in `yyyy-mm-dd`, 12 pt), "Initials" (typed, short). Placement: ghost image follows pointer; click places at natural size scaled to 160 pt wide (keeping aspect), then becomes selected (resizable via Task 6 handles).

- [ ] **Step 1: Failing unit tests:** `prepareSignatureImage downsizes` (6000×4000 → 1200×800), `trims transparent margins`, `upload whitening makes white transparent`, `loadSignatures caps at 10 newest first`. **Failing e2e:** `draw signature and place it` (draw strokes in dialog → Place → click page → dark pixels there), `typed signature`, `saved signature reused after reload` (localStorage persists), `delete saved signature`, `date stamp places today`, `signature survives save` (download, reopen → pixels present).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit `feat(ui): signatures`.

### Task 8: Undo/redo end-to-end, unsaved-changes guard, polish

**Files:** Create `tests/e2e/undo.spec.ts`; modify `src/ui/app.ts` (`openFile` asks `confirmDialog({ title: 'Discard unsaved changes?', body: 'Your edits to "{name}" haven't been saved.', confirm: 'Discard', danger: true })` when `history.dirty`), `beforeunload` handler when dirty, title shows "• " prefix when dirty; README features list.

- [ ] **Step 1: Failing e2e:** `undo and redo a rectangle` (⌘Z removes pixels, ⇧⌘Z restores), `undo delete of foreign annotation restores it`, `undo move`, `undo restyle`, `undo after save keeps working` (create, save, create, undo → second gone, first stays), `open another file with unsaved edits asks first` (Cancel keeps doc; Discard opens new), `dirty marker in title`, `beforeunload is armed when dirty` (`page.evaluate(() => window.onbeforeunload !== null || …)` via a test-visible `data-dirty` attribute on `.app`).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** `cargo test -p pdf-core && npx vitest run && npx playwright test && npm run build && npm run size && npm run test:prod` → all PASS. **Step 5:** Commit `feat: undo/redo everywhere and unsaved-changes guard`.
