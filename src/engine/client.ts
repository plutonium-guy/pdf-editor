/** Main-thread handle to the engine worker. All PDF work happens in the worker. */
import type { DocInfo, Hit, OutlineItem, Request, Response, ReadyMessage } from './protocol';

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void };
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;

export class Engine {
  private nextId = 1;
  private pending = new Map<number, Pending>();

  private constructor(private worker: Worker) {
    worker.addEventListener('message', (ev: MessageEvent<Response | ReadyMessage>) => {
      const m = ev.data;
      if ('ready' in m) return;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve(m.value);
      else p.reject(m.error);
    });
  }

  static create(): Promise<Engine> {
    const base = new URL(import.meta.env.BASE_URL + 'engine/', location.href).href;
    const worker = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module', name: base });
    return new Promise((resolve, reject) => {
      const onReady = (ev: MessageEvent<Response | ReadyMessage>) => {
        if (!('ready' in ev.data)) return;
        worker.removeEventListener('message', onReady);
        if (ev.data.ready) resolve(new Engine(worker));
        else reject(new Error(ev.data.error));
      };
      worker.addEventListener('message', onReady);
      worker.addEventListener('error', (e) => reject(new Error(e.message)));
    });
  }

  private call<T>(req: DistributiveOmit<Request, 'id'>, transfer: Transferable[] = []): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...req, id }, transfer);
    });
  }

  /** Rejects with EngineError (see protocol.ts) on failure. */
  open(bytes: ArrayBuffer, password?: string): Promise<DocInfo> {
    return this.call<DocInfo>({ op: 'open', bytes, password }, [bytes]);
  }

  /** scale 1.0 = 72 DPI. */
  render(index: number, scale: number): Promise<ImageBitmap> {
    return this.call<ImageBitmap>({ op: 'render', index, scale });
  }

  search(query: string, caseSensitive = false): Promise<Hit[]> {
    return this.call<Hit[]>({ op: 'search', query, caseSensitive });
  }

  outline(): Promise<OutlineItem[]> {
    return this.call<OutlineItem[]>({ op: 'outline' });
  }

  save(): Promise<Uint8Array> {
    return this.call<Uint8Array>({ op: 'save' });
  }
}
