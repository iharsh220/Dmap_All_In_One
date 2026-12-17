// Tasks. First choose Tasks (new work, blue) or Changes (work sent back for changes, orange), never mixed
// (user 2026-12-08). Then the tabs: Waiting for me / All / Assigned to me / Pinned. Artists only see their own tasks.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { query, setQuery } from '../assets/js/core/router.js';
import { session, can, isArtist, kind } from '../assets/js/core/session.js';
import { dueInfo, ago, debounce, fmtDate } from '../assets/js/core/ui.js';
import { itemList, phaseBadge, secondPills } from '../components/list.js';
import { PHASES, filterParams, secondOptions } from '../assets/js/core/phase.js';
import { nextStep } from '../components/nextStep.js';
import { complexityBadge } from '../components/complexity.js';
// item 96: a task in a change round opens that change's own page
const taskLink = (t) => (Number(t.current_revision_no) > 1 && t.change_public_id ? `/tasks/${t.public_id}/v${t.current_revision_no}/changes/${t.change_public_id}` : `/tasks/${t.public_id || t.id}`);

const CLOSED = ['COMPLETED', 'CANCELLED'];

export const taskColumns = () => [
  { label: 'Task', cell: (t) => h('div', h('span.cell-title', kindMark(t), t.title), h('span.cell-sub', `${t.task_no || '—'} · R${t.current_revision_no || 1} · ${t.request_title || t.request_no || ''}`), nextStep('task', t)) },
  { label: 'Status', cell: (t) => h('div.row', { style: { gap: '6px' } }, phaseBadge('task', t), ...secondPills(t)) },
  { label: 'Complexity', cls: 'nowrap', cell: (t) => complexityBadge(t.complexity) || h('span.light', '—') }, // item 46
  // PMT never sees artist names (the API sends "Creative team"), so the column is just "Team" for them
  { label: kind() === 'pmt' ? 'Team' : 'Artist', cls: 'nowrap', cell: (t) => (t.assignee_name ? h('span', t.assignee_name) : h('span.light', 'Nobody yet')) },
  { label: 'Deadline', cls: 'nowrap', cell: (t) => { const d = dueInfo(t.deadline, CLOSED.includes(t.status)); return d ? h('span', { class: d.cls }, d.text) : lastDl(t) || h('span.light', '—'); } },
  { label: 'Updated', cls: 'nowrap', cell: (t) => h('span.muted', ago(t.updated_at)) },
];

// item 119 (C): no deadline in this round (e.g. on hold after a cancelled change): the last one that was set, marked as such
const lastDl = (t) => (t.last_deadline ? h('span.light', { title: 'The last deadline that was set' }, `Last: ${fmtDate(t.last_deadline)}`) : null);
export const taskCard = (t) => {
  const d = dueInfo(t.deadline, CLOSED.includes(t.status));
  return {
    title: [kindMark(t), t.title],
    sub: `${t.task_no || '—'} · R${t.current_revision_no || 1} · ${t.request_title || t.request_no || ''}`,
    badges: [phaseBadge('task', t), ...secondPills(t), complexityBadge(t.complexity)],
    meta: [t.assignee_name ? h('span', icon('user'), ' ', t.assignee_name) : null, d ? h('span', { class: d.cls }, d.text) : lastDl(t)],
    note: nextStep('task', t),
  };
};

// small coloured mark: blue = task, orange = change (colour only, no "new / mod" words)
export const kindMark = (t) => h('span.kind-mark', { class: `km-${t.kind || 'task'}`, title: t.kind === 'change' ? 'Change' : 'Task', 'aria-hidden': 'true' });
export const kindClass = (t) => `k-${t.kind || 'task'}`;

// Tasks | Changes switch with counts; a dot when something there waits for me
export function kindSwitch(active, onPick) {
  const mk = (id, label) => {
    const b = h('button.kind-btn', { type: 'button', class: `kb-${id}`, 'aria-pressed': String(id === active) },
      h('span.kb-label', label), h('span.kb-n', '·'), h('span.kb-dot', { hidden: true, title: 'New for you' }));
    b.addEventListener('click', () => { if (b.getAttribute('aria-pressed') === 'true') return;
      btns.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); onPick(id); });
    return b;
  };
  const btns = [mk('task', 'Tasks'), mk('change', 'Changes')];
  const el = h('div.kind-switch', { role: 'group', 'aria-label': 'Tasks or changes' }, btns);
  const set = (k) => {
    if (!k) return;
    const [bt, bc] = btns;
    bt.querySelector('.kb-n').textContent = String(k.task); bc.querySelector('.kb-n').textContent = String(k.change);
    bt.querySelector('.kb-dot').hidden = !k.taskTurn; bc.querySelector('.kb-dot').hidden = !k.changeTurn;
  };
  return { el, set };
}

export function tabsBar(tabs, active, onPick) {
  const bar = h('div.tabs', { role: 'tablist' });
  const btns = tabs.map((t) => {
    const b = h('button.tab', { type: 'button', role: 'tab', 'aria-selected': String(t.id === active), class: t.turn ? 'turn' : '' },
      t.label, t.count ? h('span.n', String(t.count)) : null);
    b.addEventListener('click', () => { btns.forEach((x) => x.setAttribute('aria-selected', String(x === b))); onPick(t.id); });
    return b;
  });
  bar.append(...btns);
  return bar;
}

export function toolbar({ entity, state, placeholder, search, onChange }) {
  void entity; // item 107: the same 9 statuses for projects, tasks and changes, plus the second status
  const sel = h('select.select', { 'aria-label': 'Status' }, h('option', { value: '' }, 'All statuses'),
    PHASES.map((p) => h('option', { value: p.key, selected: p.key === state.phase }, p.label)));
  sel.addEventListener('change', () => { state.phase = sel.value; onChange(); });
  const sec = h('select.select', { 'aria-label': 'Second status' }, h('option', { value: '' }, 'Any second status'),
    secondOptions().map((o) => h('option', { value: o.value, selected: o.value === state.second }, o.label)));
  sec.addEventListener('change', () => { state.second = sec.value; onChange(); });
  let input = null;
  if (search) {
    input = h('input.input', { type: 'search', placeholder, value: state.q, 'aria-label': 'Search' });
    input.addEventListener('input', debounce(() => { state.q = input.value.trim(); onChange(); }, 350));
  }
  // item 119 (D3): Creative Head / admin / a manager of several verticals: filter by vertical and manager (only when there is a choice)
  const more = h('span.toolbar-more', { style: { display: 'contents' } });
  if (!['pmt', 'artist'].includes(kind())) {
    get('/work-requests/filter-options').then((o) => {
      const pick = (label, list, key) => {
        if (!list || list.length < 2) return null;
        const s = h('select.select', { 'aria-label': label }, h('option', { value: '' }, `All ${label.toLowerCase()}s`),
          list.map((x) => h('option', { value: String(x.id), selected: String(x.id) === String(state[key] || '') }, x.name)));
        s.addEventListener('change', () => { state[key] = s.value; onChange(); });
        return s;
      };
      more.append(...[pick('Vertical', o.divisions, 'divisionId'), pick('Manager', o.managers, 'managerId')].filter(Boolean));
    }).catch(() => { /* filters are extra: the list works without them */ });
  }
  return h('div.toolbar', search ? h('div.input-icon.search', icon('search'), input) : null, sel, sec, more);
}

export default async function tasks({ el, title }) {
  title('Tasks');
  const q = query();
  const s = session.summary || { myTurn: {}, pinned: 0 };
  const tabs = [
    { id: 'turn', label: isArtist() ? 'To do' : 'Waiting for me', count: s.myTurn.tasks, turn: true },
    { id: 'all', label: 'All' },
    can('task.accept') && !isArtist() ? { id: 'mine', label: 'Assigned to me' } : null,
    { id: 'pinned', label: 'Pinned' },
  ].filter(Boolean);
  const state = { kind: q.get('kind') === 'change' ? 'change' : 'task', view: q.get('view') || (s.myTurn.tasks ? 'turn' : 'all'), phase: q.get('phase') || '', second: q.get('second') || '' };
  const ks = kindSwitch(state.kind, (k) => { state.kind = k; reload(); });
  const list = itemList({
    pinType: 'tasks', columns: taskColumns(), card: taskCard, link: taskLink, rowClass: kindClass,
    onLoad: (res) => ks.set(res.kinds),
    load: (p) => get('/tasks', { ...p, kind: state.kind, ...filterParams(state), turn: state.view === 'turn' || state.second === 'turn' ? 'mine' : undefined,
      mine: state.view === 'mine' ? 'true' : undefined, pinned: state.view === 'pinned' ? 'true' : undefined }),
    empty: () => ({ icon: state.view === 'pinned' ? 'pin' : 'tasks', title: state.view === 'turn' ? 'All clear 🎉' : 'Nothing here',
      text: state.view === 'turn' ? `No ${state.kind === 'change' ? 'change' : 'task'} waits for you right now.` : 'Try another tab or remove the filter.' }),
  });
  const reload = () => { setQuery({ kind: state.kind, view: state.view, phase: state.phase, second: state.second }); list.reload(); };
  el.append(
    h('div.page-head', h('div.grow', h('h1', 'Tasks'), h('p', 'Tasks = new work. Changes = work sent back for changes. Your next step is always on top.'))),
    ks.el,
    tabsBar(tabs, state.view, (id) => { state.view = id; reload(); }),
    toolbar({ entity: 'task', state, onChange: reload }),
    list.el);
}
