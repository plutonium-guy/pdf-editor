/** Undo for structural changes (page operations, merges): whole-document snapshots. */
import type { Engine } from '../engine/client';
import type { PageSizes } from '../engine/protocol';
import type { History } from './history';

export interface StructuralHost {
  history: History;
  getEngine(): Promise<Engine>;
  /** The document's pages changed: reload everything that shows them. */
  reloadDoc(sizes: PageSizes): void;
}

/**
 * Runs `op` as one undoable step: snapshots before and after, so undo / redo restore a whole
 * document state (annotation ids stay valid). A failing op restores "before" and is not
 * recorded. The snapshots are freed when the entry leaves history (`Command.dispose`).
 */
export async function runStructural(host: StructuralHost, label: string, op: (e: Engine) => Promise<void>): Promise<void> {
  const e = await host.getEngine();
  let before = 0;
  let after = 0;
  let applied = false;
  await host.history.push({
    label,
    async do() {
      if (applied) {
        host.reloadDoc(await e.restore(after));
        return;
      }
      before = await e.snapshot();
      try {
        await op(e);
        after = await e.snapshot();
      } catch (err) {
        host.reloadDoc(await e.restore(before));
        void e.dropSnapshot(before);
        throw err;
      }
      applied = true;
      host.reloadDoc(await e.pageSizes());
    },
    async undo() {
      host.reloadDoc(await e.restore(before));
    },
    dispose() {
      if (!applied) return;
      void e.dropSnapshot(before);
      void e.dropSnapshot(after);
    },
  });
}
