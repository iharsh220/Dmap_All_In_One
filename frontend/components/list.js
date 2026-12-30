// One list, two looks (D-034): a table on PC and cards on phones (CSS switches at 768px).
// Rows waiting for me get an orange edge + "Your turn"; pinned rows a blue pin and a light blue background (user 2026-12-10).
// The server already sorts: pinned -> my turn -> open -> latest (D-032).
import { h, icon, clear } from '../assets/js/core/dom.js';
import { put, del } from '../assets/js/core/api.js';
import { go, href } from '../assets/js/core/router.js';
import { skeletonRows, empty, errorBox, toast, toastError, modal, initials, fmtDate, dueInfo, refreshPage } from '../assets/js/core/ui.js';
import { refreshSummary, stateOf, kind } from '../assets/js/core/session.js';
import { phaseOf, phaseFromStep, waitingLabel } from '../assets/js/core/phase.js';
import { leaveTag } from './onLeave.js'; // item 169

// item 107: every status on the screens is one of the 9 (Acceptance pending ... On hold). The step code is mapped;
// a row from the server carries its phase (with "Upcoming", which needs the start date).
export const statusBadge = (entity, code, label, phaseKey) => {
  const p = phaseOf(phaseKey) || phaseOf(phaseFromStep(entity, code));
  if (p) return h('span.badge', { class: `b-${p.color}`, title: stateOf(entity, code).label }, p.label);
  const s = stateOf(entity, code);
  return h('span.badge', { class: `b-${s.badge_color || 'gray'}` }, label || s.label);
};
/*
 * Item 144 (user 2026-12-21): the date of a project. Final = the latest deadline of its tasks and changes; before that only the
 * tentative date (from "How urgent"); a scheduled request shows its send day. Late only when the server says so (r.overdue).
 */
export function projectDue(r) {
  if (r.status === 'DRAFT') return r.send_on ? { text: `Sends on ${fmtDate(r.send_on)}`, cls: '' } : null;
  const closed = ['COMPLETED', 'REJECTED', 'CANCELLED'].includes(r.status);
  const day = r.final_deadline || r.due_date;
  if (!day) return null;
  if (!r.final_deadline && !r.overdue) return { text: closed ? fmtDate(day) : `Tentative ${fmtDate(day)}`, cls: '' };
  const d = dueInfo(day, closed);
  // late only when the server says so; "Due tomorrow" (item 215) keeps its note
  return d && d.cls === 'overdue' && !r.overdue && !/today/.test(d.text) ? { text: fmtDate(day), cls: '', date: fmtDate(day) } : d;
}
export const phaseBadge = (entity, row) => statusBadge(entity, row.status, null, row.phase);
// second status: Your turn (whoever must act) or "Waiting on: ..." for the admin, and Overdue
export const turnPill = (on) => (on && kind() !== 'admin' ? h('span.turn-pill', 'Your turn') : null);
// item 120 (user 2026-12-17): one mark per kind of work, the same everywhere: project = folder, task = tick box, change = arrows
const TYPE = { project: ['folder', 'Project'], work_request: ['folder', 'Project'], task: ['checkSquare', 'Task'], change: ['refresh', 'Change'], pin: ['pin', 'Pinned'] };
export const typeMark = (kindKey, { text = false } = {}) => {
  const [ic, label] = TYPE[kindKey] || TYPE.task;
  const k = kindKey === 'work_request' ? 'project' : kindKey;
  return h('span.type-mark', { class: `tm-${k}`, title: label, role: 'img', 'aria-label': label }, icon(ic), text ? h('span.tm-text', label) : null);
};
// item 135: work that I may see in a list but not open (an artist: only projects / tasks where they have / had the work)
export const lockedTag = (text = 'Not your task', tone = 'c-locked') => h('span.mchip', { class: tone, title: 'Only the people working on it (and the managers) can open it' }, icon('lock'), ` ${text}`);
// item 122: migrated rows carry LEG in their number (WR-LEG-, TSK-LEG-, CR-LEG-): a small tag so anyone can tell old data from new
export const oldTag = (no) => (/-LEG-/.test(String(no || ''))
  ? h('span.badge.plain.b-gray', { title: 'Brought over from the old D-Map (migration). Its earlier history may be incomplete.' }, 'Old D-Map') : null);
// item 120: "With" in its own column (Projects page); the status cell then shows only Your turn / Overdue
// item 136 (user 2026-12-21): many names made the column very wide: the first person + "+3"; hover = all names, click = a window with everyone
// "Ravi (Artist), Priya (Manager, on hold)" -> [{ name, role }]
export const withPeople = (text) => String(text || '').replace(/\), /g, ')\n').split('\n').filter(Boolean).map((x) => {
  const m = /^(.*) \(([^()]*)\)$/.exec(x); return m ? { name: m[1], role: m[2] } : { name: x, role: '' };
});
export function moreWith(row) {
  const all = withPeople(row.with);
  if (all.length < 2) return null;
  const b = h('button.with-more', { type: 'button', title: all.map((x) => (x.role ? `${x.name} (${x.role})` : x.name)).join('\n'), 'aria-label': `Show all ${all.length} people` }, `+${all.length - 1}`);
  b.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation(); // the row / card itself opens the project
    modal({ title: `With ${all.length} people now`, body: h('div', row.title ? h('p.small.muted', { style: { margin: '0 0 8px' } }, row.title) : null,
      h('ul.with-list', all.map((x) => h('li', h('span.avatar', initials(x.name)), h('b', x.name), leaveTag(x.name), x.role ? h('span.badge.plain', { class: /on hold/.test(x.role) ? 'b-orange' : 'b-gray' }, x.role) : null)))),
    actions: [{ label: 'Close' }] });
  });
  return b;
}
export const withCell = (row) => {
  if (!row.with || ['completed', 'cancelled'].includes(row.phase)) return h('span.light', '—');
  const [first] = withPeople(row.with);
  return h('div.with-cell', { class: row.with_on_hold ? 'is-hold' : '' },
    h('div.with-top', h('span.with-name', { title: first.name }, first.name), leaveTag(first.name), moreWith(row)), first.role ? h('div.small.muted', first.role) : null); // item 169: leave tag
};
// the same in one line, for cards and the project page: "With: Ravi (Artist)" +3
export const withPill = (row) => {
  const [first] = withPeople(row.with);
  return h('span.with-line', h('span.wait-pill', { title: 'Who has it now' }, `With: ${first.name}${first.role ? ` (${first.role})` : ''}`), leaveTag(first.name), moreWith(row)); // item 169
};

// item 151 / 153 / 154: "Done internally" on every place a task or change is shown (approved by the manager as internal work:
// done inside the creative team, the requester has nothing to check)
// item 156: before the approval it is only a mark of the creative team ("Internal"; the requester does not see the mark)
export const internalTag = (row) => {
  if (!row || !row.is_internal || !Number(row.is_internal)) return null;
  if (row.status !== 'COMPLETED') return kind() === 'pmt' ? null : h('span.mchip.c-internal', { title: 'Marked as internal work: at approval "Internal work" is ticked' }, icon('lock'), ' Internal');
  // item 164: old D-Map work closed without the requester
  if (Number(row.legacy_closed)) return h('span.mchip.c-internal', { title: 'Closed in the old D-Map without sharing it with the requester.' }, icon('lock'), ' Closed in old D-Map');
  return h('span.mchip.c-internal', { title: 'Approved by the manager as internal work. Nothing for the requester to check.' }, icon('lock'), ' Done internally');
};

// item 164 (point 5): a project or a change the old D-Map closed without sharing it with the requester
export const closedOldTag = (row) => (row && Number(row.legacy_closed)
  ? h('span.mchip.c-internal', { title: 'Closed in the old D-Map without sharing it with the requester.' }, icon('lock'), ' Closed in old D-Map') : null);

export function secondPills(row, { withCol = false } = {}) {
  const out = [];
  // item 119 (A9, A10): everyone sees who has it now ("With: Ravi (Artist)"); my own turn stays "Your turn"
  // (also when I put it on hold myself: only I can start it again)
  const closed = ['completed', 'cancelled'].includes(row.phase);
  const tag = internalTag(row) || closedOldTag(row); if (tag) out.push(tag); // item 151; item 164: projects too
  if (kind() !== 'admin' && (row.my_turn || row.with_me)) out.push(h('span.turn-pill', { title: row.with_on_hold ? 'You put it on hold. Start it again when ready.' : null }, row.with_on_hold ? 'Your turn (on hold)' : 'Your turn'));
  else if (!closed && row.with && !withCol) out.push(withPill(row));
  else if (kind() === 'admin' && !withCol) { const w = !closed && waitingLabel(row.waiting_on); if (w) out.push(h('span.wait-pill', `With: ${w}`)); }
  if (row.overdue) out.push(h('span.overdue-pill', { title: row.days_overdue ? `${row.days_overdue} day(s) past the deadline` : 'Past the deadline' }, 'Overdue'));
  return out;
}

export function pinButton(type, row, onChange) {
  const b = h('button.pin-btn', { type: 'button', 'aria-pressed': row.pinned ? 'true' : 'false',
    'aria-label': row.pinned ? 'Unpin' : 'Pin to top', title: row.pinned ? 'Unpin' : 'Pin to top' }, icon('pin'));
  b.addEventListener('click', async (e) => {
    e.preventDefault(); e.stopPropagation();
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on)); b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
    try {
      if (on) await put(`/pins/${type}/${row.id}`); else await del(`/pins/${type}/${row.id}`);
      row.pinned = on;
      toast(on ? 'Pinned: it stays on top of your lists' : 'Unpinned', 'info');
      refreshSummary();
      if (onChange) onChange(on);
      refreshPage(); // item 148: pinned rows move to the top, unpinned ones go back, Home's "Pinned" follows
    } catch (err) { b.setAttribute('aria-pressed', String(!on)); toastError(err); }
  });
  return b;
}

/*
 * itemList({
 *   load: (params) => Promise<{ items, total }>,
 *   columns: [{ label, cell: (row) => Node|string, cls }],
 *   card: (row) => ({ title, sub, badges: [], meta: [], note? }),  note = item 48 next-step line
 *   link: (row) => '/tasks/5', pinType: 'tasks' | 'work-requests',
 *   pageSize, empty: { icon, title, text, action },
 *   rowClass: (row) => 'k-task', onLoad: (res) => {}   (optional)
 *   rowAction: (row) => Node|null   (optional; a small button next to the pin, e.g. Repeat, item 86)
 * }) -> { el, reload() }
 */
export function itemList(cfg) {
  const pageSize = cfg.pageSize || 25;
  let offset = 0; let seq = 0;
  const el = h('div.list-wrap');
  // item 126 (user 2026-12-18): no Prev / Next: the next items load by themselves while scrolling (table and cards, every screen)
  let more = null; // { observer, sentinel, tbody, cards, shown, total, busy }

  async function reload({ keepPage = false, quiet = false } = {}) {
    offset = 0; // the list always starts from the top and grows (keepPage kept for callers)
    void keepPage;
    const my = ++seq;
    stopMore();
    if (!quiet) { clear(el).append(skeletonRows(Math.min(pageSize, 6))); el.setAttribute('aria-busy', 'true'); }
    try {
      const res = await cfg.load({ limit: pageSize, offset });
      if (my !== seq) return;
      if (cfg.onLoad) cfg.onLoad(res);
      draw(res);
    } catch (e) {
      if (my !== seq || e.name === 'AbortError') return;
      clear(el).append(h('div', { style: { padding: '16px' } }, errorBox(e, () => reload({ keepPage: true }))));
    } finally { if (my === seq) el.removeAttribute('aria-busy'); }
  }

  // a pin only flips its button (a reload would jump back to the top of a long list); it moves to the top on the next visit
  const onPin = () => {};
  const pinCell = (row) => (cfg.rowAction ? h('div.pin-acts', pinButton(cfg.pinType, row, onPin), cfg.rowAction(row)) : pinButton(cfg.pinType, row, onPin));
  // item 208: a row the server marks can_open: false is shown, locked ("Not your task"), and does not open
  const locked = (row) => row.can_open === false;
  const rowEl = (row) => {
    if (locked(row)) {
      return h('tr.locked', { class: cfg.rowClass ? cfg.rowClass(row) : '', 'aria-disabled': 'true' },
        cfg.pinType ? h('td.col-pin', lockedTag('Not your task', 'c-grey')) : null,
        cfg.columns.map((c) => h('td', { class: c.cls || '' }, c.cell(row))));
    }
    const tr = h('tr', { class: [row.my_turn ? 'is-turn' : '', row.pinned ? 'is-pinned' : '', cfg.rowClass ? cfg.rowClass(row) : ''].join(' '), tabindex: '0' },
      cfg.pinType ? h('td.col-pin', { class: cfg.rowAction ? 'has-act' : '' }, pinCell(row)) : null,
      cfg.columns.map((c) => h('td', { class: c.cls || '' }, c.cell(row))));
    const open = () => go(cfg.link(row));
    tr.addEventListener('click', (e) => { if (!e.target.closest('button, a')) open(); });
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === tr) open(); });
    return tr;
  };
  const cardEl = (row) => {
    const c = cfg.card(row);
    if (locked(row)) {
      return h('div.item-card.locked', { class: cfg.rowClass ? cfg.rowClass(row) : '', 'aria-disabled': 'true' },
        h('div.top', h('div.t', c.title, c.sub ? h('div.small.light', { style: { fontWeight: 500 } }, c.sub) : null), lockedTag('Not your task', 'c-grey lock-end')),
        h('div.meta', c.badges || [], c.meta || []));
    }
    return h('a.item-card', { href: href(cfg.link(row)), class: [row.my_turn ? 'is-turn' : '', row.pinned ? 'is-pinned' : '', cfg.rowClass ? cfg.rowClass(row) : ''].join(' ') },
      h('div.top', h('div.t', c.title, c.sub ? h('div.small.light', { style: { fontWeight: 500 } }, c.sub) : null),
        cfg.pinType ? pinCell(row) : null),
      h('div.meta', c.badges || [], c.meta || []), c.note || null);
  };

  function draw({ items, total }) {
    clear(el);
    if (!items.length) { el.append(empty((typeof cfg.empty === 'function' ? cfg.empty() : cfg.empty) || { title: 'Nothing here' })); return; }
    const thead = h('thead', h('tr', cfg.pinType ? h('th.col-pin', { class: cfg.rowAction ? 'has-act' : '' }, h('span.sr-only', 'Pin')) : null, cfg.columns.map((c) => h('th', { class: c.cls || '' }, c.label))));
    const tbody = h('tbody', items.map(rowEl));
    const cards = h('div.cards', items.map(cardEl));
    el.append(h('table.table', thead, tbody), cards);
    if (total > items.length) startMore(tbody, cards, items.length, total);
  }

  // ---- load the next items when the end of the list comes into view ----
  function stopMore() { if (more && more.observer) more.observer.disconnect(); more = null; }
  function startMore(tbody, cards, shown, total) {
    const label = h('span');
    const retry = h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: () => loadMore() }, 'Try again');
    retry.style.display = 'none';
    const sentinel = h('div.more-load', { role: 'status', 'aria-live': 'polite' }, h('span.spinner'), label, retry);
    el.append(sentinel);
    more = { tbody, cards, shown, total, busy: false, sentinel, label, retry, seq };
    setLabel();
    if ('IntersectionObserver' in window) {
      more.observer = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) loadMore(); }, { rootMargin: '400px 0px' });
      more.observer.observe(sentinel);
    } else { retry.style.display = ''; retry.textContent = 'Show more'; }
  }
  function setLabel() { if (more) more.label.textContent = ` ${more.shown} of ${more.total} · loading more…`; }
  async function loadMore() {
    const m = more;
    if (!m || m.busy || m.shown >= m.total) return;
    m.busy = true; m.retry.style.display = 'none'; m.sentinel.classList.remove('is-error');
    try {
      const res = await cfg.load({ limit: pageSize, offset: m.shown });
      if (m !== more || m.seq !== seq) return; // the list was reloaded meanwhile
      const items = res.items || [];
      m.total = res.total ?? m.total;
      items.forEach((row) => { m.tbody.append(rowEl(row)); m.cards.append(cardEl(row)); });
      m.shown += items.length;
      if (!items.length || m.shown >= m.total) { stopMore(); m.sentinel.replaceChildren(h('span.light', `All ${m.shown} shown`)); return; }
      setLabel();
    } catch (e) {
      if (m !== more) return;
      m.sentinel.classList.add('is-error'); m.label.textContent = ' Could not load more.'; m.retry.style.display = '';
    } finally { m.busy = false; }
    // still at the bottom (short screen): keep going
    if (m === more && m.sentinel.getBoundingClientRect().top < window.innerHeight + 400) loadMore();
  }
  reload();
  return { el, reload };
}
