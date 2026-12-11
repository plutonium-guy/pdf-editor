import { test, expect } from '@playwright/test';
import type { Engine as EngineT } from '../../src/engine/client';

test('worker loads both wasm modules and opens a pdf', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('3');
});

test('opens a 500-page pdf without running out of memory', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/big.pdf');
  await expect(page.getByTestId('page-count')).toHaveText('500');
});

test('renders first page', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/three-pages.pdf');
  const canvas = page.getByTestId('page-0');
  await expect(canvas).toHaveAttribute('data-rendered', 'true');
  expect(await canvas.evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);
});

test('engine search and outline round-trip through the worker', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const path = '/src/engine/client.ts';
    const { Engine } = (await import(/* @vite-ignore */ path)) as { Engine: typeof EngineT };
    const e = await Engine.create();
    const buf = await (await fetch('/tests/fixtures/outline.pdf')).arrayBuffer();
    await e.open(buf);
    return { hits: await e.search('outline page', false), outline: await e.outline() };
  });
  expect(result.hits.map((h) => h.page)).toEqual([0, 1, 2]);
  expect(result.outline[1].children[0]).toEqual({ title: 'Detail', page: 2, children: [] });
});
