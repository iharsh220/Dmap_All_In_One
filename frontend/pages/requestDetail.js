// One work request: what is needed, whose turn it is (one-tap actions), its tasks,
// files, comments and the timeline.
import { BRAND_LIBRARY, PMT_SIMPLE } from '../assets/js/core/features.js';
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post, del } from '../assets/js/core/api.js';
import { href, go, showPublicId } from '../assets/js/core/router.js';
import { canStartProject, can, kind, session } from '../assets/js/core/session.js';
import { fmtDate, prio, PRIO_LABEL, modal, field, toast, toastError, refreshPage, confirmBox, busy, errorBox } from '../assets/js/core/ui.js';
import { statusBadge, projectDue, secondPills, pinButton, typeMark, oldTag, lockedTag, withPill, internalTag, closedOldTag } from '../components/list.js';
import { correctButton } from '../components/adminCorrect.js'; // item 123
import { editDetailsButton } from '../components/editDetails.js'; // item 152 B
import { phaseOf } from '../assets/js/core/phase.js';
import { watchPage } from '../components/live.js';
import { actionBar, outputPicker, askChanges, managerPicker } from '../components/actions.js';
import { briefBox } from '../components/brief.js'; // item 144
import { filesCards, fileRow, linkRow } from '../components/files.js';
import { commentsPanel } from '../components/comments.js';
import { feedbackDialog, feedbackView, askFeedbackDialog } from '../components/feedback.js';
import { waitsForPicker } from '../components/links.js';
import { personDeadline, searchSelect, todayIndia } from '../components/workForm.js';
import { timeline, activityFeed, timelineTableButton } from '../components/timeline.js';
import { deleteButton } from '../components/deleteButton.js';
import { complexityPicker, complexityBadge } from '../components/complexity.js';
import { section, openCloseAll } from '../components/section.js';
import { templatePicker, deleteTemplate, CX_OPTS } from '../components/templates.js';
import { nameWithLeave } from '../components/onLeave.js'; // item 169

const CLOSED = ['COMPLETED', 'REJECTED', 'CANCELLED'];

export default async function requestDetail({ el, params, title }) {
  const wr = await get(`/work-requests/${encodeURIComponent(params.id)}`);
  showPublicId('/work-requests', params.id, wr.public_id); // the URL shows the UUID
  const pmt = kind() === 'pmt';
  const simple = PMT_SIMPLE && pmt; // item 195: the requester sees the project and its output only
  title(wr.request_no || 'Request');
  watchPage(wr.id, wr.last_step);
  const reload = () => refreshPage();
  const due = projectDue(wr);

  el.append(h('div.detail-head',
    h('div.grow',
      h('div.crumb', h('a', { href: href('/projects') }, 'Projects'), icon('chevronRight'), h('span', wr.request_no || '')),
      h('h1', typeMark('project'), wr.title), // item 120
      h('div.row', statusBadge('work_request', wr.status, null, wr.phase), ...secondPills({ ...wr, my_turn: false }), oldTag(wr.request_no),
        wr.status === 'REJECTED' ? h('span.small.muted', 'Not accepted by the manager') : null, prio(wr.priority), due ? h('span.small', { class: due.cls }, icon('calendar'), ' ', due.text) : null)),
    h('div.row', { style: { gap: '8px' } },
      wr.can_edit ? h('a.btn.btn-sm.btn-secondary', { href: href(`/work-requests/${wr.public_id}/edit`) }, icon('edit'), wr.status === 'DEFERRED' ? 'Change and send again' : 'Edit') : null,
      // item 86: copy this project into a new request (same brand, type, brief)
      canStartProject() && !['DRAFT'].includes(wr.status)
        ? h('a.btn.btn-sm.btn-secondary.repeat-btn', { href: href(`/work-requests/new?repeat=${wr.public_id}`), title: 'New request with the same details' }, icon('copy'), 'Repeat') : null,
      editDetailsButton(wr, () => refreshPage()), // item 152 B: the manager corrects wrong details (reason + the requester is told)
      correctButton('project', wr.id),
      pinButton('work-requests', wr, null))));

  if (wr.deferral) {
    const why = { insufficient_details: 'More details needed', incorrect_request_type: 'Wrong kind of work', other: 'Sent back' }[wr.deferral.reason] || 'Sent back';
    el.append(h('div.warn-box', { style: { marginBottom: '16px' } }, icon('undo'),
      h('div', { style: { flex: '1' } }, h('b', `${why} · ${wr.deferral.deferred_by_name || 'Creative manager'}`),
        wr.deferral.message ? h('div', { style: { marginTop: '4px' } }, `“${wr.deferral.message}”`) : null,
        wr.can_edit ? h('div.small', { style: { marginTop: '6px' } }, 'Fix the details with “Change and send again”.') : null)));
  }

  // item 144: a request scheduled for a later day
  if (wr.status === 'DRAFT' && wr.send_on) {
    el.append(h('div.info-box.sched-box', { style: { marginBottom: '16px' } }, icon('calendar'), h('div', h('b', `This request will be sent on ${fmtDate(wr.send_on)}`),
      h('div.small', 'Until then only you can see it. You can edit it, add files, cancel it or send it now. The tentative timeline starts on the day it is sent.'))));
  }

  if (wr.view_only) {
    el.append(h('div.view-only', icon('eye'), h('div', h('b', `View only · ${wr.requester_name || 'a colleague'}'s project`),
      h('div.small', 'You can see everything and write a comment (the manager and the team see it). To do anything else, they have to hand it over to you (Profile → When I am on leave).'))));
  } else el.append(actionBar({ entity: 'work_request', row: wr, workRequestId: wr.id, onDone: reload }));
  // items 64 + 71 (user 2026-12-10): the PMT reopens a completed project from here: pick the work, say what to change
  const doneWork = wr.tasks.filter((t) => t.status === 'COMPLETED');
  if (kind() === 'pmt' && !simple && !wr.view_only && can('change_request.create') && doneWork.length) { // item 195: simple = on each card
    const b = h('button.btn.btn-warn', { type: 'button' }, icon('undo'), 'Ask for changes');
    b.addEventListener('click', () => askChanges({ tasks: doneWork, dueDate: wr.execution_date || wr.due_date, onDone: reload }));
    el.append(h('div.action-bar.calm.reopen-bar', h('div.msg', icon('info'),
      wr.status === 'COMPLETED' ? 'The project is finished. Do you want a change?' : `${doneWork.length} approved task${doneWork.length > 1 ? 's' : ''}. Do you want a change?`), b));
  }

  const briefEl = briefBox(wr, { workRequestId: wr.id, onDone: reload });
  if (briefEl) el.append(briefEl);

  // left column
  const details = h('div.card',
    h('div.card-head', h('h2', 'Details')),
    h('div.card-body.stack',
      h('dl.kv',
        kv('Type of work', wr.request_type), kv('Project type', wr.project_type), kv('Brand', wr.brand && BRAND_LIBRARY && can('attachment.view') // item 87 (hidden for now: item 108): the brand's logos, fonts, guidelines
          ? h('span', wr.brand, ' ', h('a.small', { href: href(`/brands/${encodeURIComponent(String(wr.brand).trim())}`), title: 'Logos, fonts and guidelines of this brand' }, icon('folder'), ' Brand library'))
          : wr.brand),
        requesterBox(wr), // item 197: name, division, email + phone with copy (one full-width row)
        kv('Started by', ((wr.history || []).find((x) => x.raised_for) || {}).actor_name), kv('Creative team', wr.handling_division),
        kv('Urgency', PRIO_LABEL[wr.priority] ? `${PRIO_LABEL[wr.priority]} request` : null),
        // item 144: go live date = the requester's day; final deadline = the latest task / change deadline; before that only the tentative date
        kv('Go live date', wr.execution_date ? fmtDate(wr.execution_date) : null),
        wr.final_deadline ? kv('Final deadline', fmtDate(wr.final_deadline)) : kv('Tentative date', wr.due_date ? h('span', fmtDate(wr.due_date), h('span.small.muted.kv-note', 'The creative manager decides the final deadline')) : null),
        kv(wr.status === 'DRAFT' && wr.send_on ? 'Sends on' : '', wr.status === 'DRAFT' && wr.send_on ? fmtDate(wr.send_on) : null), kv('Raised on', fmtDate(wr.requested_at || wr.created_at)),
        kv(wr.managers && wr.managers.length > 1 ? 'Managers' : 'Manager', wr.managers && wr.managers.length
          ? h('div.mgr-list', wr.managers.map((m) => h('div.mgr', h('b', m.name), h('span.small.muted', ` ${m.division || ''}`),
            h('span.ptag', { class: m.role === 'task' ? 't-before' : 't-now' }, m.role === 'task' ? 'Task manager' : 'Project manager')))) : null)),
      h('div', h('div.label', { style: { marginBottom: '6px' } }, 'About the project'), h('div.prose', wr.description || '—')),
      chips('Where it will be used', wr.brief && wr.brief.output_devices),
      chips('Who it is for', wr.brief && wr.brief.target_audience),
      wr.remarks ? h('div', h('div.label', { style: { marginBottom: '6px' } }, 'Remarks'), h('div.prose', wr.remarks)) : null,
      wr.cancel_reason ? h('div.warn-box', icon('info'), h('div', h('b', 'Reason: '), wr.cancel_reason)) : null));

  // user 2026-12-14: only a manager of THIS project's team (the server says so); Add task only while open, templates also when completed
  const mayTasks = can('task.create') && wr.can_add_task !== false;
  // item 97: also on a COMPLETED project (adding a task reopens it; the PMT gets a mail)
  const canMakeTask = mayTasks && ['MANAGER_ACCEPTED', 'IN_PROGRESS', 'COMPLETED'].includes(wr.status);
  // user 2026-12-14: templates only from my team's tasks (project team, or my team when tasks were given to us)
  const canTemplate = can('task.create') && ['MANAGER_ACCEPTED', 'IN_PROGRESS', 'COMPLETED'].includes(wr.status) && (wr.template_divisions || []).length > 0;
  const act = pmt && !wr.view_only; // approve here only on my own (or handed over) project
  // item 100: info cards open / close (closed by default, one thin line each); the work area stays open, right under the actions.
  // A link to a comment (#comment-N) opens the Comments box.
  const toComment = /^#comment-\d+$/.test(location.hash);
  let cSec = null;
  const comments = commentsPanel(`/work-requests/${wr.id}`, { peek: !toComment,
    onInfo: ({ total, unread }) => cSec && cSec.setHint(total ? `${total}${unread ? ` · ${unread} new` : ''}` : 'none yet', { dot: unread > 0 }) });
  const trk = wr.tracker ? section(trackerCard(wr.tracker, pmt, wr), { key: 'project.tracker', open: pmt,
    hint: (wr.tracker.steps.find((x) => x.key === wr.tracker.now) || {}).label || '' }).el : null;
  section(details, { key: 'project.details', hint: [wr.request_type, wr.brand].filter(Boolean).join(' · ') });
  // item 110 (user 2026-12-17): no "Progress" card with a percentage ("kitne progress hua vo kaam ka nai hai"); the 5 steps above stay
  const commentsCard = h('div.card', { id: 'comments-card' }, h('div.card-head', h('h2', 'Comments')), h('div.card-body', comments.el));
  cSec = section(commentsCard, { key: 'project.comments', open: toComment, onOpen: () => comments.markRead() });
  if (toComment) cSec.open();
  const left = h('div.stack', trk, simple ? pmtWorkArea(wr, { act, reload }) : workArea(wr, { pmt, act, reload, canMakeTask, canTemplate }), details, commentsCard);

  // right column
  // item 193 (user 2026-12-28): the project's files are the requester's: only the PMT adds them (and the manager who started
  // the project for / as the requester adds its brief; admin for corrections). The creative team adds its files on the task.
  const meId = Number(session.me && session.me.id);
  const mgrOwn = kind() === 'manager' && [wr.created_by, wr.requester_user_id].some((x) => Number(x) === meId);
  // item 198: two cards, Assets (requester; uploads go here) and Output (creative team)
  const files = filesCards(`/work-requests/${wr.id}`, { canUpload: can('attachment.upload') && !wr.view_only && (pmt || mgrOwn || kind() === 'admin'),
    purpose: pmt ? 'pmt_upload' : mgrOwn ? 'request_brief' : undefined, uploadTo: 'asset', key: 'project', open: location.hash === '#files' });
  // item 90: the client feedback given on this project (PMT side + managers; artists do not get it)
  // item 146: old D-Map project -> admin / manager "Ask for feedback"
  const askBtn = wr.can_ask_feedback ? h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: () => askFeedbackDialog(wr, reload).catch(toastError) }, icon('star'), 'Ask for feedback') : null;
  const fbCard = (wr.feedback || []).length || askBtn ? section(h('div.card', { id: 'feedback' }, h('div.card-head', h('h2', 'Client feedback'), h('div.grow'), askBtn),
    h('div.card-body', (wr.feedback || []).length ? feedbackView(wr.feedback) : h('p.small.muted', 'No feedback yet. This project was finished in the old D-Map, so the requester was not asked by itself.'))),
  { key: 'project.feedback', hint: String((wr.feedback || []).length) }).el : null;
  const lastStep = (wr.history || [])[wr.history.length - 1];
  const tl = section(h('div.card', h('div.card-head', h('h2', 'Timeline'), h('div.grow'), timelineTableButton('work_request', wr.history, `Time per step · ${wr.request_no}`)), h('div.card-body', timeline('work_request', wr.history))),
    { key: 'project.timeline', hint: lastStep ? (lastStep.occurred_at ? fmtDate(lastStep.occurred_at) : '') : '' }).el;
  const right = h('div.stack', fbCard, files.assets.el, files.output.el, simple ? null : tl); // item 195: simple = the Updates tab tells the story

  const grid = h('div.grid-2.sec-grid', left, right);
  el.append(h('div.sec-bar', openCloseAll(grid)), grid);
  // item 63: completed + my feedback missing -> the feedback form opens and must be sent
  if (wr.feedback_needed && !wr.view_only) {
    const ask = { ...(wr.feedback_later || {}), kind: 'project', id: wr.id, request_no: wr.request_no, title: wr.title };
    el.prepend(h('div.warn-box.fb-due', { style: { marginBottom: '12px' } }, icon('alert'),
      h('div', { style: { flex: '1' } }, h('b', 'Client feedback needed.'), ' The project is complete. Please rate it.'),
      h('button.btn.btn-sm.btn-primary', { type: 'button', onclick: () => feedbackDialog(ask) }, 'Give feedback')));
  }
  // item 60: files expire N days after the project ended
  const fx = wr.files_expiry;
  if (fx && fx.files_live && fx.days_left <= fx.warn_days) {
    el.prepend(h('div.warn-box.fx-due', { style: { marginBottom: '12px' } }, icon('alert'),
      h('div', h('b', fx.days_left ? `Files of this project expire in ${fx.days_left} day${fx.days_left === 1 ? '' : 's'}` : 'Files of this project expire today'),
        ` (${fmtDate(fx.expires_at)}). Download what you need before then. Links stay here.`)));
  } else if (fx && fx.files_expired && !fx.files_live) {
    el.prepend(h('div.info-box.fx-gone', { style: { marginBottom: '12px' } }, icon('file'),
      h('div', h('b', 'Files expired.'), ` They were deleted ${fx.days} days after the project ended. Use "Request file" next to a file to ask the manager for it. Links were not deleted.`)));
  }
  const delBtn = wr.can_manage && !wr.can_manage.delete ? null : deleteButton({ what: 'project', path: `/work-requests/${wr.id}`, label: `${wr.request_no} ${wr.title}`, after: '/work-requests' });
  if (delBtn) el.append(h('div.danger-zone', delBtn));
}

// progress: how much of the project is done (cancelled work left out)
/*
 * Item 85: where the project is, in 5 steps (Request > Accepted > In work > Review > Delivered).
 * Done steps show the date it happened; the step now is marked; Delivered shows the expected date.
 * Wide screen = one row; phone = a list going down.
 */
function trackerCard(tr, pmt, wr = {}) {
  const LATE = { past_due: tr.used_on ? 'Late: the go live date has passed' : 'Late: the date it was needed has passed', planned_after_due: tr.used_on ? 'Will be ready after the go live date' : 'Will be ready after the date it is needed' };
  const step = (x, i) => {
    let note = x.note;
    if (x.key === 'review' && tr.tasks.waiting_review) note = pmt ? `${tr.tasks.waiting_review} waiting for your review` : `${tr.tasks.waiting_review} with the requester`;
    const when = x.done_at ? fmtDate(x.done_at) : x.expected ? `Expected ${fmtDate(x.expected)}` : x.state === 'now' ? 'Now' : '—';
    return h('li.trk-step', { class: `is-${x.state}`, 'aria-current': x.state === 'now' || x.state === 'stopped' ? 'step' : null },
      h('span.trk-dot', x.state === 'done' ? icon('check') : String(i + 1)),
      h('div.trk-txt', h('b', x.label), h('span.trk-when', when), note ? h('span.small.muted', note) : null));
  };
  const foot = [];
  // item 119 (A4): the status line above says on hold / cancelled in the 9 words; only a draft keeps its note
  if (tr.stopped && wr.status === 'DRAFT') foot.push(h('span.mchip.c-warn', tr.stopped));
  if (tr.delivered_on) foot.push(h('span.mchip.c-green', `Delivered on ${fmtDate(tr.delivered_on)}`));
  else if (tr.expected_delivery) foot.push(h('span.mchip.c-task', `${tr.tentative ? 'Tentative delivery' : 'Final deadline'} ${fmtDate(tr.expected_delivery)}`));
  if (tr.date_coming) foot.push(h('span.mchip.c-change', 'New date coming: the creative manager sets it')); // item 105 (U13)
  if (tr.needed_by && !tr.delivered_on) foot.push(h('span.mchip', `${tr.used_on ? 'Go live on' : 'Needed by'} ${fmtDate(tr.needed_by)}`));
  if (tr.late) foot.push(h('span.mchip.c-late', LATE[tr.late]));
  return h('div.card.trk-card', { id: 'tracker' },
    h('div.card-head', h('h2', 'Where is my project')),
    h('div.card-body',
      // item 119 (A4): the same 9 statuses as everywhere, and whose turn it is now
      h('div.row.trk-now', h('span.small.muted', 'Status'), statusBadge('work_request', wr.status, null, wr.phase),
        wr.with_me ? h('span.turn-pill', 'Your turn') : wr.with ? withPill(wr) : null),
      h('ol.trk', { 'aria-label': 'Project steps' }, tr.steps.map(step)),
      foot.length ? h('div.row.trk-foot', foot) : null));
}

// who has to act now, in plain words (PMT never sees artist names)
function waitingOn(status, pmt) {
  if (status === 'PMT_REVIEW') return pmt ? 'Waiting for your approval' : 'Waiting for the requester to approve';
  if (status === 'MANAGER_REVIEW') return 'Manager is checking the work';
  if (['CHANGES_REQUESTED', 'CHANGE_ACCEPTED', 'UNASSIGNED'].includes(status)) return pmt ? 'The creative manager plans it now' : 'The manager must choose a person and a deadline';
  if (['ASSIGNED', 'ARTIST_ACCEPTED', 'IN_PROGRESS', 'MANAGER_REWORK'].includes(status)) return 'Creative team is working';
  if (status === 'ON_HOLD') return 'On hold';
  if (status === 'COMPLETED') return 'Approved';
  if (status === 'CANCELLED') return 'Cancelled';
  return '';
}

/*
 * user 2026-12-08: the project holds three tabs. Tasks = every task (the first work, always listed, even after
 * changes came). Changes = every change round (what was asked, by whom, deadline, who acts now). Output = the
 * work per task and per round; the PMT approves or asks for changes there.
 */
function workArea(wr, { pmt, act, reload, canMakeTask, canTemplate }) {
  const changes = wr.changes || [];
  const byId = new Map(wr.tasks.map((t) => [t.id, t]));
  // item 139: work waits for this person's check -> the project opens on its output
  const checks = !pmt && can('review.manager_decide') ? wr.tasks.filter((t) => t.status === 'MANAGER_REVIEW') : [];
  const outWaits = pmt ? Boolean(act) && wr.tasks.some((t) => t.status === 'PMT_REVIEW') : checks.length > 0;
  // item 190 (user 2026-12-28 "pmt ko output se matlab hai, managers ko bhi same"): PMT + manager see Output as the
  // first tab and the project opens on it when there is output; no output yet -> the old choice (Tasks / Changes). Artists: as before.
  const outFirst = pmt || kind() === 'manager';
  const tabs = [
    { id: 'task', label: 'Tasks', sub: 'The work asked', n: wr.tasks.length,
      dot: act && wr.tasks.some((t) => t.status === 'PMT_REVIEW' && t.current_revision_no === 1) },
    { id: 'change', label: 'Changes', sub: 'Changes asked later', n: changes.length,
      dot: act && changes.some((c) => c.current && c.status === 'PMT_REVIEW') },
    { id: 'out', label: 'Output', sub: pmt ? 'Shared with you' : 'Delivered work', n: '…', dot: outWaits },
    { id: 'upd', label: 'Updates', sub: 'Every step, newest first', n: '…', dot: false }, // item 32
  ];
  const fallback = changes.some((c) => c.current && c.status === 'PMT_REVIEW') && !tabs[0].dot ? 'change' : 'task';
  if (outFirst) tabs.unshift(...tabs.splice(2, 1)); // Output, Tasks, Changes, Updates
  let active = outWaits || outFirst ? 'out' : fallback;
  let picked = false; // the person chose a tab: never switch it for them
  const body = h('div.pj-body');
  const head = h('div.pj-head');
  const btns = tabs.map((t) => {
    const n = h('b.wt-n', String(t.n));
    const b = h('button.work-tab', { type: 'button', role: 'tab', class: `wt-${t.id === 'out' || t.id === 'upd' ? 'req' : t.id}`, 'aria-selected': String(t.id === active) },
      n, h('span.wt-l', t.label, t.dot ? h('span.pj-dot', { title: 'Waiting for you' }) : null), h('span.wt-s', t.sub));
    b.addEventListener('click', () => { picked = true; active = t.id; btns.forEach((x) => x.setAttribute('aria-selected', String(x === b))); show(); });
    b._n = n; b._id = t.id;
    return b;
  });
  const btnOf = (id) => btns.find((b) => b._id === id);
  const select = (id) => { active = id; btns.forEach((x) => x.setAttribute('aria-selected', String(x._id === id))); show(); };
  const out = outputPane(wr, { pmt, act, reload, byId, changes, checks, onCount: (k) => {
    btnOf('out')._n.textContent = String(k);
    if (outFirst && !outWaits && !picked && active === 'out' && !k) select(fallback); // item 190: nothing delivered yet
  } });
  function show() {
    // item 25b: the manager approves every task / change waiting for review in one go, choosing outputs per task
    const waiting = checks;
    head.replaceChildren(...[
      waiting.length ? h('button.btn.btn-sm.btn-success', { type: 'button', onclick: () => forwardMany(wr, waiting, reload) },
        icon('check'), `Approve & send (${waiting.length})`) : null,
      // item 78: keep this project's tasks as a template for next time
      active === 'task' && canTemplate ? h('button.btn.btn-sm.btn-ghost', { type: 'button', onclick: () => saveAsTemplate(wr) }, icon('copy'), 'Save as template') : null,
      active === 'task' && canMakeTask ? h('button.btn.btn-sm.btn-primary', { type: 'button', onclick: () => newTask(wr, reload) }, icon('plus'), 'Add task') : null,
    ].filter(Boolean));
    if (active === 'task') {
      body.replaceChildren(wr.tasks.length ? h('div', wr.tasks.map((t) => taskRow(t, changes, act, pmt, reload)))
        : h('div.empty', { style: { padding: '20px' } }, h('p', canMakeTask ? 'No tasks yet. Press “Add task” to make the first one.' : 'No tasks yet.')));
    } else if (active === 'change') {
      body.replaceChildren(changes.length ? h('div', changes.map((c) => changeRow(c, byId.get(c.task_id), act, pmt, reload)))
        : h('div.empty', { style: { padding: '20px' } }, h('p', 'No changes asked on this project.')));
    } else if (active === 'upd') body.replaceChildren(upd);
    else body.replaceChildren(out);
  }
  // item 32: the project's updates (project + every task), loaded once
  const upd = h('div.pj-upd', h('div.center', h('div.spinner')));
  get(`/work-requests/${wr.id}/activity`).then((r) => { btnOf('upd')._n.textContent = String(r.total); upd.replaceChildren(activityFeed(r.items)); })
    .catch((e) => { btnOf('upd')._n.textContent = '–'; upd.replaceChildren(h('p.muted', e.message)); });
  show();
  return h('div.card.pj-card', h('div.card-body',
    h('div.work-tabs.pj-tabs', { role: 'tablist', 'aria-label': 'Project work' }, btns), head, body));
}

/*
 * item 195 (user 2026-12-28 "pmt ke liye mainly project and output hota hai bass ... directly page par aao output dekho
 * aprove karo ya change request karo"): the requester's project page has only two tabs, Output and Updates.
 * Output = one card per piece of work: the latest version, earlier versions folded, Approve / Ask for changes on the card.
 * Same transitions as before (pmt_approve, pmt_request_changes, post_completion_change). PMT_SIMPLE = false -> old page.
 */
const SIMPLE_STATE = {
  PMT_REVIEW: ['Ready for your check', 'b-green'], COMPLETED: ['Approved', 'b-blue'], CANCELLED: ['Cancelled', 'b-gray'],
  ON_HOLD: ['On hold', 'b-amber'],
};
const simpleState = (t) => SIMPLE_STATE[t.status] || ['Being made', 'b-violet'];
const SIMPLE_ORDER = { PMT_REVIEW: 0, ON_HOLD: 2, COMPLETED: 3, CANCELLED: 4 };

function pmtWorkArea(wr, { act, reload }) {
  const live = wr.tasks.filter((t) => t.status !== 'CANCELLED');
  const ready = act ? wr.tasks.filter((t) => t.status === 'PMT_REVIEW').length : 0;
  const tabs = [
    { id: 'out', label: 'Output', sub: ready ? `${ready} ready for your check` : 'The work for you', n: live.length, dot: ready > 0 },
    { id: 'upd', label: 'Updates', sub: 'Every step, newest first', n: '…', dot: false },
  ];
  let active = 'out';
  const body = h('div.pj-body');
  const btns = tabs.map((t) => {
    const n = h('b.wt-n', String(t.n));
    const b = h('button.work-tab', { type: 'button', role: 'tab', class: 'wt-req', 'aria-selected': String(t.id === active) },
      n, h('span.wt-l', t.label, t.dot ? h('span.pj-dot', { title: 'Waiting for you' }) : null), h('span.wt-s', t.sub));
    b.addEventListener('click', () => { active = t.id; btns.forEach((x) => x.setAttribute('aria-selected', String(x === b))); show(); });
    b._n = n;
    return b;
  });
  const out = pmtOutput(wr, { act, reload });
  const upd = h('div.pj-upd', h('div.center', h('div.spinner')));
  get(`/work-requests/${wr.id}/activity`).then((r) => { btns[1]._n.textContent = String(r.total); upd.replaceChildren(activityFeed(r.items)); })
    .catch((e) => { btns[1]._n.textContent = '–'; upd.replaceChildren(h('p.muted', e.message)); });
  const show = () => body.replaceChildren(active === 'out' ? out : upd);
  show();
  return h('div.card.pj-card', h('div.card-body',
    h('div.work-tabs.pj-tabs', { role: 'tablist', 'aria-label': 'Project work', style: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } }, btns), body));
}

function pmtOutput(wr, { act, reload }) {
  const changes = wr.changes || [];
  const body = h('div.pmt-out', h('div.center', h('div.spinner')));
  if (!wr.tasks.length) {
    body.replaceChildren(h('p.small.muted.pmt-empty', wr.status === 'REQUESTED' ? 'Your request is with the creative manager. The work shows here once the team makes it.'
      : 'The team has not started the work yet. It shows here as soon as it is made.'));
    return body;
  }
  const roundNo = new Map(changes.map((c) => [c.revision_id, c]));
  get(`/work-requests/${wr.id}/attachments`).then(({ items, links = [] }) => {
    const files = [...links.map((l) => ({ ...l, isLink: true })), ...items.filter((f) => f.task_id && f.shared_with_pmt)];
    const tasks = [...wr.tasks].sort((a, b) => (SIMPLE_ORDER[a.status] ?? 1) - (SIMPLE_ORDER[b.status] ?? 1));
    body.replaceChildren(...tasks.map((t) => pmtCard(t, files.filter((f) => f.task_id === t.id), changes.filter((c) => c.task_id === t.id), roundNo, { act, reload, wr })));
  }).catch((e) => body.replaceChildren(errorBox(e)));
  return body;
}

function pmtCard(t, files, changes, roundNo, { act, reload, wr }) {
  const [label, tone] = simpleState(t);
  const now = Number(t.current_revision_no) || 1;
  const byVer = new Map(); // version number -> files
  for (const f of files) {
    const c = roundNo.get(f.revision_id);
    const v = c ? Number(c.revision_no) : 1;
    if (!byVer.has(v)) byVer.set(v, []);
    byVer.get(v).push(f);
  }
  const nowChange = changes.find((c) => Number(c.revision_no) === now);
  const showNow = ['PMT_REVIEW', 'COMPLETED'].includes(t.status) && byVer.has(now);
  const earlier = [...byVer.keys()].filter((v) => v < now || (v === now && !showNow)).sort((a, b) => b - a);
  const list = (fs) => h('div.files', fs.map((f) => (f.isLink ? linkRow(f) : fileRow(f))));
  const waitText = t.status === 'CANCELLED' ? 'This work was cancelled.'
    : t.status === 'PMT_REVIEW' ? 'Ready for your check. No file was shared for this version: open "Full history" to see the work.'
      : t.status === 'ON_HOLD' ? 'This work is on hold for now.'
      : t.status === 'COMPLETED' ? 'Approved. No files were shared for this version.'
        : now > 1 ? `The team is making version ${now} with your changes.` : 'The team is making this work.';
  const open = t.can_open !== false;
  const waits = act && t.status === 'PMT_REVIEW' && open;
  const mayChange = act && open && can('change_request.create') && ['PMT_REVIEW', 'COMPLETED'].includes(t.status);
  const ask = () => askChanges({ tasks: [t], dueDate: wr.execution_date || wr.due_date, onDone: reload });
  return h(`div.pmt-card${waits ? '.is-waiting' : ''}${t.status === 'CANCELLED' ? '.is-off' : ''}`,
    h('div.pmt-card-head',
      h('div.grow', h('b', t.title), h('div.small.light', `Version ${now}${t.deadline && !['COMPLETED', 'CANCELLED'].includes(t.status) ? ` · expected by ${fmtDate(t.deadline)}` : ''}`)),
      h(`span.badge.${tone}`, label)),
    nowChange ? h('div.small.pmt-asked', h('span.muted', 'You asked: '), `“${nowChange.reason}”`) : null,
    showNow ? list(byVer.get(now)) : h('p.small.muted.pmt-wait', waitText),
    waits || mayChange ? h('div.row.pmt-act',
      waits ? h('button.btn.btn-success', { type: 'button', onclick: (e) => approve(e.currentTarget, t, reload) }, icon('check'), 'Approve') : null,
      mayChange ? h('button.btn.btn-warn', { type: 'button', onclick: () => ask() }, icon('undo'), 'Ask for changes') : null) : null,
    earlier.length ? h('details.pmt-old', h('summary', `Earlier versions (${earlier.length})`),
      earlier.map((v) => { const c = changes.find((x) => Number(x.revision_no) === v);
        return h('div.pmt-old-ver', h('div.small', h('b', `Version ${v}`), c ? h('span.muted', ` · you asked: “${c.reason}”`) : null), list(byVer.get(v))); })) : null,
    open ? h('a.small.pmt-more', { href: href(`/tasks/${t.public_id || t.id}`) }, 'Full history', icon('chevronRight')) : null);
}

// item 25b (user 2026-12-08): approve several tasks / changes at once, each with its own outputs for the requester
async function forwardMany(wr, waiting, reload) {
  const rows = [];
  const list = h('div.fm-list', h('div.center', h('div.spinner')));
  const total = h('div.small.muted');
  const recount = () => { const n = rows.filter((r) => r.inc.checked).length; total.textContent = `${n} of ${rows.length} will be approved and sent to the requester.`; };
  modal({ title: 'Approve and send to the requester', wide: true,
    body: h('div.stack', h('p.muted', 'Untick a task to leave it for later. For each task, choose what the requester gets.'), list, total),
    actions: [{ label: 'Cancel' }, { label: 'Approve & send', kind: 'success', onClick: async () => {
      const chosen = rows.filter((r) => r.inc.checked);
      if (!chosen.length) { toast('Tick at least one task', 'err'); return false; }
      const empty = chosen.find((r) => r.pk && !r.pk.empty && !r.pk.picked());
      if (empty) { toast(`${empty.t.title}: choose at least one file or link`, 'err'); return false; }
      const fixes = chosen.map((r) => (r.pk ? r.pk.corrections() : undefined)); if (fixes.includes(false)) return false;
      const res = await post(`/work-requests/${wr.id}/forward`, { items: chosen.map((r, i) => ({ ...fixes[i], taskId: r.t.id, rowVersion: r.t.row_version, ...(r.pk && !r.pk.empty ? { share: r.pk.share() } : {}), ...(r.pk && r.pk.raw() ? { rawAvailable: true } : {}) })) });
      if (res.failed.length) {
        const names = res.failed.map((f) => { const r = rows.find((x) => Number(x.t.id) === Number(f.taskId)); return `${r ? r.t.title : f.taskId}: ${f.message}`; });
        toast(`Sent ${res.done.length}. Not sent: ${names.join('; ')}`, 'err');
      } else toast(`Sent ${res.done.length} to the requester`);
      await reload();
      return true;
    } }] });
  const parts = await Promise.all(waiting.map(async (t) => {
    const inc = h('input', { type: 'checkbox', checked: true });
    const row = { t, inc, pk: null };
    rows.push(row);
    let inner;
    try { row.pk = await outputPicker(t.id); inner = row.pk.el; } catch (e) { inner = h('p.muted', e.message); }
    const card = h('div.fm-item', { class: t.current_revision_no > 1 ? 'k-change' : 'k-task' },
      h('label.fm-head', inc, h('span.fm-t', t.title), h('span.small.light', t.task_no),
        h('span.badge', { class: t.current_revision_no > 1 ? 'b-orange' : 'b-blue' }, t.current_revision_no > 1 ? `Change ${t.current_revision_no - 1}` : 'Task')),
      h('div.fm-body', inner));
    inc.addEventListener('change', () => { card.classList.toggle('off', !inc.checked); recount(); });
    return card;
  }));
  list.replaceChildren(...parts);
  recount();
}

const openTask = (id) => () => go(String(id).startsWith('/') ? id : `/tasks/${id}`); // a full path (a change page, item 96) or a task id
// user 2026-12-15: an artist sees every task of the project, but opens only their own (lockedTag: components/list.js)
function rowShell(cls, id, kids, locked = false) {
  if (locked) return h(`div.item-card.${cls}.locked`, { 'aria-disabled': 'true' }, ...kids);
  const open = openTask(id);
  return h(`div.item-card.${cls}`, { role: 'link', tabindex: '0', onclick: open,
    onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) open(); } }, ...kids);
}
const reviewButtons = (t, reload, label = 'Approve', path = null) => h('div.row.wl-act', { style: { gap: '8px' }, onclick: (e) => e.stopPropagation() },
  h('button.btn.btn-sm.btn-success', { type: 'button', onclick: (e) => approve(e.currentTarget, t, reload) }, icon('check'), label),
  h('a.btn.btn-sm.btn-secondary', { href: href(path || `/tasks/${t.public_id || t.id}`) }, 'See work / ask for changes'));
// item 96: a change opens its own page /tasks/<task uuid>/v<round>/changes/<change uuid>
const changePath = (c) => (c.public_id && c.task_public_id ? `/tasks/${c.task_public_id}/v${c.revision_no}/changes/${c.public_id}` : `/tasks/${c.task_public_id || c.task_id}`);

// a task: always listed; once changes came, it says so (the changes live in the Changes tab)
function taskRow(t, changes, act, pmt, reload) {
  const mine = changes.filter((c) => c.task_id === t.id);
  const running = mine.find((c) => c.current && !['COMPLETED', 'CANCELLED'].includes(c.status));
  const firstRoundWaits = t.status === 'PMT_REVIEW' && t.current_revision_no === 1;
  const state = mine.length ? (running ? `Change ${running.revision_no - 1} running` : `${mine.length} change${mine.length > 1 ? 's' : ''} done`) : null;
  const locked = t.can_open === false;
  return rowShell(`k-task${act && firstRoundWaits ? '.wl-mine' : ''}`, t.public_id || t.id, [
    h('div.top', h('div.t', locked ? h('span.nm', t.title) : h('a', { href: href(`/tasks/${t.public_id || t.id}`), onclick: (e) => e.stopPropagation() }, t.title),
      h('div.small.light', { style: { fontWeight: 500 } }, t.task_no)),
      act && firstRoundWaits ? h('span.badge.b-green', 'Waiting for you') : null, locked ? lockedTag() : null),
    h('div.meta', statusBadge('task', t.status, null, t.phase), internalTag(t), versionChips(t), t.overdue ? h('span.overdue-pill', 'Overdue') : null,
      t.delegated ? h('span.dlg-tag', { title: 'With a sister vertical' }, icon('users'), ` ${t.handling_division || 'Sister vertical'}${t.task_manager_name ? ` · ${t.task_manager_name}` : ''}`) : null,
      // item 73: linked work
      t.links_total ? (t.links_open ? h('span.mchip.c-change', { title: 'Waits for other tasks of this project' }, `Waiting for linked work (${t.links_total - t.links_open}/${t.links_total} done)`)
        : h('span.mchip.c-green', 'Linked work done')) : null,
      complexityBadge(t.complexity),
      t.assignee_name ? h('span', icon('user'), ' ', nameWithLeave(t.assignee_name, t.assignee_user_id)) : h('span.light', 'Nobody yet'), // item 169
      dateOf(t),
      state ? h(`span.mchip.${running ? 'c-change' : 'c-green'}`, state) : null,
      t.status !== 'CANCELLED' && t.status !== 'COMPLETED' ? h('span.light', t.with ? `With: ${t.with}` : waitingOn(t.status, pmt)) : null),
    act && firstRoundWaits && !locked ? reviewButtons(t, reload) : null], locked);
}

// item 105: the deadline; before it is set: the wished date (sister vertical) or the days after the linked work
const dateOf = (t) => (t.deadline ? h('span', icon('calendar'), ' ', fmtDate(t.deadline))
  : t.last_deadline ? h('span', { title: 'This round has no deadline yet: the last deadline that was set' }, icon('calendar'), ` Last deadline ${fmtDate(t.last_deadline)}`) // item 119 (C)
  : t.tat_days ? h('span', icon('calendar'), ` ${t.tat_days} working day${Number(t.tat_days) > 1 ? 's' : ''} after the work before it`)
    : t.expected_deadline ? h('span', icon('calendar'), ` Wanted by ${fmtDate(t.expected_deadline)}`) : null);

// item 119 (A2): every version of the task with its own status: V1 Completed · V2 Cancelled · V3 In progress
function versionChips(t) {
  const v = t.versions || [];
  if (v.length < 2) return null;
  return h('span.ver-chips', { title: 'Each version of this task (V1 = the first work, V2 = change 1 ...)' }, v.map((x) => {
    const p = phaseOf(x.phase);
    return h('span.ver-chip', { class: `${p ? `b-${p.color}` : ''}${x.current ? ' is-now' : ''}` }, h('b', x.label), ` ${x.phase_label || ''}`);
  }));
}

// a change round: what was asked, by whom, deadline, where it is now
function changeRow(c, t, act, pmt, reload) {
  const waits = c.current && c.status === 'PMT_REVIEW';
  const locked = c.can_open === false;
  const name = `Change ${c.revision_no - 1} · ${c.task_title}`;
  return rowShell(`k-change${act && waits ? '.wl-mine' : ''}`, changePath(c), [
    h('div.top', h('div.t', locked ? h('span.nm', name) : h('a', { href: href(changePath(c)), onclick: (e) => e.stopPropagation() }, name),
      h('div.small.light', { style: { fontWeight: 500 } }, `${c.change_no} · ${c.task_no}`)),
      act && waits ? h('span.badge.b-green', 'Waiting for you') : null, locked ? lockedTag() : null),
    h('div.ch-ask', h('span.small.muted', 'Asked: '), `“${c.reason}”`),
    h('div.meta', statusBadge('task', c.status, null, c.phase), closedOldTag(c) || internalTag(t), complexityBadge(c.complexity), // item 153; item 159
      h('span.light', `By ${c.requested_by_name || '—'} · ${fmtDate(c.requested_at)}`),
      c.deadline ? h('span', icon('calendar'), ' ', fmtDate(c.deadline)) : null,
      c.current && t && t.with && !['completed', 'cancelled'].includes(c.phase) ? h('span.light', `With: ${t.with}`) : c.current ? h('span.light', waitingOn(c.status, pmt)) : null),
    // item 72 (user 2026-12-10): the approvals of this change, on the project page
    c.accepted_at || c.manager_approved_at || c.pmt_approved_at ? h('div.ch-steps',
      c.accepted_at ? h('span.mchip.c-blue', icon('check'), ` Accepted by ${c.accepted_by_name || 'manager'} · ${fmtDate(c.accepted_at)}`) : null,
      c.manager_approved_at ? h('span.mchip.c-blue', icon('check'), ` Manager approved · ${fmtDate(c.manager_approved_at)}`) : null,
      c.pmt_approved_at ? h('span.mchip.c-green', icon('checkCircle'), ` ${pmt ? 'Approved by you' : 'Approved by requester'} · ${fmtDate(c.pmt_approved_at)}`) : null) : null,
    act && waits && t && !locked ? reviewButtons(t, reload, 'Approve change', changePath(c)) : null], locked);
}

async function approve(btn, t, reload) {
  if (!(await confirmBox('Approve this work?', `“${t.title}” will be marked final. You can still ask for a change later.`, { okLabel: 'Approve', kind: 'success' }))) return;
  const stop = busy(btn);
  try { await post(`/tasks/${t.id}/transitions/pmt_approve`, { rowVersion: t.row_version }); toast('Approved'); await reload(); }
  catch (e) { toastError(e); } finally { stop(); }
}

// Output: per task, per round (first work, Change 1, Change 2 ...). PMT: only what the manager shared.
function outputPane(wr, { pmt, act, reload, byId, changes, checks, onCount }) {
  const body = h('div', h('div.center', h('div.spinner')));
  const roundOf = new Map(changes.map((c) => [c.revision_id, c]));
  get(`/work-requests/${wr.id}/attachments`).then(({ items, links = [] }) => {
    const files = [...links.map((l) => ({ ...l, isLink: true })), // item 139: a delivery can be only a link
      ...items.filter((f) => f.task_id && (pmt ? f.shared_with_pmt : (f.submission_id || f.shared_with_pmt)))];
    onCount(files.length);
    clear(body);
    if (!files.length) {
      body.append(h('p.small.muted', { style: { textAlign: 'center', padding: '16px' } },
        pmt ? 'Nothing shared with you yet. The manager shares the final work here.' : 'No work delivered yet.'));
      return;
    }
    const tasks = new Map();
    for (const f of files) {
      const c = roundOf.get(f.revision_id);
      const key = c ? `c${c.id}` : 'first';
      if (!tasks.has(f.task_id)) tasks.set(f.task_id, new Map());
      const rounds = tasks.get(f.task_id);
      if (!rounds.has(key)) rounds.set(key, { c, files: [] });
      rounds.get(key).files.push(f);
    }
    for (const [taskId, rounds] of tasks) {
      const t = byId.get(taskId);
      const grp = h('div.out-group', h('div.out-head', h('span.kind-mark.km-task'), h('b', t ? t.title : 'Task'), t ? h('span.small.light', ` ${t.task_no}`) : null));
      const order = [...rounds.values()].sort((x, y) => (x.c ? x.c.revision_no : 1) - (y.c ? y.c.revision_no : 1));
      for (const r of order) {
        const current = t && (r.c ? r.c.current : t.current_revision_no === 1);
        const waits = current && t.status === 'PMT_REVIEW';
        grp.append(h(`div.out-round.${r.c ? 'or-change' : 'or-task'}`,
          h('div.or-head', h(`span.kind-mark.km-${r.c ? 'change' : 'task'}`), h('b', r.c ? `Change ${r.c.revision_no - 1}` : 'First work'),
            r.c ? h('span.small.muted', ` “${r.c.reason}”`) : null,
            h('span.grow'), current && t ? statusBadge('task', t.status, null, t.phase) : h('span.badge.plain', 'Earlier round')),
          h('div.files', r.files.map((f) => (f.isLink ? linkRow(f) : fileRow(f)))),
          act && waits ? reviewButtons(t, reload, r.c ? 'Approve change' : 'Approve', r.c ? changePath(r.c) : null)
            : current && checks.includes(t) ? h('div.row.wl-act', h('a.btn.btn-sm.btn-secondary', { href: href(r.c ? changePath(r.c) : `/tasks/${t.public_id || t.id}`) }, 'Check this work', icon('chevronRight'))) : null));
      }
      body.append(grp);
    }
  }).catch((e) => { onCount(0); clear(body).append(errorBox(e)); });
  return body;
}

// item 197: the requester's email / phone with a copy button (also works where the browser has no clipboard access)
async function copyValue(text, what) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch (_) {
    const ta = h('textarea', { readonly: '', style: { position: 'fixed', top: '-1000px', opacity: '0' } }); ta.value = text;
    document.body.append(ta); ta.select();
    try { ok = document.execCommand('copy'); } catch (__) { ok = false; }
    ta.remove();
  }
  toast(ok ? `${what} copied` : `The ${what.toLowerCase()} could not be copied`, ok ? undefined : 'err');
}
function contactLine(ic, value, what) {
  const v = String(value || '').trim();
  if (!v) return null;
  return h('div.req-pill', icon(ic),
    h('a.req-val', { href: ic === 'phone' ? `tel:${v.replace(/[^\d+]/g, '')}` : `mailto:${v}`, title: v }, v),
    h('button.req-copy', { type: 'button', title: `Copy ${what.toLowerCase()}`, 'aria-label': `Copy ${what.toLowerCase()} ${v}`, onclick: () => copyValue(v, what) }, icon('copy')));
}
// item 197 (user 2026-12-28 "ui thoda thik karna"): the requester as one full-width row of the details: initials, name + division,
// then the email and phone as pills with a copy button
function requesterBox(wr) {
  if (!wr.requester_name) return null;
  const ini = String(wr.requester_name).trim().split(/\s+/).slice(0, 2).map((x) => x[0] || '').join('').toUpperCase();
  const links = [contactLine('mail', wr.requester_email, 'Email'), contactLine('phone', wr.requester_phone, 'Phone')].filter(Boolean);
  return h('div.kv-wide', h('dt', 'Requested by'), h('dd', h('div.req-box',
    h('span.req-ini', { 'aria-hidden': 'true' }, ini),
    h('div.req-main', h('div.req-name', nameWithLeave(wr.requester_name, wr.requester_user_id)),
      wr.requester_division ? h('div.small.muted.req-div', wr.requester_division) : null),
    links.length ? h('div.req-links', links) : h('div.small.muted', 'No email or phone saved')))); 
}

const chips = (label, list) => (list && list.length
  ? h('div', h('div.label', { style: { marginBottom: '6px' } }, label), h('div.row', { style: { gap: '6px', flexWrap: 'wrap' } }, list.map((x) => h('span.badge.plain.b-indigo', x))))
  : null);
const kv = (k, v) => (v ? [h('div', h('dt', k), h('dd', v instanceof Node ? v : String(v)))] : null);

// item 61 (user 2026-12-10): "Add task" first asks Self or Others.
// Self = my own team: my division's task types + my artists. Others = only a manager of another Digilabs division;
// the task goes to them and they pick the task type and their artist.
async function newTask(wr, done) {
  const pick = (mode) => (mode === 'self' ? newTaskSelf(wr, done) : mode === 'template' ? newTasksFromTemplate(wr, done) : newTaskOthers(wr, done));
  const card = (mode, ic, title, text) => h('button.choice-card', { type: 'button', onclick: () => { m.close(); pick(mode); } },
    h('span.ico', icon(ic)), h('b', title), h('span.small.muted', text));
  const m = modal({ title: 'Who should do this task?', body: h('div.stack',
    wr.status === 'COMPLETED' ? h('div.warn-box', icon('info'), h('div', h('b', 'This project is completed.'),
      ' Adding a task reopens it and the requester gets an email. When every task is approved, it completes again.')) : null,
    h('div.choice-grid',
    card('self', 'user', 'My team', 'Someone in my team does it. I choose the person and the deadline.'),
    card('others', 'users', 'Sister vertical', 'Another Digilabs team does it. I choose their manager and say when I want it.'),
    card('template', 'copy', 'Use a template', 'Add a ready list of tasks in one go. You can change each one.'))),
  actions: [{ label: 'Cancel' }] });
}

async function newTaskOthers(wr, done) {
  const titleIn = h('input.input', { maxlength: '255', placeholder: 'e.g. Landing page', value: String(wr.title || '').slice(0, 255) }); // item 199: the project name by default, the manager may change it
  const dl = h('input.input', { type: 'date', 'data-work': true, min: todayIndia() });
  const qty = h('input.input', { type: 'number', min: '1', value: '1' });
  const desc = h('textarea.textarea', { rows: '3', placeholder: 'What should they do? (optional)' });
  const pk = await managerPicker(wr.id, { label: 'Send the task to', hint: 'Choose a manager of a sister vertical. They choose the person and the real deadline. You can see the task and approve it.' });
  const wf = waitsForPicker(wr.tasks); // item 73
  modal({ title: 'New task for a sister vertical', wide: true,
    body: h('div.form-grid', h('div.span-2', field('Task name', titleIn, { required: true })), h('div.span-2', pk.el),
      field('When do you want it?', dl, { required: true, hint: 'Their manager sets the real deadline. D-Map tells you if it is later.' }), field('How many?', qty),
      h('div.span-2', field('Instructions', desc)), wf.el ? h('div.span-2', wf.el) : null),
    actions: [{ label: 'Close' }, { label: 'Send to sister vertical', kind: 'primary', onClick: async () => {
      if (!titleIn.value.trim()) { toast('Write the task name', 'err'); titleIn.focus(); return false; }
      const mg = pk.value();
      if (!mg) { toast('Choose a manager', 'err'); return false; }
      if (!dl.value) { dl.setAttribute('aria-invalid', 'true'); dl.focus(); toast('Choose when you want it', 'err'); return false; }
      const res = await post(`/work-requests/${wr.id}/tasks`, { title: titleIn.value.trim(), delegateManagerId: mg.id, delegateDivisionId: mg.division_id,
        expectedDeadline: dl.value, quantity: Number(qty.value) || undefined, description: desc.value.trim() || undefined,
        waitsFor: wf.value().length ? wf.value() : undefined });
      toast(`Task ${res.taskNo || ''} sent to ${mg.name}`);
      await done();
      return true;
    } }] });
}

async function newTaskSelf(wr, done) {
  const types = (await get(`/work-requests/${wr.id}/task-types`)).items; // item 61: my team's task types
  const titleIn = h('input.input', { maxlength: '255', placeholder: 'e.g. Banner 1080×1080', value: String(wr.title || '').slice(0, 255) }); // item 199: the project name by default, the manager may change it
  const typeSel = searchSelect(types.map((t) => ({ value: t.id, label: t.name })), { placeholder: 'Search a task type…', label: 'Task type' }); // item 105 (U10)
  const qty = h('input.input', { type: 'number', min: '1', value: '1' });
  const cx = complexityPicker(); // item 46: required
  const desc = h('textarea.textarea', { rows: '3', placeholder: 'What should they do? (optional)' });
  const wf = waitsForPicker(wr.tasks, { onChange: () => pd.refreshMode() }); // item 73
  const pd = personDeadline({ workRequestId: wr.id, code: 'create', canWait: () => wf.open() });
  // item 154 (user 2026-12-22): no "Internal work" here any more: the manager chooses it when approving ("Approve as internal")
  modal({ title: 'New task for my team', wide: true,
    body: h('div.form-grid', h('div.span-2', field('Task name', titleIn, { required: true })),
      h('div.field', h('span.label.req', 'Task type'), typeSel.el), field('How many?', qty),
      h('div.span-2', field('How difficult is it?', cx.el, { required: true })),
      wf.el ? h('div.span-2', wf.el) : null, h('div.span-2', pd.el), h('div.span-2', field('Instructions', desc))),
    actions: [{ label: 'Close' }, { label: 'Create and give task', kind: 'primary', onClick: async () => {
      if (!titleIn.value.trim()) { toast('Write the task name', 'err'); titleIn.focus(); return false; }
      if (!typeSel.value()) { toast('Choose the task type', 'err'); typeSel.input.focus(); return false; }
      if (!cx.value()) { toast('Choose how difficult it is: Low, Medium, High or Ultra', 'err'); return false; }
      const who = pd.read(); if (who === false) return false;
      const res = await post(`/work-requests/${wr.id}/tasks`, { title: titleIn.value.trim(), taskTypeId: Number(typeSel.value()), complexity: cx.value(),
        ...who, quantity: Number(qty.value) || undefined, description: desc.value.trim() || undefined, waitsFor: wf.value().length ? wf.value() : undefined });
      toast(`Task ${res.taskNo || ''} created and given`);
      for (const w of res.warnings || []) toast(w.message, 'info');
      await done();
      return true;
    } }] });
}

// ---- item 78 (2026-12-14): task templates --------------------------------------------------------------
// Mon-Fri between two dates (a template keeps the deadline as "working days from the day it is used")
function workingDaysBetween(from, to) {
  const a = new Date(`${String(from).slice(0, 10)}T00:00:00Z`); const b = new Date(`${String(to).slice(0, 10)}T00:00:00Z`);
  if (!(b > a)) return 0;
  let n = 0;
  for (let d = new Date(a); d < b; d.setUTCDate(d.getUTCDate() + 1)) { const w = new Date(d.getTime() + 86400000).getUTCDay(); if (w !== 0 && w !== 6) n += 1; }
  return n;
}

// item 98: step 1 = the team's templates as searchable cards, step 2 = the tasks (change, untick, assign) and add
async function newTasksFromTemplate(wr, done) {
  let data; let types; let people;
  try {
    [data, types, people] = await Promise.all([get(`/work-requests/${wr.id}/task-templates`), get(`/work-requests/${wr.id}/task-types`),
      get(`/work-requests/${wr.id}/assignees`).catch(() => ({ items: [] }))]);
  } catch (e) { toastError(e); return; }
  const manageHref = href('/task-templates');
  if (!data.items.length) {
    modal({ title: 'Use a template', body: h('div.empty', { style: { padding: '12px' } }, h('div.ico', icon('copy')),
      h('h3', 'No templates for this team yet'),
      h('p', 'Make one on the Task templates page, or press "Save as template" on a project whose tasks you use again and again.'),
      h('a.btn.btn-primary', { href: manageHref }, icon('plus'), 'Make a template')),
    actions: [{ label: 'Close' }] });
    return;
  }
  const typeOpts = (sel) => [h('option', { value: '' }, 'Choose…'), ...types.items.map((t) => h('option', { value: String(t.id), selected: Number(sel) === Number(t.id) }, t.name))];
  const whoOpts = (all) => [h('option', { value: '' }, all ? 'Choose a person…' : 'Choose…'), ...people.items.map((p) => h('option', { value: String(p.id) }, `${p.is_me ? `${p.name} (you)` : p.name} · ${p.open_tasks} open`))];
  const body = h('div');
  let tpl = null;
  let rows = [];
  const step1 = () => {
    tpl = null; rows = [];
    m.el.querySelector('.modal-head h2').textContent = 'Choose a template';
    addBtn.style.display = 'none'; // .btn sets display, so [hidden] alone is not enough
    body.replaceChildren(templatePicker(data.items, { onPick: step2, manageHref,
      onDelete: async (x) => { const ok = await deleteTemplate(x); if (ok) data.items = data.items.filter((y) => y !== x); if (ok && !data.items.length) m.close(); return ok; } }));
    const s = body.querySelector('input[type=search]'); if (s) setTimeout(() => s.focus(), 30);
  };
  function step2(picked) {
    tpl = picked;
    m.el.querySelector('.modal-head h2').textContent = `Add tasks · ${tpl.name}`;
    addBtn.style.display = '';
    const allWho = h('select.select', { 'aria-label': 'Give every task to' }, whoOpts(true));
    rows = tpl.tasks.map((x) => {
      const on = h('input', { type: 'checkbox', checked: true, 'aria-label': `Add ${x.title}` });
      const title = h('input.input', { value: x.title, maxlength: '255', 'aria-label': 'Title' });
      const type = h('select.select', { 'aria-label': 'Task type' }, typeOpts(x.task_type_id));
      const cx = h('select.select', { 'aria-label': 'Complexity' }, h('option', { value: '' }, 'Complexity…'), CX_OPTS.map(([v, l]) => h('option', { value: v, selected: v === x.complexity }, l)));
      const qty = h('input.input', { type: 'number', min: '1', value: String(x.quantity || 1), 'aria-label': 'Quantity' });
      const dl = h('input.input', { type: 'date', 'data-work': true, min: todayIndia(), value: x.suggested_deadline || '', 'aria-label': 'Deadline' });
      const who = h('select.select', { 'aria-label': 'Who will do it' }, whoOpts());
      const card = h('div.tpl-row',
        h('label.tpl-on', on, h('span.small', 'Add')),
        h('div.tpl-fields',
          h('div.tpl-wide', field('Title', title)), field('Task type', type), field('Complexity', cx),
          field('How many?', qty), field('Deadline', dl, { required: true }), h('div.tpl-wide', field('Who will do it?', who, { required: true }))));
      on.addEventListener('change', () => card.classList.toggle('off', !on.checked));
      return { on, title, type, cx, qty, dl, who, card, description: x.description };
    });
    allWho.addEventListener('change', () => { for (const r of rows) r.who.value = allWho.value; });
    body.replaceChildren(h('div.stack',
      h('div.tpl-step2-bar', h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: step1 }, h('span.tpl-rot-l', icon('chevronLeft')), 'All templates'),
        h('span.grow'), h('a.small', { href: manageHref }, 'Manage templates')),
      tpl.description ? h('p.small.muted', { style: { margin: 0 } }, tpl.description) : null,
      people.items.length ? h('div.tpl-allwho', field('Give every task to (you can still change each one)', allWho)) : null,
      h('p.small.muted', { style: { margin: 0 } }, 'Change anything for this project. Untick a task to leave it out. Deadlines are counted in working days from today (holidays skipped).'),
      h('div.tpl-rows', rows.map((r) => r.card))));
  }
  const m = modal({ title: 'Choose a template', wide: true, body,
    actions: [{ label: 'Cancel' }, { label: 'Add the tasks', kind: 'primary', onClick: async () => {
      if (!tpl) return false;
      const chosen = rows.filter((r) => r.on.checked);
      if (!chosen.length) { toast('Tick at least one task', 'err'); return false; }
      const missing = chosen.filter((r) => !r.title.value.trim() || !r.type.value || !r.cx.value);
      if (missing.length) { toast('Every ticked task needs a name, a task type and how difficult it is', 'err'); return false; }
      const noOne = chosen.find((r) => !r.who.value || !r.dl.value); // item 105 (C1)
      if (noOne) { const bad = noOne.who.value ? noOne.dl : noOne.who; bad.setAttribute('aria-invalid', 'true'); bad.focus(); toast(`“${noOne.title.value.trim()}”: choose ${noOne.who.value ? 'a deadline' : 'who will do it'}`, 'err'); return false; }
      try {
        const res = await post(`/work-requests/${wr.id}/tasks/from-template`, { templateId: tpl.public_id, tasks: chosen.map((r) => ({
          title: r.title.value.trim(), taskTypeId: Number(r.type.value), complexity: r.cx.value, quantity: Number(r.qty.value) || 1,
          deadline: r.dl.value || undefined, assigneeUserId: Number(r.who.value) || undefined, description: r.description || undefined })) });
        toast(`${res.created} task${res.created === 1 ? '' : 's'} added from “${res.template}”`);
      } catch (e) { toastError(e); return false; }
      await done();
      return true;
    } }] });
  const addBtn = m.el.querySelector('.modal-foot .btn-primary');
  if (data.items.length === 1) step2(data.items[0]); else step1();
}

// "Save as template": this project's own tasks (round 1 details) become a template of the team
async function saveAsTemplate(wr) {
  // only my team's tasks (user 2026-12-14); a template is kept for one team
  const teams = (wr.template_divisions || []).map(Number);
  const division = teams.includes(Number(wr.handling_division_id)) ? Number(wr.handling_division_id) : teams[0];
  const mine = wr.tasks.filter((t) => Number(t.handling_division_id) === division && t.task_type_id && t.status !== 'CANCELLED');
  const name = h('input.input', { maxlength: '120', placeholder: 'e.g. Product launch kit', value: wr.title ? String(wr.title).slice(0, 120) : '' });
  const desc = h('input.input', { maxlength: '500', placeholder: 'When to use it (optional)' });
  const checks = mine.map((t) => ({ t, cb: h('input', { type: 'checkbox', checked: true }) }));
  modal({ title: 'Save as template', wide: true,
    body: h('div.stack', field('Template name', name, { required: true }), field('Description', desc),
      h('div', h('div.label', { style: { marginBottom: '6px' } }, `Tasks to keep (${mine.length})`),
        h('div.tpl-pick', checks.map(({ t, cb }) => h('label.check', cb, h('span.box', icon('check')),
          h('span', h('b', t.title), h('span.small.muted', ` · ${t.task_no}${t.complexity ? ` · ${t.complexity}` : ''}${t.quantity ? ` · qty ${t.quantity}` : ''}`)))))),
      h('p.small.muted', { style: { margin: 0 } }, 'Kept: title, task type, difficulty, quantity, instructions and the deadline as working days after the task was made. Artists and dates are picked each time.')),
    actions: [{ label: 'Cancel' }, { label: 'Save template', kind: 'primary', onClick: async () => {
      const items = checks.filter((c) => c.cb.checked).map(({ t }) => ({ title: t.title, taskTypeId: t.task_type_id, complexity: t.complexity || undefined,
        quantity: Number(t.quantity) || 1, description: t.description || undefined,
        deadlineDays: t.deadline && t.created_at ? workingDaysBetween(t.created_at, t.deadline) : undefined }));
      if (!name.value.trim()) { toast('Give the template a name', 'err'); return false; }
      if (!items.length) { toast('Tick at least one task', 'err'); return false; }
      try { const r = await post(`/work-requests/${wr.id}/task-templates`, { name: name.value.trim(), description: desc.value.trim() || undefined, items, divisionId: division });
        toast(`Template “${r.name}” saved with ${r.tasks} task${r.tasks === 1 ? '' : 's'}`);
      } catch (e) { toastError(e); return false; }
      return true;
    } }] });
}
