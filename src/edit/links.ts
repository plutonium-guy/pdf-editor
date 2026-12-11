/** Links of the open document: per-page cache plus undoable create / retarget / delete. */
import type { Engine } from '../engine/client';
import type { LinkInfo, LinkTarget, Rect } from '../engine/protocol';
import type { StructuralHost } from './structure';

export class LinkStore {
  private pages = new Map<number, LinkInfo[]>();
  private listeners: ((pages: number[]) => void)[] = [];

  constructor(
    private engine: Engine,
    private host: StructuralHost,
  ) {}

  async list(page: number): Promise<LinkInfo[]> {
    const c = this.pages.get(page);
    if (c) return c;
    const l = await this.engine.links(page);
    this.pages.set(page, l);
    return l;
  }

  find(id: string): LinkInfo | undefined {
    for (const l of this.pages.values()) {
      const f = l.find((x) => x.id === id);
      if (f) return f;
    }
    return undefined;
  }

  onChange(cb: (pages: number[]) => void): void {
    this.listeners.push(cb);
  }

  invalidateAll(): void {
    this.pages.clear();
    this.listeners.forEach((l) => l([]));
  }

  private async changed(page: number): Promise<void> {
    this.pages.delete(page);
    await this.list(page);
    this.listeners.forEach((l) => l([page]));
  }

  async create(page: number, rect: Rect, target: LinkTarget): Promise<void> {
    let id: string | null = null;
    const ids: string[] = [];
    await this.host.history.push({
      label: 'Add link',
      ids,
      do: async () => {
        if (id) await this.engine.linkRestore(id);
        else ids.push((id = await this.engine.linkCreate(page, rect, target)));
        await this.changed(page);
      },
      undo: async () => {
        await this.engine.linkDelete(id!);
        await this.changed(page);
      },
    });
  }

  /** Retargets a link. Undo writes the old web address back; an old page target can't be
   * written, so that undo restores a snapshot instead. */
  async update(id: string, target: LinkTarget): Promise<void> {
    const l = this.find(id);
    if (!l) throw new Error(`unknown link ${id}`);
    const old = l.target;
    const e = this.engine;
    let snap: number | null = null;
    await this.host.history.push({
      label: 'Change link',
      ids: [id],
      do: async () => {
        if (old.kind !== 'uri' && snap === null) snap = await e.snapshot();
        await e.linkUpdate(id, target);
        await this.changed(l.page);
      },
      undo: async () => {
        if (old.kind === 'uri') {
          await e.linkUpdate(id, old);
          await this.changed(l.page);
        } else this.host.reloadDoc(await e.restore(snap!), false);
      },
      dispose: () => {
        if (snap !== null) void e.dropSnapshot(snap);
      },
    });
  }

  async remove(id: string): Promise<void> {
    const l = this.find(id);
    if (!l) return;
    await this.host.history.push({
      label: 'Delete link',
      ids: [id],
      do: async () => {
        await this.engine.linkDelete(id);
        await this.changed(l.page);
      },
      undo: async () => {
        await this.engine.linkRestore(id);
        await this.changed(l.page);
      },
    });
  }
}
