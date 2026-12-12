/** Messages between the main thread (Engine client) and the engine worker. */

export type CoreErrorCode =
  | 'too_large'
  | 'password_required'
  | 'wrong_password'
  | 'corrupt'
  | 'page_out_of_range'
  | 'invalid'
  | 'pdfium'
  | 'missing_glyphs'
  | 'layout_changed'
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
  /** Has an interactive form (AcroForm). */
  hasForm: boolean;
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

export type Rect = [number, number, number, number];
export type Point = [number, number];

export type AnnotKind =
  | 'highlight' | 'underline' | 'strikeout' | 'ink' | 'rect' | 'ellipse' | 'line' | 'arrow'
  | 'note' | 'text' | 'stamp' | 'image' | 'other';

/** RGBA8 pixels, row-major; or, with `jpeg`, a JPEG file embedded as it is (`rgba` empty). */
export interface ImageData {
  width: number;
  height: number;
  rgba: Uint8Array;
  jpeg?: Uint8Array;
}

/** Everything needed to (re)build an annotation this editor creates. Geometry in display points. */
export interface AnnotData {
  kind: AnnotKind;
  /** rect / ellipse / note / text / stamp / image bounds */
  rect: Rect | null;
  /** highlight / underline / strikeout line boxes */
  rects: Rect[];
  /** ink strokes; line / arrow = one 2-point path */
  paths: Point[][];
  /** "#rrggbb" */
  color: string;
  /** 0–1 */
  opacity: number;
  width: number;
  fill: string | null;
  text: string | null;
  fontSize: number | null;
  /** Bundled font family for text / stamps (loaded with `fontLoad`); Helvetica otherwise. */
  fontFamily?: string | null;
  bold?: boolean;
  italic?: boolean;
  /** Quarter turns clockwise applied by page rotations since it was drawn (engine-managed). */
  rotation?: number;
  /** Never returned by annotList (kept engine-side). */
  image?: ImageData;
}

export interface AnnotInfo {
  id: string;
  page: number;
  kind: AnnotKind;
  rect: Rect;
  /** Created in this session (restylable); foreign ones can only move, be deleted, or get comments. */
  own: boolean;
  data: AnnotData | null;
  contents: string | null;
  author: string | null;
}

export interface SaveResult {
  bytes: Uint8Array;
  /** Ids of deleted foreign annotations that the save physically removed. */
  purged: string[];
}

export type FieldKind = 'text' | 'checkbox' | 'radio' | 'combo' | 'list' | 'button' | 'signature' | 'other';

/** One form field widget (radio groups: one per button, sharing `name`). */
export interface FieldInfo {
  /** The widget's annotation id. */
  id: string;
  page: number;
  kind: FieldKind;
  name: string;
  rect: Rect;
  value: string | null;
  checked: boolean;
  options: string[];
  multiline: boolean;
  readOnly: boolean;
}

export type PageSizes = [number, number][];

/** A text object already in the PDF (display space). */
export interface TextObjInfo {
  index: number;
  rect: Rect;
  text: string;
  font: string;
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
  editable: boolean;
  /** Bundled family closest to `font`. */
  closest: string;
}

export interface TextEdit {
  text: string;
  size?: number;
  color?: string;
  fontFamily?: string;
  bold?: boolean;
  italic?: boolean;
  /** Accept that other lines on the page reflow (the engine can't keep their spacing). */
  allowReflow?: boolean;
}

export interface ReplaceResult {
  replaced: number;
  /** Left alone: no font could show the replacement. */
  missing: number;
  /** Left alone: editing them would have reflowed other lines. */
  skipped: number;
}

export interface ImageObjInfo {
  index: number;
  rect: Rect;
}

export interface FieldCandidate {
  kind: 'text' | 'checkbox';
  rect: Rect;
}

/** A recognised word and its box in display space [x, y, w, h]. */
export interface OcrWord {
  text: string;
  rect: [number, number, number, number];
}

/** An image found in page content: its JPEG file, or decoded RGBA pixels. */
export type PageImage = { kind: 'jpeg'; bytes: Uint8Array } | { kind: 'rgba'; width: number; height: number; bytes: Uint8Array };

export type StampPosition = 'center' | 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';

export interface StampStyle {
  position: StampPosition;
  size: number;
  color: string;
  opacity: number;
  /** Degrees counter-clockwise as displayed. */
  rotation: number;
  margin: number;
  fontFamily: string | null;
  bold: boolean;
}

export type LinkTarget = { kind: 'uri'; value: string } | { kind: 'page'; value: number } | { kind: 'other'; value: string };

export interface LinkInfo {
  id: string;
  page: number;
  rect: Rect;
  target: LinkTarget;
}



export type Request =
  | { id: number; op: 'open'; bytes: ArrayBuffer; password?: string }
  | { id: number; op: 'close'; docId: number }
  | { id: number; op: 'render'; docId: number; index: number; scale: number; contentOnly?: boolean }
  | { id: number; op: 'search'; docId: number; query: string; caseSensitive: boolean; limit: number }
  | { id: number; op: 'outline'; docId: number }
  | { id: number; op: 'save'; docId: number; flatten?: boolean }
  | { id: number; op: 'annotList'; docId: number; page: number }
  | { id: number; op: 'annotListAll'; docId: number }
  | { id: number; op: 'annotCreate'; docId: number; page: number; data: AnnotData; annotId?: string }
  | { id: number; op: 'annotUpdate'; docId: number; annotId: string; data: AnnotData }
  | { id: number; op: 'annotDelete'; docId: number; annotId: string }
  | { id: number; op: 'annotRestore'; docId: number; annotId: string }
  | { id: number; op: 'annotMove'; docId: number; annotId: string; rect: Rect }
  | { id: number; op: 'annotSetContents'; docId: number; annotId: string; text: string }
  | { id: number; op: 'textRectsBetween'; docId: number; page: number; from: Point; to: Point }
  | { id: number; op: 'formFields'; docId: number; page: number }
  | { id: number; op: 'formSetText'; docId: number; fieldId: string; value: string }
  | { id: number; op: 'formSetChecked'; docId: number; fieldId: string; on: boolean }
  | { id: number; op: 'formSetChoice'; docId: number; fieldId: string; value: string }
  | { id: number; op: 'pageSizes'; docId: number }
  | { id: number; op: 'exportBytes'; docId: number }
  | { id: number; op: 'detectFields'; docId: number; page: number }
  | { id: number; op: 'addTextLayer'; docId: number; page: number; words: OcrWord[] }
  | { id: number; op: 'pageText'; docId: number; page: number }
  | { id: number; op: 'pageImages'; docId: number; page: number }
  | { id: number; op: 'grayscale'; docId: number; pages: number[]; rasterize: boolean }
  | { id: number; op: 'cropPages'; docId: number; pages: number[]; margins: [number, number, number, number] }
  | { id: number; op: 'flipPages'; docId: number; pages: number[]; horizontal: boolean }
  | { id: number; op: 'resizePages'; docId: number; pages: number[]; size: [number, number] }
  | { id: number; op: 'nUp'; docId: number; cols: number; rows: number; sheet: [number, number] }
  | { id: number; op: 'splitInHalf'; docId: number; pages: number[] }
  | { id: number; op: 'removeAnnotations'; docId: number; kinds: AnnotKind[] }
  | { id: number; op: 'stampText'; docId: number; items: { page: number; text: string }[]; style: StampStyle }
  | { id: number; op: 'replaceBytes'; docId: number; bytes: ArrayBuffer; reset: number[] }
  | { id: number; op: 'displayToPdf'; docId: number; page: number; rect: Rect }
  | { id: number; op: 'replaceBytesWithPassword'; docId: number; bytes: ArrayBuffer; password?: string }
  | { id: number; op: 'textObjects'; docId: number; page: number }
  | { id: number; op: 'textObjectAt'; docId: number; page: number; at: Point }
  | { id: number; op: 'textEdit'; docId: number; page: number; index: number; edit: TextEdit }
  | { id: number; op: 'links'; docId: number; page: number }
  | { id: number; op: 'imageObjectAt'; docId: number; page: number; at: Point }
  | { id: number; op: 'imageDelete'; docId: number; page: number; index: number }
  | { id: number; op: 'linkCreate'; docId: number; page: number; rect: Rect; target: LinkTarget }
  | { id: number; op: 'linkUpdate'; docId: number; linkId: string; target: LinkTarget }
  | { id: number; op: 'linkDelete'; docId: number; linkId: string }
  | { id: number; op: 'linkRestore'; docId: number; linkId: string }
  | { id: number; op: 'replaceText'; docId: number; query: string; replacement: string; caseSensitive: boolean; page?: number; at?: Point }
  | { id: number; op: 'fontLoad'; docId: number; key: string; bytes: ArrayBuffer }
  | { id: number; op: 'redactRasterize'; docId: number; page: number; rects: Rect[] }
  | { id: number; op: 'deletePages'; docId: number; pages: number[] }
  | { id: number; op: 'rotatePages'; docId: number; pages: number[]; turns: number }
  | { id: number; op: 'insertBlank'; docId: number; at: number; size: [number, number] }
  | { id: number; op: 'movePages'; docId: number; order: number[] }
  | { id: number; op: 'importPages'; docId: number; bytes: ArrayBuffer; password?: string; at: number }
  | { id: number; op: 'extractPages'; docId: number; pages: number[] }
  | { id: number; op: 'snapshot'; docId: number }
  | { id: number; op: 'restore'; docId: number; snapId: number }
  | { id: number; op: 'dropSnapshot'; docId: number; snapId: number };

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
