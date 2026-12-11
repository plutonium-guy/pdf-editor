// Builds the engine assets (PDFium WASM + pdf-core) into public/engine/ when they're missing,
// so `npm run build` works from a fresh checkout.
import { existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const need = ['pdf_core.js', 'pdf_core_bg.wasm', 'pdfium.mjs', 'pdfium.wasm'].filter((f) => !existsSync(join(root, 'public/engine', f)));
// Fonts (sha256-pinned; quick no-op when present).
execSync('node scripts/fetch-fonts.mjs', { cwd: root, stdio: 'inherit' });
// OCR engine files from node_modules (quick copy).
execSync('node scripts/copy-ocr.mjs', { cwd: root, stdio: 'inherit' });
if (need.length) {
  console.log(`engine assets missing (${need.join(', ')}): building them`);
  execSync('npm run fetch:pdfium && npm run build:core', { cwd: root, stdio: 'inherit' });
}
