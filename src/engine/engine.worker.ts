/// <reference lib="webworker" />
// Module worker: loads PDFium (Emscripten, wrapped as ES module by build-core.sh) and
// pdf-core (wasm-bindgen ES module), then binds them together. attachWasmExports() publishes
// the function table where pdfium-render looks for it (see scripts/build-core.sh).
import { parseCoreError, type AnnotData, type DocInfo, type Rect, type Request, type Response, type ReadyMessage } from './protocol';

declare const self: DedicatedWorkerGlobalScope & { __PDFIUM_CONFIG__: Record<string, unknown> };

interface RenderedPage {
  width: number;
  height: number;
  take_rgba(): Uint8Array;
  free(): void;
}
interface PdfDoc {
  page_count(): number;
  page_sizes(): Float32Array;
  encrypted(): boolean;
  render(index: number, scale: number): RenderedPage;
  save(): Uint8Array;
  search(query: string, caseSensitive: boolean, limit: number): unknown;
  outline(): unknown;
  annot_list(page: number): unknown;
  annot_list_all(): unknown;
  annot_create(page: number, data: unknown, id: string | undefined, image: Uint8Array | undefined, w: number, h: number): string;
  annot_update(id: string, data: unknown, image: Uint8Array | undefined, w: number, h: number): void;
  annot_delete(id: string): void;
  annot_restore(id: string): void;
  annot_move(id: string, rect: Float32Array): void;
  annot_set_contents(id: string, text: string): void;
  purge_hidden(): string[];
  text_rects_between(page: number, fx: number, fy: number, tx: number, ty: number): Float32Array;
  free(): void;
}

/** Splits the image off so pixel bytes cross into Rust as one copy, not via serde. */
function splitImage(data: AnnotData): [Omit<AnnotData, 'image'>, Uint8Array | undefined, number, number] {
  const { image, ...rest } = data;
  return [rest, image?.rgba, image?.width ?? 0, image?.height ?? 0];
}

function rects(flat: Float32Array): Rect[] {
  const out: Rect[] = [];
  for (let i = 0; i + 3 < flat.length; i += 4) out.push([flat[i], flat[i + 1], flat[i + 2], flat[i + 3]]);
  return out;
}
interface CoreModule {
  default(opts: { module_or_path: string }): Promise<unknown>;
  initialize_pdfium_render(pdfium: unknown, rust: unknown, debug: boolean): boolean;
  PdfDoc: { open(bytes: Uint8Array, password?: string): PdfDoc };
}

// The client passes the absolute URL of the engine asset folder as the worker name.
const base = self.name;
const BOOT_TIMEOUT_MS = 60_000;
let core: CoreModule;
const docs = new Map<number, PdfDoc>();
let nextDocId = 1;

async function boot(): Promise<void> {
  const pdfiumReady = new Promise<void>((resolve, reject) => {
    self.__PDFIUM_CONFIG__ = {
      locateFile: (p: string) => base + p,
      onRuntimeInitialized: () => resolve(),
      // e.g. pdfium.wasm failed to compile
      onAbort: (what: unknown) => reject(new Error(`PDFium failed to start: ${what}`)),
    };
    // Emscripten's streaming fetch has no rejection handler: a failed download surfaces only
    // as an unhandled rejection. A timeout backs that up.
    self.addEventListener('unhandledrejection', (e) => reject(new Error(`PDFium failed to start: ${e.reason}`)), { once: true });
    setTimeout(() => reject(new Error('PDFium failed to start: timed out')), BOOT_TIMEOUT_MS);
  });
  const pdfiumEsm = await import(/* @vite-ignore */ base + 'pdfium.mjs');
  const pdfiumModule: unknown = pdfiumEsm.default;
  await pdfiumReady;
  pdfiumEsm.attachWasmExports();
  core = (await import(/* @vite-ignore */ base + 'pdf_core.js')) as CoreModule;
  const rust = await core.default({ module_or_path: base + 'pdf_core_bg.wasm' });
  if (!core.initialize_pdfium_render(pdfiumModule, rust, false)) {
    throw new Error('initialize_pdfium_render failed');
  }
}

function requireDoc(id: number): PdfDoc {
  const d = docs.get(id);
  if (!d) throw new Error('invalid: document is not open');
  return d;
}

/** Returns [value, transferables]. */
async function handle(req: Request): Promise<[unknown, Transferable[]]> {
  switch (req.op) {
    case 'open': {
      // Documents live until the client closes them, so an open that the UI abandoned
      // (cancelled, or overtaken by a newer open) can never replace the document in use.
      const doc = core.PdfDoc.open(new Uint8Array(req.bytes), req.password);
      const docId = nextDocId++;
      docs.set(docId, doc);
      const flat = doc.page_sizes();
      const pageSizes: [number, number][] = [];
      for (let i = 0; i < flat.length; i += 2) pageSizes.push([flat[i], flat[i + 1]]);
      const info: DocInfo = { docId, pageCount: doc.page_count(), pageSizes, encrypted: doc.encrypted() };
      return [info, []];
    }
    case 'close': {
      docs.get(req.docId)?.free();
      docs.delete(req.docId);
      return [null, []];
    }
    case 'render': {
      const r = requireDoc(req.docId).render(req.index, req.scale);
      const { width, height } = r;
      const rgba = r.take_rgba();
      r.free();
      const bitmap = await createImageBitmap(new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength), width, height));
      return [bitmap, [bitmap]];
    }
    case 'search':
      return [requireDoc(req.docId).search(req.query, req.caseSensitive, req.limit), []];
    case 'outline':
      return [requireDoc(req.docId).outline(), []];
    case 'save': {
      const doc = requireDoc(req.docId);
      const purged = doc.purge_hidden();
      const bytes = doc.save();
      return [{ bytes, purged }, [bytes.buffer]];
    }
    case 'annotList':
      return [requireDoc(req.docId).annot_list(req.page), []];
    case 'annotListAll':
      return [requireDoc(req.docId).annot_list_all(), []];
    case 'annotCreate': {
      const [data, img, w, h] = splitImage(req.data);
      return [requireDoc(req.docId).annot_create(req.page, data, req.annotId, img, w, h), []];
    }
    case 'annotUpdate': {
      const [data, img, w, h] = splitImage(req.data);
      requireDoc(req.docId).annot_update(req.annotId, data, img, w, h);
      return [null, []];
    }
    case 'annotDelete':
      requireDoc(req.docId).annot_delete(req.annotId);
      return [null, []];
    case 'annotRestore':
      requireDoc(req.docId).annot_restore(req.annotId);
      return [null, []];
    case 'annotMove':
      requireDoc(req.docId).annot_move(req.annotId, new Float32Array(req.rect));
      return [null, []];
    case 'annotSetContents':
      requireDoc(req.docId).annot_set_contents(req.annotId, req.text);
      return [null, []];
    case 'textRectsBetween': {
      const [f, t] = [req.from, req.to];
      return [rects(requireDoc(req.docId).text_rects_between(req.page, f[0], f[1], t[0], t[1])), []];
    }
  }
}

const ready = boot().then(
  () => self.postMessage({ ready: true } satisfies ReadyMessage),
  (e) => self.postMessage({ ready: false, error: String(e) } satisfies ReadyMessage),
);

self.onmessage = async (ev: MessageEvent<Request>) => {
  await ready;
  const req = ev.data;
  try {
    const [value, transfer] = await handle(req);
    self.postMessage({ id: req.id, ok: true, value } satisfies Response, transfer);
  } catch (e) {
    // A WebAssembly trap or Emscripten abort leaves PDFium's state unusable.
    const fatal = e instanceof WebAssembly.RuntimeError || /\bAborted\(|unreachable/.test(String(e));
    self.postMessage({ id: req.id, ok: false, error: parseCoreError(e), fatal } satisfies Response);
  }
};
