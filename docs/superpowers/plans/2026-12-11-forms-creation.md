# Forms creation (Sejda parity round 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Create and edit form fields of every type, set tab order, detect fields, and write links to pages in the document.

**Architecture:**
- **ObjectEdits (TS).** It lazy-imports pdf-lib and runs `edit(label, fn)` as a structural step:
  1. `engine.exportBytes()` (raw current bytes, hidden annotations kept)
  2. `fn(pdfDoc)`
  3. `engine.replaceBytes(bytes)`
- **`Document::replace_bytes`** reloads the document and reconciles AnnotMap. Pages keep their slots, and annotations appended at the end get fresh ids. A page whose count shrank, or whose /Annots changed order, is invalidated.
- **Display/PDF geometry** comes from the engine (`page_box(page)`: mediabox origin plus rotation), so TS converts display rects to PDF user space exactly like Rust does.

**Spec:** `docs/superpowers/specs/2026-12-11-forms-creation-design.md`

## Global Constraints

- Every operation is undoable, and ids of existing annotations/fields survive (Review Focus 1).
- pdf-lib is loaded only on first use (dynamic import, a separate chunk). The shell budget is unchanged.
- Created fields have appearance streams and work after save in PDFium (reopen and fill) and other readers.

## Review Focus

1. **Create a field on a page with existing annotations, then undo an older annotation edit** → ids stay valid. Test: Task 1 `replace_bytes_keeps_annotation_ids`.
2. **Create a field on a rotated page** → the field lands where it was drawn. Test: Task 2 e2e `field on rotated page`.
3. **Two fields with the same name** → refused with "A field named … already exists" (radio buttons excepted: same group). Test: Task 2 e2e `duplicate name refused`.
4. **Encrypted document** → field creation works and saving keeps the password (pdf-lib can't write encryption: run edits on the decrypted bytes, and encryption is restored by the engine on save). If impossible, refuse with a message. Test: Task 1 `encrypted_doc_object_edit`.
5. **Detected field accepted, then undo** → one step removes all accepted fields. Test: Task 4 e2e `detect fields`.

---

### Task 1: Object-edit pipeline

**Files:**
- Rust: `document.rs` / `pages.rs` (`export_bytes`, `replace_bytes`, `page_box`), with tests `tests/objects.rs`.
- TS: `src/edit/objects.ts`, protocol/worker/client.
- `package.json`: pdf-lib moves to `dependencies`.

**Interfaces:**
- `export_bytes() -> Vec<u8>` (`save_to_bytes` without purge or compaction).
- `replace_bytes(bytes) -> Result<(), CoreError>` (password kept, fonts reset, AnnotMap reconciled).
- `page_box(page) -> { media: [l, b, r, t], rotation }`.
- TS `ObjectEdits.run(label, fn: (doc: PDFDocument, lib: typeof import('pdf-lib')) => Promise<void> | void, opts?: { pagesChanged?: boolean })`.
- TS `toPdfRect(box, displayRect, displaySize) -> [x, y, w, h]` in PDF user space (unit-tested for rotations 0/90/180/270 and offset mediaboxes).

- [ ] **Tests:**
  - Rust: `replace_bytes_keeps_annotation_ids`, `replace_bytes_appends_slots_for_new_widgets`, `encrypted_doc_object_edit`.
  - Unit: `toPdfRect` (4 rotations, offset mediabox).
  - e2e: `object edit round-trips and undoes`.
  - FAIL → implement → PASS → commit `feat: object-edit pipeline`.

### Task 2: Create fields

**Files:** `src/ui/forms/create.ts`, `src/ui/forms/field-dialog.ts`, `tests/e2e/forms-create.spec.ts`; Forms toolbar ("Add field" menu).

**Behaviour:**
- Drag a rect → field dialog → create via pdf-lib:
  - text (multiline, maxLength, comb)
  - dropdown and list (options, multiselect, default)
  - checkbox (default checked)
  - radio group (first button; "Add another button" mode, then click to place)
  - signature (raw `/FT /Sig` widget)
- Common options: required and read-only.
- Afterwards, the Forms controls show the new field.

- [ ] **e2e:** `create text field and fill it`, `create dropdown with options`, `radio group with three buttons`, `checkbox and signature box`, `duplicate name refused`, `field on rotated page`, `created fields survive save and reopen`.
- [ ] FAIL → implement → PASS → commit `feat(ui): create form fields`.

### Task 3: Edit fields + tab order

**Files:** `src/ui/forms/edit.ts`, `tests/e2e/forms-edit.spec.ts`.

**Behaviour:**
- An "Edit fields" toggle shows field boxes with handles: move/resize (pdf-lib widget rect), double-click to open the dialog (rename and options), Delete.
- "Tab order" menu: By rows (`/Tabs /R`), By columns (`/C`), Custom… (dialog with a drag list, which reorders `/Annots` widgets), Restore original.

- [ ] **e2e:** `move and resize field`, `rename field`, `delete field and undo`, `custom tab order`.
- [ ] FAIL → implement → PASS → commit `feat(ui): edit fields and tab order`.

### Task 4: Detect fields + page links

**Files:** Rust `crates/pdf-core/src/detect.rs` (`detect_fields(page) -> Vec<Candidate { kind, rect }>`: underscore runs ≥ 3 → text; empty stroked rectangles taller than 12 pt → text; squares 7–20 pt → checkbox), `src/ui/forms/detect.ts`; Link dialog page target (pdf-lib `/Dest [page /Fit]`).

- [ ] **Tests:**
  - Rust `detects_underscores_and_boxes` (new fixture `blank-form.pdf`).
  - e2e `detect fields` (accept all → fields exist; undo removes all), `link to a page` (round 1 carry-over: create → save → reopen → `links()` shows Page target).
- [ ] **Final:** `cargo test -p pdf-core && npx vitest run && npx playwright test && npm run build && npm run test:prod` → commit `feat: detect fields, page links`.
