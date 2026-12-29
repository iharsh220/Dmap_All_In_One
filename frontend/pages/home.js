// "My work": what is waiting for me first (new requests, reviews, my tasks), then my pins.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { canStartProject, newLabel, session, can, kind, refreshSummary } from '../assets/js/core/session.js';
import { requestColumns, requestCard, repeatAction } from './requests.js';
import { taskColumns, taskCard, kindClass } from './tasks.js';
import { itemList, statusBadge, typeMark, internalTag } from '../components/list.js';
import { qcPendingBox } from '../components/qc.js';
import { feedbackDueBox } from '../components/feedback.js';
import { awayCard } from '../components/away.js';
import { pinnedSection } from '../components/pinned.js';
import { giveAgain } from '../components/actions.js';
import { modal, toastError, ago, fmtDate, refreshPage } from '../assets/js/core/ui.js';
import { PMT_SIMPLE } from '../assets/js/core/features.js';
// item 96: a task in a change round opens that change's own page
const taskLink = (t) => (Number(t.current_revision_no) > 1 && t.change_public_id ? `/tasks/${t.public_id}/v${t.current_revision_no}/changes/${t.change_public_id}` : `/tasks/${t.public_id || t.id}`);

const hello = () => { const hr = new Date().getHours(); return hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening'; };

export default async function home({ el, title }) {
  title('Home'); // item 120: Home = what needs my attention; My work = only what is given to me
  const me = session.me;
  const s = (await refreshSummary()) || { myTurn: { workRequests: 0, tasks: 0 }, pinned: 0, unreadNotifications: 0 };
  const waiting = s.myTurn.workRequests + s.myTurn.tasks;
  const k = kind();
  const showTasks = can('task.view');

  el.append(h('section.hero',
    h('div.grow', h('h1', `${hello()}, ${me.name.split(' ')[0]}`),
      h('p', waiting ? `${waiting} ${waiting === 1 ? 'item is' : 'items are'} waiting for you.` : 'Nothing is waiting for you right now. 🎉')),
    canStartProject() ? h('a.btn.btn-primary.btn-lg', { href: href('/work-requests/new') }, icon('plus'), newLabel()) : null));

  // item 63: / 145: approved outputs and completed projects that still need my feedback
  if (s.feedbackDue) {
    const due = await get('/me/feedback-due').then((x) => x.items).catch(() => []);
    if (due.length) el.append(feedbackDueBox(due));
  }

  // item 146: managers: the Away button (the Creative Lead acts for them)
  if (k === 'manager' || k === 'admin') { const box = await awayCard(); if (box) el.append(box); }

  if (k !== 'pmt' && k !== 'artist' && can('task.assign')) { const box = await declinedBox(); if (box) el.append(box); }

  // item 105 (U19): raw files the team sent me that I did not open yet
  if (s.rawFiles) {
    const raw = await get('/me/raw-files').then((x) => x.items).catch(() => []);
    if (raw.length) el.append(h('section.raw-wait', h('div.row', icon('download'), h('b', `Raw file${raw.length > 1 ? 's' : ''} ready for you (${raw.length})`)),
      h('div.dc-list', raw.map((t) => h('div.dc-row', h('div.grow', h('b', t.title), h('div.small.muted', `${t.task_no} · ${t.request_title} · sent ${ago(t.shared_at)}`)),
        h('a.btn.btn-sm.btn-primary', { href: href(`${taskLink(t)}#raw-file`) }, 'Open'))))));
  }

  // item 47: QC questions about the client waiting for me (managers / artists; never the PMT)
  if (k !== 'pmt') { const qcBox = await qcPendingBox(); if (qcBox) el.append(qcBox); }

  // what is waiting for me: one tab per kind of work, the pending count big on top, one list at a time (user 2026-12-08)
  //   manager / lead / admin -> Requests | Tasks | Changes ;  artist -> Tasks | Changes
  //   PMT -> only Tasks to approve | Changes to approve (no "projects waiting" for the PMT)
  const turn = await get('/tasks', { turn: 'mine', limit: 1 }).catch(() => ({ kinds: { taskTurn: s.myTurn.tasks, changeTurn: 0 } }));
  const kc = turn.kinds || { taskTurn: s.myTurn.tasks, changeTurn: 0 };
  const tabs = [];
  // item 195: the requester sees projects, not tasks / changes: one row per project with work ready for their check
  if (PMT_SIMPLE && k === 'pmt') el.append(await pmtWaitingBox());
  else if (k !== 'artist' && k !== 'pmt') tabs.push({ id: 'requests', tone: 'req', label: 'Requests', sub: 'waiting for you', n: s.myTurn.workRequests });
  if (showTasks && !(PMT_SIMPLE && k === 'pmt')) {
    tabs.push({ id: 'task', tone: 'task', label: 'Tasks', sub: k === 'pmt' ? 'to approve' : k === 'artist' ? 'to do' : 'waiting for you', n: kc.taskTurn });
    tabs.push({ id: 'change', tone: 'change', label: 'Changes', sub: k === 'pmt' ? 'to approve' : k === 'artist' ? 'to do' : 'waiting for you', n: kc.changeTurn });
  }
  const listFor = (id) => (id === 'requests'
    ? itemList({ pageSize: 10, pinType: 'work-requests', rowAction: repeatAction, load: (p) => get('/work-requests', { ...p, turn: 'mine' }), columns: requestColumns(), card: requestCard,
      link: (r) => `/work-requests/${r.public_id || r.id}`, empty: { icon: 'checkCircle', title: 'All clear 🎉', text: 'No request waits for you.' } })
    : itemList({ pageSize: 10, pinType: 'tasks', load: (p) => get('/tasks', { ...p, turn: 'mine', kind: id }), columns: taskColumns(), card: taskCard,
      rowClass: kindClass, link: taskLink,
      empty: { icon: 'checkCircle', title: 'All clear 🎉', text: id === 'change' ? 'No change waits for you.' : 'No task waits for you.' } }));
  const seeAll = { requests: '/work-requests?view=pending', task: '/projects?tab=task&second=turn', change: '/projects?tab=change&second=turn' }; // item 120
  if (tabs.length) {
    // item 204 (user 2026-12-29): back on Home after opening a request / task / change -> the same tab again (fewer clicks)
    let kept = null; try { kept = sessionStorage.getItem('dmap.home.tab'); } catch (_) { /* private mode */ }
    let active = tabs.some((t) => t.id === kept) ? kept : (tabs.find((t) => t.n > 0) || tabs[0]).id;
    const keep = () => { try { sessionStorage.setItem('dmap.home.tab', active); } catch (_) { /* private mode */ } };
    const box = h('div');
    const more = h('a.btn.btn-sm.btn-ghost', { href: href(seeAll[active]) }, 'See all', icon('chevronRight'));
    const btns = tabs.map((t) => {
      const b = h('button.work-tab', { type: 'button', role: 'tab', class: `wt-${t.tone}`, 'aria-selected': String(t.id === active) },
        h('b.wt-n', String(t.n)), h('span.wt-l', t.label), h('span.wt-s', t.sub));
      b.addEventListener('click', () => { active = t.id; keep(); btns.forEach((x) => x.setAttribute('aria-selected', String(x === b))); more.setAttribute('href', href(seeAll[active])); show(); });
      return b;
    });
    const show = () => { box.replaceChildren(listFor(active).el); };
    box.addEventListener('click', (e) => { if (e.target.closest('a, [data-href], tr, .card')) keep(); }); // opened from this tab
    el.append(h('div.section-title', h('h2', 'Waiting for you'), h('div.grow'), more),
      h('div.work-tabs', { role: 'tablist', style: { gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` } }, btns), box);
    show();
  }

  // item 119 (D1): what I put on hold myself, apart from "Waiting for you" (no clutter there): find it and start it again
  const held = await get('/tasks', { held: 'mine', limit: 20 }).then((x) => x.items).catch(() => []);
  if (held.length) {
    el.append(h('div.section-title', h('h2', `On hold by you (${held.length})`), h('div.grow'),
      h('span.small.muted', 'Open one and press "Start again" when it can go on')),
    h('div.dc-list.held-list', held.map((t) => h('div.dc-row',
      typeMark(t.kind === 'change' ? 'change' : 'task'), h('div.grow', h('b', t.title), h('div.small.muted', `${t.task_no} · ${t.request_no || ''}`)),
      statusBadge('task', t.status, null, t.phase), internalTag(t),
      h('a.btn.btn-sm.btn-secondary', { href: href(taskLink(t)) }, 'Open')))));
  }

  // pins (item 149: the same box as My work and Projects)
  el.append(pinnedSection().el);
}

// item 195: projects with work waiting for the requester's check (from the same "my turn" task list, grouped by project)
async function pmtWaitingBox() {
  const items = await get('/tasks', { turn: 'mine', limit: 200 }).then((x) => x.items).catch(() => []);
  const byWr = new Map();
  for (const t of items) {
    if (!byWr.has(t.work_request_id)) byWr.set(t.work_request_id, { id: t.work_request_id, no: t.request_no, title: t.request_title, n: 0 });
    byWr.get(t.work_request_id).n++;
  }
  const rows = [...byWr.values()];
  return h('section.pmt-wait-box', h('div.section-title', h('h2', 'Waiting for your check'), h('div.grow'),
    h('a.btn.btn-sm.btn-ghost', { href: href('/projects') }, 'All projects', icon('chevronRight'))),
  rows.length ? h('div.dc-list', rows.map((r) => h('div.dc-row', typeMark('project'),
    h('div.grow', h('b', r.title || r.no), h('div.small.muted', `${r.no || ''} · ${r.n} ${r.n === 1 ? 'piece of work is' : 'pieces of work are'} ready`)),
    h('a.btn.btn-sm.btn-primary', { href: href(`/work-requests/${r.id}`) }, 'See output'))))
    : h('div.empty', { style: { padding: '20px' } }, h('p', 'All clear 🎉 Nothing waits for your check.')));
}

// item 105 (U9): work a person said no to. Red box on My work + one window per new "no" (once per browser session).
async function declinedBox() {
  const items = await get('/tasks', { turn: 'mine', declined: 'true', limit: 20 }).then((x) => x.items).catch(() => []);
  if (!items.length) return null;
  const give = async (t) => { try { await giveAgain(t.id, () => refreshPage()); } catch (e) { toastError(e); } };
  const row = (t, before) => h('div.dc-row',
    h('div.grow', h('a', { href: href(taskLink(t)) }, h('b', t.title)), h('div.small', `${t.declined.name} said no ${ago(t.declined.at)}${t.deadline ? ` · deadline ${fmtDate(t.deadline)}` : ''}`),
      t.declined.reason ? h('div.small.dc-why', `“${t.declined.reason}”`) : null),
    h('button.btn.btn-sm.btn-danger', { type: 'button', onclick: () => { if (before) before(); give(t); } }, 'Give to someone else'));
  const key = (t) => `${t.id}@${t.declined.at}`;
  let seen = []; try { seen = JSON.parse(sessionStorage.getItem('dmap.declined') || '[]'); } catch (_) { /* private mode */ }
  const fresh = items.filter((t) => !seen.includes(key(t)));
  if (fresh.length) {
    try { sessionStorage.setItem('dmap.declined', JSON.stringify(items.map(key))); } catch (_) { /* private mode */ }
    const m = modal({ title: fresh.length > 1 ? `Urgent: nobody is doing these ${fresh.length} tasks` : 'Urgent: nobody is doing this task',
      body: h('div.stack', h('p.muted', 'The person said no. Please give the work to someone else now, so it is not late.'), h('div.dc-list', fresh.map((t) => row(t, () => m.close())))), actions: [{ label: 'Later' }] });
  }
  return h('section.dc-box', { role: 'alert' }, h('div.row', icon('alert'), h('b', `Urgent: nobody is doing ${items.length > 1 ? `these ${items.length} tasks` : 'this task'}`)),
    h('div.dc-list', items.map((t) => row(t))));
}

