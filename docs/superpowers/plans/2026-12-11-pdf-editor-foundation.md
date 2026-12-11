# PDF Editor — Plan 1: Foundation, Viewer, Save

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A working in-browser PDF viewer on the final architecture (Rust `pdf-core` + pdfium-render + PDFium WASM in a Web Worker, Layout A ribbon UI) that opens, renders, searches and re-saves PDFs, with both risky spikes (two-module WASM load, rasterize redaction) proven.

**Architecture:** `crates/pdf-core` holds all document logic in plain Rust (natively testable against a native PDFium dylib) plus a thin `wasm-bindgen` layer. A module Web Worker loads PDFium WASM and `pdf-core` WASM, exposing a typed RPC to the TypeScript UI. UI is vanilla TypeScript + Vite, no framework.

**Tech Stack:** Rust 1.97 + `pdfium-render` 0.9.x + `wasm-bindgen` / `wasm-pack`; PDFium binaries from `bblanchon/pdfium-binaries` (pinned release, wasm + mac-arm64); TypeScript, Vite, Vitest, Playwright (Chromium); `pdf-lib` (dev only, fixtures); `qpdf` (dev only, encrypted fixture).

**Spec:** `docs/superpowers/specs/2026-12-11-pdf-editor-design.md`

**Later plans (not in this one):** Plan 2 — Annotate + Sign + undo/redo. Plan 3 — Forms + Pages grid (merge/split/reorder/rotate/insert/extract). Plan 4 — Redact UI + PWA polish. Each builds on the interfaces produced here.

## Global Constraints

- Files never leave the machine: production CSP `connect-src 'self'`, no network calls with document data.
- Permissive licenses only (MIT/Apache/BSD). No AGPL, no ELv2.
- App shell to interactive drop zone ≤ 300 KB compressed (gzip); total before first page renders ≤ 3 MB compressed. PDFium + `pdf-core` WASM start downloading immediately, in parallel with the shell.
- Max input file size 200 MB (`200 * 1024 * 1024` bytes); larger files show "This file is too large (max 200 MB)." and nothing crashes.
- Rendered page bitmaps are never all held at once: visible pages ± 1 plus an LRU of thumbnails.
- UI thread never runs PDFium; all engine work happens in the worker.
- Theme follows system light/dark by default.
- Pin exact versions of `pdfium-render` and the PDFium release (record in `scripts/pdfium-version.json`).
- Dev server port 5321 (siblings use 5320).

## Review Focus

1. **Non-PDF or corrupt file dropped** (e.g. a `.png` renamed `.pdf`, truncated download) → friendly "Couldn't open this file — it isn't a valid PDF." and app stays usable. Test: Task 2 `open_corrupt_returns_corrupt`, Task 6 e2e `opens corrupt file with error`.
2. **Password-protected PDF, wrong password entered** → prompt says "Wrong password", lets user retry or cancel; no crash, no unlocked state. Test: Task 2 `open_encrypted_*`, Task 6 e2e `password retry`.
3. **Pages with /Rotate or non-letter sizes (landscape, A3, tiny receipts)** → rendered upright at correct aspect ratio, thumbnails match. Test: Task 2 `page_size_respects_rotation`, Task 7 e2e `mixed page sizes`.
4. **Fast scroll / zoom spam on a 500-page file** → no stale bitmap painted over a newer one, memory stays bounded, UI stays responsive. Test: Task 5 `scheduler drops stale renders`, Task 9 perf e2e.
5. **Dropping a second file while one is open, or dropping multiple files** → second file replaces the first (single-document in Plan 1; merge comes in Plan 3); multiple files → open the first, toast "Opened first file; merge comes in Pages tab." Test: Task 6 e2e `drop replaces document`.

---

## File Structure

```
pdf-editor/
  Cargo.toml                       # workspace
  crates/pdf-core/
    Cargo.toml
    src/lib.rs                     # mod decls, re-exports
    src/error.rs                   # CoreError enum
    src/document.rs                # Document: open/page_count/page_size/render/save
    src/text.rs                    # search, outline
    src/redact.rs                  # rasterize redaction (spike → keeper)
    src/wasm.rs                    # #[cfg(wasm32)] wasm-bindgen wrapper PdfDoc
    tests/common/mod.rs            # pdfium() loader for native tests, fixture paths
    tests/document.rs  tests/text.rs  tests/redact.rs
  scripts/
    pdfium-version.json            # pinned release tag + sha256 per asset
    fetch-pdfium.mjs               # downloads wasm + native pdfium into vendor/
    make-fixtures.mjs              # generates tests/fixtures/*.pdf
    build-core.sh                  # wasm-pack build → src/engine/pkg
    size-check.mjs                 # gzip budget gate
  vendor/                          # gitignored: pdfium-wasm/, pdfium-native/
  tests/fixtures/                  # generated PDFs (committed except big.pdf)
  tests/unit/                      # vitest
  tests/e2e/                       # playwright
  index.html
  vite.config.ts  playwright.config.ts  tsconfig.json  package.json
  src/
    main.ts                        # boot: start engine load, mount app
    engine/protocol.ts             # request/response types
    engine/client.ts               # Engine class (main thread)
    engine/engine.worker.ts        # worker: loads wasm, dispatches
    engine/scheduler.ts            # render queue with cancellation
    ui/app.ts                      # layout shell, state wiring
    ui/ribbon.ts                   # tabs + contextual toolbar
    ui/dropzone.ts                 # empty state, file input, size/type checks
    ui/password-dialog.ts
    ui/viewer.ts                   # continuous virtualized page canvas
    ui/thumbnails.ts               # left panel: thumbs / outline / results tabs
    ui/search.ts                   # ⌘F bar + results
    ui/toast.ts
    ui/theme.ts
    ui/save.ts                     # download / save-as
    styles.css
```

---

### Task 1: Scaffold + two-module WASM spike

Proves the riskiest integration first: PDFium WASM + `pdf-core` WASM both loaded inside a module Web Worker, returning page count to the page.

**Files:**
- Create: `Cargo.toml`, `crates/pdf-core/{Cargo.toml,src/lib.rs,src/error.rs,src/wasm.rs}`, `scripts/{pdfium-version.json,fetch-pdfium.mjs,build-core.sh,make-fixtures.mjs}`, `package.json`, `vite.config.ts`, `playwright.config.ts`, `tsconfig.json`, `index.html`, `src/main.ts`, `src/engine/{protocol.ts,client.ts,engine.worker.ts}`, `tests/e2e/smoke.spec.ts`, `.gitignore`, `docs/notes/pdfium-wasm.md`

**Interfaces:**
- Produces: `npm run fetch:pdfium`, `npm run build:core`, `npm run fixtures`; `Engine.create(): Promise<Engine>`; `engine.open(bytes: ArrayBuffer, password?: string): Promise<DocInfo>` with `DocInfo = { pageCount: number }` (extended in Task 2); fixtures `tests/fixtures/{three-pages.pdf, mixed-sizes.pdf, rotated.pdf, outline.pdf, encrypted.pdf (password "secret"), corrupt.pdf}`, plus `big.pdf` (500 pages, gitignored, generated).

- [ ] **Step 1:** `git init`, `.gitignore` (`node_modules`, `dist`, `target`, `vendor`, `src/engine/pkg`, `tests/fixtures/big.pdf`, `.superpowers`, `test-results`). Cargo workspace with `crates/pdf-core` (`crate-type = ["cdylib","rlib"]`; deps `pdfium-render` pinned 0.9.x exact, `wasm-bindgen`, `serde`, `serde-wasm-bindgen`, `thiserror`; release profile `opt-level="z"`, `lto=true`, `codegen-units=1`, `panic="abort"`).
- [ ] **Step 2:** `scripts/pdfium-version.json` pins one bblanchon release tag with assets `pdfium-wasm.tgz` and `pdfium-mac-arm64.tgz` + sha256. `fetch-pdfium.mjs` downloads, verifies sha256, extracts to `vendor/pdfium-wasm/` and `vendor/pdfium-native/`. Verify: `npm run fetch:pdfium && ls vendor/pdfium-wasm vendor/pdfium-native/lib` shows `pdfium.js`, `pdfium.wasm`, `libpdfium.dylib`.
- [ ] **Step 3:** `make-fixtures.mjs` (pdf-lib, Helvetica) writes the fixtures listed above. Text content: `three-pages.pdf` page n contains `"Page {n} alpha"`, page 2 also `"SECRET-TOKEN-42"`; `mixed-sizes.pdf` pages Letter, A3 landscape (1190.55×841.89), 200×600; `rotated.pdf` one Letter page with `/Rotate 90`; `outline.pdf` 3 pages with outline "Intro"→p1, "Body"→p2 (child "Detail"→p3); `corrupt.pdf` = first 500 bytes of `three-pages.pdf`; `big.pdf` 500 Letter pages each with `"Big page {n}"`; `encrypted.pdf` via `qpdf --encrypt secret secret 256 -- three-pages.pdf encrypted.pdf` (script exits with clear message if `qpdf` missing: "Install qpdf: brew install qpdf").
- [ ] **Step 4: Write failing e2e** `tests/e2e/smoke.spec.ts`:

```ts
test('worker loads both wasm modules and opens a pdf', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('3');
});
```

- [ ] **Step 5:** Run `npx playwright test smoke` → FAIL (no input / no engine).
- [ ] **Step 6:** Implement the spike: `src/wasm.rs` exports `PdfDoc::open(bytes: &[u8], password: Option<String>) -> Result<PdfDoc, JsError>` and `page_count(&self) -> u32`, plus re-exports pdfium-render's `initialize_pdfium_render`. `engine.worker.ts` (module worker) imports `vendor/pdfium-wasm/pdfium.js` factory and `src/engine/pkg` init, then calls `initialize_pdfium_render(pdfiumModule, coreWasmModule, false)` following pdfium-render's `examples/wasm` exactly. `build-core.sh`: `wasm-pack build crates/pdf-core --target web --release --out-dir ../../src/engine/pkg`. Minimal `index.html` with file input + `[data-testid=page-count]`.
- [ ] **Step 7:** Run `npm run build:core && npx playwright test smoke` → PASS.
- [ ] **Step 8:** Write `docs/notes/pdfium-wasm.md`: exact versions, how the two modules are initialized, worker type (module vs classic) that worked, any heap/memory flags, and measured gzip sizes of `pdfium.wasm`, `pdf_core_bg.wasm`. If PDFium gzip alone > 2.7 MB, stop and report to the user (budget decision per spec).
- [ ] **Step 9:** Commit `feat: scaffold and prove pdfium + pdf-core wasm in worker`.

---

### Task 2: Core document API (open, errors, size, render, save)

**Files:**
- Create: `crates/pdf-core/src/document.rs`, `crates/pdf-core/tests/common/mod.rs`, `crates/pdf-core/tests/document.rs`
- Modify: `crates/pdf-core/src/{lib.rs,error.rs,wasm.rs}`, `src/engine/{protocol.ts,client.ts,engine.worker.ts}`

**Interfaces:**
- Consumes: fixtures, native dylib from Task 1.
- Produces (Rust):
  - `pub const MAX_BYTES: usize = 200 * 1024 * 1024;`
  - `pub enum CoreError { TooLarge, PasswordRequired, WrongPassword, Corrupt, PageOutOfRange(u32), Pdfium(String) }` with `code(&self) -> &'static str` returning `"too_large" | "password_required" | "wrong_password" | "corrupt" | "page_out_of_range" | "pdfium"`.
  - `pub struct Document<'a>`; `Document::open(pdfium: &'a Pdfium, bytes: Vec<u8>, password: Option<&str>) -> Result<Document<'a>, CoreError>`
  - `fn page_count(&self) -> u32`
  - `fn page_size(&self, index: u32) -> Result<(f32, f32), CoreError>` — points, **as displayed** (after /Rotate).
  - `fn render(&self, index: u32, scale: f32) -> Result<Rendered, CoreError>`; `pub struct Rendered { pub width: u32, pub height: u32, pub rgba: Vec<u8> }`; scale 1.0 = 72 DPI; annotations and form fields drawn.
  - `fn save(&self) -> Result<Vec<u8>, CoreError>`
  - `fn was_encrypted(&self) -> bool`
- Produces (TS, `protocol.ts`): `DocInfo = { pageCount: number; pageSizes: [number, number][]; encrypted: boolean }`; `EngineError = { code: CoreErrorCode; message: string }`; `engine.render(index, scale): Promise<ImageBitmap>`; `engine.save(): Promise<Uint8Array>`.
- Note: wasm `PdfDoc` must own its `Pdfium`/document; pick the pattern pdfium-render recommends (e.g. `'static` Pdfium via `OnceLock`) and note it in `docs/notes/pdfium-wasm.md`.

- [ ] **Step 1: Write failing tests** `tests/document.rs` (`common::pdfium()` binds `vendor/pdfium-native/lib/libpdfium.dylib`):

```rust
#[test] fn open_reports_page_count() { assert_eq!(open("three-pages.pdf").page_count(), 3); }
#[test] fn open_corrupt_returns_corrupt() { assert_eq!(open_err("corrupt.pdf").code(), "corrupt"); }
#[test] fn open_non_pdf_returns_corrupt() { assert_eq!(open_bytes_err(b"\x89PNG....".to_vec()).code(), "corrupt"); }
#[test] fn open_too_large_rejected_before_parsing() { assert_eq!(open_bytes_err(vec![0; MAX_BYTES + 1]).code(), "too_large"); }
#[test] fn open_encrypted_without_password() { assert_eq!(open_err("encrypted.pdf").code(), "password_required"); }
#[test] fn open_encrypted_wrong_password() { assert_eq!(open_pw_err("encrypted.pdf", "nope").code(), "wrong_password"); }
#[test] fn open_encrypted_right_password() { let d = open_pw("encrypted.pdf", "secret"); assert_eq!(d.page_count(), 3); assert!(d.was_encrypted()); }
#[test] fn page_size_mixed() { let d = open("mixed-sizes.pdf");
    assert_close(d.page_size(0).unwrap(), (612.0, 792.0));
    assert_close(d.page_size(1).unwrap(), (1190.55, 841.89));
    assert_close(d.page_size(2).unwrap(), (200.0, 600.0)); }
#[test] fn page_size_respects_rotation() { assert_close(open("rotated.pdf").page_size(0).unwrap(), (792.0, 612.0)); }
#[test] fn page_out_of_range() { assert_eq!(open("three-pages.pdf").page_size(3).unwrap_err().code(), "page_out_of_range"); }
#[test] fn render_dimensions_follow_scale() { let r = open("three-pages.pdf").render(0, 2.0).unwrap();
    assert_eq!((r.width, r.height), (1224, 1584)); assert_eq!(r.rgba.len(), 1224 * 1584 * 4);
    assert!(r.rgba.chunks(4).any(|p| p[0] < 128)); /* some dark text pixels */ }
#[test] fn save_round_trips() { let bytes = open("three-pages.pdf").save().unwrap(); assert_eq!(open_bytes(bytes).page_count(), 3); }
```

- [ ] **Step 2:** `cargo test -p pdf-core` → FAIL (unresolved items).
- [ ] **Step 3:** Implement `document.rs`. Size check happens before calling PDFium. Map PDFium load errors: `FPDF_ERR_PASSWORD` → `PasswordRequired` if no password else `WrongPassword`; format/file errors → `Corrupt`. Render via pdfium-render with `PdfRenderConfig` set to target width/height from `page_size × scale` rounded, `render_form_data(true)`, annotations on, RGBA output.
- [ ] **Step 4:** `cargo test -p pdf-core` → all PASS.
- [ ] **Step 5:** Expose in `wasm.rs` (`page_sizes() -> Vec<f32>` flat, `render(index, scale) -> RenderedJs {width,height,rgba}`, `save() -> Vec<u8>`, errors as `JsError` whose message is `"{code}: {text}"`). Worker turns RGBA into `ImageBitmap` via `createImageBitmap(new ImageData(...))` and transfers it. Client parses error `code`.
- [ ] **Step 6:** Extend `smoke.spec.ts` with `renders first page` (canvas `[data-testid=page-0]` has non-zero width) → `npm run build:core && npx playwright test smoke` PASS.
- [ ] **Step 7:** Commit `feat(core): document open, errors, page sizes, render, save`.

---

### Task 3: Text search + outline in core

**Files:**
- Create: `crates/pdf-core/src/text.rs`, `crates/pdf-core/tests/text.rs`
- Modify: `crates/pdf-core/src/{lib.rs,wasm.rs}`, `src/engine/{protocol.ts,client.ts,engine.worker.ts}`

**Interfaces:**
- Produces (Rust): `pub struct Hit { pub page: u32, pub rects: Vec<[f32; 4]> }` (rect = `[x, y, w, h]` in displayed-page points, origin **top-left**); `Document::search(&self, query: &str, case_sensitive: bool) -> Result<Vec<Hit>, CoreError>`; `pub struct OutlineItem { pub title: String, pub page: Option<u32>, pub children: Vec<OutlineItem> }`; `Document::outline(&self) -> Vec<OutlineItem>`; `Document::page_text(&self, index: u32) -> Result<String, CoreError>` (used by redaction tests).
- Produces (TS): `engine.search(query, caseSensitive): Promise<Hit[]>`, `engine.outline(): Promise<OutlineItem[]>`.

- [ ] **Step 1: Write failing tests:**

```rust
#[test] fn search_finds_all_pages() { let h = open("three-pages.pdf").search("alpha", false).unwrap();
    assert_eq!(h.iter().map(|h| h.page).collect::<Vec<_>>(), vec![0, 1, 2]); }
#[test] fn search_case_insensitive_default() { assert_eq!(open("three-pages.pdf").search("ALPHA", false).unwrap().len(), 3); }
#[test] fn search_case_sensitive() { assert!(open("three-pages.pdf").search("ALPHA", true).unwrap().is_empty()); }
#[test] fn search_rect_inside_page_top_left_origin() { let d = open("three-pages.pdf");
    let r = d.search("SECRET-TOKEN-42", false).unwrap()[0].rects[0]; let (w, h) = d.page_size(1).unwrap();
    assert!(r[0] >= 0.0 && r[1] >= 0.0 && r[0] + r[2] <= w && r[1] + r[3] <= h && r[2] > 0.0); }
#[test] fn search_empty_query_returns_nothing() { assert!(open("three-pages.pdf").search("", false).unwrap().is_empty()); }
#[test] fn outline_nested() { let o = open("outline.pdf").outline();
    assert_eq!(o[0].title, "Intro"); assert_eq!(o[1].children[0].title, "Detail"); assert_eq!(o[1].children[0].page, Some(2)); }
#[test] fn outline_absent_is_empty() { assert!(open("three-pages.pdf").outline().is_empty()); }
```

- [ ] **Step 2:** `cargo test -p pdf-core --test text` → FAIL.
- [ ] **Step 3:** Implement with pdfium-render's text page search and bookmarks APIs; convert PDF bottom-left coords and page rotation to displayed top-left coords (one helper `to_display_rect(page, rect) -> [f32;4]` reused later by annotations in Plan 2).
- [ ] **Step 4:** `cargo test -p pdf-core` → PASS.
- [ ] **Step 5:** Wire through `wasm.rs` (serde-wasm-bindgen) and engine client.
- [ ] **Step 6:** Commit `feat(core): text search and outline`.

---

### Task 4: Rasterize redaction (spike that stays)

Proves the spec's redaction approach now; Plan 4 adds the UI.

**Files:**
- Create: `crates/pdf-core/src/redact.rs`, `crates/pdf-core/tests/redact.rs`
- Modify: `crates/pdf-core/src/{lib.rs,wasm.rs}`

**Interfaces:**
- Produces: `pub const REDACT_DPI: f32 = 200.0;` `Document::redact_rasterize(&mut self, page: u32, rects: &[[f32; 4]]) -> Result<(), CoreError>` — rects in displayed top-left points (same space as `Hit.rects`). Replaces all page objects (and flattens annotations) with one image of the page rendered at `REDACT_DPI` with rects filled pure black. Page size unchanged.

- [ ] **Step 1: Write failing tests:**

```rust
#[test] fn redacted_text_not_extractable_after_save() {
    let mut d = open("three-pages.pdf");
    let r = d.search("SECRET-TOKEN-42", false).unwrap()[0].rects.clone();
    d.redact_rasterize(1, &r).unwrap();
    let d2 = open_bytes(d.save().unwrap());
    assert!(!d2.page_text(1).unwrap().contains("SECRET"));
    assert!(!d2.page_text(1).unwrap().contains("alpha")); // whole page rasterized
    assert!(d2.page_text(0).unwrap().contains("Page 1 alpha")); // other pages untouched
}
#[test] fn redacted_area_is_black() { /* render page 1 at scale 1, sample pixel at centre of rect → (0,0,0) */ }
#[test] fn redact_keeps_page_size() { /* page_size(1) equal before/after */ }
#[test] fn redact_empty_rects_is_noop_error() { assert!(open("three-pages.pdf").redact_rasterize(1, &[]).is_err()); }
#[test] fn redacted_page_stays_under_size_cap() { /* saved bytes for three-pages after redacting 1 page < 3 MB */ }
```

- [ ] **Step 2:** `cargo test -p pdf-core --test redact` → FAIL.
- [ ] **Step 3:** Implement: render page at `REDACT_DPI/72` scale with annotations + forms, paint rects black in the RGBA buffer, remove every page object and annotation, insert one image object scaled to the full page, regenerate content. Note in `docs/notes/pdfium-wasm.md` which pdfium-render calls were used and the output size per page.
- [ ] **Step 4:** `cargo test -p pdf-core` → PASS. If image insertion via pdfium-render is impossible, stop and report (risk listed in spec).
- [ ] **Step 5:** Commit `feat(core): rasterize redaction`.

---

### Task 5: Render scheduler with cancellation

**Files:**
- Create: `src/engine/scheduler.ts`, `tests/unit/scheduler.test.ts`
- Modify: `src/engine/client.ts`

**Interfaces:**
- Consumes: `engine.render(index, scale)`.
- Produces: `class RenderScheduler { constructor(render: (i: number, s: number) => Promise<ImageBitmap>, opts?: { concurrency?: number /* default 1 */ }); request(index: number, scale: number, priority: number): Promise<ImageBitmap | null>; cancelAllExcept(keep: Set<number>): void; }` — resolves `null` for cancelled or superseded requests; a newer `request` for the same index with a different scale supersedes the older one; lower `priority` number runs first.

- [ ] **Step 1: Write failing tests** (vitest, fake `render` with controllable deferreds):

```ts
test('superseded request resolves null', ...)          // request(0,1), request(0,2) → first null, second bitmap
test('cancelAllExcept drops queued work', ...)          // queue 0..9, cancelAllExcept({3}) → only 3 rendered
test('runs lower priority number first', ...)
test('scheduler drops stale renders', ...)              // in-flight render(0,1) finishes after request(0,2) → result null, bitmap.close() called
test('concurrency 1 never overlaps', ...)
```

- [ ] **Step 2:** `npx vitest run scheduler` → FAIL.
- [ ] **Step 3:** Implement; stale bitmaps get `.close()` to free memory.
- [ ] **Step 4:** `npx vitest run` → PASS.
- [ ] **Step 5:** Commit `feat(engine): render scheduler with cancellation`.

---

### Task 6: App shell — ribbon, drop zone, open flow, theme

**Files:**
- Create: `src/ui/{app.ts,ribbon.ts,dropzone.ts,password-dialog.ts,toast.ts,theme.ts}`, `src/styles.css`, `tests/e2e/open.spec.ts`
- Modify: `index.html`, `src/main.ts`

**Interfaces:**
- Consumes: `Engine`, `DocInfo`, `EngineError` codes.
- Produces: `type TabId = 'view' | 'annotate' | 'sign' | 'forms' | 'pages' | 'redact'`; `Ribbon.setTools(tab: TabId, tools: ToolDef[])` with `ToolDef = { id: string; label: string; icon: string; shortcut?: string; onSelect(): void }` (Plan 2+ register their tools here); `App.openFile(file: File)`; `App.on('docOpened' | 'docClosed', cb)`; toast `showToast(text: string, kind?: 'info' | 'error')`.
- Layout per spec diagram: title + tabs + undo/redo (disabled in Plan 1) + Save in top bar; contextual toolbar row; left panel; canvas; right properties panel (collapsible, empty in Plan 1). Tabs other than View render disabled with tooltip "Coming soon" in Plan 1.
- Copy (exact): too large → `"This file is too large (max 200 MB)."`; corrupt → `"Couldn't open this file — it isn't a valid PDF."`; password dialog title `"This PDF is password-protected"`, wrong password inline `"Wrong password"`; multiple files → `"Opened first file; merge comes in Pages tab."`

- [ ] **Step 1: Write failing e2e** `open.spec.ts`:

```ts
test('empty state shows drop zone', ...)               // getByRole('button', {name: 'Open file'}) visible
test('opens via file input', ...)                        // three-pages.pdf → title shows 'three-pages.pdf', page-count 3
test('opens via drag and drop', ...)                     // dispatch drop with DataTransfer
test('opens corrupt file with error', ...)              // toast text exact; drop zone still usable
test('rejects too-large file before reading', ...)     // stub File with size 200MB+1 via page.evaluate → toast exact
test('password retry', ...)                              // encrypted.pdf → dialog; 'nope' → 'Wrong password'; 'secret' → opens
test('password cancel returns to empty state', ...)
test('drop replaces document', ...)                      // open three-pages then mixed-sizes → page-count 3 shows mixed-sizes title
test('multiple files opens first with toast', ...)
test('theme follows system', ...)                        // emulateMedia colorScheme dark → html[data-theme=dark]
```

- [ ] **Step 2:** `npx playwright test open` → FAIL.
- [ ] **Step 3:** Implement. Size check uses `file.size` before `arrayBuffer()`. Engine load starts in `main.ts` before UI mounts; Open button works immediately and awaits engine if still loading (spinner "Loading engine…").
- [ ] **Step 4:** `npx playwright test open` → PASS.
- [ ] **Step 5:** Commit `feat(ui): app shell, ribbon, open flow, theme`.

---

### Task 7: Viewer + thumbnails

**Files:**
- Create: `src/ui/{viewer.ts,thumbnails.ts}`, `tests/e2e/viewer.spec.ts`
- Modify: `src/ui/app.ts`, `src/ui/ribbon.ts` (View tab tools)

**Interfaces:**
- Consumes: `RenderScheduler`, `DocInfo.pageSizes`.
- Produces: `class Viewer { goTo(page: number): void; setZoom(z: number | 'fit-width' | 'fit-page'): void; setLayout(l: 'single' | 'continuous' | 'two-up'): void; rotateView(deg: 90 | -90): void; currentPage(): number; pageToClient(page: number, rect: [number, number, number, number]): DOMRect; overlay(page: number): HTMLElement /* per-page layer for Plan 2 annotations */ }`; event `viewer.on('pageChange', (p) => …)`.
- View tab toolbar: Fit width, Fit page, Zoom −/%/+, Single / Continuous / Two-up, Rotate left/right, Search (⌘F), Theme toggle. Zoom range 25%–800%. Shortcuts: ⌘+/⌘−/⌘0 (fit width).
- Placeholder boxes sized from `pageSizes` so scrollbar is correct before any render. Render scale = `zoom × devicePixelRatio`. Only visible ± 1 pages hold bitmaps; others release (`bitmap.close()`). Thumbnails: rendered at width 120 CSS px, LRU 100 entries.

- [ ] **Step 1: Write failing e2e:**

```ts
test('continuous scroll renders lazily', ...)    // big.pdf: page-0 rendered, page-400 not rendered until scrolled to
test('fit width / fit page / zoom', ...)          // fit-width canvas width ≈ viewport canvas area width ±2px
test('mixed page sizes', ...)                     // mixed-sizes.pdf: page-1 box aspect ≈ 1190.55/841.89 ±1%
test('rotated page renders upright', ...)         // rotated.pdf box is landscape
test('thumbnail click jumps', ...)                // click thumb 3 → current page indicator '3 / 3'
test('page indicator input jumps', ...)           // type 250 in big.pdf → page-249 in view
test('rotate view', ...)                          // rotate right → page box swaps aspect
test('bounded bitmaps', ...)                      // after scrolling big.pdf start→end, count canvases with bitmap ≤ 6
```

- [ ] **Step 2:** `npx playwright test viewer` → FAIL.
- [ ] **Step 3:** Implement with `IntersectionObserver` for visibility; scheduler priority = distance from current page.
- [ ] **Step 4:** `npx playwright test viewer` → PASS.
- [ ] **Step 5:** Commit `feat(ui): virtualized viewer and thumbnails`.

---

### Task 8: Search + outline panels

**Files:**
- Create: `src/ui/search.ts`, `tests/e2e/search.spec.ts`
- Modify: `src/ui/thumbnails.ts` (tabs: Pages / Outline / Results), `src/ui/viewer.ts` (highlight layer)

**Interfaces:**
- Consumes: `engine.search`, `engine.outline`, `viewer.pageToClient`, `viewer.overlay`.
- Produces: `search.lastHits(): Hit[]` (Plan 4 "redact all matches" uses it).

- [ ] **Step 1: Write failing e2e:**

```ts
test('⌘F opens search and highlights hits', ...)   // 'alpha' → '1 of 3', 3 highlight rects
test('enter / shift+enter cycles hits', ...)        // moves current page
test('case toggle', ...)                            // 'ALPHA' + Aa → 'No results'
test('results tab lists hits with page numbers', ...)
test('outline tab navigates', ...)                  // outline.pdf: click 'Detail' → page 3
test('outline tab hidden when no outline', ...)
```

- [ ] **Step 2:** `npx playwright test search` → FAIL.
- [ ] **Step 3:** Implement; debounce typing 200 ms; search runs in worker.
- [ ] **Step 4:** `npx playwright test search` → PASS.
- [ ] **Step 5:** Commit `feat(ui): search and outline`.

---

### Task 9: Save, CSP, size gate, perf

**Files:**
- Create: `src/ui/save.ts`, `scripts/size-check.mjs`, `tests/e2e/save.spec.ts`, `tests/e2e/perf.spec.ts`, `playwright.prod.config.ts`, `tests/e2e/prod.spec.ts`
- Modify: `vite.config.ts` (CSP like `dicom-viewer`: `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self' blob:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; form-action 'none'`), `package.json` (`build`, `size`, `test:prod`)

**Interfaces:**
- Consumes: `engine.save`, `DocInfo.encrypted`.
- Produces: `saveDocument(name: string): Promise<void>` — downloads `"{basename}.pdf"` (same name as opened); if `showSaveFilePicker` exists, uses it ("Save as…" in Plan 1). If `encrypted`, confirm dialog first with exact text `"Saved copy will not be password-protected."` and buttons `Save anyway` / `Cancel`.

- [ ] **Step 1: Write failing tests:**

```ts
// save.spec.ts
test('save downloads a valid pdf', ...)          // waitForEvent('download'); bytes start '%PDF'; re-open in app → page-count 3
test('encrypted file warns before save', ...)    // dialog text exact; Cancel → no download; Save anyway → download
test('⌘S triggers save', ...)
// perf.spec.ts
test('500-page file shows first page under 1s after engine ready', ...)  // measure from setInputFiles to page-0 rendered
// prod.spec.ts (against vite preview build)
test('no network requests other than same-origin', ...)  // page.on('request') all URLs same origin
test('csp meta present', ...)
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `save.ts`, CSP plugin, `size-check.mjs`: gzip each built asset; fail if (`index.html` + entry JS + CSS) > 300 KB or (that + worker JS + both `.wasm`) > 3 MB; print table.
- [ ] **Step 4:** `npm run build && npm run size && npx playwright test && npm run test:prod && cargo test -p pdf-core` → all PASS, size table under budget.
- [ ] **Step 5:** Write `README.md` (what it is, privacy promise, dev setup: `npm i`, `npm run fetch:pdfium`, `npm run fixtures`, `npm run build:core`, `npm run dev`; prerequisites wasm-pack, qpdf).
- [ ] **Step 6:** Commit `feat: save, CSP, size budget gate, perf test`.
