// Renders the app icon (the toolbar's document glyph on an accent tile) to PNGs in
// public/icons/. Run once after changing the design; the PNGs are committed.
import { chromium } from '@playwright/test';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '../public/icons');
const svg = (pad) => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="${pad ? 0 : 112}" fill="#3d63ff"/>
  <g transform="translate(${pad ? 136 : 96} ${pad ? 136 : 96}) scale(${pad ? 10 : 13.333})" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" fill="rgba(255,255,255,0.14)"/>
    <path d="M14 3v5h5"/><path d="M9 13h6M9 16.5h4"/>
  </g>
</svg>`;
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, size, maskable] of [['icon-192.png', 192, false], ['icon-512.png', 512, false], ['icon-maskable-512.png', 512, true], ['apple-touch-icon.png', 180, false]]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{width:${size}px;height:${size}px;display:block}</style>${svg(maskable)}`);
  await page.screenshot({ path: join(out, name), omitBackground: true });
  console.log('wrote', name);
}
await browser.close();
