// One task: whose turn + one-tap actions, deliveries (R1.S1, R1.S2 …) with the
// review decisions under each, files, comments and the timeline.
import { h, icon } from '../assets/js/core/dom.js';
import { get, put, download } from '../assets/js/core/api.js';
import { href, go, showPublicId } from '../assets/js/core/router.js';
import { session, can, kind } from '../assets/js/core/session.js';
import { fmtDate, fmtDateTime, dueInfo, refreshPage, ago, toastError, modal, field, toast } from '../assets/js/core/ui.js';
import { statusBadge, secondPills, pinButton, typeMark, oldTag, closedOldTag } from '../components/list.js';
import { phaseOf, phaseFromStep } from '../assets/js/core/phase.js';
import { actionBar } from '../components/actions.js';
import { briefBox } from '../components/brief.js'; // item 144
import { fileRow, safeLink } from '../components/files.js';
import { assetsOutput } from '../components/assetsOutput.js'; // item 201
import { projectInfoCard } from '../components/projectInfo.js'; // item 201
import { outputBox } from '../components/output.js'; // item 139
import { commentsPanel } from '../components/comments.js';
import { section, openCloseAll } from '../components/section.js';
import { timeline, timelineTableButton } from '../components/timeline.js';
import { deleteButton } from '../components/deleteButton.js';
import { rawFileCard } from '../components/rawFile.js';
import { qcCard } from '../components/qc.js';
import { complexityBadge, complexityPicker, complexityText } from '../components/complexity.js';
import { canPreview, openPreview } from '../components/preview.js';
import { linksCard } from '../components/links.js';
import { changeChain } from '../components/changeChain.js';
import { compareButton } from '../components/compare.js';
import { watchPage } from '../components/live.js';
import { correctButton } from '../components/adminCorrect.js'; // item 123
import { editTaskButton } from '../components/editTask.js'; // item 153
import { reviewWaitBox } from '../components/reviewWait.js'; // item 161
import { nameWithLeave } from '../components/onLeave.js'; // item 169

const CLOSED = ['COMPLETED', 'CANCELLED'];
const ORIGIN = { initial: 'First work', original: 'First work', pmt_review: 'Changes from review', post_completion: 'Change after completion', manager_rework: 'Fixed after the check', change_request: 'Change round' };

export default async function taskDetail({ el, params, title }) {
  const t = await get(`/tasks/${encodeURIComponent(params.id)}`);
  showPublicId('/tasks', params.id, t.public_id); // the URL shows the UUID
  title(t.task_no || 'Task');
  watchPage(t.request_id, t.last_step);
  // item 105 (U4, U15): after a change was asked this page is version 1: only its data, its own dates, no buttons
  const cur = (t.changes || []).find((c) => c.current);
  const old = Boolean(cur && cur.public_id);
  if (old && ['#qc', '#raw-file'].includes(location.hash)) { go(changePath(t.public_id, cur) + location.hash, { replace: true }); return; }
  const r1 = t.revisions[0] || {};
  const dates = old ? r1.dates : t.dates;
  const state = old ? 'COMPLETED' : t.status;
  const active = t.assignments.find((a) => ['PENDING', 'ACCEPTED'].includes(a.status) && (!old || Number(a.revision_id) === Number(r1.id)));
  const isAssignee = Boolean(active && Number(active.assignee_user_id) === Number(session.me.id));
  const doneBy = !active ? [...t.assignments].reverse().find((a) => a.status === 'COMPLETED' && (!old || Number(a.revision_id) === Number(r1.id))) : null; // completed task: who did it
  // item 129: a cancelled task still shows who had it
  const stoppedBy = !active && !doneBy ? [...t.assignments].reverse().find((a) => a.status === 'RELEASED' && a.assignment_role !== 'delegated_manager' && (!old || Number(a.revision_id) === Number(r1.id))) : null;
  const due = old ? null : dueInfo(t.deadline, CLOSED.includes(t.status));

  el.append(h('div.detail-head',
    h('div.grow',
      h('div.crumb', h('a', { href: href(`/work-requests/${t.request_public_id || t.request_id}`) }, typeMark('project'), t.request_no || 'Request'), icon('chevronRight'), h('span', typeMark('task'), t.task_no || '')),
      h('h1', typeMark(Number(t.current_revision_no) > 1 ? 'change' : 'task'), t.title), // item 120
      h('div.row', old ? h('span.badge.b-gray', 'Earlier version') : statusBadge('task', t.status, null, t.phase), ...(old ? [] : secondPills({ ...t, my_turn: false })), h('span.badge.plain.b-indigo', `Version ${old ? 1 : t.current_revision_no}`), oldTag(t.task_no),
        complexityBadge(t.complexity, { withLabel: true }) || (kind() !== 'pmt' ? h('span.cx.cx-none', 'Difficulty: not set') : null),
        can('task.create') && kind() !== 'pmt' && !t.view_only && !old && !['CANCELLED'].includes(t.status)
          ? h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: () => editComplexity(t) }, 'Change level') : null,
        due ? h('span.small', { class: due.cls }, icon('calendar'), ' ', due.text) : null),
      // item 112: what happened to the latest change (on hold, cancelled, done ...), one click to open it
      !old && t.latest_change ? h('div.row.latest-chg',
        h('a.cb-status', { class: crClass(t.latest_change), href: href(changePath(t.public_id, t.latest_change)), title: 'Open the latest change' },
          `Latest change: Change ${t.latest_change.number} · ${crLabel(t.latest_change)}`),
        t.latest_change.phase === 'cancelled' && t.latest_change.cancel_reason ? h('span.small.muted', `Reason: ${t.latest_change.cancel_reason}`) : null) : null),
    h('div.row', { style: { gap: '8px' } }, old ? null : editTaskButton(t, () => refreshPage()), correctButton('task', t.id), pinButton('tasks', t, null))));

  // item 96 (user 2026-12-14): the same chain as on the change pages, the task itself marked
  const changesList = changesCard(t);
  if ((t.changes || []).length) {
    const chain = [{ label: 'Task', version: 'v1', path: `/tasks/${t.public_id}`, selected: true },
      ...[...t.changes].sort((a, b) => a.revision_no - b.revision_no).map((c) => ({ label: `Change ${c.revision_no - 1}`, version: `v${c.revision_no}`,
        path: changePath(t.public_id, c), current: Boolean(c.current), reason: c.reason }))];
    el.append(changeChain(chain, { onMore: () => { changesList.showAll(); changesList.el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }));
  }
  if (old) el.append(latestBox(t, cur));

  // item 139: the output of this round first, its buttons right under it, then everything else
  const out = outputBox({ taskId: t.id, status: t.status, submissions: t.submissions, decisions: t.decisions, old,
    revisionId: old ? r1.id : t.current_revision_id, canAct: !t.view_only });
  if (out) el.append(out);
  const notes = [];
  if (t.delegated && !old) { // item 26: handled by another division's manager for this project
    notes.push(h('div.dlg-box', icon('users'), h('div', h('b', `With sister vertical: ${t.handling_division || ''}${t.task_manager_name ? ` · ${t.task_manager_name}` : ''}`),
      h('div.small', `Sent by ${t.project_division || 'the project team'}. Their manager chooses who does it and the deadline. Both managers can approve the work.`))));
  }
  if (t.my_part === 'former') { // user 2026-12-08: the artist who did it before keeps read access
    notes.push(h('div.former-box', icon('info'), h('div', h('b', t.now_with ? `Now with ${t.now_with}` : 'Given to someone else'),
      h('div.small', 'You worked on this before, so you can still see everything. Only the person who has it now can submit work.'))));
  }
  // item 154: approved as internal work: the requester sees the task, not its work
  if (t.is_internal && t.status === 'COMPLETED' && Number(t.legacy_closed)) notes.push(h('div.former-box', icon('lock'), h('div', h('b', 'Closed in old D-Map'), // item 164
    h('div.small', 'This was closed in the old D-Map without being shared with the requester.'))));
  else if (t.is_internal && t.status === 'COMPLETED' && kind() === 'pmt') notes.push(h('div.former-box', icon('lock'), h('div', h('b', 'Done internally'),
    h('div.small', 'The creative team finished this part inside the team. There is nothing for you to check here.'))));
  if (!out) el.append(...notes);
  const rwBox = old ? null : reviewWaitBox(t, () => refreshPage()); // item 161
  if (rwBox) el.append(rwBox);
  if (old) { /* the buttons are on the latest version */ } else if (t.view_only) {
    el.append(t.team_view // item 202: my team member's task in another team's project
      ? h('div.view-only', icon('eye'), h('div', h('b', 'View only · your team member\'s work'),
        h('div.small', `This task belongs to ${t.handling_division || 'another team'}'s project. You can see it and write a comment; its manager assigns, checks and approves it.`)))
      : h('div.view-only', icon('eye'), h('div', h('b', 'View only · a colleague\'s project'),
        h('div.small', 'You can see everything and write a comment. To approve or ask for changes, the owner has to hand the project over to you.'))));
  } else el.append(actionBar({ entity: 'task', row: t, isAssignee, workRequestId: t.request_id, onDone: () => refreshPage() }));
  if (out) el.append(...notes);
  const brief = old ? null : briefBox(t, { workRequestId: t.request_id, onDone: () => refreshPage() });
  if (brief) el.append(brief);
  // item 73: waits for linked work -> it can be accepted, not started
  if (!old && t.waiting && !['COMPLETED', 'CANCELLED'].includes(t.status)) {
    const open = (t.waits_for || []).filter((l) => !l.done);
    el.append(h('div.warn-box.wf-wait', icon('alert'), h('div', h('b', 'Other work must be ready first'),
      h('div.small', `${open.map((l) => `${l.task_no} ${l.title}${l.division ? ` (${l.division})` : ''}`).join(', ')}. You can start when ${open.length > 1 ? 'they are' : 'it is'} approved. D-Map tells you.`))));
  }
  if (dates) el.append(datesCard(dates, state, 'Dates of the task')); // item 30
  if (location.hash === '#changes' && changesList) setTimeout(() => { changesList.showAll(); changesList.el.scrollIntoView({ block: 'start' }); }, 50); // "…" on a change page
  if (!old) await extraCards(el, t);

  const details = h('div.card', h('div.card-head', h('h2', 'Details')), h('div.card-body.stack',
    h('dl.kv', kv('Request', t.request_title), kv('Task type', t.task_type), kv('Creative team', t.handling_division),
      kv(kind() === 'pmt' ? 'Team' : 'Artist', active ? nameWithLeave(active.assignee_name, active.assignee_user_id) : (doneBy ? `${doneBy.assignee_name} (done)` : stoppedBy ? `${stoppedBy.assignee_name} (stopped)` : 'Nobody yet')), kv('Deadline', dates && dates.planned.deadline ? fmtDate(dates.planned.deadline) : t.last_deadline ? `${fmtDate(t.last_deadline)} (last set)` : null), // item 119 (C)
      kv('Complexity', complexityText(t.complexity)), kv('Quantity', t.quantity || null), kv('Created', fmtDate(t.created_at))),
    t.description ? h('div', h('div.label', { style: { marginBottom: '6px' } }, 'Instructions'), h('div.prose', t.description)) : null,
    t.link && !t.submissions.some((s) => s.link === t.link) ? h('div', h('div.label', { style: { marginBottom: '6px' } }, 'Link'), safeLink(t.link)) : null)); // old D-Map: the same link as the delivery is shown once

  const deliveries = deliveriesCard(old ? [r1] : t.revisions.filter((r) => !(t.changes || []).some((c) => c.status === 'CANCELLED' && Number(c.revision_id) === Number(r.id))), t.submissions, t.decisions, 'Deliveries', { taskId: t.id, compare: compareButton(t.id, t.revisions, t.submissions) }); // item 83

  // item 139: the output is at the top, so the list of all deliveries is one line until opened
  if (out) section(deliveries, { key: 'task.deliveries', hint: String(t.submissions.length) });
  // item 100: the work (deliveries + changes) stays open; the info cards open / close (closed by default)
  const toComment = /^#comment-\d+$/.test(location.hash);
  let cSec = null;
  const comments = commentsPanel(`/tasks/${t.id}`, { peek: !toComment,
    onInfo: ({ total, unread }) => cSec && cSec.setHint(total ? `${total}${unread ? ` · ${unread} new` : ''}` : 'none yet', { dot: unread > 0 }) });
  // item 201: Assets = the project's assets (anyone of the project adds them, any time); Output = this task's versions
  // (the creative team adds work files here, as before)
  const files = assetsOutput({ page: 'task', task: t, upload: { assets: can('attachment.upload') && !t.view_only,
    output: can('attachment.upload') && kind() !== 'pmt' && !t.view_only && !old }, open: location.hash === '#files' });
  // item 201 (user 2026-12-28 point 10): the project's details on the task page; loading the project is logged as a view
  const projBox = h('div');
  // item 204 (user 2026-12-29): the manager: the work waits for their check -> Output on top, else Assets on top
  const outTop = kind() === 'manager' && can('review.manager_decide') && t.status === 'MANAGER_REVIEW' && !t.view_only;
  get(`/work-requests/${t.work_request_id}`).then((wr) => { const s2 = section(projectInfoCard(wr), { key: 'task.project', hint: [wr.brand, wr.request_type].filter(Boolean).join(' · ') }); projBox.replaceWith(s2.el); })
    .catch(() => projBox.remove());
  section(details, { key: 'task.details', hint: [t.task_type, dates && dates.planned.deadline ? `deadline ${fmtDate(dates.planned.deadline)}` : ''].filter(Boolean).join(' · ') });
  const commentsCard = h('div.card', { id: 'comments-card' }, h('div.card-head', h('h2', 'Comments')), h('div.card-body',
    (t.changes || []).length ? h('p.small.muted', { style: { margin: '0 0 8px' } }, 'Comments on the task itself. Each change has its own comments on its page.') : null, comments.el));
  cSec = section(commentsCard, { key: 'task.comments', open: toComment, onOpen: () => comments.markRead() });
  if (toComment) cSec.open();
  const links = linksCard(t, { canEdit: can('task.assign') && kind() !== 'pmt' && !t.view_only && !old && !['COMPLETED', 'CANCELLED'].includes(t.status), onDone: () => refreshPage() }); // item 73
  if (links) section(links, { key: 'task.links', hint: String((t.waits_for || []).length || '') });
  const tl = section(h('div.card', h('div.card-head', h('h2', 'Timeline'), h('div.grow'), timelineTableButton('task', t.history, `Time per step · ${t.task_no}`)), h('div.card-body', timeline('task', t.history))),
    { key: 'task.timeline', hint: (t.history || []).length ? fmtDate(t.history[t.history.length - 1].occurred_at) : '' }).el;
  const grid = h('div.grid-2.sec-grid',
    h('div.stack', deliveries, changesList ? changesList.el : null, details, projBox, commentsCard),
    h('div.stack', links, ...(outTop ? [files.output.el, files.assets.el] : [files.assets.el, files.output.el]), tl));
  const dc = el.querySelector('.dates-card');
  const bar = h('div.sec-bar', openCloseAll(el));
  if (dc) el.insertBefore(bar, dc); else el.append(bar);
  el.append(grid);
  const delBtn = deleteButton({ what: 'task', path: `/tasks/${t.id}`, label: `${t.task_no} ${t.title}`, after: `/work-requests/${t.request_id}` });
  if (delBtn) el.append(h('div.danger-zone', delBtn));
}

// item 105 (U15): an old version only shows data and sends the user to the latest one
export function latestBox(t, cur) {
  const n = cur.revision_no - 1;
  return h('div.latest-box', icon('info'), h('div.grow', h('b', 'This is an old version. You can only read it.'),
    h('div.small', t.status === 'COMPLETED' ? `The work ended with Change ${n}.` : `The work goes on in Change ${n}. The buttons are there.`)),
  h('a.btn.btn-primary', { href: href(changePath(t.public_id, cur)) }, 'Go to the latest version', icon('chevronRight')));
}

// raw file (item 49) + QC questions (item 47): on the page of the latest version
export async function extraCards(el, t) {
  const raw = rawFileCard(t, { onDone: () => refreshPage() });
  if (raw) { el.append(raw); if (location.hash === '#raw-file') setTimeout(() => raw.scrollIntoView({ block: 'start' }), 50); }
  if (kind() !== 'pmt' && t.status === 'COMPLETED') {
    const qc = await qcCard(t, { onDone: () => refreshPage() });
    if (qc) { el.append(qc); if (location.hash === '#qc') setTimeout(() => qc.scrollIntoView({ block: 'start' }), 50); }
  }
}

// deliveries grouped per version (newest first); also used by the change page (item 96)
export function deliveriesCard(revisions, submissions, decisions, title = 'Deliveries', { compare = null, taskId = null } = {}) { // item 83: compare = a head button
  const spots = new Map(); // submission id -> where its files go (item 105: check the work right here)
  const byRev = [...revisions].reverse().map((r) => {
    const subs = submissions.filter((s) => s.revision_id === r.id).reverse();
    return h('div.version',
      h('div.vh', h('span.vl', `Version ${r.revision_no}`), h('span.muted', ORIGIN[r.origin] || r.origin), h('div', { style: { flex: '1' } }),
        h('span.badge', { class: r.status === 'open' ? 'b-blue' : r.status === 'completed' ? 'b-green' : 'b-gray' }, { open: 'In work', completed: 'Done', cancelled: 'Cancelled' }[r.status] || r.status)),
      subs.length ? subs.map((s) => {
        const ds = decisions.filter((d) => d.submission_id === s.id);
        const spot = h('div.files.dl-files'); spots.set(Number(s.id), spot);
        return h('div', { style: { marginTop: '10px', paddingTop: '10px', borderTop: '1px dashed var(--border)' } },
          h('div.row', h('b', { title: s.version_label }, `Delivery ${s.submission_no || ''}`.trim()), h('span.small.muted', `${s.submitted_by_name || ''} · ${fmtDateTime(s.submitted_at)}`)),
          s.comments ? h('div.prose', { style: { marginTop: '4px' } }, s.comments) : null,
          s.link ? h('div', { style: { marginTop: '4px' } }, safeLink(s.link)) : null,
          spot,
          (s.metrics || []).length || s.quantity != null ? h('div.met-chips', s.quantity != null ? h('span.met', h('b', String(s.quantity)), ' pages / items') : null, (s.metrics || []).map((m) => h('span.met', m.type === 'boolean' ? (m.value ? `✓ ${m.label}` : null) : [h('b', String(m.value)), ` ${m.label}`])).filter((x) => x.textContent)) : null,
          (s.corrections || []).map((c) => h('div.small.corr', icon('edit'), ` ${c.field_label}: ${c.old_value === null ? 'empty' : c.old_value} → `, h('b', String(c.new_value)), ` · corrected by ${c.corrected_by_name} · ${fmtDateTime(c.corrected_at)}${c.reason ? ` · “${c.reason}”` : ''}`)), // item 105 (U22)
          ds.map((d) => h('div.small', { style: { marginTop: '6px', display: 'flex', gap: '6px', alignItems: 'baseline', flexWrap: 'wrap' } },
            h('span.badge', { class: d.decision === 'approved' ? 'b-green' : 'b-orange' }, `${d.stage === 'pmt' ? 'Requester' : 'Manager'}: ${{ approved: 'approved', rejected: 'sent back', changes_requested: 'asked for changes' }[d.decision] || d.decision}`),
            h('span.muted', `${d.reviewer_name || ''} · ${fmtDateTime(d.decided_at)}`), d.reason ? h('span', `“${d.reason}”`) : null)));
      }) : h('p.small.light', { style: { marginTop: '8px' } }, 'Nothing delivered yet.'));
  });
  if (taskId && spots.size) {
    get(`/tasks/${taskId}/attachments`).then(({ items }) => items.filter((f) => f.purpose === 'submission' && spots.has(Number(f.submission_id)))
      .forEach((f) => spots.get(Number(f.submission_id)).append(fileRow(f)))).catch(() => {}); // the Files box shows the same files
  }
  return h('div.card', h('div.card-head', h('h2', title), compare), h('div.card-body', byRev.length ? byRev : h('p.muted', 'No versions yet.')));
}

// item 96: path of a change page
export const changePath = (taskPublicId, c) => `/tasks/${taskPublicId}/v${c.revision_no}/changes/${c.public_id}`;
// item 112: a change shows the server's status (on hold / cancelled follow the task); older pages fall back to the step
export const crLabel = (c) => c.phase_label || (phaseOf(phaseFromStep('change_request', c.status)) || {}).label || c.status;
const crClass = (c) => `ph-${c.phase || phaseFromStep('change_request', c.status) || 'x'}`;

// item 96: the task page lists its changes; each row opens the change's own page
// many changes (user 2026-12-14: "v20 tak"): newest first, the latest 5 shown, "Show all" opens the rest
const CHG_FIRST = 5;
function changesCard(t) {
  const list = [...(t.changes || [])].sort((a, b) => b.revision_no - a.revision_no);
  if (!list.length) return null;
  const row = (c) => h('li', h('a.chg-row', { href: href(changePath(t.public_id, c)) },
    h('span.chg-no', `Change ${c.revision_no - 1}`), h('span.chg-v', `v${c.revision_no}`),
    h('span.chg-what', c.reason || c.change_no, closedOldTag(c) ? [' ', closedOldTag(c)] : null), // item 164
    h('span.chg-meta.small.muted', `${c.requested_by_name || '—'} · ${fmtDate(c.requested_at)}`),
    h('span.cb-status', { class: `${c.current ? 'now ' : ''}${crClass(c)}` }, c.current ? `Now · ${crLabel(c)}` : crLabel(c)),
    icon('chevronRight')));
  const ol = h('ol.chg-rows', list.slice(0, CHG_FIRST).map(row));
  const more = list.length > CHG_FIRST ? h('button.btn.btn-ghost.btn-sm.chg-all', { type: 'button', onclick: () => showAll() }, `Show all ${list.length} changes`) : null;
  function showAll() { ol.replaceChildren(...list.map(row)); if (more) more.remove(); }
  const el = h('div.card.chg-list', { id: 'changes' }, h('div.card-head', h('h2', `Changes on this task (${list.length})`)), h('div.card-body', ol, more));
  return { el, showAll };
}

const CR_FROM = { pmt_review: 'The requester asked for changes', post_completion: 'The requester asked for changes after approving', manager_initiated: 'The manager asked for changes' };

export function changeBox(c, total, { link } = {}) {
  const fileBtn = (f) => h('button.cb-file', { type: 'button', title: canPreview(f.original_name) ? `Open ${f.original_name}` : `Download ${f.original_name}`,
    onclick: async () => { try { await openPreview(f); } catch (e) { toastError(e); } } }, icon(canPreview(f.original_name) ? 'eye' : 'download'), h('span', f.original_name));
  return h('section.change-box', { 'aria-label': 'Changes asked' },
    h('div.cb-head',
      h('div.cb-title', icon('undo'), h('b', CR_FROM[c.origin] || 'Changes asked'),), // user 2026-12-14: no round / "x of y" label here (the chain shows it)
      h('span.cb-status', { class: crClass(c) }, crLabel(c))),
    link ? h('a.cb-open', { href: href(link) }, 'Open this change', icon('chevronRight')) : null,
    h('div.cb-who', `${c.requested_by_name || 'Someone'} · ${fmtDateTime(c.requested_at)} (${ago(c.requested_at)})`, ` · ${c.change_no}`,
      c.deadline ? h('span', ' · deadline ', h('b', fmtDate(c.deadline))) : null,
      c.start_date ? h('span', ' · started ', h('b', fmtDate(c.start_date))) : null,
      c.end_date ? h('span', ' · submitted ', h('b', fmtDate(c.end_date))) : null),
    h('div.cb-reason', c.reason),
    c.description ? h('div.cb-desc', c.description) : null,
    c.types.length ? h('div.cb-tags', c.types.map((x) => h('span.cb-tag', x))) : null,
    c.link ? h('div.cb-link', safeLink(c.link)) : null,
    c.files.length ? h('div.cb-files', h('div.cb-label', `Assets (${c.files.length})`), h('div.cb-flist', c.files.map(fileBtn))) : null);
}

export const kv = (k, v) => (v ? [h('div', h('dt', k), h('dd', v instanceof Node ? v : String(v)))] : null);

// item 30 (user 2026-12-08): planned dates next to what really happened (system times, never typed)
export function datesCard(d, status, name = 'Dates') {
  const p = d.planned || {}; const a = d.actual || {};
  const tag = d.days_late ? h('span.badge.b-orange', `${d.days_late} day${d.days_late > 1 ? 's' : ''} late`)
    : d.overdue_days ? h('span.badge.b-red', `Overdue ${d.overdue_days} day${d.overdue_days > 1 ? 's' : ''}`)
      : d.on_time ? h('span.badge.b-green', 'On time') : status !== 'CANCELLED' && p.deadline ? h('span.badge.b-blue', 'On track') : null;
  const cell = (k, v, when) => h('div.dt-cell', h('span.small.muted', k), h('b', v ? (when ? fmtDateTime(v) : fmtDate(v)) : '—'));
  const card = h('div.card.dates-card', h('div.card-head', h('h2', name), tag), h('div.card-body',
    h('div.dt-grid',
      h('div.dt-col', h('div.label', 'Planned'), cell('Start', p.start), p.deadline || !p.tat_days ? cell('Deadline', p.deadline) : h('div.dt-cell', h('span.small.muted', 'Deadline'), h('b', `${p.tat_days} working day${p.tat_days > 1 ? 's' : ''} after the work before it`)),
        p.expected_deadline ? cell('Wanted by (project manager)', p.expected_deadline) : null,
        p.deadline_moves ? cell('First deadline', p.first_deadline) : null, p.deadline_moves ? h('div.dt-cell', h('span.small.muted', 'Deadline moved'), h('b', `${p.deadline_moves} time${p.deadline_moves > 1 ? 's' : ''}`)) : null),
      h('div.dt-col', h('div.label', 'Actual'), cell('Start date', a.start_date), cell('End date (submitted)', a.end_date),
        a.manager_accepted_at ? cell('Manager accepted', a.manager_accepted_at, true) : null, cell(a.manager_accepted_at ? 'Artist accepted' : 'Accepted', a.accepted_at, true), cell('Started', a.started_at, true),
        cell('First delivered', a.first_delivered_at, true), cell('Approved', a.approved_at, true))),
    // user 2026-12-10: each manager approval (every submitted version that was approved)
    (a.manager_approvals || []).length ? h('div.dt-approvals', h('div.label', `Manager approvals (${a.manager_approvals.length})`),
      ...a.manager_approvals.map((m) => h('div.small', h('b', m.version || 'Version'), ' · submitted ', m.submitted_at ? fmtDateTime(m.submitted_at) : '—',
        ' · approved ', h('b', fmtDateTime(m.approved_at))))) : null,
    d.held_days ? h('p.small.muted', { style: { margin: '8px 0 0' } }, `On hold ${d.held_days} day${d.held_days > 1 ? 's' : ''}: not counted as late`) : null));
  // item 100: closed by default, the head still says the deadline + on time / late
  return section(card, { key: 'task.dates', hint: p.deadline ? `deadline ${fmtDate(p.deadline)}` : '' }).el;
}

// item 46: a manager changes the complexity (reason optional, logged)
function editComplexity(t) {
  const cx = complexityPicker({ value: t.complexity });
  const reason = h('input.input', { maxlength: '200', placeholder: 'Why? (optional)' });
  modal({ title: `Complexity · ${t.task_no}`, body: h('div.stack', cx.el, field('Reason', reason)),
    actions: [{ label: 'Cancel' }, { label: 'Save', kind: 'primary', onClick: async () => {
      if (!cx.value()) { toast('Choose a level', 'err'); return false; }
      try { await put(`/tasks/${t.id}/complexity`, { complexity: cx.value(), reason: reason.value.trim() || undefined }); } catch (e) { toastError(e); return false; }
      toast('Difficulty saved'); refreshPage(); return true;
    } }] });
}
