// Copies the OCR engine (tesseract.js worker + core, English model) from node_modules into
// public/ocr/, served same-origin and fetched only when OCR is first used.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));
const pkgDir = (name) => dirname(require.resolve(`${name}/package.json`));
const out = join(root, 'public/ocr');
mkdirSync(out, { recursive: true });

const tess = pkgDir('tesseract.js');
const core = dirname(createRequire(join(tess, 'package.json')).resolve('tesseract.js-core/package.json'));
const eng = pkgDir('@tesseract.js-data/eng');
const files = [
  [join(tess, 'dist/worker.min.js'), 'worker.min.js'],
  [join(tess, 'LICENSE.md'), 'LICENSE-tesseract.js.md'],
  [join(core, 'LICENSE'), 'LICENSE-tesseract-core.txt'],
  [join(eng, '4.0.0_best_int/eng.traineddata.gz'), 'eng.traineddata.gz'],
];
for (const v of ['simd-lstm', 'lstm']) for (const ext of ['js', 'wasm']) files.push([join(core, `tesseract-core-${v}.${ext}`), `tesseract-core-${v}.${ext}`]);
for (const [from, to] of files) copyFileSync(from, join(out, to));
const version = JSON.parse(readFileSync(join(core, 'package.json'), 'utf8')).version;
console.log(`ocr: tesseract core ${version} → public/ocr (${files.length} files)`);
