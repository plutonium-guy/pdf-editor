// Build-time font trimming (used by fetch-fonts.mjs): keeps the Western and Cyrillic/Greek
// ranges a PDF editor's text boxes need, drops other scripts and TrueType hinting (the
// runtime subset in pdf-core strips hinting from saved PDFs anyway). Names are kept, so the
// PostScript name that font_load keys fonts by doesn't change. Uses harfbuzz's hb-subset.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const wasm = readFileSync(require.resolve('harfbuzzjs/dist/harfbuzz-subset.wasm'));
const hb = new WebAssembly.Instance(new WebAssembly.Module(wasm), {}).exports;

/** Inclusive code point ranges kept. */
export const KEEP = [
  [0x0000, 0x024f], // Basic Latin, Latin-1, Latin Extended-A/B
  [0x0250, 0x02ff], // IPA, spacing modifiers
  [0x0300, 0x036f], // combining marks
  [0x0370, 0x03ff], // Greek
  [0x0400, 0x052f], // Cyrillic + supplement
  [0x0590, 0x05ff], // Hebrew
  [0x1e00, 0x1eff], // Latin Extended Additional (Vietnamese)
  [0x2000, 0x206f], // general punctuation
  [0x2070, 0x209f], // super/subscripts
  [0x20a0, 0x20cf], // currency
  [0x2100, 0x218f], // letterlike, number forms
  [0x2190, 0x21ff], // arrows
  [0x2200, 0x22ff], // math operators
  [0x2300, 0x23ff], // technical (⌀ ⌘)
  [0x2500, 0x25ff], // box drawing, block elements, shapes
  [0x2600, 0x27bf], // symbols, dingbats (✓ ✗ ★)
  [0x2c60, 0x2c7f], // Latin Extended-C
  [0xa720, 0xa7ff], // Latin Extended-D
  [0xfb00, 0xfb06], // Latin ligatures
  [0xfb1d, 0xfb4f], // Hebrew presentation forms
  [0xfffd, 0xfffd], // replacement character
];
const NO_HINTING = 0x1;
/** Keep .notdef's box, so a character the font lacks shows instead of vanishing. */
const NOTDEF_OUTLINE = 0x40;
const SETS_NAME_ID = 4;
/** Name records kept: names (0–6) plus the licence (13, 14) that embedded subsets copy. */
const NAME_IDS = [0, 1, 2, 3, 4, 5, 6, 13, 14];
/** Changes whenever the trimming does (flags, name IDs, harfbuzz), so fetch-fonts re-runs. */
export const VERSION = `hb-${createHash('sha256').update(wasm).digest('hex').slice(0, 12)}|${NO_HINTING | NOTDEF_OUTLINE}|${NAME_IDS}`;

/** The trimmed font (throws if harfbuzz fails, so a build never ships untrimmed by accident). */
export function subsetFont(ttf) {
  const mem = () => new Uint8Array(hb.memory.buffer);
  const ptr = hb.malloc(ttf.byteLength);
  if (!ptr) throw new Error('subset-font: out of memory');
  mem().set(ttf, ptr);
  const blob = hb.hb_blob_create(ptr, ttf.byteLength, 2 /* writable */, 0, 0);
  const face = hb.hb_face_create(blob, 0);
  hb.hb_blob_destroy(blob);
  const input = hb.hb_subset_input_create_or_fail();
  try {
    if (!input) throw new Error('subset-font: harfbuzz could not start');
    const set = hb.hb_subset_input_unicode_set(input);
    for (const [a, b] of KEEP) for (let c = a; c <= b; c++) hb.hb_set_add(set, c);
    hb.hb_subset_input_set_flags(input, hb.hb_subset_input_get_flags(input) | NO_HINTING | NOTDEF_OUTLINE);
    const names = hb.hb_subset_input_set(input, SETS_NAME_ID);
    hb.hb_set_clear(names);
    for (const id of NAME_IDS) hb.hb_set_add(names, id);
    const sub = hb.hb_subset_or_fail(face, input);
    if (!sub) throw new Error('subset-font: harfbuzz could not subset this font');
    const outBlob = hb.hb_face_reference_blob(sub);
    const len = hb.hb_blob_get_length(outBlob);
    const data = hb.hb_blob_get_data(outBlob, 0);
    const out = len ? mem().slice(data, data + len) : ttf;
    hb.hb_blob_destroy(outBlob);
    hb.hb_face_destroy(sub);
    return out.byteLength && out.byteLength <= ttf.byteLength ? out : ttf;
  } finally {
    if (input) hb.hb_subset_input_destroy(input);
    hb.hb_face_destroy(face);
    hb.free(ptr);
  }
}
