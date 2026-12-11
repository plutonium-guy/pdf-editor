/** Undo/redo stack of async commands. Every operation is queued, so they never interleave. */

export interface Command {
  label: string;
  /** Annotation ids the command touches (see `dropIds`). */
  ids?: string[];
  do(): Promise<void>;
  undo(): Promise<void>;
  /** Releases resources once the command has left history for good (see `onDrop`). */
  dispose?(): void;
}

/** Thrown by a command whose undo / redo state was discarded (e.g. an evicted snapshot). */
export interface ExpiredError {
  expired: true;
  message: string;
}

function isExpired(e: unknown): e is ExpiredError {
  return typeof e === 'object' && e !== null && (e as ExpiredError).expired === true;
}

interface Entry {
  cmd: Command;
  serial: number;
}

export class History {
  private done: Entry[] = [];
  private undone: Entry[] = [];
  private serial = 0;
  /** Identity of the state with nothing left to undo (changes when the limit drops entries). */
  private base = 0;
  private clean = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private listeners: (() => void)[] = [];
  private dropListeners: ((cmd: Command) => void)[] = [];
  private limit: number;

  constructor(opts: { limit?: number } = {}) {
    this.limit = opts.limit ?? 200;
  }

  private get position(): number {
    return this.done.length ? this.done[this.done.length - 1].serial : this.base;
  }

  /** True when the document differs from the last `markClean` point. */
  get dirty(): boolean {
    return this.position !== this.clean;
  }

  markClean(): void {
    this.markCleanAt(this.position);
  }

  /** Marks the document as never saved (e.g. built from images): dirty until saved. */
  markUnsaved(): void {
    this.markCleanAt(-1);
  }

  /** The current point in history, for `markCleanAt` once a save really completes. */
  checkpoint(): number {
    return this.position;
  }

  markCleanAt(point: number): void {
    this.clean = point;
    this.emit();
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Runs `cmd.do()`; on success records it and clears the redo stack. */
  push(cmd: Command): Promise<void> {
    return this.enqueue(async () => {
      await cmd.do();
      this.done.push({ cmd, serial: ++this.serial });
      this.dropped(this.undone.reverse());
      this.undone = [];
      while (this.done.length > this.limit) {
        const e = this.done.shift()!;
        this.base = e.serial;
        this.dropped([e]);
      }
      this.emit();
    });
  }

  undo(): Promise<boolean> {
    return this.enqueue(async () => {
      const e = this.done.pop();
      if (!e) return false;
      try {
        await e.cmd.undo();
      } catch (err) {
        if (isExpired(err)) {
          // Can't go back past this point any more: forget it and everything older.
          this.dropped([...this.done, e]);
          this.done = [];
          this.base = e.serial;
          this.emit();
        } else this.done.push(e);
        throw err;
      }
      this.undone.push(e);
      this.emit();
      return true;
    });
  }

  redo(): Promise<boolean> {
    return this.enqueue(async () => {
      const e = this.undone.pop();
      if (!e) return false;
      try {
        await e.cmd.do();
      } catch (err) {
        if (isExpired(err)) {
          this.dropped([e, ...this.undone.reverse()]);
          this.undone = [];
          this.emit();
        } else this.undone.push(e);
        throw err;
      }
      this.done.push(e);
      this.emit();
      return true;
    });
  }

  /** Runs `fn` after every queued command, without recording it (e.g. saving). */
  run<T>(fn: () => Promise<T>): Promise<T> {
    return this.enqueue(fn);
  }

  canUndo(): boolean {
    return this.done.length > 0;
  }
  canRedo(): boolean {
    return this.undone.length > 0;
  }
  undoLabel(): string | null {
    return this.done.at(-1)?.cmd.label ?? null;
  }
  redoLabel(): string | null {
    return this.undone.at(-1)?.cmd.label ?? null;
  }

  /** Forgets commands touching these ids (annotations a save removed for good). */
  dropIds(ids: string[]): void {
    if (!ids.length) return;
    const gone = new Set(ids);
    const keep = (e: Entry) => !e.cmd.ids?.some((id) => gone.has(id));
    this.dropped([...this.done, ...this.undone].filter((e) => !keep(e)));
    this.done = this.done.filter(keep);
    this.undone = this.undone.filter(keep);
    this.emit();
  }

  clear(): void {
    this.dropped([...this.done, ...this.undone]);
    this.done = [];
    this.undone = [];
    this.base = this.clean = ++this.serial;
    this.emit();
  }

  onChange(cb: () => void): void {
    this.listeners.push(cb);
  }

  /** Called for every command that leaves history for good (evicted by the limit, a
   * discarded redo branch, `dropIds`, `clear`) so it can release resources (snapshots). */
  onDrop(cb: (cmd: Command) => void): void {
    this.dropListeners.push(cb);
  }

  private dropped(entries: Entry[]): void {
    for (const e of entries) this.dropListeners.forEach((l) => l(e.cmd));
  }

  private emit(): void {
    this.listeners.forEach((l) => l());
  }
}
