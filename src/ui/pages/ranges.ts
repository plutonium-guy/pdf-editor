/** Split input: "1-3, 4, 5-end" → one 0-based page group per comma-separated part. */
export function parseRanges(text: string, pageCount: number): number[][] | { error: string } {
  const parts = text.split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { error: 'Enter page ranges, e.g. 1-3, 4' };
  const page = (s: string) => (s.toLowerCase() === 'end' ? pageCount : /^\d+$/.test(s) ? Number(s) : NaN);
  const groups: number[][] = [];
  for (const part of parts) {
    const m = /^(\w+)\s*(?:-\s*(\w+))?$/.exec(part);
    const a = m ? page(m[1]) : NaN;
    const b = m ? (m[2] === undefined ? a : page(m[2])) : NaN;
    if (Number.isNaN(a) || Number.isNaN(b)) return { error: `Can’t read “${part}”` };
    for (const n of [a, b]) {
      if (n < 1 || n > pageCount) return { error: `Page ${n} doesn’t exist (this PDF has ${pageCount} pages)` };
    }
    if (b < a) return { error: `Range ${part.replace(/\s+/g, '')} is backwards` };
    groups.push(Array.from({ length: b - a + 1 }, (_, k) => a - 1 + k));
  }
  return groups;
}

/** Consecutive groups of `n` pages (the last may be shorter). */
export function everyN(pageCount: number, n: number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < pageCount; i += n) out.push(Array.from({ length: Math.min(n, pageCount - i) }, (_, k) => i + k));
  return out;
}

/** "pages 2-3" / "page 4" style label for a group (1-based, consecutive runs). */
export function rangeLabel(pages: number[]): string {
  const runs: string[] = [];
  let i = 0;
  while (i < pages.length) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    runs.push(i === j ? `${pages[i] + 1}` : `${pages[i] + 1}-${pages[j] + 1}`);
    i = j + 1;
  }
  return `${pages.length === 1 ? 'page' : 'pages'} ${runs.join(', ')}`;
}
