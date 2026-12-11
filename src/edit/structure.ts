/** Undo for structural changes (page operations, merges): whole-document snapshots. */
import type { Engine } from '../engine/client';
import type { PageSizes } from '../engine/protocol';
import type { History } from './history';

export interface StructuralHost {
  history: History;
  getEngine(): Promise<Engine>;
  /** The document changed underneath: reload everything that shows it. `pagesChanged` false
   * means same pages in the same places (e.g. form values), so page-anchored UI can stay. */
  reloadDoc(sizes: PageSizes, pagesChanged?: boolean): void;
}

/**
 * Runs `op` as one undoable step: snapshots before and after, so undo / redo restore a whole
 * document state (annotation ids stay valid). A failing op restores "before" and is not
 * recorded. The snapshots are freed when the entry leaves history (`Command.dispose`).
 */
/** UI state that belongs to the step (e.g. redaction marks cleared by Apply), run after reloads. */
export interface StructuralEffects {
  done(): void;
  undone(): void;
}

export async function runStructural(
  host: StructuralHost,
  label: string,
  op: (e: Engine) => Promise<void>,
  opts: { effects?: StructuralEffects; pagesChanged?: boolean; rollbackOnError?: boolean } = {},
): Promise<void> {
  const { effects, pagesChanged = true, rollbackOnError = true } = opts;
  const e = await host.getEngine();
  let before = 0;
  /** Taken lazily on the first undo: until then the document is in the "after" state. */
  let after = 0;
  let applied = false;
  const restore = async (id: number) => {
    try {
      host.reloadDoc(await e.restore(id), pagesChanged);
    } catch (err) {
      if ((err as { message?: string }).message === 'snapshot expired') {
        throw { expired: true, message: 'older page changes were discarded to save memory' };
      }
      throw err;
    }
  };
  await host.history.push({
    label,
    async do() {
      if (applied) {
        await restore(after);
        return effects?.done();
      }
      before = await e.snapshot();
      try {
        await op(e);
      } catch (err) {
        // Ops that leave the document untouched on failure skip the reload.
        if (rollbackOnError) host.reloadDoc(await e.restore(before), pagesChanged);
        void e.dropSnapshot(before);
        throw err;
      }
      applied = true;
      host.reloadDoc(await e.pageSizes(), pagesChanged);
      effects?.done();
    },
    async undo() {
      if (!after) after = await e.snapshot();
      await restore(before);
      effects?.undone();
    },
    dispose() {
      if (!applied) return;
      void e.dropSnapshot(before);
      if (after) void e.dropSnapshot(after);
    },
  });
}
