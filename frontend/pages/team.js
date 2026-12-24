// My Team (D-039, legacy "My Team" pages):
//   manager / lead -> the creative team of each division, who has how much work (busiest first)
//   artist         -> my colleagues and how busy they are
//   PMT            -> the PMTs of my division and their open projects ("Team Projects")
// Click a person for their open tasks / projects.
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { debounce, errorBox, empty, initials, skeletonRows, prio, ago, modal } from '../assets/js/core/ui.js';
import { session } from '../assets/js/core/session.js';
import { query, setQuery } from '../assets/js/core/router.js';
import { projectDue, statusBadge, typeMark, withCell, lockedTag } from '../components/list.js';
import { tabsBar } from './tasks.js';
import { leaveTag } from '../components/onLeave.js'; // item 169

const LOAD = { available: ['Available', 'b-green'], balanced: ['Balanced', 'b-blue'], overloaded: ['Overloaded', 'b-orange'] };
const ROLE = { CREATIVE_HEAD: 'Creative Head', MANAGER: 'Manager', CREATIVE_LEAD: 'Creative Lead', ARTIST: 'Artist', PMT: 'Requester' };

export default async function team({ el, title }) {
  title('My Team');
  const box = h('div.stack');
  // two views: the people (workload) and the team's projects (user 2026-12-08)
  // item 178: "Next 2 weeks" only for managers, Creative Leads and the admin
  const leads = (session.me.roles || []).some((r) => ['MANAGER', 'CREATIVE_LEAD', 'CREATIVE_HEAD'].includes(r.role) || ['tenant', 'platform'].includes(r.scope_type));
  const asked = query().get('view');
  let view = asked === 'projects' ? 'projects' : asked === 'plan' && leads ? 'plan' : 'members';
  let showAll = false;
  const search = h('input.input', { type: 'search', placeholder: view === 'projects' ? 'Search projects' : 'Search for a member', 'aria-label': 'Search' });
  const allBox = h('label.check.small', { style: { whiteSpace: 'nowrap' } }, h('input', { type: 'checkbox', onchange: (e) => { showAll = e.target.checked; load(); } }), h('span.box', icon('check')), h('span', 'Show finished too'));
  allBox.hidden = view !== 'projects';
  const tabs = tabsBar([{ id: 'members', label: 'Members' }, { id: 'projects', label: 'Team projects' }, ...(leads ? [{ id: 'plan', label: 'Next 2 weeks' }] : [])], view, (id) => {
    view = id; setQuery({ view: id === 'members' ? undefined : id }); search.value = '';
    search.placeholder = id === 'projects' ? 'Search projects' : 'Search for a member'; allBox.hidden = id !== 'projects'; load();
  });
  el.append(h('div.page-head', h('div.grow', h('h1', 'My Team'), h('p', 'Who is in your team, how much work everyone has, and the team\'s projects.'))),
    tabs, h('div.toolbar', h('div.input-icon.grow', icon('search'), search), allBox), box);

  async function load() {
    clear(box).append(skeletonRows(4));
    if (view === 'projects') return loadProjects();
    if (view === 'plan') return loadPlan();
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
      // item 120 (user 2026-12-17): a table, easier to scan than cards (phones: each row becomes a small card)
      box.append(h('div.card', h('div.card-head', h('h2', `Team projects (${res.total})`)), h('div.card-body', { style: { overflowX: 'auto' } }, projectTable(res.items))));
    } catch (e) { clear(box).append(errorBox(e, load)); }
  }
  async function loadPlan() {
    try {
      const res = await get('/team/forecast');
      clear(box);
      const term = search.value.trim().toLowerCase();
      const groups = res.groups.map((g) => ({ ...g, members: g.members.filter((m) => !term || m.name.toLowerCase().includes(term)) })).filter((g) => g.members.length);
      if (!groups.length) { box.append(empty({ icon: 'user', title: term ? 'Nobody matches the search' : 'No team yet', text: term ? 'Try another name.' : 'Your divisions have no creative members yet.' })); return; }
      box.append(h('p.small.muted', 'Open tasks and changes due on each day (the deadline of the round they are in now). Grey = weekend or holiday. Red = work due on a day off or while the person is away. Click a number for the list.'));
      for (const g of groups) box.append(planGroup(g, res.days));
    } catch (e) { clear(box).append(errorBox(e, load)); }
  }
  search.addEventListener('input', debounce(load, 300));
  load();
}

// item 120 (user 2026-12-17): the scorecards stay on top; a click on one filters the table below (click again = everyone)
export function group(g) {
  const pmt = g.side === 'requester';
  const t = g.totals;
  const F = {
    members: null, openProjects: (m) => m.open_projects > 0, tasksRunning: (m) => m.tasks_running > 0, changesRunning: (m) => m.changes_running > 0,
    dueToday: (m) => m.due_today > 0, dueWeek: (m) => m.due_week > 0, overdue: (m) => m.overdue > 0,
    available: (m) => m.load === 'available', balanced: (m) => m.load === 'balanced', overloaded: (m) => m.load === 'overloaded', onLeave: (m) => m.on_leave,
  };
  const cards = pmt
    ? [['members', t.members, 'PMTs'], ['openProjects', t.openProjects, 'Open projects'], ['onLeave', t.onLeave, 'On leave today']]
    : [['tasksRunning', t.tasksRunning, 'Tasks running', 'task'], ['changesRunning', t.changesRunning, 'Changes running', 'change'],
      ['dueToday', t.dueToday || 0, 'Due today', 'orange'], ['dueWeek', t.dueWeek || 0, 'Due in 7 days', 'blue'], ['overdue', t.overdue || 0, 'Overdue', 'red'], // item 77
      ['available', t.available, 'Available', 'green'], ['balanced', t.balanced, 'Balanced', 'blue'], ['overloaded', t.overloaded, 'Overloaded', 'red'], ['onLeave', t.onLeave, 'On leave today']];
  let on = null;
  const tableBox = h('div', { style: { overflowX: 'auto' } });
  const paint = () => {
    const rows = on && F[on] ? g.members.filter(F[on]) : g.members;
    tableBox.replaceChildren(rows.length ? memberTable(rows, pmt) : h('p.muted.small', on ? 'Nobody in this group.' : 'Nobody matches the search.'));
  };
  const btns = cards.map(([key, n, label, tone]) => {
    const b = h('button.tstat', { type: 'button', class: tone ? `t-${tone}` : '', 'aria-pressed': 'false', title: F[key] ? `Show only: ${label}` : 'Show everyone' }, h('b', String(n)), h('span', label));
    b.addEventListener('click', () => { on = on === key || !F[key] ? null : key; btns.forEach((x) => { const sel = x === b && on === key; x.classList.toggle('is-on', sel); x.setAttribute('aria-pressed', String(sel)); }); paint(); });
    return b;
  });
  paint();
  return h('section.card',
    h('div.card-head', h('h2', g.division.name), h('span.small.muted', `${t.members} ${t.members === 1 ? 'member' : 'members'}`)),
    h('div.card-body.stack', h('div.team-stats', btns), tableBox));
}

// a sortable table: columns [{ label, key (sort value), cell, num }], a row opens `link(row)`
function sortTable(cols, rows, link, cls = '') {
  let by = null; let dir = 1;
  const body = h('tbody');
  const cells = (r) => cols.map((c) => h('td', { class: [c.num ? 'num' : '', c.cls || ''].join(' ').trim(), 'data-label': c.label }, c.cell(r)));
  const fill = () => {
    const list = by === null ? rows : [...rows].sort((a, b) => { const x = cols[by].key(a); const y = cols[by].key(b);
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x || '').localeCompare(String(y || ''))) * dir; });
    body.replaceChildren(...list.map((r) => {
      if (r.can_open === false) return h('tr.is-locked', { 'aria-disabled': 'true' }, cells(r)); // item 135
      const tr = h('tr', { tabindex: '0' }, cells(r));
      const open = () => { window.location.href = href(link(r)); };
      tr.addEventListener('click', (e) => { if (!e.target.closest('a, button')) open(); });
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === tr) open(); });
      return tr;
    }));
  };
  const head = h('tr', cols.map((c, i) => {
    const b = h('button', { type: 'button', title: `Sort by ${c.label}` }, c.label);
    const th = h('th', { class: c.num ? 'num' : '', scope: 'col', 'aria-sort': 'none' }, b);
    b.addEventListener('click', () => { dir = by === i ? -dir : (c.num ? -1 : 1); by = i;
      head.querySelectorAll('th').forEach((x) => x.setAttribute('aria-sort', 'none')); th.setAttribute('aria-sort', dir === 1 ? 'ascending' : 'descending'); fill(); });
    return th;
  }));
  fill();
  // item 137: on phones and tablets every row is a card and the headings are hidden, so sorting is a small list there
  const pick = h('select.select', { 'aria-label': 'Sort by' }, h('option', { value: '' }, 'Sort by'), cols.map((c, i) => h('option', { value: String(i) }, c.label)));
  pick.addEventListener('change', () => { by = pick.value === '' ? null : Number(pick.value); dir = by !== null && cols[by].num ? -1 : 1; fill(); });
  return h('div.data-wrap', h('div.data-sort', pick), h('table.data-table', { class: cls }, h('thead', head), body));
}
const n0 = (v) => (Number(v) ? h('b', String(v)) : h('span.zero', '0'));
const numCol = (label, k, tone) => ({ label, num: true, key: (m) => Number(m[k]) || 0, cell: (m) => (tone && Number(m[k]) ? h('span.mchip', { class: `c-${tone}` }, h('b', String(m[k]))) : n0(m[k])) });

function memberTable(members, pmt) {
  const name = { label: 'Member', cls: 'c-title', key: (m) => m.name, cell: (m) => h('div',
    h('a', { href: href(`/team/${m.public_id || m.id}`) }, h('b', m.name), m.me ? h('span.small.muted', ' (you)') : null),
    h('div.small.muted', [m.roles.map((r) => ROLE[r] || r).join(' · '), m.designation].filter(Boolean).join(' · ')),
    m.leave_today ? h('div.small.leave-note', leaveTag(m.id, { dayType: m.leave_today }), m.on_leave && m.backup ? ` · backup: ${m.backup}` : '') : null) }; // item 169
  const cols = pmt
    ? [name, numCol('Open projects', 'open_projects'), numCol('Waiting', 'waiting_projects', 'orange')]
    : [name, numCol('Tasks', 'tasks_running', 'task'), numCol('Changes', 'changes_running', 'change'), numCol('In review', 'in_review', 'violet'),
      numCol('Due today', 'due_today', 'orange'), numCol('Due in 7 days', 'due_week', 'blue'), numCol('Overdue', 'overdue', 'red'),
      { label: 'Load', key: (m) => ({ available: 0, balanced: 1, overloaded: 2 }[m.load] ?? -1), cell: (m) => { const [lt, lc] = LOAD[m.load] || ['—', 'b-gray']; return h('span.badge', { class: lc }, lt); } }];
  return sortTable(cols, members, (m) => `/team/${m.public_id || m.id}`);
}

function projectTable(items) {
  return sortTable([
    { label: 'Project', cls: 'c-title', key: (p) => p.title, cell: (p) => h('div', p.can_open === false ? h('span', typeMark('project'), h('b', p.title))
      : h('a', { href: href(`/work-requests/${p.public_id || p.id}`) }, typeMark('project'), h('b', p.title)),
      h('div.small.muted', [p.request_no, p.brand].filter(Boolean).join(' · '))) },
    { label: 'Requester', key: (p) => p.requester_name, cell: (p) => h('div', p.requester_name || '—', h('div.small.muted', p.handling_division || '')) },
    { label: 'Status', cls: 'c-status', key: (p) => p.phase_label || p.status, cell: (p) => h('div.row', { style: { gap: '6px' } }, statusBadge('work_request', p.status, null, p.phase), p.overdue ? h('span.overdue-pill', 'Overdue') : null) },
    { label: 'With', key: (p) => p.with, cell: (p) => withCell(p) },
    numCol('Tasks running', 'tasks_running', 'task'), numCol('Changes running', 'changes_running', 'change'), numCol('Done', 'tasks_done', 'green'),
    { label: 'Final deadline', key: (p) => p.final_deadline || p.due_date || '9999', cell: (p) => { const d = projectDue(p); return d ? h('span', { class: d.cls }, d.text) : h('span.light', '—'); } },
    // item 135: one fixed place for "can I open it", only when some rows are locked (artists)
    ...(items.some((p) => p.can_open === false) ? [{ label: 'Access', cls: 'c-access', key: (p) => (p.can_open === false ? 1 : 0),
      cell: (p) => (p.can_open === false ? lockedTag('No task of yours', 'c-grey')
        : h('a.open-link', { href: href(`/work-requests/${p.public_id || p.id}`) }, 'Open', icon('chevronRight'))) }] : []),
  ], items, (p) => `/work-requests/${p.public_id || p.id}`, 'team-projects');
}

const chip = (n, label, tone) => h('span.mchip', { class: tone ? `c-${tone}` : '' }, h('b', String(n)), ` ${label}`);

// item 178 (user 2026-12-24): the next 14 days per person: due work, leaves, weekends / holidays
const LEAVE_SHORT = { 'Full day': ['Leave', 'Full day leave'], 'Optional Leave': ['Opt. leave', 'Optional leave'], 'Half day': ['Half day', 'Half day leave'], 'Short Hours': ['Short hrs', 'Short hours'], WFH: ['WFH', 'Working from home'] };
function workList(title, items) {
  modal({ title, body: h('ul.plan-list', items.map((t) => h('li', h('a', { href: href(`/tasks/${t.public_id}`) }, h('b', t.task_no || ''), ` ${t.title}`), h('span.small.muted', ` · ${t.version} · due ${t.due}`)))) });
}
function planGroup(g, days) {
  const dayHead = (d) => h('th', { class: d.off ? 'is-off' : '', scope: 'col', title: d.off || '' }, h('span.small', d.weekday), h('b', d.date.slice(8)));
  const cell = (m, c, d) => {
    const lv = c.leave ? LEAVE_SHORT[c.leave] || [c.leave, c.leave] : null;
    const cls = [d.off ? 'is-off' : '', c.leave && ['Full day', 'Optional Leave', 'Half day'].includes(c.leave) ? 'is-away' : '', c.clash ? 'is-clash' : ''].filter(Boolean).join(' ');
    const label = `${m.name}, ${d.weekday} ${d.date}: ${c.due} due${lv ? `, ${lv[1]}` : ''}${d.off ? `, ${d.off}` : ''}`;
    return h('td', { class: cls, title: label },
      c.due ? h('button.plan-n', { type: 'button', 'aria-label': label, onclick: () => workList(`${m.name}: due ${d.weekday} ${d.date}`, c.items) }, String(c.due)) : null,
      lv ? h('span.plan-leave', lv[0]) : null);
  };
  const rows = g.members.map((m) => h('tr',
    h('th', { scope: 'row', class: 'plan-name' }, h('a', { href: href(`/team/${m.public_id || m.id}`) }, m.name), m.me ? h('span.small.muted', ' (you)') : null,
      h('div.small.muted', `${m.total} due in 2 weeks${m.daysAway ? ` · ${m.daysAway} day${m.daysAway === 1 ? '' : 's'} away` : ''}`)),
    h('td.plan-over', m.overdue ? h('button.plan-n.is-late', { type: 'button', 'aria-label': `${m.name}: ${m.overdue} overdue`, onclick: () => workList(`${m.name}: overdue`, m.overdueItems) }, String(m.overdue)) : h('span.zero', '0')),
    m.cells.map((c, i) => cell(m, c, days[i]))));
  return h('section.card',
    h('div.card-head', h('h2', g.division.name), h('span.small.muted', `${g.members.length} ${g.members.length === 1 ? 'member' : 'members'}`)),
    h('div.card-body', h('div.plan-wrap', h('table.plan-table',
      h('thead', h('tr', h('th', { scope: 'col', class: 'plan-name' }, 'Member'), h('th', { scope: 'col', class: 'plan-over' }, 'Overdue'), days.map(dayHead))),
      h('tbody', rows)))));
}
