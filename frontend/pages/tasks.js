// Tasks. Tabs: Waiting for me / All / Assigned to me / Pinned. Artists only ever see their own tasks.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { query, setQuery } from '../assets/js/core/router.js';
import { session, can, isArtist } from '../assets/js/core/session.js';
import { dueInfo, ago, debounce } from '../assets/js/core/ui.js';
import { itemList, statusBadge, turnPill } from '../components/list.js';

const CLOSED = ['COMPLETED', 'CANCELLED'];

export const taskColumns = () => [
  { label: 'Task', cell: (t) => h('div', h('span.cell-title', t.title), h('span.cell-sub', `${t.task_no || '—'} · R${t.current_revision_no || 1} · ${t.request_title || t.request_no || ''}`)) },
  { label: 'Status', cell: (t) => h('div.row', { style: { gap: '6px' } }, statusBadge('task', t.status, t.status_label), turnPill(t.my_turn)) },
  { label: 'Artist', cls: 'nowrap', cell: (t) => (t.assignee_name ? h('span', t.assignee_name) : h('span.light', 'Not assigned')) },
  { label: 'Deadline', cls: 'nowrap', cell: (t) => { const d = dueInfo(t.deadline, CLOSED.includes(t.status)); return d ? h('span', { class: d.cls }, d.text) : h('span.light', '—'); } },
  { label: 'Updated', cls: 'nowrap', cell: (t) => h('span.muted', ago(t.updated_at)) },
];

export const taskCard = (t) => {
  const d = dueInfo(t.deadline, CLOSED.includes(t.status));
  return {
    title: t.title,
    sub: `${t.task_no || '—'} · R${t.current_revision_no || 1} · ${t.request_title || t.request_no || ''}`,
    badges: [statusBadge('task', t.status, t.status_label), turnPill(t.my_turn)],
    meta: [t.assignee_name ? h('span', icon('user'), ' ', t.assignee_name) : null, d ? h('span', { class: d.cls }, d.text) : null],
  };
};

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
  const states = (session.workflow ? session.workflow.states : []).filter((s) => s.entity_type === entity);
  const sel = h('select.select', { 'aria-label': 'Status' }, h('option', { value: '' }, 'All statuses'),
    states.map((s) => h('option', { value: s.code, selected: s.code === state.status }, s.label)));
  sel.addEventListener('change', () => { state.status = sel.value; onChange(); });
  let input = null;
  if (search) {
    input = h('input.input', { type: 'search', placeholder, value: state.q, 'aria-label': 'Search' });
    input.addEventListener('input', debounce(() => { state.q = input.value.trim(); onChange(); }, 350));
  }
  return h('div.toolbar', search ? h('div.input-icon.search', icon('search'), input) : null, sel);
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
  const state = { view: q.get('view') || (s.myTurn.tasks ? 'turn' : 'all'), status: q.get('status') || '' };
  const list = itemList({
    pinType: 'tasks', columns: taskColumns(), card: taskCard, link: (t) => `/tasks/${t.id}`,
    load: (p) => get('/tasks', { ...p, status: state.status, turn: state.view === 'turn' ? 'mine' : undefined,
      mine: state.view === 'mine' ? 'true' : undefined, pinned: state.view === 'pinned' ? 'true' : undefined }),
    empty: () => ({ icon: state.view === 'pinned' ? 'star' : 'tasks', title: state.view === 'turn' ? 'All clear 🎉' : 'Nothing here',
      text: state.view === 'turn' ? 'No task needs your action right now.' : 'Try another tab or clear the filter.' }),
  });
  const reload = () => { setQuery({ view: state.view, status: state.status }); list.reload(); };
  el.append(
    h('div.page-head', h('div.grow', h('h1', 'Tasks'), h('p', 'Your next step is always on top. Pin the tasks you are working on.'))),
    tabsBar(tabs, state.view, (id) => { state.view = id; reload(); }),
    toolbar({ entity: 'task', state, onChange: reload }),
    list.el);
}
