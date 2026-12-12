/** Per-document annotation cache plus undoable commands that go through the engine. */
import type { Engine } from '../engine/client';
import type { AnnotData, AnnotInfo, AnnotKind, ImageData, Rect } from '../engine/protocol';
import type { History } from './history';

export const KIND_LABEL: Record<AnnotKind, string> = {
  highlight: 'highlight',
  underline: 'underline',
  strikeout: 'strikeout',
  ink: 'drawing',
  rect: 'rectangle',
  ellipse: 'ellipse',
  line: 'line',
  arrow: 'arrow',
  note: 'note',
  text: 'text box',
  stamp: 'stamp',
  image: 'signature',
  other: 'annotation',
};

export class AnnotStore {
  private pages = new Map<number, AnnotInfo[]>();
  /** Pixels of images created in this session; the engine never returns them. */
  private images = new Map<string, ImageData>();
  private listeners: ((pages: number[]) => void)[] = [];
  /** Runs before data reaches the engine (e.g. loads the chosen font). */
  prepare: (data: AnnotData) => Promise<void> = async () => {};

  constructor(
    private engine: Engine,
    private history: History,
    private onPagesChanged: (pages: number[]) => void,
  ) {}

  /** Visible annotations on `page`, bottom to top; cached until that page changes. */
  async list(page: number): Promise<AnnotInfo[]> {
    const cached = this.pages.get(page);
    if (cached) return cached;
    const items = await this.engine.annotList(page);
    this.pages.set(page, items);
    return items;
  }

  /** The page's annotations if already listed (no engine call). */
  cached(page: number): AnnotInfo[] | undefined {
    return this.pages.get(page);
  }

  find(id: string): AnnotInfo | undefined {
    for (const items of this.pages.values()) {
      const a = items.find((x) => x.id === id);
      if (a) return a;
    }
    return undefined;
  }

  pageOf(id: string): number | undefined {
    return this.find(id)?.page;
  }

  /** Lists every page (cached after the first call), in page order. */
  async listAll(pageCount: number): Promise<AnnotInfo[]> {
    if (Array.from({ length: pageCount }, (_, i) => i).some((i) => !this.pages.has(i))) {
      // One engine call for the whole document instead of one per page.
      const all = await this.engine.annotListAll();
      for (let i = 0; i < pageCount; i++) {
        if (!this.pages.has(i)) this.pages.set(i, all.filter((a) => a.page === i));
      }
    }
    return Array.from({ length: pageCount }, (_, i) => this.pages.get(i) ?? []).flat();
  }

  /** Every cached annotation (pages listed so far). */
  all(): AnnotInfo[] {
    return [...this.pages.keys()].sort((a, b) => a - b).flatMap((p) => this.pages.get(p)!);
  }

  onChange(cb: (pages: number[]) => void): void {
    this.listeners.push(cb);
  }

  /** The document's pages changed (page operation, undo of one): drop every cached page.
   * Image pixels are kept, so undoing an image delete still works. */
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

  private require(id: string): AnnotInfo {
    const a = this.find(id);
    if (!a) throw new Error(`unknown annotation ${id}`);
    return a;
  }

  async create(page: number, data: AnnotData): Promise<string> {
    let id: string | undefined;
    const ids: string[] = [];
    await this.history.push({
      label: `Add ${KIND_LABEL[data.kind]}`,
      ids,
      do: async () => {
        await this.prepare(data);
        id = await this.engine.annotCreate(page, data, id);
        if (!ids.length) ids.push(id);
        if (data.image) this.images.set(id, data.image);
        await this.changed(page);
      },
      undo: async () => {
        await this.engine.annotDelete(id!);
        await this.changed(page);
      },
    });
    return id!;
  }

  /** Restyles an own annotation; undo restores its previous data. */
  async update(id: string, data: AnnotData): Promise<void> {
    const a = this.require(id);
    const old = a.data!;
    await this.history.push({
      label: `Change ${KIND_LABEL[a.kind]}`,
      ids: [id],
      do: async () => {
        await this.prepare(data);
        await this.engine.annotUpdate(id, data);
        await this.changed(a.page);
      },
      undo: async () => {
        await this.prepare(old);
        await this.engine.annotUpdate(id, old);
        await this.changed(a.page);
      },
    });
  }

  /**
   * Changes some properties of an own annotation. The patch is merged into the data current
   * when the command runs, so quick successive changes (font, then bold) all stick.
   */
  async patch(id: string, patch: Partial<AnnotData>): Promise<void> {
    const a = this.require(id);
    let old: AnnotData | null = null;
    let next: AnnotData | null = null;
    await this.history.push({
      label: `Change ${KIND_LABEL[a.kind]}`,
      ids: [id],
      do: async () => {
        if (!next) {
          old = this.find(id)?.data ?? a.data!;
          next = { ...old, ...patch };
        }
        await this.prepare(next);
        await this.engine.annotUpdate(id, next);
        await this.changed(a.page);
      },
      undo: async () => {
        await this.prepare(old!);
        await this.engine.annotUpdate(id, old!);
        await this.changed(a.page);
      },
    });
  }

  async move(id: string, rect: Rect): Promise<void> {
    const a = this.require(id);
    const old = a.rect;
    await this.history.push({
      label: `Move ${KIND_LABEL[a.kind]}`,
      ids: [id],
      do: async () => {
        await this.engine.annotMove(id, rect);
        await this.changed(a.page);
      },
      undo: async () => {
        // Own annotations are restored from their exact previous data (moves of paths and
        // scaled shapes don't round-trip exactly through a rect).
        if (a.own && a.data) await this.engine.annotUpdate(id, a.data);
        else await this.engine.annotMove(id, old);
        await this.changed(a.page);
      },
    });
  }

  /** Own annotations are removed (undo recreates them, same id); foreign ones are hidden. */
  async remove(id: string): Promise<void> {
    const a = this.require(id);
    await this.history.push({
      label: `Delete ${KIND_LABEL[a.kind]}`,
      ids: [id],
      do: async () => {
        await this.engine.annotDelete(id);
        await this.changed(a.page);
      },
      undo: async () => {
        if (a.own && a.data) {
          const image = this.images.get(id);
          await this.prepare(image ? { ...a.data, image } : a.data);
          await this.engine.annotCreate(a.page, image ? { ...a.data, image } : a.data, id);
          if (a.contents) await this.engine.annotSetContents(id, a.contents);
        } else {
          await this.engine.annotRestore(id);
        }
        await this.changed(a.page);
      },
    });
  }

  async setContents(id: string, text: string): Promise<void> {
    const a = this.require(id);
    const old = a.contents ?? '';
    if (old === text) return;
    await this.history.push({
      label: 'Edit comment',
      ids: [id],
      do: async () => {
        await this.engine.annotSetContents(id, text);
        await this.changed(a.page);
      },
      undo: async () => {
        await this.engine.annotSetContents(id, old);
        await this.changed(a.page);
      },
    });
  }
}
