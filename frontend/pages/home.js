// "My work": what is waiting for me first (new requests, reviews, my tasks), then my pins.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { session, can, kind, refreshSummary } from '../assets/js/core/session.js';
import { requestColumns, requestCard, repeatAction } from './requests.js';
import { taskColumns, taskCard, kindClass } from './tasks.js';
import { itemList, statusBadge } from '../components/list.js';
import { qcPendingBox } from '../components/qc.js';
// item 96: a task in a change round opens that change's own page
const taskLink = (t) => (Number(t.current_revision_no) > 1 && t.change_public_id ? `/tasks/${t.public_id}/v${t.current_revision_no}/changes/${t.change_public_id}` : `/tasks/${t.public_id || t.id}`);

const hello = () => { const hr = new Date().getHours(); return hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening'; };

export default async function home({ el, title }) {
  title('My work');
  const me = session.me;
  const s = (await refreshSummary()) || { myTurn: { workRequests: 0, tasks: 0 }, pinned: 0, unreadNotifications: 0 };
  const waiting = s.myTurn.workRequests + s.myTurn.tasks;
  const k = kind();
  const showTasks = can('task.view');

  el.append(h('section.hero',
    h('div.grow', h('h1', `${hello()}, ${me.name.split(' ')[0]}`),
      h('p', waiting ? `${waiting} ${waiting === 1 ? 'item is' : 'items are'} waiting for you.` : 'Nothing is waiting for you right now. 🎉')),
    can('work_request.create') ? h('a.btn.btn-primary.btn-lg', { href: href('/work-requests/new') }, icon('plus'), 'New request') : null));

  // item 63: completed projects that still need my client feedback (compulsory)
  if (s.feedbackDue) {
    const due = await get('/me/feedback-due').then((x) => x.items).catch(() => []);
    if (due.length) {
      el.append(h('div.warn-box.fb-due', { style: { marginBottom: '16px' } }, icon('alert'),
        h('div', { style: { flex: '1' } }, h('b', `Client feedback needed (${due.length})`), h('div.small', due.slice(0, 3).map((d) => `${d.request_no} ${d.title}`).join(' · '))),
        h('a.btn.btn-sm.btn-primary', { href: href(`/work-requests/${due[0].public_id || due[0].id}`) }, 'Give feedback')));
    }
  }

  // item 47: QC questions about the client waiting for me (managers / artists; never the PMT)
  if (k !== 'pmt') { const qcBox = await qcPendingBox(); if (qcBox) el.append(qcBox); }

  // what is waiting for me: one tab per kind of work, the pending count big on top, one list at a time (user 2026-12-08)
  //   manager / lead / admin -> Requests | Tasks | Changes ;  artist -> Tasks | Changes
  //   PMT -> only Tasks to approve | Changes to approve (no "projects waiting" for the PMT)
  const turn = await get('/tasks', { turn: 'mine', limit: 1 }).catch(() => ({ kinds: { taskTurn: s.myTurn.tasks, changeTurn: 0 } }));
  const kc = turn.kinds || { taskTurn: s.myTurn.tasks, changeTurn: 0 };
  const tabs = [];
  if (k !== 'artist' && k !== 'pmt') tabs.push({ id: 'requests', tone: 'req', label: 'Requests', sub: 'waiting for you', n: s.myTurn.workRequests });
  if (showTasks) {
    tabs.push({ id: 'task', tone: 'task', label: 'Tasks', sub: k === 'pmt' ? 'to approve' : k === 'artist' ? 'to do' : 'waiting for you', n: kc.taskTurn });
    tabs.push({ id: 'change', tone: 'change', label: 'Changes', sub: k === 'pmt' ? 'to approve' : k === 'artist' ? 'to do' : 'waiting for you', n: kc.changeTurn });
  }
  const listFor = (id) => (id === 'requests'
    ? itemList({ pageSize: 10, pinType: 'work-requests', rowAction: repeatAction, load: (p) => get('/work-requests', { ...p, turn: 'mine' }), columns: requestColumns(), card: requestCard,
      link: (r) => `/work-requests/${r.public_id || r.id}`, empty: { icon: 'checkCircle', title: 'All clear 🎉', text: 'No request needs your action.' } })
    : itemList({ pageSize: 10, pinType: 'tasks', load: (p) => get('/tasks', { ...p, turn: 'mine', kind: id }), columns: taskColumns(), card: taskCard,
      rowClass: kindClass, link: taskLink,
      empty: { icon: 'checkCircle', title: 'All clear 🎉', text: id === 'change' ? 'No change needs your action.' : 'No task needs your action.' } }));
  const seeAll = { requests: '/work-requests?view=turn', task: '/tasks?kind=task&view=turn', change: '/tasks?kind=change&view=turn' };
  if (tabs.length) {
    let active = (tabs.find((t) => t.n > 0) || tabs[0]).id;
    const box = h('div');
    const more = h('a.btn.btn-sm.btn-ghost', { href: href(seeAll[active]) }, 'See all', icon('chevronRight'));
    const btns = tabs.map((t) => {
      const b = h('button.work-tab', { type: 'button', role: 'tab', class: `wt-${t.tone}`, 'aria-selected': String(t.id === active) },
        h('b.wt-n', String(t.n)), h('span.wt-l', t.label), h('span.wt-s', t.sub));
      b.addEventListener('click', () => { active = t.id; btns.forEach((x) => x.setAttribute('aria-selected', String(x === b))); more.setAttribute('href', href(seeAll[active])); show(); });
      return b;
    });
    const show = () => { box.replaceChildren(listFor(active).el); };
    el.append(h('div.section-title', h('h2', 'Waiting for you'), h('div.grow'), more),
      h('div.work-tabs', { role: 'tablist', style: { gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` } }, btns), box);
    show();
  }

  // pins
  const pins = await get('/pins').catch(() => ({ workRequests: [], tasks: [] }));
  if (pins.workRequests.length || pins.tasks.length) {
    const box = h('div.list-wrap');
    const cards = [
      ...pins.workRequests.map((r) => pinRow(`/work-requests/${r.public_id || r.id}`, r.title, r.request_no, 'work_request', r.status)),
      ...pins.tasks.map((t) => pinRow(`/tasks/${t.public_id || t.id}`, t.title, `${t.task_no} · ${t.request_no}`, 'task', t.status)),
    ];
    box.append(...cards);
    el.append(h('div.section-title.pin-title', icon('pin'), h('h2', 'Pinned'), h('div.grow')), box);
  }
}

function pinRow(link, t, sub, entity, status) {
  return h('a.item-card.is-pinned', { href: href(link), style: { display: 'flex', gap: '10px', alignItems: 'center' } },
    h('span.pin-mark', icon('pin')),
    h('div', { style: { flex: '1', minWidth: '0' } }, h('div.t', t), h('div.small.light', sub)),
    statusBadge(entity, status));
}
