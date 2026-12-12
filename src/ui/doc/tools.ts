/**
 * "Document tools" menu (top bar): whole-document operations — compress, protect, remove
 * password, and (later rounds) watermark, page numbers, bookmarks, metadata…
 */
import type { App } from '../app';
import { icon } from '../icons';
import { showToast } from '../toast';
import { runStructural } from '../../edit/structure';
import { baseName, downloadBytes, saveDocument } from '../save';
import { formDialog } from '../pages/page-tools';
import { exportImages, exportText } from './export';
import { zipStore } from '../pages/zip';
import { compressArgs, protectArgs, unlockArgs, type Protection } from '../../edit/qpdf-args';
import { compressImages, LEVELS } from '../../edit/compress-images';
import type { FontLibrary } from '../../edit/fonts';
import { openStampDialog, type StampMode } from './stamp-dialog';
import type { ObjectEdits, PdfLib } from '../../edit/objects';
import { writeOutline, type Bookmark } from '../../edit/outline';
import { openBookmarksDialog } from './bookmarks-dialog';
import { openPropertiesDialog, type DocProps } from './properties-dialog';
import type { PDFDict, PDFDocument } from 'pdf-lib';
import type { Viewer } from '../viewer';

export interface DocTool {
  label: string;
  /** Hidden when false. */
  when?: () => boolean;
  run: () => void | Promise<void>;
}

const qpdf = () => import('../../edit/qpdf').then((m) => m.runQpdf);

const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export class DocTools {
  private tools: DocTool[] = [];
  /** Set by main.ts once created. */
  objects: ObjectEdits | null = null;
  viewer: Viewer | null = null;
  private menu: HTMLElement | null = null;
  readonly button: HTMLButtonElement;

  constructor(
    private app: App,
    private fonts?: FontLibrary,
  ) {
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = 'btn';
    this.button.innerHTML = `${icon('file')}<span>Tools</span>`;
    this.button.setAttribute('aria-label', 'Document tools');
    this.button.setAttribute('aria-haspopup', 'menu');
    this.button.title = 'Document tools';
    this.button.disabled = true;
    this.button.addEventListener('click', () => this.toggle());
    app.saveButton.before(this.button);
    app.on('docOpened', () => (this.button.disabled = false));
    app.on('docClosed', () => (this.button.disabled = true));
    app.repair = async (bytes) => {
      const out = await (await qpdf())([], new Uint8Array(bytes));
      return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
    };

    this.add({ label: 'Compress…', run: () => this.compress() });
    this.add({ label: 'Protect with password…', when: () => !this.app.doc?.info.encrypted, run: () => this.protect() });
    this.add({ label: 'Remove password', when: () => !!this.app.doc?.info.encrypted, run: () => this.unlock() });
    this.add({ label: 'Recognize text (OCR)…', run: () => import('./ocr-dialog').then((m) => m.recognizeText(this.app)) });
    this.add({ label: 'Export as images…', run: () => exportImages(this.app) });
    this.add({ label: 'Export as text', run: () => exportText(this.app) });
    this.add({ label: 'Extract images', run: () => this.extractImages() });
    this.add({ label: 'Grayscale…', run: () => this.grayscale() });
    this.add({ label: 'Bookmarks…', run: () => this.bookmarks() });
    this.add({ label: 'Document properties…', run: () => this.properties() });
    this.add({ label: 'Watermark…', run: () => this.stamp('watermark') });
    this.add({ label: 'Header & footer…', run: () => this.stamp('header') });
    this.add({ label: 'Page numbers…', run: () => this.stamp('numbers') });
    this.add({ label: 'Bates numbering…', run: () => this.stamp('bates') });
  }

  add(tool: DocTool): void {
    this.tools.push(tool);
  }

  private toggle(): void {
    if (this.menu) return this.close();
    const menu = document.createElement('div');
    menu.className = 'menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Document tools');
    for (const t of this.tools.filter((t) => t.when?.() ?? true)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'menu-item';
      b.setAttribute('role', 'menuitem');
      b.textContent = t.label;
      b.addEventListener('click', () => {
        this.close();
        void Promise.resolve(t.run()).catch((e) => showToast(`${t.label.replace(/…$/, '')} failed: ${(e as Error).message ?? e}`, 'error'));
      });
      menu.append(b);
    }
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.close();
        this.button.focus();
      }
    });
    const r = this.button.getBoundingClientRect();
    menu.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
    menu.style.top = `${r.bottom + 4}px`;
    document.body.append(menu);
    this.menu = menu;
    (menu.firstElementChild as HTMLElement | null)?.focus();
    const outside = (e: PointerEvent) => {
      if (this.menu && !this.menu.contains(e.target as Node) && e.target !== this.button) this.close();
      else if (this.menu) window.addEventListener('pointerdown', outside, { once: true });
    };
    setTimeout(() => window.addEventListener('pointerdown', outside, { once: true }));
  }

  private close(): void {
    this.menu?.remove();
    this.menu = null;
  }

  /** Downloads every image drawn in the pages: JPEGs as they are, others as PNG. */
  private async extractImages(): Promise<void> {
    const doc = this.app.doc;
    if (!doc) return;
    const e = await this.app.getEngine();
    const base = baseName(doc.name);
    const files: { name: string; bytes: Uint8Array }[] = [];
    for (let p = 0; p < doc.info.pageCount; p++) {
      const imgs = await e.pageImages(p);
      for (const [k, img] of imgs.entries()) {
        const name = `${base} (page ${p + 1}, image ${k + 1})`;
        if (img.kind === 'jpeg') files.push({ name: `${name}.jpg`, bytes: img.bytes });
        else files.push({ name: `${name}.png`, bytes: await encodePng(img.width, img.height, img.bytes) });
      }
    }
    if (!files.length) return showToast('This PDF has no images to extract.');
    if (files.length === 1) downloadBytes(files[0].bytes, files[0].name, files[0].name.endsWith('.jpg') ? 'image/jpeg' : 'image/png');
    else downloadBytes(zipStore(files), `${base} (images).zip`, 'application/zip');
  }

  private async grayscale(): Promise<void> {
    const doc = this.app.doc;
    if (!doc) return;
    const v = await formDialog(
      'Convert to greyscale',
      `<div class="field-checks" style="flex-direction:column">
         <label><input type="radio" name="mode" value="keep" checked> Keep text and vectors (annotations keep their colours)</label>
         <label><input type="radio" name="mode" value="raster"> Convert everything to greyscale images (text is no longer selectable)</label>
       </div>`,
      'Convert',
    );
    if (!v) return;
    const pages = [...Array(doc.info.pageCount).keys()];
    const rasterize = v.mode === 'raster';
    let skipped: number[] = [];
    await runStructural(this.app, 'Convert to greyscale', async (en) => void (skipped = await en.grayscale(pages, rasterize)), rasterize ? {} : { pagesChanged: false });
    if (skipped.length) {
      const list = skipped.length > 6 ? `${skipped.length} pages` : `page${skipped.length === 1 ? '' : 's'} ${skipped.map((p) => p + 1).join(', ')}`;
      showToast(`Kept colour on ${list}: recolouring would have moved the text there. Use “Convert everything to greyscale images” for those.`);
    }
  }

  private async bookmarks(): Promise<void> {
    const doc = this.app.doc;
    if (!doc || !this.objects) return;
    const toTree = (items: { title: string; page: number | null; children: unknown[] }[]): Bookmark[] =>
      items.map((i) => ({ title: i.title, page: i.page, children: toTree(i.children as never) }));
    const tree = toTree((await (await this.app.getEngine()).outline()) as never);
    const next = await openBookmarksDialog(tree, doc.info.pageCount, this.viewer?.currentPage() ?? 0);
    if (!next) return;
    await this.objects.run('Edit bookmarks', (pdf, lib) => writeOutline(pdf, lib, next));
  }

  private async properties(): Promise<void> {
    const objects = this.objects;
    if (!objects) return;
    const lib = await objects.load();
    const pdf = await lib.PDFDocument.load(await (await this.app.getEngine()).exportBytes(), { updateMetadata: false });
    const v = await openPropertiesDialog({
      title: pdf.getTitle() ?? '',
      author: pdf.getAuthor() ?? '',
      subject: pdf.getSubject() ?? '',
      keywords: pdf.getKeywords() ?? '',
      creator: pdf.getCreator() ?? '',
      producer: pdf.getProducer() ?? '',
    });
    if (!v) return;
    await objects.run('Edit document properties', (doc, l) => setProps(doc, l, v));
  }

  /** After redaction: bookmarks and properties can still hold the removed text. */
  async offerCleanup(): Promise<void> {
    const objects = this.objects;
    if (!objects) return;
    if (this.app.doc?.info.encrypted) {
      showToast('Bookmarks and document properties weren’t checked for the redacted text because this file is password-protected. Remove the password, then check them under Document tools.');
      return;
    }
    const lib = await objects.load();
    const pdf = await lib.PDFDocument.load(await (await this.app.getEngine()).exportBytes(), { updateMetadata: false });
    const hasOutline = !!pdf.catalog.get(lib.PDFName.of('Outlines'));
    const hasProps = !!(pdf.getTitle() || pdf.getAuthor() || pdf.getSubject() || pdf.getKeywords()) || !!pdf.catalog.get(lib.PDFName.of('Metadata'));
    if (!hasOutline && !hasProps) return;
    const { confirmDialog } = await import('../confirm-dialog');
    const ok = await confirmDialog({
      title: 'Also clean up document details?',
      body: `The ${[hasOutline && 'bookmarks', hasProps && 'document properties'].filter(Boolean).join(' and ')} can still contain the text you redacted. Remove them?`,
      confirm: 'Remove them',
      cancel: 'Keep them',
    });
    if (!ok) return;
    await objects.run('Remove document details', (doc, l) => {
      writeOutline(doc, l, []);
      setProps(doc, l, { title: '', author: '', subject: '', keywords: '', creator: '', producer: '', clearXmp: true });
    });
  }

  private async stamp(mode: StampMode): Promise<void> {
    const doc = this.app.doc;
    if (!doc) return;
    const families = ((await this.fonts?.families()) ?? []).filter((f) => f.category !== 'script').map((f) => f.family);
    const job = await openStampDialog(mode, doc.info.pageCount, doc.name, families);
    if (!job) return;
    const e = await this.app.getEngine();
    if (job.style.fontFamily && this.fonts && !(await this.fonts.ensure(e, job.style.fontFamily, job.style.bold, false).catch(() => false))) job.style.fontFamily = null;
    const label = { watermark: 'Add watermark', header: 'Add header / footer', numbers: 'Add page numbers', bates: 'Add Bates numbers' }[mode];
    await runStructural(this.app, label, (en) => en.stampText(job.items, job.style), { pagesChanged: false });
  }

  /** Undo-aware protection state: the step sets it, undo puts back what was there. */
  private protection(encrypted: boolean, password: string | undefined) {
    const doc = this.app.doc!;
    const before = { encrypted: doc.info.encrypted, password: doc.password };
    const set = (v: { encrypted: boolean; password: string | undefined }) => {
      if (this.app.doc !== doc) return;
      doc.info.encrypted = v.encrypted;
      doc.password = v.password;
    };
    return { done: () => set({ encrypted, password }), undone: () => set(before) };
  }

  /** Saves a compressed copy (never bigger than the normal save). Lossy levels also
   * re-encode images as JPEG (unprotected documents only). */
  private async compress(): Promise<void> {
    const doc = this.app.doc;
    if (!doc) return;
    const v = await formDialog(
      'Compress',
      `<div class="field-checks" style="flex-direction:column">
         <label><input type="radio" name="level" value="lossless"> Lossless — same quality, smaller file structure</label>
         <label><input type="radio" name="level" value="balanced" checked> Balanced — images at 150 dpi, good quality</label>
         <label><input type="radio" name="level" value="small"> Smallest — images at 96 dpi, lower quality</label>
       </div>
       ${doc.info.encrypted ? '<p class="muted small">This PDF is password-protected, so its images can’t be recompressed; the lossless pass still runs.</p>' : ''}`,
      'Compress',
    );
    if (!v) return;
    const level = v.level === 'balanced' || v.level === 'small' ? LEVELS[v.level] : null;
    const run = await qpdf();
    const pw = doc.password;
    await saveDocument(this.app, {
      transform: async (bytes) => {
        let input = bytes;
        let images = 0;
        let imageNote = '';
        if (level && !doc.info.encrypted && this.objects) {
          try {
            const lib = await this.objects.load();
            const r = await compressImages(lib, bytes, level, (done, total) => {
              if (total > 1 && done < total) showToast(`Compressing images… ${done + 1} of ${total}`);
            });
            input = r.bytes;
            images = r.changed;
          } catch {
            // A file pdf-lib can't read (or a failed load) still gets the lossless pass.
            imageNote = ' Images couldn’t be recompressed in this file.';
          }
        }
        // With the open password qpdf keeps the file's encryption as it is.
        const out = await run([...(pw ? [`--password=${pw}`] : []), ...compressArgs()], input);
        if (out.length >= bytes.length) {
          showToast(`Already compact (${size(bytes.length)}).${imageNote}`);
          return bytes;
        }
        const note = (images ? ` ${images} image${images > 1 ? 's' : ''} recompressed.` : '') + imageNote;
        showToast(`Compressed: ${size(bytes.length)} → ${size(out.length)} (−${Math.round((1 - out.length / bytes.length) * 100)}%).${note}`);
        return out;
      },
    });
  }

  private async protect(): Promise<void> {
    const p = await protectDialog();
    if (!p) return;
    const run = await qpdf();
    await runStructural(this.app, 'Protect with password', async (e) => {
      const out = await run(protectArgs(p), await e.exportBytes());
      await e.replaceBytesWithPassword(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer, p.userPassword);
    }, { pagesChanged: false, effects: this.protection(true, p.userPassword) });
    showToast('Protected. Saving keeps the password.');
  }

  private async unlock(): Promise<void> {
    const doc = this.app.doc;
    if (!doc) return;
    const pw = doc.password ?? (await askText('Remove password', 'Enter the current password'));
    if (pw === null) return;
    const run = await qpdf();
    await runStructural(this.app, 'Remove password', async (e) => {
      const out = await run(unlockArgs(pw), await e.exportBytes());
      await e.replaceBytesWithPassword(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer);
    }, { pagesChanged: false, effects: this.protection(false, undefined) });
    showToast('Password removed. Save to keep an unprotected copy.');
  }
}

function protectDialog(): Promise<Protection | null> {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-labelledby', 'protect-t');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body" novalidate>
      <h2 id="protect-t">Protect with password</h2>
      <p class="muted small">Anyone opening the saved file will need this password. It's applied here, on your device.</p>
      <label class="field"><span>Password</span><input class="text-input" type="password" aria-label="Password" autocomplete="new-password"></label>
      <label class="field"><span>Confirm password</span><input class="text-input" type="password" aria-label="Confirm password" autocomplete="new-password"></label>
      <div class="field-checks">
        <label><input type="checkbox" checked aria-label="Allow printing"> Allow printing</label>
        <label><input type="checkbox" checked aria-label="Allow copying text"> Allow copying text</label>
        <label><input type="checkbox" checked aria-label="Allow editing"> Allow editing</label>
        <label><input type="checkbox" checked aria-label="Allow filling forms"> Allow filling forms</label>
        <label><input type="checkbox" checked aria-label="Allow comments"> Allow comments</label>
      </div>
      <p class="form-error" role="alert" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="btn" data-v="cancel">Cancel</button>
        <button type="submit" class="btn primary">Protect</button>
      </div>
    </form>`;
  const q = (l: string) => dlg.querySelector<HTMLInputElement>(`[aria-label="${l}"]`)!;
  const error = dlg.querySelector<HTMLElement>('.form-error')!;
  document.body.append(dlg);
  return new Promise((resolve) => {
    const done = (v: Protection | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.querySelector('[data-v=cancel]')!.addEventListener('click', () => done(null));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });
    dlg.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      const pw = q('Password').value;
      const show = (m: string) => {
        error.textContent = m;
        error.hidden = false;
      };
      if (pw.length < 4) return show('Use at least 4 characters.');
      if (pw !== q('Confirm password').value) return show('The passwords don’t match.');
      done({
        userPassword: pw,
        ownerPassword: '',
        print: q('Allow printing').checked,
        copy: q('Allow copying text').checked,
        edit: q('Allow editing').checked,
        forms: q('Allow filling forms').checked,
        annotate: q('Allow comments').checked,
      });
    });
    dlg.showModal();
    q('Password').focus();
  });
}

function askText(title: string, label: string): Promise<string | null> {
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog';
  dlg.setAttribute('aria-label', title);
  dlg.innerHTML = `<form method="dialog" class="dialog-body"><h2></h2><label class="field"><span></span><input class="text-input" type="password"></label><div class="dialog-actions"><button type="button" class="btn" data-v="cancel">Cancel</button><button type="submit" class="btn primary">OK</button></div></form>`;
  dlg.querySelector('h2')!.textContent = title;
  dlg.querySelector('.field span')!.textContent = label;
  const input = dlg.querySelector('input')!;
  input.setAttribute('aria-label', label);
  document.body.append(dlg);
  return new Promise((resolve) => {
    const done = (v: string | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.querySelector('[data-v=cancel]')!.addEventListener('click', () => done(null));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });
    dlg.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      done(input.value);
    });
    dlg.showModal();
    input.focus();
  });
}

/** Writes document properties; empty values are removed, not stored blank. */
function setProps(pdf: PDFDocument, lib: PdfLib, v: DocProps): void {
  // getInfoDict is private in pdf-lib's types but is the documented way to reach /Info.
  const info = (pdf as unknown as { getInfoDict(): PDFDict }).getInfoDict();
  const set = (key: string, value: string) => {
    if (value) info.set(lib.PDFName.of(key), lib.PDFHexString.fromText(value));
    else info.delete(lib.PDFName.of(key));
  };
  set('Title', v.title);
  set('Author', v.author);
  set('Subject', v.subject);
  set('Keywords', v.keywords);
  set('Creator', v.creator);
  set('Producer', v.producer);
  if (v.clearXmp) pdf.catalog.delete(lib.PDFName.of('Metadata'));
}

async function encodePng(width: number, height: number, rgba: Uint8Array): Promise<Uint8Array> {
  const c = new OffscreenCanvas(width, height);
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength), width, height), 0, 0);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}
