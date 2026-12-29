'use strict';
/*
 * Tasks: one task id for life. Revisions R1 (original), R2+ (change requests).
 * Submissions S1, S2 ... per revision (immutable). One review decision per
 * (submission, stage); PMT only after manager approval (DB trigger too).
 */
const crypto = require('crypto');
const { one, select, exec, insert, tx } = require('../utils/db');
const { linkSql } = require('../utils/submissionLink'); // item 140
const { E } = require('../utils/errors');
const wf = require('./workflow.service');
const rbac = require('./rbac.service');
const myTurn = require('./myTurn.service');
const seq = require('./sequence.service');
const audit = require('./audit.service');
const wrs = require('./workRequest.service');
const dl = require('./deadline.service'); // item 105
const lead = require('../utils/leadTime');
const phase = require('../utils/phase'); // item 107

const ARTIST_ACTIONS = new Set(['artist_accept', 'artist_decline', 'start', 'submit']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const label = (task) => `${task.task_no} ${task.title}`.slice(0, 255);

// item 26: on a task given to another division only its task manager assigns artists, accepts changes,
// holds / resumes it; the project's managers may still view, approve, cancel and take it back
const TASK_SIDE_ONLY = new Set(['assign', 'reassign', 'assign_change', 'accept_change', 'hold', 'resume', 'keep_hold']);

// item 46 (user 2026-12-09): asset complexity, picked on create, a manager may change it (logged)
const COMPLEXITY = ['low', 'medium', 'high', 'ultra'];
async function setComplexity(user, id, body = {}) {
  const c = String(body.complexity || '').toLowerCase();
  if (!COMPLEXITY.includes(c)) throw E.badRequest('Please check the form', ['complexity: low, medium, high or ultra']);
  return tx(async (t) => {
    const task = await lockTask(t, user, id);
    const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id], t);
    const g = await rbac.authorize(user, 'task.create', wrs.taskScope(wr, task), { t, resourceType: 'task', resourceId: task.id });
    if (task.complexity === c) return { id: task.id, complexity: c, rowVersion: task.row_version, changed: false };
    await exec('UPDATE tasks SET complexity = ?, row_version = row_version + 1, updated_by = ? WHERE id = ?', [c, user.id, task.id], t);
    await audit.logEvent('TASK.COMPLEXITY_CHANGED', { action: 'update', actorUserId: user.id, roleCode: g.role_code, entityType: 'task', entityId: task.id,
      entityPublicId: task.public_id, entityLabel: task.task_no, workRequestId: wr.id, taskId: task.id, divisionId: task.handling_division_id,
      reason: body.reason ? String(body.reason).slice(0, 500) : null, before: { complexity: task.complexity }, after: { complexity: c } }, t);
    await require('./notify.service').tell(t, { user, workRequest: wr, task, to: ['artist', 'manager'], eventCode: 'TASK.COMPLEXITY_CHANGED', version: `c${Number(task.row_version) + 1}`,
      title: `Difficulty is now ${c}: ${label(task)}` });
    return { id: task.id, complexity: c, rowVersion: Number(task.row_version) + 1, changed: true };
  });
}

async function lockTask(t, user, id) {
  const task = await one(`SELECT * FROM tasks WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ?
                            AND deleted_at IS NULL FOR UPDATE`, [id, user.tenantId], t);
  if (!task) throw E.notFound('Task');
  return task;
}

// assignee must be an active user who can accept tasks in the handling division
// item 26: who may take a task as its task manager: an active MANAGER / CREATIVE_LEAD (task.assign at division
// scope) of ANOTHER division of the same department as the project. body.divisionId picks one when they lead several.
async function taskManagerTarget(t, user, wr, body) {
  if (!body.managerUserId) throw E.badRequest('managerUserId is required');
  const u = await one("SELECT id, name FROM users WHERE id = ? AND tenant_id = ? AND status = 'active' AND deleted_at IS NULL",
    [Number(body.managerUserId), user.tenantId], t);
  if (!u) throw E.badRequest('That manager is not an active user');
  const [home] = await select('SELECT department_id FROM divisions WHERE id = ?', [wr.handling_division_id], t);
  const list = (await rbac.grants({ id: u.id, tenantId: user.tenantId }, 'task.assign', t))
    .filter((g) => g.scope_type === 'division' && !['PLATFORM_ADMIN', 'TENANT_ADMIN'].includes(g.role_code)
      && Number(g.scope_id) !== Number(wr.handling_division_id) && (!body.divisionId || Number(g.scope_id) === Number(body.divisionId)));
  const divs = list.length ? await select(`SELECT id, name, department_id FROM divisions WHERE id IN (${list.map(() => '?').join(',')})`, list.map((g) => g.scope_id), t) : [];
  const d = divs.find((x) => !home || Number(x.department_id) === Number(home.department_id));
  if (!d) throw E.badRequest('Choose a manager of another division of this department');
  return { id: u.id, name: u.name, divisionId: d.id, division: d.name };
}

// item 29: the submit form of a task (its division's fields, legacy parity)
async function formOf(t, task) {
  const [x] = await select(`SELECT d.name AS division, tt.quantification FROM tasks k LEFT JOIN divisions d ON d.id = k.handling_division_id
                             LEFT JOIN task_types tt ON tt.id = k.task_type_id WHERE k.id = ?`, [task.id], t);
  return require('../utils/submitForm').formFor(x && x.division, x && x.quantification);
}

// B-09 / B-10 / B-11 (user 2026-12-17): a work count is a whole number from 1 to 99999; nothing sent = not given
const MAX_COUNT = 99999;
function countOf(v, errors, name = 'quantity') {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (typeof v === 'boolean' || !Number.isInteger(n) || n < 1 || n > MAX_COUNT) { errors.push(`${name} must be a whole number from 1 to ${MAX_COUNT}`); return null; }
  return n;
}

// validates body.quantity / body.metrics against the division's form and stores them; returns { code: value }
async function saveMetrics(t, task, subId, body) {
  const out = {};
  const bad0 = []; countOf(body.quantity, bad0);
  if (bad0.length) throw E.badRequest('The work count must be a whole number, 1 or more', bad0);
  const m = body.metrics && typeof body.metrics === 'object' ? body.metrics : null;
  if (!m || !Object.keys(m).length) return out;
  const form = await formOf(t, task);
  const allowed = require('../utils/submitForm').codesOf(form);
  const bad = Object.keys(m).filter((k) => !allowed.has(k));
  if (bad.length) throw E.badRequest(`Not asked for this team: ${bad.join(', ')}`);
  // item 76 (user 2026-12-11): a ticked box with a count needs its number, more than 0 ("0 nai aayega")
  const yes = (v) => v === true || v === 1 || v === '1' || v === 'true';
  const missing = form.checks.filter((c) => c.code && c.count && yes(m[c.code]) && !(Number(m[c.count.code]) > 0))
    .map((c) => `${c.count.label} is needed (more than 0) when "${c.label}" is ticked`);
  if (missing.length) throw E.badRequest('Fill the number for every ticked box', missing);
  const defs = await select(`SELECT id, code, value_type FROM metric_definitions WHERE tenant_id = ? AND status = 'active'
                               AND code IN (${Object.keys(m).map(() => '?').join(',')})`, [task.tenant_id, ...Object.keys(m)], t);
  for (const d of defs) {
    let v = m[d.code];
    if (d.value_type === 'boolean') v = v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0;
    else {
      v = Number(v);
      if (!Number.isFinite(v) || v < 0 || v > 1000000 || (d.value_type === 'integer' && !Number.isInteger(v))) throw E.badRequest(`${d.code} must be a whole number (0 or more)`);
    }
    await exec('INSERT INTO submission_metrics (submission_id, metric_id, value_num) VALUES (?, ?, ?)', [subId, d.id, v], t);
    out[d.code] = v;
  }
  return out;
}

/*
 * Item 105 (U22, C8): the approver checks the numbers of the artist and may correct them while approving.
 * corrections = { quantity: 5, words_written: 200 } (only changed ones count). Both numbers, who and when stay in
 * submission_corrections; the reports read the corrected number; the artist is told.
 */
async function correctNumbers(t, { user, task, wr, subId, sentBy, corrections, why }) {
  const done = { list: [], quantity: undefined };
  const c = corrections && typeof corrections === 'object' ? corrections : {};
  if (!Object.keys(c).length) return done;
  const form = await formOf(t, task); const allowed = require('../utils/submitForm').codesOf(form);
  const bad = Object.keys(c).filter((k) => k !== 'quantity' && !allowed.has(k));
  if (bad.length) throw E.badRequest(`Not asked for this team: ${bad.join(', ')}`);
  const reason = why ? String(why).trim().slice(0, 500) || null : null;
  for (const [code, raw] of Object.entries(c)) {
    const v = Number(raw);
    if (raw === '' || raw === null || !Number.isInteger(v) || v < 0 || v > 1000000) throw E.badRequest('Numbers must be whole numbers (0 or more)', [`${code}: whole number, 0 or more`]);
    let label = form.quantity.label; let old = null; let def = null;
    if (code === 'quantity') {
      const low = []; countOf(raw, low); if (low.length) throw E.badRequest('The work count must be a whole number, 1 or more', low);
      const s = await one("SELECT JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.quantity')) AS q FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'submit' ORDER BY id DESC LIMIT 1", [task.id], t);
      old = s && s.q != null ? Number(s.q) : Number(task.quantity) || 0;
    } else {
      def = await one("SELECT id, label, value_type FROM metric_definitions WHERE tenant_id = ? AND code = ? AND status = 'active'", [task.tenant_id, code], t);
      if (!def || def.value_type === 'boolean') throw E.badRequest(`${code} is not a number of this form`);
      label = def.label;
      const r = await one('SELECT value_num FROM submission_metrics WHERE submission_id = ? AND metric_id = ?', [subId, def.id], t);
      old = r ? Number(r.value_num) : null;
    }
    if (old === v) continue;
    if (def) {
      const n = await exec('UPDATE submission_metrics SET value_num = ? WHERE submission_id = ? AND metric_id = ?', [v, subId, def.id], t);
      if (!n.affectedRows) await exec('INSERT INTO submission_metrics (submission_id, metric_id, value_num) VALUES (?, ?, ?)', [subId, def.id, v], t);
    } else done.quantity = v;
    await insert('submission_corrections', { tenant_id: task.tenant_id, task_id: task.id, submission_id: subId, field_code: code, field_label: String(label).slice(0, 150),
      old_value: old, new_value: v, reason, corrected_by: user.id }, t);
    done.list.push({ code, label, from: old, to: v });
  }
  if (!done.list.length) return done;
  await audit.logEvent('SUBMISSION.CORRECTED', { entityType: 'task', entityId: task.id, entityPublicId: task.public_id, entityLabel: `${task.task_no} ${task.title}`.slice(0, 255), workRequestId: wr.id, taskId: task.id,
    divisionId: task.handling_division_id, reason, before: Object.fromEntries(done.list.map((x) => [x.code, x.from])), after: Object.fromEntries(done.list.map((x) => [x.code, x.to])) }, t);
  await require('./notify.service').toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: [sentBy], eventCode: 'SUBMISSION.CORRECTED', entityType: 'task', entityId: task.id, version: `c${subId}`, workRequest: wr, task,
    title: `Numbers corrected on ${task.task_no} ${task.title}: ${done.list.map((x) => `${x.label} ${x.from === null ? 'empty' : x.from} → ${x.to}`).join(', ')}`.slice(0, 255), linkPath: `/tasks/${task.public_id}` });
  return done;
}

async function submitForm(user, id) {
  const task = await one(`SELECT * FROM tasks WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [id, user.tenantId]);
  if (!task) throw E.notFound('Task');
  const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id]);
  await rbac.authorize(user, 'task.view', wrs.taskScope(wr, task), { resourceType: 'task', resourceId: task.id });
  return { ...(await formOf(null, task)), deadline: task.deadline, start_date: task.start_date };
}

// a task manager leaves the project's manager list when they handle no other task of it
async function releaseTaskManager(t, wr, managerId, exceptTaskId, by, why) {
  const [{ n }] = await select(`SELECT COUNT(*) AS n FROM tasks WHERE work_request_id = ? AND id <> ? AND deleted_at IS NULL
                                  AND responsible_manager_id = ? AND handling_division_id <> ?`, [wr.id, exceptTaskId, managerId, wr.handling_division_id], t);
  if (Number(n)) return;
  await exec(`UPDATE work_request_managers SET released_at = UTC_TIMESTAMP(3), released_by = ?, release_reason = ?
               WHERE work_request_id = ? AND manager_user_id = ? AND released_at IS NULL AND division_id <> ?`,
  [by, String(why).slice(0, 255), wr.id, managerId, wr.handling_division_id], t);
}

// item 30 + item 105 (U4): planned vs actual of ONE round (round 1 = the task, round 2+ = a change), so "accepted",
// "delivered" ... always belong to that task or that change. planned = what was set; actual = system times of the steps.
// days_late > 0 = finished after the deadline; overdue_days > 0 = still open after the deadline (India date).
function datesOf(task, revisions, rev, all) {
  const { history, submissions, assignments, decisions = [] } = all;
  const day = (v) => (v ? String(v).slice(0, 10) : null);
  const ms = (v) => (v ? new Date(`${String(v).replace(' ', 'T')}Z`).getTime() : null);
  const istDay = (v) => (v ? new Date(ms(v) + 330 * 60000).toISOString().slice(0, 10) : null);
  const diff = (a, b) => Math.round((new Date(`${a}T00:00:00Z`) - new Date(`${b}T00:00:00Z`)) / 864e5);
  const today = lead.todayIndia();
  const round = Number(rev.revision_no); const now = round === Number(task.current_revision_no);
  const mine = (x) => Number(x.revision_id) === Number(rev.id);
  // steps of this round: from its opening to the opening of the next one (round 1: from the start)
  const next = revisions.find((r) => Number(r.revision_no) > round);
  const from = round === 1 ? -Infinity : ms(rev.opened_at); const to = next ? ms(next.opened_at) : Infinity;
  const steps = [...history].filter((x) => ms(x.occurred_at) >= from && ms(x.occurred_at) < to)
    .sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)));
  const step = (codes) => steps.find((h) => codes.includes(h.transition_code)) || null;
  const started = step(['start', 'auto_start']);
  // B-07: an old task with changes holds the dates of its last change on the task row; the round keeps its own (as the Dashboard shows)
  const own = round > 1 || !now;
  const start = day(own ? rev.start_date || (round === 1 ? task.start_date : null) : task.start_date || rev.start_date);
  const end = day(own ? rev.end_date || (round === 1 ? task.end_date : null) : task.end_date || rev.end_date);
  const deadline = day(own ? rev.deadline || (round === 1 ? task.deadline : null) : task.deadline || rev.deadline);
  const accepted = assignments.filter((a) => mine(a) && a.accepted_at).map((a) => a.accepted_at).sort().pop() || null; // who has it now
  const subs = submissions.filter(mine);
  const finished = now ? (task.status === 'COMPLETED' || (task.status === 'ON_HOLD' && task.status_before_hold === 'COMPLETED')) : rev.status === 'completed';
  const doneAt = !finished ? null : now ? task.completed_at : rev.closed_at;
  const done = istDay(doneAt);
  // item 45: days on hold are left out of late / overdue (TAT)
  let held = 0; let since = null;
  for (const x of steps) {
    if (['hold', 'pmt_hold'].includes(x.transition_code) && !since) since = istDay(x.occurred_at);
    else if (since && ['resume', 'pmt_resume', 'cancel'].includes(x.transition_code)) { held += diff(istDay(x.occurred_at), since); since = null; }
  }
  if (since && now) held += diff(today, since);
  const open = now && !finished && task.status !== 'CANCELLED';
  return {
    // item 68: once started, the start date is the real start; the planned one is kept in the start event
    planned: { start: started ? (started.planned_start || null) : start, deadline, expected_deadline: day(rev.expected_deadline),
      first_deadline: day(rev.first_deadline), deadline_moves: Number(rev.deadline_moves) || 0, tat_days: rev.tat_days ? Number(rev.tat_days) : null },
    actual: { start_date: started || end ? start : null, end_date: end, accepted_at: accepted, started_at: started ? started.occurred_at : null,
      first_delivered_at: subs.length ? subs[0].submitted_at : null, approved_at: doneAt,
      // user 2026-12-10: every manager approval (one row per approved version)
      manager_approvals: decisions.filter((d) => d.stage === 'manager' && d.decision === 'approved' && subs.some((x) => Number(x.id) === Number(d.submission_id))).map((d) => {
        const x = subs.find((y) => Number(y.id) === Number(d.submission_id)) || {};
        return { approved_at: d.decided_at, version: x.version_label || null, submitted_at: x.submitted_at || null };
      }) },
    held_days: held,
    days_late: deadline && done && done > deadline ? Math.max(0, diff(done, deadline) - held) : 0,
    overdue_days: deadline && open && today > deadline ? Math.max(0, diff(today, deadline) - held) : 0,
    on_time: deadline && done ? diff(done, deadline) - held <= 0 : null,
  };
}

// item 31 (user 2026-12-08): an end date is never before its start date, a deadline is never in the past
function dateRules(b, errors) {
  const today = require('../utils/leadTime').todayIndia();
  if (b.deadline && b.deadline < today) errors.push(`deadline cannot be in the past (today is ${today})`);
  // B-13 (user 2026-12-17): new work is not back-dated; the real start and end come from the steps
  if (b.startDate && b.startDate < today) errors.push(`startDate cannot be in the past (today is ${today})`);
  if (b.endDate && b.endDate < today) errors.push(`endDate cannot be in the past (today is ${today})`);
  if (b.startDate && b.endDate && b.endDate < b.startDate) errors.push('endDate cannot be before the start date');
  if (b.startDate && b.deadline && b.startDate > b.deadline) errors.push('startDate cannot be after the deadline');
}

async function checkAssignee(t, tenantId, userId, wr, task = null) {
  const u = await one("SELECT id, tenant_id, name FROM users WHERE id = ? AND tenant_id = ? AND status = 'active' AND deleted_at IS NULL",
    [userId, tenantId], t);
  if (!u) throw E.badRequest('Assignee is not an active user');
  try {
    // division rule only: being assigned before must not make someone assignable (no task_id = no assignment rule)
    await rbac.authorize({ id: u.id, tenantId }, 'task.accept', task ? { ...wrs.taskScope(wr, task, false), task_id: undefined } : wrs.scopeOf(wr), { t });
  } catch (_) { throw E.badRequest('Assignee is not in the team of the handling division'); }
  return u;
}

async function newAssignment(t, task, revisionId, assigneeId, by) {
  return insert('task_assignments', { tenant_id: task.tenant_id, task_id: task.id, revision_id: revisionId,
    assignee_user_id: assigneeId, assignment_role: 'artist', status: 'PENDING', assigned_by: by }, t);
}
async function releaseActive(t, taskId, by, why, status = 'RELEASED') {
  await exec(`UPDATE task_assignments SET status = ?, released_at = UTC_TIMESTAMP(3), released_by = ?, release_reason = ?
               WHERE task_id = ? AND status IN ('PENDING','ACCEPTED')`, [status, by, why ? String(why).slice(0, 500) : null, taskId], t);
}
async function activeAssignment(t, taskId) {
  return one("SELECT * FROM task_assignments WHERE task_id = ? AND status IN ('PENDING','ACCEPTED') FOR UPDATE", [taskId], t);
}

// item 68 + 69 (user 2026-12-10): the REAL dates of a round. Task = round 1, every change = its own round.
// start = the day work started (Start or the 00:01 auto start), even if the planned start was later;
// end = the day that round was submitted (approved or not). The end is never before the start.
const dayOf = (v) => (v ? String(v).slice(0, 10) : null);
async function roundStarted(t, task) {
  const today = require('../utils/leadTime').todayIndia();
  const round1 = Number(task.current_revision_no) === 1;
  const rev = await one('SELECT id, start_date, opened_at FROM task_revisions WHERE id = ?', [task.current_revision_id], t);
  // started before in this round (e.g. the artist was changed later): the first start stays
  const before = rev ? await one(`SELECT 1 AS x FROM status_history WHERE entity_type = 'task' AND entity_id = ?
                                    AND transition_code IN ('start','auto_start') AND occurred_at >= ? LIMIT 1`, [task.id, rev.opened_at], t) : null;
  if (before) return { patch: {}, metadata: {} };
  const planned = dayOf(rev && rev.start_date) || (round1 ? dayOf(task.start_date) : null);
  if (rev) await exec('UPDATE task_revisions SET start_date = ?, end_date = NULL WHERE id = ?', [today, rev.id], t);
  return { patch: round1 ? { start_date: today, end_date: null } : {},
    metadata: { started_on: today, ...(planned ? { planned_start: planned } : {}) } };
}
async function roundSubmitted(t, task) {
  const today = require('../utils/leadTime').todayIndia();
  const round1 = Number(task.current_revision_no) === 1;
  const rev = await one('SELECT id, start_date FROM task_revisions WHERE id = ?', [task.current_revision_id], t);
  const fix = (s) => (!dayOf(s) || dayOf(s) > today ? today : dayOf(s));
  const start = fix(round1 ? (task.start_date || (rev && rev.start_date)) : rev && rev.start_date);
  if (rev) await exec('UPDATE task_revisions SET start_date = ?, end_date = ? WHERE id = ?', [start, today, rev.id], t);
  return { patch: round1 ? { start_date: start, end_date: today } : {}, after: { start_date: start, end_date: today } };
}

// item 61 (user 2026-12-10): the task types of a division = request types of the division -> their project types ->
// their task types (legacy links). A division without links gets every active task type (nothing is blocked).
// a division's task types = the task types on its rate card (legacy master_card, any financial year; user 2026-12-11:
// "apni team ke related task type chahiye, sare nai"). A division without a rate card yet: every active type (linked: false).
async function divisionTaskTypes(tenantId, divisionId, t) {
  const rows = await select(`SELECT DISTINCT tt.id, tt.name FROM task_types tt
       JOIN rate_cards rc ON rc.task_type_id = tt.id AND rc.tenant_id = tt.tenant_id AND rc.division_id = ?
      WHERE tt.tenant_id = ? AND tt.status = 'active' ORDER BY tt.name`, [divisionId, tenantId], t);
  if (rows.length) return { items: rows, linked: true };
  return { items: await select("SELECT id, name FROM task_types WHERE tenant_id = ? AND status = 'active' ORDER BY name", [tenantId], t), linked: false };
}
async function checkTaskType(t, tenantId, divisionId, typeId) {
  const { items } = await divisionTaskTypes(tenantId, divisionId, t);
  if (!items.some((x) => Number(x.id) === Number(typeId))) throw E.badRequest('Invalid task', ['taskTypeId: not a task type of this team']);
}
// GET /work-requests/:id/task-types[?taskId=] : the types the manager may pick (own team; a task given to another team: that team's)
async function taskTypes(user, wrId, q = {}) {
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(wrId) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [wrId, user.tenantId]);
  if (!wr) throw E.notFound('Work request');
  let div = wr.handling_division_id; let rec = wrs.scopeOf(wr);
  if (q.taskId) {
    const tk = await one('SELECT id, task_no, responsible_manager_id, handling_division_id FROM tasks WHERE id = ? AND work_request_id = ? AND deleted_at IS NULL', [Number(q.taskId), wr.id]);
    if (tk) { rec = wrs.taskScope(wr, tk, false); div = await rbac.legacyDivision(rec, undefined, user.id) || tk.handling_division_id; }
  }
  await rbac.authorize(user, 'task.assign', rec, { resourceType: 'work_request', resourceId: wr.id });
  return divisionTaskTypes(user.tenantId, div);
}

async function create(user, wrId, b) {
  // item 61: "Others" = give it to a manager of another Digilabs division; that manager picks the type + artist later
  const others = Boolean(b.delegateManagerId);
  if (others) {
    if (!Number(b.delegateDivisionId)) throw E.badRequest('Invalid task', ['delegateDivisionId is required with delegateManagerId']);
    if (b.assigneeUserId) throw E.badRequest('Invalid task', ['With "Others" the other team\'s manager picks the artist']);
    const { items } = await taskManagers(user, wrId);
    if (!items.some((m) => Number(m.id) === Number(b.delegateManagerId) && Number(m.division_id) === Number(b.delegateDivisionId))) {
      throw E.badRequest('Invalid task', ['Pick a manager of another Digilabs division']);
    }
    // item 105 (C2): the project manager says when it is expected; the sister vertical's manager sets the real deadline
    const expectedDeadline = await dl.assertDate(user.tenantId, String(b.expectedDeadline || b.deadline || ''), 'expectedDeadline');
    const made = await createOne(user, wrId, { ...b, deadline: null, tatDays: null, taskTypeId: b.taskTypeId || null, complexity: b.complexity || null }, true);
    const d = await transition(user, made.id, 'delegate', { rowVersion: made.rowVersion, managerUserId: Number(b.delegateManagerId),
      divisionId: Number(b.delegateDivisionId), reason: b.delegateNote || undefined, expectedDeadline });
    return { ...made, status: d.to || d.status || made.status, rowVersion: d.rowVersion || made.rowVersion, delegated: true };
  }
  return createOne(user, wrId, b, false);
}

async function createOne(user, wrId, b, others) {
  const errors = [];
  if (!String(b.title || '').trim()) errors.push('title is required');
  if (!others && !Number(b.taskTypeId)) errors.push('taskTypeId is required');
  if (!(others && !b.complexity) && !COMPLEXITY.includes(String(b.complexity || '').toLowerCase())) errors.push('complexity is required: low, medium, high or ultra'); // item 46
  for (const k of ['deadline', 'startDate', 'endDate']) if (b[k] && !dl.isDate(b[k])) errors.push(`${k} must be YYYY-MM-DD`);
  if (!others) { // item 105 (C1): a person and a deadline are always needed
    if (!Number(b.assigneeUserId)) errors.push('assigneeUserId is required: choose who does the task');
    if (!b.deadline && !b.tatDays) errors.push('deadline is required');
  }
  const count = countOf(b.quantity, errors);
  if (!errors.length) dateRules(b, errors);
  if (errors.length) throw E.badRequest('Invalid task', errors);

  return tx(async (t) => {
    const wr = await wrs.lock(t, user, wrId);
    // item 97 (user 2026-12-14): a task on a COMPLETED project reopens it first (manager / lead; the PMT gets a mail)
    if (wr.status === 'COMPLETED') {
      const ro = await wf.apply(t, { user, entityType: 'work_request', row: wr, code: 'manager_reopen', rowVersion: wr.row_version,
        reason: String(b.reopenReason || `New task added: ${String(b.title || '').trim().slice(0, 150)}`),
        scopeRecord: wrs.scopeOf(wr), workRequest: wr, entityLabel: wrs.label(wr), divisionId: wr.handling_division_id,
        handler: async () => ({ patch: { completed_at: null }, metadata: { reopened_by: 'manager', for: 'new_task' } }) });
      wr.status = ro.to; wr.row_version = ro.rowVersion; wr.completed_at = null;
    }
    if (!['MANAGER_ACCEPTED', 'IN_PROGRESS'].includes(wr.status)) {
      throw E.unprocessable(`Tasks can be added only after the request is accepted (now ${wr.status})`);
    }
    if (b.taskTypeId) {
      const tt = await one("SELECT id FROM task_types WHERE id = ? AND tenant_id = ? AND status = 'active'", [b.taskTypeId, user.tenantId], t);
      if (!tt) throw E.badRequest('Unknown or inactive task type');
      if (!others) await checkTaskType(t, user.tenantId, wr.handling_division_id, b.taskTypeId); // item 61: own team's types
    }
    const code = b.assigneeUserId ? 'create_assign' : 'create_unassigned';
    const { tr, grant } = await wf.resolve(t, { user, entityType: 'task', code, from: null, scopeRecord: wrs.scopeOf(wr) });
    if (b.assigneeUserId) await checkAssignee(t, user.tenantId, Number(b.assigneeUserId), wr);

    const taskNo = await seq.next(t, user.tenantId, 'task', 'TK');
    const row = {
      tenant_id: user.tenantId, public_id: crypto.randomUUID(), task_no: taskNo, work_request_id: wr.id,
      handling_division_id: wr.handling_division_id, request_type_id: wr.request_type_id, task_type_id: Number(b.taskTypeId) || null,
      title: String(b.title).trim().slice(0, 255), description: b.description || null, status: tr.to_state,
      current_revision_no: 1, responsible_manager_id: user.id, quantity: count || 0, complexity: b.complexity ? String(b.complexity).toLowerCase() : null, link: b.link || null,
      notify_team: b.notifyTeam ? 1 : 0, is_internal: 0 /* item 151 + 154: internal is chosen only when the manager approves ("Approve as internal") */, deadline: b.deadline || null, start_date: b.startDate || null, end_date: b.endDate || null,
      row_version: 1, created_by: user.id, updated_by: user.id,
    };
    const id = await insert('tasks', row, t);
    const task = { ...row, id };
    const revId = await insert('task_revisions', { tenant_id: user.tenantId, task_id: id, revision_no: 1, origin: 'original',
      deadline: row.deadline, start_date: row.start_date, end_date: row.end_date, opened_by: user.id }, t);
    await exec('UPDATE tasks SET current_revision_id = ? WHERE id = ?', [revId, id], t);
    task.current_revision_id = revId;
    if (b.assigneeUserId) await newAssignment(t, task, revId, Number(b.assigneeUserId), user.id);
    // item 73: "waits for" other tasks of the project (linked work)
    if (Array.isArray(b.waitsFor) && b.waitsFor.length) await require('./links.service').save(t, { user, task, ids: b.waitsFor });
    const when = others ? {} : await dl.require(t, task, { deadline: b.deadline, tatDays: b.tatDays });
    // the creating manager is a manager of the request
    // item 105 (C12): a Creative Head who adds one task to a manager's project is responsible for that task only, not for the project
    const helps = grant.role_code === 'CREATIVE_HEAD' && await one('SELECT 1 AS ok FROM work_request_managers WHERE work_request_id = ? AND released_at IS NULL LIMIT 1', [wr.id], t);
    if (!helps) {
      await exec(`INSERT IGNORE INTO work_request_managers (tenant_id, work_request_id, manager_user_id, division_id, assigned_by)
                  VALUES (?, ?, ?, ?, ?)`, [wr.tenant_id, wr.id, user.id, wr.handling_division_id, user.id], t);
    }

    await wf.record(t, { user, tr, grant, entityType: 'task', entityId: id, entityPublicId: row.public_id, entityLabel: label(task),
      from: null, version: 1, workRequest: wr, task, divisionId: wr.handling_division_id,
      after: { task_no: taskNo, title: row.title, task_type_id: row.task_type_id, complexity: row.complexity, assignee_user_id: b.assigneeUserId || null, ...when } });
    // item 105 (T4): the requester hears in the bell that a task was added (no names)
    await require('./notify.service').tell(t, { user, workRequest: wr, task, to: ['pmt'], eventCode: 'TASK.ADDED', version: 1, title: `New task in your project: ${label(task)}` });
    await wrs.systemSync(t, user, wr.id);
    return { id, publicId: row.public_id, taskNo, status: tr.to_state, rowVersion: 1, revisionNo: 1, deadline: when.deadline || null,
      warnings: await dl.warnings(t, { task, wr, deadline: when.deadline, assigneeId: Number(b.assigneeUserId) || null }) };
  });
}

// item 160: opts.inside(t, { task, wr, result }) runs in the same transaction (server code only, never from a request)
async function transition(user, id, code, body = {}, opts = {}) {
  return tx(async (t) => {
    const task = await lockTask(t, user, id);
    const wr = await one('SELECT * FROM work_requests WHERE id = ? FOR UPDATE', [task.work_request_id], t);
    const reason = body.reason ? String(body.reason).trim() : null;
    let syncRequest = false;

    // artist actions: only the current assignee
    let assignment = null;
    if (ARTIST_ACTIONS.has(code)) {
      assignment = await activeAssignment(t, task.id);
      if (!assignment || Number(assignment.assignee_user_id) !== Number(user.id)) {
        throw E.forbidden('Only the assigned artist can do this', {
          code: 'SECURITY.SCOPE_VIOLATION', resourceType: 'task', resourceId: task.id, details: { transition: code } });
      }
    }

    const currentSubmission = async () => {
      if (!task.current_submission_id) throw E.unprocessable('There is no submission to review');
      return task.current_submission_id;
    };
    const decide = async (stage, decision, changeRequestId, extra = {}) => {
      const submissionId = await currentSubmission();
      // item 105 (C5): a change was asked and cancelled again: the requester decides once more on the same work
      const [{ n }] = stage !== 'pmt' ? [{ n: 0 }] : await select(`SELECT COUNT(*) AS n FROM review_decisions d JOIN change_requests c ON c.id = d.change_request_id
                                        WHERE d.submission_id = ? AND d.stage = 'pmt' AND c.status = 'CANCELLED'`, [submissionId], t);
      return insert('review_decisions', { ...extra,
        tenant_id: task.tenant_id, task_id: task.id, revision_id: task.current_revision_id,
        submission_id: submissionId, work_request_id: wr.id, stage, decision_no: Number(n) + 1, decision, reason,
        reviewer_user_id: user.id, change_request_id: changeRequestId || null, idempotency_key: body.idempotencyKey || null,
      }, t);
    };

    // opens change request + revision R(n+1); used by pmt_request_changes and post_completion_change
    const openChange = async (origin, withDecision) => {
      const wrong = []; const count = countOf(body.quantity, wrong);
      if (wrong.length) throw E.badRequest('The work count must be a whole number, 1 or more', wrong);
      // item 105 (C4): the requester gives no deadline for a change; the manager sets it when the work is given
      // next round = highest round so far + 1 (a taken-back change leaves a cancelled round behind)
      const [{ mx }] = await select('SELECT COALESCE(MAX(revision_no), 0) AS mx FROM task_revisions WHERE task_id = ?', [task.id], t);
      const revNo = Math.max(Number(task.current_revision_no), Number(mx)) + 1;
      const revId = await insert('task_revisions', { tenant_id: task.tenant_id, task_id: task.id, revision_no: revNo,
        origin: 'change_request', deadline: null, opened_by: user.id }, t);
      const changeNo = await seq.next(t, task.tenant_id, 'change_request', 'CR');
      const crId = await insert('change_requests', { tenant_id: task.tenant_id, public_id: crypto.randomUUID(), change_no: changeNo,
        task_id: task.id, work_request_id: wr.id, revision_id: revId, origin, requested_by: user.id, reason,
        description: body.description || null, link: body.link || null, quantity: count || 0,
        notify_team: body.notifyTeam ? 1 : 0, deadline: null, status: 'OPEN' }, t);
      for (const ct of [].concat(body.changeTypeIds || [])) {
        await exec('INSERT IGNORE INTO change_request_types (change_request_id, change_type_id) VALUES (?, ?)', [crId, Number(ct)], t);
      }
      if (withDecision) await decide('pmt', 'changes_requested', crId);
      await exec("UPDATE task_revisions SET status = 'completed', closed_at = UTC_TIMESTAMP(3) WHERE id = ?", [task.current_revision_id], t);
      await releaseActive(t, task.id, user.id, 'revision closed by change request', 'COMPLETED');
      // pmt_request_changes logs REVIEW.PMT_CHANGES_REQUESTED as its transition event, so the
      // change request itself gets its own CHANGE_REQUEST.CREATED row (post_completion_change already uses that code)
      if (withDecision) {
        await audit.logEvent('CHANGE_REQUEST.CREATED', { entityType: 'change_request', entityId: crId, entityLabel: changeNo,
          workRequestId: wr.id, taskId: task.id, divisionId: task.handling_division_id, reason,
          after: { change_no: changeNo, revision_no: revNo, origin } }, t);
      }
      return { patch: { current_revision_no: revNo, current_revision_id: revId, current_submission_id: null, completed_at: null },
        changeRequestId: crId, after: { revision_no: revNo, change_no: changeNo }, result: { changeRequestId: crId, changeNo, revisionNo: revNo } };
    };

    const WORK_STARTED = 'The artist has started this change. It can no longer be cancelled. Please talk to the creative manager.';
    const startedInRound = async () => Boolean(await one(`SELECT 1 AS x FROM status_history h JOIN task_revisions r ON r.id = ?
        WHERE h.entity_type = 'task' AND h.entity_id = ? AND h.transition_code IN ('start','auto_start') AND h.occurred_at >= r.opened_at LIMIT 1`, [task.current_revision_id, task.id], t));

    // item 160: was the work completed when this change was asked? (a manager's change: the status it was raised from)
    const changeFromCompleted = async (cr) => {
      if (cr.origin === 'post_completion') return true;
      if (cr.origin !== 'manager_initiated') return false;
      const h = await one(`SELECT from_status FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'manager_raise_change'
                            ORDER BY id DESC LIMIT 1`, [task.id], t);
      return Boolean(h && h.from_status === 'COMPLETED');
    };
    const openCR = () => one("SELECT * FROM change_requests WHERE task_id = ? AND revision_id = ? AND status IN ('OPEN','ACCEPTED','IN_PROGRESS') FOR UPDATE",
      [task.id, task.current_revision_id], t);

    const assign = async () => {
      const div = await rbac.legacyDivision(wrs.taskScope(wr, task), t, user.id) || task.handling_division_id;
      if (!body.assigneeUserId) throw E.badRequest('assigneeUserId is required');
      // B-20: giving it again to the person who has it would throw their work back to "Assigned"
      if (code === 'reassign') {
        const has = await activeAssignment(t, task.id);
        if (has && Number(has.assignee_user_id) === Number(body.assigneeUserId)) {
          throw E.conflict('This person already has the task. Choose someone else. To move the date, use "Change deadline".', 'NO_CHANGE');
        }
      }
      // item 61: a task given to another team without a type: its manager picks the type with the artist
      const typePatch = {};
      if (!task.task_type_id) {
        if (!Number(body.taskTypeId)) throw E.badRequest('Choose the task type first', ['taskTypeId is required for this task']);
        await checkTaskType(t, task.tenant_id, div, body.taskTypeId);
        typePatch.task_type_id = Number(body.taskTypeId);
      }
      // item 159 (user 2026-12-23): the difficulty is always set by the manager. Round 1: the task's (a task from a sister
      // vertical or an old task without one: chosen now). A change round: its own difficulty, chosen when it is given.
      const cx = String(body.complexity || '').toLowerCase();
      if (body.complexity && !COMPLEXITY.includes(cx)) throw E.badRequest('Please check the form', ['complexity must be low, medium, high or ultra']);
      const changeRound = Number(task.current_revision_no) > 1;
      let crCx = null;
      if (!changeRound) {
        if (!task.complexity && !cx) throw E.badRequest('Choose how difficult it is', ['complexity is required: low, medium, high or ultra']);
        if (!task.complexity) typePatch.complexity = cx;
      } else {
        const cr = await openCR();
        if (cr && (code === 'assign_change' || !cr.complexity) && !cx) throw E.badRequest('Choose how difficult this change is', ['complexity is required: low, medium, high or ultra']);
        if (cr && cx && cx !== cr.complexity) { await exec('UPDATE change_requests SET complexity = ? WHERE id = ?', [cx, cr.id], t); crCx = { from: cr.complexity || null, to: cx }; }
      }
      const to = await checkAssignee(t, task.tenant_id, Number(body.assigneeUserId), wr, { handling_division_id: div });
      const when = await dl.require(t, task, body); // item 105 (C1)
      const rev = await dl.roundOf(t, task);
      const warn = await dl.warnings(t, { task, wr, deadline: when.deadline, assigneeId: to.id, expected: rev.expected_deadline });
      if (rev.expected_deadline && when.deadline && when.deadline > rev.expected_deadline) { // C2: later than the project manager asked
        const pms = (await select(`SELECT manager_user_id AS id FROM work_request_managers WHERE work_request_id = ? AND released_at IS NULL
                                     AND (division_id IS NULL OR division_id = ?)`, [wr.id, wr.handling_division_id], t)).map((x) => Number(x.id));
        await require('./notify.service').toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: pms, eventCode: 'TASK.DEADLINE_CHANGED',
          entityType: 'task', entityId: task.id, version: `${Number(task.row_version) + 1}.x`, workRequest: wr, task, linkPath: `/tasks/${task.public_id}`,
          title: `${task.task_no} will be ready on ${dl.nice(when.deadline)}, later than you asked (${dl.nice(rev.expected_deadline)}).` });
      }
      // who had it last (user 2026-12-08: changes may go to another artist; logs say who did it first)
      const prev = await one(`SELECT a.assignee_user_id AS id, u.name FROM task_assignments a JOIN users u ON u.id = a.assignee_user_id
                               WHERE a.task_id = ? ORDER BY a.id DESC LIMIT 1`, [task.id], t);
      const first = await one(`SELECT a.assignee_user_id AS id, u.name FROM task_assignments a JOIN users u ON u.id = a.assignee_user_id
                                WHERE a.task_id = ? ORDER BY a.id LIMIT 1`, [task.id], t);
      await releaseActive(t, task.id, user.id, reason || code);
      await newAssignment(t, task, task.current_revision_id, Number(body.assigneeUserId), user.id);
      const moved = prev && Number(prev.id) !== Number(body.assigneeUserId);
      if (moved) { // the artist who had it keeps read access and is told where it went
        await require('./notify.service').toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: [Number(prev.id)],
          eventCode: 'TASK.REASSIGNED', entityType: 'task', entityId: task.id, version: Number(task.row_version) + 1, workRequest: wr, task,
          title: `${code === 'assign_change' ? 'Changes' : 'Task'} ${task.task_no} given to ${to.name}.${reason ? ` Reason: ${String(reason).slice(0, 150)}.` : ''} You can still see everything.`,
          linkPath: `/tasks/${task.public_id}` });
      }
      return { patch: typePatch, after: { assignee_user_id: Number(body.assigneeUserId), ...typePatch, ...(crCx ? { change_complexity: crCx.to } : {}), ...when }, result: { deadline: when.deadline || null, warnings: warn },
        metadata: { ...(crCx ? { change_complexity: crCx } : {}), ...(when.previous_deadline ? { old_deadline: when.previous_deadline, new_deadline: when.deadline } : {}), given_to: { id: to.id, name: to.name }, ...(moved ? { taken_from: { id: Number(prev.id), name: prev.name } } : {}),
          ...(first ? { first_by: { id: Number(first.id), name: first.name } } : {}) } };
    };

    const handlers = {
      assign, reassign: assign,
      // item 26 (user 2026-12-08): the project manager gives the task to a manager of another Digilabs division;
      // that manager becomes the task manager and picks one of their own artists
      delegate: async () => {
        const to = await taskManagerTarget(t, user, wr, body);
        if (Number(task.responsible_manager_id) === Number(to.id) && Number(task.handling_division_id) === Number(to.divisionId)) {
          throw E.conflict(`${to.name} already handles this task`, 'NO_CHANGE');
        }
        const fromDiv = await one('SELECT id, name FROM divisions WHERE id = ?', [task.handling_division_id], t);
        // item 105 (C2): the date the project manager wants; the sister vertical's manager sets the real one
        const rev = await dl.roundOf(t, task); const had = dl.current(task, rev);
        const sent = body.expectedDeadline || body.deadline;
        const expected = sent ? await dl.assertDate(task.tenant_id, String(sent), 'expectedDeadline', { working: String(sent) !== String(rev.expected_deadline || had || '') }) : rev.expected_deadline || had; // item 169
        await exec('UPDATE task_revisions SET expected_deadline = ?, deadline = NULL, tat_days = NULL WHERE id = ?', [expected, rev.id], t);
        if (Number(task.current_revision_no) === 1) await exec('UPDATE tasks SET deadline = NULL WHERE id = ?', [task.id], t);
        else await exec('UPDATE change_requests SET deadline = NULL WHERE revision_id = ?', [rev.id], t);
        // item 105 (T4): the artist who had it, and the sister manager it leaves, are told
        const left = await require('./notify.service').recipients('artist', { workRequest: wr, task }, t);
        if (task.responsible_manager_id && Number(task.handling_division_id) !== Number(wr.handling_division_id)) left.push(Number(task.responsible_manager_id));
        await releaseActive(t, task.id, user.id, `given to ${to.name} (${to.division})`);
        await require('./notify.service').toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: [...new Set(left)].filter((x) => x !== Number(to.id)),
          eventCode: 'TASK.REASSIGNED', entityType: 'task', entityId: task.id, version: Number(task.row_version) + 1, workRequest: wr, task,
          title: `Task ${task.task_no} now goes to the ${to.division} team. You do not need to work on it any more.`, linkPath: `/tasks/${task.public_id}` });
        await exec(`INSERT IGNORE INTO work_request_managers (tenant_id, work_request_id, manager_user_id, division_id, assigned_by)
                    VALUES (?, ?, ?, ?, ?)`, [wr.tenant_id, wr.id, to.id, to.divisionId, user.id], t);
        if (task.responsible_manager_id && Number(task.handling_division_id) !== Number(wr.handling_division_id)) {
          await releaseTaskManager(t, wr, task.responsible_manager_id, task.id, user.id, `task ${task.task_no} given to ${to.name}`);
        }
        await require('./notify.service').toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: [to.id],
          eventCode: 'TASK.DELEGATED', entityType: 'task', entityId: task.id, version: Number(task.row_version) + 1, workRequest: wr, task,
          title: `${user.name || 'The project manager'} gave you task ${task.task_no} of ${wr.request_no}.${expected ? ` Expected by ${dl.nice(expected)}.` : ''} Choose a person and a deadline.`,
          linkPath: `/tasks/${task.public_id}` });
        const meta = { delegated_to: { id: to.id, name: to.name, division: to.division }, delegated_by: { id: user.id, name: user.name || null },
          from_division: fromDiv ? fromDiv.name : null, to_division: to.division, expected_deadline: expected || null, ...(had ? { previous_deadline: had } : {}) };
        return { patch: { handling_division_id: to.divisionId, responsible_manager_id: to.id }, after: meta, metadata: meta };
      },
      // the task goes back to the project's own division (task manager or project manager)
      give_back: async () => {
        if (Number(task.handling_division_id) === Number(wr.handling_division_id)) throw E.conflict('This task was not given to another team', 'NOT_DELEGATED');
        const pm = await one(`SELECT m.manager_user_id AS id, u.name FROM work_request_managers m JOIN users u ON u.id = m.manager_user_id
                               WHERE m.work_request_id = ? AND m.released_at IS NULL AND (m.division_id IS NULL OR m.division_id = ?)
                               ORDER BY m.id LIMIT 1`, [wr.id, wr.handling_division_id], t);
        const tm = await one('SELECT id, name FROM users WHERE id = ?', [task.responsible_manager_id], t);
        const fromDiv = await one('SELECT name FROM divisions WHERE id = ?', [task.handling_division_id], t);
        const left = await require('./notify.service').recipients('artist', { workRequest: wr, task }, t);
        await releaseActive(t, task.id, user.id, reason ? `given back: ${reason}` : 'given back to the project team');
        await require('./notify.service').toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: left,
          eventCode: 'TASK.REASSIGNED', entityType: 'task', entityId: task.id, version: Number(task.row_version) + 1, workRequest: wr, task,
          title: `Task ${task.task_no} went back to the project team. You do not need to work on it any more.`, linkPath: `/tasks/${task.public_id}` });
        if (tm) await releaseTaskManager(t, wr, tm.id, task.id, user.id, `task ${task.task_no} given back`);
        await require('./notify.service').toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: [pm && pm.id, tm && tm.id].filter(Boolean),
          eventCode: 'TASK.GIVEN_BACK', entityType: 'task', entityId: task.id, version: Number(task.row_version) + 1, workRequest: wr, task,
          title: `Task ${task.task_no} is back with the project team${reason ? `. Reason: ${reason.slice(0, 150)}` : ''}.`,
          linkPath: `/tasks/${task.public_id}` });
        const meta = { given_back_by: { id: user.id, name: user.name || null }, task_manager: tm ? { id: tm.id, name: tm.name } : null,
          from_division: fromDiv ? fromDiv.name : null, back_to: pm ? { id: pm.id, name: pm.name } : null };
        return { patch: { handling_division_id: wr.handling_division_id, responsible_manager_id: pm ? pm.id : null }, after: meta, metadata: meta };
      },
      assign_change: async () => {
        const out = await assign();
        const cr = await openCR();
        if (cr) await exec("UPDATE change_requests SET status = 'IN_PROGRESS', row_version = row_version + 1 WHERE id = ?", [cr.id], t);
        return { ...out, changeRequestId: cr && cr.id };
      },
      artist_accept: async ({ grant }) => {
        await require('./brief.service').record(t, { user, wr, grant, received: body.briefReceived, side: 'artist' }); // item 144
        // item 29 (legacy TaskModalUserAccept): the artist says when they start: a working day from today up to the deadline
        let patch = {}; let plannedStart = null;
        if (body.startDate !== undefined && body.startDate !== null && body.startDate !== '') {
          const sd = String(body.startDate);
          const today = lead.todayIndia();
          const round = await dl.roundOf(t, task); const limit = dl.current(task, round);
          // a deadline that is over (or on a day off) must not block the work: the next working day is always fine
          const soonest = dl.nextWorkingDay(today, await require('./holiday.service').set(task.tenant_id));
          const last = limit && limit > soonest ? limit : limit ? soonest : null;
          const wd = new Date(`${sd}T00:00:00Z`).getUTCDay();
          if (!dl.isDate(sd)) throw E.badRequest('startDate must be YYYY-MM-DD');
          if (sd < today) throw E.badRequest(`Start date cannot be in the past (today is ${today})`);
          if (last && sd > last) throw E.badRequest(`Start date cannot be after the deadline (${limit})`);
          if (wd === 0 || wd === 6) throw E.badRequest('Start date must be a working day (Monday to Friday)');
          if (await require('./holiday.service').isHoliday(task.tenant_id, sd)) throw E.badRequest(`Start date ${sd} is a company holiday: pick another working day`); // item 88
          // item 68: planned start of THIS round; the task row keeps round 1 only
          await exec('UPDATE task_revisions SET start_date = ? WHERE id = ?', [sd, task.current_revision_id], t);
          patch = Number(task.current_revision_no) === 1 ? { start_date: sd } : {};
          plannedStart = sd;
        }
        await exec("UPDATE task_assignments SET status = 'ACCEPTED', accepted_at = UTC_TIMESTAMP(3) WHERE id = ?", [assignment.id], t);
        return { patch, after: plannedStart ? { start_date: plannedStart } : undefined };
      },
      artist_decline: async () => {
        await exec("UPDATE task_assignments SET status = 'DECLINED', declined_at = UTC_TIMESTAMP(3), decline_reason = ? WHERE id = ?",
          [String(reason).slice(0, 500), assignment.id], t);
        // item 105 (U9): urgent for the manager, with people who could take it
        const rev = await dl.roundOf(t, task); const deadline = dl.current(task, rev);
        const people = (await assigneeRows(user, { div: task.handling_division_id, taskId: task.id, deadline }, t)).filter((x) => x.suggested).slice(0, 3);
        const title = `URGENT: ${user.name || 'The artist'} said no to ${label(task)}. Give it to someone else.`.slice(0, 255);
        const text = [`Reason: ${reason}`, deadline ? `Deadline: ${dl.nice(deadline)}` : null,
            people.length ? `You can ask: ${people.map((x) => `${x.name} (${x.open_tasks} open)`).join(', ')}` : null].filter(Boolean).join('\n');
        const { heads, recipients, toUsers } = require('./notify.service'); // item 105 (T2): the Creative Head hears about it too
        const told = new Set(await recipients('manager', { workRequest: wr, task }, t));
        await toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: (await heads(task.tenant_id, t)).filter((u) => !told.has(u)), eventCode: 'TASK.DECLINED',
          entityType: 'task', entityId: task.id, version: `head${task.row_version + 1}`, workRequest: wr, task, title, body: text, linkPath: `/tasks/${task.id}` });
        return { title, body: text };
      },
      start: async () => { await require('./links.service').assertFree(t, task); return roundStarted(t, task); }, // item 73
      submit: async () => {
        // item 105 (U12): a file or a link is needed. Files are uploaded BEFORE (purpose "submission"), so a failed upload can never leave an empty submission.
        const link = String(body.link || '').trim();
        if (link) {
          let ok = false; try { ok = ['http:', 'https:'].includes(new URL(link).protocol) && /^https?:\/\/[^\s/]+\.[^\s]+$/i.test(link); } catch (_) { ok = false; }
          if (!ok || link.length > 500) throw E.badRequest('The link is not correct. It must start with http:// or https://', ['link must be a web address']);
        }
        const want = [...new Set([].concat(body.fileIds || []).map(String))];
        const ready = want.length ? await select(`SELECT id, public_id, original_name FROM attachments WHERE (id IN (${want.map(() => '?').join(',')}) OR public_id IN (${want.map(() => '?').join(',')}))
             AND task_id = ? AND uploaded_by = ? AND purpose = 'submission' AND submission_id IS NULL AND deleted_at IS NULL AND upload_status = 'UPLOADED' FOR UPDATE`,
        [...want.map((x) => Number(x) || 0), ...want, task.id, user.id], t) : [];
        if (ready.length !== want.length) throw E.badRequest('A file is missing. Please add your files again.', ['fileIds: only your own new files of this task']);
        if (!link && !ready.length) throw E.unprocessable('Add a file or a link. A note alone is not enough.', 'OUTPUT_NEEDED');
        const [{ n }] = await select('SELECT COALESCE(MAX(submission_no), 0) + 1 AS n FROM submissions WHERE revision_id = ?', [task.current_revision_id], t);
        const subId = await insert('submissions', { tenant_id: task.tenant_id, public_id: crypto.randomUUID(), task_id: task.id,
          revision_id: task.current_revision_id, work_request_id: wr.id, submission_no: n,
          version_label: `R${task.current_revision_no}.S${n}`, submitted_by: user.id, comments: body.comment || null,
          link: link || null, idempotency_key: body.idempotencyKey || null }, t);
        if (ready.length) await exec(`UPDATE attachments SET submission_id = ?, revision_id = ? WHERE id IN (${ready.map(() => '?').join(',')})`, [subId, task.current_revision_id, ...ready.map((f) => f.id)], t);
        // item 29: the division's numbers (legacy submit form): quantity -> tasks.quantity, the rest -> submission_metrics
        const metrics = await saveMetrics(t, task, subId, body);
        const qty = body.quantity !== undefined && body.quantity !== '' && body.quantity !== null ? Number(body.quantity) : null;
        const dates = await roundSubmitted(t, task); // item 68: end date = submission day
        return { patch: { current_submission_id: subId, ...dates.patch, ...(qty !== null ? { quantity: qty } : {}) },
          after: { submission: `R${task.current_revision_no}.S${n}`, link: link || null, files: ready.map((f) => f.original_name), ...dates.after, ...(qty !== null ? { quantity: qty } : {}), ...(Object.keys(metrics).length ? { metrics } : {}) },
          result: { submissionId: subId, versionLabel: `R${task.current_revision_no}.S${n}` },
          // item 36: pages of THIS submission (tasks.quantity is overwritten by later versions) -> admin change pages
          ...(qty !== null ? { metadata: { quantity: qty } } : {}) };
      },
      manager_approve: async () => {
        // item 25 (user 2026-12-08): the manager picks what the PMT gets from this submission
        // (files one by one, the link, the artist's note). No choice sent = everything is shared.
        const subId = await currentSubmission();
        const sub = await one(`SELECT s.id, ${linkSql()} AS link, s.comments, s.submitted_by
            FROM submissions s JOIN tasks t ON t.id = s.task_id JOIN task_revisions r ON r.id = s.revision_id WHERE s.id = ?`, [subId], t);
        const subFiles = await select(`SELECT id, original_name FROM attachments WHERE submission_id = ? AND deleted_at IS NULL
                                         AND upload_status = 'UPLOADED'`, [subId], t);
        const sh = body.share && typeof body.share === 'object' ? body.share : null;
        const wantIds = sh ? [].concat(sh.fileIds || []).map(Number) : subFiles.map((f) => Number(f.id));
        const bad = wantIds.filter((x) => !subFiles.some((f) => Number(f.id) === x));
        if (bad.length) throw E.badRequest('share.fileIds: only files of this submission can be shared');
        const link = sh ? Boolean(sh.link) && Boolean(sub.link) : Boolean(sub.link);
        const note = sh ? Boolean(sh.note) && Boolean(sub.comments) : Boolean(sub.comments);
        if (sh && !wantIds.length && !link && !note && (subFiles.length || sub.link || sub.comments)) {
          throw E.badRequest('Choose at least one output for the requester (a file, the link or the note)');
        }
        const on = subFiles.filter((f) => wantIds.includes(Number(f.id)));
        const off = subFiles.filter((f) => !wantIds.includes(Number(f.id)));
        if (on.length) {
          await exec(`UPDATE attachments SET shared_with_pmt = 1, shared_with_pmt_at = UTC_TIMESTAMP(3), shared_by = ?
                       WHERE id IN (${on.map(() => '?').join(',')}) AND shared_with_pmt = 0`, [user.id, ...on.map((f) => f.id)], t);
        }
        if (off.length) {
          await exec(`UPDATE attachments SET shared_with_pmt = 0, shared_with_pmt_at = NULL, shared_by = NULL
                       WHERE id IN (${off.map(() => '?').join(',')})`, off.map((f) => f.id), t);
        }
        const shared = { files: on.map((f) => f.original_name), kept_back: off.map((f) => f.original_name), link, note };
        const fixed = await correctNumbers(t, { user, task, wr, subId, sentBy: sub.submitted_by, corrections: body.corrections, why: body.correctionReason }); // item 105 (U22)
        const decisionId = await decide('manager', 'approved', null, { share_link: link ? 1 : 0, share_note: note ? 1 : 0 });
        // item 49: "Raw file available" tick -> the requester is asked if they want it (side request)
        const raw = body.rawAvailable === true ? await require('./rawFile.service').offer(t, { user, task, wr }) : null;
        if (Number(task.handling_division_id) !== Number(wr.handling_division_id)) { // item 105 (T4): work of a sister vertical: the other manager is told (bell only)
          const notify = require('./notify.service');
          await notify.toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: (await notify.recipients('manager', { workRequest: wr, task }, t)).filter((x) => Number(x) !== Number(wr.requester_user_id)),
            eventCode: 'REVIEW.MANAGER_APPROVED', entityType: 'task', entityId: task.id, version: Number(task.row_version) + 1, workRequest: wr, task, payload: { email: 'bell' },
            title: `${user.name || 'The other manager'} approved ${task.task_no}. It is with the requester now.`, linkPath: `/tasks/${task.public_id}` });
        }
        const self = Number(sub.submitted_by) === Number(user.id); // item 105 (C15): allowed, but visible for the admin
        // item 156: a task marked "Internal" in Edit task but sent to the requester after all is normal work again
        return { patch: { ...(fixed.quantity !== undefined ? { quantity: fixed.quantity } : {}), ...(Number(task.is_internal) ? { is_internal: 0 } : {}) },
          result: { decisionId, shared, corrected: fixed.list, ...(raw ? { rawFile: raw.status } : {}) }, after: { shared_with_pmt: shared, ...(raw ? { raw_file: raw.status } : {}) },
          metadata: { ...(fixed.quantity !== undefined ? { quantity: fixed.quantity } : {}), ...(fixed.list.length ? { corrected: fixed.list } : {}), shared_with_pmt: shared, ...(self ? { self_approved: true } : {}), ...(raw ? { raw_file_offered: true } : {}) } };
      },
      manager_reject: async () => ({ result: { decisionId: await decide('manager', 'rejected') } }),
      // item 151 (user 2026-12-22): internal work (for example the backend of a website): the manager approves and the task is
      // completed. Nothing goes to the requester: no review, no feedback, no QC questions, no message. Only for work that never
      // went to the requester (a change asked by the requester always goes back to them).
      manager_complete: async () => {
        if (await sentToRequester(task.id, t)) throw E.unprocessable('This task already went to the requester. Use "Check and approve" to send it to them.', 'NOT_INTERNAL');
        const decisionId = await decide('manager', 'approved', null, { share_link: 0, share_note: 0 }); // nothing is shared with the requester
        await exec("UPDATE task_revisions SET status = 'completed', closed_at = UTC_TIMESTAMP(3) WHERE id = ?", [task.current_revision_id], t);
        await exec("UPDATE task_assignments SET status = 'COMPLETED' WHERE task_id = ? AND status IN ('PENDING','ACCEPTED')", [task.id], t);
        syncRequest = true;
        const self = await one('SELECT submitted_by FROM submissions WHERE id = ?', [task.current_submission_id], t);
        // item 154 (user 2026-12-22): the requester sees the task, so they are told it is done inside the team (bell, no files)
        await require('./notify.service').tell(t, { user, workRequest: wr, task: { ...task, is_internal: 1 }, to: ['pmt'], eventCode: 'REVIEW.APPROVED_INTERNAL', version: `i${Number(task.row_version) + 1}`,
          title: `Done internally: ${label(task)}. Nothing for you to check.`, linkPath: `/tasks/${task.public_id}` });
        return { patch: { is_internal: 1, completed_at: new Date() }, result: { decisionId, internal: true }, after: { internal: true },
          metadata: { internal: true, ...(self && Number(self.submitted_by) === Number(user.id) ? { self_approved: true } : {}) } };
      },
      // item 151: an internal task the requester should see after all: their normal review starts (with every output of the last version)
      send_to_requester: async () => {
        if (!Number(task.is_internal)) throw E.unprocessable('This task is not internal work', 'NOT_INTERNAL');
        if (['CANCELLED', 'ON_HOLD'].includes(wr.status)) throw E.unprocessable('The project is not open', 'PROJECT_CLOSED');
        const subId = await currentSubmission();
        await exec(`UPDATE attachments SET shared_with_pmt = 1, shared_with_pmt_at = UTC_TIMESTAMP(3), shared_by = ?
                     WHERE submission_id = ? AND deleted_at IS NULL AND upload_status = 'UPLOADED' AND shared_with_pmt = 0`, [user.id, subId], t);
        await exec("UPDATE task_revisions SET status = 'open', closed_at = NULL WHERE id = ?", [task.current_revision_id], t);
        task.is_internal = 0; // the step's message goes to the requester now
        syncRequest = true;
        // item 164: the project / its change are no longer "Closed in old D-Map" once something goes to the requester
        await exec('UPDATE change_requests SET legacy_closed = 0 WHERE revision_id = ? AND legacy_closed = 1', [task.current_revision_id], t);
        await exec('UPDATE work_requests SET legacy_closed = 0 WHERE id = ? AND legacy_closed = 1', [wr.id], t);
        return { patch: { is_internal: 0, legacy_closed: 0, completed_at: null }, after: { internal: false }, metadata: { internal: false, ...(Number(task.legacy_closed) ? { was_closed_in_old_dmap: true } : {}), ...(Number(wr.legacy_closed) ? { project_was_closed_in_old_dmap: true } : {}) } };
      },
      pmt_approve: async () => {
        const decisionId = await decide('pmt', 'approved');
        await exec("UPDATE task_revisions SET status = 'completed', closed_at = UTC_TIMESTAMP(3) WHERE id = ?", [task.current_revision_id], t);
        await exec("UPDATE task_assignments SET status = 'COMPLETED' WHERE task_id = ? AND status IN ('PENDING','ACCEPTED')", [task.id], t);
        const cr = await openCR();
        if (cr) await exec("UPDATE change_requests SET status = 'RESOLVED', resolved_at = UTC_TIMESTAMP(3), row_version = row_version + 1 WHERE id = ?", [cr.id], t);
        syncRequest = true;
        await require('./feedback.service').askOutput(t, { task, wr, changeRequestId: cr && cr.id }); // item 145: how happy with this output
        const qcAsked = await require('./qc.service').ask(t, { user, task, wr }); // item 47: QC questions to CM + CU (first approval only)
        return { patch: { completed_at: new Date() }, changeRequestId: cr && cr.id, result: { decisionId }, ...(qcAsked.length ? { metadata: { qc_asked: qcAsked.length } } : {}) };
      },
      pmt_request_changes: async () => openChange('pmt_review', true),
      post_completion_change: async () => { syncRequest = true; return openChange('post_completion', false); },
      accept_change: async () => {
        const cr = await openCR();
        if (!cr) throw E.unprocessable('No open change request on this task');
        await exec("UPDATE change_requests SET status = 'ACCEPTED', accepted_by = ?, accepted_at = UTC_TIMESTAMP(3), row_version = row_version + 1 WHERE id = ?",
          [user.id, cr.id], t);
        // the person and the deadline follow in the same step (below); the requester hears the new delivery date
        const d = body.deadline && dl.isDate(body.deadline) ? body.deadline : null;
        return { changeRequestId: cr.id, title: `Change accepted${d ? `, ready on ${dl.nice(d)}` : ''}: ${label(task)}`.slice(0, 255) };
      },
      hold: async () => ({ patch: { status_before_hold: task.status } }),
      resume: async () => {
        if (wr.status === 'ON_HOLD') throw E.unprocessable('The project is on hold: resume the project first', 'PROJECT_ON_HOLD');
        if (task.status_before_hold === 'COMPLETED') syncRequest = true;
        return { patch: { status_before_hold: null } };
      },
      // item 105 (C6): the requester puts a delivered task on hold and resumes it (their own hold only)
      pmt_hold: async () => { syncRequest = true; return { patch: { status_before_hold: task.status } }; },
      pmt_resume: async () => {
        if (wr.status === 'ON_HOLD') throw E.unprocessable('The project is on hold: the manager has to resume it first', 'PROJECT_ON_HOLD');
        const last = await one("SELECT transition_code FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code IN ('hold','pmt_hold') ORDER BY id DESC LIMIT 1", [task.id], t);
        if (!last || last.transition_code !== 'pmt_hold') throw E.unprocessable('The creative team put this task on hold. Only they can start it again.', 'NOT_YOUR_HOLD');
        syncRequest = true;
        return { patch: { status_before_hold: null } };
      },
      keep_hold: async () => ({ metadata: await wrs.keepHold(t, 'task', task) }), // item 45
      cancel: async () => {
        await releaseActive(t, task.id, user.id, reason);
        await exec("UPDATE task_revisions SET status = 'cancelled', closed_at = UTC_TIMESTAMP(3) WHERE id = ? AND status = 'open'", [task.current_revision_id], t);
        // a cancelled task also closes its open change (user 2026-12-08: changes can be cancelled, reason kept)
        const cr = await openCR();
        if (cr) await exec("UPDATE change_requests SET status = 'CANCELLED', cancelled_at = UTC_TIMESTAMP(3), cancel_reason = ?, row_version = row_version + 1 WHERE id = ?", [reason, cr.id], t);
        syncRequest = true;
        return { patch: { cancelled_at: new Date(), cancel_reason: reason }, changeRequestId: cr && cr.id };
      },
      // item 105 (C5): the requester (or manager) cancels a change until the artist starts it. The task goes back to where
      // it was: completed (change asked after completion) or the requester's review (change asked in the review).
      withdraw_change: async () => undoChange(false),
      // item 160: the requester said a change raised by the manager is not genuine and the manager stops it, also after the start
      stop_change: async () => undoChange(true),
      // item 160 (user 2026-12-23): the manager raises a change on work that went to the requester (waiting for their check or
      // completed). The version they saw closes like today and the next version opens. Work may start at once; the requester
      // confirms that the change is genuine (window on every page). Internal work that never went to them needs no check.
      manager_raise_change: async () => {
        if (await rbac.hidesArtists(user)) throw E.forbidden('Only the creative manager can raise this change');
        const askRequester = task.status === 'PMT_REVIEW' || await sentToRequester(task.id, t);
        if (task.status === 'COMPLETED') syncRequest = true;
        const r = await openChange('manager_initiated', false);
        if (askRequester) await exec("UPDATE change_requests SET requester_check = 'waiting' WHERE id = ?", [r.changeRequestId], t);
        return { ...r, after: { ...r.after, requester_check: askRequester ? 'waiting' : null },
          metadata: { change_request_id: r.changeRequestId, raised_from: task.status, requester_check: askRequester ? 'waiting' : null },
          result: { ...r.result, requesterCheck: askRequester ? 'waiting' : null } };
      },
    };
    // item 105 (C5) + item 160: undo the open change; the task goes back to how it was before it
    async function undoChange(stop) {
      const cr = await openCR();
      if (!cr) throw E.unprocessable('There is no open change to cancel', 'NOT_WITHDRAWABLE');
      if (stop && cr.requester_check !== 'not_genuine') throw E.unprocessable('Only a change the requester said is not genuine can be stopped after the work started', 'NOT_DISPUTED');
      if (!stop && await startedInRound()) throw E.unprocessable(WORK_STARTED, 'WORK_STARTED');
      const back = !(await changeFromCompleted(cr)); // true = back to the review
      const prev = await one(`SELECT id, revision_no, closed_at FROM task_revisions WHERE task_id = ? AND revision_no < ? AND status = 'completed'
                               ORDER BY revision_no DESC LIMIT 1`, [task.id, task.current_revision_no], t);
      const sub = prev ? await one('SELECT id FROM submissions WHERE revision_id = ? ORDER BY submission_no DESC LIMIT 1', [prev.id], t) : null;
      if (back && !sub) throw E.unprocessable('The work before this change is not in D-Map. Ask the manager to cancel the task instead.', 'NOT_WITHDRAWABLE');
      const notify = require('./notify.service');
      const told = { tenantId: task.tenant_id, actorId: user.id, eventCode: 'CHANGE_REQUEST.CANCELLED', entityType: 'task', entityId: task.id,
        version: Number(task.row_version) + 1, workRequest: wr, task, linkPath: `/tasks/${task.public_id}`, title: `Change ${cr.change_no} is cancelled. Please stop: ${label(task)}`.slice(0, 255) };
      await notify.toUsers(t, { ...told, userIds: await notify.recipients('artist', { workRequest: wr, task }, t) });
      await notify.toUsers(t, { ...told, title: `Change ${cr.change_no} is cancelled: ${label(task)}`.slice(0, 255), userIds: await notify.recipients('pmt', { workRequest: wr, task }, t) });
      await releaseActive(t, task.id, user.id, `change cancelled: ${reason}`);
      await exec("UPDATE change_requests SET status = 'CANCELLED', cancelled_at = UTC_TIMESTAMP(3), cancel_reason = ?, row_version = row_version + 1 WHERE id = ?", [reason, cr.id], t);
      await exec("UPDATE task_revisions SET status = 'cancelled', closed_at = UTC_TIMESTAMP(3) WHERE id = ?", [task.current_revision_id], t);
      let completed = null;
      if (back) {
        await exec("UPDATE task_revisions SET status = 'open', closed_at = NULL WHERE id = ?", [prev.id], t);
        await exec("UPDATE task_assignments SET status = 'ACCEPTED' WHERE revision_id = ? AND status = 'COMPLETED' ORDER BY id DESC LIMIT 1", [prev.id], t);
      } else { // the real completion day stays (not today)
        const ok = prev ? await one("SELECT MAX(decided_at) AS at FROM review_decisions WHERE revision_id = ? AND stage = 'pmt' AND decision = 'approved'", [prev.id], t) : null;
        completed = (ok && ok.at) || (prev && prev.closed_at) || null;
        if (ok && ok.at) await exec('UPDATE task_revisions SET closed_at = ? WHERE id = ?', [ok.at, prev.id], t);
      }
      syncRequest = true;
      return { patch: { completed_at: back ? null : completed || new Date(), current_submission_id: sub ? sub.id : null,
        ...(prev ? { current_revision_no: prev.revision_no, current_revision_id: prev.id } : {}) },
      changeRequestId: cr.id, after: { change_no: cr.change_no, withdrawn: true, ...(stop ? { stopped_after_start: true } : {}) }, result: { changeNo: cr.change_no } };
    }
    if (!handlers[code]) throw E.unprocessable(`Unknown action "${code}"`, 'INVALID_TRANSITION');

    // item 73: was this task already "done" for the tasks that wait for it? (approval / cancel may free them)
    const links = require('./links.service');
    const freesOthers = ['manager_approve', 'manager_complete', 'cancel'].includes(code) && !(await links.isDone(task.id, t));
    let backTo = null;
    if (code === 'withdraw_change') {
      if (['IN_PROGRESS', 'MANAGER_REVIEW', 'MANAGER_REWORK'].includes(task.status) && Number(task.current_revision_no) > 1) throw E.unprocessable(WORK_STARTED, 'WORK_STARTED');
      const cr = await openCR(); backTo = cr && !(await changeFromCompleted(cr)) ? 'PMT_REVIEW' : 'COMPLETED';
    }
    if (code === 'stop_change') { const cr = await openCR(); backTo = cr && !(await changeFromCompleted(cr)) ? 'PMT_REVIEW' : 'COMPLETED'; }
    if (code === 'accept_change' && !Number(body.assigneeUserId)) throw E.badRequest('Choose who does the change and the deadline', ['assigneeUserId is required', 'deadline is required']);
    if (code === 'accept_change' && !COMPLEXITY.includes(String(body.complexity || '').toLowerCase())) throw E.badRequest('Choose how difficult this change is', ['complexity is required: low, medium, high or ultra']); // item 159
    const step = (c, rowVersion) => wf.apply(t, { user, entityType: 'task', row: task, code: c, rowVersion, reason,
      to: ['resume', 'pmt_resume'].includes(c) ? (row) => row.status_before_hold : backTo || undefined,
      scopeRecord: c === 'delegate' ? wrs.scopeOf(wr) : wrs.taskScope(wr, task, !TASK_SIDE_ONLY.has(c)),
      workRequest: wr, entityLabel: label(task), divisionId: task.handling_division_id,
      handler: handlers[c] });
    let result = await step(code, body.rowVersion);
    if (code === 'accept_change') { // item 105 (U1): accept + person + deadline are one step for the manager (two lines in the log)
      Object.assign(task, { status: result.to, row_version: result.rowVersion });
      const given = await step('assign_change', result.rowVersion);
      result = { ...given, from: result.from, transition: code };
    }
    if (syncRequest) await wrs.systemSync(t, user, wr.id);
    if (opts.inside) await opts.inside(t, { task, wr, result });
    if (freesOthers && await links.isDone(task.id, t)) {
      const freed = await links.afterDone(t, { user, task });
      if (freed.length && result && typeof result === 'object') result.unblocked = freed;
    }
    return result;
  });
}

// Default order (D-031 / D-032): my pins, then waiting for me, then open, then latest activity.
// ?sort=newest = plain newest first. Filters: status, workRequestId, mine (assigned to me), turn=mine, pinned=true.
const IS_CHANGE = '(t.current_revision_no > 1)';
const SHOW_TASK = { tasks_running: 1, changes_running: 1, in_review: 1, due_today: 1, due_week: 1, overdue: 1 }; // item 209
async function list(user, q = {}) {
  let f = await rbac.scopeFilter(user, 'task.view', 'wr', { artistTaskAlias: 't', taskAlias: 't' });
  // item 208: an artist on a teammate's page (My Team -> member, personId) gets all the teammate's tasks; can_open = may open
  let openF = null;
  if (Number(q.personId) && await require('./team.service').artistTeammate(user, q.personId)) {
    openF = f;
    f = { sql: `(${f.sql} OR EXISTS (SELECT 1 FROM task_assignments tpa WHERE tpa.task_id = t.id AND tpa.assignee_user_id = ?))`, params: [...f.params, Number(q.personId)] };
  }
  const turn = await myTurn.task(user, 't', 'wr');
  const pinSql = "EXISTS (SELECT 1 FROM user_pins up WHERE up.user_id = ? AND up.entity_type = 'task' AND up.entity_id = t.id)";
  const where = ['t.tenant_id = ?', 't.deleted_at IS NULL', f.sql];
  const params = [user.tenantId, ...f.params];
  if (q.status) { where.push('t.status = ?'); params.push(String(q.status)); }
  // item 107: the 9 statuses (comma list) and the second status
  const ph = phase.keysOf(q.phase); if (ph.length) { where.push(`${phase.taskPhaseSql('t')} IN (${ph.map(() => '?').join(',')})`); params.push(...ph); }
  if (q.overdue === 'true') where.push(phase.taskOverdueSql('t', dl.ROUND_SQL('t')));
  if (['pmt', 'manager', 'artist', 'none'].includes(q.waiting)) { where.push("(SELECT ws2.waiting_on FROM workflow_states ws2 WHERE ws2.entity_type = 'task' AND ws2.code = t.status) = ?"); params.push(q.waiting); }
  if (q.workRequestId) { where.push('t.work_request_id = ?'); params.push(Number(q.workRequestId)); }
  if (q.mine === 'true') {
    where.push("t.id IN (SELECT task_id FROM task_assignments WHERE assignee_user_id = ? AND status IN ('PENDING','ACCEPTED'))");
    params.push(user.id);
  }
  if (q.owner === 'me') { where.push('wr.requester_user_id = ?'); params.push(user.id); } // item 144: work of a requester's own projects
  if (q.turn === 'mine') { where.push(`${turn.sql} = 1`); params.push(...turn.params); }
  if (q.pinned === 'true') { where.push(pinSql); params.push(user.id); }
  // item 119 (D1): tasks I put on hold myself (Home "On hold" box: find them and start them again)
  if (q.held === 'mine') {
    where.push(`t.status = 'ON_HOLD' AND (SELECT hb.actor_user_id FROM status_history hb WHERE hb.entity_type = 'task' AND hb.entity_id = t.id
      AND hb.transition_code IN ('hold','pmt_hold') ORDER BY hb.id DESC LIMIT 1) = ?`);
    params.push(user.id);
  }
  if (q.managerId) { where.push('t.responsible_manager_id = ?'); params.push(Number(q.managerId)); } // item 119 (D3)
  // item 120 (My work): Open = given to me now; Done = I finished it (last 90 days; a search looks further back)
  if (q.assigned === 'open') { where.push("t.id IN (SELECT task_id FROM task_assignments WHERE assignee_user_id = ? AND status IN ('PENDING','ACCEPTED'))"); params.push(user.id); }
  if (q.assigned === 'done') {
    where.push(`NOT EXISTS (SELECT 1 FROM task_assignments oa WHERE oa.task_id = t.id AND oa.assignee_user_id = ? AND oa.status IN ('PENDING','ACCEPTED'))
      AND EXISTS (SELECT 1 FROM task_assignments da JOIN task_revisions dr ON dr.id = da.revision_id WHERE da.task_id = t.id AND da.assignee_user_id = ?
        AND da.status = 'COMPLETED'${q.q ? '' : ' AND COALESCE(dr.closed_at, t.updated_at) >= UTC_TIMESTAMP() - INTERVAL 90 DAY'})`);
    params.push(user.id, user.id);
  }
  // item 120: search by task, task number, project number or project name
  // item 204 (user 2026-12-29 point 14): + the requester's (PMT) name
  if (q.q) { const like = `%${String(q.q).slice(0, 100).replace(/[%_\\]/g, (c) => `\\${c}`)}%`; where.push('(t.title LIKE ? OR t.task_no LIKE ? OR wr.request_no LIKE ? OR wr.title LIKE ? OR EXISTS (SELECT 1 FROM users sru WHERE sru.id = wr.requester_user_id AND sru.name LIKE ?))'); params.push(like, like, like, like, like); }
  // item 206 (My Team -> a member): tasks / changes of one person: they work / worked on it, or it is of a project they asked for
  if (Number(q.personId)) { where.push('(wr.requester_user_id = ? OR EXISTS (SELECT 1 FROM task_assignments fpa WHERE fpa.task_id = t.id AND fpa.assignee_user_id = ?))'); params.push(Number(q.personId), Number(q.personId)); }
  // item 209 (user 2026-12-29): a number of My Team clicked: the same rule as that number (team.service workload): the person has
  // the task now (pending / accepted assignment) + tasks_running | changes_running | in_review | due_today | due_week | overdue
  if (Number(q.personId) && SHOW_TASK[q.show]) {
    const R = dl.ROUND_SQL('t'); const TODAY = 'DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE)';
    where.push(`EXISTS (SELECT 1 FROM task_assignments sna WHERE sna.task_id = t.id AND sna.assignee_user_id = ? AND sna.status IN ('PENDING','ACCEPTED'))`);
    params.push(Number(q.personId));
    where.push({ tasks_running: "t.status NOT IN ('COMPLETED','CANCELLED') AND t.current_revision_no <= 1",
      changes_running: "t.status NOT IN ('COMPLETED','CANCELLED') AND t.current_revision_no > 1",
      in_review: "t.status IN ('MANAGER_REVIEW','PMT_REVIEW')",
      due_today: `t.status NOT IN ('COMPLETED','CANCELLED') AND ${R} = ${TODAY}`,
      due_week: `t.status NOT IN ('COMPLETED','CANCELLED') AND ${R} > ${TODAY} AND ${R} <= ${TODAY} + INTERVAL 7 DAY`,
      overdue: `t.status NOT IN ('COMPLETED','CANCELLED') AND ${R} IS NOT NULL AND ${R} < ${TODAY}` }[q.show]);
  }
  // item 204 (point 13): tasks / changes a creative user works / worked on
  if (Number(q.memberId)) { where.push('EXISTS (SELECT 1 FROM task_assignments fma WHERE fma.task_id = t.id AND fma.assignee_user_id = ?)'); params.push(Number(q.memberId)); }
  if (q.divisionId) { where.push('t.handling_division_id = ?'); params.push(Number(q.divisionId)); } // item 119 (D3)
  if (q.declined === 'true') { // item 105 (U9): the last person said no and nobody has it now
    where.push("t.status = 'UNASSIGNED' AND (SELECT da.status FROM task_assignments da WHERE da.task_id = t.id ORDER BY da.id DESC LIMIT 1) = 'DECLINED'");
  }
  // Tasks vs Changes (user 2026-12-08): a task in its first round is a "task" (new work); once changes were asked
  // (revision 2+, incl. changes after completion) it is a "change". Counts per kind come with every list (same filters).
  const baseWhere = [...where]; const baseParams = [...params];
  if (q.kind === 'change') where.push(`${IS_CHANGE} = 1`);
  else if (q.kind === 'task') where.push(`${IS_CHANGE} = 0`);
  const limit = Math.min(Number(q.limit) || 50, 200);
  const offset = Math.max(Number(q.offset) || 0, 0);
  const order = q.sort === 'newest' ? 't.id DESC'
    : "pinned DESC, my_turn DESC, t.status NOT IN ('COMPLETED','CANCELLED') DESC, t.updated_at DESC, t.id DESC";
  const rows = await select(
    `SELECT t.id, t.public_id, t.task_no, t.title, t.status, t.current_revision_no, ${dl.ROUND_SQL('t')} AS deadline, t.row_version, t.complexity,
            t.responsible_manager_id, t.current_revision_id, ${dl.LAST_SQL('t')} AS last_deadline, t.is_internal, -- item 119 (A9, C); item 151
            t.work_request_id, wr.request_no, wr.title AS request_title, t.updated_at, ws.label AS status_label, ws.waiting_on,
            ta.assignee_user_id, au.name AS assignee_name, (SELECT GROUP_CONCAT(DISTINCT xu.name ORDER BY xu.name SEPARATOR ', ') FROM task_assignments xn
              JOIN users xu ON xu.id = xn.assignee_user_id WHERE xn.task_id = t.id AND xn.status IN ('PENDING','ACCEPTED')) AS assignee_names, ${pinSql} AS pinned, ${turn.sql} AS my_turn, ${openF ? `(${openF.sql})` : '1'} AS can_open, ${IS_CHANGE} AS is_change,
            ${phase.taskPhaseSql('t')} AS phase, ${phase.taskOverdueSql('t', dl.ROUND_SQL('t'))} AS overdue,
            (SELECT c.public_id FROM change_requests c WHERE c.revision_id = t.current_revision_id AND c.deleted_at IS NULL LIMIT 1) AS change_public_id, -- item 96
            IF(t.status = 'UNASSIGNED', (SELECT IF(da.status = 'DECLINED', JSON_OBJECT('name', du.name, 'reason', da.decline_reason, 'at', da.declined_at), NULL)
               FROM task_assignments da JOIN users du ON du.id = da.assignee_user_id WHERE da.task_id = t.id ORDER BY da.id DESC LIMIT 1), NULL) AS declined -- item 105 (U9)
       FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id
       LEFT JOIN workflow_states ws ON ws.entity_type = 'task' AND ws.code = t.status
       -- item 211 (user 2026-12-29 TSK-LEG-4029 twice): old D-Map tasks can have several people at once; one row per task (the latest
       -- active assignment), every active name in assignee_names
       LEFT JOIN task_assignments ta ON ta.id = (SELECT MAX(xa.id) FROM task_assignments xa WHERE xa.task_id = t.id AND xa.status IN ('PENDING','ACCEPTED'))
       LEFT JOIN users au ON au.id = ta.assignee_user_id
      WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, [user.id, ...turn.params, ...(openF ? openF.params : []), ...params, limit, offset]);
  const [{ n }] = await select(`SELECT COUNT(*) AS n FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id WHERE ${where.join(' AND ')}`, params);
  const [c] = await select(`SELECT COALESCE(SUM(${IS_CHANGE} = 0), 0) AS task, COALESCE(SUM(${IS_CHANGE} = 1), 0) AS change_,
          COALESCE(SUM(${IS_CHANGE} = 0 AND ${turn.sql} = 1), 0) AS task_turn, COALESCE(SUM(${IS_CHANGE} = 1 AND ${turn.sql} = 1), 0) AS change_turn
     FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id WHERE ${baseWhere.join(' AND ')}`, [...turn.params, ...turn.params, ...baseParams]);
  const hide = await rbac.hidesArtists(user);
  const mgrs = hide ? await rbac.managersAmong(rows.map((r) => r.assignee_user_id)) : null; // item 105 (C16)
  const items = rows.map((r) => ({ ...r, pinned: Boolean(Number(r.pinned)), my_turn: Boolean(Number(r.my_turn)),
    overdue: Boolean(Number(r.overdue)), phase_label: phase.LABEL[r.phase], days_overdue: Number(r.overdue) ? phase.daysOver(r.deadline) : 0,
    kind: Number(r.is_change) ? 'change' : 'task', is_change: undefined, can_open: Boolean(Number(r.can_open)), // item 208
    assignee_name: r.assignee_names || r.assignee_name, assignee_names: undefined, // item 211: every person who has it now
    declined: hide || !r.declined ? null : typeof r.declined === 'string' ? JSON.parse(r.declined) : r.declined,
    ...(hide ? { assignee_user_id: null, assignee_name: !r.assignee_user_id ? null : mgrs.has(Number(r.assignee_user_id)) ? r.assignee_name : rbac.CREATIVE_TEAM } : {}) }));
  // item 119 (A9, A10): who has it now, by name and role ("With: ...")
  const withMap = await require('./holder.service').forTasks(rows, { pmtView: hide });
  for (const x of items) {
    const w = withMap.get(Number(x.id));
    Object.assign(x, { with: w ? w.text : null, with_on_hold: Boolean(w && w.on_hold), with_me: Boolean(w && Number(w.user_id) === Number(user.id)),
      responsible_manager_id: undefined, current_revision_id: undefined, last_deadline: x.deadline ? null : x.last_deadline || null });
  }
  return { items, total: Number(n), limit, offset,
    kinds: { task: Number(c.task), change: Number(c.change_), taskTurn: Number(c.task_turn), changeTurn: Number(c.change_turn) } };
}

// item 151: the task went to the requester before (a manager approval to them, a requester decision or a change they asked)
async function sentToRequester(taskId, t) {
  // item 164 (user 2026-12-23): in old D-Map data a manager approval did not mean "shared"; only the migrated share row
  // (old intimate_client / shared_with_client_at) counts there
  const r = await one(`SELECT (EXISTS (SELECT 1 FROM status_history h WHERE h.entity_type = 'task' AND h.entity_id = ? AND h.transition_code IN ('manager_approve','send_to_requester')
                                  AND (h.source = 'app' OR JSON_UNQUOTE(JSON_EXTRACT(h.metadata, '$.legacy_field')) = 'shared_with_client_at'))
            OR EXISTS (SELECT 1 FROM review_decisions d WHERE d.task_id = ? AND d.stage = 'pmt')
            OR EXISTS (SELECT 1 FROM change_requests c WHERE c.task_id = ? AND c.deleted_at IS NULL)) AS sent`, [taskId, taskId, taskId], t);
  return Boolean(r && Number(r.sent));
}

async function get(user, id) {
  const task = await one(`SELECT * FROM tasks WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [id, user.tenantId]);
  if (!task) throw E.notFound('Task');
  const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id]);
  const g = await rbac.authorize(user, 'task.view', wrs.taskScope(wr, task), { resourceType: 'task', resourceId: task.id });
  if (g.role_code === 'ARTIST' && !['tenant', 'platform'].includes(g.scope_type)) {
    const mine = await one('SELECT 1 AS ok FROM task_assignments WHERE task_id = ? AND assignee_user_id = ? LIMIT 1', [task.id, user.id]);
    if (!mine) throw E.forbidden('Not your task', { code: 'SECURITY.SCOPE_VIOLATION', resourceType: 'task', resourceId: task.id });
  }
  const [revisions, submissions, decisions, assignments, history, [names], pinned] = await Promise.all([
    select("SELECT id, revision_no, origin, status, deadline, expected_deadline, first_deadline, deadline_moves, tat_days, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date, opened_at, closed_at FROM task_revisions WHERE task_id = ? ORDER BY revision_no", [task.id]),
    select(`SELECT s.id, s.revision_id, s.submission_no, s.version_label, s.submitted_by, u.name AS submitted_by_name, s.comments, ${linkSql()} AS link, s.submitted_at
              FROM submissions s JOIN tasks t ON t.id = s.task_id JOIN task_revisions r ON r.id = s.revision_id LEFT JOIN users u ON u.id = s.submitted_by WHERE s.task_id = ? ORDER BY s.id`, [task.id]),
    select(`SELECT d.id, d.submission_id, d.stage, d.decision, d.reason, d.reviewer_user_id, u.name AS reviewer_name, d.change_request_id, d.decided_at, d.share_link, d.share_note
              FROM review_decisions d LEFT JOIN users u ON u.id = d.reviewer_user_id WHERE d.task_id = ? ORDER BY d.id`, [task.id]),
    select(`SELECT a.id, a.revision_id, a.assignee_user_id, u.name AS assignee_name, a.status, a.assignment_role, a.assigned_at, a.accepted_at, a.released_at
              FROM task_assignments a LEFT JOIN users u ON u.id = a.assignee_user_id WHERE a.task_id = ? ORDER BY a.id`, [task.id]),
    select(`SELECT sh.from_status, sh.to_status, sh.transition_code, sh.actor_user_id, u.name AS actor_name, sh.actor_role_code, sh.reason, sh.occurred_at, JSON_EXTRACT(sh.metadata, '$.on_behalf_of') AS on_behalf_of,
                   JSON_EXTRACT(sh.metadata, '$.given_to') AS given_to, JSON_EXTRACT(sh.metadata, '$.taken_from') AS taken_from, JSON_EXTRACT(sh.metadata, '$.first_by') AS first_by,
                   JSON_EXTRACT(sh.metadata, '$.delegated_to') AS delegated_to, JSON_EXTRACT(sh.metadata, '$.from_division') AS from_division,
                   JSON_UNQUOTE(JSON_EXTRACT(sh.metadata, '$.quantity')) AS quantity,
                   JSON_EXTRACT(sh.metadata, '$.back_to') AS back_to, JSON_UNQUOTE(JSON_EXTRACT(sh.metadata, '$.planned_start')) AS planned_start,
                   JSON_UNQUOTE(COALESCE(JSON_EXTRACT(sh.metadata, '$.old_deadline'), JSON_EXTRACT(sh.metadata, '$.old_expected_deadline'))) AS old_deadline,
                   JSON_UNQUOTE(COALESCE(JSON_EXTRACT(sh.metadata, '$.new_deadline'), JSON_EXTRACT(sh.metadata, '$.new_expected_deadline'))) AS new_deadline
              FROM status_history sh LEFT JOIN users u ON u.id = sh.actor_user_id WHERE sh.entity_type = 'task' AND sh.entity_id = ? ORDER BY sh.id`, [task.id]),
    select(`SELECT tt.name AS task_type, hd.name AS handling_division, pd.name AS project_division, tm.name AS task_manager_name
              FROM tasks x LEFT JOIN task_types tt ON tt.id = x.task_type_id
              LEFT JOIN divisions hd ON hd.id = x.handling_division_id LEFT JOIN divisions pd ON pd.id = ?
              LEFT JOIN users tm ON tm.id = x.responsible_manager_id WHERE x.id = ?`, [wr.handling_division_id, task.id]),
    one("SELECT 1 AS p FROM user_pins WHERE user_id = ? AND entity_type = 'task' AND entity_id = ?", [user.id, task.id]),
  ]);
  // item 26: which manager side am I on (buttons): project side may give the task to another team,
  // the task's own side assigns the artist (the server checks again on every step)
  const may = async (rec) => { try { await rbac.authorize(user, 'task.assign', rec); return true; } catch (_) { return false; } };
  const [canDelegate, canAssign] = await Promise.all([may(wrs.scopeOf(wr)), may(wrs.taskScope(wr, task, false))]);
  // every change asked on this task (newest first): who asked, when, what, the reference files (orange box on the task page)
  const changes = await select(`SELECT c.id, c.public_id, c.change_no, c.revision_id, r.revision_no, DATE_FORMAT(r.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(r.end_date, '%Y-%m-%d') AS end_date, c.origin, c.status, c.legacy_closed, c.reason, c.description, c.link, c.quantity, c.complexity, /* item 159; item 164 */
          DATE_FORMAT(c.deadline, '%Y-%m-%d') AS deadline, c.requested_by, u.name AS requested_by_name, c.created_at AS requested_at,
          c.accepted_at, c.resolved_at, c.cancelled_at, c.cancel_reason,
          c.requester_check, c.requester_check_at, c.requester_check_note, c.dispute_decision, c.dispute_decided_at, c.dispute_note, /* item 160 */
          (SELECT GROUP_CONCAT(ct.name ORDER BY ct.name SEPARATOR '||') FROM change_request_types x JOIN change_types ct ON ct.id = x.change_type_id
            WHERE x.change_request_id = c.id) AS types
     FROM change_requests c JOIN task_revisions r ON r.id = c.revision_id LEFT JOIN users u ON u.id = c.requested_by
    WHERE c.task_id = ? AND c.deleted_at IS NULL ORDER BY c.id DESC`, [task.id]);
  const files = changes.length ? await select(`SELECT public_id, change_request_id, original_name, mime_type, size_bytes FROM attachments
     WHERE change_request_id IN (${changes.map(() => '?').join(',')}) AND deleted_at IS NULL AND upload_status = 'UPLOADED' ORDER BY id`, changes.map((c) => c.id)) : [];
  for (const c of changes) {
    c.types = c.types ? String(c.types).split('||') : [];
    c.files = files.filter((f) => Number(f.change_request_id) === Number(c.id))
      .map((f) => ({ public_id: f.public_id, original_name: f.original_name, mime_type: f.mime_type, size_bytes: f.size_bytes, downloadPath: `/attachments/${f.public_id}/download` }));
    c.current = Number(c.revision_id) === Number(task.current_revision_id);
  }
  await audit.logSafe('DATA.TASK_VIEWED', { resourceType: 'task', resourceId: task.id, roleCode: g.role_code,
    divisionId: task.handling_division_id, workRequestId: wr.id, taskId: task.id });
  // PMT: no artist names anywhere (user 2026-12-08); managers stay visible
  // item 29: the division's numbers on each submission (creative side; never sent to the PMT)
  const mrows = submissions.length ? await select(`SELECT sm.submission_id, md.code, md.label, md.value_type, sm.value_num FROM submission_metrics sm
      JOIN metric_definitions md ON md.id = sm.metric_id WHERE sm.submission_id IN (${submissions.map(() => '?').join(',')}) ORDER BY md.sort_order`,
  submissions.map((x) => x.id)) : [];
  for (const x of submissions) x.metrics = mrows.filter((r) => Number(r.submission_id) === Number(x.id)).map((r) => ({ code: r.code, label: r.label, value: Number(r.value_num), type: r.value_type }));
  // item 105 (U22): the count typed with each version (kept on its submit step) + what the approver corrected
  const typed = history.filter((x) => x.transition_code === 'submit');
  submissions.forEach((x, i) => { const st = typed[typed.length - submissions.length + i]; x.quantity = st && st.quantity != null ? Number(st.quantity) : null; });
  const corr = submissions.length ? await select(`SELECT c.submission_id, c.field_code, c.field_label, c.old_value, c.new_value, c.reason, c.corrected_at, u.name AS corrected_by_name
      FROM submission_corrections c JOIN users u ON u.id = c.corrected_by WHERE c.task_id = ? ORDER BY c.id`, [task.id]) : [];
  for (const x of submissions) {
    x.corrections = corr.filter((c) => Number(c.submission_id) === Number(x.id)).map((c) => ({ ...c, old_value: c.old_value == null ? null : Number(c.old_value), new_value: Number(c.new_value) }));
    const q = x.corrections.filter((c) => c.field_code === 'quantity').pop();
    if (q) x.quantity = q.new_value;
  }
  let shownSubs = submissions; let shownDecisions = decisions;
  if (await rbac.hidesArtists(user)) {
    // flow rule (user 2026-12-08): the PMT gets the work only after the manager approved and forwarded it;
    // unreviewed or sent-back submissions and the manager's rework notes stay inside the creative team
    const forwarded = new Set(decisions.filter((d) => d.stage === 'manager' && d.decision === 'approved').map((d) => Number(d.submission_id)));
    shownSubs = submissions.filter((x) => forwarded.has(Number(x.id)));
    shownDecisions = decisions.filter((d) => !(d.stage === 'manager' && d.decision === 'rejected'));
    // item 154 (user 2026-12-22): approved as internal: the requester sees the task as "Done internally", without its work
    if (Number(task.is_internal)) { shownSubs = []; shownDecisions = []; }
    for (const x of history) if (['manager_reject', 'change_deadline', 'change_expected_deadline', 'artist_decline', 'reassign'].includes(x.transition_code)) x.reason = null; // internal reasons (C3)
    for (let i = history.length - 1; i >= 0; i -= 1) if (history[i].transition_code === 'task_edited') history.splice(i, 1); // item 153: task edits stay in the creative team
    const mgrs = await rbac.managersAmong([...assignments.map((x) => x.assignee_user_id), ...shownSubs.map((x) => x.submitted_by)]); // item 105 (C16)
    for (const x of shownSubs) { if (!mgrs.has(Number(x.submitted_by))) x.submitted_by_name = rbac.CREATIVE_TEAM; Object.assign(x, { submitted_by: null, metrics: [], corrections: [], quantity: null }); }
    for (const x of history) x.quantity = null;
    for (const x of shownSubs) { // item 25: only what the manager shared (NULL on old rows = shared)
      const d = decisions.find((y) => y.stage === 'manager' && y.decision === 'approved' && Number(y.submission_id) === Number(x.id)) || {};
      if (d.share_link === 0 || d.share_link === '0') x.link = null;
      if (d.share_note === 0 || d.share_note === '0') x.comments = null;
    }
    for (const x of assignments) { if (!mgrs.has(Number(x.assignee_user_id))) x.assignee_name = rbac.CREATIVE_TEAM; x.assignee_user_id = null; }
    for (const x of history) if (x.actor_role_code === 'ARTIST') { x.actor_user_id = null; x.actor_name = rbac.CREATIVE_TEAM; }
    for (const x of history) { x.given_to = null; x.taken_from = null; x.first_by = null; }
  }
  // an artist who worked on it before keeps read access (user 2026-12-08): say who has it now
  const mineRows = assignments.filter((a) => Number(a.assignee_user_id) === Number(user.id));
  const nowWith = assignments.filter((a) => ['PENDING', 'ACCEPTED'].includes(a.status)).pop();
  const myPart = !mineRows.length ? null : mineRows.some((a) => ['PENDING', 'ACCEPTED'].includes(a.status)) ? 'current' : 'former';
  const nowWithName = myPart === 'former' && nowWith ? nowWith.assignee_name : null;
  // user 2026-12-08: a teammate's project not handed over to me = view + comment only
  // item 202: a manager / lead seeing a team member's task in another division = view (and comment) only
  const viewOnly = g.via === 'team_member' || (g.role_code === 'PMT' && !g.cover && Number(wr.requester_user_id) !== Number(user.id)
    && !(await rbac.coveredRequesters(user)).includes(Number(wr.requester_user_id)));
  const hideNames = await rbac.hidesArtists(user);
  const rawFile = await require('./rawFile.service').forTask(task, { creative: !hideNames, hideNames }); // item 49
  const lk = require('./links.service'); // item 73: linked work
  // item 105 (U4): every round has its own dates; task.deadline below = the round it is in now
  const all = { history, submissions: shownSubs, assignments, decisions: shownDecisions };
  for (const r of revisions) {
    r.dates = datesOf(task, revisions, r, all);
    if (hideNames) { // the requester sees the delivery date, not how often it moved or why (C3)
      Object.assign(r, { first_deadline: null, deadline_moves: 0, expected_deadline: null });
      Object.assign(r.dates.planned, { first_deadline: null, deadline_moves: 0, expected_deadline: null });
    }
  }
  const nowRev = revisions.find((r) => Number(r.id) === Number(task.current_revision_id)) || revisions[revisions.length - 1];
  const held = task.status === 'ON_HOLD' ? [...history].reverse().find((x) => ['hold', 'pmt_hold'].includes(x.transition_code)) : null;
  const openChange = changes.find((c) => c.current && ['OPEN', 'ACCEPTED', 'IN_PROGRESS'].includes(c.status));
  const roundStart = nowRev && nowRev.dates.actual.started_at;
  const extra = { deadline: nowRev ? nowRev.dates.planned.deadline : task.deadline, held_by_requester: Boolean(held && held.transition_code === 'pmt_hold'),
    can_cancel_change: Boolean(openChange && !roundStart && ['CHANGES_REQUESTED', 'CHANGE_ACCEPTED', 'ASSIGNED', 'ARTIST_ACCEPTED'].includes(task.status)) };
  const waitsFor = await lk.waitsFor(task.id); const unlocksTasks = await lk.unlocks(task.id);
  // item 112: each change's status (hold / cancel follow the task) + the latest change for the task page
  const roundTask = { ...task, round_start: nowRev ? nowRev.start_date : task.start_date }; // item 119 (A3): Upcoming of a change round
  for (const c of changes) { c.phase = phase.changePhase(c, roundTask); c.phase_label = phase.LABEL[c.phase]; }
  // item 119 (A9, C): who has it now; the last deadline that was set when this round has none (e.g. on hold after a cancelled change)
  const holder = (await require('./holder.service').forTasks([task], { pmtView: hideNames })).get(Number(task.id));
  extra.with = holder ? holder.text : null; extra.with_on_hold = Boolean(holder && holder.on_hold);
  extra.with_me = Boolean(holder && Number(holder.user_id) === Number(user.id));
  if (!extra.deadline) {
    const lastSet = [...revisions].reverse().find((r) => r.deadline);
    extra.last_deadline = lastSet ? String(lastSet.deadline).slice(0, 10) : null;
  }
  const lastCr = changes[0] || null; // newest first
  extra.latest_change = lastCr ? { public_id: lastCr.public_id, change_no: lastCr.change_no, number: Number(lastCr.revision_no) - 1, revision_no: lastCr.revision_no,
    phase: lastCr.phase, phase_label: lastCr.phase_label, current: lastCr.current, cancel_reason: lastCr.cancel_reason || null } : null;
  return { ...task, ...extra, ...names, raw_file: rawFile, waits_for: waitsFor, unlocks: unlocksTasks, waiting: waitsFor.some((l) => !l.done), kind: Number(task.current_revision_no) > 1 ? 'change' : 'task', request_no: wr.request_no, request_title: wr.title, request_id: wr.id, request_public_id: wr.public_id, request_due_date: wr.due_date ? String(wr.due_date).slice(0, 10) : null, request_execution_date: wr.execution_date ? String(wr.execution_date).slice(0, 10) : null,
    brief_receipts: await require('./brief.service').forProject(user, wr, { hideNames }), // item 144
    pinned: Boolean(pinned), view_only: viewOnly, team_view: g.via === 'team_member',
    is_internal: Boolean(Number(task.is_internal)), // item 151
    review_wait: await require('./reviewWait.service').forTask(task), // item 161: days the requester has to answer
    can_complete_internal: task.status === 'MANAGER_REVIEW' && !hideNames && !(await sentToRequester(task.id)),
    // item 153: "Edit task" / "Edit change" (creative managers only)
    // item 156: the internal tick in Edit task: ok = free, send = approved internally (untick sends it to the requester), sent = locked
    internal_switch: hideNames ? null : Number(task.is_internal) ? (task.status === 'COMPLETED' ? 'send' : 'ok')
      : (['PMT_REVIEW', 'COMPLETED'].includes(task.status) || await sentToRequester(task.id)) ? 'sent' : 'ok',
    can_edit: !hideNames && !viewOnly && task.status !== 'CANCELLED' && await (async () => { try { await rbac.authorize(user, 'task.update', wrs.taskScope(wr, task)); return true; } catch (_) { return false; } })(),
    delegated: Number(task.handling_division_id) !== Number(wr.handling_division_id), project_division_id: wr.handling_division_id,
    can_delegate: canDelegate, can_assign: canAssign,
    // item 30: planned stays as planned; actual = system times. PMT: first delivery = first FORWARDED version (flow rule)
    // item 107: the one status (of the round it is in now) + the second status
    phase: phase.taskPhase(roundTask), phase_label: phase.LABEL[phase.taskPhase(roundTask)],
    overdue: phase.taskOverdue({ ...task, deadline: extra.deadline }), days_overdue: phase.taskOverdue({ ...task, deadline: extra.deadline }) ? phase.daysOver(extra.deadline) : 0,
    last_step: await wrs.lastStep(wr.id), dates: nowRev ? nowRev.dates : null, my_part: myPart, now_with: nowWithName, revisions, submissions: shownSubs, decisions: shownDecisions, assignments, history, changes };
}

// people a manager can assign tasks of this work request to (same rule as checkAssignee:
// an active user with task.accept covering the handling division (artists, leads, managers, also the manager themself:
// user 2026-12-11 "apni team ke sab ko de sakte"); admin roles left out),
// with their open task count so the manager can pick someone free.
// item 105 (U3): ?deadline= also looks at leave up to that day, marks the best people (suggested) and checks the date
async function assignees(user, wrId, q = {}) {
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(wrId) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [wrId, user.tenantId]);
  if (!wr) throw E.notFound('Work request');
  let taskId = null; let div = wr.handling_division_id; let rec = wrs.scopeOf(wr);
  if (q.taskId) {
    const tk = await one('SELECT id, task_no, responsible_manager_id, handling_division_id FROM tasks WHERE id = ? AND work_request_id = ? AND deleted_at IS NULL', [Number(q.taskId), wr.id]);
    // item 26: a delegated task takes artists of its own division, picked by its task manager
    if (tk) { taskId = tk.id; rec = wrs.taskScope(wr, tk, false); div = await rbac.legacyDivision(rec, undefined, user.id) || tk.handling_division_id; }
  }
  await rbac.authorize(user, 'task.assign', rec, { resourceType: 'work_request', resourceId: wr.id });
  const when = q.deadline && dl.isDate(q.deadline) ? String(q.deadline) : null;
  const items = await assigneeRows(user, { div, taskId, deadline: when });
  const hol = await require('./holiday.service').set(user.tenantId); const today = lead.todayIndia();
  const soonest = dl.nextWorkingDay(today, hol);
  const date = { today, earliest: soonest, past: Boolean(when && when < today), suggest: when && when < today ? soonest : null,
    warnings: when && when >= today ? await dl.warnings(undefined, { wr, deadline: when, expected: null }) : [] };
  return { items, suggested: items.filter((x) => x.suggested).slice(0, 3).map((x) => x.id), date };
}
async function assigneeRows(user, { div, taskId = null, deadline = null }, t) {
  const until = deadline && deadline >= lead.todayIndia() ? deadline : lead.todayIndia();
  const items = await select(
    `SELECT u.id, u.name, u.email,
            (SELECT COUNT(*) FROM task_assignments ta JOIN tasks tk ON tk.id = ta.task_id
              WHERE ta.assignee_user_id = u.id AND ta.status IN ('PENDING','ACCEPTED') AND tk.deleted_at IS NULL
                AND tk.status NOT IN ('COMPLETED','CANCELLED')) AS open_tasks,
            ${require('./cover.service').ON_LEAVE('u.id')} AS on_leave, (u.id = ?) AS is_me,
            ${require('./cover.service').LEAVE_TODAY('u.id')} AS leave_today,
            (SELECT CONCAT(DATE_FORMAT(lv.from_date, '%Y-%m-%d'), '|', DATE_FORMAT(lv.to_date, '%Y-%m-%d'), '|', lv.day_type) FROM leaves lv WHERE lv.user_id = u.id AND lv.deleted_at IS NULL
               AND lv.day_type IN ('Full day','Half day','Optional Leave') AND lv.from_date <= ? AND lv.to_date >= ${require('./cover.service').TODAY} ORDER BY lv.from_date LIMIT 1) AS leave_days,
            ${taskId ? "(SELECT de.status = 'DECLINED' FROM task_assignments de WHERE de.task_id = ? AND de.assignee_user_id = u.id ORDER BY de.id DESC LIMIT 1)" : '0'} AS said_no,
            (SELECT r2.code FROM user_role_scopes g2 JOIN roles r2 ON r2.id = g2.role_id
              WHERE g2.user_id = u.id AND g2.revoked_at IS NULL AND r2.code IN ('CREATIVE_HEAD','MANAGER','CREATIVE_LEAD','ARTIST')
                AND (g2.scope_type = 'tenant' OR (g2.scope_type = 'division' AND g2.scope_id = ?)
                     OR (g2.scope_type = 'department' AND g2.scope_id = (SELECT department_id FROM divisions WHERE id = ?)))
              ORDER BY r2.priority LIMIT 1) AS role_code,
            ${taskId ? 'EXISTS (SELECT 1 FROM task_assignments wa WHERE wa.task_id = ? AND wa.assignee_user_id = u.id)' : '0'} AS worked_on,
            ${taskId ? "EXISTS (SELECT 1 FROM task_assignments ca WHERE ca.task_id = ? AND ca.assignee_user_id = u.id AND ca.status IN ('PENDING','ACCEPTED'))" : '0'} AS has_it_now,
            ${taskId ? "(u.id <=> (SELECT la.assignee_user_id FROM task_assignments la WHERE la.task_id = ? AND la.assignment_role = 'artist' ORDER BY la.id DESC LIMIT 1))" : '0'} AS is_last
       FROM users u
      WHERE u.tenant_id = ? AND u.status = 'active' AND u.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM user_role_scopes g
                      JOIN roles r ON r.id = g.role_id AND r.status = 'active' AND r.code NOT IN ('PLATFORM_ADMIN','TENANT_ADMIN')
                      JOIN role_permissions rp ON rp.role_id = r.id
                      JOIN permissions p ON p.id = rp.permission_id AND p.code = 'task.accept'
                     WHERE g.user_id = u.id AND g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3)
                       AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))
                       AND (g.scope_type = 'tenant'
                            OR (g.scope_type = 'division' AND g.scope_id = ?)
                            OR (g.scope_type = 'department' AND g.scope_id = (SELECT department_id FROM divisions WHERE id = ?))))
      ORDER BY is_last DESC, worked_on DESC, on_leave, open_tasks, u.name`, [user.id, until, ...(taskId ? [taskId] : []), div, div, ...(taskId ? [taskId, taskId, taskId] : []), user.tenantId, div, div], t);
  // picker: who did this task before comes first, who is on leave today is marked (user 2026-12-08)
  const rows = items.map((x) => {
    const [from, to, type] = x.leave_days ? String(x.leave_days).split('|') : [];
    return { ...x, leave_days: undefined, leave_from: from || null, leave_to: to || null, leave_type: type || null, leave_today: x.leave_today || null, // item 169
      open_tasks: Number(x.open_tasks), on_leave: Boolean(Number(x.on_leave)),
      worked_on: Boolean(Number(x.worked_on)), has_it_now: Boolean(Number(x.has_it_now)), is_me: Boolean(Number(x.is_me)), said_no: Boolean(Number(x.said_no)),
      is_last: Boolean(Number(x.is_last)), suggested: false }; // item 92: is_last = who did the last round (task or change) of this task
  });
  // suggested = no leave up to the deadline, did not say no, does not have it already; least open work first
  const free = rows.filter((x) => !x.leave_from && !x.said_no && !x.has_it_now && !x.is_me)
    .sort((a, b) => a.open_tasks - b.open_tasks || Number(b.worked_on) - Number(a.worked_on) || a.name.localeCompare(b.name)).slice(0, 3);
  for (const x of free) x.suggested = true;
  return rows;
}

// item 26: managers of OTHER divisions of the project's department who may take a task (task manager),
// with their division, open work and leave today. Needs task.assign on the project (the project manager).
async function taskManagers(user, wrId) {
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(wrId) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [wrId, user.tenantId]);
  if (!wr) throw E.notFound('Work request');
  await rbac.authorize(user, 'task.assign', wrs.scopeOf(wr), { resourceType: 'work_request', resourceId: wr.id });
  const rows = await select(
    `SELECT DISTINCT u.id, u.name, r.code AS role_code, d.id AS division_id, d.name AS division,
            (SELECT COUNT(*) FROM tasks tk WHERE tk.responsible_manager_id = u.id AND tk.deleted_at IS NULL
               AND tk.status NOT IN ('COMPLETED','CANCELLED')) AS open_tasks,
            ${require('./cover.service').ON_LEAVE('u.id')} AS on_leave, ${require('./cover.service').LEAVE_TODAY('u.id')} AS leave_today
       FROM users u
       JOIN user_role_scopes g ON g.user_id = u.id AND g.revoked_at IS NULL AND g.scope_type = 'division'
        AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))
       JOIN roles r ON r.id = g.role_id AND r.status = 'active' AND r.code NOT IN ('PLATFORM_ADMIN','TENANT_ADMIN')
       JOIN role_permissions rp ON rp.role_id = r.id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'task.assign'
       JOIN divisions d ON d.id = g.scope_id AND d.id <> ?
        AND d.department_id <=> (SELECT department_id FROM divisions WHERE id = ?)
      WHERE u.tenant_id = ? AND u.status = 'active' AND u.deleted_at IS NULL
      ORDER BY d.name, on_leave, open_tasks, u.name`, [wr.handling_division_id, wr.handling_division_id, user.tenantId]);
  // item 146: a Creative Lead takes work only while covering an away manager of that vertical (or it has no manager)
  const cover = require('./cover.service'); const ok = new Map();
  const leadOk = async (x) => {
    if (x.role_code !== 'CREATIVE_LEAD') return true;
    if (!ok.has(x.id)) { const st = await cover.leadState(x.id); ok.set(x.id, new Set([...st.cover.map((c) => c.division_id), ...st.full])); }
    return ok.get(x.id).has(Number(x.division_id));
  };
  const keep = [];
  for (const x of rows) if (await leadOk(x)) keep.push(x);
  return { items: keep.map((x) => ({ ...x, open_tasks: Number(x.open_tasks), on_leave: Boolean(Number(x.on_leave)) })) };
}

// soft delete of one task (project / task manager, admin: task.delete). Reason required, logged, never a real DELETE.
async function remove(user, id, b = {}) {
  const reason = String(b.reason || '').trim();
  if (!reason) throw E.badRequest('A reason is required to delete', ['reason is required']);
  return tx(async (t) => {
    const task = await one(`SELECT * FROM tasks WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE`, [id, user.tenantId], t);
    if (!task) throw E.notFound('Task');
    const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id], t);
    const g = await rbac.authorize(user, 'task.delete', wrs.taskScope(wr, task), { resourceType: 'task', resourceId: task.id, t });
    // item 105 (T4): everyone on the task hears it (asked before the assignment is closed)
    await require('./notify.service').tell(t, { user, workRequest: wr, task, to: ['pmt', 'manager', 'artist'], eventCode: 'TASK.DELETED', version: `d${task.row_version}`,
      title: `Task removed: ${label(task).slice(0, 120)}. Reason: ${reason.slice(0, 100)}`, linkPath: `/work-requests/${wr.public_id}` });
    await exec('UPDATE tasks SET deleted_at = UTC_TIMESTAMP(3), deleted_by = ?, row_version = row_version + 1 WHERE id = ?', [user.id, task.id], t);
    await exec(`UPDATE task_assignments SET status = 'RELEASED', released_at = UTC_TIMESTAMP(3), released_by = ?, release_reason = ?
                 WHERE task_id = ? AND status IN ('PENDING','ACCEPTED')`, [user.id, `deleted: ${reason}`.slice(0, 255), task.id], t);
    await audit.logEvent('TASK.DELETED', { action: 'delete', entityType: 'task', entityId: task.id, entityPublicId: task.public_id,
      entityLabel: `${task.task_no} ${task.title}`, workRequestId: wr.id, taskId: task.id, divisionId: task.handling_division_id, reason,
      roleCode: g.role_code, scopeType: g.scope_type, scopeId: g.scope_id, before: { status: task.status, deleted_at: null }, after: { deleted: true } }, t);
    await wrs.systemSync(t, user, wr.id);
    return { id: task.id, deleted: true };
  });
}

// B-34 (user 2026-12-17): name, instructions and difficulty of a task corrected from the Dashboard. The status never changes here.
// item 153 (user 2026-12-22): the same from the task page ("Edit task"), plus task type, how many and internal work.
// From the app a reason is required. Every change: audit TASK.UPDATED (before / after) + one line in the task's timeline.
const TASK_FIELD = { title: 'Name', description: 'Instructions', complexity: 'Difficulty', task_type_id: 'Task type', quantity: 'How many', is_internal: 'Internal work' };
async function editDetails(user, id, b = {}, { needReason = false } = {}) {
  const reason = String(b.reason || '').trim().slice(0, 500) || null;
  if (needReason && !reason) throw E.badRequest('Write why you change the task', ['reason is required']);
  return tx(async (t) => {
    const task = await lockTask(t, user, id);
    const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id], t);
    const g = await rbac.authorize(user, 'task.update', wrs.taskScope(wr, task), { resourceType: 'task', resourceId: task.id, t });
    if (task.status === 'CANCELLED') throw E.unprocessable('This task is cancelled. It cannot be changed.', 'TASK_CLOSED');
    if (b.rowVersion !== undefined) wf.checkVersion('task', task, b.rowVersion);
    const errors = []; const patch = {};
    if (b.title !== undefined) { const v = String(b.title || '').trim(); if (!v) errors.push('title is required'); else patch.title = v.slice(0, 255); }
    if (b.description !== undefined) patch.description = String(b.description || '').trim() || null;
    if (b.complexity) { const v = String(b.complexity).toLowerCase(); if (!COMPLEXITY.includes(v)) errors.push('complexity must be low, medium, high or ultra'); else patch.complexity = v; }
    if (b.quantity !== undefined && b.quantity !== null && b.quantity !== '') { const n = countOf(b.quantity, errors); if (n) patch.quantity = n; }
    if (b.taskTypeId !== undefined && b.taskTypeId !== null && b.taskTypeId !== '') {
      if (!Number(b.taskTypeId)) errors.push('taskTypeId must be a number');
      else if (Number(b.taskTypeId) !== Number(task.task_type_id)) { await checkTaskType(t, task.tenant_id, await rbac.legacyDivision(wrs.taskScope(wr, task), t, user.id) || task.handling_division_id, b.taskTypeId); patch.task_type_id = Number(b.taskTypeId); }
    }
    // item 156 (user 2026-12-22): "manager ke edit par bhi internal nikal sakte ho ya add kar sakte ho".
    // Before the approval: a mark (the approve panel comes with "Internal work" ticked). Approved internally ("Done internally"):
    // unticking sends it to the requester (the "Send to requester" step, after this save). Never for work that went to the requester.
    let sendBack = false;
    if (b.internal !== undefined && b.internal !== null) {
      const on = b.internal === true || b.internal === 'true' || b.internal === 1 || b.internal === '1';
      if (on !== Boolean(Number(task.is_internal))) {
        if (on && (['PMT_REVIEW', 'COMPLETED'].includes(task.status) || await sentToRequester(task.id, t))) {
          throw E.unprocessable('This task already went to the requester, so it cannot become internal work now.', 'NOT_INTERNAL');
        }
        if (!on && task.status === 'COMPLETED') sendBack = true; else patch.is_internal = on ? 1 : 0;
      }
    }
    if (errors.length) throw E.badRequest('Invalid task', errors);
    const changed = Object.keys(patch).filter((k) => String(patch[k] ?? '') !== String(task[k] ?? ''));
    if (!changed.length) return { id: task.id, changed: [], rowVersion: Number(task.row_version), sendBack };
    await exec(`UPDATE tasks SET ${changed.map((k) => `${k} = ?`).join(', ')}, row_version = row_version + 1, updated_by = ? WHERE id = ?`, [...changed.map((k) => patch[k]), user.id, task.id], t);
    const now = { ...task, ...patch };
    const before = Object.fromEntries(changed.map((k) => [k, task[k]])); const after = Object.fromEntries(changed.map((k) => [k, patch[k]]));
    await audit.logEvent('TASK.UPDATED', { action: 'update', entityType: 'task', entityId: task.id, entityPublicId: task.public_id, entityLabel: label(now), workRequestId: wr.id, taskId: task.id,
      divisionId: task.handling_division_id, reason, roleCode: g.role_code, scopeType: g.scope_type, scopeId: g.scope_id, changedFields: changed, before, after }, t);
    // item 153: the task's timeline says what changed ("Task type: Banner → Video") and why (only the creative team sees it)
    const typeName = async (v) => (v ? ((await one('SELECT name FROM task_types WHERE id = ?', [v], t)) || {}).name || `#${v}` : 'empty');
    const show = async (k, v) => (k === 'task_type_id' ? typeName(v) : k === 'is_internal' ? (Number(v) ? 'yes' : 'no') : k === 'description' ? 'changed'
      : v === null || v === undefined || v === '' ? 'empty' : String(v).length > 80 ? `${String(v).slice(0, 77)}…` : String(v));
    const lines = [];
    for (const k of changed) lines.push(k === 'description' ? 'Instructions changed' : `${TASK_FIELD[k] || k}: ${await show(k, before[k])} → ${await show(k, after[k])}`);
    await insert('status_history', { tenant_id: task.tenant_id, entity_type: 'task', entity_id: task.id, work_request_id: wr.id, division_id: task.handling_division_id,
      from_status: task.status, to_status: task.status, transition_code: 'task_edited', actor_user_id: user.id, actor_type: 'user',
      actor_role_code: g.role_code || null, actor_scope_type: g.scope_type || null, actor_scope_id: g.scope_id || null,
      reason: `${reason ? `${reason} · ` : ''}${lines.join('; ')}`.slice(0, 2000), metadata: { task_edited: true, changed, lines },
      correlation_id: require('../utils/context').get().correlationId || null }, t);
    await require('./notify.service').tell(t, { user, workRequest: wr, task: now, to: ['manager', 'artist'], eventCode: 'TASK.UPDATED', version: `u${Number(task.row_version) + 1}`,
      title: `Task details changed: ${label(now)}${lines.length ? ` (${lines.join('; ')})` : ''}`.slice(0, 255) });
    return { id: task.id, changed, rowVersion: Number(task.row_version) + 1, sendBack };
  });
}
// item 156: "Edit task" with the internal tick and the rest; an approved internal task unticked goes to the requester
async function editTask(user, id, b = {}) {
  const r = await editDetails(user, id, b, { needReason: true });
  if (!r.sendBack) return { ...r, internal: undefined };
  const sent = await transition(user, r.id, 'send_to_requester', { rowVersion: r.rowVersion, reason: String(b.reason || '').trim().slice(0, 500) });
  return { id: r.id, changed: [...r.changed, 'is_internal'], rowVersion: sent.rowVersion, sentToRequester: true, status: sent.to };
}

// B-34: what was asked in one change (text only; its date goes through deadline.service, its status through the steps)
// item 153: also from the change page ("Edit change"), reason required there; one line in the timeline too
async function editChange(user, revisionId, b = {}, { needReason = false } = {}) {
  const why = String(b.reason || '').trim().slice(0, 500) || null;
  if (needReason && !why) throw E.badRequest('Write why you change it', ['reason is required']);
  return tx(async (t) => {
    const cr = await one('SELECT * FROM change_requests WHERE revision_id = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE', [revisionId, user.tenantId], t);
    if (!cr) throw E.notFound('Change');
    const task = await lockTask(t, user, cr.task_id);
    const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id], t);
    const g = await rbac.authorize(user, 'task.update', wrs.taskScope(wr, task), { resourceType: 'change_request', resourceId: cr.id, t });
    if (['REJECTED', 'CANCELLED'].includes(cr.status)) throw E.unprocessable('This change is closed. It cannot be changed.', 'CHANGE_CLOSED');
    const patch = {};
    if (b.changeReason !== undefined) { const v = String(b.changeReason || '').trim(); if (!v) throw E.badRequest('Write what has to change', ['changeReason is required']); patch.reason = v; }
    if (b.description !== undefined) patch.description = String(b.description || '').trim() || null;
    if (b.complexity) { const v = String(b.complexity).toLowerCase(); if (!COMPLEXITY.includes(v)) throw E.badRequest('Please check the form', ['complexity must be low, medium, high or ultra']); patch.complexity = v; } // item 159
    const changed = Object.keys(patch).filter((k) => String(patch[k] ?? '') !== String(cr[k] ?? ''));
    if (!changed.length) return { id: cr.id, changed: [] };
    await exec(`UPDATE change_requests SET ${changed.map((k) => `${k} = ?`).join(', ')}, row_version = row_version + 1 WHERE id = ?`, [...changed.map((k) => patch[k]), cr.id], t);
    await audit.logEvent('TASK.UPDATED', { action: 'update_change', entityType: 'task', entityId: task.id, entityPublicId: task.public_id, entityLabel: `${cr.change_no} ${task.title}`.slice(0, 255),
      workRequestId: wr.id, taskId: task.id, changeRequestId: cr.id, divisionId: task.handling_division_id, reason: why,
      roleCode: g.role_code, scopeType: g.scope_type, scopeId: g.scope_id, changedFields: changed.map((k) => `change_${k}`),
      before: Object.fromEntries(changed.map((k) => [k, cr[k]])), after: Object.fromEntries(changed.map((k) => [k, patch[k]])) }, t);
    const lines = changed.map((k) => (k === 'reason' ? 'What to change: corrected' : k === 'complexity' ? `Difficulty: ${cr.complexity || 'empty'} → ${patch.complexity}` : 'Instructions changed'));
    await insert('status_history', { tenant_id: task.tenant_id, entity_type: 'task', entity_id: task.id, work_request_id: wr.id, division_id: task.handling_division_id,
      from_status: task.status, to_status: task.status, transition_code: 'task_edited', actor_user_id: user.id, actor_type: 'user',
      actor_role_code: g.role_code || null, actor_scope_type: g.scope_type || null, actor_scope_id: g.scope_id || null,
      reason: `${why ? `${why} · ` : ''}${cr.change_no}: ${lines.join('; ')}`.slice(0, 2000), metadata: { change_edited: true, change_request_id: cr.id, changed: changed.map((k) => `change_${k}`) },
      correlation_id: require('../utils/context').get().correlationId || null }, t);
    await require('./notify.service').tell(t, { user, workRequest: wr, task, to: ['manager', 'artist'], eventCode: 'TASK.UPDATED', version: `c${cr.id}.${Number(cr.row_version) + 1}`,
      title: `The text of a change was corrected: ${label(task)}` });
    return { id: cr.id, changed };
  });
}

// item 25b (user 2026-12-08): the manager approves several tasks / changes of one project at once,
// each with its own chosen outputs. Every task runs the normal manager_approve step on its own
// (own transaction, own log, own notification); one that fails does not stop the others.
async function forwardMany(user, wrId, body = {}) {
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length || items.length > 50) throw E.badRequest('items: send 1 to 50 tasks');
  const wr = await one(`SELECT id, request_no FROM work_requests WHERE ${isNaN(wrId) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`,
    [wrId, user.tenantId]);
  if (!wr) throw E.notFound('Work request');
  const done = []; const failed = [];
  for (const it of items) {
    const taskId = it && it.taskId;
    try {
      const tk = await one('SELECT id, task_no, work_request_id FROM tasks WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [Number(taskId), user.tenantId]);
      if (!tk || Number(tk.work_request_id) !== Number(wr.id)) throw E.badRequest('Task is not part of this project');
      const r = await transition(user, tk.id, 'manager_approve', { rowVersion: it.rowVersion, ...(it.share ? { share: it.share } : {}), ...(it.rawAvailable === true ? { rawAvailable: true } : {}), ...(it.corrections ? { corrections: it.corrections, correctionReason: it.correctionReason } : {}) });
      done.push({ taskId: tk.id, taskNo: tk.task_no, to: r.to, rowVersion: r.rowVersion, shared: r.shared });
    } catch (err) {
      // same logging as the error handler: security denials and unexpected errors are never lost
      const { AppError, fromDbError } = require('../utils/errors');
      const e = err instanceof AppError ? err : fromDbError(err);
      if (e && e.securityEvent) { const { code, ...rest } = e.securityEvent; await audit.logSafe(code, rest); }
      if (!e) await audit.logError(err, { level: 'error', source: 'api' });
      failed.push({ taskId, code: e ? e.code : 'INTERNAL', message: e ? e.message : 'Something went wrong. The error was logged.' });
    }
  }
  return { workRequestId: wr.id, done, failed };
}

module.exports = { editDetails, editTask, editChange, countOf, taskTypes, divisionTaskTypes, roundStarted, COMPLEXITY, setComplexity, remove, create, transition, list, get, assignees, assigneeRows, taskManagers, forwardMany, submitForm };
