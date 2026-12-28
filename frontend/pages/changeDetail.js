// Item 96 (user 2026-12-14): one change on its own page.
// URL: /tasks/<task uuid>/v<round>/changes/<change uuid>  (a short /changes/<id> link swaps to it).
// Shows what was asked, who did it, its deliveries + decisions, its OWN comments, its steps,
// and the chain Task -> Change 1 -> Change 2 ... with this one marked.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { can, kind, session } from '../assets/js/core/session.js';
import { fmtDate, fmtDateTime, refreshPage } from '../assets/js/core/ui.js';
import { statusBadge, secondPills, typeMark, oldTag, internalTag, closedOldTag } from '../components/list.js';
import { actionBar } from '../components/actions.js';
import { filesPanel, fileRow, fileDrop, uploadFiles } from '../components/files.js';
import { outputBox } from '../components/output.js'; // item 139
import { commentsPanel } from '../components/comments.js';
import { section, openCloseAll } from '../components/section.js';
import { timeline } from '../components/timeline.js';
import { briefBox } from '../components/brief.js'; // item 144
import { complexityText, complexityBadge } from '../components/complexity.js';
import { changeBox, deliveriesCard, datesCard, latestBox, extraCards, kv } from './taskDetail.js';
import { changeChain } from '../components/changeChain.js';
import { openCompare } from '../components/compare.js';
import { watchPage } from '../components/live.js';
import { correctButton } from '../components/adminCorrect.js'; // item 123
import { editChangeButton } from '../components/editTask.js'; // item 153
import { checkBox } from '../components/changeCheck.js'; // item 160
import { reviewWaitBox } from '../components/reviewWait.js'; // item 161
import { nameWithLeave } from '../components/onLeave.js'; // item 169


export default async function changeDetail({ el, params, title }) {
  const d = await get(`/changes/${encodeURIComponent(params.changeId)}`);
  const { change: c, task: t } = d;
  // the address bar always shows the full URL with UUIDs (old, short or numeric links swap without a reload)
  const want = c.path;
  const now = window.location.pathname.replace(/\/+$/, '');
  if (!now.endsWith(want)) history.replaceState(history.state, '', href(want) + window.location.search + window.location.hash);
  title(`Change ${c.number} · ${t.task_no || 'Task'}`);
  watchPage(t.request_id, t.last_step);

  el.append(h('div.detail-head',
    h('div.grow',
      h('div.crumb',
        h('a', { href: href(`/work-requests/${t.request_public_id || t.request_id}`) }, t.request_no || 'Request'), icon('chevronRight'),
        h('a', { href: href(`/tasks/${t.public_id}`) }, t.task_no || 'Task'), icon('chevronRight'),
        h('span', `Change ${c.number}`)),
      h('h1', typeMark('change'), t.title), // item 120
      h('div.row',
        h('span.badge.plain.b-change', `Change ${c.number}`), h('span.badge.plain.b-indigo', `Version ${c.version}`),
        // item 112: the change's own status (cancelled stays cancelled; the latest one follows the task: on hold, ...)
        statusBadge('change_request', c.status, null, c.phase), ...(closedOldTag(c) ? [closedOldTag(c)] : d.is_current ? secondPills({ ...t, my_turn: false }) : [internalTag(t)]), // item 164
        oldTag(c.change_no), complexityBadge(c.complexity, { withLabel: true }), h('span.small.muted', c.change_no))), // item 159
    h('div.row', { style: { gap: '8px' } }, d.is_current ? editChangeButton(c, t, () => refreshPage()) : null, correctButton('change', c.id))));

  el.append(changeChain(d.chain, { listPath: `/tasks/${t.public_id}#changes` })); // "…" -> the task's full list
  const check = checkBox(c, d, () => refreshPage()); // item 160
  if (check) el.append(check);

  if (!d.is_current) { // item 105 (U15): data only + the way to the latest version
    const cur = (t.changes || []).find((x) => x.current);
    el.append(cur ? latestBox(t, cur) : h('div.latest-box', icon('info'), h('div.grow', h('b', 'This is an old version. You can only read it.'),
      h('div.small', c.status === 'CANCELLED' ? 'This change was cancelled. The task is as it was before.' : 'The work goes on in the task.')),
    h('a.btn.btn-primary', { href: href(`/tasks/${t.public_id}`) }, 'Go to the latest version', icon('chevronRight'))));
  }

  // item 139: once this change is delivered, its output comes first, then the buttons, then what was asked.
  // While the team still works on it, what was asked stays on top.
  const out = outputBox({ taskId: t.id, status: t.status, submissions: d.submissions, decisions: d.decisions, old: !d.is_current,
    revisionId: (d.revision || {}).id, canAct: !t.view_only });
  const outFirst = Boolean(out) && (!d.is_current || ['MANAGER_REVIEW', 'PMT_REVIEW', 'COMPLETED'].includes(t.status));
  const linkSeen = (d.submissions || []).some((s) => s.link && s.link === c.link); // old D-Map kept the output link on the change
  const asked = changeBox(linkSeen ? { ...c, link: null } : c, d.chain.length - 1);
  if (!outFirst) el.append(asked);
  if (out) el.append(out);

  // the buttons work on the task's current round, so only the latest change shows them
  if (d.is_current) {
    const rwBox = reviewWaitBox(t, () => refreshPage()); // item 161
    if (rwBox) el.append(rwBox);
    const active = t.assignments.find((a) => ['PENDING', 'ACCEPTED'].includes(a.status));
    const isAssignee = Boolean(active && Number(active.assignee_user_id) === Number(session.me.id));
    if (t.view_only) {
      el.append(h('div.view-only', icon('eye'), h('div', h('b', 'View only · a colleague\'s project'),
        h('div.small', 'You can see everything and write a comment. To approve or ask for changes, the owner has to hand the project over to you.'))));
    } else el.append(actionBar({ entity: 'task', row: t, isAssignee, workRequestId: t.request_id, onDone: () => refreshPage() }));
  }

  if (outFirst) el.append(asked);
  const brief = d.is_current ? briefBox(t, { workRequestId: t.request_id, onDone: () => refreshPage() }) : null;
  if (brief) el.append(brief);

  const rev = d.revision || {};
  // item 105 (U4): the dates of THIS change: who accepted it when, its own deadline
  if (rev.dates) { rev.dates.actual.manager_accepted_at = c.accepted_at; el.append(datesCard(rev.dates, d.is_current ? t.status : c.status === 'CANCELLED' ? 'CANCELLED' : 'COMPLETED', 'Dates of this change')); }
  if (d.is_current) await extraCards(el, t);
  const details = h('div.card', h('div.card-head', h('h2', 'This change')), h('div.card-body.stack',
    h('dl.kv',
      kv('Asked by', c.requested_by_name), kv('Asked on', c.requested_at ? fmtDateTime(c.requested_at) : null),
      kv(kind() === 'pmt' ? 'Team' : 'Artist', d.artist ? (d.artist_done || d.artist_stopped ? `${d.artist}${d.artist_done ? ' (done)' : ' (stopped)'}` : nameWithLeave(d.artist)) : 'Nobody yet'), // item 169
      kv('Deadline', c.deadline ? fmtDate(c.deadline) : rev.deadline ? fmtDate(rev.deadline) : null),
      kv('Complexity', c.complexity ? complexityText(c.complexity) : t.complexity ? `${complexityText(t.complexity)} (of the task)` : complexityText(null)), // item 159: the change's own kv('Work pages', c.quantity || null),
      kv('Done', c.resolved_at ? fmtDateTime(c.resolved_at) : null),
      kv('Cancelled', c.cancelled_at ? `${fmtDateTime(c.cancelled_at)}${c.cancel_reason ? ` · ${c.cancel_reason}` : ''}` : null),
      kv('Task', `${t.task_no} · ${t.task_type || ''}`.replace(/ · $/, '')), kv('Creative team', t.handling_division))));

  // item 83: compare this change's delivery with the earlier versions of the task
  const cmp = Number(rev.revision_no) > 1 && (d.submissions || []).length ? h('button.btn.btn-secondary.btn-sm', { type: 'button', title: 'See this version next to an earlier one',
    onclick: () => openCompare(t.id, null, { focusRev: rev.revision_no }) }, icon('sliders'), 'Compare with earlier') : null;
  const deliveries = deliveriesCard(rev.id ? [rev] : [], d.submissions, d.decisions, `Deliveries of this change (${c.version})`, { compare: cmp, taskId: t.id });
  if (out) section(deliveries, { key: 'change.deliveries', hint: String(d.submissions.length) }); // item 139
  // item 100: deliveries stay open; the info cards open / close (closed by default)
  const toComment = /^#comment-\d+$/.test(location.hash);
  let cSec = null; let fSec = null;
  const comments = commentsPanel(`/changes/${c.public_id}`, { peek: !toComment, // its own thread
    onInfo: ({ total, unread }) => cSec && cSec.setHint(total ? `${total}${unread ? ` · ${unread} new` : ''}` : 'none yet', { dot: unread > 0 }) });
  const files = filesPanel(`/tasks/${t.id}`, { canUpload: can('attachment.upload') && kind() !== 'pmt' && !t.view_only && d.is_current, onCount: (n) => fSec && fSec.setHint(n ? String(n) : 'none yet') });
  // item 192 (user 2026-12-28 "change wale me artist ka and pmt ka alag se files, confusion hoga"): the files given WITH this
  // change (reference files, linked to it) get their own card next to its deliveries; "Files of the task" still lists every file
  const refBody = h('div.files', h('div.center', h('div.spinner')));
  const refCard = h('div.card', { id: 'change-files' }, h('div.card-head', h('h2', 'Reference files for this change')),
    h('div.card-body', h('p.small.muted', { style: { marginTop: '0' } }, `Files sent when Change ${c.number} was asked (for example by the requester). The work done for it is under Deliveries.`), refBody));
  const refSec = section(refCard, { key: 'change.refs' });
  const loadRefs = () => get(`/tasks/${t.id}/attachments`).then(({ items }) => {
    const mine = items.filter((f) => Number(f.change_request_id) === Number(c.id) && f.purpose !== 'submission');
    refSec.setHint(mine.length ? String(mine.length) : 'none');
    refBody.replaceChildren(...(mine.length ? mine.map((f) => fileRow(f)) : [h('p.small.muted', 'No files were sent with this change.')]));
  }).catch(() => { refSec.setHint('–'); refBody.replaceChildren(h('p.small.muted', 'The files could not be loaded. Open "Files of the task".')); });
  loadRefs();
  // item 193: only the person who asked for this change (the requester, or the manager who raised it) adds its reference files
  if (Number(c.requested_by) === Number(session.me && session.me.id) && d.is_current && !t.view_only && can('attachment.upload')) {
    refCard.querySelector('.card-body').append(fileDrop(async (picked) => {
      await uploadFiles(`/tasks/${t.id}/attachments`, picked, { purpose: 'change_reference', changeRequestId: c.id }); loadRefs(); files.reload && files.reload();
    }, { label: 'Add more reference files: drop here or tap to choose' }));
  }
  section(details, { key: 'change.details', hint: c.deadline ? `deadline ${fmtDate(c.deadline)}` : '' });
  const commentsCard = h('div.card', { id: 'comments' }, h('div.card-head', h('h2', 'Comments on this change')), h('div.card-body', comments.el));
  cSec = section(commentsCard, { key: 'change.comments', open: toComment, onOpen: () => comments.markRead() });
  if (toComment) cSec.open();
  fSec = section(h('div.card', { id: 'files' }, h('div.card-head', h('h2', 'Files of the task')), h('div.card-body', files.el)), { key: 'change.files' });
  const steps = section(h('div.card', h('div.card-head', h('h2', 'Steps of this change')), h('div.card-body', d.history.length ? timeline('task', d.history) : h('p.small.muted', 'No steps yet.'))),
    { key: 'change.steps', hint: d.history.length ? String(d.history.length) : '' }).el;
  // item 193 (user 2026-12-28): the requester mainly wants the output -> deliveries first; the artist first needs what was asked
  // -> reference files first; the manager: what was asked until the creative team sends work, then the work first
  const workFirst = kind() === 'pmt' || (kind() !== 'artist' && (d.submissions || []).length > 0);
  const firstTwo = workFirst ? [deliveries, refSec.el] : [refSec.el, deliveries];
  const grid = h('div.grid-2.sec-grid', h('div.stack', ...firstTwo, details, commentsCard), h('div.stack', fSec.el, steps));
  el.append(h('div.sec-bar', openCloseAll(grid)), grid);
}
