import type { Engine } from '../engine/client';
import type { DocInfo, EngineError, PageSizes } from '../engine/protocol';
import { History } from '../edit/history';
import { isImageFile } from '../edit/image-files';
import { createDropzone, MAX_BYTES } from './dropzone';
import { icon } from './icons';
import { askPassword } from './password-dialog';
import { confirmDialog } from './confirm-dialog';
import { Ribbon } from './ribbon';
import { showToast } from './toast';

export interface OpenDoc {
  name: string;
  info: DocInfo;
  /** The password it was opened with (needed to remove protection). */
  password?: string;
}

/** docChanged: same document, its pages changed (page operation or its undo). */
type Events = { docOpened: OpenDoc; docChanged: OpenDoc; docClosed: void };
type Listener<K extends keyof Events> = (v: Events[K]) => void;

const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file']);

/** Elements whose own undo (typing) should get ⌘Z instead of the document history. */
function isTextEntry(t: HTMLElement | null): boolean {
  if (!t) return false;
  if (t instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(t.type);
  return !!t.closest('textarea, [contenteditable=true]');
}

function openErrorMessage(err: EngineError): string {
  return err.code === 'corrupt' ? MESSAGES.corrupt : err.code === 'too_large' ? MESSAGES.tooLarge : MESSAGES.failed;
}

export const MESSAGES = {
  tooLarge: 'This file is too large (max 200 MB).',
  corrupt: "Couldn't open this file — it isn't a valid PDF.",
  multiple: 'Opened the first file. To combine files, use Pages › Add files.',
  failed: "Couldn't open this file.",
  engineFailed: 'The PDF engine failed to load. Reload the page to try again.',
  engineCrashed: 'The PDF engine stopped unexpectedly and was restarted. Please open the file again.',
} as const;

/**
 * Layout shell (Layout A): top bar with file title, task tabs, undo/redo and Save; contextual
 * toolbar; left panel, page canvas, right properties panel. Owns the open-file flow.
 */
export class App {
  readonly ribbon = new Ribbon();
  readonly root: HTMLElement;
  readonly leftPanel: HTMLElement;
  readonly canvasArea: HTMLElement;
  readonly rightPanel: HTMLElement;
  readonly statusLeft: HTMLElement;
  readonly statusRight: HTMLElement;
  readonly saveButton: HTMLButtonElement;
  /** Undo history of the open document (cleared when another opens). */
  readonly history = new History();
  private undoButton: HTMLButtonElement;
  private redoButton: HTMLButtonElement;
  doc: OpenDoc | null = null;
  private engine: Engine | null = null;
  private enginePromise!: Promise<Engine>;
  private dropzone;
  /** Increments on every open; an open whose token is no longer current is abandoned. */
  private openSeq = 0;
  private openingEl: HTMLElement;
  private titleEl: HTMLElement;
  private listeners: { [K in keyof Events]?: Listener<K>[] } = {};
  /** Adds files' pages to the open document (set by the Pages tab). */
  addFiles: ((files: File[]) => Promise<void>) | null = null;
  /** Whether the latest docChanged moved/resized pages (false: same pages, e.g. form undo). */
  lastReloadChangedPages = true;
  /** Repairs damaged PDF bytes (set by the document tools; qpdf loads only when used). */
  repair: ((bytes: ArrayBuffer) => Promise<ArrayBuffer>) | null = null;
  /** Asked before saving; resolves false to cancel the save (set by the Redact tab). */
  beforeSave: (() => Promise<boolean>) | null = null;

  /** Phones: the side panels are drawers over the page, opened from the top bar. */
  private phonePanels(): void {
    const pairs: [HTMLButtonElement, HTMLElement][] = [
      [this.root.querySelector('[data-action=show-pages]')!, this.leftPanel],
      [this.root.querySelector('[data-action=show-props]')!, this.rightPanel],
    ];
    const set = (panel: HTMLElement, open: boolean) => {
      panel.classList.toggle('open', open);
      pairs.find(([, p]) => p === panel)![0].setAttribute('aria-expanded', String(open));
    };
    for (const [btn, panel] of pairs) {
      btn.addEventListener('click', () => {
        const open = !panel.classList.contains('open');
        for (const [, p] of pairs) set(p, false);
        set(panel, open);
      });
    }
    // Picking a page, or touching the document, closes the pages drawer.
    this.leftPanel.addEventListener('click', (e) => {
      if ((e.target as Element).closest('.thumb, .outline a, .outline button, .search-result')) set(this.leftPanel, false);
    });
    this.canvasArea.addEventListener('pointerdown', () => set(this.leftPanel, false));
  }

  constructor(mount: HTMLElement, private createEngine: () => Promise<Engine>) {
    this.root = document.createElement('div');
    this.root.className = 'app';
    this.root.dataset.state = 'empty';
    this.root.innerHTML = `
      <header class="topbar">
        <div class="brand">${icon('file', 20)}<span class="doc-title" data-testid="doc-title">PDF Editor</span></div>
        <div class="tabs-slot"></div>
        <div class="topbar-actions">
          <button class="icon-btn phone-only" type="button" data-action="show-pages" aria-label="Show pages" title="Pages" aria-expanded="false">${icon('panelLeft')}</button>
          <button class="icon-btn phone-only" type="button" data-action="show-props" aria-label="Show properties" title="Properties" aria-expanded="false">${icon('panelRight')}</button>
          <button class="icon-btn" type="button" data-action="open" title="Open (⌘O)" aria-label="Open">${icon('open')}</button>
          <span class="tool-sep"></span>
          <button class="icon-btn" type="button" data-action="undo" title="Undo (⌘Z)" aria-label="Undo" disabled>${icon('undo')}</button>
          <button class="icon-btn" type="button" data-action="redo" title="Redo (⇧⌘Z)" aria-label="Redo" disabled>${icon('redo')}</button>
          <button class="btn primary" type="button" data-action="save" title="Save (⌘S)" aria-label="Save" disabled>${icon('save')}<span>Save</span></button>
        </div>
      </header>
      <div class="toolbar-slot"></div>
      <main class="workspace">
        <aside class="panel left" aria-label="Pages and outline"></aside>
        <section class="canvas-area" aria-label="Document"></section>
        <aside class="panel right" aria-label="Properties"><div class="panel-empty muted small">Select a tool or annotation to see its settings.</div></aside>
      </main>
      <footer class="statusbar"><div class="status-left"></div><div class="status-right"><span class="opening" data-testid="opening" role="status" hidden>Opening…</span></div></footer>`;
    this.root.querySelector('.tabs-slot')!.replaceWith(this.ribbon.tabsEl);
    this.root.querySelector('.toolbar-slot')!.replaceWith(this.ribbon.toolbarEl);
    this.leftPanel = this.root.querySelector('.panel.left')!;
    this.canvasArea = this.root.querySelector('.canvas-area')!;
    this.rightPanel = this.root.querySelector('.panel.right')!;
    this.statusLeft = this.root.querySelector('.status-left')!;
    this.statusRight = this.root.querySelector('.status-right')!;
    this.titleEl = this.root.querySelector('[data-testid=doc-title]')!;
    this.saveButton = this.root.querySelector('[data-action=save]')!;
    this.openingEl = this.root.querySelector('[data-testid=opening]')!;
    this.undoButton = this.root.querySelector('[data-action=undo]')!;
    this.redoButton = this.root.querySelector('[data-action=redo]')!;
    this.undoButton.addEventListener('click', () => void this.undo());
    this.redoButton.addEventListener('click', () => void this.redo());
    this.history.onChange(() => this.syncHistory());
    this.history.onDrop((cmd) => cmd.dispose?.());
    this.syncHistory();

    this.phonePanels();

    this.dropzone = createDropzone((files) => void this.openFiles(files));
    this.canvasArea.append(this.dropzone.el);
    this.root.querySelector('[data-action=open]')!.addEventListener('click', () => this.dropzone.input.click());
    window.addEventListener('keydown', (e) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'o') {
        e.preventDefault();
        // Not behind a modal dialog (e.g. while OCR is running on this document).
        if (!document.querySelector('dialog[open]')) this.dropzone.input.click();
        return;
      }
      // Inside text fields the browser's own undo applies.
      const t = e.target as HTMLElement | null;
      if (isTextEntry(t)) return;
      // A modal dialog owns the keyboard: no document edits behind it.
      if (document.querySelector('dialog[open]')) return;
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        void this.undo();
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault();
        void this.redo();
      }
    });
    mount.append(this.root);
    window.addEventListener('beforeunload', (e) => {
      const typing = this.root.querySelector('[data-pending=true], .text-editor');
      if (this.doc && (this.history.dirty || typing)) {
        e.preventDefault();
        e.returnValue = ''; // older browsers need a value to show the prompt
      }
    });

    this.startEngine();
  }

  private startEngine(): void {
    this.engine = null;
    this.dropzone.setEngineState('loading');
    this.enginePromise = this.createEngine();
    this.enginePromise.then(
      (e) => {
        this.engine = e;
        this.dropzone.setEngineState('ready');
        e.onCrash(() => {
          if (this.doc) this.closeDoc();
          showToast(MESSAGES.engineCrashed, 'error');
          this.startEngine();
        });
      },
      () => this.dropzone.setEngineState('failed', MESSAGES.engineFailed),
    );
  }

  on<K extends keyof Events>(ev: K, cb: Listener<K>): void {
    ((this.listeners[ev] ??= []) as Listener<K>[]).push(cb);
  }

  private emit<K extends keyof Events>(ev: K, v: Events[K]): void {
    (this.listeners[ev] as Listener<K>[] | undefined)?.forEach((l) => l(v));
  }

  async getEngine(): Promise<Engine> {
    return this.engine ?? (await this.enginePromise);
  }

  /** The engine if it is loaded (synchronous, for render callbacks). */
  get engineNow(): Engine | null {
    return this.engine;
  }

  private async openFiles(files: File[]): Promise<void> {
    const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (!pdfs.length && files.some(isImageFile)) return this.openImages(files.filter(isImageFile));
    const first = pdfs[0] ?? files[0];
    if (this.doc && pdfs.length > 1 && this.addFiles) {
      const add = await confirmDialog({
        title: `Add ${pdfs.length} files to this document?`,
        body: 'Their pages go after the selected page, or at the end.',
        confirm: 'Add',
        cancel: 'Open first file',
      });
      if (add === null) return;
      if (add) return this.addFiles(pdfs);
      void this.openFile(first);
      return;
    }
    void this.openFile(first).then((ok) => {
      if (ok && files.length > 1) showToast(MESSAGES.multiple);
    });
  }

  /** Builds a new, unsaved PDF from images (after the layout dialog) and opens it. */
  private async openImages(images: File[]): Promise<void> {
    const { openImagesDialog } = await import('./images-dialog');
    const choice = await openImagesDialog(images);
    if (!choice) return;
    let bytes: Uint8Array;
    try {
      const { imageFilesToPdf } = await import('../edit/image-files');
      bytes = await imageFilesToPdf(choice.files, choice.options);
    } catch (e) {
      showToast(`Couldn’t create the PDF: ${(e as { message?: string }).message ?? e}`, 'error');
      return;
    }
    const file = new File([bytes as BlobPart], 'images.pdf', { type: 'application/pdf' });
    if (await this.openFile(file)) this.history.markUnsaved();
  }

  /**
   * Opens a file, replacing the open document only if this is still the latest open when it
   * finishes. Resolves true if it opened.
   */
  async openFile(file: File): Promise<boolean> {
    if (file.size > MAX_BYTES) {
      showToast(MESSAGES.tooLarge, 'error');
      return false;
    }
    if (this.doc && this.history.dirty) {
      const discard = await confirmDialog({
        title: 'Discard unsaved changes?',
        body: `Your edits to "${this.doc.name}" haven't been saved.`,
        confirm: 'Discard',
        danger: true,
      });
      if (!discard) return false;
    }
    const token = ++this.openSeq;
    let cancelled = false;
    const stale = () => cancelled || token !== this.openSeq;
    this.openingEl.hidden = false;
    try {
      const engine = await this.getEngine();
      /** Opens with the engine; discards the result if this open was abandoned meanwhile. */
      let openedWith: string | undefined;
      const tryOpen = async (pw?: string): Promise<DocInfo | null> => {
        const bytes = await file.arrayBuffer();
        if (stale()) return null;
        const info = await engine.open(bytes, pw);
        openedWith = pw;
        if (stale()) {
          void engine.close(info.docId);
          return null;
        }
        return info;
      };
      let info: DocInfo | null;
      try {
        info = await tryOpen();
      } catch (e) {
        const err = e as EngineError;
        if (stale()) return false;
        if (err.code === 'corrupt' && this.repair) {
          this.openingEl.hidden = true;
          const go = await confirmDialog({
            title: 'This PDF looks damaged',
            body: 'It can’t be opened as it is. Try to repair it? (The repair runs on this device.)',
            confirm: 'Try to repair',
          });
          if (!go || stale()) return false;
          try {
            const fixed = await this.repair(await file.arrayBuffer());
            const info2 = await engine.open(fixed);
            if (stale()) {
              void engine.close(info2.docId);
              return false;
            }
            this.adopt(engine, file.name, info2);
            showToast('Repaired. Check the pages, then save a copy.');
            return true;
          } catch {
            showToast('This PDF couldn’t be repaired.', 'error');
            return false;
          }
        }
        if (err.code !== 'password_required') {
          showToast(openErrorMessage(err), 'error');
          return false;
        }
        this.openingEl.hidden = true;
        info = null;
        let ok: boolean;
        try {
          ok = await askPassword(file.name, async (pw) => {
            try {
              info = await tryOpen(pw);
              return true;
            } catch (e2) {
              if ((e2 as EngineError).code === 'wrong_password') return false;
              throw e2;
            }
          });
        } catch (e2) {
          if (!stale()) showToast(openErrorMessage(e2 as EngineError), 'error');
          return false;
        }
        if (!ok) cancelled = true; // an attempt still in flight will see this and discard its result
      }
      if (!info || stale()) return false;
      this.adopt(engine, file.name, info, openedWith);
      return true;
    } finally {
      if (token === this.openSeq) this.openingEl.hidden = true;
    }
  }

  private adopt(engine: Engine, name: string, info: DocInfo, password?: string): void {
    const previous = this.doc?.info.docId;
    engine.activate(info.docId);
    if (previous !== undefined && previous !== info.docId) void engine.close(previous);
    this.doc = { name, info, password };
    this.history.clear();
    this.titleEl.textContent = name;
    this.titleEl.title = name;
    document.title = `${name} — PDF Editor`;
    this.root.dataset.state = 'open';
    this.saveButton.disabled = false;
    this.emit('docOpened', this.doc);
  }

  async undo(): Promise<void> {
    if (!this.doc) return;
    try {
      await this.history.undo();
    } catch (e) {
      showToast(`Couldn't undo: ${(e as { message?: string }).message ?? e}`, 'error');
    }
  }

  async redo(): Promise<void> {
    if (!this.doc) return;
    try {
      await this.history.redo();
    } catch (e) {
      showToast(`Couldn't redo: ${(e as { message?: string }).message ?? e}`, 'error');
    }
  }

  private syncHistory(): void {
    const h = this.history;
    this.undoButton.disabled = !this.doc || !h.canUndo();
    this.redoButton.disabled = !this.doc || !h.canRedo();
    this.undoButton.title = h.canUndo() ? `Undo ${h.undoLabel()!.toLowerCase()} (⌘Z)` : 'Undo (⌘Z)';
    this.redoButton.title = h.canRedo() ? `Redo ${h.redoLabel()!.toLowerCase()} (⇧⌘Z)` : 'Redo (⇧⌘Z)';
    const dirty = !!this.doc && h.dirty;
    this.root.dataset.dirty = String(dirty);
    if (this.doc) document.title = `${dirty ? '• ' : ''}${this.doc.name} — PDF Editor`;
  }

  /** The open document's pages changed (sizes = new page list); views reload. */
  reloadDoc(sizes: PageSizes, pagesChanged = true): void {
    if (!this.doc) return;
    this.lastReloadChangedPages = pagesChanged;
    this.doc.info = { ...this.doc.info, pageCount: sizes.length, pageSizes: sizes };
    this.emit('docChanged', this.doc);
  }

  /** The current state matches the file the user has (after a save). */
  markSaved(): void {
    this.history.markClean();
  }

  closeDoc(): void {
    this.doc = null;
    this.history.clear();
    this.titleEl.textContent = 'PDF Editor';
    document.title = 'PDF Editor';
    this.root.dataset.state = 'empty';
    this.saveButton.disabled = true;
    this.emit('docClosed', undefined);
  }
}
