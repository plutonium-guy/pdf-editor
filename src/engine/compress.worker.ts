/// <reference lib="webworker" />
// Short-lived worker for Compress…: re-encodes a PDF's images (see edit/compress-images.ts)
// off the main thread, so big scans can't freeze the page.
import { compressImages, type ImageCompression } from '../edit/compress-images';

declare const self: DedicatedWorkerGlobalScope;

export type CompressRequest = { bytes: ArrayBuffer; level: ImageCompression };
export type CompressMessage =
  | { type: 'progress'; done: number; total: number }
  | { type: 'done'; bytes: ArrayBuffer; changed: number }
  | { type: 'error'; error: string };

self.onmessage = async (e: MessageEvent<CompressRequest>) => {
  const post = (m: CompressMessage, transfer: Transferable[] = []) => self.postMessage(m, transfer);
  try {
    const lib = await import('pdf-lib');
    const r = await compressImages(lib, new Uint8Array(e.data.bytes), e.data.level, (done, total) => post({ type: 'progress', done, total }));
    const out = r.bytes.slice().buffer;
    post({ type: 'done', bytes: out, changed: r.changed }, [out]);
  } catch (err) {
    post({ type: 'error', error: err instanceof Error ? err.message : String(err) });
  }
};
