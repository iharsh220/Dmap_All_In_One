'use strict';
/*
 * Item 160 (user 2026-12-23): a change raised by the manager on work that went to the requester.
 * - The requester of the project must say whether it is genuine. Until then a window that cannot be closed opens on
 *   every page (GET /me/change-checks). Work on the change may start at once.
 * - Genuine: logged, the managers are told.
 * - Not genuine (reason required): if nobody started the change yet, it is cancelled at once (withdraw_change, the
 *   task goes back to how it was). If the work started, the managers + Creative Heads are told and the manager decides:
 *   continue (logged, the requester is told) or cancel (stop_change, also after the start).
 * Everything goes to the audit log + the task timeline.
 */
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const ctx = require('../utils/context');
const audit = require('./audit.service');
const rbac = require('./rbac.service');
const wrs = require('./workRequest.service');
const tasks = require('./task.service');
const notify = require('./notify.service');
const changes = require('./change.service');

const NOT_STARTED = ['CHANGES_REQUESTED', 'CHANGE_ACCEPTED', 'ASSIGNED', 'ARTIST_ACCEPTED'];
const STARTED = ['IN_PROGRESS', 'MANAGER_REVIEW', 'MANAGER_REWORK'];
const label = (task) => `${task.task_no} ${task.title}`.slice(0, 255);

// the manager-raised changes waiting for my answer (I am the requester of the project)
async function pending(user) {
  const rows = await select(`SELECT c.id, c.public_id, c.change_no, c.reason, c.description, c.link, c.created_at AS raised_at, u.name AS raised_by_name,
          t.id AS task_id, t.public_id AS task_public_id, t.task_no, t.title AS task_title, r.revision_no,
          wr.request_no, wr.title AS request_title,
          (SELECT GROUP_CONCAT(ct.name ORDER BY ct.name SEPARATOR '||') FROM change_request_types x JOIN change_types ct ON ct.id = x.change_type_id
            WHERE x.change_request_id = c.id) AS types
       FROM change_requests c JOIN tasks t ON t.id = c.task_id JOIN work_requests wr ON wr.id = c.work_request_id
       JOIN task_revisions r ON r.id = c.revision_id JOIN users u ON u.id = c.requested_by
      WHERE c.tenant_id = ? AND c.requester_check = 'waiting' AND c.deleted_at IS NULL AND wr.requester_user_id = ?
        AND t.deleted_at IS NULL AND wr.deleted_at IS NULL
      ORDER BY c.id`, [user.tenantId, user.id]);
  return { items: rows.map((x) => ({ ...x, types: x.types ? String(x.types).split('||') : [], number: Number(x.revision_no) - 1,
    path: changes.pathOf(x.task_public_id, x.revision_no, x.public_id) })) };
}

const step = (t, { user, g, task, wr, code, reason, metadata }) => insert('status_history', { tenant_id: task.tenant_id, entity_type: 'task', entity_id: task.id,
  work_request_id: wr.id, division_id: task.handling_division_id, from_status: task.status, to_status: task.status, transition_code: code,
  actor_user_id: user.id, actor_type: 'user', actor_role_code: (g && g.role_code) || null, actor_scope_type: (g && g.scope_type) || null, actor_scope_id: (g && g.scope_id) || null,
  reason: String(reason || '').slice(0, 2000) || null, metadata, correlation_id: ctx.get().correlationId || null }, t);

async function load(t, user, changeId) {
  const ref = await changes.find(user, changeId, t);
  const cr = await one('SELECT * FROM change_requests WHERE id = ? FOR UPDATE', [ref.id], t);
  const task = await one('SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL', [cr.task_id], t);
  const wr = await one('SELECT * FROM work_requests WHERE id = ?', [cr.work_request_id], t);
  if (!task || !wr) throw E.notFound('Change');
  return { cr, task, wr };
}

// is the change still open on the task, and did anybody start it?
async function where(t, cr, task) {
  const current = Number(task.current_revision_id) === Number(cr.revision_id) && ['OPEN', 'ACCEPTED', 'IN_PROGRESS'].includes(cr.status);
  const started = Boolean(await one(`SELECT 1 AS x FROM status_history h JOIN task_revisions r ON r.id = ?
      WHERE h.entity_type = 'task' AND h.entity_id = ? AND h.transition_code IN ('start','auto_start') AND h.occurred_at >= r.opened_at LIMIT 1`, [cr.revision_id, task.id], t));
  return { current, started };
}

// POST /changes/:changeId/requester-check { answer: 'genuine' | 'not_genuine', reason }
async function answer(user, changeId, b = {}) {
  const ans = String(b.answer || '');
  if (!['genuine', 'not_genuine'].includes(ans)) throw E.badRequest('Please choose Yes or No', ['answer must be genuine or not_genuine']);
  const why = String(b.reason || '').trim().slice(0, 500);
  if (ans === 'not_genuine' && !why) throw E.badRequest('Please write why this change is not needed', ['reason is required']);

  const record = async (t, { cr, task, wr, autoCancel }) => {
    await exec(`UPDATE change_requests SET requester_check = ?, requester_check_by = ?, requester_check_at = UTC_TIMESTAMP(3), requester_check_note = ?,
                row_version = row_version + 1 WHERE id = ?`, [ans, user.id, why || null, cr.id], t);
    const event = ans === 'genuine' ? 'CHANGE_REQUEST.REQUESTER_CONFIRMED' : 'CHANGE_REQUEST.REQUESTER_DISPUTED';
    await audit.logEvent(event, { entityType: 'change_request', entityId: cr.id, entityPublicId: cr.public_id, entityLabel: `${cr.change_no} ${task.title}`.slice(0, 255),
      workRequestId: wr.id, taskId: task.id, changeRequestId: cr.id, divisionId: task.handling_division_id, reason: why || null,
      before: { requester_check: 'waiting' }, after: { requester_check: ans, ...(ans === 'not_genuine' ? { auto_cancelled: autoCancel } : {}) } }, t);
    await step(t, { user, task, wr, code: ans === 'genuine' ? 'requester_confirmed' : 'requester_disputed',
      reason: ans === 'genuine' ? `${cr.change_no}: the requester confirmed the change` : `${cr.change_no}: the requester says the change is not genuine: ${why}`,
      metadata: { change_request_id: cr.id, requester_check: ans, ...(ans === 'not_genuine' ? { auto_cancelled: autoCancel } : {}) } });
    if (ans === 'genuine') {
      await notify.tell(t, { user, workRequest: wr, task, to: ['manager'], eventCode: event, version: `rc${cr.id}`,
        title: `The requester confirmed change ${cr.change_no}: ${label(task)}` });
    } else if (!autoCancel) { // the work started: the managers (and the Creative Heads) decide
      const ids = new Set(await notify.recipients('manager', { workRequest: wr, task }, t));
      (await notify.heads(task.tenant_id, t)).forEach((u) => ids.add(u));
      ids.add(Number(cr.requested_by));
      await notify.toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: [...ids], eventCode: event, entityType: 'task', entityId: task.id,
        version: `rd${cr.id}`, workRequest: wr, task, changeRequestId: cr.id, linkPath: `/changes/${cr.public_id}`,
        title: `The requester says change ${cr.change_no} is not genuine. Please decide: continue or cancel. ${label(task)}`.slice(0, 255), body: why });
    }
  };

  // first look (no lock): can the change be cancelled at once?
  const look = await tx(async (t) => {
    const { cr, task, wr } = await load(t, user, changeId);
    if (Number(wr.requester_user_id) !== Number(user.id)) {
      throw E.forbidden('Only the requester of this project can answer', { code: 'SECURITY.SCOPE_VIOLATION', resourceType: 'change_request', resourceId: cr.id });
    }
    if (cr.requester_check !== 'waiting') throw E.conflict('This change was already answered', 'ALREADY_ANSWERED');
    const w = await where(t, cr, task);
    const autoCancel = ans === 'not_genuine' && w.current && !w.started && NOT_STARTED.includes(task.status);
    if (!autoCancel) { await record(t, { cr, task, wr, autoCancel: false }); return { done: true, cr }; }
    return { done: false, cr, task };
  });
  if (look.done) return { id: look.cr.id, answer: ans, cancelled: false };
  // not started yet: the change is cancelled now (same step as "Cancel this change"), the answer saved in the same transaction
  try {
    const r = await tasks.transition(user, look.task.id, 'withdraw_change', { rowVersion: look.task.row_version, reason: `Not genuine: ${why}`.slice(0, 500) },
      { inside: async (t) => { const { cr, task, wr } = await load(t, user, changeId); await record(t, { cr, task, wr, autoCancel: true }); } });
    return { id: look.cr.id, answer: ans, cancelled: true, rowVersion: r.rowVersion };
  } catch (e) {
    if (!['WORK_STARTED', 'NOT_WITHDRAWABLE', 'STALE_VERSION', 'INVALID_TRANSITION'].includes(e.code)) throw e;
    // it moved on in the meantime: save the answer, the manager decides
    await tx(async (t) => {
      const { cr, task, wr } = await load(t, user, changeId);
      if (cr.requester_check !== 'waiting') throw E.conflict('This change was already answered', 'ALREADY_ANSWERED');
      await record(t, { cr, task, wr, autoCancel: false });
    });
    return { id: look.cr.id, answer: ans, cancelled: false };
  }
}

// POST /changes/:changeId/dispute-decision { decision: 'continue' | 'cancel', reason }  (creative manager of the task)
async function decide(user, changeId, b = {}) {
  const dec = String(b.decision || '');
  if (!['continue', 'cancel'].includes(dec)) throw E.badRequest('Please choose Continue or Cancel', ['decision must be continue or cancel']);
  const why = String(b.reason || '').trim().slice(0, 500);
  if (!why) throw E.badRequest('Please write the reason', ['reason is required']);

  const record = async (t, { cr, task, wr, g }) => {
    await exec(`UPDATE change_requests SET dispute_decision = ?, dispute_decided_by = ?, dispute_decided_at = UTC_TIMESTAMP(3), dispute_note = ?,
                row_version = row_version + 1 WHERE id = ?`, [dec, user.id, why, cr.id], t);
    await audit.logEvent('CHANGE_REQUEST.DISPUTE_DECIDED', { entityType: 'change_request', entityId: cr.id, entityPublicId: cr.public_id, entityLabel: `${cr.change_no} ${task.title}`.slice(0, 255),
      workRequestId: wr.id, taskId: task.id, changeRequestId: cr.id, divisionId: task.handling_division_id, reason: why,
      roleCode: g && g.role_code, scopeType: g && g.scope_type, scopeId: g && g.scope_id,
      before: { requester_check: 'not_genuine', dispute_decision: null }, after: { dispute_decision: dec } }, t);
    await step(t, { user, g, task, wr, code: 'dispute_decided',
      reason: `${cr.change_no}: ${dec === 'continue' ? 'the manager continues the change' : 'the manager cancels the change'}: ${why}`, metadata: { change_request_id: cr.id, dispute_decision: dec } });
    if (dec === 'continue') { // the cancel step tells everybody itself
      await notify.tell(t, { user, workRequest: wr, task, to: ['pmt'], eventCode: 'CHANGE_REQUEST.DISPUTE_DECIDED', version: `dd${cr.id}`,
        title: `The manager continues change ${cr.change_no}: ${label(task)}. Reason: ${why}`.slice(0, 255) });
    }
  };
  const check = async (t) => {
    const x = await load(t, user, changeId);
    const g = await rbac.authorize(user, 'review.manager_decide', wrs.taskScope(x.wr, x.task), { resourceType: 'change_request', resourceId: x.cr.id, t });
    if (await rbac.hidesArtists(user, t)) throw E.forbidden('Only the creative manager can decide');
    if (x.cr.requester_check !== 'not_genuine') throw E.unprocessable('The requester did not say this change is not genuine', 'NOT_DISPUTED');
    if (x.cr.dispute_decision) throw E.conflict('This was already decided', 'ALREADY_DECIDED');
    return { ...x, g };
  };

  if (dec === 'continue') {
    await tx(async (t) => { const x = await check(t); await record(t, x); });
    return { id: changeId, decision: dec };
  }
  const first = await tx(async (t) => {
    const x = await check(t);
    const w = await where(t, x.cr, x.task);
    if (!w.current) throw E.unprocessable('This change is not open any more. It cannot be cancelled.', 'CHANGE_CLOSED');
    const code = STARTED.includes(x.task.status) ? 'stop_change' : NOT_STARTED.includes(x.task.status) && !w.started ? 'withdraw_change' : null;
    if (!code) throw E.unprocessable('The change cannot be cancelled in this state. Take it off hold first, or wait until it comes back from the requester.', 'NOT_WITHDRAWABLE');
    return { code, task: x.task };
  });
  const r = await tasks.transition(user, first.task.id, first.code, { rowVersion: first.task.row_version, reason: `Not genuine: ${why}`.slice(0, 500) },
    { inside: async (t) => { const x = await check(t); await record(t, x); } });
  return { id: changeId, decision: dec, cancelled: true, rowVersion: r.rowVersion };
}

module.exports = { pending, answer, decide };
