/** Undoable edits to content already in the PDF (text objects). */
import type { Engine } from '../engine/client';
import type { Point, ReplaceResult, TextEdit, TextEditUndo } from '../engine/protocol';
import type { History } from './history';

export class ContentStore {
  constructor(
    private engine: Engine,
    private history: History,
    private onPagesChanged: (pages: number[]) => void,
  ) {}

  /** Rejects (and records nothing) when the engine refuses, e.g. `missing_glyphs`. */
  async editText(page: number, index: number, edit: TextEdit): Promise<void> {
    let undo: TextEditUndo | null = null;
    await this.history.push({
      label: 'Edit text',
      do: async () => {
        undo = await this.engine.textEdit(page, index, edit);
        this.onPagesChanged([page]);
      },
      undo: async () => {
        await this.engine.textRestore(undo!);
        this.onPagesChanged([page]);
      },
    });
  }

  /** Find & replace as one undo step. Resolves with what the first run did (nothing recorded
   * when nothing was replaced). */
  async replace(query: string, replacement: string, caseSensitive: boolean, page?: number, at?: Point): Promise<ReplaceResult> {
    let first: ReplaceResult | null = null;
    let undos: TextEditUndo[] = [];
    let pages: number[] = [];
    const run = async () => {
      const r = await this.engine.replaceText(query, replacement, caseSensitive, page, at);
      undos = r.undos;
      pages = [...new Set(r.undos.map((u) => Number((u as Record<string, unknown>).page)))];
      first ??= r;
      if (!r.replaced) throw new NothingReplaced();
      this.onPagesChanged(pages);
    };
    try {
      await this.history.push({
        label: page === undefined ? 'Replace all' : 'Replace',
        do: run,
        undo: async () => {
          for (const u of [...undos].reverse()) await this.engine.textRestore(u);
          this.onPagesChanged(pages);
        },
      });
    } catch (e) {
      if (!(e instanceof NothingReplaced)) throw e;
    }
    return first!;
  }
}

class NothingReplaced extends Error {}
