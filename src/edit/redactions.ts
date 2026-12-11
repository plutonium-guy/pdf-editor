/**
 * Areas marked for redaction. Marks live only in the UI (nothing touches the PDF) until
 * "Apply redactions" burns them in. Adding and removing marks is undoable.
 */
import type { Rect } from '../engine/protocol';
import type { History } from './history';

export type MarkSource = 'area' | 'text' | 'search';

export interface Mark {
  id: string;
  page: number;
  /** Display space, like annotations. */
  rects: Rect[];
  source: MarkSource;
}

let seq = 0;

export class RedactionMarks {
  private marks: Mark[] = [];
  private listeners: (() => void)[] = [];

  constructor(private history: History) {}

  get count(): number {
    return this.marks.length;
  }

  list(): Mark[] {
    return this.marks.map((m) => ({ ...m, rects: m.rects.map((r) => [...r] as Rect) }));
  }

  /** All rects per page, ready for `redactRasterize`. */
  byPage(): Map<number, Rect[]> {
    const out = new Map<number, Rect[]>();
    for (const m of this.marks) out.set(m.page, [...(out.get(m.page) ?? []), ...m.rects]);
    return out;
  }

  onChange(cb: () => void): void {
    this.listeners.push(cb);
  }

  async add(page: number, rects: Rect[], source: MarkSource): Promise<string> {
    const [id] = await this.addMany([{ page, rects }], source);
    return id;
  }

  /** Several marks as one undo step (e.g. every search match). */
  async addMany(items: { page: number; rects: Rect[] }[], source: MarkSource): Promise<string[]> {
    const added: Mark[] = items.map((it) => ({ id: `m${++seq}`, page: it.page, rects: it.rects.map((r) => [...r] as Rect), source }));
    const ids = new Set(added.map((m) => m.id));
    await this.history.push({
      label: 'Mark for redaction',
      do: async () => this.set([...this.marks, ...added]),
      undo: async () => this.set(this.marks.filter((m) => !ids.has(m.id))),
    });
    return added.map((m) => m.id);
  }

  async remove(id: string): Promise<void> {
    const at = this.marks.findIndex((m) => m.id === id);
    if (at < 0) return;
    const mark = this.marks[at];
    await this.history.push({
      label: 'Remove redaction mark',
      do: async () => this.set(this.marks.filter((m) => m.id !== id)),
      undo: async () => {
        const next = [...this.marks];
        next.splice(Math.min(at, next.length), 0, mark);
        this.set(next);
      },
    });
  }

  async clear(): Promise<void> {
    if (!this.marks.length) return;
    const saved = this.marks;
    await this.history.push({
      label: 'Clear redaction marks',
      do: async () => this.set([]),
      undo: async () => this.set(saved),
    });
  }

  /** Replaces every mark without recording history (Apply and its undo use this). */
  replaceAll(marks: Mark[]): void {
    this.set(marks.map((m) => ({ ...m, rects: m.rects.map((r) => [...r] as Rect) })));
  }

  private set(marks: Mark[]): void {
    this.marks = marks;
    this.listeners.forEach((l) => l());
  }
}
