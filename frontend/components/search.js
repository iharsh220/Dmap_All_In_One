// Universal search in the top bar (item 55): projects, tasks, files, people and comments (item 56) in one box.
// Ctrl+K or "/" focuses it. Arrow keys move, Enter opens, Esc closes. Results follow the
// same visibility rules as the lists (the API decides).
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, download } from '../assets/js/core/api.js';
import { go, href } from '../assets/js/core/router.js';
import { toastError, initials } from '../assets/js/core/ui.js';

const GROUPS = [
  { key: 'projects', label: 'Projects', icon: 'inbox' },
  { key: 'tasks', label: 'Tasks', icon: 'tasks' },
  { key: 'files', label: 'Files', icon: 'file' },
  { key: 'people', label: 'People', icon: 'users' },
  { key: 'comments', label: 'Comments', icon: 'message' },
];
// a comment opens its project / task page, scrolled to the comment
export const commentPath = (c) => `${c.taskId ? `/tasks/${c.taskPublicId || c.taskId}` : `/work-requests/${c.requestPublicId || c.requestId}`}#comment-${c.id}`;
const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b || 0} B`);

// highlight the typed words inside a text
function mark(text, term) {
  const s = String(text || '');
  const words = term.split(' ').filter((w) => w.length > 1).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return s;
  const re = new RegExp(`(${words.join('|')})`, 'ig');
  return s.split(re).map((part, i) => (i % 2 ? h('mark', part) : part));
}

export function globalSearch() {
  const input = h('input.gs-input', { type: 'search', placeholder: 'Search projects, tasks, files, people, comments…', autocomplete: 'off', spellcheck: 'false',
    'aria-label': 'Search everything', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': 'gs-panel' });
  const kbd = h('kbd.gs-kbd', /Mac/.test(navigator.platform) ? '⌘K' : 'Ctrl K');
  const closeBtn = h('button.icon-btn.gs-close', { type: 'button', 'aria-label': 'Close search', onclick: () => close(true) }, icon('x'));
  const panel = h('div#gs-panel.gs-panel.hidden', { role: 'listbox' });
  const box = h('div.gs-box', h('span.gs-ico', icon('search')), input, kbd, closeBtn);
  const wrap = h('div.gsearch', box, panel);
  const openBtn = h('button.icon-btn.gs-open', { type: 'button', 'aria-label': 'Search', onclick: () => { wrap.classList.add('open'); input.focus(); } }, icon('search'));

  let timer = null; let ctl = null; let last = null; let sel = -1; let more = {};

  const links = () => [...panel.querySelectorAll('.gs-item[data-go]')];
  const setSel = (i) => {
    const all = links(); if (!all.length) { sel = -1; return; }
    sel = (i + all.length) % all.length;
    all.forEach((a, k) => a.classList.toggle('active', k === sel));
    all[sel].scrollIntoView({ block: 'nearest' });
  };
  function close(clearIt) {
    panel.classList.add('hidden'); input.setAttribute('aria-expanded', 'false'); sel = -1;
    if (clearIt) { input.value = ''; last = null; wrap.classList.remove('open'); input.blur(); }
  }
  const openPanel = () => { panel.classList.remove('hidden'); input.setAttribute('aria-expanded', 'true'); };
  const goTo = (path) => { close(true); go(path); };

  function item(kind, r, term) {
    let path = null; let main; let sub; let side = null; let lead = h('span.gs-tile', icon(GROUPS.find((g) => g.key === kind).icon));
    if (kind === 'projects') {
      path = `/work-requests/${r.public_id || r.id}`;
      main = h('span', h('b.gs-no', mark(r.request_no, term)), ' ', mark(r.title, term));
      sub = [r.brand, r.request_type, r.division, r.requester_name ? `by ${r.requester_name}` : null].filter(Boolean).join(' · ');
      side = h('span.badge.plain.gs-status', r.status_label || r.status);
      return row(); // eslint-disable-line no-use-before-define
    }
    if (kind === 'tasks') {
      path = `/tasks/${r.public_id || r.id}`;
      main = h('span', h('b.gs-no', mark(r.task_no, term)), ' ', mark(r.title, term));
      sub = `${r.request_no} · ${r.request_title}${r.current_revision_no > 1 ? ` · round ${r.current_revision_no}` : ''}`;
      side = h('span.row', { style: { gap: '6px' } }, Number(r.is_internal) && r.status === 'COMPLETED' ? h('span.mchip.c-internal', icon('lock'), Number(r.legacy_closed) ? ' Closed in old D-Map' : ' Done internally') : null, h('span.badge.plain.gs-status', r.status_label || r.status)); // item 153
      return row();
    }
    if (kind === 'files') {
      path = r.task_id ? `/tasks/${r.task_public_id || r.task_id}` : `/work-requests/${r.request_public_id || r.request_id}`;
      main = h('span', mark(r.original_name, term));
      sub = [r.task_no ? `${r.task_no} ${r.task_title}` : `${r.request_no} ${r.request_title}`, size(r.size_bytes)].join(' · ');
      side = h('button.icon-btn.gs-dl', { type: 'button', title: 'Download', 'aria-label': `Download ${r.original_name}`, tabindex: '-1',
        onclick: async (e) => { e.preventDefault(); e.stopPropagation(); try { await download(`/attachments/${r.public_id}/download`, r.original_name); } catch (x) { toastError(x); } } }, icon('download'));
      return row();
    }
    if (kind === 'comments') {
      path = commentPath(r);
      lead = h('span.avatar.sm.gs-av', initials(r.author.name));
      main = h('span', h('b', r.mine ? 'You' : r.author.name), ': ', mark(r.body.replace(/\s+/g, ' '), term));
      sub = `${r.taskNo ? `${r.taskNo} ${r.taskTitle}` : `${r.requestNo} ${r.requestTitle}`}${r.visibility === 'internal' ? ' · internal' : ''}`;
      return row();
    }
    // people
    path = r.canOpen ? (r.me ? '/profile' : `/team/${r.id}`) : null;
    lead = h('span.avatar.sm.gs-av', initials(r.name));
    main = h('span', mark(r.name, term), r.me ? h('span.small.muted', ' (you)') : null);
    sub = [r.designation, r.roles, r.divisions, r.email].filter(Boolean).join(' · ');
    return row();

    function row() {
      const kids = [lead, h('span.gs-text', h('span.gs-main', main), sub ? h('span.gs-sub', mark(sub, term)) : null), side];
      if (!path) return h('div.gs-item.static', kids);
      return h('a.gs-item', { href: href(path), 'data-go': path, role: 'option', onclick: (e) => { e.preventDefault(); goTo(path); } }, kids);
    }
  }

  function paint(res) {
    clear(panel);
    const term = res.q;
    if (!res.total) {
      panel.append(h('div.gs-empty', icon('search'), h('div', h('b', `Nothing found for “${term}”`),
        h('div.small.muted', 'Try a project or task number, a title, a file name, a person or words of a comment.'))));
      openPanel(); return;
    }
    for (const g of GROUPS) {
      const list = res[g.key];
      if (!list.length) continue;
      const head = h('div.gs-head', icon(g.icon), g.label, h('span.gs-count', String(list.length)));
      const sec = h('div.gs-group', head, ...list.map((r) => item(g.key, r, term)));
      if (list.length >= res.limit && !more[g.key]) {
        sec.append(h('button.gs-more', { type: 'button', onclick: async (e) => {
          e.stopPropagation(); more[g.key] = true;
          try { const r = await get('/search', { q: term, type: g.key, limit: 25 }); last[g.key] = r[g.key]; last.total = GROUPS.reduce((s, x) => s + last[x.key].length, 0); paint(last); input.focus(); }
          catch (x) { toastError(x); }
        } }, `Show more ${g.label.toLowerCase()}`, icon('chevronDown')));
      }
      panel.append(sec);
    }
    panel.append(h('div.gs-foot', h('span', h('kbd', '↑'), h('kbd', '↓'), ' move'), h('span', h('kbd', 'Enter'), ' open'), h('span', h('kbd', 'Esc'), ' close')));
    openPanel(); sel = -1;
  }

  async function run() {
    const term = input.value.trim().replace(/\s+/g, ' ');
    if (term.length < 2) { close(false); return; }
    if (ctl) ctl.abort();
    ctl = new AbortController();
    clear(panel).append(h('div.gs-empty', h('div.spinner'), h('div.small.muted', 'Searching…'))); openPanel();
    try {
      const res = await get('/search', { q: term, limit: 6 }, { signal: ctl.signal });
      if (input.value.trim().replace(/\s+/g, ' ') !== term) return;
      more = {}; last = res; paint(res);
    } catch (x) {
      if (x.name === 'AbortError') return;
      clear(panel).append(h('div.gs-empty', icon('alert'), h('div', h('b', 'Search failed'), h('div.small.muted', x.message)))); openPanel();
    }
  }

  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 250); });
  input.addEventListener('focus', () => { if (last && input.value.trim().length >= 2) openPanel(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(sel + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(sel - 1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const all = links(); const a = all[sel >= 0 ? sel : 0];
      if (a) goTo(a.dataset.go); else run();
    } else if (e.key === 'Escape') { close(true); }
  });
  const onDoc = (e) => { if (!wrap.contains(e.target) && !openBtn.contains(e.target)) { close(false); if (!input.value) wrap.classList.remove('open'); } };
  const onKey = (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement && document.activeElement.tagName) || (document.activeElement && document.activeElement.isContentEditable);
    if ((e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey)) { e.preventDefault(); wrap.classList.add('open'); input.focus(); input.select(); }
    else if (e.key === '/' && !typing) { e.preventDefault(); wrap.classList.add('open'); input.focus(); }
  };
  document.addEventListener('mousedown', onDoc);
  document.addEventListener('keydown', onKey);
  const destroy = () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  return { el: wrap, openBtn, destroy, close: () => close(true) };
}
