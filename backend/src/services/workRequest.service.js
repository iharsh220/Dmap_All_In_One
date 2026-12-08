'use strict';
/*
 * Work requests: PMT raises -> handling division manager accepts / defers /
 * rejects -> tasks -> completed automatically when every task is done.
 */
const crypto = require('crypto');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const wf = require('./workflow.service');
const rbac = require('./rbac.service');
const myTurn = require('./myTurn.service');
const seq = require('./sequence.service');
const audit = require('./audit.service');

const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const DEFER_REASONS = ['insufficient_details', 'incorrect_request_type', 'other'];
const label = (wr) => `${wr.request_no} ${wr.title}`.slice(0, 255);
const scopeOf = (wr) => ({ tenant_id: wr.tenant_id, requester_division_id: wr.requester_division_id,
  handling_division_id: wr.handling_division_id, project_id: wr.project_id });

async function lock(t, user, id) {
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ?
                          AND deleted_at IS NULL FOR UPDATE`, [id, user.tenantId], t);
  if (!wr) throw E.notFound('Work request');
  return wr;
}

function validateCreate(b) {
  const errors = [];
  if (!String(b.title || '').trim()) errors.push('title is required');
  if (!String(b.description || '').trim()) errors.push('description is required');
  if (!Number(b.requestTypeId)) errors.push('requestTypeId is required');
  if (!Number(b.requesterDivisionId)) errors.push('requesterDivisionId is required');
  if (b.priority && !PRIORITIES.includes(b.priority)) errors.push(`priority must be one of ${PRIORITIES.join(', ')}`);
  if (b.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(b.dueDate)) errors.push('dueDate must be YYYY-MM-DD');
  if (errors.length) throw E.badRequest('Invalid work request', errors);
}

async function create(user, b) {
  validateCreate(b);
  return tx(async (t) => {
    const rt = await one("SELECT id FROM request_types WHERE id = ? AND tenant_id = ? AND status = 'active'", [b.requestTypeId, user.tenantId], t);
    if (!rt) throw E.badRequest('Unknown or inactive request type');
    const divs = (await select('SELECT division_id FROM request_type_divisions WHERE request_type_id = ? AND tenant_id = ?',
      [b.requestTypeId, user.tenantId], t)).map((r) => Number(r.division_id));
    if (!divs.length) throw E.unprocessable('No creative division handles this request type');
    const handling = b.handlingDivisionId ? Number(b.handlingDivisionId) : divs[0];
    if (!divs.includes(handling)) throw E.badRequest('handlingDivisionId does not handle this request type');
    if (b.projectTypeId) {
      const pt = await one('SELECT 1 AS ok FROM request_type_project_types WHERE request_type_id = ? AND project_type_id = ?',
        [b.requestTypeId, b.projectTypeId], t);
      if (!pt) throw E.badRequest('projectTypeId does not belong to this request type');
    }
    const draft = b.draft === true;
    const scopeRecord = { tenant_id: user.tenantId, requester_division_id: Number(b.requesterDivisionId), handling_division_id: handling, project_id: b.projectId || null };
    const { tr, grant } = await wf.resolve(t, { user, entityType: 'work_request', code: draft ? 'save_draft' : 'create', from: null, scopeRecord });

    const requestNo = await seq.next(t, user.tenantId, 'work_request', 'WR');
    const row = {
      tenant_id: user.tenantId, public_id: crypto.randomUUID(), request_no: requestNo, requester_user_id: user.id,
      requester_division_id: scopeRecord.requester_division_id, handling_division_id: handling, project_id: b.projectId || null,
      request_type_id: Number(b.requestTypeId), project_type_id: b.projectTypeId || null, title: String(b.title).trim().slice(0, 255),
      brand: b.brand || null, description: String(b.description), brief: b.brief || null, priority: b.priority || 'medium',
      status: tr.to_state, requested_at: draft ? null : new Date(), due_date: b.dueDate || null, remarks: b.remarks || null,
      row_version: 1, created_by: user.id, updated_by: user.id,
    };
    const id = await insert('work_requests', row, t);
    const wr = { ...row, id };
    await wf.record(t, { user, tr, grant, entityType: 'work_request', entityId: id, entityPublicId: row.public_id,
      entityLabel: label(wr), from: null, version: 1, workRequest: wr, divisionId: handling,
      after: { request_no: requestNo, title: row.title, request_type_id: row.request_type_id, handling_division_id: handling } });
    return { id, publicId: row.public_id, requestNo, status: tr.to_state, rowVersion: 1 };
  });
}

// cancel every open task of a request (request cancelled)
async function cascadeCancelTasks(t, user, wr, reason) {
  const tasks = await select(`SELECT * FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL
                               AND status NOT IN ('COMPLETED','CANCELLED') FOR UPDATE`, [wr.id], t);
  for (const task of tasks) {
    await wf.apply(t, { user, system: true, entityType: 'task', row: task, code: 'cancel', reason,
      workRequest: wr, entityLabel: `${task.task_no} ${task.title}`, divisionId: task.handling_division_id,
      handler: async () => {
        await exec(`UPDATE task_assignments SET status = 'RELEASED', released_at = UTC_TIMESTAMP(3), released_by = ?, release_reason = ?
                     WHERE task_id = ? AND status IN ('PENDING','ACCEPTED')`, [user.id, 'work request cancelled', task.id], t);
        return { patch: { cancelled_at: new Date(), cancel_reason: reason }, metadata: { cascade: 'work_request_cancelled' } };
      } });
  }
  return tasks.length;
}

async function transition(user, id, code, body = {}) {
  return tx(async (t) => {
    const wr = await lock(t, user, id);
    const reason = body.reason ? String(body.reason).trim() : null;
    const handlers = {
      submit_draft: async () => ({ patch: { requested_at: new Date() } }),
      accept: async () => {
        await exec(`INSERT IGNORE INTO work_request_managers (tenant_id, work_request_id, manager_user_id, division_id, assigned_by)
                    VALUES (?, ?, ?, ?, ?)`, [wr.tenant_id, wr.id, user.id, wr.handling_division_id, user.id], t);
        return { patch: { accepted_at: new Date() }, after: { manager_user_id: user.id } };
      },
      defer: async () => {
        const r = DEFER_REASONS.includes(body.deferReason) ? body.deferReason : 'other';
        await insert('work_request_deferrals', { tenant_id: wr.tenant_id, work_request_id: wr.id, deferred_by: user.id, reason: r, message: reason }, t);
        return { metadata: { defer_reason: r } };
      },
      resubmit: async () => {
        await exec(`UPDATE work_request_deferrals SET resubmitted_at = UTC_TIMESTAMP(3), resubmitted_by = ?, resubmission_count = resubmission_count + 1
                     WHERE work_request_id = ? AND resubmitted_at IS NULL`, [user.id, wr.id], t);
        return { patch: { requested_at: new Date() } };
      },
      reject: async () => ({ patch: { cancel_reason: reason } }),
      cancel: async () => {
        const n = await cascadeCancelTasks(t, user, wr, reason);
        return { patch: { cancelled_at: new Date(), cancel_reason: reason }, metadata: { tasks_cancelled: n } };
      },
    };
    if (!handlers[code]) throw E.unprocessable(`Unknown action "${code}"`, 'INVALID_TRANSITION');
    return wf.apply(t, { user, entityType: 'work_request', row: wr, code, rowVersion: body.rowVersion, reason,
      scopeRecord: scopeOf(wr), workRequest: wr, entityLabel: label(wr), divisionId: wr.handling_division_id,
      handler: handlers[code] });
  });
}

// system moves: start (first task), complete (all tasks done), reopen (change on completed task)
async function systemSync(t, user, wrId) {
  const wr = await one('SELECT * FROM work_requests WHERE id = ? FOR UPDATE', [wrId], t);
  const [{ open, done, total }] = await select(
    `SELECT SUM(status NOT IN ('COMPLETED','CANCELLED')) AS open, SUM(status = 'COMPLETED') AS done, COUNT(*) AS total
       FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL`, [wrId], t);
  let code = null;
  if (wr.status === 'MANAGER_ACCEPTED' && Number(total) > 0) code = 'start';
  else if (wr.status === 'IN_PROGRESS' && Number(open) === 0 && Number(done) > 0) code = 'complete';
  else if (wr.status === 'COMPLETED' && Number(open) > 0) code = 'reopen';
  if (!code) return null;
  return wf.apply(t, { user, system: true, entityType: 'work_request', row: wr, code, workRequest: wr,
    entityLabel: label(wr), divisionId: wr.handling_division_id,
    handler: async () => ({ patch: code === 'complete' ? { completed_at: new Date() } : code === 'reopen' ? { completed_at: null } : {},
      metadata: { triggered_by_user_id: user.id } }) });
}

// Default order (D-031 / D-032): my pins, then waiting for me, then open, then latest activity.
// ?sort=newest = plain newest first. Filters: status, mine (I raised it), turn=mine, pinned=true, q (search).
async function list(user, q = {}) {
  const f = await rbac.scopeFilter(user, 'work_request.view', 'wr');
  const turn = await myTurn.workRequest(user, 'wr');
  const pinSql = "EXISTS (SELECT 1 FROM user_pins up WHERE up.user_id = ? AND up.entity_type = 'work_request' AND up.entity_id = wr.id)";
  const where = ['wr.tenant_id = ?', 'wr.deleted_at IS NULL', f.sql];
  const params = [user.tenantId, ...f.params];
  if (q.status) { where.push('wr.status = ?'); params.push(String(q.status)); }
  if (q.mine === 'true') { where.push('wr.requester_user_id = ?'); params.push(user.id); }
  if (q.turn === 'mine') { where.push(`${turn.sql} = 1`); params.push(...turn.params); }
  if (q.pinned === 'true') { where.push(pinSql); params.push(user.id); }
  if (q.q) { where.push('MATCH(wr.title, wr.brand, wr.description) AGAINST (? IN BOOLEAN MODE)'); params.push(String(q.q).slice(0, 100)); }
  const limit = Math.min(Number(q.limit) || 50, 200);
  const offset = Math.max(Number(q.offset) || 0, 0);
  const order = q.sort === 'newest' ? 'wr.id DESC'
    : "pinned DESC, my_turn DESC, wr.status NOT IN ('COMPLETED','REJECTED','CANCELLED') DESC, wr.updated_at DESC, wr.id DESC";
  const rows = await select(
    `SELECT wr.id, wr.public_id, wr.request_no, wr.title, wr.status, wr.priority, wr.due_date, wr.row_version,
            wr.requester_user_id, u.name AS requester_name, wr.requester_division_id, wr.handling_division_id,
            hd.name AS handling_division, wr.request_type_id, rt.name AS request_type, wr.created_at, wr.updated_at,
            ws.label AS status_label, ws.waiting_on, ${pinSql} AS pinned, ${turn.sql} AS my_turn
       FROM work_requests wr
       LEFT JOIN users u ON u.id = wr.requester_user_id
       LEFT JOIN divisions hd ON hd.id = wr.handling_division_id
       LEFT JOIN request_types rt ON rt.id = wr.request_type_id
       LEFT JOIN workflow_states ws ON ws.entity_type = 'work_request' AND ws.code = wr.status
      WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, [user.id, ...turn.params, ...params, limit, offset]);
  const [{ n }] = await select(`SELECT COUNT(*) AS n FROM work_requests wr WHERE ${where.join(' AND ')}`, params);
  const items = rows.map((r) => ({ ...r, pinned: Boolean(Number(r.pinned)), my_turn: Boolean(Number(r.my_turn)) }));
  return { items, total: Number(n), limit, offset };
}

async function get(user, id) {
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [id, user.tenantId]);
  if (!wr) throw E.notFound('Work request');
  const g = await rbac.authorize(user, 'work_request.view', scopeOf(wr), { resourceType: 'work_request', resourceId: wr.id });
  const [tasks, managers, history, [names], pinned] = await Promise.all([
    select(`SELECT t.id, t.public_id, t.task_no, t.title, t.status, t.current_revision_no, t.deadline, t.row_version, au.name AS assignee_name
              FROM tasks t LEFT JOIN task_assignments ta ON ta.task_id = t.id AND ta.status IN ('PENDING','ACCEPTED')
              LEFT JOIN users au ON au.id = ta.assignee_user_id
             WHERE t.work_request_id = ? AND t.deleted_at IS NULL ORDER BY t.id`, [wr.id]),
    select(`SELECT m.manager_user_id, u.name, m.assigned_at FROM work_request_managers m JOIN users u ON u.id = m.manager_user_id
             WHERE m.work_request_id = ? AND m.released_at IS NULL`, [wr.id]),
    select(`SELECT sh.from_status, sh.to_status, sh.transition_code, sh.actor_user_id, u.name AS actor_name, sh.actor_role_code, sh.reason, sh.occurred_at
              FROM status_history sh LEFT JOIN users u ON u.id = sh.actor_user_id
             WHERE sh.entity_type = 'work_request' AND sh.entity_id = ? ORDER BY sh.id`, [wr.id]),
    select(`SELECT ru.name AS requester_name, rd.name AS requester_division, hd.name AS handling_division,
                   rt.name AS request_type, pt.name AS project_type
              FROM work_requests w LEFT JOIN users ru ON ru.id = w.requester_user_id
              LEFT JOIN divisions rd ON rd.id = w.requester_division_id LEFT JOIN divisions hd ON hd.id = w.handling_division_id
              LEFT JOIN request_types rt ON rt.id = w.request_type_id LEFT JOIN project_types pt ON pt.id = w.project_type_id
             WHERE w.id = ?`, [wr.id]),
    one("SELECT 1 AS p FROM user_pins WHERE user_id = ? AND entity_type = 'work_request' AND entity_id = ?", [user.id, wr.id]),
  ]);
  await audit.logSafe('DATA.WORK_REQUEST_VIEWED', { resourceType: 'work_request', resourceId: wr.id, roleCode: g.role_code,
    divisionId: wr.handling_division_id, workRequestId: wr.id });
  return { ...wr, ...names, pinned: Boolean(pinned), tasks, managers, history };
}

module.exports = { create, transition, list, get, lock, systemSync, scopeOf, label };
