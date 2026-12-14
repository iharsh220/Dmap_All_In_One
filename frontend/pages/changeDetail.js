// Item 96 (user 2026-12-14): one change on its own page.
// URL: /tasks/<task uuid>/v<round>/changes/<change uuid>  (a short /changes/<id> link swaps to it).
// Shows what was asked, who did it, its deliveries + decisions, its OWN comments, its steps,
// and the chain Task -> Change 1 -> Change 2 ... with this one marked.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { can, kind, session } from '../assets/js/core/session.js';
import { fmtDate, fmtDateTime, refreshPage } from '../assets/js/core/ui.js';
import { statusBadge } from '../components/list.js';
import { actionBar } from '../components/actions.js';
import { filesPanel } from '../components/files.js';
import { commentsPanel } from '../components/comments.js';
import { timeline } from '../components/timeline.js';
import { changeBox, deliveriesCard, kv } from './taskDetail.js';

const CR_STATUS = { OPEN: 'New', ACCEPTED: 'Accepted', IN_PROGRESS: 'In progress', RESOLVED: 'Done', REJECTED: 'Rejected', CANCELLED: 'Cancelled' };

export default async function changeDetail({ el, params, title }) {
  const d = await get(`/changes/${encodeURIComponent(params.changeId)}`);
  const { change: c, task: t } = d;
  // the address bar always shows the full URL with UUIDs (old, short or numeric links swap without a reload)
  const want = c.path;
  const now = window.location.pathname.replace(/\/+$/, '');
  if (!now.endsWith(want)) history.replaceState(history.state, '', href(want) + window.location.search + window.location.hash);
  title(`Change ${c.number} · ${t.task_no || 'Task'}`);

  el.append(h('div.detail-head',
    h('div.grow',
      h('div.crumb',
        h('a', { href: href(`/work-requests/${t.request_public_id || t.request_id}`) }, t.request_no || 'Request'), icon('chevronRight'),
        h('a', { href: href(`/tasks/${t.public_id}`) }, t.task_no || 'Task'), icon('chevronRight'),
        h('span', `Change ${c.number}`)),
      h('h1', t.title),
      h('div.row',
        h('span.badge.plain.b-change', `Change ${c.number}`), h('span.badge.plain.b-indigo', `Version ${c.version}`),
        h('span.badge', { class: c.status === 'RESOLVED' ? 'b-green' : c.status === 'CANCELLED' ? 'b-gray' : 'b-blue' }, CR_STATUS[c.status] || c.status),
        d.is_current ? statusBadge('task', t.status) : null,
        h('span.small.muted', c.change_no)))));

  el.append(chainCard(d.chain));

  if (!d.is_current) {
    const cur = d.chain.find((x) => x.current);
    el.append(h('div.view-only', icon('info'), h('div', h('b', 'An earlier change · read only'),
      h('div.small', 'The work goes on in the latest round. ', cur ? h('a', { href: href(cur.path) }, `Open ${cur.label} (${cur.version})`) : h('a', { href: href(`/tasks/${t.public_id}`) }, 'Open the task')))));
  }

  el.append(changeBox(c, d.chain.length - 1));

  // the buttons work on the task's current round, so only the latest change shows them
  if (d.is_current) {
    const active = t.assignments.find((a) => ['PENDING', 'ACCEPTED'].includes(a.status));
    const isAssignee = Boolean(active && Number(active.assignee_user_id) === Number(session.me.id));
    if (t.view_only) {
      el.append(h('div.view-only', icon('eye'), h('div', h('b', 'View only · a colleague\'s project'),
        h('div.small', 'You can see everything and write a comment. To approve or ask for changes, the owner has to hand the project over to you.'))));
    } else el.append(actionBar({ entity: 'task', row: t, isAssignee, workRequestId: t.request_id, onDone: () => refreshPage() }));
  }

  const rev = d.revision || {};
  const details = h('div.card', h('div.card-head', h('h2', 'This change')), h('div.card-body.stack',
    h('dl.kv',
      kv('Asked by', c.requested_by_name), kv('Asked on', c.requested_at ? fmtDateTime(c.requested_at) : null),
      kv(kind() === 'pmt' ? 'Team' : 'Artist', d.artist ? `${d.artist}${d.artist_done ? ' (done)' : ''}` : 'Not assigned'),
      kv('Deadline', c.deadline ? fmtDate(c.deadline) : rev.deadline ? fmtDate(rev.deadline) : null),
      kv('Start date', c.start_date ? fmtDate(c.start_date) : null), kv('End date (submitted)', c.end_date ? fmtDate(c.end_date) : null),
      kv('Work pages', c.quantity || null),
      kv('Accepted', c.accepted_at ? fmtDateTime(c.accepted_at) : null), kv('Done', c.resolved_at ? fmtDateTime(c.resolved_at) : null),
      kv('Cancelled', c.cancelled_at ? `${fmtDateTime(c.cancelled_at)}${c.cancel_reason ? ` · ${c.cancel_reason}` : ''}` : null),
      kv('Task', `${t.task_no} · ${t.task_type || ''}`.replace(/ · $/, '')), kv('Creative team', t.handling_division))));

  const deliveries = deliveriesCard(rev.id ? [rev] : [], d.submissions, d.decisions, `Deliveries of this change (${c.version})`);
  const comments = commentsPanel(`/changes/${c.public_id}`); // its own thread
  const files = filesPanel(`/tasks/${t.id}`, { canUpload: can('attachment.upload') && !t.view_only });
  el.append(h('div.grid-2',
    h('div.stack', details, deliveries, h('div.card', { id: 'comments' }, h('div.card-head', h('h2', 'Comments on this change')), h('div.card-body', comments.el))),
    h('div.stack',
      h('div.card', { id: 'files' }, h('div.card-head', h('h2', 'Files of the task')), h('div.card-body', files.el)),
      h('div.card', h('div.card-head', h('h2', 'Steps of this change')), h('div.card-body', d.history.length ? timeline('task', d.history) : h('p.small.muted', 'No steps yet.'))))));
}

// Task -> Change 1 -> Change 2 ... ; this one marked, every step opens its page
function chainCard(chain) {
  return h('nav.card.chg-chain', { 'aria-label': 'Task and its changes' }, h('div.card-body',
    h('div.label', `Task and its changes (${chain.length - 1})`),
    h('ol.chain', chain.map((x) => h('li', { class: x.selected ? 'here' : '' },
      x.selected ? h('span.chain-step', { 'aria-current': 'page' }, h('b', x.label), h('span.small', x.version))
        : h('a.chain-step', { href: href(x.path), title: x.reason || x.label }, h('b', x.label), h('span.small', x.version)),
      x.current ? h('span.chain-now', 'Now') : null)))));
}
