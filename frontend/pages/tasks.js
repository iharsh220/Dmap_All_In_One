// Tasks. First choose Tasks (new work, blue) or Changes (work sent back for changes, orange), never mixed
// (user 2026-12-08). Then the tabs: Waiting for me / All / Assigned to me / Pinned. Artists only see their own tasks.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { query, go } from '../assets/js/core/router.js';
import { kind } from '../assets/js/core/session.js';
import { dueInfo, dueView, ago, debounce, fmtDate } from '../assets/js/core/ui.js';
import { itemList, phaseBadge, secondPills, typeMark, withCell } from '../components/list.js';
import { PHASES, filterParams, secondOptions } from '../assets/js/core/phase.js';
import { nextStep } from '../components/nextStep.js';
import { complexityBadge } from '../components/complexity.js';
// item 96: a task in a change round opens that change's own page
const taskLink = (t) => (Number(t.current_revision_no) > 1 && t.change_public_id ? `/tasks/${t.public_id}/v${t.current_revision_no}/changes/${t.change_public_id}` : `/tasks/${t.public_id || t.id}`);

const CLOSED = ['COMPLETED', 'CANCELLED'];

export const taskColumns = ({ withCol = false } = {}) => [
  { label: 'Task', cell: (t) => h('div', h('span.cell-title', kindMark(t), t.title), h('span.cell-sub', `${t.task_no || '—'} · R${t.current_revision_no || 1} · ${t.request_title || t.request_no || ''}`), nextStep('task', t)) },
  { label: 'Status', cell: (t) => h('div.row', { style: { gap: '6px' } }, phaseBadge('task', t), ...secondPills(t, { withCol })) },
  withCol ? { label: 'With', cell: withCell } : null, // item 120: who has it now, in its own column
  { label: 'Complexity', cls: 'nowrap', cell: (t) => complexityBadge(t.complexity) || h('span.light', '—') }, // item 46
  // PMT never sees artist names (the API sends "Creative team"), so the column is just "Team" for them
  { label: kind() === 'pmt' ? 'Team' : 'Artist', cls: 'nowrap', cell: (t) => (t.assignee_name ? h('span', t.assignee_name) : h('span.light', 'Nobody yet')) },
  { label: 'Deadline', cls: 'nowrap', cell: (t) => { const d = dueInfo(t.deadline, CLOSED.includes(t.status)); return d ? dueView(d) : lastDl(t) || h('span.light', '—'); } }, // item 215
  { label: 'Updated', cls: 'nowrap', cell: (t) => h('span.muted', ago(t.updated_at)) },
].filter(Boolean);

// item 119 (C): no deadline in this round (e.g. on hold after a cancelled change): the last one that was set, marked as such
const lastDl = (t) => (t.last_deadline ? h('span.light', { title: 'The last deadline that was set' }, `Last: ${fmtDate(t.last_deadline)}`) : null);
export const taskCard = (t) => {
  const d = dueInfo(t.deadline, CLOSED.includes(t.status));
  return {
    title: [kindMark(t), t.title],
    sub: `${t.task_no || '—'} · R${t.current_revision_no || 1} · ${t.request_title || t.request_no || ''}`,
    badges: [phaseBadge('task', t), ...secondPills(t), complexityBadge(t.complexity)],
    meta: [t.assignee_name ? h('span', icon('user'), ' ', t.assignee_name) : null, d ? dueView(d, icon('calendar', 'small-ico')) : lastDl(t)],
    note: nextStep('task', t),
  };
};

// small coloured mark: blue = task, orange = change (colour only, no "new / mod" words)
export const kindMark = (t) => typeMark(t.kind === 'change' ? 'change' : 'task'); // item 120: icon + colour + label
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

// item 134 (user 2026-12-21): the same tabs on Projects and My work: icon + name + count ("…" until the count is here)
// tabs: [{ id, label, mark? }] -> { el, setCount(id, n) }
export function typedTabs(tabs, active, onPick, label) {
  const btns = tabs.map((t) => {
    const n = h('span.n', '…');
    const b = h('button.tab.tab-typed', { type: 'button', role: 'tab', 'aria-selected': String(t.id === active) }, t.mark ? typeMark(t.mark) : null, t.label, n);
    b.addEventListener('click', () => {
      if (b.getAttribute('aria-selected') === 'true') return;
      btns.forEach((x) => x.b.setAttribute('aria-selected', String(x.b === b))); onPick(t.id);
    });
    return { id: t.id, b, n };
  });
  return { el: h('div.tabs.tabs-typed', { role: 'tablist', 'aria-label': label }, btns.map((x) => x.b)),
    setCount: (id, v) => { const x = btns.find((y) => y.id === id); if (x) x.n.textContent = v === undefined || v === null ? '–' : String(v); },
    select: (id) => btns.forEach((x) => x.b.setAttribute('aria-selected', String(x.id === id))) }; // item 209: pick a tab from outside
}

export function toolbar({ entity, state, placeholder, search, onChange, filters = true }) {
  void entity; // item 107: the same 9 statuses for projects, tasks and changes, plus the second status
  const sel = h('select.select', { 'aria-label': 'Status' }, h('option', { value: '' }, 'All statuses'),
    PHASES.map((p) => h('option', { value: p.key, selected: p.key === state.phase }, p.label)));
  sel.addEventListener('change', () => { state.phase = sel.value; onChange(); });
  const sec = h('select.select', { 'aria-label': 'Second status' }, h('option', { value: '' }, 'Any second status'),
    secondOptions().map((o) => h('option', { value: o.value, selected: o.value === state.second }, o.label)));
  sec.addEventListener('change', () => { state.second = sec.value; onChange(); });
  // item 144 (user 2026-12-21): the requester narrows the Projects page to the projects they asked for
  // item 187 (user 2026-12-28): "Only my projects" is the requester's default (Request status, was My requests + Projects: projects, tasks, changes);
  // "Everyone's projects" = the whole division, as before. Not on Pinned (pins are already your own choice).
  const own = 'owner' in state && kind() === 'pmt' && !state.noOwner ? h('select.select', { 'aria-label': 'Whose projects' },
    h('option', { value: 'me', selected: state.owner === 'me' }, 'Only my projects'), h('option', { value: 'all', selected: state.owner !== 'me' }, 'Everyone\'s projects')) : null;
  if (own) own.addEventListener('change', () => { state.owner = own.value; onChange(); });
  let input = null;
  if (search) {
    input = h('input.input', { type: 'search', placeholder, value: state.q, 'aria-label': 'Search' });
    input.addEventListener('input', debounce(() => { state.q = input.value.trim(); onChange(); }, 350));
  }
  // item 119 (D3): Creative Head / admin / a manager of several verticals: filter by vertical and manager (only when there is a choice)
  const more = h('span.toolbar-more', { style: { display: 'contents' } });
  if (filters && !['pmt', 'artist'].includes(kind())) {
    get('/work-requests/filter-options').then((o) => {
      const pick = (label, list, key, min = 2) => {
        if (!list || list.length < min) return null;
        const s = h('select.select', { 'aria-label': label }, h('option', { value: '' }, `All ${label.toLowerCase()}s`),
          list.map((x) => h('option', { value: String(x.id), selected: String(x.id) === String(state[key] || '') }, x.name)));
        s.addEventListener('change', () => { state[key] = s.value; onChange(); });
        return s;
      };
      // item 204 (user 2026-12-29 point 13): the creative manager narrows the list to one creative user of their team
      more.append(...[pick('Vertical', o.divisions, 'divisionId'), pick('Manager', o.managers, 'managerId'),
        'memberId' in state ? pick('Creative user', o.members, 'memberId', 1) : null].filter(Boolean));
    }).catch(() => { /* filters are extra: the list works without them */ });
  }
  // item 120: a tab that already says what it holds (e.g. "Acceptance pending") shows only the search box
  return h('div.toolbar', search ? h('div.input-icon.search', icon('search'), input) : null, own, filters ? sel : null, filters ? sec : null, filters ? more : null);
}

// item 120 (user 2026-12-17): the Tasks list moved into Projects (tabs Projects / Tasks / Changes); old links still work
export default async function tasks() {
  const q = query();
  const kindKey = q.get('kind') === 'change' ? 'change' : 'task';
  const keep = ['phase', 'second', 'q'].filter((k) => q.get(k)).map((k) => `&${k}=${encodeURIComponent(q.get(k))}`).join('');
  const turn = q.get('view') === 'turn' && !q.get('second') ? '&second=turn' : '';
  return go(`/projects?tab=${kindKey}${keep}${turn}`, { replace: true });
}
