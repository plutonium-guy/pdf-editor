/// <reference lib="webworker" />
/** Runs one qpdf command on a PDF in memory (a fresh worker per call; loaded only when used). */
import createModule from '@neslinesli93/qpdf-wasm';
import wasmUrl from '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url';

declare const self: DedicatedWorkerGlobalScope;

interface Job {
  args: string[];
  input: ArrayBuffer;
}

self.onmessage = async (e: MessageEvent<Job>) => {
  const errors: string[] = [];
  try {
    const qpdf = await createModule({
      locateFile: () => wasmUrl,
      noInitialRun: true,
      print: () => {},
      printErr: (s: string) => errors.push(s),
    } as never);
    const fs = (qpdf as unknown as { FS: { writeFile(p: string, d: Uint8Array): void; readFile(p: string): Uint8Array } }).FS;
    fs.writeFile('/in.pdf', new Uint8Array(e.data.input));
    let code = 0;
    try {
      code = (qpdf as unknown as { callMain(a: string[]): number }).callMain([...e.data.args, '/in.pdf', '/out.pdf']);
    } catch (x) {
      code = (x as { status?: number }).status ?? 2;
    }
    // 0 = success, 3 = success with warnings (e.g. a repaired file)
    if (code !== 0 && code !== 3) throw new Error(errors.join(' ').trim() || `qpdf exited with ${code}`);
    const out = fs.readFile('/out.pdf');
    self.postMessage({ ok: true, bytes: out, warnings: errors }, [out.buffer]);
  } catch (x) {
    self.postMessage({ ok: false, error: (x as Error).message ?? String(x) });
  }
};
