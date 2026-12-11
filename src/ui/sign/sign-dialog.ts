/** "Add signature" dialog: draw, type or upload; optionally saved in this browser. */
import { prepareSignatureImage, saveSignature, toDataUrl, type SavedSignature } from './signatures';
import type { ImageData as RgbaImage } from '../../engine/protocol';

const PAD_W = 600;
const PAD_H = 200;
export const CURSIVE = '"Segoe Script", "Brush Script MT", "Snell Roundhand", cursive';
/** Shown until the bundled handwriting fonts load (and if they can't). */
const FALLBACK: { label: string; css: string }[] = [
  { label: 'Script', css: `italic 64px ${CURSIVE}` },
  { label: 'Bold script', css: `italic 700 60px ${CURSIVE}` },
  { label: 'Hand', css: `56px ${CURSIVE}` },
];

/** Bundled handwriting fonts: [family, url]. Set by main.ts from the font library. */
let scriptFonts: () => Promise<[string, string][]> = async () => [];
const loadedFaces = new Map<string, Promise<boolean>>();

export function setSignatureFonts(fn: () => Promise<[string, string][]>): void {
  scriptFonts = fn;
}

/** Loads a handwriting font into the page (once). */
function loadFace(family: string, url: string): Promise<boolean> {
  let p = loadedFaces.get(family);
  if (!p) {
    p = new FontFace(family, `url("${url}")`)
      .load()
      .then((f) => {
        document.fonts.add(f);
        return true;
      })
      .catch(() => false);
    loadedFaces.set(family, p);
  }
  return p;
}
const INKS: [string, string][] = [
  ['Black ink', '#17181c'],
  ['Blue ink', '#1f3fb3'],
];

export interface SignResult {
  signature: SavedSignature;
  image: RgbaImage;
}

type Tab = 'draw' | 'type' | 'upload';

let seq = 0;

/** Resolves with the new signature (already saved if "Save signature" was on), or null. */
export function openSignDialog(opts: { title?: string; startTab?: Tab; placeholder?: string } = {}): Promise<SignResult | null> {
  const uid = `sign-${++seq}`;
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog sign-dialog';
  dlg.setAttribute('aria-labelledby', `${uid}-title`);
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h2 id="${uid}-title"></h2>
      <div class="seg" role="tablist" aria-label="Signature type">
        <button type="button" role="tab" data-tab="draw">Draw</button>
        <button type="button" role="tab" data-tab="type">Type</button>
        <button type="button" role="tab" data-tab="upload">Upload</button>
      </div>
      <div class="sign-pane" data-pane="draw">
        <canvas class="sign-pad" width="${PAD_W}" height="${PAD_H}" aria-label="Signature pad" role="img"></canvas>
        <div class="sign-row">
          <div class="sign-inks" role="group" aria-label="Ink color"></div>
          <button type="button" class="btn" data-action="clear">Clear</button>
        </div>
      </div>
      <div class="sign-pane" data-pane="type" hidden>
        <input class="text-input" type="text" aria-label="Your name" autocomplete="name" maxlength="60">
        <div class="sign-fonts" role="radiogroup" aria-label="Style"></div>
      </div>
      <div class="sign-pane" data-pane="upload" hidden>
        <label class="btn sign-upload">Choose image…<input type="file" accept="image/png,image/jpeg" aria-label="Signature image" hidden></label>
        <canvas class="sign-preview" width="${PAD_W}" height="${PAD_H}" aria-label="Uploaded signature" role="img"></canvas>
        <p class="muted small">White backgrounds become transparent.</p>
      </div>
      <p class="form-error" role="alert" hidden></p>
      <label class="props-check"><input type="checkbox" checked aria-label="Save signature"> Save signature in this browser</label>
      <div class="dialog-actions">
        <button type="button" class="btn" data-action="cancel">Cancel</button>
        <button type="submit" class="btn primary" data-action="place" disabled>Place</button>
      </div>
    </form>`;
  dlg.querySelector('h2')!.textContent = opts.title ?? 'Add signature';
  const $ = <T extends Element>(sel: string) => dlg.querySelector<T>(sel)!;
  const place = $<HTMLButtonElement>('[data-action=place]');
  const pad = $<HTMLCanvasElement>('.sign-pad');
  const pg = pad.getContext('2d')!;
  const nameInput = $<HTMLInputElement>('[aria-label="Your name"]');
  if (opts.placeholder) nameInput.placeholder = opts.placeholder;
  const preview = $<HTMLCanvasElement>('.sign-preview');
  const save = $<HTMLInputElement>('[aria-label="Save signature"]');

  let tab: Tab = opts.startTab ?? 'draw';
  let ink = INKS[0][1];
  let FONTS = [...FALLBACK];
  let font = FONTS[0];
  let drawn = false;
  let uploaded: ImageBitmap | null = null;

  const canPlace = () => (tab === 'draw' ? drawn : tab === 'type' ? nameInput.value.trim() !== '' : !!uploaded);
  const sync = () => {
    for (const b of dlg.querySelectorAll<HTMLElement>('[role=tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    for (const p of dlg.querySelectorAll<HTMLElement>('.sign-pane')) p.hidden = p.dataset.pane !== tab;
    place.disabled = !canPlace();
  };
  for (const b of dlg.querySelectorAll<HTMLElement>('[role=tab]')) {
    b.addEventListener('click', () => {
      tab = b.dataset.tab as Tab;
      sync();
      if (tab === 'type') nameInput.focus();
    });
  }

  // --- draw ---
  for (const [label, color] of INKS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.style.setProperty('--c', color);
    b.setAttribute('aria-label', label);
    b.title = label;
    b.addEventListener('click', () => {
      ink = color;
      for (const x of dlg.querySelectorAll('.sign-inks .swatch')) x.setAttribute('aria-pressed', String(x === b));
    });
    b.setAttribute('aria-pressed', String(color === ink));
    $('.sign-inks').append(b);
  }
  let last: [number, number] | null = null;
  const padPoint = (e: PointerEvent): [number, number] => {
    const r = pad.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * PAD_W, ((e.clientY - r.top) / r.height) * PAD_H];
  };
  pad.addEventListener('pointerdown', (e) => {
    pad.setPointerCapture(e.pointerId);
    last = padPoint(e);
  });
  pad.addEventListener('pointermove', (e) => {
    if (!last) return;
    const p = padPoint(e);
    pg.strokeStyle = ink;
    pg.lineWidth = 3.5;
    pg.lineCap = pg.lineJoin = 'round';
    pg.beginPath();
    // Smooth with a quadratic through the midpoint of consecutive samples.
    const mid: [number, number] = [(last[0] + p[0]) / 2, (last[1] + p[1]) / 2];
    pg.moveTo(last[0], last[1]);
    pg.quadraticCurveTo(last[0], last[1], mid[0], mid[1]);
    pg.lineTo(p[0], p[1]);
    pg.stroke();
    last = p;
    drawn = true;
    sync();
  });
  const stop = () => (last = null);
  pad.addEventListener('pointerup', stop);
  pad.addEventListener('pointercancel', stop);
  $('[data-action=clear]').addEventListener('click', () => {
    pg.clearRect(0, 0, PAD_W, PAD_H);
    drawn = false;
    sync();
  });

  // --- type ---
  const fontsEl = $('.sign-fonts');
  const renderTyped = (target: HTMLCanvasElement, f = font) => {
    const g = target.getContext('2d')!;
    g.clearRect(0, 0, target.width, target.height);
    g.font = f.css;
    g.fillStyle = ink;
    g.textBaseline = 'middle';
    g.fillText(nameInput.value.trim(), 16, target.height / 2, target.width - 32);
  };
  const buildFonts = () => {
    fontsEl.replaceChildren();
    for (const f of FONTS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sign-font';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-label', f.label);
      b.title = f.label;
      const c = document.createElement('canvas');
      [c.width, c.height] = [PAD_W, 90];
      b.append(c);
      b.addEventListener('click', () => {
        font = f;
        for (const x of fontsEl.children) x.setAttribute('aria-checked', String(x === b));
      });
      b.setAttribute('aria-checked', String(f === font));
      fontsEl.append(b);
    }
  };
  buildFonts();
  // Swap in the bundled handwriting fonts as they arrive (same look on every device).
  void scriptFonts().then(async (list) => {
    const ok = await Promise.all(list.map(async ([family, url]) => ((await loadFace(family, url)) ? family : null)));
    const fams = ok.filter((f): f is string => !!f);
    if (!fams.length || !dlg.isConnected) return;
    FONTS = fams.map((family) => ({ label: family, css: `64px "${family}", ${CURSIVE}` }));
    font = FONTS[0];
    buildFonts();
    refreshFonts();
  });
  const refreshFonts = () => FONTS.forEach((f, i) => fontsEl.children[i] && renderTyped(fontsEl.children[i].querySelector('canvas')!, { ...f, css: f.css.replace(/\d+px/, '44px') }));
  nameInput.addEventListener('input', () => {
    refreshFonts();
    sync();
  });

  // --- upload ---
  $<HTMLInputElement>('input[type=file]').addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      // Kept as a bitmap: prepareSignatureImage draws it straight into a ≤ 1200 px canvas,
      // so a huge photo never gets a full-resolution canvas copy.
      uploaded?.close();
      const bmp = await createImageBitmap(file);
      uploaded = bmp;
      const g = preview.getContext('2d')!;
      g.clearRect(0, 0, PAD_W, PAD_H);
      const k = Math.min(PAD_W / bmp.width, PAD_H / bmp.height);
      g.drawImage(bmp, 0, 0, bmp.width * k, bmp.height * k);
    } catch {
      uploaded = null;
    }
    sync();
  });

  async function result(): Promise<SignResult | null> {
    let image: RgbaImage | null;
    let kind: SavedSignature['kind'];
    if (tab === 'draw') {
      image = await prepareSignatureImage(pad, PAD_W, PAD_H);
      kind = 'drawn';
    } else if (tab === 'type') {
      const c = document.createElement('canvas');
      [c.width, c.height] = [1200, 240];
      renderTyped(c, { ...font, css: font.css.replace(/\d+px/, '150px') });
      image = await prepareSignatureImage(c, c.width, c.height);
      kind = 'typed';
    } else {
      image = uploaded ? await prepareSignatureImage(uploaded, uploaded.width, uploaded.height, { whiten: true }) : null;
      kind = 'image';
    }
    if (!image) return null;
    const signature: SavedSignature = {
      id: `sig-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      kind,
      dataUrl: await toDataUrl(image),
      width: image.width,
      height: image.height,
      createdAt: Date.now(),
    };
    if (save.checked) saveSignature(signature);
    return { signature, image };
  }

  document.body.append(dlg);
  sync();
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: SignResult | null) => {
      if (settled) return;
      settled = true;
      uploaded?.close();
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    $('[data-action=cancel]').addEventListener('click', () => done(null));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });
    const error = $<HTMLElement>('.form-error');
    $('form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!canPlace()) return;
      place.disabled = true;
      const r = await result();
      if (r) return done(r);
      error.textContent = 'Nothing to place — the signature is empty (white backgrounds are removed).';
      error.hidden = false;
      sync();
    });
    dlg.showModal();
    if (tab === 'type') nameInput.focus();
    else dlg.querySelector<HTMLElement>(`[data-tab=${tab}]`)!.focus();
  });
}
