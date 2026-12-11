/** Messages between the main thread (Engine client) and the engine worker. */

export type CoreErrorCode =
  | 'too_large'
  | 'password_required'
  | 'wrong_password'
  | 'corrupt'
  | 'page_out_of_range'
  | 'invalid'
  | 'pdfium'
  | 'engine_crashed';

export interface EngineError {
  code: CoreErrorCode;
  message: string;
}

export interface DocInfo {
  /** Engine-side handle; every other request names the document it is for. */
  docId: number;
  pageCount: number;
  /** [width, height] in displayed points per page. */
  pageSizes: [number, number][];
  encrypted: boolean;
}

/** A search match; rects are [x, y, w, h] in displayed points, top-left origin. */
export interface Hit {
  page: number;
  rects: [number, number, number, number][];
}

export interface SearchResult {
  hits: Hit[];
  /** True when the search stopped at its limit. */
  truncated: boolean;
}

export interface OutlineItem {
  title: string;
  page: number | null;
  children: OutlineItem[];
}

export type Request =
  | { id: number; op: 'open'; bytes: ArrayBuffer; password?: string }
  | { id: number; op: 'close'; docId: number }
  | { id: number; op: 'render'; docId: number; index: number; scale: number }
  | { id: number; op: 'search'; docId: number; query: string; caseSensitive: boolean; limit: number }
  | { id: number; op: 'outline'; docId: number }
  | { id: number; op: 'save'; docId: number };

export type Response =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: EngineError; fatal?: boolean };

/** Sent once by the worker after both WASM modules are bound. */
export type ReadyMessage = { ready: true } | { ready: false; error: string };

/** Splits a pdf-core JsError message `"{code}: {text}"`. */
export function parseCoreError(e: unknown): EngineError {
  const msg = e instanceof Error ? e.message : String(e);
  const m = /^([a-z_]+): (.*)$/s.exec(msg);
  return m ? { code: m[1] as CoreErrorCode, message: m[2] } : { code: 'pdfium', message: msg };
}
