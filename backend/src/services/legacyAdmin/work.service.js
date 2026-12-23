'use strict';
/*
 * Item 36 phase C: the admin Work grids, legacy JSON (adminController getClientsData / getAdminData /
 * getTaskDetailsData / getIssueDetailsData). Rows come from model.js, the grid protocol from grid.js.
 * Pages: from the submit step (status_history metadata.quantity, saved since 2026-12-09); older submits fall back to tasks.quantity.
 * Gaps (no source in the new DB): CM output reminders = 0,
 * project closure reminders = 0. Cost columns only for the Super Admin (legacy TASK_COST_KEYS).
 */
const audit = require('../audit.service');
const G = require('./grid');
const Mdl = require('./model');
const { jobRoleId, WORK_REQUEST_STATUSES, TASK_STATUSES, ISSUE_STATUSES } = require('./common.service');

const { tat } = G;
const { ist, hrs, day, fyOf, monthOf } = Mdl;
// item 127: old D-Map work (migrated) has its steps, but no "Start" step: its saved start date counts
const START = ['start', 'auto_start'];
const oldRow = (no) => /-LEG-/.test(String(no || ''));
const avg = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const NA = (v) => (v === null || v === undefined || v === '' ? 'N/A' : v);
// item 146 (user 2026-12-21, "jiska mila nahi woh mila nahi karke batao"): old D-Map work, a step that clearly happened but
// no time was found for it in any old table -> "Not found" (instead of an empty cell or a made-up time)
const NF = 'Not found';
const NN = 'Not needed'; // item 151: internal work never goes to the requester
const STAGE = { UNASSIGNED: 0, ASSIGNED: 1, ARTIST_ACCEPTED: 2, IN_PROGRESS: 2, MANAGER_REVIEW: 3, MANAGER_REWORK: 3, PMT_REVIEW: 4, CHANGES_REQUESTED: 0, CHANGE_ACCEPTED: 0, COMPLETED: 9 };
// how far a round went: 1 given, 2 accepted, 3 submitted, 4 shared with the client, 9 answered by the client; -1 cancelled
function roundStage(t, r) {
  if (!r || r.status === 'cancelled') return -1;
  if (r.id && Number(t.current_revision_id) !== Number(r.id)) return 9; // a later round exists: this one was answered
  if (t.status === 'CANCELLED') return -1;
  return STAGE[t.status === 'ON_HOLD' ? t.status_before_hold : t.status] ?? 0;
}
const stamp = (v, missing) => (v != null ? ist(v) : missing ? NF : null);
// the five step times of a round, with "Not found" for old work
function stepStamps(st, old, stage) {
  const cmResp = st.cmResp != null ? st.cmResp : old && !st.submitted ? st.shared : null; // old work without a submit row: the approval is the answer
  return { accepted: stamp(st.accepted, old && stage >= 2), submitted: stamp(st.submitted, old && stage >= 3), cmResp: stamp(cmResp, old && stage >= 4),
    shared: stamp(st.shared, old && stage >= 4), clientResp: stamp(st.clientResp, old && stage >= 9) };
}
const n2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
// item 107: the one status + "Waiting on" + "Overdue" in every grid (and so in every Excel file), in words that pivot well
const PH = require('../../utils/phase');
const second = (entity, status, overdue, deadline, open = true) => ({ waiting_on: open ? PH.waitingOf(entity, status) : 'Nobody',
  overdue: overdue ? 'Yes' : 'No', days_overdue: overdue ? PH.daysOver(deadline) : 0 });
const wrNow = (m, w) => ({ current_status: PH.LABEL[PH.wrPhase(w, m.allTasksByWr.get(w.id) || [])], ...second('work_request', w.status, PH.wrOverdue(w, m.allTasksByWr.get(w.id) || []), PH.wrDeadline(w, m.allTasksByWr.get(w.id) || []).date) });
// a task in the Dashboard = its first version: once a change was asked, version 1 is done
const v1Now = (t) => (Number(t.current_revision_no) > 1 ? { current_status: t.status === 'CANCELLED' ? 'Cancelled' : 'Completed', ...second('task', t.status, false, null, false) }
  : { current_status: PH.LABEL[PH.taskPhase(t)], ...second('task', t.status, PH.taskOverdue(t), t.deadline) });
const changeNow = (t, r) => (r.status !== 'cancelled' && Number(t.current_revision_id) === Number(r.id)
  ? { current_status: PH.LABEL[PH.taskPhase({ ...t, round_start: r.start_date })], ...second('task', t.status, PH.taskOverdue({ ...t, deadline: r.deadline || t.deadline }), r.deadline || t.deadline) }
  : { current_status: r.lstatus === 'cancelled' || r.status === 'cancelled' ? 'Cancelled' : 'Completed', ...second('task', 'COMPLETED', false, null, false) });
// item 119 (A9): "With" = who has it now, by name and role ("Ravi (Artist)"), instead of only the role. Closed work: Nobody.
const HD = require('../holder.service');
async function fillWith(m, rows, kind) {
  const open = rows.filter((r) => r.waiting_on && r.waiting_on !== 'Nobody');
  if (!open.length) return;
  if (kind === 'project') {
    const map = await HD.forProjects(open.map((r) => m.W.get(r.work_request_id)).filter(Boolean));
    for (const r of open) { const w = map.get(Number(r.work_request_id)); if (w) r.waiting_on = w.text; }
    return;
  }
  const all = new Map(m.tasks.map((t) => [t.id, t])); m.allTasksByWr.forEach((l) => l.forEach((t) => { if (!all.has(t.id)) all.set(t.id, t); }));
  const key = kind === 'task' ? 'id' : 'task_id';
  const map = await HD.forTasks([...new Set(open.map((r) => r[key]))].map((id) => all.get(id)).filter(Boolean));
  for (const r of open) { const w = map.get(Number(r[key])); if (w) r.waiting_on = w.text; }
}
const metricRow = (m) => ({
  pages: 0, options: (m.options_provided || 0) + (m.options_submitted || 0), concept: m.concept_work ? 1 : 0, concepts: m.concepts || 0,
  resizes: m.resizes || 0, ai: m.media_files || 0, video: (m.duration_minutes || 0) + Math.round((m.duration_seconds || 0) / 60 * 100) / 100,
  videoSec: Math.round((m.duration_minutes || 0) * 60 + (m.duration_seconds || 0)), // admin table: Video Duration in seconds
  products: m.products_shot || 0, words: m.words_written || 0, responsive: m.responsive_screens || 0, resize: m.resize_work ? 1 : 0,
  shoot: m.shoot_setup || m.product_shoot ? 1 : 0, scenes: m.scenes || 0, voices: m.voice_overs || 0, // item 144
});

async function ctx(user, q) {
  const isAdmin = (await jobRoleId(user)) === 1;
  const m = await Mdl.load(user, q, isAdmin);
  return { isAdmin, m };
}
const log = (page, q, n) => audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: `Admin ${page}`, details: { page, rows: n, export: Number(q.limit) === -1, search: q.search || undefined } });

// per task: its first version's people, times, numbers
function taskInfo(m, t) {
  const revs = m.revByTask.get(t.id) || [];
  const r1 = revs[0] || { id: null, revision_no: 1 };
  const st = m.steps(t, r1, revs[1]);
  const art = m.assignees(r1.id);
  const mt = metricRow(m.metricBy.get(r1.id) || {});
  const changes = revs.filter((r) => r.revision_no > 1);
  const allSteps = revs.map((r, i) => m.steps(t, r, revs[i + 1]));
  // pages: one rule for every page (model.pagesOf: submit count, else tasks / change_requests quantity)
  const pages = m.pagesOf(t, r1, revs[1]);
  const chPages = changes.filter((r) => r.status !== 'cancelled').map((r) => { const idx = revs.indexOf(r); return m.pagesOf(t, r, revs[idx + 1]); });
  return { revs, r1, st, art, mt, changes, pages, changePages: chPages.reduce((a, b) => a + b, 0), clientChanges: allSteps.reduce((s, x) => s + x.clientChanges, 0), cmChanges: allSteps.reduce((s, x) => s + x.cmChanges, 0) };
}
// Changes retain the original task manager even when a different artist does a later round.
function managerColumns(m, task, v1) {
  const cm = m.cuManager(m.lastArtist(v1?.id), task.handling_division_id);
  const tm = m.taskManager(task);
  return {
    task_manager: cm ? cm.user.name : tm ? tm.name : 'N/A',
    task_manager_vertical: cm ? NA(cm.vertical) : tm ? NA(m.verticalOf(tm, task.handling_division_id)) : 'N/A',
  };
}

const tats = (st) => ({
  reqResp: hrs(st.requested, st.accepted), accToSub: hrs(st.accepted, st.submitted), subToCm: hrs(st.submitted, st.cmResp),
  internal: hrs(st.requested, st.shared), whole: hrs(st.requested, st.clientResp),
});
function wrInfo(m, w) {
  const h = m.hBy.work_request.get(w.id) || [];
  const acc = h.find((x) => x.code === 'accept');
  const done = [...h].reverse().find((x) => x.code === 'complete' || x.code === 'auto_complete');
  const tasks = m.allTasksByWr.get(w.id) || [];
  const ends = []; const starts = [];
  tasks.forEach((t) => { (m.revByTask.get(t.id) || []).forEach((r) => { if (r.end_date) ends.push(day(r.end_date)); if (r.start_date) starts.push(day(r.start_date)); }); if (t.end_date) ends.push(day(t.end_date)); if (t.start_date) starts.push(day(t.start_date)); });
  const anyOpen = tasks.some((t) => !t.end_date && t.lstatus !== 'cancelled');
  // admin table (user 2026-12-17): start = the first day a task / change was really started; end = the day the client approved
  // the last task, blank while a task or change is still open; no approval at all -> the day it was marked completed
  const live = tasks.filter((t) => t.status !== 'CANCELLED');
  const realStarts = []; const approvals = []; const shares = [];
  live.forEach((t) => {
    const th = m.hBy.task.get(t.id) || [];
    th.forEach((e) => { if (['start', 'auto_start'].includes(e.code)) realStarts.push(e.t); if (e.code === 'pmt_approve' || e.code === 'manager_complete') approvals.push(e.t); if (e.code === 'manager_approve') shares.push(e.t); });
    // old rows without a Start step (item 127: old D-Map work has its other steps, but never "Start"): the saved start date
    if (!th.length || (oldRow(t.task_no) && !th.some((e) => START.includes(e.code)))) (m.revByTask.get(t.id) || []).forEach((r) => { if (r.start_date) realStarts.push(Date.parse(`${day(r.start_date)}T00:00:00+05:30`)); });
  });
  const stillOpen = live.some((t) => t.status !== 'COMPLETED');
  const firstStart = realStarts.length ? Math.min(...realStarts) : null;
  const requested = Mdl.ms(w.requested_at || w.created_at);
  const accepted = acc ? acc.t : Mdl.ms(w.accepted_at);
  const completed = done ? done.t : Mdl.ms(w.completed_at);
  // item 67 (user 2026-12-10): end = the last submission day of its tasks / changes (item 69 rule);
  // a completed project with no submit date (old rows) falls back to the day it was completed
  const lastApproval = approvals.length ? Math.max(...approvals) : null;
  const end = stillOpen || !live.length ? null : lastApproval ? ist(lastApproval).slice(0, 10) : completed ? ist(completed).slice(0, 10) : null;
  const closedAt = w.status === 'COMPLETED' ? (lastApproval || completed) : ['CANCELLED', 'REJECTED'].includes(w.status) ? Mdl.ms(w.cancelled_at) || (([...h].reverse().find((x) => ['cancel', 'reject'].includes(x.code)) || {}).t) : null;
  const closedDay = closedAt ? ist(closedAt).slice(0, 10) : null;
  const mgrs = m.managersOf(w.id);
  const requester = m.U.get(w.requester_user_id);
  return {
    h, tasks, requested, accepted, completed, doneAt: done ? done.t : null, doneBy: done ? m.name(done.actor) : null, mgrs, requester,
    start: firstStart ? ist(firstStart).slice(0, 10) : null, end, firstStart, lastApproval, lastShared: shares.length ? Math.max(...shares) : null,
    // item 119 (B, user 2026-12-17): month / FY = the project end date (blank end -> 00)
    fy: fyOf(end), month: monthOf(end), closedDay,
    acceptor: m.acceptorOf(w), pm: m.projectManagerOf(w),
    clientDivision: (m.D.get(w.requester_division_id) || {}).name || m.divNames(requester) || null,
  };
}

// admin table (user 2026-12-17), client requests: why it was sent back, moved or cancelled; first request; the manager's first answer
const DEFER_WORDS = { insufficient_details: 'Insufficient details', incorrect_request_type: 'Incorrect work type', other: 'Other' };
function requestFacts(m, w, x) {
  const sent = x.h.find((e) => ['create', 'submit_draft'].includes(e.code));
  const requested = sent ? sent.t : Mdl.ms(w.created_at);
  const answer = x.h.find((e) => ['accept', 'defer', 'reject', 'transfer', 'cancel'].includes(e.code) && e.t >= requested && !(e.code === 'cancel' && Number(e.actor) === Number(w.requester_user_id)));
  const d = m.defLast.get(w.id);
  let text = null;
  if (['CANCELLED', 'REJECTED'].includes(w.status)) text = `Cancelled${w.cancel_reason ? `: ${w.cancel_reason}` : ''}`;
  else if (w.status === 'DEFERRED' && d) text = `${DEFER_WORDS[d.reason] || 'Sent back'}${d.message ? `: ${d.message}` : ''}`;
  else if (x.h.some((e) => e.code === 'transfer')) text = 'Incorrect work type: moved to another vertical';
  else if (d) text = `Sent back earlier: ${DEFER_WORDS[d.reason] || 'Other'}`;
  // month / FY: when it closed by "send back", completion or cancel
  const deferredAt = w.status === 'DEFERRED' ? ([...x.h].reverse().find((e) => e.code === 'defer') || {}).t : null;
  const dd = deferredAt ? ist(deferredAt).slice(0, 10) : null;
  return { requested, answered: answer ? answer.t : null, text, month: dd ? monthOf(dd) : x.month, fy: dd ? fyOf(dd) : x.fy };
}

// ---------------- Client requests ----------------
async function clients(user, q) {
  const { m } = await ctx(user, q);
  const rows = m.wrs.map((w) => {
    const x = wrInfo(m, w);
    const f = requestFacts(m, w, x);
    return {
      project_status: w.lstatus, ...wrNow(m, w), work_request_id: w.id, data_source: m.source(w.request_no), project_name: w.title, request_type_name: (m.RT.get(w.request_type_id) || {}).name || null,
      project_type_name: (m.PT.get(w.project_type_id) || {}).name || null, project_priority: w.priority,
      project_requester_name: x.requester ? x.requester.name : null, client_division: x.clientDivision,
      digi_vertical_manager_name: x.acceptor ? x.acceptor.name : 'N/A', project_count: 1, description: NA(f.text),
      project_requested_at_client: ist(f.requested), response_timestamp: stamp(f.answered, oldRow(w.request_no) && !['REQUESTED', 'DRAFT'].includes(w.status)), // item 146 request_to_response_tat: tat(hrs(f.requested, f.answered)),
      deferral_count: m.defBy.get(w.id) || 0, month: f.month, financial_year: f.fy, project_end_date: x.end,
      work_request_created_at: ist(Mdl.ms(w.created_at)), _resp_h: hrs(f.requested, f.answered),
      id: w.id, client_name: x.requester ? x.requester.name : null, status: w.lstatus, requested_at: ist(x.requested),
    };
  });
  await fillWith(m, rows, 'project'); // item 119 (A9)
  const out = G.run(rows, q, {
    keys: Object.keys(rows[0] || { project_status: 1 }), defaultSort: ['work_request_id', 'DESC'],
    searchKeys: ['project_name', 'request_type_name', 'project_type_name', 'project_requester_name', 'client_division', 'digi_vertical_manager_name', 'description', 'work_request_id'],
    summary: (r) => ({
      total: r.length, clients: new Set(r.map((x) => x.project_requester_name)).size, pending: r.filter((x) => x.project_status === 'pending').length,
      phase_counts: G.statusCounts(r, 'current_status', PH.PHASES.map((p) => p.label)), status_counts: G.statusCounts(r, 'project_status', WORK_REQUEST_STATUSES),
      avg_response_tat_hours: (() => { const v = avg(r.map((x) => x._resp_h)); return v == null ? null : Math.round(v * 10) / 10; })(),
    }),
  });
  await log('clients', q, out.recordsFiltered);
  return out;
}

// ---------------- Projects ----------------
async function projects(user, q) {
  const { m } = await ctx(user, q);
  const rows = m.wrs.map((w) => {
    const x = wrInfo(m, w);
    const infos = x.tasks.filter((t) => t.lstatus !== 'cancelled' || true).map((t) => ({ t, i: taskInfo(m, t) }));
    const tasksLive = infos;
    const chInfos = []; tasksLive.forEach(({ t, i }) => i.changes.forEach((r) => { const idx = i.revs.indexOf(r); chInfos.push({ t, r, st: m.steps(t, r, i.revs[idx + 1]) }); }));
    const sumM = (k) => tasksLive.reduce((s, { i }) => s + (i.mt[k] || 0), 0);
    const tAvg = (k) => tat(avg(tasksLive.map(({ i }) => tats(i.st)[k])));
    const cAvg = (k) => tat(avg(chInfos.map((c) => tats(c.st)[k])));
    const taskIds = tasksLive.map(({ t }) => t.id);
    const remindTasks = (code) => taskIds.reduce((s, id) => s + m.remind(code, null, id, null), 0);
    return {
      project_request_status: w.lstatus, ...wrNow(m, w), work_request_id: w.id, data_source: m.source(w.request_no), project_name: w.title, project_closed_old: Number(w.legacy_closed) ? 'Closed in old D-Map' : 'No', // item 164
      request_type_name: (m.RT.get(w.request_type_id) || {}).name || null,
      project_type_name: (m.PT.get(w.project_type_id) || {}).name || null, project_priority: w.priority,
      project_requester_name: x.requester ? x.requester.name : null, client_division: x.clientDivision,
      request_accepted_by: x.acceptor ? x.acceptor.name : 'N/A', project_count: 1, task_count: tasksLive.length, change_count: chInfos.length,
      project_start_date: x.start, project_end_date: x.end,
      project_execution_date: day(w.execution_date), project_deadline: PH.wrDeadline(w, x.tasks).final, brief_received_by_manager: m.briefOf(w.id), // item 144
      client_change_requested_counter: tasksLive.reduce((s, { i }) => s + i.clientChanges, 0), cm_change_requested_counter: tasksLive.reduce((s, { i }) => s + i.cmChanges, 0),
      task_no_of_work_pages: tasksLive.reduce((s, { i }) => s + i.pages, 0), issue_no_of_work_pages: tasksLive.reduce((s, { i }) => s + i.changePages, 0),
      task_no_of_options_provided: sumM('options'), task_concept_work: sumM('concepts'), task_no_of_resize: sumM('resizes'), task_no_of_ai_page: sumM('ai'),
      video_duration: sumM('videoSec'), task_no_of_products_shot: sumM('products'), task_no_of_words_written: sumM('words'), task_no_of_responsive_screen: sumM('responsive'),
      task_no_of_scenes: sumM('scenes'), task_no_of_voice_overs: sumM('voices'),
      task_resize_work: sumM('resize'), task_ai: sumM('ai') > 0 ? 1 : 0, task_shoot_setup: sumM('shoot'),
      project_request_timestamp: ist(x.requested),
      project_acceptance_timestamp: stamp(x.accepted, oldRow(w.request_no) && ['MANAGER_ACCEPTED', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED'].includes(w.status)),
      project_completion_timestamp: oldRow(w.request_no) && w.status === 'COMPLETED' && !x.doneAt ? NF : ist(x.completed), // item 146: old date = last edit, not shown
      project_marked_completed_timestamp: w.status === 'COMPLETED' ? (oldRow(w.request_no) && !x.doneAt ? NF : ist(x.completed)) : null, project_marked_completed_by: w.status === 'COMPLETED' ? NA(x.doneBy) : 'N/A',
      // admin table: both TATs start when the first task was really started; internal ends when the team shared the last output,
      // the project TAT when the client approved the last task (or it was marked completed)
      internal_project_tat: tat(w.status === 'COMPLETED' ? hrs(x.firstStart, x.lastShared) : null), project_tat: tat(w.status === 'COMPLETED' ? hrs(x.firstStart, x.lastApproval || x.completed) : null),
      project_request_to_response_tat: tat(hrs(x.requested, x.accepted)),
      task_request_to_response_tat_avg: tAvg('reqResp'), task_acceptance_to_completion_tat_by_cu_avg: tAvg('accToSub'), task_output_shared_to_response_by_cm_tat_avg: tAvg('subToCm'),
      task_internal_tat_avg: tAvg('internal'), task_whole_tat_avg: tAvg('whole'),
      change_request_to_response_tat_avg: cAvg('reqResp'), change_acceptance_to_completion_tat_by_cu_avg: cAvg('accToSub'), change_output_shared_to_response_by_cm_tat_avg: cAvg('subToCm'),
      change_internal_tat_avg: cAvg('internal'), change_whole_tat_avg: cAvg('whole'),
      project_request_response_reminder_counter_to_cm: m.remind('WORK_REQUEST.ACCEPT_REMINDER', w.id, null),
      task_request_response_reminder_counter_to_cu: remindTasks('TASK.ACCEPT_REMINDER'), task_output_response_reminder_counter_to_cm: 0,
      task_output_response_reminder_counter_to_client: remindTasks('PMT.REVIEW_PENDING_REMINDER'),
      change_request_response_reminder_counter_to_cu: 0, chnage_output_response_reminder_counter_to_cm: 0, change_output_response_reminder_counter_to_client: chInfos.reduce((s2, c) => s2 + (m.crBy.get(c.r.id) ? m.remind('PMT.REVIEW_PENDING_REMINDER', null, null, m.crBy.get(c.r.id).id) : 0), 0),
      project_closure_reminder_counter_to_client: 0,
      month: x.month, fy: x.fy, work_request_created_at: ist(Mdl.ms(w.created_at)),
    };
  });
  await fillWith(m, rows, 'project'); // item 119 (A9)
  const out = G.run(rows, q, {
    keys: Object.keys(rows[0] || { project_request_status: 1 }), defaultSort: ['work_request_id', 'DESC'],
    searchKeys: ['project_name', 'request_type_name', 'project_type_name', 'project_requester_name', 'client_division', 'request_accepted_by', 'work_request_id'],
    summary: (r) => {
      const sc = G.statusCounts(r, 'project_request_status', WORK_REQUEST_STATUSES);
      return { total: r.length, completed: sc.completed, in_progress: sc.in_progress, pending: sc.pending, status_counts: sc, phase_counts: G.statusCounts(r, 'current_status', PH.PHASES.map((p) => p.label)) };
    },
  });
  await log('projects', q, out.recordsFiltered);
  return out;
}

// ---------------- Tasks ----------------
const TASK_COST_KEYS = ['task_cost', 'change_cost', 'concept_work_cost', 'ai_charges_cost', 'resize_work_cost', 'total_cost'];
async function tasks(user, q) {
  const { m, isAdmin } = await ctx(user, q);
  const rows = m.tasks.map((t) => {
    const w = m.W.get(t.work_request_id) || {};
    const i = taskInfo(m, t);
    const internal = Number(t.is_internal) === 1; // item 151: approved by the manager without the requester
    const x = tats(internal ? { ...i.st, clientResp: i.st.cmResp } : i.st);
    const ts = stepStamps(i.st, oldRow(t.task_no), roundStage(t, i.r1)); // item 146
    if (internal) { ts.shared = NN; ts.clientResp = NN; x.internal = null; }
    const requester = m.U.get(w.requester_user_id);
    const pms = m.managersOf(w.id);
    // 103 (user 2026-12-16 "task ka start date end date"): the task = its first version (V1). tasks.start_date / end_date follow
    // the CURRENT round, so a task with a change showed the change's dates (empty while the change is open). V1 dates come from round 1.
    // admin table: start = the day the person really started V1 (Start / automatic start); old rows without steps keep the saved date
    const hasSteps = (m.hBy.task.get(t.id) || []).length > 0 && !(oldRow(t.task_no) && !i.st.started);
    const v1Start = hasSteps && !m.startFixed(i.r1.id) ? (i.st.started ? ist(i.st.started).slice(0, 10) : null) : day(i.r1.start_date) || (i.changes.length ? null : day(t.start_date));
    const wx = wrInfo(m, w.id ? w : { id: t.work_request_id });
    const cu = m.lastArtist(i.r1.id);
    const end = day(i.r1.end_date) || (i.changes.length ? null : day(t.end_date));
    const fy = fyOf(end);
    const rate = m.rateOf(t, fy) || {};
    const pages = i.pages;
    const taskCost = n2(pages * Number(rate.new_work_rate || 0));
    const concept = n2(i.mt.concepts * Number(rate.concept_charge || 0));
    const ai = n2(i.mt.ai * Number(rate.ai_charges || 0));
    const resize = n2(i.mt.resizes * Number(rate.resize_page_rate || 0));
    const changeCost = n2(i.changes.reduce((s2, r) => { const idx = i.revs.indexOf(r); const p = r.status === 'cancelled' ? 0 : m.pagesOf(t, r, i.revs[idx + 1]); const cm = metricRow(m.metricBy.get(r.id) || {});
      return s2 + p * Number(rate.changes_rate || 0) + cm.concepts * Number(rate.concept_charge || 0) + cm.ai * Number(rate.ai_charges || 0) + cm.resizes * Number(rate.resize_page_rate || 0); }, 0));
    return {
      task_status: t.lstatus, ...v1Now(t), work_request_id: t.work_request_id, task_id: t.id, data_source: m.source(t.task_no),
      change_id: i.changes.length ? i.changes.map((r) => r.id).join(', ') : 'N/A', task_name: t.title, task_type_name: (m.TT.get(t.task_type_id) || {}).name || null,
      task_internal: Number(t.legacy_closed) ? 'Closed in old D-Map' : internal ? 'Yes' : 'No', // item 151; item 164
      task_requester_name: requester ? requester.name : null, client_division: (m.D.get(w.requester_division_id) || {}).name || m.divNames(requester) || null,
      // admin table (user 2026-12-17): the project's manager + their vertical; the task's manager + the task's vertical;
      // the person who has / did V1 + their vertical
      project_manager: wx.pm ? wx.pm.user.name : 'N/A', project_manager_vertical: wx.pm ? NA(wx.pm.vertical) : 'N/A',
      // item 131: the manager of the creative user (their vertical's top manager); no creative user / no manager -> the task's manager as before
      ...managerColumns(m, t, i.r1),
      assigned_creative_user: cu ? cu.name : 'N/A', cu_vertical: cu ? NA(m.verticalOf(cu, t.handling_division_id)) : 'N/A',
      brief_received_by_cu: cu ? m.briefOf(w.id, cu.id) : 'N/A', // item 144
      task_start_date: v1Start, task_end_date: end, task_deadline: day(i.r1.deadline) || day(t.deadline),
      task_no_of_work_pages: pages, issue_no_of_work_pages: i.changePages, task_no_of_options_provided: i.mt.options, task_concept_work: i.mt.concepts, task_no_of_concepts: i.mt.concepts,
      task_no_of_resize: i.mt.resizes, task_no_of_ai_page: i.mt.ai, video_duration: i.mt.videoSec, task_no_of_products_shot: i.mt.products,
      task_no_of_words_written: i.mt.words, task_no_of_responsive_screen: i.mt.responsive, task_no_of_scenes: i.mt.scenes, task_no_of_voice_overs: i.mt.voices, task_resize_work: i.mt.resize, task_ai: i.mt.ai > 0 ? 1 : 0, task_shoot_setup: i.mt.shoot,
      task_request_timestamp: ist(i.st.requested), task_request_response_timestamp: ts.accepted, task_request_to_response_tat: tat(x.reqResp),
      task_output_shared_with_cm_timestamp: ts.submitted, task_acceptance_to_completion_tat_by_cu: tat(x.accToSub),
      task_output_response_by_cm_timestamp: ts.cmResp, task_output_shared_to_response_by_cm_tat: tat(x.subToCm),
      task_output_shared_with_client_timestamp: ts.shared, task_internal_tat: tat(x.internal),
      task_output_response_by_client_timestamp: ts.clientResp, task_whole_tat: tat(x.whole),
      task_request_response_reminder_counter_to_cu: m.remind('TASK.ACCEPT_REMINDER', null, t.id), task_output_response_reminder_counter_to_cm: 0,
      task_output_response_reminder_counter_to_client: m.remind('PMT.REVIEW_PENDING_REMINDER', null, t.id, null),
      client_change_requested_counter: i.clientChanges, cm_change_requested_counter: i.cmChanges,
      change_version: 'N/A', // admin table: the task row = V1, the versions are on the Changes page
      month: monthOf(end), fy: fyOf(end), // item 119 (B): by the task end date (V1); no end date -> 00
      task_cost: taskCost, change_cost: changeCost, concept_work_cost: concept, ai_charges_cost: ai, resize_work_cost: resize, total_cost: n2(taskCost + concept + ai + resize + changeCost),
      task_created_at: ist(Mdl.ms(t.created_at)),
      // edit / delete dialogs (legacy row fields)
      id: t.id, status: t.lstatus, issue_count: i.changes.length, start_date: day(t.start_date), end_date: end, deadline: day(t.deadline), project_name: w.title,
    };
  });
  await fillWith(m, rows, 'task'); // item 119 (A9)
  const out = G.run(rows, q, {
    keys: Object.keys(rows[0] || { task_status: 1 }), defaultSort: ['task_id', 'DESC'], hide: isAdmin ? [] : TASK_COST_KEYS,
    searchKeys: ['task_name', 'task_type_name', 'task_requester_name', 'client_division', 'project_manager', 'task_manager', 'assigned_creative_user', 'cu_vertical', 'task_id', 'work_request_id', 'project_name'],
    summary: (r) => ({
      total: r.length, projects: new Set(r.map((x) => x.work_request_id)).size, status_counts: G.statusCounts(r, 'task_status', TASK_STATUSES), phase_counts: G.statusCounts(r, 'current_status', PH.PHASES.map((p) => p.label)),
      completed: r.filter((x) => x.task_status === 'completed').length,
      work_pages: G.sum(r, (x) => x.task_no_of_work_pages), completed_work_pages: G.sum(r.filter((x) => x.task_status === 'completed'), (x) => x.task_no_of_work_pages),
    }),
  });
  await log('tasks', q, out.recordsFiltered);
  return out;
}

// ---------------- Changes ----------------
const ISSUE_COST_KEYS = ['issue_cost', 'concept_work_cost', 'ai_charges_cost', 'resize_work_cost', 'total_cost'];
async function changes(user, q) {
  const { m, isAdmin } = await ctx(user, q);
  const tasksById = new Map(m.tasks.map((t) => [t.id, t]));
  const allTasks = new Map(); m.allTasksByWr.forEach((list) => list.forEach((t) => allTasks.set(t.id, t)));
  const rows = m.changes.map((r) => {
    const t = allTasks.get(r.task_id) || tasksById.get(r.task_id);
    const w = m.W.get(t.work_request_id) || {};
    const revs = m.revByTask.get(t.id) || [];
    const st = m.steps(t, r, revs[revs.indexOf(r) + 1]);
    const x = tats(st);
    const cu = m.lastArtist(r.id);
    const mt = metricRow(m.metricBy.get(r.id) || {});
    const requester = m.U.get(w.requester_user_id);
    const wx = wrInfo(m, w.id ? w : { id: t.work_request_id });
    const hasSteps = (m.hBy.task.get(t.id) || []).length > 0 && !(oldRow(t.task_no) && !st.started);
    const end = day(r.end_date);
    const rate = m.rateOf(t, fyOf(end)) || {};
    const concept = n2(mt.concepts * Number(rate.concept_charge || 0));
    const ai = n2(mt.ai * Number(rate.ai_charges || 0));
    const resize = n2(mt.resizes * Number(rate.resize_page_rate || 0));
    const chPages = r.status === 'cancelled' ? 0 : m.pagesOf(t, r, revs[revs.indexOf(r) + 1]);
    const issueCost = n2(chPages * Number(rate.changes_rate || 0));
    const cs = stepStamps(st, oldRow((m.crBy.get(r.id) || {}).change_no || t.task_no), roundStage(t, r)); // item 146
    return {
      issue_status: r.lstatus, ...changeNow(t, r), work_request_id: t.work_request_id, task_id: t.id, issue_id: r.id, data_source: m.source((m.crBy.get(r.id) || {}).change_no || t.task_no), task_name: t.title, task_type_name: (m.TT.get(t.task_type_id) || {}).name || null,
      change_closed_old: Number((m.crBy.get(r.id) || {}).legacy_closed) ? 'Closed in old D-Map' : 'No', // item 164
      issue_requester_name: m.name(r.opened_by) || (requester ? requester.name : null), client_division: (m.D.get(w.requester_division_id) || {}).name || m.divNames(requester) || null,
      project_manager: wx.pm ? wx.pm.user.name : 'N/A', project_manager_vertical: wx.pm ? NA(wx.pm.vertical) : 'N/A',
      ...managerColumns(m, t, revs[0]),
      assigned_creative_user: cu ? cu.name : 'N/A', cu_vertical: cu ? NA(m.verticalOf(cu, t.handling_division_id)) : 'N/A',
      issue_start_date: hasSteps && !m.startFixed(r.id) ? (st.started ? ist(st.started).slice(0, 10) : null) : day(r.start_date), issue_end_date: end, issue_deadline: day(r.deadline),
      task_no_of_work_pages: m.pagesOf(t, revs[0] || { id: null, revision_no: 1 }, revs[1]), issue_no_of_work_pages: chPages, issue_no_of_options_provided: mt.options, issue_concept_work: mt.concepts, issue_no_of_concepts: mt.concepts,
      issue_no_of_resize: mt.resizes, issue_no_of_ai_page: mt.ai, issue_video_duration: mt.videoSec, issue_no_of_products_shot: mt.products,
      issue_no_of_words_written: mt.words, issue_no_of_responsive_screen: mt.responsive, issue_no_of_scenes: mt.scenes, issue_no_of_voice_overs: mt.voices, issue_resize_work: mt.resize, issue_ai: mt.ai > 0 ? 1 : 0, issue_shoot_setup: mt.shoot,
      issue_request_timestamp: ist(st.requested), issue_request_response_timestamp: cs.accepted, issue_request_to_response_tat: tat(x.reqResp),
      issue_output_shared_with_cm_timestamp: cs.submitted, issue_acceptance_to_completion_tat_by_cu: tat(x.accToSub),
      issue_output_response_by_cm_timestamp: cs.cmResp, issue_output_shared_to_response_by_cm_tat: tat(x.subToCm),
      issue_output_shared_with_client_timestamp: cs.shared, issue_internal_tat: tat(x.internal),
      issue_output_response_by_client_timestamp: cs.clientResp, issue_whole_tat: tat(x.whole),
      issue_request_response_reminder_counter_to_cu: 0, issue_output_response_reminder_counter_to_cm: 0, issue_output_response_reminder_counter_to_client: m.crBy.get(r.id) ? m.remind('PMT.REVIEW_PENDING_REMINDER', null, null, m.crBy.get(r.id).id) : 0,
      client_change_requested_counter: 'N/A', cm_change_requested_counter: 'N/A', // admin table: counted on the task and project pages
      change_version: `V${r.revision_no}`, month: monthOf(end), fy: fyOf(end), // item 119 (B): by the change end date
      issue_cost: issueCost, concept_work_cost: concept, ai_charges_cost: ai, resize_work_cost: resize, total_cost: n2(issueCost + concept + ai + resize),
      issue_created_at: ist(Mdl.ms(r.opened_at)),
      id: r.id, status: r.lstatus, version: r.revision_no, assignment_type: 'mod', project_name: w.title, start_date: day(r.start_date), end_date: end, deadline: day(r.deadline),
    };
  });
  await fillWith(m, rows, 'change'); // item 119 (A9)
  const out = G.run(rows, q, {
    keys: Object.keys(rows[0] || { issue_status: 1 }), defaultSort: ['issue_id', 'DESC'], hide: isAdmin ? [] : ISSUE_COST_KEYS,
    searchKeys: ['task_name', 'task_type_name', 'issue_requester_name', 'client_division', 'project_manager', 'task_manager', 'assigned_creative_user', 'issue_id', 'task_id', 'work_request_id', 'project_name'],
    summary: (r) => ({
      total: r.length, tasks: new Set(r.map((x) => x.task_id)).size, status_counts: G.statusCounts(r, 'issue_status', ISSUE_STATUSES), phase_counts: G.statusCounts(r, 'current_status', PH.PHASES.map((p) => p.label)),
      completed: r.filter((x) => x.issue_status === 'completed').length,
      change_pages: G.sum(r, (x) => x.issue_no_of_work_pages), completed_change_pages: G.sum(r.filter((x) => x.issue_status === 'completed'), (x) => x.issue_no_of_work_pages),
    }),
  });
  await log('changes', q, out.recordsFiltered);
  return out;
}

// ---------------- Linked work (detail drawer): project -> tasks -> changes ----------------
async function linked(user, kind, idRaw) {
  const { E } = require('../../utils/errors');
  if (!['project', 'task', 'change'].includes(kind)) throw E.badRequest('kind must be project, task or change');
  const id = Number(idRaw);
  if (!Number.isInteger(id) || id < 1) throw E.badRequest('Invalid id');
  const { m } = await ctx(user, {});
  const visibleWr = new Set(m.wrs.map((w) => w.id));
  let wrId = null;
  if (kind === 'project') wrId = m.W.has(id) ? id : null;
  else {
    const all = []; m.allTasksByWr.forEach((l) => all.push(...l));
    const t = kind === 'task' ? all.find((x) => x.id === id) : all.find((x) => (m.revByTask.get(x.id) || []).some((r) => r.id === id && r.revision_no > 1));
    wrId = t ? t.work_request_id : null;
  }
  if (!wrId || !visibleWr.has(wrId)) throw E.notFound(kind[0].toUpperCase() + kind.slice(1));
  const w = m.W.get(wrId);
  const x = wrInfo(m, w);
  const tasks = x.tasks.slice().sort((a, b) => a.id - b.id).map((t) => {
    const i = taskInfo(m, t);
    return {
      id: t.id, task_name: t.title, status: t.lstatus, review: t.lstage === 'final_approved' ? 'approved' : t.lstage === 'change_requested' ? 'change_request' : 'pending', review_stage: t.lstage,
      task_type: (m.TT.get(t.task_type_id) || {}).name || null, deadline: day(t.deadline), start_date: day(t.start_date), end_date: day(t.end_date), task_count: i.pages,
      created_at: ist(Mdl.ms(t.created_at)), assignees: m.join(i.art.map((u) => u.name).sort()),
      changes: i.changes.map((r) => {
        const st = m.steps(t, r, i.revs[i.revs.indexOf(r) + 1]);
        return { id: r.id, task_id: t.id, parent_id: null, version: `V${r.revision_no}`, status: r.lstatus, review: r.lstatus === 'completed' ? 'approved' : 'pending', review_stage: r.lstatus === 'completed' ? 'final_approved' : 'not_started',
          deadline: day(r.deadline), start_date: day(r.start_date), end_date: day(r.end_date), task_count: m.pagesOf(t, r, i.revs[i.revs.indexOf(r) + 1]), created_at: ist(Mdl.ms(r.opened_at)),
          requested_by: m.name(r.opened_by), assignees: m.join(m.assignees(r.id).map((u) => u.name).sort()), change_types: null };
      }),
    };
  });
  const pages = (list) => list.reduce((s2, z) => s2 + (Number(z.task_count) || 0), 0);
  const changes = tasks.flatMap((t) => t.changes);
  return {
    success: true,
    data: {
      focus: { kind, id },
      project: { id: w.id, project_name: w.title, status: w.lstatus, priority: w.priority, brand: w.brand, request_type: (m.RT.get(w.request_type_id) || {}).name || null,
        project_type: (m.PT.get(w.project_type_id) || {}).name || null, requester_name: x.requester ? x.requester.name : null,
        requested_at: ist(x.requested), created_at: ist(Mdl.ms(w.created_at)), managers: m.join(x.mgrs.map((u) => u.name).sort()) },
      tasks, totals: { tasks: tasks.length, task_pages: pages(tasks), changes: changes.length, change_pages: pages(changes) },
    },
  };
}

module.exports = { clients, projects, tasks, changes, linked, wrInfo, v1Now, changeNow, managerColumns }; // the last four: breakdown.service (item 142)
