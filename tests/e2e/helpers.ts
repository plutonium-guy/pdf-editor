import { expect, type Page } from '@playwright/test';

export type Pt = [number, number];

export async function openFixture(page: Page, name: string) {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', `tests/fixtures/${name}`);
  // Engine boot + first render can take several seconds when every worker is busy.
  await expect(page.getByTestId('page-0')).toHaveAttribute('data-rendered', 'true', { timeout: 15_000 });
}

/** Client position of a display-space point on page `i`, honouring the view rotation. */
export async function toClient(page: Page, i: number, p: Pt, size: Pt = [612, 792], rotation = 0): Promise<Pt> {
  return page.evaluate(
    ({ i, p, size, rotation }) => {
      const box = document.querySelector(`.page-slot[data-page="${i}"]`)!.getBoundingClientRect();
      const s = (rotation % 180 ? box.height : box.width) / size[0];
      const rad = (rotation * Math.PI) / 180;
      const [cos, sin] = [Math.round(Math.cos(rad)), Math.round(Math.sin(rad))];
      const lx = (p[0] - size[0] / 2) * s;
      const ly = (p[1] - size[1] / 2) * s;
      return [box.left + box.width / 2 + lx * cos - ly * sin, box.top + box.height / 2 + lx * sin + ly * cos] as Pt;
    },
    { i, p, size, rotation },
  );
}

export async function drag(page: Page, i: number, pts: Pt[], opts: { size?: Pt; rotation?: number; shift?: boolean } = {}) {
  const c = [];
  for (const p of pts) c.push(await toClient(page, i, p, opts.size, opts.rotation));
  if (opts.shift) await page.keyboard.down('Shift');
  await page.mouse.move(c[0][0], c[0][1]);
  await page.mouse.down();
  for (const p of c.slice(1)) await page.mouse.move(p[0], p[1], { steps: 4 });
  await page.mouse.up();
  if (opts.shift) await page.keyboard.up('Shift');
}

export async function clickAt(page: Page, i: number, p: Pt, size?: Pt) {
  const c = await toClient(page, i, p, size);
  await page.mouse.click(c[0], c[1]);
}

export type ColorTest = 'red' | 'yellow' | 'blue' | 'dark' | 'nonwhite';

/** Number of rendered pixels on page `i` inside display rect `r` matching `kind`. */
export async function countPixels(page: Page, i: number, r: [number, number, number, number], kind: ColorTest, pageWidth = 612) {
  return page.evaluate(
    ({ i, r, kind, pageWidth }) => {
      const c = document.querySelector<HTMLCanvasElement>(`[data-testid=page-${i}]`)!;
      const s = c.width / pageWidth;
      const g = c.getContext('2d')!;
      const d = g.getImageData(Math.round(r[0] * s), Math.round(r[1] * s), Math.max(1, Math.round(r[2] * s)), Math.max(1, Math.round(r[3] * s))).data;
      let n = 0;
      for (let k = 0; k < d.length; k += 4) {
        const [R, G, B] = [d[k], d[k + 1], d[k + 2]];
        const ok =
          kind === 'red' ? R > 170 && G < 130 && B < 130
          : kind === 'yellow' ? R > 200 && G > 170 && B < 120
          : kind === 'blue' ? B > 180 && R < 130
          : kind === 'dark' ? R * 0.3 + G * 0.6 + B * 0.1 < 128
          : R < 245 || G < 245 || B < 245;
        if (ok) n++;
      }
      return n;
    },
    { i, r, kind, pageWidth },
  );
}

export const undoButton = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true });
export const redoButton = (page: Page) => page.getByRole('button', { name: 'Redo', exact: true });
