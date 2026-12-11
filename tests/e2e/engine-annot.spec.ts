import { test, expect } from '@playwright/test';
import type { Engine as EngineT } from '../../src/engine/client';

test('annotation RPC round-trip through the worker', async ({ page }) => {
  await page.goto('/');
  const r = await page.evaluate(async () => {
    const path = '/src/engine/client.ts';
    const { Engine } = (await import(/* @vite-ignore */ path)) as { Engine: typeof EngineT };
    const e = await Engine.create();
    const info = await e.open(await (await fetch('/tests/fixtures/three-pages.pdf')).arrayBuffer());
    e.activate(info.docId);
    const pixel = async (x: number, y: number) => {
      const bmp = await e.render(0, 1);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext('2d')!;
      g.drawImage(bmp, 0, 0);
      return [...g.getImageData(x, y, 1, 1).data.slice(0, 3)];
    };
    const before = await pixel(100, 150);
    const id = await e.annotCreate(0, { kind: 'rect', rect: [100, 100, 200, 100], rects: [], paths: [], color: '#e5484d', opacity: 1, width: 3, fill: null, text: null, fontSize: null });
    const list = await e.annotList(0);
    const after = await pixel(100, 150);
    await e.annotMove(id, [300, 300, 100, 100]);
    const moved = (await e.annotList(0))[0].rect;
    const img = await e.annotCreate(0, {
      kind: 'image', rect: [100, 600, 80, 40], rects: [], paths: [], color: '#000000', opacity: 1, width: 1,
      fill: null, text: null, fontSize: null,
      image: { width: 2, height: 2, rgba: new Uint8Array([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]) },
    });
    const imgPixel = await pixel(140, 620);
    await e.annotDelete(img);
    await e.annotSetContents(id, 'hi');
    const sel = await e.textRectsBetween(0, [80, 90], [200, 90]);
    const bad = await e.annotDelete('nope').then(() => null, (x: { code: string }) => x.code);
    const saved = await e.save();
    return {
      before, after, own: list[0].own, kind: list[0].kind, id, listId: list[0].id, moved,
      imgPixel, contents: (await e.annotList(0))[0].contents, sel: sel.length, bad,
      head: new TextDecoder().decode(saved.bytes.slice(0, 4)), purged: saved.purged,
    };
  });
  expect(r.before).toEqual([255, 255, 255]);
  expect(r.after[0]).toBeGreaterThan(170);
  expect(r.after[1]).toBeLessThan(130);
  expect(r).toMatchObject({ own: true, kind: 'rect', listId: r.id, contents: 'hi', sel: 1, bad: 'invalid', head: '%PDF', purged: [] });
  expect(r.moved).toEqual([300, 300, 100, 100]);
  expect(r.imgPixel[0]).toBeLessThan(60);
});

test('save purges deleted foreign annotations and reports their ids', async ({ page }) => {
  await page.goto('/');
  const r = await page.evaluate(async () => {
    const path = '/src/engine/client.ts';
    const { Engine } = (await import(/* @vite-ignore */ path)) as { Engine: typeof EngineT };
    const e = await Engine.create();
    const info = await e.open(await (await fetch('/tests/fixtures/annotated.pdf')).arrayBuffer());
    e.activate(info.docId);
    const list = await e.annotList(0);
    const sq = list.find((a) => a.kind === 'rect')!;
    await e.annotDelete(sq.id);
    const afterDelete = (await e.annotList(0)).length;
    await e.annotRestore(sq.id);
    await e.annotDelete(sq.id);
    const saved = await e.save();
    return { n: list.length, author: sq.author, afterDelete, purged: saved.purged, id: sq.id };
  });
  expect(r).toMatchObject({ n: 2, author: 'Alice', afterDelete: 1 });
  expect(r.purged).toEqual([r.id]);
});
