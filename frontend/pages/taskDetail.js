// One task: whose turn + one-tap actions, deliveries (R1.S1, R1.S2 …) with the
// review decisions under each, files, comments and the timeline.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { session, can } from '../assets/js/core/session.js';
import { fmtDate, fmtDateTime, dueInfo, refreshPage } from '../assets/js/core/ui.js';
import { statusBadge, pinButton } from '../components/list.js';
import { actionBar } from '../components/actions.js';
import { filesPanel } from '../components/files.js';
import { commentsPanel } from '../components/comments.js';
import { timeline } from '../components/timeline.js';

const CLOSED = ['COMPLETED', 'CANCELLED'];
const ORIGIN = { initial: 'First version', pmt_review: 'Changes from review', post_completion: 'Change after completion', manager_rework: 'Rework' };

export default async function taskDetail({ el, params, title }) {
  const t = await get(`/tasks/${encodeURIComponent(params.id)}`);
  title(t.task_no || 'Task');
  const active = t.assignments.find((a) => ['PENDING', 'ACCEPTED'].includes(a.status));
  const isAssignee = Boolean(active && Number(active.assignee_user_id) === Number(session.me.id));
  const due = dueInfo(t.deadline, CLOSED.includes(t.status));

  el.append(h('div.detail-head',
    h('div.grow',
      h('div.crumb', h('a', { href: href(`/work-requests/${t.request_id}`) }, t.request_no || 'Request'), icon('chevronRight'), h('span', t.task_no || '')),
      h('h1', t.title),
      h('div.row', statusBadge('task', t.status), h('span.badge.plain.b-indigo', `Version R${t.current_revision_no}`),
        due ? h('span.small', { class: due.cls }, icon('calendar'), ' ', due.text) : null)),
    pinButton('tasks', t, null)));

  el.append(actionBar({ entity: 'task', row: t, isAssignee, workRequestId: t.request_id, onDone: () => refreshPage() }));

  const details = h('div.card', h('div.card-head', h('h2', 'Details')), h('div.card-body.stack',
    h('dl.kv', kv('Request', t.request_title), kv('Task type', t.task_type), kv('Creative team', t.handling_division),
      kv('Artist', active ? active.assignee_name : 'Not assigned'), kv('Deadline', t.deadline ? fmtDate(t.deadline) : null),
      kv('Quantity', t.quantity || null), kv('Created', fmtDate(t.created_at))),
    t.description ? h('div', h('div.label', { style: { marginBottom: '6px' } }, 'Instructions'), h('div.prose', t.description)) : null,
    t.link ? h('div', h('div.label', { style: { marginBottom: '6px' } }, 'Link'), safeLink(t.link)) : null));

  // deliveries grouped per version (newest first)
  const byRev = [...t.revisions].reverse().map((r) => {
    const subs = t.submissions.filter((s) => s.revision_id === r.id).reverse();
    return h('div.version',
      h('div.vh', h('span.vl', `R${r.revision_no}`), h('span.muted', ORIGIN[r.origin] || r.origin), h('div', { style: { flex: '1' } }),
        h('span.badge', { class: r.status === 'open' ? 'b-blue' : r.status === 'completed' ? 'b-green' : 'b-gray' }, r.status)),
      subs.length ? subs.map((s) => {
        const ds = t.decisions.filter((d) => d.submission_id === s.id);
        return h('div', { style: { marginTop: '10px', paddingTop: '10px', borderTop: '1px dashed var(--border)' } },
          h('div.row', h('b', s.version_label), h('span.small.muted', `${s.submitted_by_name || ''} · ${fmtDateTime(s.submitted_at)}`)),
          s.comments ? h('div.prose', { style: { marginTop: '4px' } }, s.comments) : null,
          s.link ? h('div', { style: { marginTop: '4px' } }, safeLink(s.link)) : null,
          ds.map((d) => h('div.small', { style: { marginTop: '6px', display: 'flex', gap: '6px', alignItems: 'baseline', flexWrap: 'wrap' } },
            h('span.badge', { class: d.decision === 'approved' ? 'b-green' : 'b-orange' }, `${d.stage === 'pmt' ? 'PMT' : 'Manager'} ${d.decision.replace(/_/g, ' ')}`),
            h('span.muted', `${d.reviewer_name || ''} · ${fmtDateTime(d.decided_at)}`), d.reason ? h('span', `“${d.reason}”`) : null)));
      }) : h('p.small.light', { style: { marginTop: '8px' } }, 'Nothing delivered yet.'));
  });
  const deliveries = h('div.card', h('div.card-head', h('h2', 'Deliveries')), h('div.card-body', byRev.length ? byRev : h('p.muted', 'No versions yet.')));

  const comments = commentsPanel(`/tasks/${t.id}`);
  const files = filesPanel(`/tasks/${t.id}`, { canUpload: can('attachment.upload') });
  el.append(h('div.grid-2',
    h('div.stack', details, deliveries, h('div.card', h('div.card-head', h('h2', 'Comments')), h('div.card-body', comments.el))),
    h('div.stack',
      h('div.card', { id: 'files' }, h('div.card-head', h('h2', 'Files')), h('div.card-body', files.el)),
      h('div.card', h('div.card-head', h('h2', 'Timeline')), h('div.card-body', timeline('task', t.history))))));
}

const kv = (k, v) => (v ? [h('div', h('dt', k), h('dd', String(v)))] : null);

// only http(s) links become clickable
function safeLink(url) {
  const ok = /^https?:\/\//i.test(String(url));
  return ok ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', 'data-external': '' }, icon('external'), ' ', url) : h('span', String(url));
}
