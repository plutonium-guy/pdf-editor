/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';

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

export default defineConfig({
  base: './',
  plugins: [csp()],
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
});
