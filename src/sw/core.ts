/**
 * Service worker logic (kept free of `self` so it can be unit-tested). Precaches the app
 * shell and engine; navigations are network-first with the cached shell as offline fallback;
 * precached files are cache-first; nothing else is ever cached (no document data).
 */
export const CACHE_PREFIX = 'pdf-editor-';

type FetchFn = (r: Request) => Promise<Response>;

export async function install(caches: CacheStorage, cacheName: string, urls: string[], base: string, fetchFn: FetchFn): Promise<void> {
  const cache = await caches.open(cacheName);
  await Promise.all(
    urls.map(async (u) => {
      const req = new Request(new URL(u, base).href, { cache: 'reload' });
      const res = await fetchFn(req);
      if (!res.ok) throw new Error(`precache ${u}: HTTP ${res.status}`);
      await cache.put(req, res);
    }),
  );
}

/** Deletes this app's older caches (a new deploy took over). */
export async function activate(caches: CacheStorage, cacheName: string): Promise<void> {
  for (const k of await caches.keys()) {
    if (k.startsWith(CACHE_PREFIX) && k !== cacheName) await caches.delete(k);
  }
}

/** The response for `req`, or null to let the browser handle it normally. */
export async function respond(req: Request, caches: CacheStorage, cacheName: string, base: string, fetchFn: FetchFn): Promise<Response | null> {
  if (req.method !== 'GET' || !req.url.startsWith(base)) return null;
  const cache = await caches.open(cacheName);
  if (req.mode === 'navigate') {
    try {
      return await fetchFn(req);
    } catch {
      return (await cache.match(new URL('index.html', base).href)) ?? (await cache.match(base)) ?? Response.error();
    }
  }
  const hit = await cache.match(req.url.split('#')[0]);
  return hit ?? null;
}
