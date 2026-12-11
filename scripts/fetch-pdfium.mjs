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
