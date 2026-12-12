import { test, expect } from '@playwright/test';

const SITE = 'https://plutonium-guy.github.io/pdf-editor/';

test('raw HTML (no JS) carries title, description, canonical, social tags, structured data and real content', async ({ request }) => {
  const html = await (await request.get('/')).text();
  expect(html).toMatch(/<title>[^<]*PDF Editor[^<]*<\/title>/);
  const title = html.match(/<title>([^<]*)<\/title>/)![1];
  expect(title.length).toBeLessThanOrEqual(65);
  const desc = html.match(/<meta name="description" content="([^"]+)"/)![1];
  expect(desc.length).toBeGreaterThan(110);
  expect(desc.length).toBeLessThanOrEqual(160);
  expect(html).toContain(`<link rel="canonical" href="${SITE}"`);
  for (const p of ['og:title', 'og:description', 'og:url', 'og:image', 'og:type']) expect(html).toContain(`property="${p}"`);
  expect(html).toContain('name="twitter:card" content="summary_large_image"');
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  const types = ld.flatMap((d) => (d['@graph'] ?? [d]).map((n: { '@type': string }) => n['@type']));
  expect(types).toEqual(expect.arrayContaining(['WebApplication', 'FAQPage']));
  // Crawlable text that doesn't need JavaScript.
  const landing = html.match(/<section id="landing"[\s\S]*?<\/section>/)![0];
  expect(landing).toMatch(/<h2/);
  expect(landing.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length).toBeGreaterThan(150);
});

test('landing content shows under the drop zone and hides once a PDF is open', async ({ page }) => {
  await page.goto('/');
  const landing = page.locator('#landing');
  await expect(landing).toBeVisible();
  await expect(page.getByTestId('dropzone').locator('#landing')).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true');
  await expect(landing).toBeHidden();
});

test('sitemap and social image are served', async ({ request }) => {
  const sm = await request.get('/sitemap.xml');
  expect(sm.status()).toBe(200);
  expect(await sm.text()).toContain(`<loc>${SITE}</loc>`);
  const og = await request.get('/og.png');
  expect(og.status()).toBe(200);
  expect(og.headers()['content-type']).toContain('image/png');
});
