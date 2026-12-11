/** Undoable edits to content already in the PDF (text objects). Undo restores a snapshot:
 * PDF text can't always be re-encoded losslessly, so an inverse edit wouldn't be exact. */
import type { Point, ReplaceResult, TextEdit } from '../engine/protocol';
import { runStructural, type StructuralHost } from './structure';

export class ContentStore {
  constructor(private host: StructuralHost) {}

  /** Rejects (recording nothing, page unchanged) when the engine refuses the edit. */
  async editText(page: number, index: number, edit: TextEdit): Promise<void> {
    await runStructural(this.host, 'Edit text', (e) => e.textEdit(page, index, edit), { pagesChanged: false, rollbackOnError: false });
  }

  /** Find & replace as one undo step; nothing is recorded when nothing was replaced. */
  async replace(query: string, replacement: string, caseSensitive: boolean, page?: number, at?: Point): Promise<ReplaceResult> {
    let result: ReplaceResult = { replaced: 0, missing: 0, skipped: 0 };
    try {
      await runStructural(
        this.host,
        page === undefined ? 'Replace all' : 'Replace',
        async (e) => {
          result = await e.replaceText(query, replacement, caseSensitive, page, at);
          if (!result.replaced) throw new NothingReplaced();
        },
        { pagesChanged: false },
      );
    } catch (e) {
      if (!(e instanceof NothingReplaced)) throw e;
    }
    return result;
  }
}

class NothingReplaced extends Error {}
