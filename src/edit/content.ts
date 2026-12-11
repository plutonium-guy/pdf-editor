/** Undoable edits to content already in the PDF (text objects). */
import type { Engine } from '../engine/client';
import type { TextEdit, TextEditUndo } from '../engine/protocol';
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
}
