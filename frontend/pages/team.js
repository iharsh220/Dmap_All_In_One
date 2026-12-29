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
  // item 178 / 180: "Team calendar" only for managers, Creative Leads and the admin
  const leads = (session.me.roles || []).some((r) => ['MANAGER', 'CREATIVE_LEAD', 'CREATIVE_HEAD'].includes(r.role) || ['tenant', 'platform'].includes(r.scope_type));
  const asked = query().get('view');
  let view = asked === 'projects' ? 'projects' : asked === 'plan' && leads ? 'plan' : 'members';
  let showAll = false;
  const search = h('input.input', { type: 'search', placeholder: view === 'projects' ? 'Search projects' : 'Search for a member', 'aria-label': 'Search' });
  const allBox = h('label.check.small', { style: { whiteSpace: 'nowrap' } }, h('input', { type: 'checkbox', onchange: (e) => { showAll = e.target.checked; load(); } }), h('span.box', icon('check')), h('span', 'Show finished too'));
  allBox.hidden = view !== 'projects';
  const tabs = tabsBar([{ id: 'members', label: 'Members' }, { id: 'projects', label: 'Team projects' }, ...(leads ? [{ id: 'plan', label: 'Team calendar' }] : [])], view, (id) => {
    view = id; setQuery({ view: id === 'members' ? undefined : id }); search.value = '';
    search.placeholder = id === 'projects' ? 'Search projects' : 'Search for a member'; allBox.hidden = id !== 'projects'; bar.hidden = id === 'plan'; load();
  });
  const bar = h('div.toolbar', h('div.input-icon.grow', icon('search'), search), allBox);
  bar.hidden = view === 'plan';
  const cal = { month: null, division: '', user: '' }; // item 180: the calendar's month + filters (kept while the page is open)
  el.append(h('div.page-head', h('div.grow', h('h1', 'My Team'), h('p', 'Who is in your team, how much work everyone has, and the team\'s projects.'))),
    tabs, bar, box);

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
      const res = await get('/team/calendar', { month: cal.month || undefined, division: cal.division || undefined, user: cal.user || undefined });
      cal.month = res.month;
      clear(box).append(teamCalendar(res, cal, () => { clear(box).append(skeletonRows(4)); loadPlan(); }));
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

// item 209 (user 2026-12-29): a member's number opens their page showing exactly that work (?show=)
const numLink = (label, k, tone) => ({ ...numCol(label, k, tone), cell: (m) => {
  const n = Number(m[k]) || 0;
  if (!n) return n0(0);
  return h('a.num-link', { href: href(`/team/${m.public_id || m.id}?show=${k}`), title: `Show ${label.toLowerCase()} of ${m.name}` },
    tone ? h('span.mchip', { class: `c-${tone}` }, h('b', String(n))) : h('b', String(n)));
} });

function memberTable(members, pmt) {
  const name = { label: 'Member', cls: 'c-title', key: (m) => m.name, cell: (m) => h('div',
    h('a', { href: href(`/team/${m.public_id || m.id}`) }, h('b', m.name), m.me ? h('span.small.muted', ' (you)') : null),
    h('div.small.muted', [m.roles.map((r) => ROLE[r] || r).join(' · '), m.designation].filter(Boolean).join(' · ')),
    m.leave_today ? h('div.small.leave-note', leaveTag(m.id, { dayType: m.leave_today }), m.on_leave && m.backup ? ` · backup: ${m.backup}` : '') : null) }; // item 169
  const cols = pmt
    ? [name, numLink('Open projects', 'open_projects'), numLink('Waiting', 'waiting_projects', 'orange')]
    : [name, numLink('Tasks', 'tasks_running', 'task'), numLink('Changes', 'changes_running', 'change'), numLink('In review', 'in_review', 'violet'),
      numLink('Due today', 'due_today', 'orange'), numLink('Due in 7 days', 'due_week', 'blue'), numLink('Overdue', 'overdue', 'red'),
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

// item 180 (user 2026-12-24): Team calendar = a month (Mon-Sun) with the team's work per day: due / overdue (open work, current
// round deadline), done (ended that day), leaves, weekends + holidays. Click a day = its full list. Phone: one day per row.
const LEAVE_SHORT = { 'Full day': 'Leave', 'Optional Leave': 'Optional leave', 'Half day': 'Half day', 'Short Hours': 'Short hours', WFH: 'WFH' };
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const monthLabel = (m) => `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const shiftMonth = (m, n) => { const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
// years in the Year box: 5 years back to next year (and the shown year if it is outside that)
const yearsAround = (today, month) => { const y = Number(today.slice(0, 4)); const list = []; for (let i = y - 5; i <= y + 1; i += 1) list.push(i);
  const shown = Number(month.slice(0, 4)); if (!list.includes(shown)) list.push(shown); return list.sort((a, b) => b - a); };
const dayLabel = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// per person on one day: { name, due, overdue, done }
function perPerson(day) {
  const m = new Map();
  const add = (x, k) => { if (!m.has(x.user_id)) m.set(x.user_id, { name: x.name, due: 0, overdue: 0, done: 0 }); m.get(x.user_id)[k] += 1; };
  day.due.forEach((x) => add(x, x.kind)); day.done.forEach((x) => add(x, 'done'));
  return [...m.values()].sort((a, b) => (b.overdue + b.due + b.done) - (a.overdue + a.due + a.done) || a.name.localeCompare(b.name));
}
function dayList(day) {
  const row = (t) => h('li', h('a', { href: href(`/tasks/${t.public_id}`) }, h('b', t.task_no || ''), ` ${t.title}`),
    h('div.small.muted', [t.name, t.version, t.project_no, t.project].filter(Boolean).join(' · ')));
  const part = (title, list, cls) => (list.length ? h('div.cal-part', h('h3', { class: cls }, `${title} (${list.length})`), h('ul.plan-list', list.map(row))) : null);
  const over = day.due.filter((x) => x.kind === 'overdue'); const due = day.due.filter((x) => x.kind === 'due');
  const body = h('div.stack',
    day.off ? h('p.small.muted', `${day.off}: not a working day.`) : null,
    part('Overdue (still open)', over, 'c-red'), part('Due', due, 'c-blue'), part('Done', day.done, 'c-green'),
    day.leaves.length ? h('div.cal-part', h('h3', `On leave (${day.leaves.length})`), h('ul.plan-list', day.leaves.map((l) => h('li', h('b', l.name), ` · ${LEAVE_SHORT[l.type] || l.type}`)))) : null,
    !over.length && !due.length && !day.done.length && !day.leaves.length ? h('p.muted', 'Nothing on this day.') : null);
  modal({ title: dayLabel(day.date), body, wide: true });
}
function teamCalendar(res, cal, reload) {
  const go = (patch) => { Object.assign(cal, patch); reload(); };
  const sel = (label, value, opts, on) => h('select.select', { 'aria-label': label, onchange: (e) => on(e.target.value) },
    opts.map(([v, t]) => h('option', { value: String(v), selected: String(v) === String(value) }, t)));
  const people = res.people.filter((p) => !cal.division || p.divisions.includes((res.divisions.find((d) => String(d.id) === String(cal.division)) || {}).name));
  const head = h('div.cal-head',
    h('div.cal-nav',
      h('button.btn.btn-secondary.btn-sm', { type: 'button', 'aria-label': 'Previous month', onclick: () => go({ month: shiftMonth(res.month, -1) }) }, icon('chevronLeft')),
      h('h2', monthLabel(res.month)),
      // item 180 (user 2026-12-24): jump to any month / year
      sel('Month', Number(res.month.slice(5, 7)), MONTH_NAMES.map((n, i) => [i + 1, n]), (v) => go({ month: `${res.month.slice(0, 4)}-${String(v).padStart(2, '0')}` })),
      sel('Year', Number(res.month.slice(0, 4)), yearsAround(res.today, res.month).map((y) => [y, String(y)]), (v) => go({ month: `${v}-${res.month.slice(5, 7)}` })),
      h('button.btn.btn-secondary.btn-sm', { type: 'button', 'aria-label': 'Next month', onclick: () => go({ month: shiftMonth(res.month, 1) }) }, icon('chevronRight')),
      res.today.slice(0, 7) !== res.month ? h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: () => go({ month: res.today.slice(0, 7) }) }, 'This month') : null),
    h('div.cal-filters',
      res.divisions.length > 1 ? sel('Division', cal.division, [['', 'All divisions'], ...res.divisions.map((d) => [d.id, d.name])], (v) => go({ division: v, user: '' })) : null,
      sel('Person', cal.user, [['', 'Everyone'], ...people.map((p) => [p.id, p.name])], (v) => go({ user: v }))));
  const t = res.totals;
  const sum = h('div.cal-sum', h('span.mchip.c-blue', h('b', String(t.due)), ' due'), h('span.mchip.c-red', h('b', String(t.overdue)), ' overdue'),
    h('span.mchip.c-green', h('b', String(t.done)), ' done'), h('span.mchip.c-orange', h('b', String(t.leave_days)), ' leave days'),
    h('span.small.muted', 'in this month · Grey = weekend / holiday · click a day for its list'));
  const MAX = 4;
  const cell = (d) => {
    const ppl = perPerson(d);
    const lines = [
      ...ppl.map((p) => h('div.cal-line', h('span.cal-who', p.name),
        p.overdue ? h('span.cal-n.c-red', { title: `${p.overdue} overdue` }, String(p.overdue)) : null,
        p.due ? h('span.cal-n.c-blue', { title: `${p.due} due` }, String(p.due)) : null,
        p.done ? h('span.cal-n.c-green', { title: `${p.done} done` }, `✓${p.done}`) : null)),
      ...d.leaves.map((l) => h('div.cal-line.is-leave', h('span.cal-who', l.name), h('span.cal-lv', LEAVE_SHORT[l.type] || l.type))),
    ];
    const more = lines.length - MAX;
    const cls = ['cal-day', d.in_month ? '' : 'is-out', d.off ? 'is-off' : '', d.today ? 'is-today' : '', d.due.some((x) => x.kind === 'overdue') ? 'has-late' : ''].filter(Boolean).join(' ');
    const label = `${dayLabel(d.date)}${d.off ? `, ${d.off}` : ''}: ${d.due.length} open, ${d.done.length} done, ${d.leaves.length} on leave`;
    return h('button', { type: 'button', class: cls, 'aria-label': label, onclick: () => dayList(d) },
      h('div.cal-date', h('b', String(Number(d.date.slice(8)))), h('span.cal-wd', WEEK[(new Date(`${d.date}T00:00:00Z`).getUTCDay() + 6) % 7]), d.off && !['Saturday', 'Sunday'].includes(d.off) ? h('span.cal-hol', d.off) : null),
      lines.slice(0, more > 0 ? MAX - 1 : MAX), more > 0 ? h('div.cal-more', `+${more + 1} more`) : null);
  };
  const grid = h('div.cal-grid', WEEK.map((w) => h('div.cal-wk', w)), res.days.map(cell));
  return h('section.card', h('div.card-body.stack', head, sum, people.length ? grid : empty({ icon: 'user', title: 'No team yet', text: 'Your divisions have no creative members yet.' })));
}
