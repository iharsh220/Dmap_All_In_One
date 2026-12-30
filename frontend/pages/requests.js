// Requests ("Request status" for the requester; item 189, was "My requests"). Item 120: tabs Acceptance pending / Accepted / All / Pinned; filters only on All.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href, go, query, setQuery } from '../assets/js/core/router.js';
import { canStartProject, newLabel, session, can, kind } from '../assets/js/core/session.js';
import { prio, ago, dueView } from '../assets/js/core/ui.js';
import { itemList, projectDue, phaseBadge, secondPills, typeMark, withCell } from '../components/list.js';
import { filterParams } from '../assets/js/core/phase.js';
import { nextStep } from '../components/nextStep.js';
import { tabsBar, toolbar } from './tasks.js';

// item 86 (user 2026-12-14): "Repeat" next to the pin in the projects list (whoever may raise requests)
export const repeatAction = (r) => (canStartProject() && r.status !== 'DRAFT' && r.public_id
  ? h('button.pin-btn.repeat-row', { type: 'button', title: `Repeat: new request like ${r.request_no || 'this one'}`, 'aria-label': `Repeat ${r.request_no || 'this project'}`,
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); go(`/work-requests/new?repeat=${r.public_id}`); } }, icon('copy')) : null);

export const requestColumns = ({ withCol = false } = {}) => [
  { label: 'Request', cell: (r) => h('div', h('span.cell-title', typeMark('project'), r.title), h('span.cell-sub', `${r.request_no || '—'} · ${r.request_type || 'No type'}`), nextStep('work_request', r)) },
  { label: 'Status', cell: (r) => h('div.row', { style: { gap: '6px' } }, phaseBadge('work_request', r), ...secondPills(r, { withCol })) },
  withCol ? { label: 'With', cell: withCell } : null, // item 120
  { label: 'Requested by', cls: 'nowrap', cell: (r) => h('div', h('div', r.requester_name || '—'), h('span.cell-sub', r.handling_division || '')) },
  { label: 'Urgency', cell: (r) => prio(r.priority) },
  { label: 'Final deadline', cls: 'nowrap', cell: (r) => { const d = projectDue(r); return d ? dueView(d) : h('span.light', '—'); } }, // item 215
  { label: 'Updated', cls: 'nowrap', cell: (r) => h('span.muted', ago(r.updated_at || r.created_at)) },
].filter(Boolean);

export const requestCard = (r) => {
  const d = projectDue(r);
  return {
    title: [typeMark('project'), r.title],
    sub: `${r.request_no || '—'} · ${r.requester_name || ''}`,
    badges: [phaseBadge('work_request', r), ...secondPills(r)],
    note: nextStep('work_request', r),
    meta: [prio(r.priority), d ? dueView(d, icon('calendar', 'small-ico')) : null, r.request_type ? h('span', r.request_type) : null],
  };
};

// item 120 (user 2026-12-17): the tab says what is in it, so the status filters show only on "All"
const PENDING = 'acceptance_pending,details_needed';
const ACCEPTED = 'accepted,upcoming,in_progress,under_review,on_hold';
export default async function requests({ el, title }) {
  const pmt = kind() === 'pmt';
  title(pmt ? 'Request status' : 'Requests');
  const q = query();
  const s = session.summary || { myTurn: {}, pinned: 0 };
  const tabs = [
    { id: 'pending', label: 'Acceptance pending' }, // item 222: its count comes from its own rows (below)
    { id: 'accepted', label: 'Accepted' },
    ...(pmt ? [{ id: 'scheduled', label: 'Scheduled' }] : []), // item 144
    { id: 'all', label: 'All' },
    { id: 'pinned', label: 'Pinned', count: s.pinned },
  ];
  const old = { turn: 'pending', mine: 'all' }[q.get('view')] || q.get('view');
  const state = { view: tabs.some((t) => t.id === old) ? old : 'pending', phase: q.get('phase') || '', second: q.get('second') || '', q: q.get('q') || '',
    divisionId: q.get('divisionId') || '', managerId: q.get('managerId') || '',
    // item 187 (user 2026-12-28): a requester sees only the requests they raised at first; "Everyone's projects" = the division
    owner: pmt ? (q.get('owner') === 'all' ? 'all' : 'me') : undefined };
  if (!pmt) delete state.owner;

  const params = () => {
    const base = { q: state.q, divisionId: state.divisionId || undefined, managerId: state.managerId || undefined,
      owner: state.owner === 'me' && state.view !== 'pinned' ? 'me' : undefined };
    if (state.view === 'pending') return { ...base, phase: PENDING };
    if (state.view === 'accepted') return { ...base, phase: ACCEPTED };
    if (state.view === 'scheduled') return { ...base, phase: 'scheduled' };
    if (state.view === 'pinned') return { ...base, pinned: 'true' };
    return { ...base, ...filterParams(state), turn: state.second === 'turn' ? 'mine' : undefined };
  };
  const list = itemList({
    pinType: 'work-requests', rowAction: repeatAction, columns: requestColumns(), card: requestCard, link: (r) => `/work-requests/${r.public_id || r.id}`,
    load: (p) => get('/work-requests', { ...p, ...params() }),
    empty: () => ({
      icon: state.view === 'pinned' ? 'pin' : 'inbox',
      title: state.view === 'pending' ? 'All clear 🎉' : 'Nothing here',
      text: state.view === 'pending' ? (pmt ? 'Nothing of yours waits for a manager.' : 'No new request waits for acceptance.')
        : state.view === 'scheduled' ? 'To send a request later, choose "On a later day" at the end of the request form.'
        : state.view === 'pinned' ? 'Tap the pin on any request to keep it here.' : 'Try another tab or remove the filters.',
      action: canStartProject() ? h('a.btn.btn-primary', { href: href('/work-requests/new') }, icon('plus'), newLabel()) : null,
    }),
  });
  const bar = h('div');
  const paintBar = () => { state.noOwner = state.view === 'pinned'; bar.replaceChildren(toolbar({ entity: 'work_request', state, placeholder: 'Search project, project no., brand or PMT name…', search: true, onChange: reload, filters: state.view === 'all' })); };
  const reload = () => {
    setQuery({ view: state.view, phase: state.view === 'all' ? state.phase : '', second: state.view === 'all' ? state.second : '', q: state.q, owner: state.owner === 'all' ? 'all' : '' });
    list.reload();
  };

  const tabBar = tabsBar(tabs, state.view, (id) => { state.view = id; paintBar(); reload(); });
  // item 222 (user 2026-12-31, manager Prashant Khade): the "Acceptance pending" count = the rows of that tab. Before it was the
  // "your turn" number, which also counts accepted projects that still need tasks (they are in the Accepted tab): 2 shown, 1 row.
  if (!pmt) {
    get('/work-requests', { phase: PENDING, limit: 1 }).then((r) => {
      const b = tabBar.querySelector('.tab'); // the first tab = Acceptance pending
      if (!b) return;
      b.querySelector('.n')?.remove();
      const n = Number(r.total) || 0;
      b.classList.toggle('turn', n > 0);
      if (n) b.append(h('span.n', String(n)));
    }).catch(() => { /* the tab keeps no count */ });
  }

  el.append(
    h('div.page-head', h('div.grow', h('h1', pmt ? 'Request status' : 'Requests'),
      h('p', pmt ? 'Where your requests are: Acceptance pending = a manager still has to take it on; Accepted = the team has it. Choose "Everyone\'s projects" to see your division.' : 'New projects for your team. Accept them, send them back for details, or move them.')),
    canStartProject() ? h('a.btn.btn-primary.desktop-only', { href: href('/work-requests/new') }, icon('plus'), newLabel()) : null),
    tabBar,
    bar, list.el);
  paintBar();
}
