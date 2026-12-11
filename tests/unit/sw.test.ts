import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs build script
import { precacheList } from '../../scripts/sw-precache.mjs';
import { activate, install, respond, CACHE_PREFIX } from '../../src/sw/core';

/** In-memory CacheStorage stand-in. */
function fakeCaches() {
  const store = new Map<string, Map<string, Response>>();
  const open = async (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    const c = store.get(name)!;
    return {
      put: async (req: Request | string, res: Response) => void c.set(typeof req === 'string' ? req : req.url, res),
      match: async (req: Request | string) => c.get(typeof req === 'string' ? req : req.url)?.clone(),
      addAll: async () => {},
    } as unknown as Cache;
  };
  return {
    store,
    api: {
      open,
      keys: async () => [...store.keys()],
      delete: async (n: string) => store.delete(n),
      match: async (req: Request | string) => {
        for (const c of store.values()) {
          const r = c.get(typeof req === 'string' ? req : req.url);
          if (r) return r.clone();
        }
        return undefined;
      },
    } as unknown as CacheStorage,
  };
}

const BASE = 'https://example.test/app/';

describe('precache list', () => {
  it('precache list includes engine assets and excludes source maps', () => {
    const list = precacheList([
      'index.html', 'sw.js', 'manifest.webmanifest', 'assets/index-abc.js', 'assets/index-abc.js.map', 'assets/index-x.css',
      'engine/pdfium.wasm', 'engine/pdf_core_bg.wasm', 'engine/pdf_core.js', 'engine/pdfium.mjs', 'icons/icon-192.png', '.DS_Store',
    ]);
    expect(list).toContain('./');
    expect(list).toContain('index.html');
    expect(list).toContain('engine/pdfium.wasm');
    expect(list).toContain('engine/pdf_core_bg.wasm');
    expect(list).toContain('assets/index-abc.js');
    expect(list).toContain('icons/icon-192.png');
    expect(list.some((f: string) => f.endsWith('.map'))).toBe(false);
    expect(list).not.toContain('sw.js');
    expect(list).not.toContain('.DS_Store');
  });
});

describe('service worker', () => {
  it('install precaches every listed URL fresh from the network', async () => {
    const c = fakeCaches();
    const fetched: string[] = [];
    const fetchFn = async (r: Request) => {
      fetched.push(`${r.url} ${r.cache}`);
      return new Response('x');
    };
    await install(c.api, `${CACHE_PREFIX}v2`, ['./', 'engine/pdfium.wasm'], BASE, fetchFn);
    expect(fetched).toEqual([`${BASE} reload`, `${BASE}engine/pdfium.wasm reload`]);
    expect(c.store.get(`${CACHE_PREFIX}v2`)!.size).toBe(2);
  });

  it('sw activates new cache and deletes old', async () => {
    const c = fakeCaches();
    for (const n of [`${CACHE_PREFIX}v1`, `${CACHE_PREFIX}v2`, 'someone-else']) await c.api.open(n);
    await activate(c.api, `${CACHE_PREFIX}v2`);
    expect([...c.store.keys()].sort()).toEqual([`${CACHE_PREFIX}v2`, 'someone-else']);
  });

  it('navigations go to the network first and fall back to the cached shell offline', async () => {
    const c = fakeCaches();
    const cache = await c.api.open(`${CACHE_PREFIX}v1`);
    await cache.put(`${BASE}index.html`, new Response('cached shell'));
    const nav = { method: 'GET', url: BASE, mode: 'navigate' } as Request;
    const online = await respond(nav, c.api, `${CACHE_PREFIX}v1`, BASE, async () => new Response('fresh'));
    expect(await online!.text()).toBe('fresh');
    const offline = await respond(nav, c.api, `${CACHE_PREFIX}v1`, BASE, async () => {
      throw new TypeError('offline');
    });
    expect(await offline!.text()).toBe('cached shell');
  });

  it('precached assets come from the cache; anything else is not handled or cached', async () => {
    const c = fakeCaches();
    const cache = await c.api.open(`${CACHE_PREFIX}v1`);
    await cache.put(`${BASE}engine/pdfium.wasm`, new Response('wasm'));
    const hit = await respond(new Request(`${BASE}engine/pdfium.wasm`), c.api, `${CACHE_PREFIX}v1`, BASE, async () => new Response('net'));
    expect(await hit!.text()).toBe('wasm');
    expect(await respond(new Request(`${BASE}other.pdf`), c.api, `${CACHE_PREFIX}v1`, BASE, async () => new Response('net'))).toBeNull();
    expect(await respond(new Request('https://elsewhere.test/x.js'), c.api, `${CACHE_PREFIX}v1`, BASE, async () => new Response('net'))).toBeNull();
    expect(await respond(new Request(`${BASE}engine/pdfium.wasm`, { method: 'POST', body: 'x' }), c.api, `${CACHE_PREFIX}v1`, BASE, async () => new Response('net'))).toBeNull();
    expect(c.store.get(`${CACHE_PREFIX}v1`)!.size).toBe(1);
  });

  it('fonts are cached at runtime, documents never', async () => {
    const c = fakeCaches();
    let n = 0;
    const net = async () => {
      n++;
      return new Response('font');
    };
    const font = () => new Request(`${BASE}fonts/Lato-regular.ttf`);
    expect(await (await respond(font(), c.api, `${CACHE_PREFIX}v1`, BASE, net))!.text()).toBe('font');
    expect(await (await respond(font(), c.api, `${CACHE_PREFIX}v1`, BASE, net))!.text()).toBe('font');
    expect(n).toBe(1);
    expect(await respond(new Request(`${BASE}x.pdf`), c.api, `${CACHE_PREFIX}v1`, BASE, net)).toBeNull();
    expect([...c.store.get(`${CACHE_PREFIX}v1`)!.keys()]).toEqual([`${BASE}fonts/Lato-regular.ttf`]);
  });

  it('OCR files are cached at runtime, never precached', async () => {
    expect(precacheList(['index.html', 'ocr/worker.min.js', 'ocr/tesseract-core-simd-lstm.wasm', 'ocr/tesseract-core-simd-lstm.js'])).toEqual(['./', 'index.html']);
    const c = fakeCaches();
    let n = 0;
    const net = async () => {
      n++;
      return new Response('ocr');
    };
    const req = () => new Request(`${BASE}ocr/eng.traineddata.gz`);
    await respond(req(), c.api, `${CACHE_PREFIX}v1`, BASE, net);
    await respond(req(), c.api, `${CACHE_PREFIX}v1`, BASE, net);
    expect(n).toBe(1);
  });
});
