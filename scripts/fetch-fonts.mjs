// Downloads the bundled fonts into public/fonts/ (sha256-pinned in scripts/fonts-lock.json),
// writes public/fonts/fonts.json (the family list the app reads) and the licence texts.
// `node scripts/fetch-fonts.mjs --lock` re-pins after changing the list.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { subsetFont, KEEP, VERSION } from './subset-font.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public/fonts');
const lockPath = join(root, 'scripts/fonts-lock.json');
const relock = process.argv.includes('--lock');
const lock = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, 'utf8')) : {};
const G = 'https://raw.githubusercontent.com/google/fonts/main';
const LIB = 'https://github.com/liberationfonts/liberation-fonts/files/7261482/liberation-fonts-ttf-2.1.5.tar.gz';

const four = (dir, prefix) => ({
  regular: [`${G}/${dir}/${prefix}-Regular.ttf`],
  bold: [`${G}/${dir}/${prefix}-Bold.ttf`],
  italic: [`${G}/${dir}/${prefix}-Italic.ttf`],
  bolditalic: [`${G}/${dir}/${prefix}-BoldItalic.ttf`],
});
const lib = (name) => ({
  regular: [LIB, `${name}-Regular.ttf`],
  bold: [LIB, `${name}-Bold.ttf`],
  italic: [LIB, `${name}-Italic.ttf`],
  bolditalic: [LIB, `${name}-BoldItalic.ttf`],
});
const script = (dir, file) => ({ regular: [`${G}/${dir}/${file}`] });

/** [family, category, styles, licence URL] */
const FAMILIES = [
  ['Liberation Sans', 'sans', lib('LiberationSans'), null],
  ['Liberation Serif', 'serif', lib('LiberationSerif'), null],
  ['Liberation Mono', 'mono', lib('LiberationMono'), null],
  ['Lato', 'sans', four('ofl/lato', 'Lato'), `${G}/ofl/lato/OFL.txt`],
  ['PT Sans', 'sans', four('ofl/ptsans', 'PT_Sans-Web'), `${G}/ofl/ptsans/OFL.txt`],
  ['PT Serif', 'serif', four('ofl/ptserif', 'PT_Serif-Web'), `${G}/ofl/ptserif/OFL.txt`],
  ['Great Vibes', 'script', script('ofl/greatvibes', 'GreatVibes-Regular.ttf'), `${G}/ofl/greatvibes/OFL.txt`],
  ['Pacifico', 'script', script('ofl/pacifico', 'Pacifico-Regular.ttf'), `${G}/ofl/pacifico/OFL.txt`],
  ['Allura', 'script', script('ofl/allura', 'Allura-Regular.ttf'), `${G}/ofl/allura/OFL.txt`],
  ['Sacramento', 'script', script('ofl/sacramento', 'Sacramento-Regular.ttf'), `${G}/ofl/sacramento/OFL.txt`],
  ['Homemade Apple', 'script', script('apache/homemadeapple', 'HomemadeApple-Regular.ttf'), `${G}/apache/homemadeapple/LICENSE.txt`],
  ['Satisfy', 'script', script('apache/satisfy', 'Satisfy-Regular.ttf'), `${G}/apache/satisfy/LICENSE.txt`],
  ['Kristi', 'script', script('ofl/kristi', 'Kristi-Regular.ttf'), `${G}/ofl/kristi/OFL.txt`],
  ['Alex Brush', 'script', script('ofl/alexbrush', 'AlexBrush-Regular.ttf'), `${G}/ofl/alexbrush/OFL.txt`],
  ['Yellowtail', 'script', script('apache/yellowtail', 'Yellowtail-Regular.ttf'), `${G}/apache/yellowtail/LICENSE.txt`],
  ['Parisienne', 'script', script('ofl/parisienne', 'Parisienne-Regular.ttf'), `${G}/ofl/parisienne/OFL.txt`],
  ['Mr Dafoe', 'script', script('ofl/mrdafoe', 'MrDafoe-Regular.ttf'), `${G}/ofl/mrdafoe/OFL.txt`],
  ['Meddon', 'script', script('ofl/meddon', 'Meddon.ttf'), `${G}/ofl/meddon/OFL.txt`],
];

const sha = (b) => createHash('sha256').update(b).digest('hex');
async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
function pin(name, buf) {
  const h = sha(buf);
  if (relock || !lock[name]) lock[name] = h;
  else if (lock[name] !== h) throw new Error(`${name}: sha256 mismatch ${h}`);
}

const stamp = join(out, '.ok');
// The stamp also covers the trimming, so changing KEEP re-runs it.
const stampOf = () => sha(Buffer.from(JSON.stringify(FAMILIES) + JSON.stringify(lock) + JSON.stringify(KEEP) + VERSION));
const want = stampOf();
if (!relock && existsSync(stamp) && readFileSync(stamp, 'utf8') === want) {
  console.log('fonts: already present');
  process.exit(0);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'LICENSES'), { recursive: true });

// Liberation ships as one tarball.
const tmp = join(root, 'vendor/.liberation');
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
const tgz = await get(LIB);
pin('liberation-fonts-ttf-2.1.5.tar.gz', tgz);
writeFileSync(join(tmp, 'l.tgz'), tgz);
execFileSync('tar', ['xzf', join(tmp, 'l.tgz'), '-C', tmp, '--strip-components', '1']);
copyFileSync(join(tmp, 'LICENSE'), join(out, 'LICENSES/Liberation-OFL.txt'));

const manifest = [];
const slug = (s) => s.replace(/\s+/g, '');
for (const [family, category, styles, licence] of FAMILIES) {
  const files = {};
  for (const [style, src] of Object.entries(styles)) {
    const file = `${slug(family)}-${style}.ttf`;
    const buf = src[0] === LIB ? readFileSync(join(tmp, src[1])) : await get(src[0]);
    if (src[0] !== LIB) pin(file, buf);
    // Pinned as downloaded; shipped trimmed (scripts/subset-font.mjs).
    writeFileSync(join(out, file), subsetFont(new Uint8Array(buf)));
    files[style] = file;
  }
  if (licence) writeFileSync(join(out, 'LICENSES', `${slug(family)}.txt`), await get(licence));
  manifest.push({ family, category, files });
  console.log(`fonts: ${family} (${Object.keys(files).join(', ')})`);
}
rmSync(tmp, { recursive: true, force: true });
writeFileSync(join(out, 'fonts.json'), JSON.stringify(manifest, null, 2));
writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
writeFileSync(stamp, stampOf());
