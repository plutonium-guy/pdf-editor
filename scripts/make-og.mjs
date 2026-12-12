// Renders public/og.png (1200×630), the link-preview image for social sites and search.
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';

const icon = readFileSync(new URL('../public/icons/icon-512.png', import.meta.url)).toString('base64');
const html = `<!doctype html><html><body style="margin:0">
<div style="width:1200px;height:630px;box-sizing:border-box;padding:80px 90px;display:flex;flex-direction:column;justify-content:center;
  font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;background:linear-gradient(135deg,#f5f7ff 0%,#e3e9ff 100%);color:#17181c">
  <div style="display:flex;align-items:center;gap:28px">
    <img src="data:image/png;base64,${icon}" width="120" height="120" style="border-radius:28px"/>
    <div style="font-size:40px;font-weight:600;color:#3d63ff">PDF Editor</div>
  </div>
  <div style="font-size:72px;font-weight:700;letter-spacing:-0.02em;line-height:1.08;margin-top:44px">Edit PDFs privately,<br/>right in your browser</div>
  <div style="font-size:32px;color:#4a4f5c;margin-top:30px">Free · No upload · No sign-up · Works offline</div>
</div></body></html>`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
await page.screenshot({ path: new URL('../public/og.png', import.meta.url).pathname });
await browser.close();
console.log('public/og.png written');
