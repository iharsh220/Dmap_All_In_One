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

async function lockTask(t, user, id) {
  const task = await one(`SELECT * FROM tasks WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ?
                            AND deleted_at IS NULL FOR UPDATE`, [id, user.tenantId], t);
  if (!task) throw E.notFound('Task');
  return task;
}

// assignee must be an active user who can accept tasks in the handling division
async function checkAssignee(t, tenantId, userId, wr) {
  const u = await one("SELECT id, tenant_id, name FROM users WHERE id = ? AND tenant_id = ? AND status = 'active' AND deleted_at IS NULL",
    [userId, tenantId], t);
  if (!u) throw E.badRequest('Assignee is not an active user');
  try {
    await rbac.authorize({ id: u.id, tenantId }, 'task.accept', wrs.scopeOf(wr), { t });
  } catch (_) { throw E.badRequest('Assignee has no artist access to the handling division'); }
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

async function create(user, wrId, b) {
  const errors = [];
  if (!String(b.title || '').trim()) errors.push('title is required');
  if (!Number(b.taskTypeId)) errors.push('taskTypeId is required');
  for (const k of ['deadline', 'startDate', 'endDate']) if (b[k] && !DATE.test(b[k])) errors.push(`${k} must be YYYY-MM-DD`);
  if (errors.length) throw E.badRequest('Invalid task', errors);

  return tx(async (t) => {
    const wr = await wrs.lock(t, user, wrId);
    if (!['MANAGER_ACCEPTED', 'IN_PROGRESS'].includes(wr.status)) {
      throw E.unprocessable(`Tasks can be added only after the request is accepted (now ${wr.status})`);
    }
    const tt = await one("SELECT id FROM task_types WHERE id = ? AND tenant_id = ? AND status = 'active'", [b.taskTypeId, user.tenantId], t);
    if (!tt) throw E.badRequest('Unknown or inactive task type');
    const code = b.assigneeUserId ? 'create_assign' : 'create_unassigned';
    const { tr, grant } = await wf.resolve(t, { user, entityType: 'task', code, from: null, scopeRecord: wrs.scopeOf(wr) });
    if (b.assigneeUserId) await checkAssignee(t, user.tenantId, Number(b.assigneeUserId), wr);

    const taskNo = await seq.next(t, user.tenantId, 'task', 'TK');
    const row = {
      tenant_id: user.tenantId, public_id: crypto.randomUUID(), task_no: taskNo, work_request_id: wr.id,
      handling_division_id: wr.handling_division_id, request_type_id: wr.request_type_id, task_type_id: Number(b.taskTypeId),
      title: String(b.title).trim().slice(0, 255), description: b.description || null, status: tr.to_state,
      current_revision_no: 1, responsible_manager_id: user.id, quantity: Number(b.quantity) || 0, link: b.link || null,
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
    // the creating manager is a manager of the request
    await exec(`INSERT IGNORE INTO work_request_managers (tenant_id, work_request_id, manager_user_id, division_id, assigned_by)
                VALUES (?, ?, ?, ?, ?)`, [wr.tenant_id, wr.id, user.id, wr.handling_division_id, user.id], t);

    await wf.record(t, { user, tr, grant, entityType: 'task', entityId: id, entityPublicId: row.public_id, entityLabel: label(task),
      from: null, version: 1, workRequest: wr, task, divisionId: wr.handling_division_id,
      after: { task_no: taskNo, title: row.title, task_type_id: row.task_type_id, assignee_user_id: b.assigneeUserId || null } });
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
    const decide = async (stage, decision, changeRequestId) => insert('review_decisions', {
      tenant_id: task.tenant_id, task_id: task.id, revision_id: task.current_revision_id,
      submission_id: await currentSubmission(), work_request_id: wr.id, stage, decision, reason,
      reviewer_user_id: user.id, change_request_id: changeRequestId || null, idempotency_key: body.idempotencyKey || null,
    }, t);

    // opens change request + revision R(n+1); used by pmt_request_changes and post_completion_change
    const openChange = async (origin, withDecision) => {
      const revNo = Number(task.current_revision_no) + 1;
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
      await checkAssignee(t, task.tenant_id, Number(body.assigneeUserId), wr);
      await releaseActive(t, task.id, user.id, reason || code);
      await newAssignment(t, task, task.current_revision_id, Number(body.assigneeUserId), user.id);
      return { after: { assignee_user_id: Number(body.assigneeUserId) } };
    };

    const handlers = {
      assign, reassign: assign,
      assign_change: async () => {
        const out = await assign();
        const cr = await openCR();
        if (cr) await exec("UPDATE change_requests SET status = 'IN_PROGRESS', row_version = row_version + 1 WHERE id = ?", [cr.id], t);
        return { ...out, changeRequestId: cr && cr.id };
      },
      artist_accept: async () => {
        await exec("UPDATE task_assignments SET status = 'ACCEPTED', accepted_at = UTC_TIMESTAMP(3) WHERE id = ?", [assignment.id], t);
        return {};
      },
      artist_decline: async () => {
        await exec("UPDATE task_assignments SET status = 'DECLINED', declined_at = UTC_TIMESTAMP(3), decline_reason = ? WHERE id = ?",
          [String(reason).slice(0, 500), assignment.id], t);
        return {};
      },
      start: async () => ({ patch: { start_date: task.start_date || new Date().toISOString().slice(0, 10) } }),
      submit: async () => {
        const [{ n }] = await select('SELECT COALESCE(MAX(submission_no), 0) + 1 AS n FROM submissions WHERE revision_id = ?', [task.current_revision_id], t);
        const subId = await insert('submissions', { tenant_id: task.tenant_id, public_id: crypto.randomUUID(), task_id: task.id,
          revision_id: task.current_revision_id, work_request_id: wr.id, submission_no: n,
          version_label: `R${task.current_revision_no}.S${n}`, submitted_by: user.id, comments: body.comment || null,
          link: body.link || null, idempotency_key: body.idempotencyKey || null }, t);
        return { patch: { current_submission_id: subId }, after: { submission: `R${task.current_revision_no}.S${n}` },
          result: { submissionId: subId, versionLabel: `R${task.current_revision_no}.S${n}` } };
      },
      manager_approve: async () => ({ result: { decisionId: await decide('manager', 'approved') } }),
      manager_reject: async () => ({ result: { decisionId: await decide('manager', 'rejected') } }),
      pmt_approve: async () => {
        const decisionId = await decide('pmt', 'approved');
        await exec("UPDATE task_revisions SET status = 'completed', closed_at = UTC_TIMESTAMP(3) WHERE id = ?", [task.current_revision_id], t);
        await exec("UPDATE task_assignments SET status = 'COMPLETED' WHERE task_id = ? AND status IN ('PENDING','ACCEPTED')", [task.id], t);
        const cr = await openCR();
        if (cr) await exec("UPDATE change_requests SET status = 'RESOLVED', resolved_at = UTC_TIMESTAMP(3), row_version = row_version + 1 WHERE id = ?", [cr.id], t);
        syncRequest = true;
        return { patch: { completed_at: new Date() }, changeRequestId: cr && cr.id, result: { decisionId } };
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
      resume: async () => ({ patch: { status_before_hold: null } }),
      cancel: async () => {
        await releaseActive(t, task.id, user.id, reason);
        await exec("UPDATE task_revisions SET status = 'cancelled', closed_at = UTC_TIMESTAMP(3) WHERE id = ? AND status = 'open'", [task.current_revision_id], t);
        syncRequest = true;
        return { patch: { cancelled_at: new Date(), cancel_reason: reason } };
      },
    };
    if (!handlers[code]) throw E.unprocessable(`Unknown action "${code}"`, 'INVALID_TRANSITION');

    const result = await wf.apply(t, { user, entityType: 'task', row: task, code, rowVersion: body.rowVersion, reason,
      to: code === 'resume' ? (row) => row.status_before_hold : undefined,
      scopeRecord: wrs.scopeOf(wr), workRequest: wr, entityLabel: label(task), divisionId: task.handling_division_id,
      handler: handlers[code] });
    if (syncRequest) await wrs.systemSync(t, user, wr.id);
    return result;
  });
}

// Default order (D-031 / D-032): my pins, then waiting for me, then open, then latest activity.
// ?sort=newest = plain newest first. Filters: status, workRequestId, mine (assigned to me), turn=mine, pinned=true.
async function list(user, q = {}) {
  const f = await rbac.scopeFilter(user, 'task.view', 'wr', { artistTaskAlias: 't' });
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
  const limit = Math.min(Number(q.limit) || 50, 200);
  const offset = Math.max(Number(q.offset) || 0, 0);
  const order = q.sort === 'newest' ? 't.id DESC'
    : "pinned DESC, my_turn DESC, t.status NOT IN ('COMPLETED','CANCELLED') DESC, t.updated_at DESC, t.id DESC";
  const rows = await select(
    `SELECT t.id, t.public_id, t.task_no, t.title, t.status, t.current_revision_no, t.deadline, t.row_version,
            t.work_request_id, wr.request_no, wr.title AS request_title, t.updated_at, ws.label AS status_label, ws.waiting_on,
            ta.assignee_user_id, au.name AS assignee_name, ${pinSql} AS pinned, ${turn.sql} AS my_turn
       FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id
       LEFT JOIN workflow_states ws ON ws.entity_type = 'task' AND ws.code = t.status
       LEFT JOIN task_assignments ta ON ta.task_id = t.id AND ta.status IN ('PENDING','ACCEPTED')
       LEFT JOIN users au ON au.id = ta.assignee_user_id
      WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, [user.id, ...turn.params, ...params, limit, offset]);
  const [{ n }] = await select(`SELECT COUNT(*) AS n FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id WHERE ${where.join(' AND ')}`, params);
  const items = rows.map((r) => ({ ...r, pinned: Boolean(Number(r.pinned)), my_turn: Boolean(Number(r.my_turn)) }));
  return { items, total: Number(n), limit, offset };
}

async function get(user, id) {
  const task = await one(`SELECT * FROM tasks WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [id, user.tenantId]);
  if (!task) throw E.notFound('Task');
  const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id]);
  const g = await rbac.authorize(user, 'task.view', wrs.scopeOf(wr), { resourceType: 'task', resourceId: task.id });
  if (g.role_code === 'ARTIST' && !['tenant', 'platform'].includes(g.scope_type)) {
    const mine = await one('SELECT 1 AS ok FROM task_assignments WHERE task_id = ? AND assignee_user_id = ? LIMIT 1', [task.id, user.id]);
    if (!mine) throw E.forbidden('Not your task', { code: 'SECURITY.SCOPE_VIOLATION', resourceType: 'task', resourceId: task.id });
  }
  const [revisions, submissions, decisions, assignments, history, [names], pinned] = await Promise.all([
    select('SELECT id, revision_no, origin, status, deadline, opened_at, closed_at FROM task_revisions WHERE task_id = ? ORDER BY revision_no', [task.id]),
    select(`SELECT s.id, s.revision_id, s.submission_no, s.version_label, s.submitted_by, u.name AS submitted_by_name, s.comments, s.link, s.submitted_at
              FROM submissions s LEFT JOIN users u ON u.id = s.submitted_by WHERE s.task_id = ? ORDER BY s.id`, [task.id]),
    select(`SELECT d.id, d.submission_id, d.stage, d.decision, d.reason, d.reviewer_user_id, u.name AS reviewer_name, d.change_request_id, d.decided_at
              FROM review_decisions d LEFT JOIN users u ON u.id = d.reviewer_user_id WHERE d.task_id = ? ORDER BY d.id`, [task.id]),
    select(`SELECT a.id, a.revision_id, a.assignee_user_id, u.name AS assignee_name, a.status, a.assigned_at, a.accepted_at, a.released_at
              FROM task_assignments a LEFT JOIN users u ON u.id = a.assignee_user_id WHERE a.task_id = ? ORDER BY a.id`, [task.id]),
    select(`SELECT sh.from_status, sh.to_status, sh.transition_code, sh.actor_user_id, u.name AS actor_name, sh.actor_role_code, sh.reason, sh.occurred_at
              FROM status_history sh LEFT JOIN users u ON u.id = sh.actor_user_id WHERE sh.entity_type = 'task' AND sh.entity_id = ? ORDER BY sh.id`, [task.id]),
    select(`SELECT tt.name AS task_type, hd.name AS handling_division FROM tasks x LEFT JOIN task_types tt ON tt.id = x.task_type_id
              LEFT JOIN divisions hd ON hd.id = x.handling_division_id WHERE x.id = ?`, [task.id]),
    one("SELECT 1 AS p FROM user_pins WHERE user_id = ? AND entity_type = 'task' AND entity_id = ?", [user.id, task.id]),
  ]);
  await audit.logSafe('DATA.TASK_VIEWED', { resourceType: 'task', resourceId: task.id, roleCode: g.role_code,
    divisionId: task.handling_division_id, workRequestId: wr.id, taskId: task.id });
  return { ...task, ...names, request_no: wr.request_no, request_title: wr.title, request_id: wr.id, pinned: Boolean(pinned), revisions, submissions, decisions, assignments, history };
}

// people a manager can assign tasks of this work request to (same rule as checkAssignee:
// an active user with task.accept covering the handling division; admin roles left out),
// with their open task count so the manager can pick someone free.
async function assignees(user, wrId) {
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(wrId) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [wrId, user.tenantId]);
  if (!wr) throw E.notFound('Work request');
  await rbac.authorize(user, 'task.assign', wrs.scopeOf(wr), { resourceType: 'work_request', resourceId: wr.id });
  const items = await select(
    `SELECT u.id, u.name, u.email,
            (SELECT COUNT(*) FROM task_assignments ta JOIN tasks tk ON tk.id = ta.task_id
              WHERE ta.assignee_user_id = u.id AND ta.status IN ('PENDING','ACCEPTED') AND tk.deleted_at IS NULL
                AND tk.status NOT IN ('COMPLETED','CANCELLED')) AS open_tasks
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
      ORDER BY open_tasks, u.name`, [user.tenantId, wr.handling_division_id, wr.handling_division_id]);
  return { items: items.map((x) => ({ ...x, open_tasks: Number(x.open_tasks) })) };
}

module.exports = { create, transition, list, get, assignees };
