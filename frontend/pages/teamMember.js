// One team member (legacy memberDetails / memberalltasks): contact, workload, open tasks, open projects.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href, showPublicId } from '../assets/js/core/router.js';
import { initials, dueInfo, prio, ago } from '../assets/js/core/ui.js';
import { leaveTag } from '../components/onLeave.js'; // item 169
import { statusBadge, lockedTag, internalTag } from '../components/list.js';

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
      h('div.contact', h('a', { href: `mailto:${m.email}` }, icon('mail'), m.email), m.phone ? h('a', { href: `tel:${m.phone}` }, icon('phone'), m.phone) : null))),
    h('div.team-stats', { style: { margin: '16px 0' } }, pmtOnly
      ? [stat(m.open_projects, 'Open projects'), stat(m.waiting_projects, 'Waiting for them', 'orange')]
      : [stat(m.tasks_running, 'Tasks running', 'task'), stat(m.changes_running, 'Changes running', 'change'), stat(m.in_review, 'In review', 'violet'),
        stat(m.overdue, 'Overdue', 'red'), m.open_projects ? stat(m.open_projects, 'Open projects') : null]));

  // user 2026-12-08: Tasks running | Changes running | Open projects as tabs (one list at a time), like the project page
  const ofKind = (k) => m.tasks.filter((t) => (Number(t.current_revision_no) > 1 ? 'change' : 'task') === k);
  const tabs = [];
  if (!pmtOnly) {
    tabs.push({ id: 'task', tone: 'task', label: 'Tasks running', sub: 'New work', rows: ofKind('task') },
      { id: 'change', tone: 'change', label: 'Changes running', sub: 'Work sent back', rows: ofKind('change') });
  }
  if (m.projects.length || pmtOnly) tabs.push({ id: 'proj', tone: 'req', label: 'Open projects', sub: 'Projects', rows: m.projects });
  let active = (tabs.find((t) => t.rows.length) || tabs[0]).id;
  const body = h('div.pj-body');
  const btns = tabs.map((t) => {
    const b = h('button.work-tab', { type: 'button', role: 'tab', class: `wt-${t.tone}`, 'aria-selected': String(t.id === active) },
      h('b.wt-n', String(t.rows.length)), h('span.wt-l', t.label), h('span.wt-s', t.sub));
    b.addEventListener('click', () => { active = t.id; btns.forEach((x) => x.setAttribute('aria-selected', String(x === b))); show(); });
    return b;
  });
  // item 135: a row I may not open is shown, but is no link
  const row = (x, path, cls, ...kids) => (x.can_open === false ? h('div.item-card.locked', { class: cls, 'aria-disabled': 'true' }, ...kids) : h('a.item-card', { href: href(path), class: cls }, ...kids));
  function show() {
    const t = tabs.find((x) => x.id === active);
    if (!t.rows.length) {
      body.replaceChildren(h('div.empty', { style: { padding: '20px' } }, h('p', { task: 'No tasks running.', change: 'No changes running.', proj: 'No open projects.' }[t.id])));
      return;
    }
    body.replaceChildren(h('div', t.id === 'proj'
      ? t.rows.map((p) => row(p, `/work-requests/${p.public_id || p.id}`, '',
        h('div.top', h('div.t', p.title, h('div.small.light', { style: { fontWeight: 500 } }, `${p.request_no}${p.brand ? ` · ${p.brand}` : ''}`)), p.can_open === false ? lockedTag('No task of yours', 'c-grey lock-end') : null),
        h('div.meta', statusBadge('work_request', p.status, null, p.phase), prio(p.priority), h('span.muted', ago(p.updated_at)))))
      : t.rows.map((x) => {
        const d = dueInfo(x.deadline, false);
        return row(x, `/tasks/${x.public_id || x.id}`, `k-${t.id}`,
          h('div.top', h('div.t', x.title, h('div.small.light', { style: { fontWeight: 500 } },
            `${x.task_no}${t.id === 'change' ? ` · Change ${x.current_revision_no - 1}` : ''} · ${x.request_title}`)), x.can_open === false ? lockedTag('Not your task', 'c-grey lock-end') : null),
          h('div.meta', statusBadge('task', x.status, null, x.phase), internalTag(x), prio(x.priority), d ? h('span', { class: d.cls }, icon('calendar'), ' ', d.text) : null));
      })));
  }
  if (tabs.length) {
    show();
    el.append(h('div.card.pj-card', h('div.card-body',
      h('div.work-tabs.pj-tabs', { role: 'tablist', 'aria-label': 'Work of this person', style: { gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` } }, btns),
      body)));
  }
}

const stat = (n, label, tone) => h('div.tstat', { class: tone ? `t-${tone}` : '' }, h('b', String(n || 0)), h('span', label));
