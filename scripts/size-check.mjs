// Fails the build if the compressed download exceeds the budget:
//   shell (index.html + entry JS + CSS)  ≤ 300 KB gzip  — what's needed to show the drop zone
//   total (everything downloaded)         ≤ 25 MB gzip  — user-approved ceiling (2026-12-11); heavy assets load lazily
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, relative } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname;
const KB = 1024;
const SHELL_MAX = 300 * KB;
const TOTAL_MAX = 25 * KB * KB;

const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const files = walk(dist).filter((f) => /\.(html|js|mjs|css|wasm|ttf|gz)$/.test(f) && !/about\//.test(f));
const gz = (f) => gzipSync(readFileSync(f), { level: 9 }).length;

const html = readFileSync(join(dist, 'index.html'), 'utf8');
const entryRefs = [...html.matchAll(/(?:src|href)="\.?\/?([^"]+\.(?:js|css))"/g)].map((m) => join(dist, m[1]));
const shellFiles = [join(dist, 'index.html'), ...entryRefs];

const rows = files.map((f) => ({ file: relative(dist, f), gzip: gz(f), shell: shellFiles.includes(f) }));
rows.sort((a, b) => b.gzip - a.gzip);
const shell = rows.filter((r) => r.shell).reduce((s, r) => s + r.gzip, 0);
const total = rows.reduce((s, r) => s + r.gzip, 0);

const fmt = (n) => (n >= KB * KB ? `${(n / KB / KB).toFixed(2)} MB` : `${(n / KB).toFixed(1)} KB`);
for (const r of rows) console.log(`${r.shell ? 'shell ' : '      '}${fmt(r.gzip).padStart(10)}  ${r.file}`);
console.log(`\nshell ${fmt(shell)} / ${fmt(SHELL_MAX)}   total ${fmt(total)} / ${fmt(TOTAL_MAX)}`);
if (shell > SHELL_MAX || total > TOTAL_MAX) {
  console.error('Size budget exceeded.');
  process.exit(1);
}
