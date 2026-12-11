# PDF Editor — Forms creation + object edits (Sejda parity, round 2)

## Why

Sejda lets people turn any PDF into a fillable form: add text, multi-line, dropdown, radio, checkbox and signature fields; set field options; change tab order; detect fields automatically. Round 1 also left new links to a page in the document waiting for a way to write PDF objects. PDFium has no API for either.

## Scope

1. **Object-edit engine.**
   - A lazily loaded object-level writer (pdf-lib, about 170 KB gzipped) edits the current document bytes. Each operation is one undoable structural step:
     1. Export the bytes.
     2. Apply the edit.
     3. Replace the document in PDFium (`replace_bytes`, which keeps annotation ids and reconciles new widgets).
   - It's used by forms creation and page links now, and by bookmarks, metadata and page labels in round 3.
2. **Create fields** (Forms tab → "Add field" menu: Text, Multi-line text, Dropdown, List, Radio group, Checkbox, Signature box).
   - Draw the field's rectangle on the page. A dialog then asks for its name (must be unique) and options:
     - default value
     - options, one per line (dropdown/list)
     - allow multiple selections (list)
     - maximum length
     - divide into boxes ("comb": text with a max length)
     - required
     - read-only
   - Radio buttons: name the group, then click to add each button with its own value.
   - The new field is fillable immediately with the Forms tab controls.
3. **Edit fields.** In "Edit fields" mode (a toggle in the Forms tab), fields can be:
   - moved and resized
   - renamed, with options changed in the same dialog
   - deleted
   Every change is undoable.
4. **Tab order.** By rows, by columns, or a custom order: a numbered list you drag to reorder. "Restore original" undoes it.
5. **Detect fields.**
   - Scans the pages for underscore runs (`____`), empty boxes drawn with lines, and small squares (checkbox size).
   - The proposed fields are shown with checkmarks, and the user picks which to add.
6. **Links to a page in this document** (carried over from round 1): the Link dialog gains "Page in this document".

**Out:** "Publish for others to fill" (needs a server); JavaScript actions (calculations and formatting).

## Approaches

- **Field writer:**
  - **(a) pdf-lib object edits.** Mature AcroForm writing with appearance generation for text, checkbox, radio and dropdown.
  - **(b) Hand-written incremental-update writer in Rust.** Small, but it is a mini PDF library to maintain.
  - **(c) qpdf JSON updates.** Low-level, and it doesn't generate field appearances.
  - **Chosen: (a)**, lazy-loaded. Encryption and compression go to qpdf-wasm in round 3.
- **Applying edits:**
  - **(a) Whole-document round trip** through the writer for each operation.
  - **(b) Batching** edits until save.
  - **Chosen: (a)**, because what you see must be the real document (PDFium renders and fills the new field at once).
  - Cost: each field operation re-serializes the file (fast for typical forms; on 100 MB+ files a progress toast appears after 300 ms).

## Constraints

- Every operation is undoable; existing annotation and field ids stay valid across `replace_bytes`.
- The writer is loaded only when a field or page link is created; first load and first render are unchanged.
- Created fields work in Acrobat, Chrome and macOS Preview. Fields are drawn with an appearance stream, and `NeedAppearances` is set as a fallback.
- Size budget as before.

## Left to the builder

- The exact detection heuristics and thresholds.
- The dialog layout.
- Field naming defaults ("Text 1", "Checkbox 2", and so on).
