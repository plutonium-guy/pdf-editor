/** Messages between the main thread (Engine client) and the engine worker. */

export type CoreErrorCode =
  | 'too_large'
  | 'password_required'
  | 'wrong_password'
  | 'corrupt'
  | 'page_out_of_range'
  | 'invalid'
  | 'pdfium';

export interface EngineError {
  code: CoreErrorCode;
  message: string;
}

export interface DocInfo {
  pageCount: number;
  /** [width, height] in displayed points per page. */
  pageSizes: [number, number][];
  encrypted: boolean;
}

export type Request =
  | { id: number; op: 'open'; bytes: ArrayBuffer; password?: string }
  | { id: number; op: 'render'; index: number; scale: number }
  | { id: number; op: 'save' };

export type Response =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: EngineError };

/** Sent once by the worker after both WASM modules are bound. */
export type ReadyMessage = { ready: true } | { ready: false; error: string };

/** Splits a pdf-core JsError message `"{code}: {text}"`. */
export function parseCoreError(e: unknown): EngineError {
  const msg = e instanceof Error ? e.message : String(e);
  const m = /^([a-z_]+): (.*)$/s.exec(msg);
  return m ? { code: m[1] as CoreErrorCode, message: m[2] } : { code: 'pdfium', message: msg };
}
