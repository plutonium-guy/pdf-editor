/** Bookmarks (the document outline): read and write with pdf-lib. */
import type { PDFDict, PDFDocument, PDFRef } from 'pdf-lib';
import type { PdfLib } from './objects';

export interface Bookmark {
  title: string;
  /** Zero-based page, or null when the bookmark doesn't point at a page of this document. */
  page: number | null;
  children: Bookmark[];
}

/** Replaces the document's outline with `tree` (no outline when empty). Each bookmark opens
 * its page, fitted. */
export function writeOutline(pdf: PDFDocument, lib: PdfLib, tree: Bookmark[]): void {
  const ctx = pdf.context;
  const pages = pdf.getPages();
  const N = lib.PDFName.of.bind(lib.PDFName);
  if (!tree.length) {
    pdf.catalog.delete(N('Outlines'));
    return;
  }
  const rootRef = ctx.nextRef();
  /** Writes `items` under `parent`; returns [first, last, total descendants]. */
  const level = (items: Bookmark[], parent: PDFRef): [PDFRef, PDFRef, number] => {
    const refs = items.map(() => ctx.nextRef());
    let total = 0;
    items.forEach((b, i) => {
      const d: Record<string, unknown> = {
        Title: lib.PDFHexString.fromText(b.title),
        Parent: parent,
      };
      if (i > 0) d.Prev = refs[i - 1];
      if (i < items.length - 1) d.Next = refs[i + 1];
      if (b.page !== null && pages[b.page]) d.Dest = [pages[b.page].ref, N('Fit')];
      if (b.children.length) {
        const [first, last, n] = level(b.children, refs[i]);
        Object.assign(d, { First: first, Last: last, Count: n });
        total += n;
      }
      ctx.assign(refs[i], ctx.obj(d as never));
      total += 1;
    });
    return [refs[0], refs[refs.length - 1], total];
  };
  const [first, last, count] = level(tree, rootRef);
  ctx.assign(rootRef, ctx.obj({ Type: 'Outlines', First: first, Last: last, Count: count }));
  pdf.catalog.set(N('Outlines'), rootRef);
}

/** The document's outline as a tree. */
export function readOutline(pdf: PDFDocument, lib: PdfLib): Bookmark[] {
  const N = lib.PDFName.of.bind(lib.PDFName);
  const root = pdf.catalog.lookupMaybe(N('Outlines'), lib.PDFDict);
  if (!root) return [];
  const pageIndex = new Map(pdf.getPages().map((p, i) => [p.ref.toString(), i]));
  const seen = new Set<PDFDict>();
  const walk = (first: PDFDict | undefined): Bookmark[] => {
    const out: Bookmark[] = [];
    let cur = first;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const t = cur.lookup(N('Title'));
      const title = t instanceof lib.PDFString || t instanceof lib.PDFHexString ? t.decodeText() : '';
      const dest = cur.lookup(N('Dest'));
      const target = dest instanceof lib.PDFArray ? dest.get(0) : undefined;
      out.push({ title, page: target ? (pageIndex.get(target.toString()) ?? null) : null, children: walk(cur.lookupMaybe(N('First'), lib.PDFDict)) });
      cur = cur.lookupMaybe(N('Next'), lib.PDFDict);
    }
    return out;
  };
  return walk(root.lookupMaybe(N('First'), lib.PDFDict));
}
