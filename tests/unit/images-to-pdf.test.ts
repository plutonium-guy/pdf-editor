import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as lib from 'pdf-lib';
import { imagesToPdf, placeImage } from '../../src/edit/images-to-pdf';

describe('placeImage', () => {
  it('fit: the page is the image at 72 dpi', () => {
    expect(placeImage(160, 100, { size: 'fit', orientation: 'auto', margin: 0 })).toEqual({ page: [160, 100], rect: [0, 0, 160, 100] });
  });
  it('a4 landscape with margin: scaled into the margins and centred', () => {
    const { page, rect } = placeImage(160, 100, { size: 'a4', orientation: 'landscape', margin: 36 });
    expect(page.map(Math.round)).toEqual([842, 595]);
    const [x, y, w, h] = rect;
    expect(w).toBeCloseTo(841.89 - 72, 1); // 1.6:1 is wider than the 769.9 × 523.3 box
    expect(w / h).toBeCloseTo(1.6, 3);
    expect(x).toBeCloseTo(36, 2);
    expect(y).toBeCloseTo((595.28 - h) / 2, 2);
  });
  it('auto orientation follows the image', () => {
    expect(placeImage(100, 300, { size: 'letter', orientation: 'auto', margin: 0 }).page).toEqual([612, 792]);
    expect(placeImage(300, 100, { size: 'letter', orientation: 'auto', margin: 0 }).page).toEqual([792, 612]);
  });
});

describe('imagesToPdf', () => {
  it('one page per image', async () => {
    const png = new Uint8Array(readFileSync('tests/fixtures/photo.png'));
    const bytes = await imagesToPdf(lib, [{ bytes: png, type: 'png', width: 160, height: 100 }, { bytes: png, type: 'png', width: 160, height: 100 }], { size: 'fit', orientation: 'auto', margin: 0 });
    const pdf = await lib.PDFDocument.load(bytes);
    expect(pdf.getPageCount()).toBe(2);
    expect(pdf.getPage(1).getSize()).toEqual({ width: 160, height: 100 });
  });
});
