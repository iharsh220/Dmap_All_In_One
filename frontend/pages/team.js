// My Team (D-039, legacy "My Team" pages):
//   manager / lead -> the creative team of each division, who has how much work (busiest first)
//   artist         -> my colleagues and how busy they are
//   PMT            -> the PMTs of my division and their open projects ("Team Projects")
// Click a person for their open tasks / projects.
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { debounce, errorBox, empty, initials, skeletonRows, prio, dueInfo, ago } from '../assets/js/core/ui.js';
import { query, setQuery } from '../assets/js/core/router.js';
import { statusBadge } from '../components/list.js';
import { tabsBar } from './tasks.js';

const LOAD = { available: ['Available', 'b-green'], balanced: ['Balanced', 'b-blue'], overloaded: ['Overloaded', 'b-orange'] };
const ROLE = { CREATIVE_HEAD: 'Creative Head', MANAGER: 'Manager', CREATIVE_LEAD: 'Creative Lead', ARTIST: 'Artist', PMT: 'Requester' };

export default async function team({ el, title }) {
  title('My Team');
  const box = h('div.stack');
  // two views: the people (workload) and the team's projects (user 2026-12-08)
  let view = query().get('view') === 'projects' ? 'projects' : 'members';
  let showAll = false;
  const search = h('input.input', { type: 'search', placeholder: view === 'projects' ? 'Search projects' : 'Search for a member', 'aria-label': 'Search' });
  const allBox = h('label.check.small', { style: { whiteSpace: 'nowrap' } }, h('input', { type: 'checkbox', onchange: (e) => { showAll = e.target.checked; load(); } }), ' Show finished too');
  allBox.hidden = view !== 'projects';
  const tabs = tabsBar([{ id: 'members', label: 'Members' }, { id: 'projects', label: 'Team projects' }], view, (id) => {
    view = id; setQuery({ view: id === 'projects' ? 'projects' : undefined }); search.value = '';
    search.placeholder = id === 'projects' ? 'Search projects' : 'Search for a member'; allBox.hidden = id !== 'projects'; load();
  });
  el.append(h('div.page-head', h('div.grow', h('h1', 'My Team'), h('p', 'Who is in your team, how much work everyone has, and the team\'s projects.'))),
    tabs, h('div.toolbar', h('div.input-icon.grow', icon('search'), search), allBox), box);

  async function load() {
    clear(box).append(skeletonRows(4));
    if (view === 'projects') return loadProjects();
    try {
      const res = await get('/team', { q: search.value.trim() || undefined });
      clear(box);
      if (!res.groups.length) { box.append(empty({ icon: 'user', title: 'No team yet', text: 'You are not part of a division yet. Ask your admin.' })); return; }
      for (const g of res.groups) box.append(group(g));
    } catch (e) { clear(box).append(errorBox(e, load)); }
  }
  async function loadProjects() {
    try {
      const res = await get('/team/projects', { q: search.value.trim() || undefined, status: showAll ? 'all' : undefined, limit: 100 });
      clear(box);
      if (!res.items.length) { box.append(empty({ icon: 'inbox', title: 'No projects', text: showAll ? 'Your team has no projects yet.' : 'No open projects in your team.' })); return; }
      box.append(h('div.card', h('div.card-head', h('h2', `Team projects (${res.total})`)), h('div', res.items.map(projectRow))));
    } catch (e) { clear(box).append(errorBox(e, load)); }
  }
  search.addEventListener('input', debounce(load, 300));
  load();
}

function projectRow(p) {
  const d = dueInfo(p.due_date, ['COMPLETED', 'CANCELLED', 'REJECTED'].includes(p.status));
  return h('a.item-card', { href: href(`/work-requests/${p.public_id || p.id}`) },
    h('div.top', h('div.t', p.title, h('div.small.light', { style: { fontWeight: 500 } },
      [p.request_no, p.brand, p.requester_name, p.managers ? `Manager: ${p.managers}` : null].filter(Boolean).join(' · ')))),
    h('div.meta', statusBadge('work_request', p.status, null, p.phase), prio(p.priority),
      chip(p.tasks_running, p.tasks_running === 1 ? 'task' : 'tasks', 'task'), chip(p.changes_running, p.changes_running === 1 ? 'change' : 'changes', 'change'),
      p.tasks_done ? chip(p.tasks_done, 'done', 'green') : null,
      d ? h('span', { class: d.cls }, icon('calendar'), ' ', d.text) : h('span.muted', ago(p.updated_at))));
}

export function group(g) {
  const pmt = g.side === 'requester';
  const t = g.totals;
  const stats = pmt
    ? [stat(t.members, 'PMTs'), stat(t.openProjects, 'Open projects'), stat(t.onLeave, 'On leave today')]
    : [stat(t.tasksRunning, 'Tasks running', 'task'), stat(t.changesRunning, 'Changes running', 'change'),
      stat(t.dueToday || 0, 'Due today', 'orange'), stat(t.dueWeek || 0, 'Due in 7 days', 'blue'), stat(t.overdue || 0, 'Overdue', 'red'), // item 77
      stat(t.available, 'Available', 'green'), stat(t.balanced, 'Balanced', 'blue'), stat(t.overloaded, 'Overloaded', 'red'), stat(t.onLeave, 'On leave today')];
  return h('section.card',
    h('div.card-head', h('h2', g.division.name), h('span.small.muted', `${t.members} ${t.members === 1 ? 'member' : 'members'}`)),
    h('div.card-body.stack',
      h('div.team-stats', stats),
      g.members.length ? h('div.team-list', g.members.map((m) => row(m, pmt))) : h('p.muted.small', 'Nobody matches the search.')));
}

const stat = (n, label, tone) => h('div.tstat', { class: tone ? `t-${tone}` : '' }, h('b', String(n)), h('span', label));

function row(m, pmt) {
  const [lt, lc] = LOAD[m.load] || ['', 'b-gray'];
  const roles = m.roles.map((r) => ROLE[r] || r).join(' · ');
  const nums = pmt
    ? [chip(m.open_projects, 'open projects'), m.waiting_projects ? chip(m.waiting_projects, 'waiting', 'orange') : null]
    : [chip(m.tasks_running, m.tasks_running === 1 ? 'task' : 'tasks', 'task'), chip(m.changes_running, m.changes_running === 1 ? 'change' : 'changes', 'change'),
      m.in_review ? chip(m.in_review, 'in review', 'violet') : null, m.overdue ? chip(m.overdue, 'overdue', 'red') : null,
      m.due_today ? chip(m.due_today, 'due today', 'orange') : null, m.due_week ? chip(m.due_week, 'due this week', 'blue') : null]; // item 77
  return h('a.member', { href: href(`/team/${m.public_id || m.id}`) },
    h('div.avatar.sm', { 'aria-hidden': 'true' }, initials(m.name)),
    h('div.m-main',
      h('div.m-name', m.name, m.me ? h('span.small.muted', ' (you)') : null),
      h('div.small.muted', [roles, m.designation].filter(Boolean).join(' · ')),
      m.on_leave ? h('div.small.leave-note', icon('calendar'), ` On leave today${m.backup ? ` · backup: ${m.backup}` : ''}`) : null),
    h('div.m-nums', nums, pmt ? null : h('span.badge', { class: lc }, lt)),
    icon('chevronRight'));
}

const chip = (n, label, tone) => h('span.mchip', { class: tone ? `c-${tone}` : '' }, h('b', String(n)), ` ${label}`);
