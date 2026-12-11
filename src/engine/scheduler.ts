/**
 * Queues page renders so fast scrolling/zooming never paints a stale bitmap and never piles up
 * work. A newer request for the same page supersedes the older one; cancelled or superseded
 * results resolve `null` and their bitmaps are closed to free memory.
 */

type RenderFn = (index: number, scale: number) => Promise<ImageBitmap>;

interface Job {
  index: number;
  scale: number;
  priority: number;
  cancelled: boolean;
  resolve: (b: ImageBitmap | null) => void;
}

export class RenderScheduler {
  private queue: Job[] = [];
  private inFlight = new Set<Job>();
  private latest = new Map<number, Job>();
  private readonly concurrency: number;

  constructor(private render: RenderFn, opts: { concurrency?: number } = {}) {
    this.concurrency = opts.concurrency ?? 1;
  }

  /** Lower `priority` runs first. Resolves null if cancelled, superseded or failed. */
  request(index: number, scale: number, priority: number): Promise<ImageBitmap | null> {
    const prev = this.latest.get(index);
    if (prev) this.cancel(prev);
    return new Promise((resolve) => {
      const job: Job = { index, scale, priority, cancelled: false, resolve };
      this.latest.set(index, job);
      this.queue.push(job);
      this.pump();
    });
  }

  /** Cancels every queued or in-flight job whose page is not in `keep`. */
  cancelAllExcept(keep: Set<number>): void {
    for (const job of [...this.queue, ...this.inFlight]) {
      if (!keep.has(job.index)) this.cancel(job);
    }
  }

  private cancel(job: Job): void {
    if (job.cancelled) return;
    job.cancelled = true;
    if (this.latest.get(job.index) === job) this.latest.delete(job.index);
    const q = this.queue.indexOf(job);
    if (q >= 0) {
      this.queue.splice(q, 1);
      job.resolve(null);
    }
    // In-flight jobs resolve null when their render settles (see run()).
  }

  private pump(): void {
    while (this.inFlight.size < this.concurrency && this.queue.length > 0) {
      let best = 0;
      for (let i = 1; i < this.queue.length; i++) {
        if (this.queue[i].priority < this.queue[best].priority) best = i;
      }
      const [job] = this.queue.splice(best, 1);
      this.run(job);
    }
  }

  private async run(job: Job): Promise<void> {
    this.inFlight.add(job);
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await this.render(job.index, job.scale);
    } catch {
      bitmap = null;
    }
    this.inFlight.delete(job);
    if (job.cancelled) {
      bitmap?.close();
      job.resolve(null);
    } else {
      if (this.latest.get(job.index) === job) this.latest.delete(job.index);
      job.resolve(bitmap);
    }
    this.pump();
  }
}
