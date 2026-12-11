/** Form field values of the open document: per-page cache plus undoable changes. */
import type { Engine } from '../engine/client';
import type { FieldInfo } from '../engine/protocol';
import type { Command } from './history';
import { runStructural, type StructuralHost } from './structure';

export const EDITABLE = new Set<FieldInfo['kind']>(['text', 'checkbox', 'radio', 'combo', 'list']);

export class FormStore {
  private pages = new Map<number, FieldInfo[]>();
  private listeners: ((pages: number[]) => void)[] = [];

  constructor(
    private engine: Engine,
    private host: StructuralHost,
    private onPagesChanged: (pages: number[]) => void,
  ) {}

  async list(page: number): Promise<FieldInfo[]> {
    const cached = this.pages.get(page);
    if (cached) return cached;
    const items = await this.engine.formFields(page);
    this.pages.set(page, items);
    return items;
  }

  find(id: string): FieldInfo | undefined {
    for (const items of this.pages.values()) {
      const f = items.find((x) => x.id === id);
      if (f) return f;
    }
    return undefined;
  }

  onChange(cb: (pages: number[]) => void): void {
    this.listeners.push(cb);
  }

  /** The document was replaced or restructured: forget everything cached. */
  invalidateAll(): void {
    this.pages.clear();
    this.listeners.forEach((l) => l([]));
  }

  private async changed(page: number): Promise<void> {
    this.pages.delete(page);
    await this.list(page);
    this.onPagesChanged([page]);
    this.listeners.forEach((l) => l([page]));
  }

  /**
   * Sets a field: text / combo / list take a string, checkbox a boolean, radio `true` (select
   * it). One undo step. Undo writes the previous value back; when there is none to write (a
   * radio group or choice with nothing selected before) it restores a document snapshot.
   */
  async set(id: string, value: string | boolean): Promise<void> {
    const f = this.find(id);
    if (!f) throw new Error(`unknown field ${id}`);
    const e = this.engine;
    const page = f.page;
    let apply: () => Promise<void>;
    let revert: (() => Promise<void>) | null;
    let label: string;
    switch (f.kind) {
      case 'text': {
        const v = String(value);
        const prev = f.value ?? '';
        if (v === prev) return;
        apply = () => e.formSetText(id, v);
        revert = () => e.formSetText(id, prev);
        label = `Fill “${f.name}”`;
        break;
      }
      case 'checkbox': {
        const on = Boolean(value);
        if (on === f.checked) return;
        apply = () => e.formSetChecked(id, on);
        revert = () => e.formSetChecked(id, !on);
        label = `${on ? 'Check' : 'Uncheck'} “${f.name}”`;
        break;
      }
      case 'radio': {
        if (f.checked) return;
        const prev = [...this.pages.values()].flat().find((x) => x.kind === 'radio' && x.name === f.name && x.checked);
        apply = () => e.formSetChecked(id, true);
        revert = prev ? () => e.formSetChecked(prev.id, true) : null;
        label = `Choose “${f.name}”`;
        break;
      }
      case 'combo':
      case 'list': {
        const v = String(value);
        if (v === f.value) return;
        const prev = f.value;
        apply = () => e.formSetChoice(id, v);
        revert = prev !== null && f.options.includes(prev) ? () => e.formSetChoice(id, prev) : null;
        label = `Choose “${f.name}”`;
        break;
      }
      default:
        throw new Error('This field can’t be changed');
    }
    const cmd: Command = revert
      ? {
          label,
          do: async () => {
            await apply();
            await this.changed(page);
          },
          undo: async () => {
            await revert!();
            await this.changed(page);
          },
        }
      : this.snapshotCommand(label, apply, page);
    await this.host.history.push(cmd);
  }

  /** A change whose undo can only restore a snapshot taken just before it. */
  private snapshotCommand(label: string, apply: () => Promise<void>, page: number): Command {
    const e = this.engine;
    let before: number | null = null;
    return {
      label,
      do: async () => {
        if (before === null) before = await e.snapshot();
        await apply();
        await this.changed(page);
      },
      undo: async () => {
        this.host.reloadDoc(await e.restore(before!));
      },
      dispose: () => {
        if (before !== null) void e.dropSnapshot(before);
      },
    };
  }

  /**
   * Empties every text field and unticks every checkbox, as one undo step. Radio groups and
   * choice fields keep their selection: PDFium's form API can select an option but not clear one.
   */
  async clear(pageCount: number): Promise<void> {
    await runStructural(this.host, 'Clear form', async (e) => {
      for (let p = 0; p < pageCount; p++) {
        for (const f of await e.formFields(p)) {
          if (f.readOnly) continue;
          if (f.kind === 'text' && f.value) await e.formSetText(f.id, '');
          else if (f.kind === 'checkbox' && f.checked) await e.formSetChecked(f.id, false);
        }
      }
    });
  }
}
