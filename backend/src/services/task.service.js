'use strict';
/*
 * Tasks: one task id for life. Revisions R1 (original), R2+ (change requests).
 * Submissions S1, S2 ... per revision (immutable). One review decision per
 * (submission, stage); PMT only after manager approval (DB trigger too).
 */
const crypto = require('crypto');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const wf = require('./workflow.service');
const rbac = require('./rbac.service');
const myTurn = require('./myTurn.service');
const seq = require('./sequence.service');
const audit = require('./audit.service');
const wrs = require('./workRequest.service');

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

// validates body.quantity / body.metrics against the division's form and stores them; returns { code: value }
async function saveMetrics(t, task, subId, body) {
  const out = {};
  if (body.quantity !== undefined && body.quantity !== null && body.quantity !== '') {
    const qn = Number(body.quantity);
    if (!Number.isInteger(qn) || qn < 0 || qn > 100000) throw E.badRequest('quantity must be a whole number (0 or more)');
  }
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

// item 30: planned vs actual. planned = what was set (start date, deadline); actual = system times of the steps.
// days_late > 0 = approved after the deadline; overdue_days > 0 = still open after the deadline (India date).
function datesOf(task, history, submissions, assignments, decisions = []) {
  const day = (v) => (v ? String(v).slice(0, 10) : null);
  const at = (codes) => { const x = history.find((h) => codes.includes(h.transition_code)); return x ? x.occurred_at : null; };
  const acc = assignments.filter((a) => a.accepted_at).map((a) => a.accepted_at).sort()[0] || null;
  const today = require('../utils/leadTime').todayIndia();
  const istDay = (v) => (v ? new Date(new Date(`${String(v).replace(' ', 'T')}Z`).getTime() + 330 * 60000).toISOString().slice(0, 10) : null);
  const diff = (a, b) => Math.round((new Date(`${a}T00:00:00Z`) - new Date(`${b}T00:00:00Z`)) / 864e5);
  const deadline = day(task.deadline);
  const done = task.status === 'COMPLETED' ? istDay(task.completed_at) : null;
  // item 45: days on hold are left out of late / overdue (TAT)
  let held = 0; let from = null;
  for (const x of [...history].sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)))) {
    if (x.transition_code === 'hold' && !from) from = istDay(x.occurred_at);
    else if (from && ['resume', 'cancel'].includes(x.transition_code)) { held += diff(istDay(x.occurred_at), from); from = null; }
  }
  if (from) held += diff(today, from);
  return {
    // item 68: once started, tasks.start_date is the real start; the planned one is kept in the start event
    planned: { start: (() => { const s = history.find((h) => ['start', 'auto_start'].includes(h.transition_code)); return s ? (s.planned_start || null) : day(task.start_date); })(), deadline },
    actual: { start_date: at(['start', 'auto_start']) || task.end_date ? day(task.start_date) : null, end_date: day(task.end_date),
      accepted_at: acc, started_at: at(['start', 'auto_start']), first_delivered_at: submissions.length ? submissions[0].submitted_at : null,
      approved_at: task.status === 'COMPLETED' ? task.completed_at : null,
      // user 2026-12-10: every manager approval, however many times the work was submitted (one row per approved version)
      manager_approvals: decisions.filter((d) => d.stage === 'manager' && d.decision === 'approved').map((d) => {
        const s = submissions.find((x) => Number(x.id) === Number(d.submission_id)) || {};
        return { approved_at: d.decided_at, version: s.version_label || null, submitted_at: s.submitted_at || null };
      }) },
    held_days: held,
    days_late: deadline && done && done > deadline ? Math.max(0, diff(done, deadline) - held) : 0,
    overdue_days: deadline && !done && !['CANCELLED'].includes(task.status) && today > deadline ? Math.max(0, diff(today, deadline) - held) : 0,
    on_time: deadline && done ? diff(done, deadline) - held <= 0 : null,
  };
}

// item 31 (user 2026-12-08): an end date is never before its start date, a deadline is never in the past
function dateRules(b, errors) {
  const today = require('../utils/leadTime').todayIndia();
  if (b.deadline && b.deadline < today) errors.push(`deadline cannot be in the past (today is ${today})`);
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
    const tk = await one('SELECT id, handling_division_id FROM tasks WHERE id = ? AND work_request_id = ? AND deleted_at IS NULL', [Number(q.taskId), wr.id]);
    if (tk) { div = tk.handling_division_id; rec = wrs.taskScope(wr, tk, false); }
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
    const made = await createOne(user, wrId, { ...b, taskTypeId: b.taskTypeId || null, complexity: b.complexity || null }, true);
    const d = await transition(user, made.id, 'delegate', { rowVersion: made.rowVersion, managerUserId: Number(b.delegateManagerId),
      divisionId: Number(b.delegateDivisionId), reason: b.delegateNote || undefined });
    return { ...made, status: d.to || d.status || made.status, rowVersion: d.rowVersion || made.rowVersion, delegated: true };
  }
  return createOne(user, wrId, b, false);
}

async function createOne(user, wrId, b, others) {
  const errors = [];
  if (!String(b.title || '').trim()) errors.push('title is required');
  if (!others && !Number(b.taskTypeId)) errors.push('taskTypeId is required');
  if (!(others && !b.complexity) && !COMPLEXITY.includes(String(b.complexity || '').toLowerCase())) errors.push('complexity is required: low, medium, high or ultra'); // item 46
  for (const k of ['deadline', 'startDate', 'endDate']) if (b[k] && !DATE.test(b[k])) errors.push(`${k} must be YYYY-MM-DD`);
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
      current_revision_no: 1, responsible_manager_id: user.id, quantity: Number(b.quantity) || 0, complexity: b.complexity ? String(b.complexity).toLowerCase() : null, link: b.link || null,
      notify_team: b.notifyTeam ? 1 : 0, deadline: b.deadline || null, start_date: b.startDate || null, end_date: b.endDate || null,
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
    // the creating manager is a manager of the request
    await exec(`INSERT IGNORE INTO work_request_managers (tenant_id, work_request_id, manager_user_id, division_id, assigned_by)
                VALUES (?, ?, ?, ?, ?)`, [wr.tenant_id, wr.id, user.id, wr.handling_division_id, user.id], t);

    await wf.record(t, { user, tr, grant, entityType: 'task', entityId: id, entityPublicId: row.public_id, entityLabel: label(task),
      from: null, version: 1, workRequest: wr, task, divisionId: wr.handling_division_id,
      after: { task_no: taskNo, title: row.title, task_type_id: row.task_type_id, complexity: row.complexity, assignee_user_id: b.assigneeUserId || null } });
    await wrs.systemSync(t, user, wr.id);
    return { id, publicId: row.public_id, taskNo, status: tr.to_state, rowVersion: 1, revisionNo: 1 };
  });
}

async function transition(user, id, code, body = {}) {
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
    const decide = async (stage, decision, changeRequestId, extra = {}) => insert('review_decisions', { ...extra,
      tenant_id: task.tenant_id, task_id: task.id, revision_id: task.current_revision_id,
      submission_id: await currentSubmission(), work_request_id: wr.id, stage, decision, reason,
      reviewer_user_id: user.id, change_request_id: changeRequestId || null, idempotency_key: body.idempotencyKey || null,
    }, t);

    // opens change request + revision R(n+1); used by pmt_request_changes and post_completion_change
    const openChange = async (origin, withDecision) => {
      if (body.deadline) { // item 31: the new deadline of a change is a real date, not in the past
        const today = require('../utils/leadTime').todayIndia();
        if (!DATE.test(String(body.deadline))) throw E.badRequest('deadline must be YYYY-MM-DD');
        if (String(body.deadline) < today) throw E.badRequest(`The new deadline cannot be in the past (today is ${today})`);
      }
      // next round = highest round so far + 1 (a taken-back change leaves a cancelled round behind)
      const [{ mx }] = await select('SELECT COALESCE(MAX(revision_no), 0) AS mx FROM task_revisions WHERE task_id = ?', [task.id], t);
      const revNo = Math.max(Number(task.current_revision_no), Number(mx)) + 1;
      const revId = await insert('task_revisions', { tenant_id: task.tenant_id, task_id: task.id, revision_no: revNo,
        origin: 'change_request', deadline: body.deadline || null, opened_by: user.id }, t);
      const changeNo = await seq.next(t, task.tenant_id, 'change_request', 'CR');
      const crId = await insert('change_requests', { tenant_id: task.tenant_id, public_id: crypto.randomUUID(), change_no: changeNo,
        task_id: task.id, work_request_id: wr.id, revision_id: revId, origin, requested_by: user.id, reason,
        description: body.description || null, link: body.link || null, quantity: Number(body.quantity) || 0,
        notify_team: body.notifyTeam ? 1 : 0, deadline: body.deadline || null, status: 'OPEN' }, t);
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

    const openCR = () => one("SELECT * FROM change_requests WHERE task_id = ? AND revision_id = ? AND status IN ('OPEN','ACCEPTED','IN_PROGRESS') FOR UPDATE",
      [task.id, task.current_revision_id], t);

    const assign = async () => {
      if (!body.assigneeUserId) throw E.badRequest('assigneeUserId is required');
      // item 61: a task given to another team without a type: its manager picks the type with the artist
      const typePatch = {};
      if (!task.task_type_id) {
        if (!Number(body.taskTypeId)) throw E.badRequest('Choose the task type first', ['taskTypeId is required for this task']);
        await checkTaskType(t, task.tenant_id, task.handling_division_id, body.taskTypeId);
        typePatch.task_type_id = Number(body.taskTypeId);
      }
      if (!task.complexity && body.complexity) {
        if (!COMPLEXITY.includes(String(body.complexity).toLowerCase())) throw E.badRequest('complexity must be low, medium, high or ultra');
        typePatch.complexity = String(body.complexity).toLowerCase();
      }
      const to = await checkAssignee(t, task.tenant_id, Number(body.assigneeUserId), wr, task);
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
      return { patch: typePatch, after: { assignee_user_id: Number(body.assigneeUserId), ...typePatch },
        metadata: { given_to: { id: to.id, name: to.name }, ...(moved ? { taken_from: { id: Number(prev.id), name: prev.name } } : {}),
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
        await releaseActive(t, task.id, user.id, `given to ${to.name} (${to.division})`);
        await exec(`INSERT IGNORE INTO work_request_managers (tenant_id, work_request_id, manager_user_id, division_id, assigned_by)
                    VALUES (?, ?, ?, ?, ?)`, [wr.tenant_id, wr.id, to.id, to.divisionId, user.id], t);
        if (task.responsible_manager_id && Number(task.handling_division_id) !== Number(wr.handling_division_id)) {
          await releaseTaskManager(t, wr, task.responsible_manager_id, task.id, user.id, `task ${task.task_no} given to ${to.name}`);
        }
        await require('./notify.service').toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: [to.id],
          eventCode: 'TASK.DELEGATED', entityType: 'task', entityId: task.id, version: Number(task.row_version) + 1, workRequest: wr, task,
          title: `${user.name || 'The project manager'} gave you task ${task.task_no} of ${wr.request_no}. Assign one of your artists.`,
          linkPath: `/tasks/${task.public_id}` });
        const meta = { delegated_to: { id: to.id, name: to.name, division: to.division }, delegated_by: { id: user.id, name: user.name || null },
          from_division: fromDiv ? fromDiv.name : null, to_division: to.division };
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
        await releaseActive(t, task.id, user.id, reason ? `given back: ${reason}` : 'given back to the project team');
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
      artist_accept: async () => {
        // item 29 (legacy TaskModalUserAccept): the artist says when they start: a working day from today up to the deadline
        let patch = {}; let plannedStart = null;
        if (body.startDate !== undefined && body.startDate !== null && body.startDate !== '') {
          const sd = String(body.startDate);
          const today = require('../utils/leadTime').todayIndia();
          const dl = task.deadline ? String(task.deadline).slice(0, 10) : null;
          const wd = new Date(`${sd}T00:00:00Z`).getUTCDay();
          if (!DATE.test(sd) || Number.isNaN(wd)) throw E.badRequest('startDate must be YYYY-MM-DD');
          if (sd < today) throw E.badRequest(`Start date cannot be in the past (today is ${today})`);
          if (dl && sd > dl) throw E.badRequest(`Start date cannot be after the deadline (${dl})`);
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
        return {};
      },
      start: async () => { await require('./links.service').assertFree(t, task); return roundStarted(t, task); }, // item 73
      submit: async () => {
        const [{ n }] = await select('SELECT COALESCE(MAX(submission_no), 0) + 1 AS n FROM submissions WHERE revision_id = ?', [task.current_revision_id], t);
        const subId = await insert('submissions', { tenant_id: task.tenant_id, public_id: crypto.randomUUID(), task_id: task.id,
          revision_id: task.current_revision_id, work_request_id: wr.id, submission_no: n,
          version_label: `R${task.current_revision_no}.S${n}`, submitted_by: user.id, comments: body.comment || null,
          link: body.link || null, idempotency_key: body.idempotencyKey || null }, t);
        // item 29: the division's numbers (legacy submit form): quantity -> tasks.quantity, the rest -> submission_metrics
        const metrics = await saveMetrics(t, task, subId, body);
        const qty = body.quantity !== undefined && body.quantity !== '' && body.quantity !== null ? Number(body.quantity) : null;
        const dates = await roundSubmitted(t, task); // item 68: end date = submission day
        return { patch: { current_submission_id: subId, ...dates.patch, ...(qty !== null ? { quantity: qty } : {}) },
          after: { submission: `R${task.current_revision_no}.S${n}`, ...dates.after, ...(qty !== null ? { quantity: qty } : {}), ...(Object.keys(metrics).length ? { metrics } : {}) },
          result: { submissionId: subId, versionLabel: `R${task.current_revision_no}.S${n}` },
          // item 36: pages of THIS submission (tasks.quantity is overwritten by later versions) -> admin change pages
          ...(qty !== null ? { metadata: { quantity: qty } } : {}) };
      },
      manager_approve: async () => {
        // item 25 (user 2026-12-08): the manager picks what the PMT gets from this submission
        // (files one by one, the link, the artist's note). No choice sent = everything is shared.
        const subId = await currentSubmission();
        const sub = await one('SELECT id, link, comments FROM submissions WHERE id = ?', [subId], t);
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
        const decisionId = await decide('manager', 'approved', null, { share_link: link ? 1 : 0, share_note: note ? 1 : 0 });
        // item 49: "Raw file available" tick -> the requester is asked if they want it (side request)
        const raw = body.rawAvailable === true ? await require('./rawFile.service').offer(t, { user, task, wr }) : null;
        return { result: { decisionId, shared, ...(raw ? { rawFile: raw.status } : {}) }, after: { shared_with_pmt: shared, ...(raw ? { raw_file: raw.status } : {}) },
          metadata: { shared_with_pmt: shared, ...(raw ? { raw_file_offered: true } : {}) } };
      },
      manager_reject: async () => ({ result: { decisionId: await decide('manager', 'rejected') } }),
      pmt_approve: async () => {
        const decisionId = await decide('pmt', 'approved');
        await exec("UPDATE task_revisions SET status = 'completed', closed_at = UTC_TIMESTAMP(3) WHERE id = ?", [task.current_revision_id], t);
        await exec("UPDATE task_assignments SET status = 'COMPLETED' WHERE task_id = ? AND status IN ('PENDING','ACCEPTED')", [task.id], t);
        const cr = await openCR();
        if (cr) await exec("UPDATE change_requests SET status = 'RESOLVED', resolved_at = UTC_TIMESTAMP(3), row_version = row_version + 1 WHERE id = ?", [cr.id], t);
        syncRequest = true;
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
        return { changeRequestId: cr.id };
      },
      hold: async () => ({ patch: { status_before_hold: task.status } }),
      resume: async () => {
        if (wr.status === 'ON_HOLD') throw E.unprocessable('The project is on hold: resume the project first', 'PROJECT_ON_HOLD');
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
      // PMT (or manager) takes back a change asked AFTER completion, before the manager accepted it:
      // the change is cancelled and the task is completed again on its previous round
      withdraw_change: async () => {
        const cr = await openCR();
        if (!cr || cr.origin !== 'post_completion') {
          throw E.unprocessable('Only a change asked after completion can be taken back. Ask the manager to cancel the task instead.', 'NOT_WITHDRAWABLE');
        }
        await exec("UPDATE change_requests SET status = 'CANCELLED', cancelled_at = UTC_TIMESTAMP(3), cancel_reason = ?, row_version = row_version + 1 WHERE id = ?", [reason, cr.id], t);
        await exec("UPDATE task_revisions SET status = 'cancelled', closed_at = UTC_TIMESTAMP(3) WHERE id = ?", [task.current_revision_id], t);
        const prev = await one(`SELECT id, revision_no FROM task_revisions WHERE task_id = ? AND revision_no < ? AND status = 'completed'
                                 ORDER BY revision_no DESC LIMIT 1`, [task.id, task.current_revision_no], t);
        syncRequest = true;
        return { patch: { completed_at: new Date(), ...(prev ? { current_revision_no: prev.revision_no, current_revision_id: prev.id } : {}) },
          changeRequestId: cr.id, after: { change_no: cr.change_no, withdrawn: true } };
      },
    };
    if (!handlers[code]) throw E.unprocessable(`Unknown action "${code}"`, 'INVALID_TRANSITION');

    // item 73: was this task already "done" for the tasks that wait for it? (approval / cancel may free them)
    const links = require('./links.service');
    const freesOthers = ['manager_approve', 'cancel'].includes(code) && !(await links.isDone(task.id, t));
    const result = await wf.apply(t, { user, entityType: 'task', row: task, code, rowVersion: body.rowVersion, reason,
      to: code === 'resume' ? (row) => row.status_before_hold : undefined,
      scopeRecord: code === 'delegate' ? wrs.scopeOf(wr) : wrs.taskScope(wr, task, !TASK_SIDE_ONLY.has(code)),
      workRequest: wr, entityLabel: label(task), divisionId: task.handling_division_id,
      handler: handlers[code] });
    if (syncRequest) await wrs.systemSync(t, user, wr.id);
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
async function list(user, q = {}) {
  const f = await rbac.scopeFilter(user, 'task.view', 'wr', { artistTaskAlias: 't', taskAlias: 't' });
  const turn = await myTurn.task(user, 't', 'wr');
  const pinSql = "EXISTS (SELECT 1 FROM user_pins up WHERE up.user_id = ? AND up.entity_type = 'task' AND up.entity_id = t.id)";
  const where = ['t.tenant_id = ?', 't.deleted_at IS NULL', f.sql];
  const params = [user.tenantId, ...f.params];
  if (q.status) { where.push('t.status = ?'); params.push(String(q.status)); }
  if (q.workRequestId) { where.push('t.work_request_id = ?'); params.push(Number(q.workRequestId)); }
  if (q.mine === 'true') {
    where.push("t.id IN (SELECT task_id FROM task_assignments WHERE assignee_user_id = ? AND status IN ('PENDING','ACCEPTED'))");
    params.push(user.id);
  }
  if (q.turn === 'mine') { where.push(`${turn.sql} = 1`); params.push(...turn.params); }
  if (q.pinned === 'true') { where.push(pinSql); params.push(user.id); }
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
    `SELECT t.id, t.public_id, t.task_no, t.title, t.status, t.current_revision_no, t.deadline, t.row_version, t.complexity,
            t.work_request_id, wr.request_no, wr.title AS request_title, t.updated_at, ws.label AS status_label, ws.waiting_on,
            ta.assignee_user_id, au.name AS assignee_name, ${pinSql} AS pinned, ${turn.sql} AS my_turn, ${IS_CHANGE} AS is_change,
            (SELECT c.public_id FROM change_requests c WHERE c.revision_id = t.current_revision_id AND c.deleted_at IS NULL LIMIT 1) AS change_public_id -- item 96
       FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id
       LEFT JOIN workflow_states ws ON ws.entity_type = 'task' AND ws.code = t.status
       LEFT JOIN task_assignments ta ON ta.task_id = t.id AND ta.status IN ('PENDING','ACCEPTED')
       LEFT JOIN users au ON au.id = ta.assignee_user_id
      WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, [user.id, ...turn.params, ...params, limit, offset]);
  const [{ n }] = await select(`SELECT COUNT(*) AS n FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id WHERE ${where.join(' AND ')}`, params);
  const [c] = await select(`SELECT COALESCE(SUM(${IS_CHANGE} = 0), 0) AS task, COALESCE(SUM(${IS_CHANGE} = 1), 0) AS change_,
          COALESCE(SUM(${IS_CHANGE} = 0 AND ${turn.sql} = 1), 0) AS task_turn, COALESCE(SUM(${IS_CHANGE} = 1 AND ${turn.sql} = 1), 0) AS change_turn
     FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id WHERE ${baseWhere.join(' AND ')}`, [...turn.params, ...turn.params, ...baseParams]);
  const hide = await rbac.hidesArtists(user);
  const items = rows.map((r) => ({ ...r, pinned: Boolean(Number(r.pinned)), my_turn: Boolean(Number(r.my_turn)),
    kind: Number(r.is_change) ? 'change' : 'task', is_change: undefined,
    ...(hide ? { assignee_user_id: null, assignee_name: r.assignee_user_id ? rbac.CREATIVE_TEAM : null } : {}) }));
  return { items, total: Number(n), limit, offset,
    kinds: { task: Number(c.task), change: Number(c.change_), taskTurn: Number(c.task_turn), changeTurn: Number(c.change_turn) } };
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
    select("SELECT id, revision_no, origin, status, deadline, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date, opened_at, closed_at FROM task_revisions WHERE task_id = ? ORDER BY revision_no", [task.id]),
    select(`SELECT s.id, s.revision_id, s.submission_no, s.version_label, s.submitted_by, u.name AS submitted_by_name, s.comments, s.link, s.submitted_at
              FROM submissions s LEFT JOIN users u ON u.id = s.submitted_by WHERE s.task_id = ? ORDER BY s.id`, [task.id]),
    select(`SELECT d.id, d.submission_id, d.stage, d.decision, d.reason, d.reviewer_user_id, u.name AS reviewer_name, d.change_request_id, d.decided_at, d.share_link, d.share_note
              FROM review_decisions d LEFT JOIN users u ON u.id = d.reviewer_user_id WHERE d.task_id = ? ORDER BY d.id`, [task.id]),
    select(`SELECT a.id, a.revision_id, a.assignee_user_id, u.name AS assignee_name, a.status, a.assigned_at, a.accepted_at, a.released_at
              FROM task_assignments a LEFT JOIN users u ON u.id = a.assignee_user_id WHERE a.task_id = ? ORDER BY a.id`, [task.id]),
    select(`SELECT sh.from_status, sh.to_status, sh.transition_code, sh.actor_user_id, u.name AS actor_name, sh.actor_role_code, sh.reason, sh.occurred_at, JSON_EXTRACT(sh.metadata, '$.on_behalf_of') AS on_behalf_of,
                   JSON_EXTRACT(sh.metadata, '$.given_to') AS given_to, JSON_EXTRACT(sh.metadata, '$.taken_from') AS taken_from, JSON_EXTRACT(sh.metadata, '$.first_by') AS first_by,
                   JSON_EXTRACT(sh.metadata, '$.delegated_to') AS delegated_to, JSON_EXTRACT(sh.metadata, '$.from_division') AS from_division,
                   JSON_EXTRACT(sh.metadata, '$.back_to') AS back_to, JSON_UNQUOTE(JSON_EXTRACT(sh.metadata, '$.planned_start')) AS planned_start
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
  const changes = await select(`SELECT c.id, c.public_id, c.change_no, c.revision_id, r.revision_no, DATE_FORMAT(r.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(r.end_date, '%Y-%m-%d') AS end_date, c.origin, c.status, c.reason, c.description, c.link, c.quantity,
          DATE_FORMAT(c.deadline, '%Y-%m-%d') AS deadline, c.requested_by, u.name AS requested_by_name, c.created_at AS requested_at,
          c.accepted_at, c.resolved_at, c.cancelled_at, c.cancel_reason,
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
  let shownSubs = submissions; let shownDecisions = decisions;
  if (await rbac.hidesArtists(user)) {
    // flow rule (user 2026-12-08): the PMT gets the work only after the manager approved and forwarded it;
    // unreviewed or sent-back submissions and the manager's rework notes stay inside the creative team
    const forwarded = new Set(decisions.filter((d) => d.stage === 'manager' && d.decision === 'approved').map((d) => Number(d.submission_id)));
    shownSubs = submissions.filter((x) => forwarded.has(Number(x.id)));
    shownDecisions = decisions.filter((d) => !(d.stage === 'manager' && d.decision === 'rejected'));
    for (const x of history) if (x.transition_code === 'manager_reject') x.reason = null;
    for (const x of shownSubs) { x.submitted_by = null; x.submitted_by_name = rbac.CREATIVE_TEAM; x.metrics = []; }
    for (const x of shownSubs) { // item 25: only what the manager shared (NULL on old rows = shared)
      const d = decisions.find((y) => y.stage === 'manager' && y.decision === 'approved' && Number(y.submission_id) === Number(x.id)) || {};
      if (d.share_link === 0 || d.share_link === '0') x.link = null;
      if (d.share_note === 0 || d.share_note === '0') x.comments = null;
    }
    for (const x of assignments) { x.assignee_user_id = null; x.assignee_name = rbac.CREATIVE_TEAM; }
    for (const x of history) if (x.actor_role_code === 'ARTIST') { x.actor_user_id = null; x.actor_name = rbac.CREATIVE_TEAM; }
    for (const x of history) { x.given_to = null; x.taken_from = null; x.first_by = null; }
  }
  // an artist who worked on it before keeps read access (user 2026-12-08): say who has it now
  const mineRows = assignments.filter((a) => Number(a.assignee_user_id) === Number(user.id));
  const nowWith = assignments.filter((a) => ['PENDING', 'ACCEPTED'].includes(a.status)).pop();
  const myPart = !mineRows.length ? null : mineRows.some((a) => ['PENDING', 'ACCEPTED'].includes(a.status)) ? 'current' : 'former';
  const nowWithName = myPart === 'former' && nowWith ? nowWith.assignee_name : null;
  // user 2026-12-08: a teammate's project not handed over to me = view + comment only
  const viewOnly = g.role_code === 'PMT' && !g.cover && Number(wr.requester_user_id) !== Number(user.id)
    && !(await rbac.coveredRequesters(user)).includes(Number(wr.requester_user_id));
  const hideNames = await rbac.hidesArtists(user);
  const rawFile = await require('./rawFile.service').forTask(task, { creative: !hideNames, hideNames }); // item 49
  const lk = require('./links.service'); // item 73: linked work
  const waitsFor = await lk.waitsFor(task.id); const unlocksTasks = await lk.unlocks(task.id);
  return { ...task, ...names, raw_file: rawFile, waits_for: waitsFor, unlocks: unlocksTasks, waiting: waitsFor.some((l) => !l.done), kind: Number(task.current_revision_no) > 1 ? 'change' : 'task', request_no: wr.request_no, request_title: wr.title, request_id: wr.id, request_public_id: wr.public_id, request_due_date: wr.due_date ? String(wr.due_date).slice(0, 10) : null, pinned: Boolean(pinned), view_only: viewOnly,
    delegated: Number(task.handling_division_id) !== Number(wr.handling_division_id), project_division_id: wr.handling_division_id,
    can_delegate: canDelegate, can_assign: canAssign,
    // item 30: planned stays as planned; actual = system times. PMT: first delivery = first FORWARDED version (flow rule)
    dates: datesOf(task, history, shownSubs, assignments, shownDecisions), my_part: myPart, now_with: nowWithName, revisions, submissions: shownSubs, decisions: shownDecisions, assignments, history, changes };
}

// people a manager can assign tasks of this work request to (same rule as checkAssignee:
// an active user with task.accept covering the handling division (artists, leads, managers, also the manager themself:
// user 2026-12-11 "apni team ke sab ko de sakte"); admin roles left out),
// with their open task count so the manager can pick someone free.
async function assignees(user, wrId, q = {}) {
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(wrId) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [wrId, user.tenantId]);
  if (!wr) throw E.notFound('Work request');
  let taskId = null; let div = wr.handling_division_id; let rec = wrs.scopeOf(wr);
  if (q.taskId) {
    const tk = await one('SELECT id, handling_division_id FROM tasks WHERE id = ? AND work_request_id = ? AND deleted_at IS NULL', [Number(q.taskId), wr.id]);
    // item 26: a delegated task takes artists of its own division, picked by its task manager
    if (tk) { taskId = tk.id; div = tk.handling_division_id; rec = wrs.taskScope(wr, tk, false); }
  }
  await rbac.authorize(user, 'task.assign', rec, { resourceType: 'work_request', resourceId: wr.id });
  const items = await select(
    `SELECT u.id, u.name, u.email,
            (SELECT COUNT(*) FROM task_assignments ta JOIN tasks tk ON tk.id = ta.task_id
              WHERE ta.assignee_user_id = u.id AND ta.status IN ('PENDING','ACCEPTED') AND tk.deleted_at IS NULL
                AND tk.status NOT IN ('COMPLETED','CANCELLED')) AS open_tasks,
            ${require('./cover.service').ON_LEAVE('u.id')} AS on_leave, (u.id = ?) AS is_me,
            (SELECT r2.code FROM user_role_scopes g2 JOIN roles r2 ON r2.id = g2.role_id
              WHERE g2.user_id = u.id AND g2.revoked_at IS NULL AND r2.code IN ('MANAGER','CREATIVE_LEAD','ARTIST')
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
      ORDER BY is_last DESC, worked_on DESC, on_leave, open_tasks, u.name`, [user.id, div, div, ...(taskId ? [taskId, taskId, taskId] : []), user.tenantId, div, div]);
  // picker: who did this task before comes first, who is on leave today is marked (user 2026-12-08)
  return { items: items.map((x) => ({ ...x, open_tasks: Number(x.open_tasks), on_leave: Boolean(Number(x.on_leave)),
    worked_on: Boolean(Number(x.worked_on)), has_it_now: Boolean(Number(x.has_it_now)), is_me: Boolean(Number(x.is_me)),
    is_last: Boolean(Number(x.is_last)) })) }; // item 92: who did the last round (task or change) of this task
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
            ${require('./cover.service').ON_LEAVE('u.id')} AS on_leave
       FROM users u
       JOIN user_role_scopes g ON g.user_id = u.id AND g.revoked_at IS NULL AND g.scope_type = 'division'
        AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))
       JOIN roles r ON r.id = g.role_id AND r.status = 'active' AND r.code NOT IN ('PLATFORM_ADMIN','TENANT_ADMIN')
       JOIN role_permissions rp ON rp.role_id = r.id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'task.assign'
       JOIN divisions d ON d.id = g.scope_id AND d.id <> ?
        AND d.department_id <=> (SELECT department_id FROM divisions WHERE id = ?)
      WHERE u.tenant_id = ? AND u.status = 'active' AND u.deleted_at IS NULL
      ORDER BY d.name, on_leave, open_tasks, u.name`, [wr.handling_division_id, wr.handling_division_id, user.tenantId]);
  return { items: rows.map((x) => ({ ...x, open_tasks: Number(x.open_tasks), on_leave: Boolean(Number(x.on_leave)) })) };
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
      const r = await transition(user, tk.id, 'manager_approve', { rowVersion: it.rowVersion, ...(it.share ? { share: it.share } : {}), ...(it.rawAvailable === true ? { rawAvailable: true } : {}) });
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

module.exports = { taskTypes, divisionTaskTypes, roundStarted, COMPLEXITY, setComplexity, remove, create, transition, list, get, assignees, taskManagers, forwardMany, submitForm };
