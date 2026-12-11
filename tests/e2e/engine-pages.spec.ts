import { test, expect } from '@playwright/test';
import type { Engine as EngineT } from '../../src/engine/client';

test('page ops, snapshots and forms through the worker', async ({ page }) => {
  await page.goto('/');
  const r = await page.evaluate(async () => {
    const path = '/src/engine/client.ts';
    const { Engine } = (await import(/* @vite-ignore */ path)) as { Engine: typeof EngineT };
    const e = await Engine.create();
    const load = async (name: string) => (await fetch(`/tests/fixtures/${name}`)).arrayBuffer();
    const info = await e.open(await load('three-pages.pdf'));
    e.activate(info.docId);
    const snap = await e.snapshot();
    const afterDelete = await e.deletePages([0]);
    const restored = await e.restore(snap);
    const rotated = await e.rotatePages([0], 1);
    const inserted = await e.insertBlank(1, [200, 300]);
    const moved = await e.movePages([3, 0, 1, 2]);
    const imported = await e.importPages(await load('three-pages.pdf'), 4);
    const pw = await e.importPages(await load('encrypted.pdf'), 0).then(() => null, (x: { code: string }) => x.code);
    const all = await e.deletePages([0, 1, 2, 3, 4, 5, 6]).then(() => null, (x: { code: string; message: string }) => x.message);
    const extracted = await e.extractPages([0, 1]);
    const expired = await e.restore(9999).then(() => null, (x: { code: string }) => x.code);

    const f = await e.open(await load('form.pdf'));
    e.activate(f.docId);
    const fields = await e.formFields(0);
    const byName = (n: string) => fields.find((x) => x.name === n)!;
    await e.formSetText(byName('name').id, 'Ada');
    await e.formSetChecked(byName('agree').id, true);
    await e.formSetChoice(byName('color').id, 'Blue');
    const after = await e.formFields(0);
    const flat = await e.save({ flatten: true });
    const reopened = await e.open(flat.bytes.buffer as ArrayBuffer);
    e.activate(reopened.docId);
    const flatFields = await e.formFields(0);
    return {
      afterDelete: afterDelete.length, restored: restored.length, rotated: rotated[0], inserted: inserted[1],
      moved: moved[0], imported: imported.added, total: imported.pageSizes.length, pw, all, expired,
      extractedHead: new TextDecoder().decode(extracted.slice(0, 4)),
      kinds: fields.map((x) => x.kind),
      name: after.find((x) => x.name === 'name')!.value,
      agree: after.find((x) => x.name === 'agree')!.checked,
      color: after.find((x) => x.name === 'color')!.value,
      flatFields: flatFields.length,
    };
  });
  expect(r).toMatchObject({
    afterDelete: 2, restored: 3, rotated: [792, 612], inserted: [200, 300], moved: [612, 792], imported: 3, total: 7,
    pw: 'password_required', all: 'A PDF needs at least one page', expired: 'invalid', extractedHead: '%PDF',
    name: 'Ada', agree: true, color: 'Blue', flatFields: 0,
  });
  expect(r.kinds).toEqual(['text', 'text', 'checkbox', 'radio', 'radio', 'radio', 'combo', 'list']);
});
