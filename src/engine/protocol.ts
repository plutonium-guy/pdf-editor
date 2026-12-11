/** Messages between the main thread (Engine client) and the engine worker. */

export interface DocInfo {
  pageCount: number;
}

export type Request =
  | { id: number; op: 'open'; bytes: ArrayBuffer; password?: string };

export type Response =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: { code: string; message: string } };

/** Sent once by the worker after both WASM modules are bound. */
export type ReadyMessage = { ready: true } | { ready: false; error: string };
