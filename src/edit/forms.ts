/** Form field values of the open document: per-page cache plus undoable changes. */
import type { Engine } from '../engine/client';
import type { FieldInfo } from '../engine/protocol';
import type { Command } from './history';
import { runStructural, type StructuralHost } from './structure';

interface Plan {
  label: string;
  apply: () => Promise<void>;
  /** Null: nothing to write back; undo restores a snapshot. */
  revert: (() => Promise<void>) | null;
}

/** The field already has the value: nothing to record. */
class NoChange extends Error {}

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
   * it). One undo step. What changes (and what undo writes back) is decided when the command
   * runs, from the engine's current values, so quick repeated clicks can't act on stale state.
   * When there is no previous value to write back (a radio group or choice with nothing
   * selected), undo restores a snapshot taken just before.
   */
  async set(id: string, value: string | boolean): Promise<void> {
    const f0 = this.find(id);
    if (!f0) throw new Error(`unknown field ${id}`);
    const e = this.engine;
    const page = f0.page;
    let plan: Plan | null = null;
    let before: number | null = null;
    const cmd: Command = {
      label: `Change “${f0.name}”`,
      do: async () => {
        if (!plan) {
          const fresh = await e.formFields(page);
          this.pages.set(page, fresh);
          const f = fresh.find((x) => x.id === id);
          if (!f) throw new Error(`unknown field ${id}`);
          const p = this.plan(f, value);
          if (!p) throw new NoChange();
          if (!p.revert) before = await e.snapshot();
          plan = p;
          cmd.label = p.label;
        }
        await plan.apply();
        await this.changed(page);
      },
      undo: async () => {
        if (plan!.revert) {
          await plan!.revert();
          await this.changed(page);
        } else this.host.reloadDoc(await e.restore(before!), false);
      },
      dispose: () => {
        if (before !== null) void e.dropSnapshot(before);
      },
    };
    try {
      await this.host.history.push(cmd);
    } catch (err) {
      if (!(err instanceof NoChange)) throw err;
      // Nothing to do: just make the controls show the document again.
      this.listeners.forEach((l) => l([page]));
    }
  }

  private plan(f: FieldInfo, value: string | boolean): Plan | null {
    const e = this.engine;
    const id = f.id;
    switch (f.kind) {
      case 'text': {
        const v = String(value);
        const prev = f.value ?? '';
        if (v === prev) return null;
        return { label: `Fill “${f.name}”`, apply: () => e.formSetText(id, v), revert: () => e.formSetText(id, prev) };
      }
      case 'checkbox': {
        const on = Boolean(value);
        if (on === f.checked) return null;
        return { label: `${on ? 'Check' : 'Uncheck'} “${f.name}”`, apply: () => e.formSetChecked(id, on), revert: () => e.formSetChecked(id, !on) };
      }
      case 'radio': {
        if (f.checked) return null;
        const prev = [...this.pages.values()].flat().find((x) => x.kind === 'radio' && x.name === f.name && x.checked);
        return { label: `Choose “${f.name}”`, apply: () => e.formSetChecked(id, true), revert: prev ? () => e.formSetChecked(prev.id, true) : null };
      }
      case 'combo':
      case 'list': {
        const v = String(value);
        if (v === f.value) return null;
        const prev = f.value;
        return {
          label: `Choose “${f.name}”`,
          apply: () => e.formSetChoice(id, v),
          revert: prev !== null && f.options.includes(prev) ? () => e.formSetChoice(id, prev) : null,
        };
      }
      default:
        throw new Error('This field can’t be changed');
    }
  }

  /**
   * Empties every text field and unticks every checkbox, as one undo step. Radio groups and
   * choice fields keep their selection: PDFium's form API can select an option but not clear one.
   */
  async clear(pageCount: number): Promise<void> {
    await runStructural(
      this.host,
      'Clear form',
      async (e) => {
        for (let p = 0; p < pageCount; p++) {
          for (const f of await e.formFields(p)) {
            if (f.readOnly) continue;
            if (f.kind === 'text' && f.value) await e.formSetText(f.id, '');
            else if (f.kind === 'checkbox' && f.checked) await e.formSetChecked(f.id, false);
          }
        }
      },
      { pagesChanged: false },
    );
  }
}
