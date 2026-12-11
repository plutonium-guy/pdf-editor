// Post-build: writes the precache list and a content version into dist/sw.js.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { precacheList } from './sw-precache.mjs';

const dist = new URL('../dist/', import.meta.url).pathname;
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const all = walk(dist).map((f) => relative(dist, f).split('\\').join('/'));
const files = precacheList(all);
const h = createHash('sha256');
for (const f of files.filter((f) => f !== './').sort()) h.update(f).update(readFileSync(join(dist, f)));
const version = h.digest('hex').slice(0, 12);
const swPath = join(dist, 'sw.js');
const sw = readFileSync(swPath, 'utf8');
const re = /(["'`])__SW_DATA__\1/;
if (!re.test(sw)) throw new Error('sw.js: __SW_DATA__ placeholder not found');
writeFileSync(swPath, sw.replace(re, JSON.stringify(JSON.stringify({ version, files }))));
console.log(`sw.js: ${files.length} files precached, version ${version}`);
