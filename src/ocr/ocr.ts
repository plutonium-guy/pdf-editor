/** English OCR with tesseract.js, self-hosted under ocr/ and loaded on first use. */
import type { Worker as TessWorker } from 'tesseract.js';

export interface OcrBox {
  text: string;
  /** Pixels in the recognised image: [x, y, w, h]. */
  box: [number, number, number, number];
  confidence: number;
}

/** Words below this confidence (0–100) are dropped as noise. */
export const MIN_CONFIDENCE = 30;

// The smallest module using a SIMD instruction (as in wasm-feature-detect).
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

let worker: Promise<TessWorker> | null = null;

function start(): Promise<TessWorker> {
  const dir = new URL(`${import.meta.env.BASE_URL}ocr/`, location.href).href;
  const core = WebAssembly.validate(SIMD_PROBE) ? 'tesseract-core-simd-lstm.js' : 'tesseract-core-lstm.js';
  return import('tesseract.js').then(({ createWorker, OEM }) =>
    createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: dir + 'worker.min.js',
      corePath: dir + core,
      langPath: dir.replace(/\/$/, ''),
      gzip: true,
      workerBlobURL: false, // same-origin worker script: no blob: needed
      cacheMethod: 'none', // the service worker caches ocr/ files instead
    }),
  );
}

/** Recognises words in `image` (a PNG/JPEG blob). */
export async function recognize(image: Blob): Promise<OcrBox[]> {
  worker ??= start();
  let w: TessWorker;
  try {
    w = await worker;
  } catch (e) {
    worker = null;
    throw e;
  }
  const { data } = await w.recognize(image, {}, { blocks: true, text: false });
  const out: OcrBox[] = [];
  for (const b of data.blocks ?? [])
    for (const p of b.paragraphs)
      for (const l of p.lines)
        for (const word of l.words) {
          const text = word.text.trim();
          if (!text || word.confidence < MIN_CONFIDENCE) continue;
          const { x0, y0, x1, y1 } = word.bbox;
          out.push({ text, box: [x0, y0, x1 - x0, y1 - y0], confidence: word.confidence });
        }
  return out;
}

/** Stops OCR at once (a cancelled run); the next `recognize` starts a fresh worker. */
export function stopOcr(): void {
  const w = worker;
  worker = null;
  void w?.then((x) => x.terminate()).catch(() => undefined);
}
