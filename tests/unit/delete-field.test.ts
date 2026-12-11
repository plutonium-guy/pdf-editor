import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFRef } from 'pdf-lib';
import { deleteField } from '../../src/ui/forms/edit';

describe('deleteField', () => {
  it('leaves no dangling widget references in /Annots', async () => {
    const pdf = await PDFDocument.load(readFileSync('tests/fixtures/form.pdf'));
    deleteField(pdf, pdf.getForm().getField('notes'));
    deleteField(pdf, pdf.getForm().getField('size'));
    const annots = pdf.getPage(0).node.Annots()!.asArray();
    expect(annots.length).toBe(4);
    for (const r of annots) expect(pdf.context.lookup(r as PDFRef)).toBeDefined();
    const reloaded = await PDFDocument.load(await pdf.save());
    expect(reloaded.getForm().getFields().map((f) => f.getName()).sort()).toEqual(['agree', 'color', 'fruit', 'name']);
  });
});
