# Performance and phone layout (round 6)

**Intent.** The user asked for "any optimization?" and then "go ahead, do all". Four items were measured or found during review:
1. Compress… freezes the page on large scans, and can run out of memory on phones.
2. The bundled fonts are 6.1 MB gzip, and each one loads when it is first used.
3. On a phone the editor is unusable: the side panels cover the document, the tabs overflow, and Open/Save are cut off.
4. Only one page past the view was prepared, so fast scrolling could show blank pages.

The toolbar showing icons without labels, raised earlier under "make UI better", is folded into item 3.

## Approaches and choices (my calls; the user handed over the how)

**1. Compress in a worker.**
- `compressImages` already relies only on worker-safe APIs (pdf-lib, createImageBitmap, OffscreenCanvas), so it moves as-is into a short-lived `compress.worker.ts`, following the same pattern as qpdf. Progress is reported back through messages.
- Images larger than 40 MP are skipped, so decoding one can't take hundreds of MB.
- Rejected: chunking the work on the main thread, because it still janks and still holds the memory.

**2. Font subsetting at build time.**
- `fetch-fonts.mjs` subsets each downloaded font with harfbuzz (the `harfbuzzjs` npm package, a devDependency, so CI needs no Python).
- Kept ranges: Latin, Latin Extended, Latin Extended Additional, IPA/modifiers, combining marks, Greek, Cyrillic, general punctuation, currency, letterlike symbols, arrows, math, shapes, ligatures.
- Hinting is dropped, since the runtime subset already strips it from the PDF output.
- Names are kept, because `font_load` keys fonts by PostScript name.
- Measured: 6.1 MB → 2.5 MB gzip.
- Rejected: pyftsubset, because it would add Python to the build.

**3. Phone layout (≤ 720 px wide).**
- The side panels become overlay drawers, closed by default and toggled with the existing sidebar and properties buttons.
- The tab bar and toolbar scroll horizontally.
- The top bar keeps Open, Undo/Redo and Save as icon buttons, and drops the "Tools" text.
- The document gets the full width.

**Toolbar labels on desktop.**
- When the toolbar is wide enough, each tool shows a short text label under its icon (≥ 1100 px).
- Below that width it stays icon-only, with tooltips.

**4. Render while scrolling.**
- Rendering already ran on every scroll frame (my first read of a 120 ms debounce was wrong), so only the window changes.
- The prefetch window grows to 2 pages in the direction of the scroll.
- Bitmaps are still released outside the window, so memory stays bounded.

## Non-goals

No visual rebrand, no new features, no change to the 25 MB or 300 KB budgets (both only go down).

## Left to the builder

Exact breakpoints, drawer animation, and label wording, using the existing tool names.
