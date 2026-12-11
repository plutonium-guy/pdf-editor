import { describe, expect, it } from 'vitest';
import { FontLibrary } from '../../src/edit/fonts';

const MANIFEST = [
  { family: 'Lato', category: 'sans', files: { regular: 'Lato-regular.ttf', bold: 'Lato-bold.ttf' } },
  { family: 'Allura', category: 'script', files: { regular: 'Allura-regular.ttf' } },
];

function setup() {
  const fetched: string[] = [];
  const fetchFn = async (url: string) => {
    fetched.push(url);
    if (url.endsWith('fonts.json')) return new Response(JSON.stringify(MANIFEST));
    return new Response(new Uint8Array([1, 2, 3, 4]));
  };
  const loads: string[] = [];
  const make = () => {
    const e = { activeDoc: 1, fontLoad: async (key: string) => void loads.push(`${e.activeDoc} ${key}`) };
    return e;
  };
  const shared = make();
  /** The same engine instance, with document `docId` active. */
  const engine = (docId: number) => {
    shared.activeDoc = docId;
    return shared;
  };
  const lib = new FontLibrary('/app/fonts/', fetchFn as typeof fetch);
  return { lib, fetched, loads, engine, make };
}

describe('FontLibrary', () => {
  it('lists families from the manifest', async () => {
    const { lib } = setup();
    expect((await lib.families()).map((f) => f.family)).toEqual(['Lato', 'Allura']);
  });

  it('FontLibrary fetches once and loads per document', async () => {
    const { lib, fetched, loads, engine } = setup();
    await lib.ensure(engine(1) as never, 'Lato', true, false);
    await lib.ensure(engine(1) as never, 'Lato', true, false);
    await lib.ensure(engine(2) as never, 'Lato', true, false);
    expect(fetched.filter((u) => u.endsWith('.ttf'))).toEqual(['/app/fonts/Lato-bold.ttf']);
    expect(loads).toEqual(['1 Lato|bold', '2 Lato|bold']);
  });

  it('a missing style falls back to the regular file under the requested key', async () => {
    const { lib, fetched, loads, engine } = setup();
    await lib.ensure(engine(1) as never, 'Allura', true, true);
    expect(fetched.at(-1)).toBe('/app/fonts/Allura-regular.ttf');
    expect(loads).toEqual(['1 Allura|bolditalic']);
  });

  it('unknown families resolve false and load nothing', async () => {
    const { lib, loads, engine } = setup();
    expect(await lib.ensure(engine(1) as never, 'Nope', false, false)).toBe(false);
    expect(loads).toEqual([]);
  });

  it('a restarted engine (same document ids) gets its fonts loaded again', async () => {
    const { lib, loads, engine, make } = setup();
    await lib.ensure(engine(1) as never, 'Lato', false, false);
    await lib.ensure(make() as never, 'Lato', false, false);
    expect(loads).toEqual(['1 Lato|regular', '1 Lato|regular']);
  });
});
