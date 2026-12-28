// The small window in the corner that shows files loading (item 105 / 111 for uploads).
// Item 191 (user 2026-12-28 "jo upload me progress bar hai same download ka bhi chahiye"): the same window for downloads.
import { h, icon } from './dom.js';

export const mbOf = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

let panel = null;
// files: [{ name, size }] (size 0 = not known yet, set later with .size()); verb: 'Uploading' | 'Downloading'
export function progressPanel(files, { verb = 'Uploading', maxMb, onCancel, onCancelAll }) {
  if (!panel) { panel = h('div.up-panel', { role: 'status', 'aria-live': 'polite', 'aria-label': 'Files are loading' }); document.body.append(panel); }
  const down = verb === 'Downloading';
  const total = files.reduce((s, f) => s + (f.size || 0), 0);
  const all = files.length > 1 && onCancelAll ? h('button.btn.btn-ghost.btn-sm.up-cancel-all', { type: 'button', onclick: () => onCancelAll() }, 'Cancel all') : null;
  const head = h('div.up-head', h('span.spinner'), h('b', files.length > 1 ? `${verb} ${files.length} files (${mbOf(total)})…` : `${verb}…`), all,
    h('span.small.muted.up-keep', 'Please keep this page open'));
  const rows = files.map((f, i) => {
    const bar = h('i'); const pct = h('span.up-pct', down ? 'Starting…' : 'Waiting'); const sz = h('span.up-size', f.size ? ` · ${mbOf(f.size)}` : '');
    const x = onCancel ? h('button.btn.btn-secondary.btn-sm.up-x', { type: 'button', 'aria-label': `Cancel ${f.name}`, title: down ? 'Stop downloading this file' : 'Stop uploading this file', onclick: () => onCancel(i) }, icon('x'), 'Cancel') : null;
    return { bar, pct, x, sz, nm: h('span.up-nm', { title: f.name }, f.name, sz), el: null };
  });
  rows.forEach((r) => { r.el = h('div.up-row', r.nm, h('span.up-right', r.pct, r.x), h('div.up-bar', r.bar)); });
  const box = h('div.up-box', head, rows.map((r) => r.el));
  panel.append(box);
  const stop = (i, text, cls) => { rows[i].pct.textContent = text; rows[i].el.classList.add(cls); if (rows[i].x) rows[i].x.remove(); };
  return {
    // n = percent (null = size not known: only the MB so far)
    set: (i, n, sent, of) => {
      rows[i].el.classList.remove('waiting');
      if (n === null) { rows[i].pct.textContent = `${mbOf(sent)} so far`; return; }
      rows[i].bar.style.width = `${n}%`;
      rows[i].pct.textContent = n >= 100 ? (down ? 'Checking…' : 'Saving…') : sent ? `${mbOf(sent)} of ${mbOf(of)} · ${n}%` : `${n}%`;
    },
    size: (i, bytes) => { rows[i].sz.textContent = bytes ? ` · ${mbOf(bytes)}` : ''; },
    note: (i, text) => { rows[i].pct.textContent = text; rows[i].el.classList.add('waiting'); }, // e.g. slow connection, trying again
    rename: (i, name) => { rows[i].nm.firstChild.textContent = name; rows[i].nm.title = name; },
    ok: (i) => { rows[i].bar.style.width = '100%'; stop(i, 'Done', 'ok'); },
    bad: (i, msg) => { stop(i, down ? 'Not downloaded' : 'Not uploaded', 'bad'); rows[i].el.title = msg; },
    big: (i) => stop(i, `Too big: more than ${maxMb} MB`, 'bad'),
    cancelled: (i) => stop(i, 'Cancelled', 'cancelled'),
    end: () => { box.remove(); if (panel && !panel.childNodes.length) { panel.remove(); panel = null; } },
  };
}

// closing the page now would lose the file
export const leaveGuard = (e) => { e.preventDefault(); e.returnValue = ''; };
