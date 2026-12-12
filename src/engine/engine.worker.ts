/// <reference lib="webworker" />
// Module worker: loads PDFium (Emscripten, wrapped as ES module by build-core.sh) and
// pdf-core (wasm-bindgen ES module), then binds them together. attachWasmExports() publishes
// the function table where pdfium-render looks for it (see scripts/build-core.sh).
import { SnapshotStore } from './snapshot-store';
import { parseCoreError, type AnnotData, type DocInfo, type PageImage, type PageSizes, type Rect, type Request, type Response, type ReadyMessage } from './protocol';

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
  has_form(): boolean;
  render(index: number, scale: number, contentOnly: boolean): RenderedPage;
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
  save_flattened(): Uint8Array;
  font_load(key: string, bytes: Uint8Array): void;
  export_bytes(): Uint8Array;
  detect_fields(page: number): unknown;
  stamp_text(items: unknown, style: unknown): void;
  page_images(page: number): PageImage[];
  page_text(page: number): string;
  add_text_layer(page: number, words: unknown): void;
  grayscale(pages: Uint32Array, rasterize: boolean): Uint32Array;
  crop_pages(pages: Uint32Array, margins: Float32Array): void;
  flip_pages(pages: Uint32Array, horizontal: boolean): void;
  resize_pages(pages: Uint32Array, w: number, h: number): void;
  n_up(cols: number, rows: number, w: number, h: number): Uint8Array;
  split_pages_in_half(pages: Uint32Array): void;
  remove_annotations(kinds: unknown): number;
  replace_bytes(bytes: Uint8Array, reset: Uint32Array): boolean;
  display_to_pdf(page: number, rect: Float32Array): Float32Array;
  replace_bytes_with_password(bytes: Uint8Array, password: string | undefined): void;
  text_objects(page: number): unknown;
  text_object_at(page: number, x: number, y: number): unknown;
  text_edit(page: number, index: number, edit: unknown): void;
  links(page: number): unknown;
  image_object_at(page: number, x: number, y: number): unknown;
  image_delete(page: number, index: number): void;
  link_create(page: number, rect: Float32Array, target: unknown): string;
  link_update(id: string, target: unknown): void;
  link_delete(id: string): void;
  link_restore(id: string): void;
  replace_text(query: string, replacement: string, caseSensitive: boolean, page: number | undefined, at: Float32Array | undefined): unknown;
  redact_rasterize(page: number, rects: Float32Array): void;
  form_fields(page: number): unknown;
  form_set_text(id: string, value: string): void;
  form_set_checked(id: string, on: boolean): void;
  form_set_choice(id: string, value: string): void;
  delete_pages(pages: Uint32Array): void;
  rotate_pages(pages: Uint32Array, turns: number): void;
  insert_blank(at: number, w: number, h: number): void;
  move_pages(order: Uint32Array): void;
  import_pages(bytes: Uint8Array, password: string | undefined, at: number): number;
  extract_pages(pages: Uint32Array): Uint8Array;
  snapshot(id: number): Uint8Array;
  restore(id: number, bytes: Uint8Array): void;
  drop_snapshot(id: number): void;
  free(): void;
}

/** Splits the image off so pixel bytes cross into Rust as one copy, not via serde. */
function splitImage(data: AnnotData): [Omit<AnnotData, 'image'>, Uint8Array | undefined, number, number] {
  const { image, ...rest } = data;
  // A JPEG goes across as the file itself; Rust tells it apart by its length and marker.
  return [rest, image?.jpeg ?? image?.rgba, image?.width ?? 0, image?.height ?? 0];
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

/** Undo snapshots' bytes per document; the WASM side keeps their id maps. */
const SNAPSHOT_LIMITS = { count: 20, bytes: 1024 * 1024 * 1024 };
const snapshots = new Map<number, SnapshotStore>();
let nextSnapId = 1;

function sizesOf(doc: PdfDoc): PageSizes {
  const flat = doc.page_sizes();
  const out: PageSizes = [];
  for (let i = 0; i < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
  return out;
}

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
      const pageSizes = sizesOf(doc);
      const info: DocInfo = { docId, pageCount: doc.page_count(), pageSizes, encrypted: doc.encrypted(), hasForm: doc.has_form() };
      return [info, []];
    }
    case 'close': {
      docs.get(req.docId)?.free();
      docs.delete(req.docId);
      snapshots.delete(req.docId);
      return [null, []];
    }
    case 'render': {
      const r = requireDoc(req.docId).render(req.index, req.scale, !!req.contentOnly);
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
      const bytes = req.flatten ? doc.save_flattened() : doc.save();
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
    case 'formFields':
      return [requireDoc(req.docId).form_fields(req.page), []];
    case 'formSetText':
      requireDoc(req.docId).form_set_text(req.fieldId, req.value);
      return [null, []];
    case 'formSetChecked':
      requireDoc(req.docId).form_set_checked(req.fieldId, req.on);
      return [null, []];
    case 'formSetChoice':
      requireDoc(req.docId).form_set_choice(req.fieldId, req.value);
      return [null, []];
    case 'redactRasterize':
      requireDoc(req.docId).redact_rasterize(req.page, new Float32Array(req.rects.flat()));
      return [null, []];
    case 'textObjects':
      return [requireDoc(req.docId).text_objects(req.page), []];
    case 'textObjectAt':
      return [requireDoc(req.docId).text_object_at(req.page, req.at[0], req.at[1]) ?? null, []];
    case 'textEdit':
      return [requireDoc(req.docId).text_edit(req.page, req.index, req.edit), []];
    case 'replaceText':
      return [requireDoc(req.docId).replace_text(req.query, req.replacement, req.caseSensitive, req.page, req.at ? new Float32Array(req.at) : undefined), []];
    case 'imageObjectAt':
      return [requireDoc(req.docId).image_object_at(req.page, req.at[0], req.at[1]) ?? null, []];
    case 'imageDelete':
      requireDoc(req.docId).image_delete(req.page, req.index);
      return [null, []];
    case 'links':
      return [requireDoc(req.docId).links(req.page), []];
    case 'linkCreate':
      return [requireDoc(req.docId).link_create(req.page, new Float32Array(req.rect), req.target), []];
    case 'linkUpdate':
      requireDoc(req.docId).link_update(req.linkId, req.target);
      return [null, []];
    case 'linkDelete':
      requireDoc(req.docId).link_delete(req.linkId);
      return [null, []];
    case 'linkRestore':
      requireDoc(req.docId).link_restore(req.linkId);
      return [null, []];
    case 'addTextLayer':
      requireDoc(req.docId).add_text_layer(req.page, req.words);
      return [null, []];
    case 'pageText':
      return [requireDoc(req.docId).page_text(req.page), []];
    case 'pageImages': {
      const imgs = requireDoc(req.docId).page_images(req.page);
      return [imgs, imgs.map((i) => i.bytes.buffer as ArrayBuffer)];
    }
    case 'grayscale':
      return [Array.from(requireDoc(req.docId).grayscale(new Uint32Array(req.pages), req.rasterize)), []];
    case 'cropPages':
      requireDoc(req.docId).crop_pages(new Uint32Array(req.pages), new Float32Array(req.margins));
      return [sizesOf(requireDoc(req.docId)), []];
    case 'flipPages':
      requireDoc(req.docId).flip_pages(new Uint32Array(req.pages), req.horizontal);
      return [sizesOf(requireDoc(req.docId)), []];
    case 'resizePages':
      requireDoc(req.docId).resize_pages(new Uint32Array(req.pages), req.size[0], req.size[1]);
      return [sizesOf(requireDoc(req.docId)), []];
    case 'nUp': {
      const bytes = requireDoc(req.docId).n_up(req.cols, req.rows, req.sheet[0], req.sheet[1]);
      return [bytes, [bytes.buffer]];
    }
    case 'splitInHalf':
      requireDoc(req.docId).split_pages_in_half(new Uint32Array(req.pages));
      return [sizesOf(requireDoc(req.docId)), []];
    case 'removeAnnotations':
      return [requireDoc(req.docId).remove_annotations(req.kinds), []];
    case 'stampText':
      requireDoc(req.docId).stamp_text(req.items, req.style);
      return [null, []];
    case 'detectFields':
      return [requireDoc(req.docId).detect_fields(req.page), []];
    case 'exportBytes': {
      const bytes = requireDoc(req.docId).export_bytes();
      return [bytes, [bytes.buffer]];
    }
    case 'replaceBytes': {
      const doc = requireDoc(req.docId);
      const hasForm = doc.replace_bytes(new Uint8Array(req.bytes), new Uint32Array(req.reset));
      return [{ hasForm, pageSizes: sizesOf(doc) }, []];
    }
    case 'replaceBytesWithPassword': {
      const doc = requireDoc(req.docId);
      doc.replace_bytes_with_password(new Uint8Array(req.bytes), req.password);
      return [sizesOf(doc), []];
    }
    case 'displayToPdf':
      return [[...requireDoc(req.docId).display_to_pdf(req.page, new Float32Array(req.rect))], []];
    case 'fontLoad':
      requireDoc(req.docId).font_load(req.key, new Uint8Array(req.bytes));
      return [null, []];
    case 'pageSizes':
      return [sizesOf(requireDoc(req.docId)), []];
    case 'deletePages': {
      const doc = requireDoc(req.docId);
      doc.delete_pages(new Uint32Array(req.pages));
      return [sizesOf(doc), []];
    }
    case 'rotatePages': {
      const doc = requireDoc(req.docId);
      doc.rotate_pages(new Uint32Array(req.pages), req.turns);
      return [sizesOf(doc), []];
    }
    case 'insertBlank': {
      const doc = requireDoc(req.docId);
      doc.insert_blank(req.at, req.size[0], req.size[1]);
      return [sizesOf(doc), []];
    }
    case 'movePages': {
      const doc = requireDoc(req.docId);
      doc.move_pages(new Uint32Array(req.order));
      return [sizesOf(doc), []];
    }
    case 'importPages': {
      const doc = requireDoc(req.docId);
      const added = doc.import_pages(new Uint8Array(req.bytes), req.password, req.at);
      return [{ added, pageSizes: sizesOf(doc) }, []];
    }
    case 'extractPages': {
      const bytes = requireDoc(req.docId).extract_pages(new Uint32Array(req.pages));
      return [bytes, [bytes.buffer]];
    }
    case 'snapshot': {
      const doc = requireDoc(req.docId);
      const snapId = nextSnapId++;
      const bytes = doc.snapshot(snapId);
      let store = snapshots.get(req.docId);
      if (!store) snapshots.set(req.docId, (store = new SnapshotStore(SNAPSHOT_LIMITS)));
      for (const old of store.add(snapId, bytes)) doc.drop_snapshot(old);
      return [snapId, []];
    }
    case 'restore': {
      const doc = requireDoc(req.docId);
      const bytes = snapshots.get(req.docId)?.get(req.snapId);
      if (!bytes) throw new Error('invalid: snapshot expired');
      doc.restore(req.snapId, bytes);
      return [sizesOf(doc), []];
    }
    case 'dropSnapshot': {
      snapshots.get(req.docId)?.delete(req.snapId);
      docs.get(req.docId)?.drop_snapshot(req.snapId);
      return [null, []];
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
