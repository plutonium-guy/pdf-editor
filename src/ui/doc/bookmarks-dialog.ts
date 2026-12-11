/** Bookmarks editor: a flat list with indent levels (tree on save). */
import type { Bookmark } from '../../edit/outline';

interface Row {
  title: string;
  page: number | null;
  level: number;
}

function flatten(tree: Bookmark[], level = 0, out: Row[] = []): Row[] {
  for (const b of tree) {
    out.push({ title: b.title, page: b.page, level });
    flatten(b.children, level + 1, out);
  }
  return out;
}

function toTree(rows: Row[]): Bookmark[] {
  const root: Bookmark[] = [];
  const stack: { level: number; children: Bookmark[] }[] = [{ level: -1, children: root }];
  for (const r of rows) {
    while (stack.length > 1 && stack[stack.length - 1].level >= r.level) stack.pop();
    const b: Bookmark = { title: r.title, page: r.page, children: [] };
    stack[stack.length - 1].children.push(b);
    stack.push({ level: r.level, children: b.children });
  }
  return root;
}

export function openBookmarksDialog(tree: Bookmark[], pageCount: number, currentPage: number): Promise<Bookmark[] | null> {
  let rows = flatten(tree);
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog bookmarks-dialog';
  dlg.setAttribute('aria-labelledby', 'bm-t');
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body" novalidate>
      <h2 id="bm-t">Bookmarks</h2>
      <ul class="bm-list"></ul>
      <button type="button" class="btn" data-v="add">Add bookmark</button>
      <p class="form-error" role="alert" hidden></p>
      <div class="dialog-actions">
        <button type="button" class="btn" data-v="cancel">Cancel</button>
        <button type="submit" class="btn primary">Save bookmarks</button>
      </div>
    </form>`;
  const list = dlg.querySelector('ul')!;
  const btn = (label: string, text: string, act: () => void, disabled = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'icon-btn sm';
    b.textContent = text;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.disabled = disabled;
    b.addEventListener('click', () => {
      act();
      render();
    });
    return b;
  };
  const render = () => {
    list.replaceChildren();
    if (!rows.length) list.append(Object.assign(document.createElement('li'), { className: 'muted small', textContent: 'No bookmarks yet.' }));
    rows.forEach((r, i) => {
      const li = document.createElement('li');
      li.style.paddingLeft = `${r.level * 20}px`;
      const title = document.createElement('input');
      title.className = 'text-input';
      title.value = r.title;
      title.setAttribute('aria-label', 'Bookmark title');
      title.addEventListener('input', () => (r.title = title.value));
      const page = document.createElement('input');
      page.className = 'text-input num';
      page.type = 'number';
      page.min = '1';
      page.max = String(pageCount);
      page.value = r.page === null ? '' : String(r.page + 1);
      page.setAttribute('aria-label', 'Page');
      page.addEventListener('input', () => (r.page = page.value ? Number(page.value) - 1 : null));
      li.append(
        title,
        page,
        btn('Move up', '↑', () => ([rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]), i === 0),
        btn('Move down', '↓', () => ([rows[i + 1], rows[i]] = [rows[i], rows[i + 1]]), i === rows.length - 1),
        btn('Indent', '→', () => (r.level += 1), i === 0 || r.level > rows[i - 1].level),
        btn('Outdent', '←', () => (r.level -= 1), r.level === 0),
        btn('Delete bookmark', '✕', () => rows.splice(i, 1)),
      );
      list.append(li);
    });
  };
  dlg.querySelector('[data-v=add]')!.addEventListener('click', () => {
    rows.push({ title: `Page ${currentPage + 1}`, page: currentPage, level: 0 });
    render();
    list.querySelector<HTMLInputElement>('li:last-child input')?.select();
  });
  render();
  document.body.append(dlg);
  const error = dlg.querySelector<HTMLElement>('.form-error')!;
  return new Promise((resolve) => {
    const done = (v: Bookmark[] | null) => {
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
      const bad = rows.find((r) => !r.title.trim() || (r.page !== null && (r.page < 0 || r.page >= pageCount || !Number.isInteger(r.page))));
      if (bad) {
        error.textContent = bad.title.trim() ? `“${bad.title}”: page must be 1–${pageCount}.` : 'Every bookmark needs a title.';
        error.hidden = false;
        return;
      }
      rows = rows.map((r) => ({ ...r, title: r.title.trim() }));
      done(toTree(rows));
    });
    dlg.showModal();
  });
}
