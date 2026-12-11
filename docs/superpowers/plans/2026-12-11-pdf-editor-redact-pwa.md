# PDF Editor — Plan 4: Redact, Offline, Polish

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable the Redact tab (mark areas, mark text, mark all search matches, review list, irreversible "Apply redactions" that rasterizes marked pages), make the app work offline as a PWA, and close the deferred minors from Plans 1–3 that affect users.

**Architecture:** Redaction marks are UI-side objects (`RedactionMarks`: per page list of display-space rects with a source label) drawn in the page overlay; nothing touches the PDF until Apply, which calls the existing `redact_rasterize(page, rects)` per marked page inside one structural (snapshot) history command (Plan 3 `runStructural`), so Apply itself is undoable until the file is saved. A service worker precaches the built shell and engine assets (hashed names from the Vite manifest), network-first for `index.html`, cache-first for everything else; no document bytes are ever cached.

**Tech Stack:** as before; service worker is hand-written (no Workbox) to stay inside the size budget.

**Spec:** `docs/superpowers/specs/2026-12-11-pdf-editor-design.md` — UI › Redact, Global; Feature mapping › Redaction; Goals (offline); Anti-goals (fake redaction, uploads); Testing (redacted text not extractable after save).

**Builds on:** Plan 1 `redact_rasterize`, `Search`/`Hit`, Plan 2 `textRectsBetween`, overlay conventions, `History`, Plan 3 `runStructural`, `App.reloadDoc`.

## Global Constraints

- Redaction must remove underlying content: after Apply + Save, no original text from a redacted page is extractable (already enforced in core; e2e must re-verify end-to-end).
- The Apply confirm dialog states that redacted pages become images (text on those pages is no longer selectable or searchable) and that this cannot be undone once saved.
- Service worker never caches requests carrying document data; it only serves same-origin GETs listed in its precache manifest.
- Size budget holds.

## Review Focus

1. **Marking text that spans two lines, or on a rotated page** → the mark covers exactly those lines; after Apply the text is gone from both. Test: Task 2 e2e `mark text across lines on rotated page`.
2. **Undo Apply before saving** → original page (with text, annotations) is back. Test: Task 3 e2e `undo apply redactions`.
3. **Search matches capped at 1000 (`truncated`)** → "Mark all matches" warns that only the first 1000 were marked. Test: Task 2 e2e `mark all matches warns when truncated`.
4. **Offline reload after first visit** → app loads and opens a local PDF with the network off. Test: Task 4 e2e (prod build) `works offline after first load`.
5. **New deploy while a tab is open** → next reload gets the new version (no stuck old shell). Test: Task 4 unit `sw activates new cache and deletes old`.

---

### Task 1: Redaction marks model + Redact tab shell

**Files:** Create `src/edit/redactions.ts`, `src/ui/redact/tools.ts`, `tests/unit/redactions.test.ts`.
**Interfaces:** `class RedactionMarks { add(page, rects, source: 'area'|'text'|'search'): string; remove(id); list(): Mark[]; byPage(): Map<number, Rect[]>; clear(); onChange(cb) }` — each add/remove is a History command (undoable). Toolbar: Mark area (M), Mark text (X), Mark search matches, then Apply redactions (danger button, disabled when no marks). Right panel: review list grouped by page, each with "Remove" and click-to-reveal.
- [ ] Failing unit tests: add/remove/undo; byPage merges; clear. → implement → PASS → commit `feat(edit): redaction marks`.

### Task 2: Marking tools

**Files:** `src/ui/redact/layer.ts`, `tests/e2e/redact.spec.ts`.
- Area: drag rect (min 3 pt, like Plan 2). Text: drag over text → `textRectsBetween` rects (padded 1 pt). Search matches: uses the current search query (opens search if empty) and marks every hit's rects; when `truncated`, toast "Only the first 1000 matches were marked."
- Marks render as red-outlined, hatched boxes in the overlay (`.redact-mark`), visible in every tab.
- [ ] Failing e2e: `mark area`, `mark text across lines on rotated page`, `mark all search matches`, `mark all matches warns when truncated` (big.pdf, query "page" → 500 hits is under the cap, so use a generated fixture `many-hits.pdf` with 1200 matches added to make-fixtures), `remove mark from review list`, `undo mark`. → implement → PASS → commit `feat(ui): redaction marking`.

### Task 3: Apply redactions

**Files:** modify `src/ui/redact/tools.ts`, `tests/e2e/redact.spec.ts`.
- Apply: `confirmDialog({ title: 'Apply N redactions on M pages?', body: 'Marked content is permanently removed. Those pages become images, so their text can no longer be selected or searched. You can undo until you save.', confirm: 'Apply redactions', danger: true })` → `runStructural('Apply redactions', e => for each page: e.redactRasterize(page, rects))` → marks cleared (part of the same command; undo restores marks too).
- [ ] Failing e2e: `apply removes text and survives save` (mark SECRET-TOKEN-42 via search, apply, save, reopen → search finds nothing on page 2; page 1 still searchable); `cancel apply changes nothing`; `undo apply redactions`. → implement → PASS → commit `feat(ui): apply redactions`.

### Task 4: Offline (PWA)

**Files:** Create `public/manifest.webmanifest`, `public/icons/*.png` (generated by a script from the app SVG icon), `src/sw.ts` (built as a separate entry to `sw.js`), `scripts/sw-manifest.mjs` (post-build: writes the precache list into `dist/sw.js`), `src/main.ts` (register in production only), `tests/unit/sw.test.ts`, `tests/e2e/prod.spec.ts` additions.
- CSP: add `worker-src 'self'`, `manifest-src 'self'`.
- [ ] Failing tests: unit `precache list includes engine assets and excludes source maps`; unit `sw activates new cache and deletes old` (fake caches API); prod e2e `works offline after first load` (`context.setOffline(true)`, reload, open fixture, page renders); prod e2e `installable manifest`. → implement → PASS → `npm run size` still within budget → commit `feat: offline support`.

### Task 5: Deferred minors that affect users

Each item: failing test first, then fix.
- Password dialog stuck on non-password errors (Plan 1 minor) → shows the error toast and closes.
- ⌘S with no document → no-op without error (test it).
- `page_sizes` loads every page at open → use `PdfPages::page_size` (no page load) and assert 500-page open stays < 1 s in perf test.
- Thumbnail renders: cancel off-screen requests and never evict on-screen thumbnails (unit test on the LRU).
- Accessibility: every toolbar control has a name; dialogs trap focus and return it; run `@axe-core/playwright`-free checks by asserting roles/names in a smoke e2e (no new dependency).
- Build chain: `npm run build` runs `build:core` when engine assets are missing and runs the size gate (fails the build when over budget).
- [ ] Final: `cargo test -p pdf-core && npx vitest run && npx playwright test && npm run build && npm run size && npm run test:prod` → PASS → commit `fix: polish and deferred minors`.
