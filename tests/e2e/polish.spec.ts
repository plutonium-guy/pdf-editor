import { test, expect } from '@playwright/test';
import { openFixture } from './helpers';

test('password dialog closes with a message on a non-password error', async ({ page }) => {
  await page.goto('/');
  const result = page.evaluate(async () => {
    const path = '/src/ui/password-dialog.ts';
    const { askPassword } = await import(/* @vite-ignore */ path);
    return askPassword('x.pdf', () => Promise.reject({ code: 'corrupt', message: 'broken' })).then(
      () => 'resolved',
      (e: { code: string }) => e.code,
    );
  });
  const dlg = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await dlg.getByLabel('Password').fill('secret');
  await dlg.getByRole('button', { name: 'Open' }).click();
  await expect(dlg).toBeHidden();
  // the caller gets the error and shows its own message
  expect(await result).toBe('corrupt');
});

test('an encrypted file that turns out corrupt shows the corrupt-file message', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', 'tests/fixtures/encrypted.pdf');
  const dlg = page.getByRole('dialog', { name: 'This PDF is password-protected' });
  await expect(dlg).toBeVisible();
  // make the next engine open fail as corrupt
  await page.evaluate(() => {
    const orig = Worker.prototype.postMessage;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    Worker.prototype.postMessage = function (this: Worker, m: any, t?: any) {
      if (m?.op === 'open' && m.bytes) m = { ...m, bytes: new Uint8Array([1, 2, 3]).buffer, password: undefined };
      return orig.call(this, m, t);
    } as typeof orig;
  });
  await dlg.getByLabel('Password').fill('secret');
  await dlg.getByRole('button', { name: 'Open' }).click();
  await expect(dlg).toBeHidden();
  await expect(page.getByTestId('toast')).toHaveText("Couldn't open this file — it isn't a valid PDF.");
});

test('an installed app opens files handed over by the OS', async ({ page }) => {
  await page.addInitScript(() => {
    // Chrome has a native launchQueue (no-op outside an installed app): replace it.
    Object.defineProperty(window, 'launchQueue', {
      configurable: true,
      value: {
        setConsumer(cb: (p: unknown) => void) {
          (window as unknown as { __launch: unknown }).__launch = cb;
        },
      },
    });
  });
  await page.goto('/');
  await page.waitForFunction(() => '__launch' in window);
  await page.evaluate(async () => {
    const b = await (await fetch('/tests/fixtures/three-pages.pdf')).arrayBuffer();
    const file = new File([b], 'launched.pdf', { type: 'application/pdf' });
    (window as unknown as { __launch: (p: unknown) => void }).__launch({ files: [{ getFile: async () => file }] });
  });
  await expect(page.getByTestId('doc-title')).toHaveText('launched.pdf');
});

test('⌘S with no document does nothing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.goto('/');
  await page.keyboard.press('ControlOrMeta+s');
  await page.waitForTimeout(300);
  expect(downloads).toBe(0);
  expect(errors).toEqual([]);
});

test('every toolbar control in every tab has an accessible name', async ({ page }) => {
  await openFixture(page, 'form.pdf');
  for (const tab of ['View', 'Annotate', 'Sign', 'Forms', 'Pages', 'Redact']) {
    await page.getByRole('tab', { name: tab }).click();
    const unnamed = await page.locator('.toolbar button, .toolbar input, .toolbar select, .topbar button').evaluateAll((els) =>
      els
        .filter((el) => (el as HTMLElement).offsetParent !== null)
        .filter((el) => !(el.getAttribute('aria-label') || el.textContent?.trim() || el.getAttribute('title') || (el as HTMLInputElement).labels?.length))
        .map((el) => el.outerHTML.slice(0, 80)),
    );
    expect(unnamed, tab).toEqual([]);
  }
});

test('dialogs return focus to the control that opened them', async ({ page }) => {
  await openFixture(page, 'three-pages.pdf');
  await page.getByRole('tab', { name: 'Pages' }).click();
  const split = page.getByRole('toolbar').getByRole('button', { name: 'Split', exact: true });
  await split.focus();
  await page.keyboard.press('Enter');
  const dlg = page.getByRole('dialog', { name: 'Split into separate PDFs' });
  await expect(dlg).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
  await expect(split).toBeFocused();
  // and for the shared confirm dialog
  await page.getByRole('tab', { name: 'Redact' }).click();
  await page.getByRole('toolbar').getByRole('button', { name: 'Mark area', exact: true }).click();
  const { drag } = await import('./helpers');
  await drag(page, 0, [[100, 300], [300, 350]]);
  const apply = page.getByRole('toolbar').getByRole('button', { name: /Apply redactions/ });
  await apply.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(apply).toBeFocused();
});
