/**
 * Object-level edits PDFium can't make (form fields, page links…), done with pdf-lib on the
 * document's bytes and swapped back in. Each edit is one undoable step. pdf-lib is loaded on
 * first use only.
 */
import type { PDFDocument } from 'pdf-lib';
import type { App } from '../ui/app';
import type { Engine } from '../engine/client';
import type { Rect } from '../engine/protocol';
import { runStructural } from './structure';

export type PdfLib = typeof import('pdf-lib');

export class ObjectEdits {
  private lib: Promise<PdfLib> | null = null;

  constructor(private app: App) {}

  load(): Promise<PdfLib> {
    this.lib ??= import('pdf-lib').catch((e) => {
      this.lib = null;
      throw e;
    });
    return this.lib;
  }

  /** Runs `fn` on a pdf-lib copy of the document as one undoable step. */
  async run(label: string, fn: (doc: PDFDocument, lib: PdfLib, engine: Engine) => Promise<void> | void, opts: { pagesChanged?: boolean; resetPages?: number[] } = {}): Promise<void> {
    const doc = this.app.doc;
    if (!doc) return;
    if (doc.info.encrypted) throw new Error('This PDF is password-protected. Remove the password first to change its form fields or links.');
    const lib = await this.load();
    await runStructural(
      this.app,
      label,
      async (e) => {
        const src = await e.exportBytes();
        const pdf = await lib.PDFDocument.load(src, { updateMetadata: false });
        await fn(pdf, lib, e);
        // Field appearances are drawn by the reader (PDFium included) from NeedAppearances:
        // pdf-lib's own appearance writer only knows Western characters.
        const acro = pdf.catalog.lookupMaybe(lib.PDFName.of('AcroForm'), lib.PDFDict);
        if (acro) acro.set(lib.PDFName.of('NeedAppearances'), lib.PDFBool.True);
        const out = await pdf.save({ updateFieldAppearances: false });
        const r = await e.replaceBytes(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer, opts.resetPages ?? []);
        if (this.app.doc) this.app.doc.info.hasForm = r.hasForm;
      },
      { pagesChanged: opts.pagesChanged ?? false, rollbackOnError: false },
    );
  }

  /** Display rect → PDF user space for pdf-lib ({ x, y, width, height }). */
  async pdfRect(page: number, rect: Rect): Promise<{ x: number; y: number; width: number; height: number }> {
    const [x, y, width, height] = await (await this.app.getEngine()).displayToPdf(page, rect);
    return { x, y, width, height };
  }
}
