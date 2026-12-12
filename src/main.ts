import './styles.css';
import { Engine } from './engine/client';
import { AnnotStore } from './edit/annotations';
import { FormStore } from './edit/forms';
import { FontLibrary } from './edit/fonts';
import { setSignatureFonts } from './ui/sign/sign-dialog';
import { ContentStore } from './edit/content';
import { EditTextLayer } from './ui/annotate/edit-text';
import { LinkStore } from './edit/links';
import { LinkLayer } from './ui/annotate/links';
import { ImageTools } from './ui/annotate/images';
import { ObjectEdits } from './edit/objects';
import { FieldCreator } from './ui/forms/create';
import { FieldEditor } from './ui/forms/edit';
import { FieldDetector } from './ui/forms/detect';
import { DocTools } from './ui/doc/tools';
import { FormsTab } from './ui/forms/forms';
import { PagesTab } from './ui/pages/tools';
import { RedactionMarks } from './edit/redactions';
import { RedactTools } from './ui/redact/tools';
import { RedactLayer } from './ui/redact/layer';
import { showToast } from './ui/toast';
import { confirmDialog } from './ui/confirm-dialog';
import { runStructural } from './edit/structure';
import { AnnotationLayer } from './ui/annotate/layer';
import { AnnotateTools } from './ui/annotate/tools';
import { PropertiesPanel } from './ui/annotate/properties';
import { Selection, SelectionLayer } from './ui/annotate/selection';
import { HoverLayer } from './ui/annotate/hover';
import { SignTools } from './ui/sign/tools';
import { App } from './ui/app';
import { initTheme } from './ui/theme';
import { saveSettings, setupSave } from './ui/save';
import { renderOutline, Search } from './ui/search';
import { SidePanel } from './ui/side-panel';
import { Thumbnails } from './ui/thumbnails';
import { setupViewTools } from './ui/view-tools';
import { Viewer } from './ui/viewer';

initTheme();
// Offline support (production builds only; dev uses Vite's live modules).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => void navigator.serviceWorker.register('./sw.js').catch(() => {}));
}
// The App starts downloading and compiling the engine as it mounts (and restarts it after a crash).
const app = new App(document.getElementById('app')!, () => Engine.create());
const render = async (i: number, s: number) => (await app.getEngine()).render(i, s);

const viewer = new Viewer(app.canvasArea, render);
const thumbs = new Thumbnails(render, (p) => viewer.goTo(p));
const outlineEl = document.createElement('div');
const search = new Search(() => app.getEngine(), viewer, app.canvasArea);
const side = new SidePanel({ thumbs: thumbs.el, outline: outlineEl, results: search.resultsEl });
app.leftPanel.append(side.el);
viewer.on('pageChange', (p) => thumbs.setCurrent(p));
search.onResults = (hits) => side.setVisible('results', hits.length > 0);

if ('launchQueue' in window) {
  (window as unknown as { launchQueue: { setConsumer(cb: (p: { files: FileSystemFileHandle[] }) => void): void } }).launchQueue.setConsumer(
    (params) => void params.files[0]?.getFile().then((f) => app.openFile(f)),
  );
}

setupViewTools(app, viewer, { onSearch: () => search.open() });
setupSave(app);

// Annotations: one store per open document; every change re-renders the pages it touched.
let store: AnnotStore | null = null;
const fontLibrary = new FontLibrary(import.meta.env.BASE_URL + 'fonts/');
const docTools = new DocTools(app, fontLibrary);
setSignatureFonts(async () => {
  const list = await fontLibrary.families();
  const out: [string, string][] = [];
  for (const f of list.filter((x) => x.category === 'script')) {
    const url = await fontLibrary.url(f.family);
    if (url) out.push([f.family, url]);
  }
  return out;
});
const annotTools = new AnnotateTools(app.ribbon);
const editing = () => app.ribbon.activeTab === 'annotate' || app.ribbon.activeTab === 'sign';
const layer = new AnnotationLayer(viewer, () => store, annotTools, () => app.engineNow, () => app.ribbon.activeTab === 'annotate');
const selection = new Selection();
new SignTools(app.ribbon, viewer, () => store, annotTools, selection);
const selectionLayer = new SelectionLayer(viewer, () => store, annotTools, selection, editing);
const hoverLayer = new HoverLayer(viewer, () => store, annotTools, selection, editing);
const properties = new PropertiesPanel(app.rightPanel, () => store, selection, () => app.doc?.info.pageCount ?? 0, (id, page) => {
  if (!editing()) app.ribbon.select('annotate');
  annotTools.setTool('select');
  viewer.goTo(page);
  selection.select(id);
}, fontLibrary);
annotTools.onChange((t) => {
  if (t !== 'whiteout') return;
  try {
    if (localStorage.getItem('pdf-editor.whiteout-hint')) return;
    localStorage.setItem('pdf-editor.whiteout-hint', '1');
  } catch {
    // storage blocked: show the hint every time
  }
  showToast('Whiteout covers content; it doesn’t remove it. Use Redact to remove content for good.');
});
app.ribbon.onChange(() => {
  layer.syncCursor();
  hoverLayer.hide();
  if (!editing()) selection.select(null);
});
// Forms: one store per open document; controls only while the Forms tab is active.
let forms: FormStore | null = null;
const formsTab = new FormsTab(app, viewer, () => forms);
const objectEdits = new ObjectEdits(app);
docTools.objects = objectEdits;
docTools.viewer = viewer;
const fieldCreator = new FieldCreator(app, viewer, objectEdits);
formsTab.onAddField = (t) => fieldCreator.start(t);
const fieldDetector = new FieldDetector(app, viewer, objectEdits);
formsTab.onDetect = () => void fieldDetector.run();
formsTab.attachEditor(new FieldEditor(app, viewer, () => forms, objectEdits));

const pagesTab = new PagesTab(app, viewer, render);
new ImageTools(app, viewer, () => store, annotTools, selection);

// Existing content (text objects): edited in place from the Annotate tab's "Edit text" tool.
let content: ContentStore | null = null;
let links: LinkStore | null = null;
const linkLayer = new LinkLayer(viewer, annotTools, () => links, () => app.ribbon.activeTab === 'annotate', objectEdits);
app.ribbon.onChange(() => void linkLayer.draw());
new EditTextLayer(viewer, annotTools, () => app.engineNow, () => content, fontLibrary, () => app.ribbon.activeTab === 'annotate');

// Redaction: marks per open document; nothing touches the PDF until "Apply redactions".
let redactions: RedactionMarks | null = null;
const redactTools = new RedactTools(app, viewer, () => redactions);
const redactLayer = new RedactLayer(viewer, () => redactions, redactTools, () => app.engineNow);
app.ribbon.onChange(() => redactLayer.syncCursor());
search.onReplace = async (query, caseSensitive, replacement, hit, total) => {
  const c = content;
  const eng = app.engineNow;
  if (!c || !eng) return;
  // Fonts embedded as subsets often lack the replacement's characters: have bundled
  // fallbacks ready (cached after the first replace).
  try {
    for (const f of ['Liberation Sans', 'Liberation Serif', 'Liberation Mono']) await fontLibrary.ensure(eng, f, false, false);
  } catch {
    // offline and not cached: replacements that need a fallback are reported as missing
  }
  const at = hit ? ([hit.rects[0][0] + hit.rects[0][2] / 2, hit.rects[0][1] + hit.rects[0][3] / 2] as [number, number]) : undefined;
  try {
    const r = await c.replace(query, replacement, caseSensitive, hit?.page, at);
    if (hit) {
      if (!r.replaced)
        showToast(
          r.missing
            ? 'This match can’t be replaced: no font has those characters.'
            : r.skipped
              ? 'Replacing this would change the spacing of other lines; edit the line with Edit text instead.'
              : 'This match spans several text runs and can’t be replaced.',
        );
      return;
    }
    const spans = Math.max(0, total - r.replaced - r.missing - r.skipped);
    const parts = [`Replaced ${r.replaced} match${r.replaced === 1 ? '' : 'es'}.`];
    if (spans) parts.push(`${spans} span several text runs and were skipped.`);
    if (r.skipped) parts.push(`${r.skipped} would change the spacing of other lines and were skipped (edit them one by one).`);
    if (r.missing) parts.push(`${r.missing} need characters no font here has.`);
    showToast(parts.join(' '));
  } catch (e) {
    showToast(`Couldn't replace: ${(e as { message?: string }).message ?? e}`, 'error');
  }
};
redactTools.onReveal = (m) => {
  viewer.goTo(m.page);
  redactLayer.flash(m.id);
};
/** True while Apply redactions (or its undo/redo) reloads the document: marks are its own. */
let redactReload = false;
/** Burns in every mark as one undoable step. Resolves true if applied. */
async function applyRedactions(confirmFirst: boolean): Promise<boolean> {
  const marks = redactions;
  if (!marks?.count) return false;
  if (confirmFirst) {
    const n = marks.count;
    const m = marks.byPage().size;
    const ok = await confirmDialog({
      title: `Apply ${n} redaction${n === 1 ? '' : 's'} on ${m} page${m === 1 ? '' : 's'}?`,
      body:
        'Marked content is permanently removed. Those pages become images, so their text can no longer be selected or searched. ' +
        'You can undo until you save; it cannot be undone once saved.',
      confirm: 'Apply redactions',
      danger: true,
    });
    if (!ok) return false;
  }
  // Read the marks after the dialog: what is applied is exactly what is marked now.
  const byPage = marks.byPage();
  const saved = marks.list();
  if (!saved.length) return false;
  const host = {
    history: app.history,
    getEngine: () => app.getEngine(),
    reloadDoc: (sizes: [number, number][]) => {
      redactReload = true;
      try {
        app.reloadDoc(sizes);
      } finally {
        redactReload = false;
      }
    },
  };
  try {
    await runStructural(
      host,
      'Apply redactions',
      async (e) => {
        for (const [page, rects] of byPage) await e.redactRasterize(page, rects);
      },
      { effects: { done: () => marks.replaceAll([]), undone: () => marks.replaceAll(saved) } },
    );
    // Awaited: "Apply and save" must not save before the details are cleaned up.
    await docTools.offerCleanup().catch((e) => showToast(`Couldn't check bookmarks and properties: ${(e as { message?: string }).message ?? e}`, 'error'));
    return true;
  } catch (e) {
    showToast(`Couldn't apply redactions: ${(e as { message?: string }).message ?? e}`, 'error');
    return false;
  }
}
redactTools.onApply = () => void applyRedactions(true);
// Saving with marks still pending would ship the content the user marked to hide.
app.beforeSave = async () => {
  const n = redactions?.count ?? 0;
  if (!n) return true;
  const choice = await confirmDialog({
    title: `${n} redaction${n === 1 ? ' is' : 's are'} marked but not applied`,
    body: 'Saving now keeps the marked content in the file. Apply the redactions to remove it.',
    confirm: 'Apply and save',
    cancel: 'Save without applying',
    danger: true,
  });
  if (choice === null) return false;
  if (choice) return applyRedactions(false);
  return true;
};
redactTools.onMarkSearch = async () => {
  const marks = redactions;
  const q = search.query;
  if (!marks || !q.text) {
    search.open();
    showToast('Type what to find, then choose “Mark search matches” again.');
    return;
  }
  const result = await (await app.getEngine()).search(q.text, q.caseSensitive);
  if (!result.hits.length) return showToast(`No matches for “${q.text}”.`);
  await marks.addMany(result.hits.map((h) => ({ page: h.page, rects: h.rects })), 'search');
  if (result.truncated) showToast(`Only the first ${result.hits.length} matches were marked.`);
};

layer.onCreated = (id, _page, tool) => {
  if (tool !== 'note') return;
  selection.select(id);
  properties.focusComment();
};

app.on('docOpened', async (doc) => {
  const engine = app.engineNow!;
  store = new AnnotStore(engine, app.history, (pages) => {
    viewer.refresh(pages);
    thumbs.invalidate(pages);
    pagesTab.invalidate(pages);
  });
  store.prepare = async (d) => {
    if (!d.fontFamily || (d.kind !== 'text' && d.kind !== 'stamp')) return;
    try {
      if (!(await fontLibrary.ensure(engine, d.fontFamily, d.kind === 'stamp' || !!d.bold, !!d.italic))) throw new Error('font unavailable');
      // A stamp's "by … · date" line uses the regular face.
      if (d.kind === 'stamp' && d.text?.includes('\n')) await fontLibrary.ensure(engine, d.fontFamily, false, false);
    } catch {
      // Offline before the font was ever downloaded: use the built-in font rather than fail.
      d.fontFamily = null;
      showToast('Couldn’t load the font, so the built-in one was used.');
    }
  };
  store.onChange(() => {
    selectionLayer.draw();
    void properties.render();
  });
  content = new ContentStore(app);
  links = new LinkStore(engine, app);
  links.onChange(() => void linkLayer.draw());
  forms = new FormStore(engine, app, (pages) => {
    viewer.refresh(pages);
    thumbs.invalidate(pages);
    pagesTab.invalidate(pages);
  });
  forms.onChange((pages) => formsTab.storeChanged(pages));
  saveSettings.flatten = false; // a per-document choice
  redactions = new RedactionMarks(app.history);
  redactions.onChange(() => {
    redactLayer.draw();
    redactTools.sync();
  });
  formsTab.reset();
  selection.select(null);
  // List annotations document-wide only after the first pages had their turn in the engine.
  properties.allowComments(false);
  setTimeout(() => {
    const go = () => store && properties.allowComments(true);
    'requestIdleCallback' in window ? requestIdleCallback(go, { timeout: 2000 }) : go();
  }, 400);
  search.reset();
  viewer.load(doc.info.pageSizes);
  thumbs.load(doc.info.pageSizes);
  pagesTab.grid.setSelection([]);
  pagesTab.reload();
  redactTools.sync();
  side.select('thumbs');
  viewer.el.focus();
  const outline = await (await app.getEngine()).outline();
  renderOutline(outlineEl, outline, (p) => viewer.goTo(p));
  side.setVisible('outline', outline.length > 0);
});
app.on('docChanged', async (doc) => {
  const keep = viewer.currentPage();
  selection.select(null);
  if (app.lastReloadChangedPages) {
    search.reset();
    viewer.load(doc.info.pageSizes);
    thumbs.load(doc.info.pageSizes);
    viewer.goTo(Math.min(keep, doc.info.pageCount - 1));
  } else {
    // Same pages (text edit, form values…): re-render in place, no flicker.
    viewer.refresh();
    thumbs.invalidate();
  }
  store?.invalidateAll();
  forms?.invalidateAll();
  links?.invalidateAll();
  pagesTab.reload();
  // Marks are tied to page positions; other page changes would misplace them.
  if (redactions?.count && !redactReload && app.lastReloadChangedPages) {
    redactions.replaceAll([]);
    showToast('Redaction marks were cleared because the pages changed.');
  }
  redactLayer.draw();
  redactTools.sync();
  const outline = await (await app.getEngine()).outline();
  renderOutline(outlineEl, outline, (p) => viewer.goTo(p));
  side.setVisible('outline', outline.length > 0);
});
app.on('docClosed', () => {
  store = null;
  content = null;
  links = null;
  forms = null;
  formsTab.reset();
  pagesTab.reload();
  redactions = null;
  redactTools.sync();
  selection.select(null);
  // List annotations document-wide only after the first pages had their turn in the engine.
  properties.allowComments(false);
  setTimeout(() => {
    const go = () => store && properties.allowComments(true);
    'requestIdleCallback' in window ? requestIdleCallback(go, { timeout: 2000 }) : go();
  }, 400);
  search.reset();
  viewer.clear();
  thumbs.clear();
});
