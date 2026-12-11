/** Main-thread handle to the engine worker. All PDF work happens in the worker. */
import type { AnnotKind, OcrWord, PageImage, StampStyle, FieldCandidate, ImageObjInfo, LinkInfo, LinkTarget, ReplaceResult, TextEdit, TextObjInfo, AnnotData, AnnotInfo, DocInfo, EngineError, FieldInfo, OutlineItem, PageSizes, Point, Rect, Request, Response, ReadyMessage, SaveResult, SearchResult } from './protocol';

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void };
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;
type DocRequest = Extract<DistributiveOmit<Request, 'id'>, { docId: number }>;

/** Most matches a search returns; the UI shows "N+" beyond this. */
export const SEARCH_LIMIT = 1000;

const crashed = (): EngineError => ({ code: 'engine_crashed', message: 'The PDF engine stopped unexpectedly.' });

export class Engine {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private active = 0;
  private dead = false;
  private crashListeners: (() => void)[] = [];

  private constructor(private worker: Worker) {
    worker.addEventListener('message', (ev: MessageEvent<Response | ReadyMessage>) => {
      const m = ev.data;
      if ('ready' in m) return;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve(m.value);
      else if (m.fatal) {
        p.reject(crashed());
        this.crash();
      } else p.reject(m.error);
    });
    worker.addEventListener('error', () => this.crash());
  }

  /** Starts the worker and resolves once PDFium and pdf-core are bound. */
  static create(): Promise<Engine> {
    const base = new URL(import.meta.env.BASE_URL + __ENGINE_DIR__, location.href).href;
    const worker = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module', name: base });
    return new Promise((resolve, reject) => {
      const onReady = (ev: MessageEvent<Response | ReadyMessage>) => {
        if (!('ready' in ev.data)) return;
        worker.removeEventListener('message', onReady);
        if (ev.data.ready) resolve(new Engine(worker));
        else {
          worker.terminate();
          reject(new Error(ev.data.error));
        }
      };
      worker.addEventListener('message', onReady);
      worker.addEventListener('error', (e) => reject(new Error(e.message || 'worker failed to start')));
    });
  }

  /** Wraps an already-ready worker (tests). */
  static fromWorker(worker: Worker): Engine {
    return new Engine(worker);
  }

  /** Called once if the worker dies; every pending and later call rejects with `engine_crashed`. */
  onCrash(cb: () => void): void {
    this.crashListeners.push(cb);
  }

  get crashed(): boolean {
    return this.dead;
  }

  private crash(): void {
    if (this.dead) return;
    this.dead = true;
    for (const p of this.pending.values()) p.reject(crashed());
    this.pending.clear();
    this.worker.terminate();
    this.crashListeners.forEach((l) => l());
  }

  private call<T>(req: DistributiveOmit<Request, 'id'>, transfer: Transferable[] = []): Promise<T> {
    if (this.dead) return Promise.reject(crashed());
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...req, id }, transfer);
    });
  }

  /** Calls on the active document. */
  private doc<T>(req: DistributiveOmit<DocRequest, 'docId'>, transfer: Transferable[] = []): Promise<T> {
    return this.call<T>({ ...req, docId: this.active } as DistributiveOmit<Request, 'id'>, transfer);
  }

  /** Opens a document without making it active. Rejects with EngineError (see protocol.ts). */
  open(bytes: ArrayBuffer, password?: string): Promise<DocInfo> {
    return this.call<DocInfo>({ op: 'open', bytes, password }, [bytes]);
  }

  /** Makes `docId` the document that render/search/outline/save act on. */
  activate(docId: number): void {
    this.active = docId;
  }

  get activeDoc(): number {
    return this.active;
  }

  close(docId: number): Promise<void> {
    if (this.active === docId) this.active = 0;
    return this.call<void>({ op: 'close', docId });
  }

  /** scale 1.0 = 72 DPI. `contentOnly` leaves out annotations and form fields. */
  render(index: number, scale: number, contentOnly = false): Promise<ImageBitmap> {
    return this.doc<ImageBitmap>({ op: 'render', index, scale, contentOnly });
  }

  search(query: string, caseSensitive = false, limit = SEARCH_LIMIT): Promise<SearchResult> {
    return this.doc<SearchResult>({ op: 'search', query, caseSensitive, limit });
  }

  outline(): Promise<OutlineItem[]> {
    return this.doc<OutlineItem[]>({ op: 'outline' });
  }

  /** Removes deleted foreign annotations for good, then serializes. `flatten` turns form
   * fields and annotations into page content in the output (the open document keeps them). */
  save(opts: { flatten?: boolean } = {}): Promise<SaveResult> {
    return this.doc<SaveResult>({ op: 'save', flatten: opts.flatten });
  }

  annotList(page: number): Promise<AnnotInfo[]> {
    return this.doc<AnnotInfo[]>({ op: 'annotList', page });
  }

  /** Every visible annotation in the document, in page order. */
  annotListAll(): Promise<AnnotInfo[]> {
    return this.doc<AnnotInfo[]>({ op: 'annotListAll' });
  }

  /** `id` reuses a previous id (undo of a delete). Resolves with the annotation's id. */
  annotCreate(page: number, data: AnnotData, id?: string): Promise<string> {
    return this.doc<string>({ op: 'annotCreate', page, data, annotId: id });
  }

  /** Own annotations only; rejects with `invalid` for foreign ones. */
  annotUpdate(id: string, data: AnnotData): Promise<void> {
    return this.doc<void>({ op: 'annotUpdate', annotId: id, data });
  }

  annotDelete(id: string): Promise<void> {
    return this.doc<void>({ op: 'annotDelete', annotId: id });
  }

  /** Un-deletes a foreign annotation (not yet purged by a save). */
  annotRestore(id: string): Promise<void> {
    return this.doc<void>({ op: 'annotRestore', annotId: id });
  }

  annotMove(id: string, rect: Rect): Promise<void> {
    return this.doc<void>({ op: 'annotMove', annotId: id, rect });
  }

  annotSetContents(id: string, text: string): Promise<void> {
    return this.doc<void>({ op: 'annotSetContents', annotId: id, text });
  }

  /** One rect per text line between two display points on `page`. */
  textRectsBetween(page: number, from: Point, to: Point): Promise<Rect[]> {
    return this.doc<Rect[]>({ op: 'textRectsBetween', page, from, to });
  }

  formFields(page: number): Promise<FieldInfo[]> {
    return this.doc<FieldInfo[]>({ op: 'formFields', page });
  }

  formSetText(id: string, value: string): Promise<void> {
    return this.doc<void>({ op: 'formSetText', fieldId: id, value });
  }

  /** Checkbox state, or (on = true) select a radio button. */
  formSetChecked(id: string, on: boolean): Promise<void> {
    return this.doc<void>({ op: 'formSetChecked', fieldId: id, on });
  }

  /** Combo / list: `value` must be one of the field's options. */
  formSetChoice(id: string, value: string): Promise<void> {
    return this.doc<void>({ op: 'formSetChoice', fieldId: id, value });
  }

  /** Replaces a page with an image of itself with `rects` burned in black (irreversible
   * once saved): no text, vectors or annotations survive on that page. */
  redactRasterize(page: number, rects: Rect[]): Promise<void> {
    return this.doc<void>({ op: 'redactRasterize', page, rects });
  }

  textObjects(page: number): Promise<TextObjInfo[]> {
    return this.doc<TextObjInfo[]>({ op: 'textObjects', page });
  }

  /** The topmost editable text object under a display point, or null. */
  textObjectAt(page: number, at: Point): Promise<TextObjInfo | null> {
    return this.doc<TextObjInfo | null>({ op: 'textObjectAt', page, at });
  }

  /** Edits existing text, or leaves the page untouched and rejects: `missing_glyphs` (the
   * message lists the characters) or `layout_changed` (message = how many other lines would
   * reflow; retry with `allowReflow`). Undo with a snapshot taken before. */
  textEdit(page: number, index: number, edit: TextEdit): Promise<void> {
    return this.doc<void>({ op: 'textEdit', page, index, edit });
  }

  /** Replaces inside text objects: everywhere, on `page`, or in the object under `at`. */
  replaceText(query: string, replacement: string, caseSensitive: boolean, page?: number, at?: Point): Promise<ReplaceResult> {
    return this.doc<ReplaceResult>({ op: 'replaceText', query, replacement, caseSensitive, page, at });
  }

  /** The topmost image in the page content under a display point, or null. */
  imageObjectAt(page: number, at: Point): Promise<ImageObjInfo | null> {
    return this.doc<ImageObjInfo | null>({ op: 'imageObjectAt', page, at });
  }

  /** Removes an image from the page content (undo: snapshot restore). */
  imageDelete(page: number, index: number): Promise<void> {
    return this.doc<void>({ op: 'imageDelete', page, index });
  }

  links(page: number): Promise<LinkInfo[]> {
    return this.doc<LinkInfo[]>({ op: 'links', page });
  }

  /** URI targets only for now (page targets reject `invalid`). Resolves with the link id. */
  linkCreate(page: number, rect: Rect, target: LinkTarget): Promise<string> {
    return this.doc<string>({ op: 'linkCreate', page, rect, target });
  }

  linkUpdate(id: string, target: LinkTarget): Promise<void> {
    return this.doc<void>({ op: 'linkUpdate', linkId: id, target });
  }

  /** Hidden until the next save removes it; `linkRestore` brings it back. */
  linkDelete(id: string): Promise<void> {
    return this.doc<void>({ op: 'linkDelete', linkId: id });
  }

  linkRestore(id: string): Promise<void> {
    return this.doc<void>({ op: 'linkRestore', linkId: id });
  }

  /** Adds recognised words to a page as invisible, searchable text. */
  addTextLayer(page: number, words: OcrWord[]): Promise<void> {
    return this.doc<void>({ op: 'addTextLayer', page, words });
  }

  /** A page's text, in reading order as PDFium extracts it. */
  pageText(page: number): Promise<string> {
    return this.doc<string>({ op: 'pageText', page });
  }

  /** Images drawn in a page's content. */
  pageImages(page: number): Promise<PageImage[]> {
    return this.doc<PageImage[]>({ op: 'pageImages', page });
  }

  /** Recolours page content in greyscale, or (rasterize) replaces pages by greyscale images.
   * Resolves with the pages left in colour because recolouring would have moved their text. */
  grayscale(pages: number[], rasterize: boolean): Promise<number[]> {
    return this.doc<number[]>({ op: 'grayscale', pages, rasterize });
  }

  /** Crops by display margins [top, right, bottom, left]. */
  cropPages(pages: number[], margins: [number, number, number, number]): Promise<PageSizes> {
    return this.doc<PageSizes>({ op: 'cropPages', pages, margins });
  }

  flipPages(pages: number[], horizontal: boolean): Promise<PageSizes> {
    return this.doc<PageSizes>({ op: 'flipPages', pages, horizontal });
  }

  /** New displayed size; content scaled and centred to fit. */
  resizePages(pages: number[], size: [number, number]): Promise<PageSizes> {
    return this.doc<PageSizes>({ op: 'resizePages', pages, size });
  }

  /** A new PDF with cols × rows pages per sheet. */
  nUp(cols: number, rows: number, sheet: [number, number]): Promise<Uint8Array> {
    return this.doc<Uint8Array>({ op: 'nUp', cols, rows, sheet });
  }

  splitInHalf(pages: number[]): Promise<PageSizes> {
    return this.doc<PageSizes>({ op: 'splitInHalf', pages });
  }

  /** Empty `kinds` = every kind. Resolves with how many were removed. */
  removeAnnotations(kinds: AnnotKind[]): Promise<number> {
    return this.doc<number>({ op: 'removeAnnotations', kinds });
  }

  /** Adds text to pages as page content (watermark, header/footer, page numbers, Bates). */
  stampText(items: { page: number; text: string }[], style: StampStyle): Promise<void> {
    return this.doc<void>({ op: 'stampText', items, style });
  }

  /** Proposed form fields on a print-and-fill page (underscores, empty boxes, squares). */
  detectFields(page: number): Promise<FieldCandidate[]> {
    return this.doc<FieldCandidate[]>({ op: 'detectFields', page });
  }

  /** The document's current bytes, unpurged (for an external object editor). */
  exportBytes(): Promise<Uint8Array> {
    return this.doc<Uint8Array>({ op: 'exportBytes' });
  }

  /** Replaces the document with an edited copy (annotation ids kept when each page's
   * annotation order is). */
  replaceBytes(bytes: ArrayBuffer, reset: number[] = []): Promise<{ hasForm: boolean; pageSizes: PageSizes }> {
    return this.doc({ op: 'replaceBytes', bytes, reset }, [bytes]);
  }

  /** Swaps in bytes that open with `password` (protect / unlock / repair). */
  replaceBytesWithPassword(bytes: ArrayBuffer, password?: string): Promise<PageSizes> {
    return this.doc<PageSizes>({ op: 'replaceBytesWithPassword', bytes, password }, [bytes]);
  }

  /** Display rect → PDF user space [x, y, w, h] (bottom-left origin). */
  displayToPdf(page: number, rect: Rect): Promise<Rect> {
    return this.doc<Rect>({ op: 'displayToPdf', page, rect });
  }

  /** Registers a bundled TrueType font (`"Family|style"`) with the active document. */
  fontLoad(key: string, bytes: ArrayBuffer): Promise<void> {
    return this.doc<void>({ op: 'fontLoad', key, bytes }, [bytes]);
  }

  pageSizes(): Promise<PageSizes> {
    return this.doc<PageSizes>({ op: 'pageSizes' });
  }

  /** Structural ops resolve with the new page sizes. Deleting every page rejects (`invalid`). */
  deletePages(pages: number[]): Promise<PageSizes> {
    return this.doc<PageSizes>({ op: 'deletePages', pages });
  }

  /** Quarter turns clockwise (negative = counter-clockwise). */
  rotatePages(pages: number[], turns: number): Promise<PageSizes> {
    return this.doc<PageSizes>({ op: 'rotatePages', pages, turns });
  }

  insertBlank(at: number, size: [number, number]): Promise<PageSizes> {
    return this.doc<PageSizes>({ op: 'insertBlank', at, size });
  }

  /** `order` lists every current page index once, in the new order. */
  movePages(order: number[]): Promise<PageSizes> {
    return this.doc<PageSizes>({ op: 'movePages', order });
  }

  /** Inserts another PDF's pages at `at`. Rejects like `open` (password_required, corrupt, too_large…). */
  importPages(bytes: ArrayBuffer, at: number, password?: string): Promise<{ added: number; pageSizes: PageSizes }> {
    return this.doc({ op: 'importPages', bytes, password, at }, [bytes]);
  }

  /** A new PDF of the given pages, in that order. */
  extractPages(pages: number[]): Promise<Uint8Array> {
    return this.doc<Uint8Array>({ op: 'extractPages', pages });
  }

  /** Saves the document state for a later `restore`; the worker keeps the last 20 per document. */
  snapshot(): Promise<number> {
    return this.doc<number>({ op: 'snapshot' });
  }

  /** Returns to a snapshot (annotation ids stay valid); rejects `invalid` if it expired. */
  restore(snapId: number): Promise<PageSizes> {
    return this.doc<PageSizes>({ op: 'restore', snapId });
  }

  dropSnapshot(snapId: number): Promise<void> {
    return this.doc<void>({ op: 'dropSnapshot', snapId });
  }
}
