import type { Engine } from '../engine/client';
import type { DocInfo, EngineError } from '../engine/protocol';
import { createDropzone, MAX_BYTES } from './dropzone';
import { icon } from './icons';
import { askPassword } from './password-dialog';
import { Ribbon } from './ribbon';
import { showToast } from './toast';

export interface OpenDoc {
  name: string;
  info: DocInfo;
}

type Events = { docOpened: OpenDoc; docClosed: void };
type Listener<K extends keyof Events> = (v: Events[K]) => void;

export const MESSAGES = {
  tooLarge: 'This file is too large (max 200 MB).',
  corrupt: "Couldn't open this file — it isn't a valid PDF.",
  multiple: 'Opened first file; merge comes in Pages tab.',
  failed: "Couldn't open this file.",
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
  doc: OpenDoc | null = null;
  private engine: Engine | null = null;
  private dropzone;
  private titleEl: HTMLElement;
  private listeners: { [K in keyof Events]?: Listener<K>[] } = {};

  constructor(mount: HTMLElement, private enginePromise: Promise<Engine>) {
    this.root = document.createElement('div');
    this.root.className = 'app';
    this.root.dataset.state = 'empty';
    this.root.innerHTML = `
      <header class="topbar">
        <div class="brand">${icon('file', 20)}<span class="doc-title" data-testid="doc-title">PDF Editor</span></div>
        <div class="tabs-slot"></div>
        <div class="topbar-actions">
          <button class="icon-btn" type="button" data-action="open" title="Open (⌘O)" aria-label="Open">${icon('open')}</button>
          <span class="tool-sep"></span>
          <button class="icon-btn" type="button" data-action="undo" title="Undo (⌘Z)" aria-label="Undo" disabled>${icon('undo')}</button>
          <button class="icon-btn" type="button" data-action="redo" title="Redo (⇧⌘Z)" aria-label="Redo" disabled>${icon('redo')}</button>
          <button class="btn primary" type="button" data-action="save" title="Save (⌘S)" disabled>${icon('save')}<span>Save</span></button>
        </div>
      </header>
      <div class="toolbar-slot"></div>
      <main class="workspace">
        <aside class="panel left" aria-label="Pages and outline"></aside>
        <section class="canvas-area" aria-label="Document"></section>
        <aside class="panel right" aria-label="Properties"><div class="panel-empty muted small">Select a tool or annotation to see its settings.</div></aside>
      </main>
      <footer class="statusbar"><div class="status-left"></div><div class="status-right"></div></footer>`;
    this.root.querySelector('.tabs-slot')!.replaceWith(this.ribbon.tabsEl);
    this.root.querySelector('.toolbar-slot')!.replaceWith(this.ribbon.toolbarEl);
    this.leftPanel = this.root.querySelector('.panel.left')!;
    this.canvasArea = this.root.querySelector('.canvas-area')!;
    this.rightPanel = this.root.querySelector('.panel.right')!;
    this.statusLeft = this.root.querySelector('.status-left')!;
    this.statusRight = this.root.querySelector('.status-right')!;
    this.titleEl = this.root.querySelector('[data-testid=doc-title]')!;
    this.saveButton = this.root.querySelector('[data-action=save]')!;

    this.dropzone = createDropzone((files) => this.openFiles(files));
    this.canvasArea.append(this.dropzone.el);
    this.root.querySelector('[data-action=open]')!.addEventListener('click', () => this.dropzone.input.click());
    window.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        this.dropzone.input.click();
      }
    });
    mount.append(this.root);

    enginePromise.then(
      (e) => {
        this.engine = e;
        this.dropzone.setEngineReady(true);
      },
      (err) => showToast(`The PDF engine failed to load: ${err}`, 'error'),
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

  private openFiles(files: File[]): void {
    const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    const first = pdfs[0] ?? files[0];
    void this.openFile(first).then((ok) => {
      if (ok && files.length > 1) showToast(MESSAGES.multiple);
    });
  }

  /** Opens a file, replacing any open document. Resolves true if it opened. */
  async openFile(file: File): Promise<boolean> {
    if (file.size > MAX_BYTES) {
      showToast(MESSAGES.tooLarge, 'error');
      return false;
    }
    const engine = await this.getEngine();
    let info: DocInfo;
    try {
      info = await engine.open(await file.arrayBuffer());
    } catch (e) {
      const err = e as EngineError;
      if (err.code !== 'password_required') {
        showToast(err.code === 'corrupt' ? MESSAGES.corrupt : err.code === 'too_large' ? MESSAGES.tooLarge : MESSAGES.failed, 'error');
        return false;
      }
      let opened: DocInfo | null = null;
      const ok = await askPassword(file.name, async (pw) => {
        try {
          opened = await engine.open(await file.arrayBuffer(), pw);
          return true;
        } catch (e2) {
          if ((e2 as EngineError).code === 'wrong_password') return false;
          throw e2;
        }
      });
      if (!ok || !opened) return false; // the previous document (if any) stays open
      info = opened;
    }
    this.doc = { name: file.name, info };
    this.titleEl.textContent = file.name;
    this.titleEl.title = file.name;
    document.title = `${file.name} — PDF Editor`;
    this.root.dataset.state = 'open';
    this.saveButton.disabled = false;
    this.emit('docOpened', this.doc);
    return true;
  }

  /** Hook for unsaved-changes tracking (edits arrive in later plans). */
  markSaved(): void {
    this.root.dataset.dirty = 'false';
  }

  closeDoc(): void {
    this.doc = null;
    this.titleEl.textContent = 'PDF Editor';
    document.title = 'PDF Editor';
    this.root.dataset.state = 'empty';
    this.saveButton.disabled = true;
    this.emit('docClosed', undefined);
  }
}
