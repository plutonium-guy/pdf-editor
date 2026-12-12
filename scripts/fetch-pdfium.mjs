// Downloads the pinned PDFium builds (WASM for the browser, native for Rust tests),
// verifies their sha256, and extracts them into vendor/.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pin = JSON.parse(readFileSync(join(root, 'scripts/pdfium-version.json'), 'utf8'));
const base = `https://github.com/bblanchon/pdfium-binaries/releases/download/${pin.release}`;

for (const [kind, a] of Object.entries(pin.assets)) {
  const dest = join(root, a.dest);
  if (existsSync(join(dest, '.ok'))) { console.log(`${kind}: already present`); continue; }
  const res = await fetch(`${base}/${a.name}`);
  if (!res.ok) throw new Error(`${a.name}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const sum = createHash('sha256').update(buf).digest('hex');
  if (sum !== a.sha256) throw new Error(`${a.name}: sha256 mismatch ${sum}`);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const tgz = join(dest, a.name);
  writeFileSync(tgz, buf);
  execFileSync('tar', ['xzf', tgz, '-C', dest]);
  rmSync(tgz);
  writeFileSync(join(dest, '.ok'), pin.release);
  console.log(`${kind}: ${pin.release} → ${a.dest}`);
}

// pdfium-render, vendored with the raw page/form handles made public so pdf-core can drive
// PDFium's own form-fill API (FORM_*): pdfium-render's field setters can't select a radio
// button in a group or set a dropdown/list value. Cargo uses it via [patch.crates-io].
// Also: copying a page into a form XObject takes the destination document by shared
// reference with its own lifetime (it only reads its handle), so pdf-core can embed a JPEG
// page into an annotation of another document.
{
  const r = pin.pdfiumRender;
  const dest = join(root, r.dest);
  // Bump the patch revision whenever the patches below change, so vendored copies refresh.
  const stamp = `${r.version} ${r.sha256} patches-3`;
  if (existsSync(join(dest, '.ok')) && readFileSync(join(dest, '.ok'), 'utf8') === stamp) {
    console.log('pdfium-render: already present');
  } else {
    const res = await fetch(`https://static.crates.io/crates/pdfium-render/pdfium-render-${r.version}.crate`);
    if (!res.ok) throw new Error(`pdfium-render: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const sum = createHash('sha256').update(buf).digest('hex');
    if (sum !== r.sha256) throw new Error(`pdfium-render: sha256 mismatch ${sum}`);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    const tgz = join(dest, 'crate.tgz');
    writeFileSync(tgz, buf);
    execFileSync('tar', ['xzf', tgz, '-C', dest, '--strip-components', '1', '--exclude', '*/test/*']);
    rmSync(tgz);
    const patch = (file, from, to) => {
      const f = join(dest, file);
      const src = readFileSync(f, 'utf8');
      if (!src.includes(from)) throw new Error(`pdfium-render patch: "${from}" not found in ${file}`);
      writeFileSync(f, src.replace(from, to));
    };
    patch('src/pdf/document/form.rs', 'pub(crate) fn handle(&self) -> FPDF_FORMHANDLE', 'pub fn handle(&self) -> FPDF_FORMHANDLE');
    patch('src/pdf/document/page.rs', 'pub(crate) fn page_handle(&self) -> FPDF_PAGE', 'pub fn page_handle(&self) -> FPDF_PAGE');
    patch('src/pdf/document.rs', 'pub(crate) fn handle(&self) -> FPDF_DOCUMENT', 'pub fn handle(&self) -> FPDF_DOCUMENT');
    patch(
      'src/pdf/document/page/objects.rs',
      "pub fn copy_into_x_object_form_object(\n        &self,\n        destination: &mut PdfDocument<'a>,\n    ) -> Result<PdfPageObject<'a>, PdfiumError> {",
      "pub fn copy_into_x_object_form_object<'b>(\n        &self,\n        destination: &PdfDocument<'b>,\n    ) -> Result<PdfPageObject<'b>, PdfiumError> {",
    );
    const lib = join(dest, 'src/lib.rs');
    writeFileSync(lib, '#![allow(warnings)]\n' + readFileSync(lib, 'utf8'));
    writeFileSync(join(dest, '.ok'), stamp);
    console.log(`pdfium-render: ${r.version} (patched) → ${r.dest}`);
  }
}
