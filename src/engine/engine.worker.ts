/// <reference lib="webworker" />
// Module worker: loads PDFium (Emscripten, wrapped as ES module by build-core.sh) and
// pdf-core (wasm-bindgen ES module), then binds them together. attachWasmExports() publishes
// the function table where pdfium-render looks for it (see scripts/build-core.sh).
import type { Request, Response, ReadyMessage } from './protocol';

declare const self: DedicatedWorkerGlobalScope & { __PDFIUM_CONFIG__: Record<string, unknown> };

interface PdfDoc {
  page_count(): number;
  free(): void;
}
interface CoreModule {
  default(opts: { module_or_path: string }): Promise<unknown>;
  initialize_pdfium_render(pdfium: unknown, rust: unknown, debug: boolean): boolean;
  PdfDoc: { open(bytes: Uint8Array, password?: string): PdfDoc };
}

// The client passes the absolute URL of the engine asset folder as the worker name.
const base = self.name;
let core: CoreModule;
let doc: PdfDoc | null = null;

async function boot(): Promise<void> {
  const pdfiumReady = new Promise<void>((resolve) => {
    self.__PDFIUM_CONFIG__ = { locateFile: (p: string) => base + p, onRuntimeInitialized: () => resolve() };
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

function handle(req: Request): unknown {
  switch (req.op) {
    case 'open': {
      doc?.free();
      doc = null;
      doc = core.PdfDoc.open(new Uint8Array(req.bytes), req.password);
      return { pageCount: doc.page_count() };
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
  let res: Response;
  try {
    res = { id: req.id, ok: true, value: handle(req) };
  } catch (e) {
    res = { id: req.id, ok: false, error: { code: 'pdfium', message: String(e) } };
  }
  self.postMessage(res);
};
