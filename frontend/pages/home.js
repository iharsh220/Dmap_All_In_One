// "My work": what is waiting for me first (new requests, reviews, my tasks), then my pins.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { session, can, kind, refreshSummary } from '../assets/js/core/session.js';
import { requestColumns, requestCard } from './requests.js';
import { taskColumns, taskCard } from './tasks.js';
import { itemList, statusBadge } from '../components/list.js';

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
      h('p', waiting ? `${waiting} ${waiting === 1 ? 'item is' : 'items are'} waiting for you. They are at the top of every list.` : 'Nothing is waiting for you right now. 🎉')),
    can('work_request.create') ? h('a.btn.btn-primary.btn-lg', { href: href('/work-requests/new') }, icon('plus'), 'New request') : null));

  el.append(h('div.tiles',
    k === 'artist' ? null : tile('turn', 'inbox', s.myTurn.workRequests, k === 'pmt' ? 'Projects need you' : 'Requests need you', '/work-requests?view=turn'),
    showTasks ? tile('turn', 'tasks', s.myTurn.tasks, k === 'artist' ? 'Tasks to do' : 'Tasks need you', '/tasks?view=turn') : null,
    tile('pin', 'star', s.pinned, 'Pinned', '/work-requests?view=pinned'),
    tile('', 'bell', s.unreadNotifications, 'Unread updates', null),
    k === 'artist' ? tile('ok', 'checkCircle', '→', 'All my tasks', '/tasks?view=all') : null));

  // waiting for me: tasks first for artists, requests first for everyone else
  const blocks = [];
  const reqBlock = () => section(k === 'pmt' ? 'Projects waiting for you' : 'Requests waiting for you', '/work-requests?view=turn',
    itemList({ pageSize: 5, pinType: 'work-requests', load: (p) => get('/work-requests', { ...p, turn: 'mine' }), columns: requestColumns(), card: requestCard,
      link: (r) => `/work-requests/${r.id}`, empty: { icon: 'checkCircle', title: 'All clear', text: 'No request needs your action.' } }));
  const taskBlock = () => section(k === 'artist' ? 'Your tasks' : 'Tasks waiting for you', '/tasks?view=turn',
    itemList({ pageSize: 5, pinType: 'tasks', load: (p) => get('/tasks', { ...p, turn: 'mine' }), columns: taskColumns(), card: taskCard,
      link: (t) => `/tasks/${t.id}`, empty: { icon: 'checkCircle', title: 'All clear', text: 'No task needs your action.' } }));
  if (k === 'artist') blocks.push(taskBlock()); else { blocks.push(reqBlock()); if (showTasks) blocks.push(taskBlock()); }
  el.append(...blocks);

  // pins
  const pins = await get('/pins').catch(() => ({ workRequests: [], tasks: [] }));
  if (pins.workRequests.length || pins.tasks.length) {
    const box = h('div.list-wrap');
    const cards = [
      ...pins.workRequests.map((r) => pinRow(`/work-requests/${r.id}`, r.title, r.request_no, 'work_request', r.status)),
      ...pins.tasks.map((t) => pinRow(`/tasks/${t.id}`, t.title, `${t.task_no} · ${t.request_no}`, 'task', t.status)),
    ];
    box.append(...cards);
    el.append(h('div.section-title', icon('star'), h('h2', 'Pinned'), h('div.grow')), box);
  }
}

function tile(cls, ic, n, label, link) {
  const inner = [h('div.ico', icon(ic)), h('div', h('b', String(n)), h('span', label))];
  return link ? h('a.tile', { class: cls, href: href(link) }, inner) : h('div.tile', { class: cls }, inner);
}

function section(text, link, list) {
  return h('div', h('div.section-title', h('h2', text), h('div.grow'), h('a.btn.btn-sm.btn-ghost', { href: href(link) }, 'See all', icon('chevronRight'))), list.el);
}

function pinRow(link, t, sub, entity, status) {
  return h('a.item-card.is-pinned', { href: href(link), style: { display: 'flex', gap: '10px', alignItems: 'center' } },
    h('span', { style: { color: '#f0a800' } }, icon('star')),
    h('div', { style: { flex: '1', minWidth: '0' } }, h('div.t', t), h('div.small.light', sub)),
    statusBadge(entity, status));
}
