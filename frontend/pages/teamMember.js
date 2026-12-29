// One team member (legacy memberDetails / memberalltasks): contact (with copy), workload, then all their projects / tasks / changes (item 206).
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href, showPublicId } from '../assets/js/core/router.js';
import { initials } from '../assets/js/core/ui.js';
import { kind } from '../assets/js/core/session.js';
import { PMT_SIMPLE } from '../assets/js/core/features.js';
import { filterParams } from '../assets/js/core/phase.js';
import { leaveTag } from '../components/onLeave.js'; // item 169
import { itemList } from '../components/list.js';
import { contactLine } from '../components/projectInfo.js';
import { requestColumns, requestCard } from './requests.js';
import { taskColumns, taskCard, kindClass, toolbar, typedTabs } from './tasks.js';

export default async function teamMember({ el, params, title }) {
  const m = await get(`/team/members/${encodeURIComponent(params.id)}`);
  showPublicId('/team', params.id, m.public_id); // the URL shows the UUID
  title(m.name);
  // a PMT-only person has projects, not tasks: show project numbers only
  const pmtOnly = m.roles.length > 0 && m.roles.every((r) => r.role === 'PMT');
  const roles = [...new Set(m.roles.map((r) => (r.division ? `${r.role_name} · ${r.division}` : r.role_name)))];

  el.append(h('div.crumb', h('a', { href: href('/team') }, 'My Team'), icon('chevronRight'), h('span', m.name)),
    h('div.card.card-pad', h('div.row', { style: { gap: '16px', alignItems: 'flex-start' } },
      h('div.avatar', { style: { width: '56px', height: '56px', fontSize: '20px', cursor: 'default' } }, initials(m.name)),
      h('div', { style: { flex: '1', minWidth: '0' } },
        h('h1', m.name), h('div.muted', [m.designation, m.job_role].filter(Boolean).join(' · ') || ''),
        h('div.row', { style: { gap: '6px', marginTop: '8px', flexWrap: 'wrap' } }, roles.map((r) => h('span.badge.plain.b-indigo', r))),
        leaveTag(m.id) ? h('div.small.leave-note', { style: { marginTop: '8px' } }, leaveTag(m.id), m.on_leave && m.backup ? ` · backup: ${m.backup}` : '') : null), // item 169
      h('div.contact', contactLine('mail', m.email, 'Email'), contactLine('phone', m.phone, 'Phone')))), // item 206: copy buttons
    h('div.team-stats', { style: { margin: '16px 0' } }, pmtOnly
      ? [stat(m.open_projects, 'Open projects'), stat(m.waiting_projects, 'Waiting for them', 'orange')]
      : [stat(m.tasks_running, 'Tasks running', 'task'), stat(m.changes_running, 'Changes running', 'change'), stat(m.in_review, 'In review', 'violet'),
        stat(m.overdue, 'Overdue', 'red'), m.open_projects ? stat(m.open_projects, 'Open projects') : null]));

  // item 206 (user 2026-12-29): everything of this person like the Projects page: Projects | Tasks | Changes, every status,
  // with search + filters (the lists, rights and logs of /work-requests and /tasks; personId = asked for by them or worked on by them)
  const simple = PMT_SIMPLE && kind() === 'pmt'; // item 195: the requester works with projects
  const TABS = [{ id: 'project', label: 'Projects', mark: 'project' }, { id: 'task', label: 'Tasks', mark: 'task', sub: 'The first work (V1)' },
    { id: 'change', label: 'Changes', mark: 'change', sub: 'Work sent back (V2, V3 …)' }].filter((t) => !simple || t.id === 'project');
  const state = { tab: pmtOnly || simple ? 'project' : 'task', phase: '', second: '', q: '', divisionId: '', managerId: '' };
  const tabs = typedTabs(TABS, state.tab, (id) => { state.tab = id; paint(); }, 'Projects, tasks or changes of this person');
  const bar = h('div'); const box = h('div'); const hint = h('p.small.muted', { style: { margin: '4px 0 0' } });
  const listParams = () => ({ ...filterParams(state), q: state.q || undefined, personId: m.id });
  let seq = 0;
  function counts() {
    const my = ++seq;
    const ask = (path, use, extra = {}) => get(path, { limit: 1, ...listParams(), ...extra }).then((r) => { if (my === seq) use(r); }).catch(() => { if (my === seq) use({}); });
    if (state.tab !== 'project') ask('/work-requests', (r) => tabs.setCount('project', r.total));
    if (!simple && state.tab === 'project') ask('/tasks', (r) => { tabs.setCount('task', r.kinds && r.kinds.task); tabs.setCount('change', r.kinds && r.kinds.change); });
  }
  let list = null;
  function paint() {
    const tab = TABS.find((t) => t.id === state.tab);
    hint.textContent = tab.sub || '';
    bar.replaceChildren(toolbar({ entity: state.tab === 'project' ? 'work_request' : 'task', state, search: true, onChange: () => { list.reload(); counts(); },
      placeholder: state.tab === 'project' ? 'Search project, project no., brand or PMT name…' : 'Search task, task no., project, project no. or PMT name…' }));
    list = state.tab === 'project'
      ? itemList({ pinType: 'work-requests', columns: requestColumns({ withCol: true }), card: requestCard,
        link: (r) => `/work-requests/${r.public_id || r.id}`, onLoad: (res) => tabs.setCount('project', res.total),
        load: (p) => get('/work-requests', { ...p, ...listParams() }),
        empty: { icon: 'folder', title: 'Nothing here', text: 'Try another word or remove the filters.' } })
      : itemList({ pinType: 'tasks', columns: taskColumns({ withCol: true }), card: taskCard, link: taskLink, rowClass: kindClass,
        onLoad: (res) => { if (res.kinds) { tabs.setCount('task', res.kinds.task); tabs.setCount('change', res.kinds.change); } },
        load: (p) => get('/tasks', { ...p, kind: state.tab, ...listParams() }),
        empty: { icon: 'tasks', title: 'Nothing here', text: 'Try another word or remove the filters.' } });
    box.replaceChildren(list.el);
    counts();
  }
  el.append(h('div.section-title', h('h2', `Work of ${m.name.split(' ')[0]}`)), tabs.el, hint, bar, box);
  paint();
}

// a task in a change round opens that change's own page (item 96)
const taskLink = (t) => (Number(t.current_revision_no) > 1 && t.change_public_id ? `/tasks/${t.public_id}/v${t.current_revision_no}/changes/${t.change_public_id}` : `/tasks/${t.public_id || t.id}`);
const stat = (n, label, tone) => h('div.tstat', { class: tone ? `t-${tone}` : '' }, h('b', String(n || 0)), h('span', label));
