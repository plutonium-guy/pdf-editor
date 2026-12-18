import type { ImageCompression } from './compress-images';
import type { CompressMessage } from '../engine/compress.worker';

/** Runs the image pass of Compress… in its own short-lived worker. */
export async function runCompressImages(
  bytes: Uint8Array,
  level: ImageCompression,
  onProgress: (done: number, total: number) => void,
): Promise<{ bytes: Uint8Array; changed: number }> {
  const worker = new Worker(new URL('../engine/compress.worker.ts', import.meta.url), { type: 'module' });
  try {
    const copy = bytes.slice().buffer;
    return await new Promise((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<CompressMessage>) => {
        const m = e.data;
        if (m.type === 'progress') onProgress(m.done, m.total);
        else if (m.type === 'done') resolve({ bytes: new Uint8Array(m.bytes), changed: m.changed });
        else reject(new Error(m.error));
      };
      worker.onerror = (e) => reject(new Error(e.message || 'compress worker failed to start'));
      worker.postMessage({ bytes: copy, level }, [copy]);
    });
  } finally {
    worker.terminate();
  }
}
