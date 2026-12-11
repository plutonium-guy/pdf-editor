/** Runs qpdf (compress / protect / unlock / repair) in its own short-lived worker. */
export async function runQpdf(args: string[], input: Uint8Array): Promise<Uint8Array> {
  const worker = new Worker(new URL('../engine/qpdf.worker.ts', import.meta.url), { type: 'module' });
  try {
    const copy = input.slice().buffer;
    return await new Promise<Uint8Array>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<{ ok: boolean; bytes?: Uint8Array; error?: string }>) =>
        e.data.ok ? resolve(e.data.bytes!) : reject(new Error(e.data.error ?? 'qpdf failed'));
      worker.onerror = (e) => reject(new Error(e.message || 'qpdf failed to start'));
      worker.postMessage({ args, input: copy }, [copy]);
    });
  } finally {
    worker.terminate();
  }
}
