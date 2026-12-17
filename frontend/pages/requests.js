// Work requests ("Projects" for PMT). Tabs: Waiting for me / All / Raised by me / Pinned.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href, go, query, setQuery } from '../assets/js/core/router.js';
import { canStartProject, newLabel, session, can, kind } from '../assets/js/core/session.js';
import { dueInfo, prio, ago } from '../assets/js/core/ui.js';
import { itemList, phaseBadge, secondPills } from '../components/list.js';
import { filterParams } from '../assets/js/core/phase.js';
import { nextStep } from '../components/nextStep.js';
import { tabsBar, toolbar } from './tasks.js';

// item 86 (user 2026-12-14): "Repeat" next to the pin in the projects list (whoever may raise requests)
export const repeatAction = (r) => (canStartProject() && r.status !== 'DRAFT' && r.public_id
  ? h('button.pin-btn.repeat-row', { type: 'button', title: `Repeat: new request like ${r.request_no || 'this one'}`, 'aria-label': `Repeat ${r.request_no || 'this project'}`,
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); go(`/work-requests/new?repeat=${r.public_id}`); } }, icon('copy')) : null);

const CLOSED = ['COMPLETED', 'REJECTED', 'CANCELLED'];

export const requestColumns = () => [
  { label: 'Request', cell: (r) => h('div', h('span.cell-title', r.title), h('span.cell-sub', `${r.request_no || '—'} · ${r.request_type || 'No type'}`), nextStep('work_request', r)) },
  { label: 'Status', cell: (r) => h('div.row', { style: { gap: '6px' } }, phaseBadge('work_request', r), ...secondPills(r)) },
  { label: 'Requested by', cls: 'nowrap', cell: (r) => h('div', h('div', r.requester_name || '—'), h('span.cell-sub', r.handling_division || '')) },
  { label: 'Priority', cell: (r) => prio(r.priority) },
  { label: 'Due', cls: 'nowrap', cell: (r) => { const d = dueInfo(r.due_date, CLOSED.includes(r.status)); return d ? h('span', { class: d.cls }, d.text) : h('span.light', '—'); } },
  { label: 'Updated', cls: 'nowrap', cell: (r) => h('span.muted', ago(r.updated_at || r.created_at)) },
];

export const requestCard = (r) => {
  const d = dueInfo(r.due_date, CLOSED.includes(r.status));
  return {
    title: r.title,
    sub: `${r.request_no || '—'} · ${r.requester_name || ''}`,
    badges: [phaseBadge('work_request', r), ...secondPills(r)],
    note: nextStep('work_request', r),
    meta: [prio(r.priority), d ? h('span', { class: d.cls }, icon('calendar', 'small-ico'), ' ', d.text) : null, r.request_type ? h('span', r.request_type) : null],
  };
};

export default async function requests({ el, title }) {
  const pmt = kind() === 'pmt';
  title(pmt ? 'Projects' : 'Requests');
  const q = query();
  const s = session.summary || { myTurn: {}, pinned: 0 };
  const tabs = [
    { id: 'turn', label: 'Waiting for me', count: s.myTurn.workRequests, turn: true },
    { id: 'all', label: 'All' },
    canStartProject() ? { id: 'mine', label: 'Raised by me' } : null,
    { id: 'pinned', label: 'Pinned', count: s.pinned },
  ].filter(Boolean);
  const state = { view: q.get('view') || (s.myTurn.workRequests ? 'turn' : 'all'), phase: q.get('phase') || '', second: q.get('second') || '', q: q.get('q') || '' };

  const list = itemList({
    pinType: 'work-requests', rowAction: repeatAction, columns: requestColumns(), card: requestCard, link: (r) => `/work-requests/${r.public_id || r.id}`,
    load: (p) => get('/work-requests', { ...p, ...filterParams(state), q: state.q,
      turn: state.view === 'turn' || state.second === 'turn' ? 'mine' : undefined, mine: state.view === 'mine' ? 'true' : undefined, pinned: state.view === 'pinned' ? 'true' : undefined }),
    empty: () => ({
      icon: state.view === 'pinned' ? 'pin' : 'inbox',
      title: state.view === 'turn' ? 'All clear 🎉' : 'Nothing here',
      text: state.view === 'turn' ? 'Nothing to do here right now.' : state.view === 'pinned' ? 'Tap the pin on any request to keep it here.' : 'Try another tab or remove the filters.',
      action: canStartProject() ? h('a.btn.btn-primary', { href: href('/work-requests/new') }, icon('plus'), newLabel()) : null,
    }),
  });
  const reload = () => { setQuery({ view: state.view, phase: state.phase, second: state.second, q: state.q }); list.reload(); };

  el.append(
    h('div.page-head', h('div.grow', h('h1', pmt ? 'Projects' : 'Requests'),
      h('p', 'What waits for you is always on top. Press the pin to keep something at the top.')),
    canStartProject() ? h('a.btn.btn-primary.desktop-only', { href: href('/work-requests/new') }, icon('plus'), newLabel()) : null),
    tabsBar(tabs, state.view, (id) => { state.view = id; reload(); }),
    toolbar({ entity: 'work_request', state, placeholder: 'Search title, brand, description…', search: true, onChange: reload }),
    list.el);
}
