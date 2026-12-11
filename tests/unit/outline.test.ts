import { describe, expect, it } from 'vitest';
import * as lib from 'pdf-lib';
import { readOutline, writeOutline, type Bookmark } from '../../src/edit/outline';

async function doc(pages = 3) {
  const pdf = await lib.PDFDocument.create();
  for (let i = 0; i < pages; i++) pdf.addPage();
  return pdf;
}

describe('outline writer', () => {
  it('round-trips a nested tree', async () => {
    const pdf = await doc();
    const tree: Bookmark[] = [
      { title: 'Intro', page: 0, children: [] },
      { title: 'Body', page: 1, children: [{ title: 'Detail', page: 2, children: [] }, { title: 'Ünïcödé ✓', page: 2, children: [] }] },
    ];
    writeOutline(pdf, lib, tree);
    const again = await lib.PDFDocument.load(await pdf.save());
    expect(readOutline(again, lib)).toEqual(tree);
    const outlines = again.catalog.lookup(lib.PDFName.of('Outlines'), lib.PDFDict);
    expect(outlines.lookup(lib.PDFName.of('Count'), lib.PDFNumber).asNumber()).toBe(4);
  });

  it('an empty tree removes the outline', async () => {
    const pdf = await doc();
    writeOutline(pdf, lib, [{ title: 'A', page: 0, children: [] }]);
    writeOutline(pdf, lib, []);
    expect(pdf.catalog.get(lib.PDFName.of('Outlines'))).toBeUndefined();
    expect(readOutline(pdf, lib)).toEqual([]);
  });
});
