/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const ENGINE = 'public/engine';

/**
 * Engine files have fixed names (wasm-bindgen / Emscripten glue). Builds serve them from
 * engine/<content hash>/ so a new deploy can never pair new app code with a cached old engine
 * (or old glue with a new .wasm). Dev serves public/engine/ directly.
 */
function engineHash(): string {
  if (!existsSync(ENGINE)) return 'missing';
  const h = createHash('sha256');
  for (const f of readdirSync(ENGINE).filter((f) => !f.startsWith('.')).sort()) h.update(f).update(readFileSync(join(ENGINE, f)));
  return h.digest('hex').slice(0, 16);
}

function versionedEngine(dir: string): Plugin {
  return {
    name: 'versioned-engine',
    apply: 'build',
    closeBundle() {
      const out = 'dist/engine';
      if (!existsSync(out)) return;
      const target = join('dist', dir);
      mkdirSync(target, { recursive: true });
      for (const f of readdirSync(out)) {
        if (f !== dir.split('/')[1]) renameSync(join(out, f), join(target, f));
      }
    },
  };
}

/**
 * Production-only Content Security Policy: no network access except this site, so documents
 * cannot leave the browser. 'wasm-unsafe-eval' lets PDFium and pdf-core compile.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

function csp(): Plugin {
  let build = false;
  return {
    name: 'csp',
    configResolved(c) {
      build = c.command === 'build';
    },
    transformIndexHtml(html) {
      return build
        ? html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`)
        : html;
    },
  };
}

export default defineConfig(({ command }) => {
  const engineDir = command === 'build' ? `engine/${engineHash()}/` : 'engine/';
  return {
  base: './',
  define: { __ENGINE_DIR__: JSON.stringify(engineDir) },
  // Lazily imported libraries: pre-bundle them so first use doesn't reload the dev page.
  optimizeDeps: { include: ['pdf-lib', '@neslinesli93/qpdf-wasm', 'tesseract.js'] },
  plugins: [csp(), versionedEngine(engineDir.replace(/\/$/, ''))],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    rollupOptions: {
      // sw.js must sit at the site root with a fixed name (its scope is its folder).
      input: { index: 'index.html', sw: 'src/sw.ts' },
      output: { entryFileNames: (c) => (c.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js') },
    },
  },
  test: { include: ['tests/unit/**/*.test.ts'], environment: 'node' },
  };
});
